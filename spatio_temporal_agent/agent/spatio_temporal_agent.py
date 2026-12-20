"""时空地理计算智能体核心。

智能体流程：
1. 接收用户自然语言输入
2. 检索领域知识库，构建上下文
3. 调用 LLM（带 tools），让模型判断需要调用哪些算子
4. 执行算子（同轮多工具可并行），将结果返回给 LLM
5. LLM 组织最终自然语言回答

【自主实现】
LLM 工具循环、工具调用解析、纠错、经验路径回退、会话上下文注入和结果封装。

【第三方依赖】
DeepSeek / OpenAI 兼容 LLM API（通过 agent/llm_client.py）。
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Optional

from ..errors import error_info, stops_agent
from ..knowledge_base import KnowledgeBase
from ..operators.registry import call_operator, get_all_schemas, list_operator_names
from .experience import try_experience_path
from .llm_client import LLMClient
from .parallel import execute_tool_calls

_ERROR_GUIDANCE_PATH = Path(__file__).resolve().parents[1] / "prompts" / "AGENT.md"


def _read_error_guidance() -> str:
    try:
        return _ERROR_GUIDANCE_PATH.read_text(encoding="utf-8")
    except OSError:
        return "错误处理规范文件缺失；遇到工具失败时如实说明，不要猜测数据。"


# 提示词是静态配置，只在模块加载时读取一次；修改后重启服务生效。
_ERROR_GUIDANCE = _read_error_guidance()


TOOL_MODES = ("step_serial", "batch_serial", "batch_parallel")


def resolve_tool_mode(
    tool_mode: Optional[str],
    parallel_tools: Optional[bool],
    default_parallel: bool,
) -> str:
    if tool_mode is not None and parallel_tools is not None:
        raise ValueError("tool_mode 与 parallel_tools 不能同时指定")
    if tool_mode is not None:
        if tool_mode not in TOOL_MODES:
            raise ValueError(f"tool_mode 必须是以下之一：{', '.join(TOOL_MODES)}")
        return tool_mode
    if parallel_tools is not None:
        return "batch_parallel" if parallel_tools else "step_serial"
    return "batch_parallel" if default_parallel else "step_serial"


def _strip_tool_call_artifacts(text: str) -> str:
    """清洗 LLM 误把工具调用混进最终回答的文本。"""
    if not text or not text.strip():
        return text
    names = list_operator_names()
    lines = []
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        if re.match(r"^[•\-\*\s]*\[?[A-Za-z_]+\(", stripped):
            continue
        if stripped.startswith(("【参数】", "【输出】", "【结果】")):
            continue
        if any(n in stripped for n in names) and (
            stripped.startswith(n) or f"({n}" in stripped or f"{n}(" in stripped
        ):
            if len(stripped) < 120 and any(
                k in stripped for k in ("resolve_place", "haversine", "bearing", "buffer", "【")
            ):
                continue
        lines.append(line)
    cleaned = "\n".join(lines).strip()
    if not cleaned:
        return "（计算未完成：LLM 输出中未包含有效的自然语言总结，请简化问题或分步提问。）"
    return cleaned


class SpatioTemporalAgent:
    """时空地理计算智能体。"""

    def __init__(
        self,
        llm: LLMClient,
        kb: Optional[KnowledgeBase] = None,
        max_tool_rounds: int = 8,
        max_tool_calls: int = 20,
        parallel_tools: bool = True,
        parallel_workers: int = 8,
        max_corrections: int = 1,
    ):
        self.llm = llm
        self.kb = kb or KnowledgeBase()
        self.max_tool_rounds = max_tool_rounds
        self.max_tool_calls = max_tool_calls
        self.parallel_tools = parallel_tools
        self.parallel_workers = max(1, parallel_workers)
        self.max_corrections = max(0, int(max_corrections))
        self._tools = get_all_schemas()

    def ask(
        self,
        user_input: str,
        *,
        parallel_tools: Optional[bool] = None,
        tool_mode: Optional[str] = None,
        history_messages: Optional[list[dict]] = None,
        session_hint: str = "",
        use_experience: Optional[bool] = None,
        use_knowledge: bool = True,
        use_tools: bool = True,
        max_corrections: Optional[int] = None,
    ) -> dict:
        """处理用户输入，返回完整执行结果。

        tool_mode 为本次请求选择的调度策略。parallel_tools 保留为旧调用方兼容参数。
        history_messages / session_hint：多轮记忆（T8），省略时与旧行为一致。
        use_experience：经验快路径（T9）；None 时读环境变量 AGENT_EXPERIENCE_PATH（默认关）。
        use_knowledge / use_tools / max_corrections：仅供消融实验；默认值等价于正常路径。

        返回 dict：
        - answer / tool_calls_made / kb_context / kb_hits
        - parallel_stats: 各轮并行执行统计汇总
        """
        mode = resolve_tool_mode(tool_mode, parallel_tools, self.parallel_tools)
        effective_corrections = (
            self.max_corrections if max_corrections is None else max(0, int(max_corrections))
        )
        if not use_tools:
            return self._ask_pure_llm(
                user_input,
                mode,
                history_messages=history_messages,
                session_hint=session_hint,
            )

        # T9：可选经验快路径（默认关闭）；命中则跳过 LLM 工具循环
        if use_experience is not False:
            from .experience import experience_enabled

            enabled = use_experience is True or experience_enabled()
            if enabled and not history_messages:
                # 有多轮历史时交给 LLM，避免模板误吞「再算一个」等追问
                exp = try_experience_path(user_input, force=True)
                if exp is not None and any(
                    not (tc.get("result") or {}).get("success", True)
                    for tc in exp.get("tool_calls_made") or []
                ):
                    # 规则命中了但算子执行失败（例如地名槽位实际是坐标或写法异常），
                    # 不直接把失败话术当最终答案，回退到 LLM 工具循环再判断一次。
                    exp = None
                if exp is not None:
                    if use_knowledge:
                        kb_hits = self.kb.search(user_input)
                        kb_context = self.kb.build_context(user_input)
                    else:
                        kb_hits, kb_context = [], ""
                    exp["kb_hits"] = kb_hits
                    exp["kb_context"] = kb_context
                    return exp

        parallel_enabled = mode == "batch_parallel"
        step_serial = mode == "step_serial"
        if use_knowledge:
            kb_hits = self.kb.search(user_input)
            kb_context = self.kb.build_context(user_input)
        else:
            kb_hits, kb_context = [], ""

        system_prompt = self._build_system_prompt(
            kb_context,
            mode,
            session_hint=session_hint,
            max_corrections=effective_corrections,
        )
        messages: list[dict] = [
            {"role": "system", "content": system_prompt},
        ]
        if history_messages:
            messages.extend(history_messages)
        messages.append({"role": "user", "content": user_input})

        tool_calls_made: list[dict] = []
        round_stats: list[dict] = []
        llm_call_count = 0
        serial_tool_calls_trimmed = 0
        round_limit = (
            self.max_tool_rounds
            if not step_serial
            else max(self.max_tool_rounds, self.max_tool_calls)
        )

        for _ in range(round_limit):
            llm_call_count += 1
            resp = self.llm.chat(messages, tools=self._tools)
            msg = resp["message"]
            tool_calls = resp.get("tool_calls") or []

            if not tool_calls:
                answer = _strip_tool_call_artifacts(msg.get("content") or "")
                return self._pack(
                    answer, tool_calls_made, kb_context, kb_hits, round_stats,
                    mode, llm_call_count, serial_tool_calls_trimmed,
                    experience_hit=False,
                )

            if step_serial and len(tool_calls) > 1:
                serial_tool_calls_trimmed += len(tool_calls) - 1
                tool_calls = tool_calls[:1]

            messages.append({
                "role": "assistant",
                "content": msg.get("content"),
                "tool_calls": tool_calls,
            })

            remaining = self.max_tool_calls - len(tool_calls_made)
            made, tool_msgs, stats = execute_tool_calls(
                tool_calls,
                call_fn=call_operator,
                max_workers=self.parallel_workers,
                parallel=parallel_enabled,
                remaining_quota=remaining,
            )
            tool_calls_made.extend(made)
            messages.extend(tool_msgs)
            round_stats.append(stats)

            system_failure = next(
                (
                    tc["result"]
                    for tc in made
                    if stops_agent(tc.get("result"))
                ),
                None,
            )
            if system_failure is not None:
                packed = self._pack(
                    "",
                    tool_calls_made,
                    kb_context,
                    kb_hits,
                    round_stats,
                    mode,
                    llm_call_count,
                    serial_tool_calls_trimmed,
                    experience_hit=False,
                )
                packed["error_info"] = error_info(
                    "system_error",
                    system_failure.get("error") or "工具系统错误",
                    hint=system_failure.get("hint") or "",
                )
                return packed

        messages.append({
            "role": "user",
            "content": (
                "你现在不要再调用任何工具，仅根据上面已经完成的工具调用结果，"
                "用简洁的自然语言总结最终答案。"
                "不要输出工具调用、JSON、代码块或 '【参数】' 之类的字样；"
                "如果某个地名未能解析，就如实说明，不要猜测坐标。"
            ),
        })
        llm_call_count += 1
        resp = self.llm.chat(messages)
        answer = resp["message"].get("content") or "（未能生成最终回答）"
        answer = _strip_tool_call_artifacts(answer)
        return self._pack(
            answer, tool_calls_made, kb_context, kb_hits, round_stats,
            mode, llm_call_count, serial_tool_calls_trimmed,
            experience_hit=False,
        )

    def _pack(
        self,
        answer: str,
        tool_calls_made: list[dict],
        kb_context: str,
        kb_hits: list,
        round_stats: list[dict],
        tool_mode: str,
        llm_call_count: int,
        serial_tool_calls_trimmed: int,
        experience_hit: bool = False,
        experience_rule: str = "",
        experience_formula: Optional[list] = None,
    ) -> dict:
        wall = sum(s.get("wall_ms", 0) for s in round_stats)
        cpu_sum = sum(s.get("sum_ms", 0) for s in round_stats)
        parallel_batches = sum(1 for s in round_stats if s.get("parallel"))
        packed = {
            "answer": answer,
            "tool_calls_made": tool_calls_made,
            "kb_context": kb_context,
            "kb_hits": kb_hits,
            "llm_call_count": llm_call_count,
            "serial_tool_calls_trimmed": serial_tool_calls_trimmed,
            "tool_mode": tool_mode,
            "experience_hit": bool(experience_hit),
            "parallel_stats": {
                "enabled": tool_mode == "batch_parallel",
                "mode": tool_mode,
                "workers": self.parallel_workers,
                "rounds": round_stats,
                "parallel_batches": parallel_batches,
                "tool_wall_ms": round(wall, 2),
                "tool_sum_ms": round(cpu_sum, 2),
                "tool_speedup": round((cpu_sum / wall), 3) if wall > 0 else 1.0,
            },
        }
        if experience_hit:
            packed["experience_rule"] = experience_rule
            packed["experience_formula"] = experience_formula or []
        return packed

    def _ask_pure_llm(
        self,
        user_input: str,
        tool_mode: str,
        *,
        history_messages: Optional[list[dict]] = None,
        session_hint: str = "",
    ) -> dict:
        """消融实验：纯 LLM baseline，不提供工具、不检索知识库、不走经验路径。"""
        system_prompt = (
            "你是一名时空地理计算助手。当前是纯 LLM 基线模式：不能调用任何工具，也不能使用知识库。"
            "请仅依据已有知识直接回答；无法确定时请如实说明，不要编造坐标或数值。"
        )
        if session_hint:
            system_prompt += self._session_block(session_hint)
        messages: list[dict] = [{"role": "system", "content": system_prompt}]
        if history_messages:
            messages.extend(history_messages)
        messages.append({"role": "user", "content": user_input})
        resp = self.llm.chat(messages, tools=None)
        msg = resp.get("message") or {}
        answer = _strip_tool_call_artifacts(msg.get("content") or "")
        return self._pack(answer, [], "", [], [], tool_mode, 1, 0, experience_hit=False)

    def _error_guidance(self, max_corrections: Optional[int] = None) -> str:
        """按 max_corrections 生成纠错规则，避免提示词与评测口径不一致。"""
        limit = self.max_corrections if max_corrections is None else max(0, int(max_corrections))
        guidance = _ERROR_GUIDANCE
        if limit == 0:
            return guidance.replace("最多按 `hint` 修正一次", "失败后不要重试")
        if limit != 1:
            return guidance.replace(
                "最多按 `hint` 修正一次",
                f"最多按 `hint` 修正 {limit} 次",
            )
        return guidance

    def _build_system_prompt(
        self,
        kb_context: str,
        tool_mode: str = "batch_parallel",
        session_hint: str = "",
        max_corrections: Optional[int] = None,
    ) -> str:
        tool_mode_rule = (
            """2. **并行工具模式**：若多个工具调用彼此无数据依赖（例如同时 resolve 多个不同地名，
   或同时计算多组已给定坐标的距离/方位），请在**同一轮**里一次性发出全部 tool_calls，
   不要拆成多轮串行。只有存在依赖时才分轮（例如：必须先得到坐标，才能算距离）。"""
            if tool_mode != "step_serial"
            else """2. **逐步串行工具模式**：每次回复最多发出一个 tool_call，即使还有其他互不依赖的工具也不要合并；
   必须等本次工具结果返回后，再决定下一步并发出下一个 tool_call。"""
        )
        return f"""你是一名时空地理计算智能体。
