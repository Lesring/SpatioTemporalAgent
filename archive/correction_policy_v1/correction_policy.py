"""错误分级、批量诊断和纠错策略。

原则：
- fatal：进程/服务无法安全继续，B 不再交给 LLM 重试；
- task_error：当前任务无法完成，但服务正常，由 B 澄清或说明；
- recoverable：局部可恢复，限次重试失败项；
- ambiguous：地名有多个候选，直接让用户选择。
"""

from __future__ import annotations

import json
import re
from collections import defaultdict
from typing import Any, Optional


_RETRYABLE_KINDS = {"invalid_argument", "rate_limited", "network_error"}
_NUMBER_RE = re.compile(r"-?\d[\d,]*(?:\.\d+)?")


def _numbers(text: str) -> list[float]:
    values: list[float] = []
    for raw in _NUMBER_RE.findall(text or ""):
        try:
            values.append(float(raw.replace(",", "")))
        except ValueError:
            continue
    return values


def verify_answer(answer: str, made: list[dict]) -> dict:
    """轻量检查最终回答与单个数值型工具结果是否一致。"""
    if not answer or not answer.strip():
        return {"status": "retry", "message": "最终回答为空，请基于工具结果重写。"}

    numeric_results: list[tuple[float, str, str]] = []
    for record in made:
        result = record.get("result") or {}
        if not result.get("success", True):
            continue
        value = result.get("result")
        unit = result.get("unit")
        if isinstance(value, (int, float)) and unit in {"米", "平方米"}:
            numeric_results.append((float(value), unit, record.get("operator", "")))

    # 多结果时不做自动判断，避免把多个子答案误判成不一致
    if len(numeric_results) != 1:
        return {"status": "ok"}

    value, unit, _ = numeric_results[0]
    expected = [value]
    if unit == "米":
        expected.append(value / 1000.0)
    elif unit == "平方米":
        expected.append(value / 1_000_000.0)

    answer_numbers = _numbers(answer)
    if not answer_numbers:
        return {"status": "ok"}

    for number in answer_numbers:
        for target in expected:
            if abs(number - target) <= max(abs(target) * 0.02, 1.0):
                return {"status": "ok"}

    return {
        "status": "retry",
        "message": (
            f"最终回答中的数值与工具结果不一致（工具值 {value:g} {unit}）。"
            "请直接使用工具结果重写，不要改数值。"
        ),
    }


def _signature(record: dict) -> str:
    return json.dumps(
        [record.get("operator", ""), record.get("args", {})],
        ensure_ascii=False,
        sort_keys=True,
        default=str,
    )


def _diagnose_record(record: dict) -> dict:
    result = record.get("result") or {}
    operator = record.get("operator") or result.get("operator", "")
    if result.get("success", True):
        return {
            "status": "ok",
            "operator": operator,
            "args": record.get("args", {}),
            "result": result,
        }

    kind = result.get("error_kind") or "tool_error"
    severity = result.get("severity")
    if severity is None:
        severity = "recoverable" if kind in _RETRYABLE_KINDS else "task_error"
    retryable = bool(result.get("retryable", severity == "recoverable" and kind in _RETRYABLE_KINDS))

    if severity == "fatal":
        status = "fatal"
    elif kind == "ambiguous":
        status = "clarify"
    elif severity == "recoverable" and retryable:
        status = "retry"
    else:
        status = "task_error"

    return {
        "status": status,
        "operator": operator,
        "args": record.get("args", {}),
        "result": result,
        "error_kind": kind,
        "severity": severity,
        "retryable": retryable,
        "error": result.get("error", ""),
        "hint": result.get("hint", ""),
        "candidates": result.get("candidates", []),
        "place": result.get("place", ""),
        "signature": _signature(record),
    }


def diagnose_batch(made: list[dict]) -> dict:
    """按 tool_call 逐个诊断；返回整批的处置建议。"""
    items = [_diagnose_record(record) for record in made]
    fatal = [item for item in items if item["status"] == "fatal"]
    clarify = [item for item in items if item["status"] == "clarify"]
    retryable = [item for item in items if item["status"] == "retry"]
    task_errors = [item for item in items if item["status"] == "task_error"]

    if fatal:
        status = "fatal"
        failed = fatal
    elif clarify:
        status = "clarify"
        failed = clarify + task_errors
    elif retryable:
        status = "retry"
        failed = retryable
    elif task_errors:
        status = "task_error"
        failed = task_errors
    else:
        status = "ok"
        failed = []

    candidates: list[dict] = []
    for item in clarify:
        candidates.extend(item.get("candidates") or [])

    return {
        "status": status,
        "items": items,
        "failed": failed,
        "candidates": candidates,
        "message": _summarize(failed),
    }


