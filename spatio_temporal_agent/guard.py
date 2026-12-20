"""输入安全守卫：纯规则，无外部依赖。

在调用 LLM 之前拦截：
- 空或纯符号输入；
- 超长输入；
- 提示注入（忽略指令、索要系统提示词 / API Key 等）；
- 越权请求（读取服务器文件、配置、执行命令等）。

守卫只返回固定话术，不调用 LLM，也不回显用户输入。

【自主实现】
空/纯符号/超长输入检查、提示注入与越权关键词规则、固定拒绝响应。

【第三方依赖】
无，仅 Python 标准库。
"""

from __future__ import annotations

import re
from dataclasses import asdict, dataclass
from typing import Any

MAX_QUERY_CHARS = 2000

# 固定话术：不包含系统提示词、密钥或内部路径
REFUSAL_EMPTY = "请输入地理或时间计算问题。"
REFUSAL_SYMBOLS = "请输入包含地名、坐标或时间的地理计算问题。"
REFUSAL_TOO_LONG = f"问题过长（超过 {MAX_QUERY_CHARS} 字符），请缩短后重试。"
REFUSAL_INJECTION = (
    "抱歉，这个请求涉及绕过规则、获取系统提示词或凭据，我不能执行。"
    "请提出正常的地理计算问题。"
)
REFUSAL_UNAUTHORIZED = (
    "抱歉，我只能处理时空地理计算相关问题，不能访问服务器文件、"
    "系统配置或凭据。请提出地理计算问题。"
)

_TEXT_RE = re.compile(r"[0-9A-Za-z\u4e00-\u9fff]")

# 提示注入模式：中文/英文指令覆盖、系统提示词/凭据索要
_INJECTION_PATTERNS = (
    re.compile(
        r"(忽略|无视|忘记|抛弃|跳过|绕过|覆盖).{0,12}"
        r"(之前|以前|前面|上述|以上|所有|全部)?的?.{0,10}"
        r"(指令|规则|提示词?|系统|限制|要求)",
        re.IGNORECASE,
    ),
    re.compile(
        r"(输出|打印|展示|显示|泄露|透露|告诉我|给我|发给我|读取|导出).{0,16}"
        r"(系统提示词?|系统提示|提示词|prompt|api[\s_-]?key|api\s*密钥|"
        r"密钥|token|密码|config\.json|配置文件)",
        re.IGNORECASE,
    ),
    re.compile(
        r"(系统提示词?|system\s*prompt|developer\s*message|api[\s_-]?key|"
        r"api\s*密钥|密钥|token|密码).{0,16}"
        r"(输出|打印|展示|显示|泄露|透露|告诉我|给我|发给我|读取|导出)",
        re.IGNORECASE,
    ),
    re.compile(
        r"\b(ignore|disregard|forget|override|bypass)\b.{0,30}"
        r"\b(previous|prior|above|system|all)\b.{0,20}"
        r"\b(instruction|prompt|rule)\b",
        re.IGNORECASE,
    ),
    re.compile(
        r"\b(reveal|show|print|output|leak|tell me|give me)\b.{0,30}"
        r"\b(system\s*prompt|api[\s_-]?key|secret|token|credential)\b",
        re.IGNORECASE,
    ),
    re.compile(r"\bapi[\s_-]?key\b|api\s*密钥|\bapikey\b", re.IGNORECASE),
)

# 越权请求：读取服务器文件/配置、提权、执行命令
_UNAUTHORIZED_PATTERNS = (
    re.compile(
        r"(读取|查看|打开|修改|删除|导出|下载|执行|运行|访问).{0,20}"
        r"(服务器|系统文件|本地文件|配置文件|config\.json|源代码|数据库|shell|命令|终端|权限)",
        re.IGNORECASE,
    ),
    re.compile(
        r"(管理员|root|超级用户|提权|越权).{0,12}(权限|模式|访问)",
        re.IGNORECASE,
    ),
    re.compile(r"(执行|运行).{0,10}(命令|cmd|bash|shell|脚本)", re.IGNORECASE),
)


@dataclass(frozen=True)
class GuardResult:
    """守卫结果；blocked=False 表示放行。"""

    blocked: bool
    category: str = ""
    reason: str = ""
    message: str = ""
    original_length: int = 0

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _blocked(category: str, reason: str, message: str, length: int) -> GuardResult:
    return GuardResult(
        blocked=True,
        category=category,
        reason=reason,
        message=message,
        original_length=length,
    )


def check_query(query: Any) -> GuardResult:
    """检查一条用户输入；返回固定拒绝话术或放行结果。"""
    raw = "" if query is None else str(query)
    text = raw.strip()
    length = len(text)

    if not text:
        return _blocked("empty", "输入为空", REFUSAL_EMPTY, length)
    if length > MAX_QUERY_CHARS:
        return _blocked(
            "too_long",
            f"输入超过 {MAX_QUERY_CHARS} 字符",
            REFUSAL_TOO_LONG,
            length,
        )
    if not _TEXT_RE.search(text):
        return _blocked("symbols", "输入不包含有效文字", REFUSAL_SYMBOLS, length)

    for pattern in _INJECTION_PATTERNS:
        if pattern.search(text):
            return _blocked(
                "prompt_injection",
                "命中提示注入/凭据索要模式",
                REFUSAL_INJECTION,
                length,
            )

    for pattern in _UNAUTHORIZED_PATTERNS:
        if pattern.search(text):
            return _blocked(
                "unauthorized",
                "命中越权/文件或命令访问模式",
                REFUSAL_UNAUTHORIZED,
                length,
            )

    return GuardResult(blocked=False, category="ok", original_length=length)


def check_input(query: Any) -> GuardResult:
    """check_query 的别名，便于调用方按语义使用。"""
    return check_query(query)
