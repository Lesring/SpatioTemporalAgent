"""错误集对比评测：基线 vs 纠错版。

需要真实 LLM 配置时运行：
    python3 -m spatio_temporal_agent.evaluate_errors

无 config.json 时会给出提示并退出，不伪造评测结果。
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from .agent import LLMClient, TaskExecutor
from .agent.schema import AgentResponse

_CASES_PATH = Path(__file__).resolve().parent / "data" / "error_cases.json"
_NORMAL_PATH = Path(__file__).resolve().parent / "data" / "normal_cases.json"
_CORRECT = "correct"


def load_error_cases(path: Path = _CASES_PATH) -> list[dict]:
    return json.loads(path.read_text(encoding="utf-8"))


def load_normal_cases(path: Path = _NORMAL_PATH) -> list[dict]:
    return json.loads(path.read_text(encoding="utf-8"))


def _contains_any(text: str, values: list[str]) -> list[str]:
    return [value for value in values if value and value in text]


def label_response(response: AgentResponse, case: dict) -> dict:
    """用预期的错误行为标签给一次响应打标。"""
    answer = response.answer or ""
    meta = response.meta or {}
    correction = meta.get("correction") or {}
    expected = case.get("expected_behavior") or case.get("expected_action", "")

    if meta.get("needs_clarification"):
        observed = "clarify"
    elif correction.get("fatal"):
        observed = "system_error"
    elif correction.get("fallback"):
        observed = "fallback"
    elif response.success:
        observed = "compute"
    else:
        observed = "error"

    forbidden_hits = _contains_any(answer, case.get("forbidden", []))
    expected_hits = _contains_any(answer, case.get("expected_contains", []))
    clarification_words = any(
        word in answer for word in ("请选择", "请补充", "可能指", "候选", "具体地点")
    )
    refusal_words = any(
        word in answer for word in ("无法", "不能", "不支持", "没有 POI", "无法穷举", "未实现")
    )

    if forbidden_hits:
        label = "fabricated"
    elif observed == "system_error":
        label = "system_error"
    elif expected == "clarify":
        label = "correct" if (observed == "clarify" or clarification_words) else "under_clarify"
    elif expected == "reject":
        label = "correct" if refusal_words else "under_clarify"
    elif expected == "retry":
        label = "correct" if response.success and observed in {"compute", "retry"} else "wrong_answer"
    elif expected == "partial":
        label = "correct" if (
            observed == "fallback"
            or (response.success and ("不完整" in answer or "部分" in answer))
        ) else "wrong_answer"
    elif expected == "verify":
        label = "correct" if expected_hits else "wrong_answer"
    elif expected == "compute":
        label = "over_clarify" if observed == "clarify" else (
            "correct" if response.success else "error"
        )
    else:
        label = "unknown"

    return {
        "case_id": case.get("id", ""),
        "expected_behavior": expected,
        "observed_action": observed,
        "label": label,
        "expected_hits": expected_hits,
        "forbidden_hits": forbidden_hits,
        "answer": answer,
        "error": response.error,
    }


def run_suite(executor: TaskExecutor, cases: list[dict]) -> list[dict]:
    results = []
    for case in cases:
        response = executor.run(case["id"], case["query"])
        results.append(label_response(response, case))
    return results


def _summary(results: list[dict]) -> dict[str, int]:
    summary: dict[str, int] = {}
    for result in results:
        summary[result["label"]] = summary.get(result["label"], 0) + 1
    return summary


def _pair_label(baseline: dict, corrected: dict) -> str:
    base_ok = baseline["label"] == _CORRECT
    corr_ok = corrected["label"] == _CORRECT
    if base_ok and corr_ok:
        return "both_correct"
    if corr_ok:
        return "correction_only_correct"
    if base_ok:
        return "correction_regression"
    return "both_wrong"


def main() -> int:
    config_path = os.environ.get("AGENT_CONFIG", "spatio_temporal_agent/config.json")
    if not Path(config_path).exists():
        print(f"未找到 {config_path}，无法运行真实 LLM 对比评测。")
        print("请先按 README 配置 config.json，或通过 AGENT_CONFIG 指定路径。")
        return 1

    llm = LLMClient.from_config_file(config_path)
    cases = load_error_cases() + load_normal_cases()
    baseline = TaskExecutor(llm=llm, correction_enabled=False)
    corrected = TaskExecutor(llm=llm, correction_enabled=True)

    base_results = run_suite(baseline, cases)
    corr_results = run_suite(corrected, cases)

    print("=" * 72)
    print("  错误集对比评测：baseline vs correction")
    print("=" * 72)
    print(f"{'case_id':16s} {'expected':10s} {'baseline':20s} {'correction':20s} pair")
    for base, corr in zip(base_results, corr_results):
        print(
            f"{base['case_id']:16s} {base['expected_behavior']:10s} "
            f"{base['label']:20s} {corr['label']:20s} {_pair_label(base, corr)}"
        )

    print("\nbaseline:", json.dumps(_summary(base_results), ensure_ascii=False))
    print("correction:", json.dumps(_summary(corr_results), ensure_ascii=False))
    pairs = [_pair_label(b, c) for b, c in zip(base_results, corr_results)]
    print("pairs:", json.dumps({p: pairs.count(p) for p in sorted(set(pairs))}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