你的任务是：理解用户的自然语言地理/时间计算请求，
通过调用基本算子完成计算，并以自然语言返回结果。

可用算子：
{json.dumps([s['function']['name'] for s in self._tools], ensure_ascii=False)}

领域知识库检索结果（供参考，辅助判断算子选择和参数说明）：
{kb_context}

错误处理规范（必须遵守，来源：AGENT.md）：
{self._error_guidance(max_corrections)}

执行规则：
1. 若用户只给了地名（如"上海""北京""黄山"）而没有坐标，
   必须先调用 resolve_place 把地名解析为坐标，再用坐标调用距离/方位/缓冲区等算子；
   一个请求可能涉及多次算子调用（先解析地名，再做计算），请按需连续调用。
   **同名地名只需调用一次 resolve_place**，不要反复用不同写法重试；
   若失败且 error_type 为 online_kb_unavailable，属外接在线知识库不可用，直接告知用户稍后重试或提供经纬度，**不要更换写法反复尝试**。
{tool_mode_rule}
3. 若意图是时间相关（两个时间间隔、时区换算、时间段过滤、时序重采样），
   选择对应的时间算子；时间戳尽量用 ISO 8601 格式。
4. 若参数缺失，向用户追问。
5. 若某算子返回 success=False，说明失败原因并给出修正建议。
   **严禁在算子失败后用你自己的记忆/常识补坐标或数值**——
   地名解析失败就如实告知用户解析失败及原因，不得自行猜测经纬度后继续计算。
6. 对于"附近有哪些 X"这类邻近/列举问题：
   本组算子不具备"POI 检索"能力，无法穷举某点周边所有公园/地标。
   正确做法：最多列举 2-3 个你较为确定的候选地名，在同一轮批量 resolve_place，
   下一轮再批量 haversine_distance 验证是否在范围内，
   然后说明"以下为已验证候选，非完整列表"，并提示用户可补充更精确的地名。
   **不要一次盲猜 10+ 个候选名**，避免产生大量无用的算子调用。
7. 一旦收集到足够信息，**立即停止调用工具**，直接输出自然语言最终回答；
   不要在没有新信息的情况下继续追加算子调用。
8. 最终回答要简洁、准确，包含数值、单位和必要的坐标；
   **禁止在最终回答里输出工具调用、JSON、【参数】/【输出】或代码块**——回答必须是给用户的自然语言。
{self._session_block(session_hint)}
"""

    @staticmethod
    def _session_block(session_hint: str) -> str:
        hint = (session_hint or "").strip()
        if not hint:
            return ""
        return f"""
多轮会话上下文（请继承，不要要求用户重复已给出的地名/参数）：
{hint}
"""
