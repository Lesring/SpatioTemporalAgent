"""B 端同轮工具并行：前后效率基准。

场景：复合型问题 → LLM 同轮发出多个无依赖 tool_calls。
对照：串行执行 vs 并行执行（同一组调用、同一延迟模型）。

两种模式：
1) offline（默认）：FakeLLM + 可注入算子延迟，不依赖 API Key
2) live：若 config.json 配好 LLM，可加 --live 跑端到端（结果受模型波动）

用法：
    python -m spatio_temporal_agent.benchmark_parallel
    python -m spatio_temporal_agent.benchmark_parallel --latency-ms 80 --rounds 3
    python -m spatio_temporal_agent.benchmark_parallel --json reports/parallel_bench.json
"""

from __future__ import annotations

import argparse
import json
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from .agent.parallel import execute_tool_calls
from .operators.registry import call_operator


# ── 复合问题场景：每轮一组可并行的工具调用 ───────────────────

@dataclass
class RoundSpec:
    """一轮无依赖 tool_calls（可并行）。"""
    label: str
    calls: list[dict]  # {name, args}


@dataclass
class Scenario:
    id: str
    query: str
    rounds: list[RoundSpec]
    note: str = ""


SCENARIOS: list[Scenario] = [
    Scenario(
        id="S1",
        query="同时解析上海、北京、杭州、成都、武汉五个城市的坐标",
        note="单轮 5 次 resolve_place，典型可并行",
        rounds=[
            RoundSpec("batch_resolve_5", [
                {"name": "resolve_place", "args": {"place": "上海"}},
                {"name": "resolve_place", "args": {"place": "北京"}},
                {"name": "resolve_place", "args": {"place": "杭州"}},
                {"name": "resolve_place", "args": {"place": "成都"}},
                {"name": "resolve_place", "args": {"place": "武汉"}},
            ]),
        ],
    ),
    Scenario(
        id="S2",
        query="计算上海-北京、上海-杭州、北京-成都三组距离，并给出上海到黄山的方位角",
        note="先并行解析 4 地名，再并行 3 距离 + 1 方位（依赖坐标）",
        rounds=[
            RoundSpec("resolve_places", [
                {"name": "resolve_place", "args": {"place": "上海"}},
                {"name": "resolve_place", "args": {"place": "北京"}},
                {"name": "resolve_place", "args": {"place": "杭州"}},
                {"name": "resolve_place", "args": {"place": "成都"}},
                {"name": "resolve_place", "args": {"place": "黄山"}},
            ]),
            RoundSpec("distances_and_bearing", [
                {"name": "haversine_distance", "args": {
                    "lat1": 31.2304, "lon1": 121.4737,
                    "lat2": 39.9042, "lon2": 116.4074,
                }},
                {"name": "haversine_distance", "args": {
                    "lat1": 31.2304, "lon1": 121.4737,
                    "lat2": 30.2741, "lon2": 120.1551,
                }},
                {"name": "haversine_distance", "args": {
                    "lat1": 39.9042, "lon1": 116.4074,
                    "lat2": 30.5728, "lon2": 104.0668,
                }},
                {"name": "bearing", "args": {
                    "lat1": 31.2304, "lon1": 121.4737,
                    "lat2": 30.129, "lon2": 118.167,
                }},
            ]),
        ],
    ),
    Scenario(
        id="S3",
        query="以上海、北京、广州为圆心分别生成 5km 缓冲区，并判断两组边界框是否重叠",
        note="并行 3 次 buffer + 1 次 bbox overlap",
        rounds=[
            RoundSpec("resolve_3", [
                {"name": "resolve_place", "args": {"place": "上海"}},
                {"name": "resolve_place", "args": {"place": "北京"}},
                {"name": "resolve_place", "args": {"place": "广州"}},
            ]),
            RoundSpec("buffers_and_overlap", [
                {"name": "buffer_circle", "args": {
                    "lat": 31.2304, "lon": 121.4737, "radius_m": 5000,
                }},
                {"name": "buffer_circle", "args": {
                    "lat": 39.9042, "lon": 116.4074, "radius_m": 5000,
                }},
                {"name": "buffer_circle", "args": {
                    "lat": 23.1291, "lon": 113.2644, "radius_m": 5000,
                }},
                {"name": "bounding_box_overlap", "args": {
                    "bbox1": {
                        "min_lat": 31.0, "max_lat": 32.0,
                        "min_lon": 121.0, "max_lon": 122.0,
                    },
                    "bbox2": {
                        "min_lat": 31.5, "max_lat": 32.5,
                        "min_lon": 121.5, "max_lon": 122.5,
                    },
                }},
            ]),
        ],
    ),
    Scenario(
        id="S4",
        query="复合时空：换算北京时间到伦敦时间，并计算两个时间戳间隔，同时解析南京与西安",
        note="时间算子 + 地名解析混跑，同轮 4 调用",
        rounds=[
            RoundSpec("mixed_batch", [
                {"name": "timezone_convert", "args": {
                    "timestamp": "2026-10-18T08:00:00",
                    "from_tz": "Asia/Shanghai",
                    "to_tz": "Europe/London",
                }},
                {"name": "temporal_distance", "args": {
                    "t1": "2026-10-18T08:00:00+08:00",
                    "t2": "2026-10-18T20:00:00+08:00",
                }},
                {"name": "resolve_place", "args": {"place": "南京"}},
                {"name": "resolve_place", "args": {"place": "西安"}},
            ]),
        ],
    ),
]


