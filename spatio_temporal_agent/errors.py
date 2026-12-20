"""错误来源分类与 A 工具错误格式。

三类错误来源：
- ``system``：系统自身或依赖无法完成预期工作；内部异常按普通程序处理，
  外接在线知识库错误标记 ``handled_by=llm``，由 B 的 LLM 向用户解释；
- ``llm``：B 的 LLM 调用 A 工具时参数/算子选择错误，A 返回可纠正的错误说明；
- ``user``：用户请求不合逻辑、信息不足或超出系统能力，由 B 的 LLM 向用户解释。

工具失败结果统一包含：
``success``、``operator``、``error``、``error_type``、``error_source``、
``retryable``、``hint``，可选 ``candidates`` / ``details``。

【自主实现】
错误来源分类、统一工具错误结构和提示语。

【第三方依赖】
无。
"""

from __future__ import annotations

from typing import Any


SYSTEM = "system"
LLM = "llm"
USER = "user"


class LLMApiError(Exception):
    """B 的 LLM API 调用失败；由程序直接反馈用户，不进入纠错循环。"""

    def __init__(self, message: str, *, status_code: int | None = None):
        super().__init__(message)
        self.status_code = status_code

_ERROR_META: dict[str, tuple[str, bool, str]] = {
    # error_type: (error_source, retryable, hint)
    "invalid_argument": (
        LLM,
        True,
        "请修正参数类型或取值范围后重试，不要猜测坐标或数值。",
    ),
    "unknown_operator": (
        LLM,
        True,
        "工具名不存在，请改用已注册的工具。",
    ),
    "invalid_tool_call": (
        LLM,
        True,
        "工具调用格式不合法，请按工具 schema 重新调用。",
    ),
    "ambiguous_input": (
        USER,
        False,
        "地名或输入存在多个候选，请让用户选择具体地点后再计算。",
    ),
    "not_found": (
        USER,
        False,
        "地名确实无法解析，请让用户提供经纬度或更具体的地址。",
    ),
    "unsupported": (
        USER,
        False,
        "当前能力不支持该请求，请说明能力边界并给出替代方案。",
    ),
    "user_error": (
        USER,
        False,
        "用户请求不合理、信息不足或超出范围，请向用户解释并给出修改建议。",
    ),
    "online_kb_unavailable": (
        SYSTEM,
        False,
        "外接在线知识库无法使用；请告知用户当前无法查询在线知识库，"
        "改用本地已收录地名或请用户提供经纬度，不要猜测。",
    ),
    "llm_api_error": (
        SYSTEM,
        False,
        "LLM API 调用失败；请直接提示用户 API 暂时不可用，稍后重试。",
    ),
    "system_error": (
        SYSTEM,
        False,
        "系统内部错误，停止当前任务并记录日志，不要交给 LLM 纠正。",
    ),
    "internal_error": (
        SYSTEM,
        False,
        "算子内部异常，停止当前计算并记录日志。",
    ),
}

_LEGACY_KIND_ALIASES = {
    "ambiguous": "ambiguous_input",
    "invalid_argument": "invalid_argument",
    "unknown_operator": "unknown_operator",
    "not_found": "not_found",
    "unsupported": "unsupported",
    "rate_limited": "online_kb_unavailable",
    "network_error": "online_kb_unavailable",
    "unavailable": "online_kb_unavailable",
    "blocked": "online_kb_unavailable",
    "internal_error": "internal_error",
}


_ERROR_HANDLED_BY = {
    "llm_api_error": "program",
    "system_error": "program",
    "internal_error": "program",
    "online_kb_unavailable": "llm",
}


def handled_by(error_type: str) -> str:
    """返回该错误应由程序停止还是交给 B 的 LLM 解释。"""
    if error_type in _ERROR_HANDLED_BY:
        return _ERROR_HANDLED_BY[error_type]
    source, _, _ = error_meta(error_type)
    return "program" if source == SYSTEM else "llm"


def error_meta(error_type: str) -> tuple[str, bool, str]:
    """返回 (error_source, retryable, hint)。未知类型按 LLM 参数错误处理。"""
    return _ERROR_META.get(
        error_type,
        (LLM, True, "请检查工具调用参数后重试。"),
    )


def error_info(
    error_type: str,
    message: str,
    *,
    error_source: str | None = None,
    retryable: bool | None = None,
    hint: str | None = None,
) -> dict[str, Any]:
    """构造不依赖 AgentResponse 的错误摘要，供 meta/API 使用。"""
    source, retry, default_hint = error_meta(error_type)
    return {
        "error_type": error_type,
        "error_source": error_source or source,
        "retryable": retry if retryable is None else retryable,
        "error": message,
        "hint": hint or default_hint,
        "handled_by": handled_by(error_type),
    }


def tool_error(
    error_type: str,
    message: str,
    *,
    operator: str = "",
    error_source: str | None = None,
    retryable: bool | None = None,
    hint: str | None = None,
    handled_by_override: str | None = None,
    **extra: Any,
) -> dict[str, Any]:
    """构造 A 工具的标准失败结果。"""
    payload = {
        "success": False,
        "operator": operator,
        **error_info(
            error_type,
            message,
            error_source=error_source,
            retryable=retryable,
            hint=hint,
        ),
    }
    if handled_by_override:
        payload["handled_by"] = handled_by_override
    payload.update(extra)
    return payload


def classify_exception(operator: str, exc: BaseException) -> dict[str, Any]:
    """把算子抛出的异常转换为 LLM 错误或系统错误。"""
    if isinstance(exc, (ValueError, TypeError, KeyError, IndexError)):
        return tool_error(
            "invalid_argument",
            f"算子 {operator} 参数错误: {exc}",
            operator=operator,
        )
    return tool_error(
        "system_error",
        f"算子 {operator} 内部异常: {type(exc).__name__}: {exc}",
        operator=operator,
    )


def normalize_tool_error(name: str, result: Any) -> dict[str, Any]:
    """给算子失败结果补齐标准字段；成功结果原样返回。"""
    if not isinstance(result, dict):
        return tool_error(
            "system_error",
            f"算子 {name} 返回了非 dict 结果",
            operator=name,
        )

    result.setdefault("operator", name)
    if result.get("success", True):
        return result

    raw_type = result.get("error_type") or result.get("error_kind") or "invalid_argument"
    error_type = _LEGACY_KIND_ALIASES.get(raw_type, raw_type)
    source, retry, default_hint = error_meta(error_type)
    message = result.get("error") or result.get("message") or "未知错误"

    result["error_type"] = error_type
    result["error_source"] = result.get("error_source") or source
    result["retryable"] = retry if "retryable" not in result else bool(result["retryable"])
    result["hint"] = result.get("hint") or default_hint
    result["handled_by"] = result.get("handled_by") or handled_by(error_type)
    result["error"] = message

    # 旧字段不再作为 active 契约的一部分
    result.pop("error_kind", None)
    result.pop("severity", None)
    return result


def is_system_error(result: Any) -> bool:
    return (
        isinstance(result, dict)
        and not result.get("success", True)
        and result.get("error_source") == SYSTEM
    )


def stops_agent(result: Any) -> bool:
    """系统错误默认停止；外接在线知识库错误交给 LLM 向用户解释。"""
    return is_system_error(result) and result.get("handled_by") != "llm"
