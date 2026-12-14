"""Compare step-serial, same-round serial, and same-round parallel Agent modes.

This live benchmark sends one HTTP request per case and mode (90 requests for
the default 30-case set). Each request may make multiple LLM calls and incur
provider charges. Start the updated B API first, then run:

    python benchmark_tool_modes.py
    python benchmark_tool_modes.py --base-url http://127.0.0.1:8000 --dry-run

Results are written to JSON and CSV under reports/ by default. Requests are
sequential; mode order is deterministically shuffled per case to reduce
systematic ordering bias.
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import random
import statistics
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from uuid import uuid4

ROOT = Path(__file__).resolve().parent
MODES = ("step_serial", "batch_serial", "batch_parallel")
MODE_LABELS = {
    "step_serial": "逐步串行",
    "batch_serial": "同轮串行",
    "batch_parallel": "同轮并行",
}

CASES: list[dict[str, str]] = [
    {
        "id": "S01",
        "title": "多城市两两距离与方位分析",
        "query": "分别解析上海、北京、杭州和南京的地理坐标，计算四个城市之间所有两两球面距离，并计算从上海出发到其他三个城市的方位角，最后按照距离从近到远排序。",
    },
    {
        "id": "S02",
        "title": "多城市距离比较",
        "query": "分别解析东京、大阪、首尔和上海的地理坐标，计算东京到其他三个城市的球面距离，以及大阪到首尔、上海的球面距离，找出距离东京最近和最远的城市。",
    },
    {
        "id": "S03",
        "title": "城市间距离与方向分析",
        "query": "解析纽约和伦敦的地理坐标，计算两地之间的球面距离，同时计算从纽约出发前往伦敦的初始方位角，并换算为公里。",
    },
    {
        "id": "S04",
        "title": "多城市连续路径计算",
        "query": "解析武汉、长沙、广州和深圳的地理坐标，按照上述顺序构建一条折线，计算整条折线的总长度，并分别计算相邻城市之间的球面距离。",
    },
    {
        "id": "S05",
        "title": "多城市参照距离分析",
        "query": "以北京市为参照点，分别解析上海市、广州市、武汉市和成都市的地理坐标，计算它们到北京的球面距离和方位角，最后按照距离排序。",
    },
    {
        "id": "S06",
        "title": "多城市距离与路径长度对比",
        "query": "解析上海、杭州、南京和合肥的地理坐标，计算四个城市之间相邻路线的总长度，同时计算上海到合肥的直线球面距离，并比较两者差异。",
    },
    {
        "id": "G07",
        "title": "多边形面积、质心与点包含判断",
        "query": "已知多边形 [[31.2,121.4],[31.2,121.5],[31.3,121.5],[31.3,121.4]]，计算其面积和质心坐标，并判断点 (31.25,121.45)、(31.35,121.45)、(31.25,121.55) 是否位于多边形内部。",
    },
    {
        "id": "G08",
        "title": "多边形对比分析",
        "query": "已知多边形 A：[[30.5,114.2],[30.5,114.4],[30.7,114.4],[30.7,114.2]]，多边形 B：[[30.6,114.3],[30.6,114.5],[30.8,114.5],[30.8,114.3]]。分别计算两个多边形的面积和质心，并判断两个多边形对应的边界框是否重叠。",
    },
    {
        "id": "G09",
        "title": "多个点的空间包含判断",
        "query": "给定多边形 [[30,114],[30,115],[31,115],[31,114]]，分别判断点 (30.5,114.5)、(30.8,114.8)、(31.5,114.5) 和 (29.5,114.5) 是否在该多边形内部，并计算该多边形的面积。",
    },
    {
        "id": "G10",
        "title": "折线路径与分段距离分析",
        "query": "已知折线 [[31.2304,121.4737],[30.2741,120.1551],[32.0603,118.7969],[30.5928,114.3055]]，计算整条折线的总长度，同时分别计算每两个相邻坐标点之间的球面距离，并找出最长的路段。",
    },
    {
        "id": "G11",
        "title": "三点夹角与边长分析",
        "query": "以点 (30.5,114.3) 为顶点，另外两个点分别为 (30.6,114.3) 和 (30.5,114.4)，计算两条线段之间的夹角，同时计算顶点到另外两个点的球面距离，并比较两条线段的长度。",
    },
    {
        "id": "G12",
        "title": "最近点与距离排序",
        "query": "目标点为 (30.54,114.36)，候选点为 A (30.55,114.37)、B (30.60,114.30)、C (30.50,114.40)、D (30.53,114.35)。计算目标点到所有候选点的距离，找出最近的候选点，并按照距离从近到远排序。",
    },
    {
        "id": "G13",
        "title": "缓冲区与空间包含判断",
        "query": "以坐标 (30.54,114.36) 为圆心建立半径为 5 千米的缓冲区，判断点 (30.55,114.37)、(30.60,114.30)、(30.50,114.40) 是否位于缓冲区内，并计算这些点到圆心的距离。",
    },
    {
        "id": "G14",
        "title": "目的地点生成与距离验证",
        "query": "以北京为起点，分别沿正东方向、正南方向和西北方向移动 100 公里，计算三个目的地点的坐标，再分别计算目的地点到北京的球面距离，并计算三个目的地点之间的两两距离。",
    },
    {
        "id": "T15",
        "title": "多组时间间隔计算",
        "query": "分别计算以下时间段的间隔：2026-10-18 08:00 至 2026-10-18 20:00、2026-10-19 09:30 至 2026-10-20 18:00、2026-10-21 12:00 至 2026-10-23 08:30。将结果统一换算为小时，并比较哪个时间段最长。",
    },
    {
        "id": "T16",
        "title": "多时区时间转换",
        "query": "将北京时间 2026-10-18 08:00 分别转换为伦敦、纽约、东京和悉尼时间，并比较各地的当地时间。",
    },
    {
        "id": "T17",
        "title": "多个时间点的时差分析",
        "query": "给定事件 A：2026-10-18T08:00:00，事件 B：2026-10-18T12:30:00，事件 C：2026-10-19T09:00:00，事件 D：2026-10-20T15:00:00。计算任意两个事件之间的时间间隔，并按照时间间隔从短到长排序。",
    },
    {
        "id": "T18",
        "title": "事件筛选与时间间隔计算",
        "query": "有以下事件记录：A（2026-10-18 08:00）、B（2026-10-18 10:30）、C（2026-10-18 13:00）、D（2026-10-18 11:45）、E（2026-10-18 16:00）。筛选出 2026-10-18 09:00 至 2026-10-18 14:00 之间的事件，并计算筛选出的最早和最晚事件之间的时间间隔。",
    },
    {
        "id": "T19",
        "title": "时间序列重采样分析",
        "query": '给定时间序列 times=["2026-10-18T00:00:00","2026-10-18T00:30:00","2026-10-18T01:00:00","2026-10-18T01:30:00","2026-10-18T02:00:00","2026-10-18T02:30:00"]，对应数值 values=[1,3,5,7,9,11]。分别按照 1 小时和 2 小时进行重采样，并计算每个时间区间的平均值。',
    },
    {
        "id": "T20",
        "title": "多时区转换与时间间隔",
        "query": "将北京时间 2026-10-18 08:00 转换为伦敦时间和纽约时间，再计算伦敦时间 2026-10-18 12:00 与转换后的伦敦时间之间的间隔，以及纽约时间 2026-10-18 08:00 与转换后的纽约时间之间的间隔。",
    },
    {
        "id": "M21",
        "title": "城市距离与时区转换",
        "query": "计算上海到北京、上海到广州的球面距离和方位角，同时将北京时间 2026-10-18 08:00 分别转换为伦敦时间和东京时间。",
    },
    {
        "id": "M22",
        "title": "多城市空间与时间分析",
        "query": "分别解析南京、合肥、武汉和长沙的地理坐标，计算相邻城市之间的球面距离。同时给定四个城市对应的到达时间：08:00、10:30、14:00、18:30，计算相邻到达时间之间的间隔，并找出距离最长和时间间隔最长的路段。",
    },
    {
        "id": "M23",
        "title": "多地点解析与时间序列处理",
        "query": '分别解析上海、北京、广州的地理坐标，计算三座城市之间的两两距离。同时给定监测数据 times=["2026-10-18T08:00:00","2026-10-18T09:00:00","2026-10-18T10:00:00","2026-10-18T11:00:00"]、values=[12,18,24,30]，按照 2 小时进行重采样并计算平均值。',
    },
    {
        "id": "M24",
        "title": "空间距离与多时区时间分析",
        "query": "分别解析东京、大阪和首尔的地理坐标，计算三个城市之间的两两球面距离，并计算东京时间 2026-10-18 08:00 对应的伦敦、纽约和北京时间。",
    },
    {
        "id": "M25",
        "title": "目的地点与时间间隔综合计算",
        "query": "从北京出发，沿正东方向移动 300 公里，计算目的地点坐标，并计算该地点到北京的球面距离。同时计算北京时间 2026-10-18 08:00 到 2026-10-19 14:30 的时间间隔，并将北京时间 2026-10-18 08:00 转换为伦敦时间。",
    },
    {
        "id": "M26",
        "title": "多城市路径与时间区间筛选",
        "query": "解析武汉、长沙、广州和深圳的地理坐标，构建按顺序经过四个城市的折线并计算总长度。同时给定事件 A（08:00）、B（09:30）、C（12:00）、D（14:30）、E（17:00），筛选出 09:00 至 15:00 之间的事件，并计算筛选出的事件之间的时间间隔。",
    },
    {
        "id": "M27",
        "title": "多边形几何与距离综合分析",
        "query": "已知多边形 [[31.0,121.0],[31.0,122.0],[32.0,122.0],[32.0,121.0]]，计算其面积和质心坐标，判断点 (31.5,121.5) 和 (33.0,121.5) 是否位于多边形内，并计算多边形质心到点 (31.2304,121.4737) 的球面距离。",
    },
    {
        "id": "M28",
        "title": "多目标空间关系与时间转换",
        "query": "已知目标点 (30.54,114.36)，候选点 A (30.55,114.37)、B (30.60,114.30)、C (30.50,114.40)。找出距离目标点最近的候选点，并计算目标点到最近候选点的方位角。同时将北京时间 2026-10-18 08:00 转换为伦敦和纽约时间。",
    },
    {
        "id": "M29",
        "title": "多分支空间计算与时间序列分析",
        "query": '给定两个多边形：A [[30.5,114.2],[30.5,114.4],[30.7,114.4],[30.7,114.2]]，B [[30.6,114.3],[30.6,114.5],[30.8,114.5],[30.8,114.3]]。分别计算两个多边形的面积和质心，并判断它们的边界框是否重叠。同时对时间序列 times=["2026-10-18T00:00:00","2026-10-18T01:00:00","2026-10-18T02:00:00","2026-10-18T03:00:00"]、values=[2,4,6,8] 按照 2 小时重采样并计算平均值。',
    },
    {
        "id": "M30",
        "title": "综合时空分析任务",
        "query": '分别解析上海、杭州、南京和武汉的地理坐标，计算四个城市之间的两两球面距离，并计算上海到其他三个城市的方位角。给定监测时间序列 times=["2026-10-18T08:00:00","2026-10-18T09:00:00","2026-10-18T10:00:00","2026-10-18T11:00:00","2026-10-18T12:00:00"]、values=[10,15,20,25,30]，按照 2 小时重采样并计算平均值，最后综合整理空间分析和时间序列分析结果。',
    },
]


class ApiClient:
    """Small standard-library HTTP client for the B JSON API."""

    def __init__(self, base_url: str, timeout_sec: float):
        self.base_url = base_url.rstrip("/")
        self.timeout_sec = timeout_sec

    def request(
        self,
        path: str,
        *,
        method: str = "GET",
        body: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, bytes]:
        request_headers = dict(headers or {})
        request_body = None
        if body is not None:
            request_body = json.dumps(body, ensure_ascii=False).encode("utf-8")
            request_headers["Content-Type"] = "application/json"
        request = Request(
            self.base_url + path,
            data=request_body,
            headers=request_headers,
            method=method,
        )
        try:
            with urlopen(request, timeout=self.timeout_sec) as response:
                return response.status, response.read()
        except HTTPError as exc:
            return exc.code, exc.read()

    def get(self, path: str) -> tuple[int, bytes]:
        return self.request(path)

    def post(
        self,
        path: str,
        *,
        body: dict[str, Any],
        headers: dict[str, str],
    ) -> tuple[int, bytes]:
        return self.request(path, method="POST", body=body, headers=headers)


def decode_json(body: bytes, context: str) -> Any:
    try:
        return json.loads(body)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"{context} 返回无效 JSON: {exc}") from exc


def _number(value: Any) -> float | None:
    if isinstance(value, bool) or value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def verify_backend(client: ApiClient) -> dict[str, Any]:
    status, body = client.get("/health")
    if not 200 <= status < 300:
        raise RuntimeError(f"B /health 返回 HTTP {status}: {body[:500]!r}")
    health = decode_json(body, "B /health")
    if not isinstance(health, dict):
        raise RuntimeError("B /health 响应 JSON 顶层不是对象")
    if health.get("schema_version") != "1.0":
        raise RuntimeError(
            f"B schema_version 应为 1.0，收到 {health.get('schema_version')!r}"
        )
    if health.get("status") != "ok":
        raise RuntimeError(f"B 服务未就绪：status={health.get('status')!r}")

    status, body = client.get("/openapi.json")
    if not 200 <= status < 300:
        raise RuntimeError(f"B /openapi.json 返回 HTTP {status}: {body[:500]!r}")
    openapi = decode_json(body, "B /openapi.json")
    if not isinstance(openapi, dict):
        raise RuntimeError("B /openapi.json 响应 JSON 顶层不是对象")
    paths = openapi.get("paths", {})
    operation = paths.get("/v1/ask", {}).get("post", {})
    headers = {
        p.get("name")
        for p in operation.get("parameters", [])
        if p.get("in") == "header"
    }
    if "X-Agent-Tool-Mode" not in headers:
        raise RuntimeError(
            "B 未声明 X-Agent-Tool-Mode；请启动更新版 B（三态模式接口）"
        )
    return health


def run_one(
    client: ApiClient,
    case: dict[str, str],
    mode: str,
    run_id: str,
) -> dict[str, Any]:
    request_id = f"{run_id}-{case['id']}-{mode}"
    started = time.perf_counter()
    try:
        status_code, response_body = client.post(
            "/v1/ask",
            headers={"X-Agent-Tool-Mode": mode},
            body={"id": request_id, "query": case["query"]},
        )
    except (URLError, TimeoutError, OSError) as exc:
        return {
            "case_id": case["id"],
            "title": case["title"],
            "mode": mode,
            "request_id": request_id,
            "wall_ms": round((time.perf_counter() - started) * 1000, 2),
            "error": f"{type(exc).__name__}: {exc}",
        }

    wall_ms = round((time.perf_counter() - started) * 1000, 2)
    if not 200 <= status_code < 300:
        detail = response_body.decode("utf-8", errors="replace")[:500].replace("\r", " ").replace("\n", " ")
        return {
            "case_id": case["id"],
            "title": case["title"],
            "mode": mode,
            "request_id": request_id,
            "wall_ms": wall_ms,
            "status_code": status_code,
            "error": f"HTTP {status_code}: {detail}",
        }

    try:
        payload = decode_json(response_body, "B /v1/ask")
    except RuntimeError as exc:
        return {
            "case_id": case["id"],
            "title": case["title"],
            "mode": mode,
            "request_id": request_id,
            "wall_ms": wall_ms,
            "error": f"响应不是有效 JSON: {exc}",
        }
    if not isinstance(payload, dict):
        return {
            "case_id": case["id"],
            "title": case["title"],
            "mode": mode,
            "request_id": request_id,
            "wall_ms": wall_ms,
            "error": "响应 JSON 顶层不是对象",
        }

    meta = payload.get("meta")
    if not isinstance(meta, dict):
        return {
            "case_id": case["id"],
            "title": case["title"],
            "mode": mode,
            "request_id": request_id,
            "wall_ms": wall_ms,
            "error": "响应缺少 meta 对象，无法校验模式和统计值",
        }
    reported_mode = meta.get("tool_mode")
    if reported_mode != mode:
        return {
            "case_id": case["id"],
            "title": case["title"],
            "mode": mode,
            "request_id": request_id,
            "wall_ms": wall_ms,
            "reported_mode": reported_mode,
            "error": (
                f"B 回报模式 {reported_mode!r} 与请求模式 {mode!r} 不符；"
                "本次结果不计入比较"
            ),
        }

    parallel = meta.get("parallel")
    if not isinstance(parallel, dict):
        parallel = {}
    process = payload.get("process")
    steps = process.get("steps", []) if isinstance(process, dict) else []
    tool_count = sum(
        1 for step in steps
        if isinstance(step, dict) and step.get("type") == "tool_call"
    )
    return {
        "case_id": case["id"],
        "title": case["title"],
        "mode": mode,
        "request_id": request_id,
        "wall_ms": wall_ms,
        "server_elapsed_ms": _number(meta.get("elapsed_ms")),
        "llm_call_count": _number(meta.get("llm_call_count")),
        "tool_call_count": _number(meta.get("tool_call_count", tool_count)),
        "parallel_batches": _number(parallel.get("parallel_batches")),
        "success": payload.get("success") is True,
        "final_status": (
            process.get("final_status", "")
            if isinstance(process, dict)
            else ""
        ),
        "reported_mode": reported_mode,
        "error": None,
    }


def summarize(
    cases: list[dict[str, str]],
    records: list[dict[str, Any]],
    tie_tolerance_ms: float,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    by_case_mode = {
        (record["case_id"], record["mode"]): record
        for record in records
    }
    mode_summary: dict[str, Any] = {}
    for mode in MODES:
        attempts = [r for r in records if r["mode"] == mode]
        valid = [r for r in attempts if r.get("error") is None]
        successful = [r for r in valid if r.get("success")]
        wall_times = [r["wall_ms"] for r in valid]
        successful_wall_times = [r["wall_ms"] for r in successful]
        server_times = [
            r["server_elapsed_ms"]
            for r in valid
            if r.get("server_elapsed_ms") is not None
        ]
        llm_counts = [
            r["llm_call_count"]
            for r in valid
            if r.get("llm_call_count") is not None
        ]
        mode_summary[mode] = {
            "label": MODE_LABELS[mode],
            "attempted": len(attempts),
            "http_valid": len(valid),
            "agent_success": len(successful),
            "mean_wall_ms": round(statistics.fmean(wall_times), 2) if wall_times else None,
            "mean_success_wall_ms": (
                round(statistics.fmean(successful_wall_times), 2)
                if successful_wall_times
                else None
            ),
            "median_wall_ms": round(statistics.median(wall_times), 2) if wall_times else None,
            "mean_server_elapsed_ms": (
                round(statistics.fmean(server_times), 2) if server_times else None
            ),
            "mean_llm_calls": round(statistics.fmean(llm_counts), 2) if llm_counts else None,
        }

    fastest_with_ties = {mode: 0 for mode in MODES}
    unique_fastest = {mode: 0 for mode in MODES}
    comparable = 0
    tied_cases = 0
    incomplete_cases: list[str] = []
    comparisons: list[dict[str, Any]] = []

    for case in cases:
        result_by_mode = {
            mode: by_case_mode.get((case["id"], mode))
            for mode in MODES
        }
        complete = all(
            result is not None
            and result.get("error") is None
            and result.get("success") is True
            for result in result_by_mode.values()
        )
        times = {
            mode: result["wall_ms"] if result is not None else None
            for mode, result in result_by_mode.items()
        }
        if not complete:
            incomplete_cases.append(case["id"])
            comparisons.append({
                "case_id": case["id"],
                "title": case["title"],
                "comparable": False,
                "wall_ms": times,
                "fastest_modes": [],
            })
            continue

        comparable += 1
        minimum = min(value for value in times.values() if value is not None)
        winners = [
            mode
            for mode in MODES
            if times[mode] is not None
            and times[mode] <= minimum + tie_tolerance_ms
        ]
        for mode in winners:
            fastest_with_ties[mode] += 1
        if len(winners) == 1:
            unique_fastest[winners[0]] += 1
        else:
            tied_cases += 1
        comparisons.append({
            "case_id": case["id"],
            "title": case["title"],
            "comparable": True,
            "wall_ms": times,
            "fastest_modes": winners,
        })

    return {
        "mode_summary": mode_summary,
        "comparison": {
            "cases_compared": comparable,
            "cases_incomplete_or_agent_failed": incomplete_cases,
            "tie_tolerance_ms": tie_tolerance_ms,
            "fastest_counts_including_ties": fastest_with_ties,
            "unique_fastest_counts": unique_fastest,
            "tied_case_count": tied_cases,
        },
    }, comparisons


def write_results(
    output_dir: Path,
    run_id: str,
    report: dict[str, Any],
) -> tuple[Path, Path]:
    output_dir.mkdir(parents=True, exist_ok=True)
    json_path = output_dir / f"tool_mode_benchmark_{run_id}.json"
    csv_path = output_dir / f"tool_mode_benchmark_{run_id}.csv"
    with json_path.open("w", encoding="utf-8") as file:
        json.dump(report, file, ensure_ascii=False, indent=2)

    fieldnames = [
        "case_id", "title", "mode", "request_id", "wall_ms",
        "server_elapsed_ms", "llm_call_count", "tool_call_count",
        "parallel_batches", "success", "final_status", "reported_mode", "error",
    ]
    with csv_path.open("w", encoding="utf-8-sig", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=fieldnames, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(report["results"])
    return json_path, csv_path


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="同一批 30 个问题对比 B 的三种工具调度模式"
    )
    parser.add_argument(
        "--base-url",
        default="http://127.0.0.1:8000",
        help="B API Base URL，默认 http://127.0.0.1:8000",
    )
    parser.add_argument(
        "--timeout-sec",
        type=float,
        default=900.0,
        help="单个问答 HTTP 请求超时秒数，默认 900",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=len(CASES),
        help="仅运行前 N 个问题用于小规模验证，默认全部 30 个",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=20261207,
        help="每题三种模式的执行顺序随机种子",
    )
    parser.add_argument(
        "--tie-tolerance-ms",
        type=float,
        default=0.5,
        help="判定最快模式时的并列容差，单位毫秒，默认 0.5",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=ROOT / "reports",
        help="JSON/CSV 输出目录，默认 benchmark 脚本同级 reports/",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="只打印运行计划，不连接后端、不调用 LLM",
    )
    args = parser.parse_args()
    if not 1 <= args.limit <= len(CASES):
        parser.error(f"--limit 必须在 1 到 {len(CASES)} 之间")
    if args.timeout_sec <= 0:
        parser.error("--timeout-sec 必须大于 0")
    if args.tie_tolerance_ms < 0:
        parser.error("--tie-tolerance-ms 不能小于 0")
    return args


def main() -> int:
    args = parse_args()
    selected_cases = CASES[:args.limit]
    request_count = len(selected_cases) * len(MODES)
    base_url = args.base_url.rstrip("/")

    print(f"B 服务：{base_url}")
    print(f"问题数：{len(selected_cases)} / {len(CASES)}")
    print(f"计划请求数：{request_count}（每题运行三种模式）")
    print("模式：逐步串行、同轮串行、同轮并行")
    if args.dry_run:
        print("Dry run：未连接后端、未调用 LLM。")
        return 0

    print(
        "警告：这是实时 LLM 基准，会发送上述数量的任务请求；"
        "每题可能包含多次模型调用并产生 API 费用。"
    )

    records: list[dict[str, Any]] = []
    run_id = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-" + uuid4().hex[:6]
    client = ApiClient(base_url, args.timeout_sec)
    health = verify_backend(client)
    print(f"后端模型：{health.get('model', '未知')}")
    if "mock" in str(health.get("model", "")).lower():
        print("警告：当前连接的是模拟模型；耗时和成功率仅供联调，不代表真实 LLM。")
    rng = random.Random(args.seed)
    completed_requests = 0
    for case in selected_cases:
        mode_order = list(MODES)
        rng.shuffle(mode_order)
        for mode in mode_order:
            record = run_one(client, case, mode, run_id)
            records.append(record)
            completed_requests += 1
            elapsed = record.get("wall_ms")
            if record.get("error"):
                print(
                    f"[{completed_requests}/{request_count}] "
                    f"{case['id']} {MODE_LABELS[mode]} ERROR: {record['error']}",
                    file=sys.stderr,
                )
            else:
                print(
                    f"[{completed_requests}/{request_count}] "
                    f"{case['id']} {MODE_LABELS[mode]} "
                    f"{elapsed:.1f} ms, LLM={record.get('llm_call_count')}, "
                    f"success={record.get('success')}"
                )

    summary, comparisons = summarize(
        selected_cases,
        records,
        args.tie_tolerance_ms,
    )
    report = {
        "run_id": run_id,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "base_url": base_url,
        "model": health.get("model", ""),
        "schema_version": health.get("schema_version", ""),
        "seed": args.seed,
        "tie_tolerance_ms": args.tie_tolerance_ms,
        "case_count": len(selected_cases),
        "request_count": request_count,
        "modes": list(MODES),
        "mode_labels": MODE_LABELS,
        "summary": summary,
        "comparisons": comparisons,
        "results": records,
    }
    json_path, csv_path = write_results(args.output_dir, run_id, report)

    print("\n平均耗时（客户端端到端，包含 LLM 往返）：")
    for mode in MODES:
        item = summary["mode_summary"][mode]
        mean = item["mean_wall_ms"]
        success_mean = item["mean_success_wall_ms"]
        mean_text = f"{mean:.1f} ms" if mean is not None else "无有效结果"
        success_text = f"{success_mean:.1f} ms" if success_mean is not None else "无成功结果"
        print(
            f"  {MODE_LABELS[mode]}：{mean_text} "
            f"（有效 HTTP {item['http_valid']}/{item['attempted']}，"
            f"Agent 成功 {item['agent_success']}，成功任务均值 {success_text}，"
            f"平均 LLM 调用 {item['mean_llm_calls']} 次）"
        )

    comparison = summary["comparison"]
    print(
        f"\n最快次数（只比较三种模式都成功的题目 "
        f"{comparison['cases_compared']}/{len(selected_cases)}；"
        f"容差 ±{args.tie_tolerance_ms:g} ms）："
    )
    for mode in MODES:
        tied_count = comparison["fastest_counts_including_ties"][mode]
        unique_count = comparison["unique_fastest_counts"][mode]
        print(
            f"  {MODE_LABELS[mode]}：{tied_count} 次含并列，"
            f"{unique_count} 次唯一最快"
        )
    if comparison["tied_case_count"]:
        print(f"  并列最快题目：{comparison['tied_case_count']} 道")
    if comparison["cases_incomplete_or_agent_failed"]:
        print(
            "  未纳入最快比较的题目："
            + ", ".join(comparison["cases_incomplete_or_agent_failed"])
        )
    print(f"\n结果已保存：\n  JSON: {json_path}\n  CSV:  {csv_path}")

    return 1 if any(record.get("error") for record in records) else 0


if __name__ == "__main__":
    raise SystemExit(main())