def _to_openai_tool_calls(calls: list[dict]) -> list[dict]:
    out = []
    for i, c in enumerate(calls):
        out.append({
            "id": f"call_{i}",
            "type": "function",
            "function": {
                "name": c["name"],
                "arguments": json.dumps(c["args"], ensure_ascii=False),
            },
        })
    return out


def _delayed_call(latency_ms: float):
    """包装 call_operator，注入固定延迟以模拟 IO/网络开销。"""

    def _fn(name: str, **kwargs):
        if latency_ms > 0:
            time.sleep(latency_ms / 1000.0)
        return call_operator(name, **kwargs)

    return _fn


@dataclass
class RoundResult:
    label: str
    count: int
    serial_wall_ms: float
    parallel_wall_ms: float
    sum_ms: float
    speedup: float
    improvement_pct: float


@dataclass
class ScenarioResult:
    id: str
    query: str
    note: str
    rounds: list[RoundResult] = field(default_factory=list)
    serial_total_ms: float = 0.0
    parallel_total_ms: float = 0.0
    speedup: float = 1.0
    improvement_pct: float = 0.0
    tool_count: int = 0


def run_scenario(
    scenario: Scenario,
    *,
    latency_ms: float,
    workers: int,
    repeats: int,
) -> ScenarioResult:
    call_fn = _delayed_call(latency_ms)
    round_results: list[RoundResult] = []

    for rspec in scenario.rounds:
        tool_calls = _to_openai_tool_calls(rspec.calls)
        serial_walls: list[float] = []
        parallel_walls: list[float] = []
        sum_ms_acc: list[float] = []

        for _ in range(repeats):
            _, _, s_serial = execute_tool_calls(
                tool_calls,
                call_fn=call_fn,
                max_workers=1,
                parallel=False,
            )
            _, _, s_parallel = execute_tool_calls(
                tool_calls,
                call_fn=call_fn,
                max_workers=workers,
                parallel=True,
            )
            serial_walls.append(s_serial["wall_ms"])
            parallel_walls.append(s_parallel["wall_ms"])
            sum_ms_acc.append(s_parallel["sum_ms"])

        sw = sum(serial_walls) / len(serial_walls)
        pw = sum(parallel_walls) / len(parallel_walls)
        sm = sum(sum_ms_acc) / len(sum_ms_acc)
        speedup = (sw / pw) if pw > 0 else 1.0
        improvement = (1 - pw / sw) * 100 if sw > 0 else 0.0
        round_results.append(RoundResult(
            label=rspec.label,
            count=len(rspec.calls),
            serial_wall_ms=round(sw, 2),
            parallel_wall_ms=round(pw, 2),
            sum_ms=round(sm, 2),
            speedup=round(speedup, 3),
            improvement_pct=round(improvement, 2),
        ))

    serial_total = sum(r.serial_wall_ms for r in round_results)
    parallel_total = sum(r.parallel_wall_ms for r in round_results)
    speedup = (serial_total / parallel_total) if parallel_total > 0 else 1.0
    improvement = (1 - parallel_total / serial_total) * 100 if serial_total > 0 else 0.0
    return ScenarioResult(
        id=scenario.id,
        query=scenario.query,
        note=scenario.note,
        rounds=round_results,
        serial_total_ms=round(serial_total, 2),
        parallel_total_ms=round(parallel_total, 2),
        speedup=round(speedup, 3),
        improvement_pct=round(improvement, 2),
        tool_count=sum(len(r.calls) for r in scenario.rounds),
    )