def _summarize(failed: list[dict]) -> str:
    if not failed:
        return ""
    lines = []
    for item in failed:
        error = item.get("error") or "未知错误"
        lines.append(
            f"{item.get('operator')}: {error} "
            f"(error_kind={item.get('error_kind')}, severity={item.get('severity')})"
        )
    return "；".join(lines)


class CorrectionPolicy:
    """限制重试次数，并生成澄清/兜底文本。"""

    def __init__(
        self,
        max_retries_per_signature: int = 1,
        max_total_retries: int = 3,
        max_answer_retries: int = 1,
    ):
        self.max_retries_per_signature = max_retries_per_signature
        self.max_total_retries = max_total_retries
        self.max_answer_retries = max_answer_retries
        self._attempts: dict[str, int] = defaultdict(int)
        self._total_retries = 0
        self._answer_retries = 0
        self._task_error_signatures: set[str] = set()

    @property
    def retry_count(self) -> int:
        return self._total_retries

    def can_retry(self, diagnosis: dict) -> bool:
        if diagnosis.get("status") != "retry":
            return False
        if self._total_retries >= self.max_total_retries:
            return False
        return any(
            self._attempts[item["signature"]] < self.max_retries_per_signature
            for item in diagnosis.get("failed", [])
            if item.get("retryable")
        )

    def record_retry(self, diagnosis: dict) -> None:
        for item in diagnosis.get("failed", []):
            if item.get("retryable"):
                self._attempts[item["signature"]] += 1
        self._total_retries += 1

    def can_retry_answer(self) -> bool:
        return self._answer_retries < self.max_answer_retries

    def record_answer_retry(self) -> None:
        self._answer_retries += 1

    def can_continue_task_error(self, diagnosis: dict) -> bool:
        """同一个确定性任务错误只允许交给 LLM 解释一次。"""
        keys = [
            item["signature"]
            for item in diagnosis.get("failed", [])
            if item.get("status") == "task_error"
        ]
        return any(key not in self._task_error_signatures for key in keys)

    def record_task_error(self, diagnosis: dict) -> None:
        for item in diagnosis.get("failed", []):
            if item.get("status") == "task_error":
                self._task_error_signatures.add(item["signature"])

    def feedback(self, diagnosis: dict) -> str:
        lines = [
            "上一轮工具结果存在错误。只处理失败项，不要重复已成功的调用；"
            "不要猜测坐标或数值。"
        ]
        for item in diagnosis.get("failed", []):
            lines.append(
                f"- {item.get('operator')} 参数={item.get('args')} "
                f"错误={item.get('error')} "
                f"error_kind={item.get('error_kind')} "
                f"可重试={item.get('retryable')} "
                f"提示={item.get('hint')}"
            )
        lines.append("如果无法修正，请如实说明原因并请用户补充信息。")
        return "\n".join(lines)

    def clarification_answer(self, diagnosis: dict) -> str:
        candidates = diagnosis.get("candidates") or []
        place = next((item.get("place") for item in diagnosis.get("failed", []) if item.get("place")), "")
        prefix = f"“{place}”可能存在多个位置" if place else "地名可能存在多个位置"
        lines = [f"{prefix}，请补充具体行政区/城市后再计算："]
        for i, candidate in enumerate(candidates[:5], 1):
            label = candidate.get("display_name") or candidate.get("name") or "未知地点"
            lines.append(f"{i}. {label}")
        lines.append("请回复具体地点；确认前不会继续计算距离/面积。")
        return "\n".join(lines)

    def task_error_answer(self, diagnosis: dict) -> str:
        message = diagnosis.get("message") or "当前请求无法完成"
        return f"无法完成该计算：{message}。请补充或修正信息后重试。"

    def fallback_answer(self, diagnosis: dict) -> str:
        message = diagnosis.get("message") or "多次尝试后仍失败"
        return f"已停止自动重试：{message}。请补充参数、换一种问法，或稍后再试。"
