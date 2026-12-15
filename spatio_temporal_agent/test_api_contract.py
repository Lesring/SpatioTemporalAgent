"""离线契约冒烟：不调用真实 LLM，验证 B↔C 响应结构。"""

from __future__ import annotations

from fastapi.testclient import TestClient

from .agent.schema import SCHEMA_VERSION, AgentResponse, ProcessStep, ProcessTrace
from .api.server import create_app


class _FakeExecutor:
    llm = type("L", (), {"model": "fake-model"})()

    def __init__(self):
        self.stats = {"total": 0, "success": 0, "failed": 0}
        self.knowledge_items = [
            {"title": "t", "description": "d", "keywords": ["k"]}
        ]
        self.tool_modes = []

    def run(
        self,
        request_id: str,
        query: str,
        *,
        parallel_tools=None,
        tool_mode=None,
        session_id=None,
        use_experience=None,
    ) -> AgentResponse:
        mode = tool_mode or ("batch_parallel" if parallel_tools is not False else "step_serial")
        self.tool_modes.append(mode)
        self.stats["total"] += 1
        self.stats["success"] += 1
        process = ProcessTrace(
            kb_context="demo",
            kb_hits=[{"title": "t", "description": "d", "keywords": ["k"]}],
            final_status="completed",
            steps=[
                ProcessStep(1, "kb_retrieve", "ok", "KnowledgeBase.search", message="ok"),
                ProcessStep(
                    2,
                    "tool_call",
                    "ok",
                    "haversine_distance",
                    args={"lat1": 1, "lon1": 2, "lat2": 3, "lon2": 4},
                    result={"success": True, "result": 100},
                    message="ok",
                    elapsed_ms=1.0,
                ),
                ProcessStep(3, "llm_answer", "ok", "final_answer", message="ok"),
            ],
        )
        return AgentResponse(
            id=request_id,
            success=True,
            answer=f"echo:{query}",
            process=process,
            error=None,
            meta={"elapsed_ms": 1.0, "model": "fake-model", "tool_call_count": 1,
                  "operator_names": ["haversine_distance"],
                  "tool_mode": mode,
                  "parallel": {"enabled": mode == "batch_parallel", "mode": mode}},
        )


def main() -> None:
    executor = _FakeExecutor()
    app = create_app(executor=executor, max_workers=2)
    with TestClient(app) as client:
        h = client.get("/health")
        assert h.status_code == 200, h.text
        assert h.json()["schema_version"] == SCHEMA_VERSION

        knowledge = client.get("/v1/knowledge")
        assert knowledge.status_code == 200, knowledge.text
        knowledge_body = knowledge.json()
        assert knowledge_body["schema_version"] == SCHEMA_VERSION
        assert knowledge_body["count"] == len(knowledge_body["items"]) == 1
        assert knowledge_body["items"][0]["title"] == "t"

        one = client.post(
            "/v1/ask",
            json={"id": "1", "query": "hi"},
            headers={"X-Agent-Parallel-Tools": "false"},
        )
        assert one.status_code == 200, one.text
        body = one.json()
        assert body["id"] == "1"
        assert body["schema_version"] == SCHEMA_VERSION
        assert "process" in body and "steps" in body["process"]
        assert body["answer"].startswith("echo:")
        assert body["meta"]["parallel"]["enabled"] is False
        assert body["meta"]["tool_mode"] == "step_serial"
        assert executor.tool_modes[-1] == "step_serial"

        batch = client.post(
            "/v1/ask/batch",
            json={"items": [{"id": "a", "query": "q1"}, {"id": "b", "query": "q2"}]},
            headers={"X-Agent-Tool-Mode": "batch_parallel"},
        )
        assert batch.status_code == 200, batch.text
        results = batch.json()["results"]
        assert [r["id"] for r in results] == ["a", "b"]
        assert all(r["meta"]["parallel"]["enabled"] for r in results)
        assert all(r["meta"]["tool_mode"] == "batch_parallel" for r in results)
        assert executor.tool_modes[-2:] == ["batch_parallel", "batch_parallel"]

        same_round_serial = client.post(
            "/v1/ask",
            json={"id": "same-round-serial", "query": "q"},
            headers={"X-Agent-Tool-Mode": "batch_serial"},
        )
        assert same_round_serial.status_code == 200, same_round_serial.text
        assert same_round_serial.json()["meta"]["tool_mode"] == "batch_serial"
        assert same_round_serial.json()["meta"]["parallel"]["enabled"] is False

        invalid = client.post(
            "/v1/ask",
            json={"id": "invalid-mode", "query": "q"},
            headers={"X-Agent-Tool-Mode": "unknown"},
        )
        assert invalid.status_code == 400

        legacy = client.post(
            "/v1/ask",
            json={"id": "legacy", "query": "q"},
            headers={"X-Agent-Parallel-Tools": "true"},
        )
        assert legacy.status_code == 200, legacy.text
        assert legacy.json()["meta"]["tool_mode"] == "batch_parallel"

    print("contract smoke OK")


if __name__ == "__main__":
    main()
