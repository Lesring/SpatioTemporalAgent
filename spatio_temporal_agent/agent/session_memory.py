"""多轮会话记忆：按可选 session_id 保存最近 N 轮问答。

不改变 schema 1.0 锁定响应字段；不传 session_id 时完全无状态，与旧行为一致。

【自主实现】
按 session_id 保存最近 N 轮问答、生成上下文提示、轮数/过期清理。

【第三方依赖】
无，仅 Python 标准库。
"""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass, field
from typing import Any, Optional


DEFAULT_MAX_TURNS = 5
DEFAULT_TTL_SECONDS = 3600


@dataclass
class TurnRecord:
    query: str
    answer: str
    operator_names: list[str] = field(default_factory=list)
    places: list[str] = field(default_factory=list)
    # 便于「半径改成 8000」这类追问：最近一次可改参数摘要
    last_params: dict[str, Any] = field(default_factory=dict)
    ts: float = field(default_factory=time.time)


@dataclass
class SessionState:
    turns: list[TurnRecord] = field(default_factory=list)
    updated_at: float = field(default_factory=time.time)


class SessionMemory:
    """进程内会话记忆（线程安全）。"""

    def __init__(
        self,
        max_turns: int = DEFAULT_MAX_TURNS,
        ttl_seconds: float = DEFAULT_TTL_SECONDS,
    ):
        self.max_turns = max(1, int(max_turns))
        self.ttl_seconds = max(60.0, float(ttl_seconds))
        self._sessions: dict[str, SessionState] = {}
        self._lock = threading.RLock()

    def clear(self, session_id: Optional[str] = None) -> None:
        with self._lock:
            if session_id is None:
                self._sessions.clear()
            else:
                self._sessions.pop(session_id, None)

    def _purge_locked(self, now: Optional[float] = None) -> None:
        now = time.time() if now is None else now
        expired = [
            sid
            for sid, st in self._sessions.items()
            if now - st.updated_at > self.ttl_seconds
        ]
        for sid in expired:
            del self._sessions[sid]

    def get_turns(self, session_id: str) -> list[TurnRecord]:
        sid = (session_id or "").strip()
        if not sid:
            return []
        with self._lock:
            self._purge_locked()
            st = self._sessions.get(sid)
            return list(st.turns) if st else []

    def history_messages(self, session_id: str) -> list[dict[str, str]]:
        """返回可直接拼进 LLM messages 的 user/assistant 对。"""
        messages: list[dict[str, str]] = []
        for turn in self.get_turns(session_id):
            messages.append({"role": "user", "content": turn.query})
            messages.append({"role": "assistant", "content": turn.answer or "（上轮无回答）"})
        return messages

    def context_hint(self, session_id: str) -> str:
        """给系统提示追加的结构化上下文（地名、最近参数）。"""
        turns = self.get_turns(session_id)
        if not turns:
            return ""
        places: list[str] = []
        for t in turns:
            for p in t.places:
                if p and p not in places:
                    places.append(p)
        last = turns[-1]
        parts = [
            f"本会话已有 {len(turns)} 轮对话。",
            "用户可能用「再算一个」「半径改成 8000」等短句追问，请继承上文地名与参数，缺参时优先沿用最近一轮。",
        ]
        if places:
            parts.append("已出现地名：" + "、".join(places[:12]) + "。")
        if last.last_params:
            parts.append("最近一轮可复用参数：" + str(last.last_params))
        if last.operator_names:
            parts.append("最近算子链：" + " → ".join(last.operator_names))
        return "\n".join(parts)

    def append(
        self,
        session_id: str,
        query: str,
        answer: str,
        *,
        tool_calls_made: Optional[list[dict]] = None,
    ) -> None:
        sid = (session_id or "").strip()
        if not sid:
            return
        tool_calls_made = tool_calls_made or []
        places = _extract_places(tool_calls_made)
        params = _extract_last_params(tool_calls_made)
        ops = [tc.get("operator") for tc in tool_calls_made if tc.get("operator")]
        record = TurnRecord(
            query=(query or "").strip(),
            answer=(answer or "").strip(),
            operator_names=ops,
            places=places,
            last_params=params,
        )
        with self._lock:
            self._purge_locked()
            st = self._sessions.get(sid)
            if st is None:
                st = SessionState()
                self._sessions[sid] = st
            st.turns.append(record)
            if len(st.turns) > self.max_turns:
                st.turns = st.turns[-self.max_turns :]
            st.updated_at = time.time()

    @property
    def session_count(self) -> int:
        with self._lock:
            self._purge_locked()
            return len(self._sessions)


def _extract_places(tool_calls: list[dict]) -> list[str]:
    places: list[str] = []
    for tc in tool_calls:
        if tc.get("operator") != "resolve_place":
            continue
        args = tc.get("args") or {}
        name = args.get("place") or args.get("name") or ""
        result = (tc.get("result") or {}).get("result") or {}
        if isinstance(result, dict):
            name = result.get("name") or result.get("display_name") or name
        name = str(name).strip()
        if name and name not in places:
            places.append(name)
    return places


def _extract_last_params(tool_calls: list[dict]) -> dict[str, Any]:
    """从最近工具调用提取可追问参数（半径、方位、距离等）。"""
    params: dict[str, Any] = {}
    for tc in tool_calls:
        op = tc.get("operator") or ""
        args = tc.get("args") or {}
        if op == "buffer_circle" and "radius_m" in args:
            params["radius_m"] = args["radius_m"]
            params["buffer_center"] = {
                "lat": args.get("lat"),
                "lon": args.get("lon"),
            }
        if op == "destination_point":
            params["distance_m"] = args.get("distance_m")
            params["bearing_deg"] = args.get("bearing_deg")
            params["origin"] = {"lat": args.get("lat"), "lon": args.get("lon")}
        if op == "haversine_distance":
            params["distance_points"] = {
                "lat1": args.get("lat1"),
                "lon1": args.get("lon1"),
                "lat2": args.get("lat2"),
                "lon2": args.get("lon2"),
            }
    return params
