"""T9：经验快路径开/关对比（离线匹配口径）。

读取固定测试集，对比“经验快路径关闭（off，命中必然为 0）”与“开启（on）”
的模板命中数量、命中率和算子链；不调用 LLM。
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from spatio_temporal_agent.agent.experience import match_experience  # noqa: E402

DEFAULT_CASES = ROOT / "reports" / "final" / "testsets" / "c_default_100.json"
DEFAULT_TEMPLATES = ROOT / "reports" / "final" / "testsets" / "experience_templates_9.json"
DEFAULT_OUT = ROOT / "reports" / "final"


def main() -> int:
    parser = argparse.ArgumentParser(description="T9 experience fast-path on/off comparison")
    parser.add_argument("--testset", default=str(DEFAULT_CASES))
    parser.add_argument("--templates", default=str(DEFAULT_TEMPLATES))
    parser.add_argument("--out-dir", default=str(DEFAULT_OUT))
    args = parser.parse_args()

    case_payload = json.loads(Path(args.testset).read_text(encoding="utf-8"))
    cases = case_payload["cases"]
    template_payload = json.loads(Path(args.templates).read_text(encoding="utf-8"))
    templates = template_payload["cases"]

    rows = []
    by_category = Counter()
    by_category_hit = Counter()
    for case in cases:
        query = case["query"]
        t0 = time.perf_counter()
        plan = match_experience(query)
        elapsed_ms = (time.perf_counter() - t0) * 1000
        hit = plan is not None
        by_category[case["category"]] += 1
        if hit:
            by_category_hit[case["category"]] += 1
        rows.append({
            "id": case["id"],
            "category": case["category"],
            "query": query,
            "off_hit": False,
            "on_hit": hit,
            "rule": plan.rule_id if plan else None,
            "operators": [s.get("op") for s in plan.formula_steps] if plan else [],
            "match_ms": round(elapsed_ms, 4),
        })

    template_rows = []
    template_hits = 0
    template_expected = 0
    for case in templates:
        plan = match_experience(case["query"])
        hit = plan is not None
        expected = bool(case.get("expectedHit"))
        template_hits += int(hit)
        template_expected += int(expected)
        template_rows.append({
            "id": case["id"],
            "query": case["query"],
            "expected_hit": expected,
            "on_hit": hit,
            "rule": plan.rule_id if plan else None,
            "operators": [s.get("op") for s in plan.formula_steps] if plan else [],
        })

    total = len(cases)
    on_hits = sum(1 for r in rows if r["on_hit"])
    result = {
        "task": "T9",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "testset_file": str(Path(args.testset)),
        "templates_file": str(Path(args.templates)),
        "scope": "offline template matching; no LLM call; off mode is disabled by construction",
        "total": total,
        "off_hits": 0,
        "off_hit_rate": 0.0,
        "on_hits": on_hits,
        "on_hit_rate": on_hits / total if total else None,
        "by_category": {
            cat: {
                "total": by_category[cat],
                "on_hits": by_category_hit[cat],
                "on_hit_rate": by_category_hit[cat] / by_category[cat] if by_category[cat] else None,
            }
            for cat in sorted(by_category)
        },
        "template_probes": {
            "total": len(templates),
            "expected_hits": template_expected,
            "on_hits": template_hits,
            "matched_template_expectation": sum(
                1 for r in template_rows if r["expected_hit"] == r["on_hit"]
            ),
            "rows": template_rows,
        },
        "rows": rows,
    }
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "t9_experience_compare.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    lines = [
        "# T9 经验快路径开/关对比（离线匹配）",
        "",
        f"- 测试集：`{Path(args.testset).name}`（{total} 条）",
        f"- 模板专项：`{Path(args.templates).name}`（{len(templates)} 条）",
        f"- 生成时间：{result['generated_at']}",
        "- 口径：只测模板匹配，不调用 LLM；off 表示经验路径关闭，命中率按 0 计。",
        "",
        "| 模式 | 命中条数 | 命中率 |",
        "|---|---:|---:|",
        f"| off（关闭） | 0/{total} | 0.0% |",
        f"| on（开启） | {on_hits}/{total} | {on_hits / total:.1%} |" if total else "| on（开启） | 0/0 | — |",
        "",
        "## 分类命中",
        "",
        "| 类别 | 总数 | 命中 | 命中率 |",
        "|---|---:|---:|---:|",
    ]
    for cat in sorted(by_category):
        n = by_category[cat]
        h = by_category_hit[cat]
        lines.append(f"| {cat} | {n} | {h} | {h / n:.1%} |")
    lines += [
        "",
        "## 命中的 100 条测试集用例",
        "",
        "| ID | 类别 | 查询 | 规则 | 算子链 |",
        "|---|---|---|---|---|",
    ]
    for row in rows:
        if not row["on_hit"]:
            continue
        lines.append(
            f"| `{row['id']}` | {row['category']} | {row['query']} | `{row['rule']}` | "
            f"{' → '.join(row['operators'])} |"
        )
    if not on_hits:
        lines.append("| — | — | — | — | — |")
    lines += [
        "",
        "## 9 条模板/对照专项",
        "",
        f"- 预计命中 {template_expected} 条，实际命中 {template_hits} 条；"
        f"与预计一致 {result['template_probes']['matched_template_expectation']}/{len(templates)} 条。",
        "",
        "| ID | 查询 | 预计命中 | 实际命中 | 规则 |",
        "|---|---|---|---|---|",
    ]
    for row in template_rows:
        lines.append(
            f"| {row['id']} | {row['query']} | {'是' if row['expected_hit'] else '否'} | "
            f"{'是' if row['on_hit'] else '否'} | `{row['rule']}` |"
        )
    (out_dir / "t9_experience_compare.md").write_text("\n".join(lines) + "\n", encoding="utf-8")

    print(f"T9 total={total} on_hits={on_hits} rate={(on_hits / total if total else 0):.1%} "
          f"template_hits={template_hits}/{template_expected}")
    print(f"wrote {out_dir / 't9_experience_compare.md'} and .json")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
