"""T8：多轮会话记忆单测（不依赖真实 LLM）。"""

from __future__ import annotations

import json
import unittest

from fastapi.testclient import TestClient

from spatio_temporal_agent.agent.executor import TaskExecutor
from spatio_temporal_agent.agent.schema import SCHEMA_VERSION, AgentResponse, ProcessStep, ProcessTrace
from spatio_temporal_agent.agent.session_memory import SessionMemory
from spatio_temporal_agent.api.server import create_app


class CapturingFakeLLM:
    """记录收到的 messages，按轮次返回固定工具调用。"""

    model = "fake-session-llm"

    def __init__(self):
        self.calls: list[list[dict]] = []

    def chat(self, messages, tools=None):
        self.calls.append(messages)
        tool_count = sum(1 for m in messages if m.get("role") == "tool")
        user_turns = [m for m in messages if m.get("role") == "user"]
        last_user = user_turns[-1]["content"] if user_turns else ""

        if "再算" in last_user or "半径" in last_user:
            return {
                "message": {"content": f"已根据上文理解：{last_user}"},
                "tool_calls": [],
            }

        if tool_count == 0:
            return {
                "message": {"content": None},
                "tool_calls": [
                    {
                        "id": "c1",
                        "type": "function",
                        "function": {
                            "name": "resolve_place",
                            "arguments": json.dumps({"place": "上海"}, ensure_ascii=False),
                        },
                    }
                ],
            }
        if tool_count == 1:
            return {
                "message": {"content": None},
                "tool_calls": [
                    {
                        "id": "c2",
                        "type": "function",
                        "function": {
                            "name": "buffer_circle",
                            "arguments": json.dumps(
                                {"lat": 31.2304, "lon": 121.4737, "radius_m": 5000}
                            ),
                        },
                    }
                ],
            }
        return {
            "message": {"content": "以上海为圆心、半径 5000 米的缓冲区已生成。"},
            "tool_calls": [],
        }


class TestSessionMemoryUnit(unittest.TestCase):
    def test_max_turns_and_hint(self):
        mem = SessionMemory(max_turns=2)
        mem.append("s1", "q1", "a1", tool_calls_made=[])
        mem.append(
            "s1",
            "q2",
            "a2",
            tool_calls_made=[
                {
                    "operator": "resolve_place",
                    "args": {"place": "上海"},
                    "result": {"success": True, "result": {"name": "上海"}},
                },
                {
                    "operator": "buffer_circle",
                    "args": {"lat": 31.2, "lon": 121.4, "radius_m": 5000},
                    "result": {"success": True, "result": {}},
                },
            ],
        )
        mem.append("s1", "q3", "a3", tool_calls_made=[])
        turns = mem.get_turns("s1")
        self.assertEqual(len(turns), 2)
        self.assertEqual(turns[0].query, "q2")
        hint = mem.context_hint("s1")
        self.assertIn("上海", hint)
        self.assertTrue(
            any(t.last_params.get("radius_m") == 5000 for t in turns)
            or "5000" in hint
        )

    def test_empty_session_id_noop(self):
        mem = SessionMemory()
        mem.append("", "q", "a")
        self.assertEqual(mem.session_count, 0)
        self.assertEqual(mem.history_messages(""), [])


class TestSessionViaExecutor(unittest.TestCase):
    def test_without_session_id_stateless(self):
        llm = CapturingFakeLLM()
        ex = TaskExecutor(llm=llm, parallel_tools=False)
        r1 = ex.run("1", "以上海为中心半径5000米的缓冲区")
        self.assertTrue(r1.success)
        calls_after_first = len(llm.calls)
        r2 = ex.run("2", "半径改成8000")
        self.assertTrue(r2.success)
        # 第二轮 messages 不应含第一轮 user/assistant 历史
        last_messages = llm.calls[calls_after_first]
        roles = [m["role"] for m in last_messages]
        # 只有 system + 当前 user（可能还有 tool 轮，但不应出现上一轮「缓冲区」问答对）
        user_contents = [m["content"] for m in last_messages if m.get("role") == "user"]
        self.assertTrue(any("半径改成8000" in (c or "") for c in user_contents))
        self.assertFalse(any("5000" in (c or "") for c in user_contents if "半径改成" not in (c or "")))
        self.assertNotIn("session_id", r1.meta)
        self.assertEqual(roles.count("system"), 1)

    def test_with_session_id_inherits_context(self):
        llm = CapturingFakeLLM()
        ex = TaskExecutor(llm=llm, parallel_tools=False)
        r1 = ex.run(
            "1",
            "以上海为中心半径5000米的缓冲区",
            session_id="demo-session",
            use_experience=False,
        )
        self.assertTrue(r1.success)
        self.assertEqual(r1.meta.get("session_id"), "demo-session")
        self.assertEqual(r1.meta.get("session_turns"), 1)

        r2 = ex.run(
            "2",
            "半径改成8000",
            session_id="demo-session",
            use_experience=False,
        )
        self.assertTrue(r2.success)
        self.assertEqual(r2.meta.get("session_turns"), 2)
        # 第二轮应看到历史
        last_batch = llm.calls[-1]
        contents = "\n".join(str(m.get("content") or "") for m in last_batch)
        self.assertIn("5000", contents)
        self.assertIn("半径改成8000", contents)
        self.assertIn("上海", contents)


class _FakeExecutorSession:
    llm = type("L", (), {"model": "fake"})()

    def __init__(self):
        self.seen = []

    def run(self, request_id, query, *, parallel_tools=None, tool_mode=None, session_id=None, use_experience=None):
        self.seen.append({"id": request_id, "query": query, "session_id": session_id})
        process = ProcessTrace(
            final_status="completed",
            steps=[ProcessStep(1, "llm_answer", "ok", "final_answer", message="ok")],
        )
        return AgentResponse(
            id=request_id,
            success=True,
            answer="ok",
            process=process,
            meta={"elapsed_ms": 1, "model": "fake", "session_id": session_id},
        )


class TestSessionApiContract(unittest.TestCase):
    def test_optional_session_id_forwarded(self):
        fake = _FakeExecutorSession()
        app = create_app(executor=fake, max_workers=1)
        with TestClient(app) as client:
            no_sid = client.post("/v1/ask", json={"id": "a", "query": "hi"})
            self.assertEqual(no_sid.status_code, 200)
            self.assertEqual(no_sid.json()["schema_version"], SCHEMA_VERSION)
            self.assertIsNone(fake.seen[-1]["session_id"])

            with_sid = client.post(
                "/v1/ask",
                json={"id": "b", "query": "再算一个", "session_id": "s-1"},
            )
            self.assertEqual(with_sid.status_code, 200)
            self.assertEqual(fake.seen[-1]["session_id"], "s-1")
            # 锁定外层字段仍在
            body = with_sid.json()
            for key in ("schema_version", "id", "success", "answer", "process", "error", "meta"):
                self.assertIn(key, body)


if __name__ == "__main__":
    unittest.main()
