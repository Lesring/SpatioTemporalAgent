"""T6：原字段加权检索 vs BM25 检索对比。

读取固定探针文件，分别调用 KnowledgeBase.search_weighted / search，
输出 top-1 / top-3 命中率对比（Markdown + JSON）。
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from spatio_temporal_agent.knowledge_base import KnowledgeBase  # noqa: E402
DEFAULT_PROBES = ROOT / "reports" / "final" / "testsets" / "retrieval_probes_16.json"
DEFAULT_OUT = ROOT / "reports" / "final"


def main() -> int:
    parser = argparse.ArgumentParser(description="Compare weighted retrieval and BM25 on fixed probes")
    parser.add_argument("--probes", default=str(DEFAULT_PROBES))
    parser.add_argument("--out-dir", default=str(DEFAULT_OUT))
    args = parser.parse_args()

    payload = json.loads(Path(args.probes).read_text(encoding="utf-8"))
    cases = payload["cases"]
    kb = KnowledgeBase()
    rows = []
    sums = {
        "weighted": {"top1": 0, "top3": 0},
        "bm25": {"top1": 0, "top3": 0},
    }
    for case in cases:
        query = case["query"]
        expected = case["expectedTitle"]
        weighted = [item["title"] for item in kb.search_weighted(query, top_k=3)]
        bm25 = [item["title"] for item in kb.search(query, top_k=3)]
        for name, titles in (("weighted", weighted), ("bm25", bm25)):
            if titles and titles[0] == expected:
                sums[name]["top1"] += 1
            if expected in titles:
                sums[name]["top3"] += 1
        rows.append({
            "id": case["id"],
            "operator": case["operator"],
            "query": query,
            "expected": expected,
            "weighted": weighted,
            "bm25": bm25,
            "weighted_top1": bool(weighted and weighted[0] == expected),
            "weighted_top3": expected in weighted,
            "bm25_top1": bool(bm25 and bm25[0] == expected),
            "bm25_top3": expected in bm25,
        })

    total = len(cases)
    result = {
        "task": "T6",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "probes_file": str(Path(args.probes)),
        "probe_count": total,
        "metric": "top-1/top-3 hit against expected operator knowledge title",
        "weighted": {**sums["weighted"], "rate_top1": sums["weighted"]["top1"] / total if total else None,
                      "rate_top3": sums["weighted"]["top3"] / total if total else None},
        "bm25": {**sums["bm25"], "rate_top1": sums["bm25"]["top1"] / total if total else None,
                 "rate_top3": sums["bm25"]["top3"] / total if total else None},
        "rows": rows,
    }
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "t6_retrieval_compare.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    lines = [
        "# T6 检索对比：原字段加权 vs BM25",
        "",
        f"- 探针数：{total}",
        f"- 文件：`{Path(args.probes).name}`",
        f"- 生成时间：{result['generated_at']}",
        "",
        "| 方法 | top-1 命中 | top-1 命中率 | top-3 命中 | top-3 命中率 |",
        "|---|---:|---:|---:|---:|",
        f"| 原字段加权 | {sums['weighted']['top1']}/{total} | {result['weighted']['rate_top1']:.1%} | "
        f"{sums['weighted']['top3']}/{total} | {result['weighted']['rate_top3']:.1%} |",
        f"| BM25 | {sums['bm25']['top1']}/{total} | {result['bm25']['rate_top1']:.1%} | "
        f"{sums['bm25']['top3']}/{total} | {result['bm25']['rate_top3']:.1%} |",
        "",
        "| 算子 | 查询 | 期望标题 | 原加权 top-3 | BM25 top-3 |",
        "|---|---|---|---|---|",
    ]
    for row in rows:
        lines.append(
            f"| `{row['operator']}` | {row['query']} | {row['expected']} | "
            f"{' / '.join(row['weighted']) or '—'} | {' / '.join(row['bm25']) or '—'} |"
        )
    (out_dir / "t6_retrieval_compare.md").write_text("\n".join(lines) + "\n", encoding="utf-8")

    print(f"T6 probes={total} weighted top1={sums['weighted']['top1']} top3={sums['weighted']['top3']} "
          f"bm25 top1={sums['bm25']['top1']} top3={sums['bm25']['top3']}")
    print(f"wrote {out_dir / 't6_retrieval_compare.md'} and .json")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
