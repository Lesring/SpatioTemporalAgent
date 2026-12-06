"""时空地理计算智能体核心。

智能体流程：
1. 接收用户自然语言输入
2. 检索领域知识库，构建上下文
3. 调用 LLM（带 tools），让模型判断需要调用哪些算子
4. 执行算子（同轮多工具可并行），将结果返回给 LLM
5. LLM 组织最终自然语言回答
"""

from __future__ import annotations

import json
import re
from typing import Any, Optional

from ..knowledge_base import KnowledgeBase
from ..operators.registry import call_operator, get_all_schemas, list_operator_names
from .correction import CorrectionPolicy, diagnose_batch, verify_answer
from .llm_client import LLMClient
from .parallel import execute_tool_calls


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
        if any(
            n in stripped
            and (stripped.startswith(n) or f"({n}" in stripped or f"{n}(" in stripped)
            for n in names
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
        correction_enabled: bool = True,
    ):
        self.llm = llm
        self.kb = kb or KnowledgeBase()
        self.max_tool_rounds = max_tool_rounds
        self.max_tool_calls = max_tool_calls
        self.parallel_tools = parallel_tools
        self.parallel_workers = max(1, parallel_workers)
        self.correction_enabled = correction_enabled
        self._tools = get_all_schemas()

    def ask(self, user_input: str) -> dict:
        """处理用户输入，返回完整执行结果。

        返回 dict：
        - answer / tool_calls_made / kb_context / kb_hits
        - parallel_stats: 各轮并行执行统计汇总
        """
        kb_hits = self.kb.search(user_input)
        kb_context = self.kb.build_context(user_input)

        system_prompt = self._build_system_prompt(kb_context)
        messages: list[dict] = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_input},
        ]

        tool_calls_made: list[dict] = []
        round_stats: list[dict] = []
        policy = CorrectionPolicy() if self.correction_enabled else None

        for _ in range(self.max_tool_rounds):
            resp = self.llm.chat(messages, tools=self._tools)
            msg = resp["message"]
            tool_calls = resp.get("tool_calls") or []

            if not tool_calls:
                answer = _strip_tool_call_artifacts(msg.get("content") or "")
                if policy is not None:
                    verdict = verify_answer(answer, tool_calls_made)
                    if verdict["status"] == "retry":
                        if policy.can_retry_answer():
                            policy.record_answer_retry()
                            messages.append({
                                "role": "system",
                                "content": verdict["message"],
                            })
                            continue
                        return self._pack(
                            policy.fallback_answer(verdict),
                            tool_calls_made,
                            kb_context,
                            kb_hits,
                            round_stats,
                            correction={
                                "fallback": True,
                                "error_type": "answer_mismatch",
                                "error": verdict["message"],
                            },
                        )
                recovery = (
                    {"recovered": True, "retries": policy.retry_count}
                    if policy is not None and policy.retry_count
                    else None
                )
                return self._pack(
                    answer,
                    tool_calls_made,
                    kb_context,
                    kb_hits,
                    round_stats,
                    correction=recovery,
                )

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
                parallel=self.parallel_tools,
                remaining_quota=remaining,
            )
            tool_calls_made.extend(made)
            messages.extend(tool_msgs)
            round_stats.append(stats)
            if policy is None:
                continue

            diagnosis = diagnose_batch(made)
            if diagnosis["status"] == "fatal":
                return self._pack(
                    "",
                    tool_calls_made,
                    kb_context,
                    kb_hits,
                    round_stats,
                    correction={
                        "fatal": True,
                        "error_type": "fatal",
                        "error": diagnosis["message"] or "工具发生致命错误",
                    },
                )

            if diagnosis["status"] == "clarify":
                return self._pack(
                    policy.clarification_answer(diagnosis),
                    tool_calls_made,
                    kb_context,
                    kb_hits,
                    round_stats,
                    correction={
                        "needs_clarification": True,
                        "error_type": "ambiguous",
                        "error": diagnosis["message"],
                        "candidates": diagnosis.get("candidates", []),
                    },
                )

            if diagnosis["status"] == "retry":
                if policy.can_retry(diagnosis):
                    policy.record_retry(diagnosis)
                    messages.append({"role": "system", "content": policy.feedback(diagnosis)})
                    continue
                return self._pack(
                    policy.fallback_answer(diagnosis),
                    tool_calls_made,
                    kb_context,
                    kb_hits,
                    round_stats,
                    correction={
                        "fallback": True,
                        "error_type": "retry_exhausted",
                        "error": diagnosis["message"],
                    },
                )

            if diagnosis["status"] == "task_error":
                if policy.can_continue_task_error(diagnosis):
                    policy.record_task_error(diagnosis)
                    messages.append({"role": "system", "content": policy.feedback(diagnosis)})
                    continue
                return self._pack(
                    policy.fallback_answer(diagnosis),
                    tool_calls_made,
                    kb_context,
                    kb_hits,
                    round_stats,
                    correction={
                        "fallback": True,
                        "error_type": "task_error",
                        "error": diagnosis["message"],
                    },
                )

        messages.append({
            "role": "user",
            "content": (
                "你现在不要再调用任何工具，仅根据上面已经完成的工具调用结果，"
                "用简洁的自然语言总结最终答案。"
                "不要输出工具调用、JSON、代码块或 '【参数】' 之类的字样；"
                "如果某个地名未能解析，就如实说明，不要猜测坐标。"
            ),
        })
        resp = self.llm.chat(messages)
        answer = resp["message"].get("content") or "（未能生成最终回答）"
        answer = _strip_tool_call_artifacts(answer)
        recovery = (
            {"recovered": True, "retries": policy.retry_count}
            if policy is not None and policy.retry_count
            else None
        )
        return self._pack(
            answer,
            tool_calls_made,
            kb_context,
            kb_hits,
            round_stats,
            correction=recovery,
        )

    def _pack(
        self,
        answer: str,
        tool_calls_made: list[dict],
        kb_context: str,
        kb_hits: list,
        round_stats: list[dict],
        correction: Optional[dict] = None,
    ) -> dict:
        wall = sum(s.get("wall_ms", 0) for s in round_stats)
        cpu_sum = sum(s.get("sum_ms", 0) for s in round_stats)
        parallel_batches = sum(1 for s in round_stats if s.get("parallel"))
        packed = {
            "answer": answer,
            "tool_calls_made": tool_calls_made,
            "kb_context": kb_context,
            "kb_hits": kb_hits,
            "parallel_stats": {
                "enabled": self.parallel_tools,
                "workers": self.parallel_workers,
                "rounds": round_stats,
                "parallel_batches": parallel_batches,
                "tool_wall_ms": round(wall, 2),
                "tool_sum_ms": round(cpu_sum, 2),
                "tool_speedup": round((cpu_sum / wall), 3) if wall > 0 else 1.0,
            },
        }
        if correction:
            packed["correction"] = correction
        return packed

    def _build_system_prompt(self, kb_context: str) -> str:
        return f"""你是一名时空地理计算智能体。
你的任务是：理解用户的自然语言地理/时间计算请求，
通过调用基本算子完成计算，并以自然语言返回结果。

可用算子：
{json.dumps([s['function']['name'] for s in self._tools], ensure_ascii=False)}

领域知识库检索结果（供参考，辅助判断算子选择和参数说明）：
{kb_context}

错误处理规则（工具结果可能带 severity / error_kind / retryable / hint）：
- severity=fatal：立即停止，不要重试，如实说明失败。
- error_kind=ambiguous：列出 candidates，让用户选择具体地点；确认前不要继续计算。
- severity=recoverable 或 retryable=true：只修正失败调用的参数或换用正确工具；不要重复已成功的调用。
- severity=task_error 或 retryable=false：说明失败原因或能力边界，不要猜测。
- 同轮批量部分失败：保留成功结果，只处理失败项，不要重做整批。
- 达到重试/轮数上限：返回明确兜底文本，请用户补充信息。
- 严禁猜测坐标、距离、时间或其它数值。

执行规则：
1. 若用户只给了地名（如"上海""北京""黄山"）而没有坐标，
   必须先调用 resolve_place 把地名解析为坐标，再用坐标调用距离/方位/缓冲区等算子；
   一个请求可能涉及多次算子调用（先解析地名，再做计算），请按需连续调用。
   **同名地名只需调用一次 resolve_place**，不要反复用不同写法重试；
   若失败且 error_kind 为 rate_limited 或 network_error，属暂时性故障，直接告知用户稍后重试，**不要更换写法反复尝试**。
2. **并行批处理（重要）**：若多个工具调用彼此无数据依赖（例如同时 resolve 多个不同地名，
   或同时计算多组已给定坐标的距离/方位），请在**同一轮**里一次性发出全部 tool_calls，
   不要拆成多轮串行。只有存在依赖时才分轮（例如：必须先得到坐标，才能算距离）。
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
"""
