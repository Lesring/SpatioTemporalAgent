"""错误分级、批量诊断和最终回答数值校验。

本模块只包含确定性函数，不自动重试、不自动澄清、不修改最终回答。
运行时是否继续计算、是否向用户追问，由 B 的调用方决定。
"""

from __future__ import annotations

import json
import re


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
    """检查最终回答与单个数值型工具结果是否一致。

    只返回判定结果，不触发重试。多个数值结果时不自动判断，避免误判。
    """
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
    retryable = bool(
        result.get(
            "retryable",
            severity == "recoverable" and kind in _RETRYABLE_KINDS,
        )
    )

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
    """按 tool_call 逐个诊断；只返回处置建议，不执行处置。"""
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