def run_all(
    *,
    latency_ms: float,
    workers: int,
    repeats: int,
) -> dict[str, Any]:
    results = [
        run_scenario(s, latency_ms=latency_ms, workers=workers, repeats=repeats)
        for s in SCENARIOS
    ]
    serial = sum(r.serial_total_ms for r in results)
    parallel = sum(r.parallel_total_ms for r in results)
    overall_speedup = (serial / parallel) if parallel > 0 else 1.0
    overall_improvement = (1 - parallel / serial) * 100 if serial > 0 else 0.0

    return {
        "meta": {
            "mode": "offline_tool_wall",
            "latency_ms_injected": latency_ms,
            "workers": workers,
            "repeats": repeats,
            "note": (
                "测量的是「同轮工具执行墙钟时间」。"
                "注入 latency 模拟 IO（地理编码/网络）；纯 CPU 算子加速比会更低。"
                "端到端总耗时仍含 LLM，工具并行主要压缩多工具批次段。"
            ),
        },
        "overall": {
            "serial_total_ms": round(serial, 2),
            "parallel_total_ms": round(parallel, 2),
            "speedup": round(overall_speedup, 3),
            "improvement_pct": round(overall_improvement, 2),
            "scenario_count": len(results),
            "tool_call_count": sum(r.tool_count for r in results),
        },
        "scenarios": [
            {
                **{k: v for k, v in asdict(r).items() if k != "rounds"},
                "rounds": [asdict(x) for x in r.rounds],
            }
            for r in results
        ],
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="B 端并行工具效率基准")
    parser.add_argument("--latency-ms", type=float, default=50.0,
                        help="每次算子调用额外睡眠毫秒（模拟 IO），默认 50")
    parser.add_argument("--workers", type=int, default=8)
    parser.add_argument("--rounds", type=int, default=3, help="每场景每轮重复次数取均值")
    parser.add_argument("--json", type=str, default="",
                        help="写出 JSON 结果路径")
    parser.add_argument("--zero-latency", action="store_true",
                        help="不注入延迟，测纯算子并行（加速通常很小）")
    args = parser.parse_args()

    latency = 0.0 if args.zero_latency else args.latency_ms
    report = run_all(latency_ms=latency, workers=args.workers, repeats=args.rounds)

    print("=" * 72)
    print("B 端同轮工具并行 — 前后效率基准")
    print("=" * 72)
    print(f"注入延迟: {latency} ms/call | workers={args.workers} | repeats={args.rounds}")
    print()
    for s in report["scenarios"]:
        print(f"[{s['id']}] {s['query']}")
        print(f"  说明: {s['note']}")
        print(f"  串行: {s['serial_total_ms']:.1f} ms  →  并行: {s['parallel_total_ms']:.1f} ms")
        print(f"  加速比: {s['speedup']:.2f}x  |  耗时降低: {s['improvement_pct']:.1f}%")
        for r in s["rounds"]:
            print(
                f"    · {r['label']} (n={r['count']}): "
                f"{r['serial_wall_ms']:.1f} → {r['parallel_wall_ms']:.1f} ms "
                f"({r['speedup']:.2f}x)"
            )
        print()

    o = report["overall"]
    print("-" * 72)
    print(
        f"合计: {o['serial_total_ms']:.1f} → {o['parallel_total_ms']:.1f} ms | "
        f"加速 {o['speedup']:.2f}x | 降低 {o['improvement_pct']:.1f}%"
    )
    print("=" * 72)

    out = args.json
    if not out:
        out = str(
            Path(__file__).resolve().parent.parent
            / "reports"
            / "parallel_bench.json"
        )
    Path(out).parent.mkdir(parents=True, exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print(f"JSON 已写入: {out}")


if __name__ == "__main__":
    main()
