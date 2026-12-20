"""T9：经验快路径开/关对比（离线执行，不调 LLM）。

用法：
  python -m spatio_temporal_agent.benchmark_experience
"""

from __future__ import annotations

import json
import os
import time
from pathlib import Path

from .agent.experience import execute_experience_plan, match_experience, try_experience_path


CASES = [
    "计算上海到北京的距离",
    "上海到杭州的距离",
    "从杭州出发向正北走5公里",
    "从上海出发向正东走10公里",
    "以武汉为中心半径8000米的缓冲区",
    "以上海为中心半径5000米的缓冲区",
    "从上海看北京的方位角",
    "半径改成8000",  # 追问句：不应命中模板
    "今天天气怎么样",  # 无关
]


def main() -> None:
    rows = []
    for q in CASES:
        os.environ["AGENT_EXPERIENCE_PATH"] = "0"
        t0 = time.perf_counter()
        off = try_experience_path(q)
        off_ms = (time.perf_counter() - t0) * 1000

        os.environ["AGENT_EXPERIENCE_PATH"] = "1"
        t1 = time.perf_counter()
        on = try_experience_path(q)
        on_ms = (time.perf_counter() - t1) * 1000

        plan = match_experience(q)
        exec_ms = None
        if plan is not None:
            t2 = time.perf_counter()
            raw = execute_experience_plan(plan)
            exec_ms = (time.perf_counter() - t2) * 1000
            operators = [tc["operator"] for tc in raw["tool_calls_made"]]
        else:
            operators = []

        rows.append({
            "query": q,
            "off_hit": off is not None,
            "on_hit": on is not None,
            "rule": plan.rule_id if plan else None,
            "operators": operators,
            "off_probe_ms": round(off_ms, 3),
            "on_probe_ms": round(on_ms, 3),
            "exec_ms": None if exec_ms is None else round(exec_ms, 3),
        })

    on_hits = sum(1 for r in rows if r["on_hit"])
    off_hits = sum(1 for r in rows if r["off_hit"])
    matched = [r for r in rows if r["rule"]]
    summary = {
        "total": len(rows),
        "off_hits": off_hits,
        "on_hits": on_hits,
        "template_candidates": len(matched),
        "on_hit_rate": round(on_hits / len(rows), 3),
        "off_hit_rate": round(off_hits / len(rows), 3),
        "avg_exec_ms": round(
            sum(r["exec_ms"] for r in matched if r["exec_ms"] is not None) / max(1, len(matched)),
            3,
        ),
        "rows": rows,
    }

    out_dir = Path(__file__).resolve().parents[1] / "reports"
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / "experience_on_off.json"
    out_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: summary[k] for k in summary if k != "rows"}, ensure_ascii=False, indent=2))
    print(f"wrote {out_path}")


if __name__ == "__main__":
    main()
