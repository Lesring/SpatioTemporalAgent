"""任务执行器：B 层对外唯一入口。

职责：
1. 接收带 id 的自然语言任务
2. 调用 SpatioTemporalAgent 完成编排
3. 输出 schema 固定的 AgentResponse
4. 记录状态、耗时、异常

【自主实现】
任务入口、安全守卫调用、会话记忆、统一响应封装、实验开关和失败兜底。

【第三方依赖】
无。
"""

from __future__ import annotations

import time
import traceback
from typing import Any, Optional

from ..errors import LLMApiError, error_info
from ..guard import check_query
from ..knowledge_base import KnowledgeBase
from .llm_client import LLMClient
from .logging_utils import get_logger
from .schema import (
    AgentResponse,
    ProcessStep,
    ProcessTrace,
    empty_failed_response,
)
from .session_memory import DEFAULT_MAX_TURNS, SessionMemory
from .spatio_temporal_agent import SpatioTemporalAgent, resolve_tool_mode

logger = get_logger()


class TaskExecutor:
    """带状态管理的任务执行器（可被 HTTP / CLI / 评测复用）。"""

    def __init__(
        self,
        llm: LLMClient,
        kb: Optional[KnowledgeBase] = None,
        max_tool_rounds: int = 8,
        max_tool_calls: int = 20,
        parallel_tools: bool = True,
        parallel_workers: int = 8,
        max_corrections: int = 1,
        session_memory: Optional[SessionMemory] = None,
        session_max_turns: int = DEFAULT_MAX_TURNS,
    ):
        self.llm = llm
        self.max_corrections = max(0, int(max_corrections))
        self.agent = SpatioTemporalAgent(
            llm=llm,
            kb=kb,
            max_tool_rounds=max_tool_rounds,
            max_tool_calls=max_tool_calls,
            parallel_tools=parallel_tools,
            parallel_workers=parallel_workers,
            max_corrections=self.max_corrections,
        )
        self.sessions = session_memory or SessionMemory(max_turns=session_max_turns)
        self._stats = {
            "total": 0,
            "success": 0,
            "failed": 0,
        }

    @property
    def stats(self) -> dict[str, int]:
        return dict(self._stats)

    @property
    def knowledge_items(self) -> list[dict]:
        """Return the knowledge entries currently used by the agent."""
        return self.agent.kb.all_items

    def run(
        self,
        request_id: str,
        query: str,
        *,
        parallel_tools: Optional[bool] = None,
        tool_mode: Optional[str] = None,
        session_id: Optional[str] = None,
        use_experience: Optional[bool] = None,
        use_knowledge: Optional[bool] = None,
        use_tools: Optional[bool] = None,
        max_corrections: Optional[int] = None,
    ) -> AgentResponse:
        """执行单条任务，永远返回结构完整的 AgentResponse。

        session_id 可选（T8）：传入则注入最近 N 轮上下文并回写本轮。
        省略时行为与旧版完全一致。
        """
        started = time.perf_counter()
        mode = resolve_tool_mode(tool_mode, parallel_tools, self.agent.parallel_tools)
        effective_tools = True if use_tools is None else bool(use_tools)
        effective_knowledge = True if use_knowledge is None else bool(use_knowledge)
        if not effective_tools:
            effective_knowledge = False
            use_experience = False
        effective_corrections = (
            self.max_corrections if max_corrections is None else max(0, int(max_corrections))
        )
        self._stats["total"] += 1
        q = (query or "").strip()
        rid = str(request_id or "").strip() or "anonymous"
        sid = (session_id or "").strip() or None

        guard = check_query(q)
        if guard.blocked:
            self._stats["failed"] += 1
            logger.info(
                "task blocked id=%s session=%s category=%s length=%s",
                rid,
                sid or "-",
                guard.category,
                guard.original_length,
            )
            return self._guard_response(
                rid,
                guard,
                started,
                tool_mode=mode,
                max_corrections=effective_corrections,
            )

        history = self.sessions.history_messages(sid) if sid else []
        hint = self.sessions.context_hint(sid) if sid else ""

        logger.info(
            "task start id=%s session=%s query=%s",
            rid,
            sid or "-",
            q[:120],
        )
        try:
            raw = self.agent.ask(
                q,
                tool_mode=mode,
                history_messages=history or None,
                session_hint=hint,
                use_experience=use_experience,
                use_knowledge=effective_knowledge,
                use_tools=effective_tools,
                max_corrections=effective_corrections,
            )
            response = self._build_response(
                rid, raw, started, session_id=sid, max_corrections=effective_corrections
            )
            if sid:
                self.sessions.append(
                    sid,
                    q,
                    response.answer,
                    tool_calls_made=raw.get("tool_calls_made") or [],
                )
                response.meta["session_turns"] = len(self.sessions.get_turns(sid))
            if response.success:
                self._stats["success"] += 1
            else:
                self._stats["failed"] += 1
            logger.info(
                "task end id=%s success=%s status=%s elapsed_ms=%.1f experience=%s",
                rid,
                response.success,
                response.process.final_status,
                response.meta.get("elapsed_ms", 0),
                response.meta.get("experience_hit"),
            )
            return response
        except LLMApiError as exc:
            self._stats["failed"] += 1
            elapsed = (time.perf_counter() - started) * 1000
            logger.exception("LLM API failed id=%s: %s", rid, exc)
            resp = empty_failed_response(
                rid,
                "LLM API 调用失败，请稍后重试",
                elapsed_ms=elapsed,
                model=getattr(self.llm, "model", ""),
            )
            resp.meta["tool_mode"] = mode
            resp.meta["error_info"] = error_info(
                "llm_api_error",
                str(exc),
            )
            return resp
        except Exception as exc:
            self._stats["failed"] += 1
            elapsed = (time.perf_counter() - started) * 1000
            logger.exception("task failed id=%s: %s", rid, exc)
            resp = empty_failed_response(
                rid,
                f"{type(exc).__name__}: {exc}",
                elapsed_ms=elapsed,
                model=getattr(self.llm, "model", ""),
            )
            resp.meta["traceback"] = traceback.format_exc()[-2000:]
            resp.meta["tool_mode"] = mode
            resp.meta["error_info"] = error_info(
                "system_error",
                f"{type(exc).__name__}: {exc}",
            )
            return resp

    def _guard_response(
        self,
        request_id: str,
        guard: Any,
        started: float,
        *,
        tool_mode: str = "",
        max_corrections: Optional[int] = None,
    ) -> AgentResponse:
        """守卫拦截：返回固定话术，不调用 LLM，不泄露系统提示词或凭据。"""
        elapsed = (time.perf_counter() - started) * 1000
        process = ProcessTrace(final_status="failed")
        process.steps.append(
            ProcessStep(
                step=1,
                type="error",
                status="error",
                name="guard",
                message=guard.message,
            )
        )
        return AgentResponse(
            id=request_id,
            success=False,
            answer=guard.message,
            process=process,
            error=f"请求被安全守卫拦截：{guard.reason}",
            meta={
                "elapsed_ms": round(elapsed, 2),
                "model": getattr(self.llm, "model", ""),
                "tool_call_count": 0,
                "llm_call_count": 0,
                "operator_names": [],
                "tool_mode": tool_mode,
                "max_corrections": (
                    self.max_corrections
                    if max_corrections is None
                    else max(0, int(max_corrections))
                ),
                "guard": guard.to_dict(),
            },
        )

    def _build_response(
        self,
        request_id: str,
        raw: dict[str, Any],
        started: float,
        session_id: Optional[str] = None,
        max_corrections: Optional[int] = None,
    ) -> AgentResponse:
        elapsed = (time.perf_counter() - started) * 1000
        tool_calls = raw.get("tool_calls_made") or []
        kb_context = raw.get("kb_context") or ""
        kb_hits = raw.get("kb_hits") or []
        answer = raw.get("answer") or ""
        raw_error = raw.get("error_info") or {}

        process = ProcessTrace(
            kb_context=kb_context,
            kb_hits=kb_hits,
        )

        step_i = 1
        process.steps.append(
            ProcessStep(
                step=step_i,
                type="kb_retrieve",
                status="ok" if (kb_context and "暂无相关" not in kb_context) else "ok",
                name="KnowledgeBase.search",
                result={"preview": kb_context[:500]},
                message="领域知识检索完成",
            )
        )
        step_i += 1

        any_tool_error = False
        for tc in tool_calls:
            result = tc.get("result") or {}
            ok = bool(result.get("success", True))
            if not ok:
                any_tool_error = True
            process.steps.append(
                ProcessStep(
                    step=step_i,
                    type="tool_call",
                    status="ok" if ok else "error",
                    name=tc.get("operator", ""),
                    args=tc.get("args") or {},
                    result=result,
                    message=result.get("explanation")
                    or result.get("error")
                    or "",
                    elapsed_ms=float(tc.get("elapsed_ms") or 0),
                )
            )
            step_i += 1

        if answer and raw.get("experience_hit"):
            answer_message = "经验规则模板生成回答（未调用 LLM）"
        else:
            answer_message = "生成最终自然语言回答" if answer else "未生成回答"
        process.steps.append(
            ProcessStep(
                step=step_i,
                type="llm_answer",
                status="ok" if answer else "error",
                name="final_answer",
                message=answer_message,
            )
        )

        if raw_error:
            process.final_status = "failed"
            success = False
            error = raw_error.get("error") or "系统错误"
        elif not answer:
            process.final_status = "failed"
            success = False
            error = "未能生成最终回答"
        elif any_tool_error:
            process.final_status = "partial"
            success = True
            error = None
        elif tool_calls or answer:
            process.final_status = "completed"
            success = True
            error = None
        else:
            process.final_status = "failed"
            success = False
            error = "空结果"

        meta = {
            "elapsed_ms": round(elapsed, 2),
            "model": self.llm.model,
            "tool_call_count": len(tool_calls),
            "llm_call_count": int(raw.get("llm_call_count") or 0),
            "tool_mode": raw.get("tool_mode") or "",
            "max_corrections": (
                self.max_corrections if max_corrections is None else max(0, int(max_corrections))
            ),
            "operator_names": [tc.get("operator") for tc in tool_calls],
            "parallel": raw.get("parallel_stats") or {},
            "serial_tool_calls_trimmed": int(raw.get("serial_tool_calls_trimmed") or 0),
            "experience_hit": bool(raw.get("experience_hit")),
        }
        if raw.get("experience_hit"):
            meta["experience_rule"] = raw.get("experience_rule") or ""
            meta["experience_formula"] = raw.get("experience_formula") or []
        if session_id:
            meta["session_id"] = session_id
            meta["session_turns"] = len(self.sessions.get_turns(session_id))
        if raw_error:
            meta["error_info"] = raw_error

        return AgentResponse(
            id=request_id,
            success=success,
            answer=answer,
            process=process,
            error=error,
            meta=meta,
        )
