"""错误来源分类、A 工具反馈格式和 B 提示词测试。"""

import json
import sys
import types
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import spatio_temporal_agent.agent.spatio_temporal_agent as agent_module
from spatio_temporal_agent.agent.executor import TaskExecutor
from spatio_temporal_agent.agent.llm_client import LLMClient
from spatio_temporal_agent.agent.spatio_temporal_agent import SpatioTemporalAgent
from spatio_temporal_agent.errors import LLMApiError, error_info, tool_error
from spatio_temporal_agent.geocoding import Geocoder
from spatio_temporal_agent.knowledge_base import KnowledgeBase
from spatio_temporal_agent.operators import registry
from spatio_temporal_agent.operators.registry import call_operator


def tool_call(call_id, name, args):
    return {
        "message": {"content": None},
        "tool_calls": [
            {
                "id": call_id,
                "type": "function",
                "function": {
                    "name": name,
                    "arguments": json.dumps(args, ensure_ascii=False),
                },
            }
        ],
    }


class FakeLLM:
    model = "fake-llm"

    def __init__(self, responses=None, raise_exc=None):
        self.responses = responses or []
        self.raise_exc = raise_exc
        self.calls = 0

    def chat(self, messages, tools=None):
        if self.raise_exc is not None:
            raise self.raise_exc
        index = min(self.calls, len(self.responses) - 1)
        self.calls += 1
        return self.responses[index]


class TestErrorPayload(unittest.TestCase):
    def test_tool_error_has_source_and_hint(self):
        payload = tool_error("invalid_argument", "参数越界", operator="haversine_distance")
        self.assertFalse(payload["success"])
        self.assertEqual(payload["error_type"], "invalid_argument")
        self.assertEqual(payload["error_source"], "llm")
        self.assertTrue(payload["retryable"])
        self.assertEqual(payload["handled_by"], "llm")
        self.assertIn("hint", payload)
        self.assertNotIn("severity", payload)
        self.assertNotIn("error_kind", payload)

    def test_system_error_is_not_retryable(self):
        payload = tool_error("system_error", "内部异常", operator="x")
        self.assertEqual(payload["error_source"], "system")
        self.assertFalse(payload["retryable"])

    def test_user_error_is_not_retryable(self):
        payload = tool_error("unsupported", "没有该能力", operator="x")
        self.assertEqual(payload["error_source"], "user")
        self.assertFalse(payload["retryable"])

    def test_error_info_for_response_meta(self):
        info = error_info("system_error", "服务异常")
        self.assertEqual(info["error_source"], "system")
        self.assertFalse(info["retryable"])


class TestOperatorErrors(unittest.TestCase):
    def test_invalid_argument_is_llm_error(self):
        result = call_operator(
            "haversine_distance",
            lat1=100,
            lon1=0,
            lat2=0,
            lon2=0,
        )
        self.assertFalse(result["success"])
        self.assertEqual(result["error_type"], "invalid_argument")
        self.assertEqual(result["error_source"], "llm")
        self.assertTrue(result["retryable"])
        self.assertNotIn("error_kind", result)
        self.assertNotIn("severity", result)

    def test_unknown_operator_is_llm_error(self):
        result = call_operator("not_a_real_operator")
        self.assertFalse(result["success"])
        self.assertEqual(result["error_type"], "unknown_operator")
        self.assertEqual(result["error_source"], "llm")

    def test_internal_exception_is_system_error(self):
        original = registry._OPERATOR_REGISTRY["haversine_distance"]

        def boom(**kwargs):
            raise RuntimeError("boom")

        with mock.patch.dict(
            registry._OPERATOR_REGISTRY,
            {"haversine_distance": (boom, original[1])},
        ):
            result = call_operator(
                "haversine_distance",
                lat1=0,
                lon1=0,
                lat2=0,
                lon2=0,
            )
        self.assertEqual(result["error_type"], "system_error")
        self.assertEqual(result["error_source"], "system")
        self.assertFalse(result["retryable"])

    def test_non_dict_result_is_system_error(self):
        original = registry._OPERATOR_REGISTRY["haversine_distance"]
        with mock.patch.dict(
            registry._OPERATOR_REGISTRY,
            {"haversine_distance": (lambda **kwargs: "bad", original[1])},
        ):
            result = call_operator(
                "haversine_distance",
                lat1=0,
                lon1=0,
                lat2=0,
                lon2=0,
            )
        self.assertEqual(result["error_source"], "system")
        self.assertEqual(result["error_type"], "system_error")


class TestResolvePlaceErrors(unittest.TestCase):
    def test_ambiguous_place_is_user_error(self):
        candidates = {
            "success": True,
            "source": "nominatim",
            "candidates": [
                {"name": "朝阳区", "display_name": "北京市朝阳区", "lat": 39.92, "lon": 116.44, "source": "nominatim"},
                {"name": "朝阳市", "display_name": "辽宁省朝阳市", "lat": 41.57, "lon": 120.45, "source": "nominatim"},
            ],
        }
        with mock.patch.object(Geocoder, "geocode_candidates", return_value=candidates):
            result = call_operator("resolve_place", place="朝阳", use_online=True)
        self.assertFalse(result["success"])
        self.assertEqual(result["error_type"], "ambiguous_input")
        self.assertEqual(result["error_source"], "user")
        self.assertFalse(result["retryable"])
        self.assertEqual(len(result["candidates"]), 2)

    def test_other_geocoding_system_errors_map_to_system(self):
        for kind in ("rate_limited", "blocked", "unavailable"):
            failed = {
                "success": False,
                "name": "朝阳",
                "error_kind": kind,
                "error": "服务异常",
            }
            with self.subTest(kind=kind), mock.patch.object(
                Geocoder, "geocode_candidates", return_value=failed
            ):
                result = call_operator("resolve_place", place="朝阳", use_online=True)
            self.assertEqual(result["error_type"], "online_kb_unavailable")
            self.assertEqual(result["error_source"], "system")
            self.assertEqual(result["handled_by"], "llm")
            self.assertFalse(result["retryable"])

    def test_network_error_is_system_error(self):
        failed = {
            "success": False,
            "name": "朝阳",
            "error_kind": "network_error",
            "error": "网络异常",
        }
        with mock.patch.object(Geocoder, "geocode_candidates", return_value=failed):
            result = call_operator("resolve_place", place="朝阳", use_online=True)
        self.assertEqual(result["error_type"], "online_kb_unavailable")
        self.assertEqual(result["error_source"], "system")
        self.assertEqual(result["handled_by"], "llm")
        self.assertFalse(result["retryable"])


class TestExecutorErrorPaths(unittest.TestCase):
    def test_empty_query_is_blocked_by_guard_without_llm(self):
        llm = FakeLLM([
            {"message": {"content": "不应被调用"}, "tool_calls": []},
        ])
        response = TaskExecutor(llm=llm).run("empty", "")
        self.assertFalse(response.success)
        self.assertEqual(response.process.final_status, "failed")
        self.assertEqual(llm.calls, 0)
        self.assertTrue(response.meta["guard"]["blocked"])
        self.assertEqual(response.meta["guard"]["category"], "empty")
        self.assertIn("请输入", response.answer)
        self.assertNotIn("error_info", response.meta)

    def test_unexpected_exception_is_system_error(self):
        response = TaskExecutor(llm=FakeLLM(raise_exc=RuntimeError("boom"))).run("sys", "上海距离")
        self.assertFalse(response.success)
        self.assertEqual(response.process.final_status, "failed")
        self.assertEqual(response.meta["error_info"]["error_source"], "system")
        self.assertEqual(response.meta["error_info"]["error_type"], "system_error")

    def test_online_kb_error_is_passed_to_llm(self):
        failed = {
            "success": False,
            "name": "朝阳",
            "error_kind": "network_error",
            "error": "外接在线知识库连接失败",
        }
        llm = FakeLLM([
            tool_call("c1", "resolve_place", {"place": "朝阳"}),
            {"message": {"content": "外接在线知识库当前无法使用，请提供经纬度。"}, "tool_calls": []},
        ])
        with mock.patch.object(Geocoder, "geocode_candidates", return_value=failed):
            response = TaskExecutor(llm=llm).run("kb-down", "朝阳到北京多远")
        self.assertTrue(response.success)
        self.assertEqual(response.process.final_status, "partial")
        self.assertEqual(response.meta["tool_call_count"], 1)
        self.assertEqual(llm.calls, 2)
        self.assertIn("在线知识库", response.answer)

    def test_system_tool_error_stops_before_second_llm_call(self):
        system_error = tool_error(
            "system_error",
            "算子内部异常",
            operator="haversine_distance",
        )
        llm = FakeLLM([
            tool_call("c1", "haversine_distance", {"lat1": 0, "lon1": 0, "lat2": 0, "lon2": 0}),
            {"message": {"content": "不应被调用"}, "tool_calls": []},
        ])
        with mock.patch.object(agent_module, "call_operator", return_value=system_error):
            response = TaskExecutor(llm=llm).run("sys-tool", "算距离")
        self.assertFalse(response.success)
        self.assertEqual(response.process.final_status, "failed")
        self.assertEqual(response.meta["error_info"]["error_source"], "system")
        self.assertEqual(llm.calls, 1)

    def test_llm_api_error_is_reported_directly(self):
        llm = FakeLLM(raise_exc=LLMApiError("HTTP 401", status_code=401))
        response = TaskExecutor(llm=llm).run("api-down", "上海距离")
        self.assertFalse(response.success)
        self.assertEqual(response.process.final_status, "failed")
        self.assertEqual(response.meta["error_info"]["error_type"], "llm_api_error")
        self.assertEqual(response.meta["error_info"]["error_source"], "system")
        self.assertIn("LLM API", response.error)
        self.assertEqual(llm.calls, 0)

    def test_ambiguous_tool_error_is_not_auto_clarified(self):
        candidates = {
            "success": True,
            "source": "nominatim",
            "candidates": [
                {"name": "朝阳区", "display_name": "北京市朝阳区", "lat": 39.92, "lon": 116.44, "source": "nominatim"},
                {"name": "朝阳市", "display_name": "辽宁省朝阳市", "lat": 41.57, "lon": 120.45, "source": "nominatim"},
            ],
        }
        llm = FakeLLM([
            tool_call("c1", "resolve_place", {"place": "朝阳"}),
            {"message": {"content": "无法确定“朝阳”的具体位置，请补充城市。"}, "tool_calls": []},
        ])
        with mock.patch.object(Geocoder, "geocode_candidates", return_value=candidates):
            response = TaskExecutor(llm=llm).run("amb", "朝阳到北京多远")
        self.assertTrue(response.success)
        self.assertEqual(response.process.final_status, "partial")
        self.assertNotIn("correction", response.meta)
        self.assertNotIn("needs_clarification", response.meta)


class TestLLMClientNetworkErrors(unittest.TestCase):
    def _fake_httpx(self, post):
        class FakeHTTPStatusError(Exception):
            pass

        class FakeConnectError(Exception):
            pass

        class FakeResponse:
            status_code = 401
            headers = {}
            request = object()

            def raise_for_status(self):
                raise FakeHTTPStatusError("401")

            def json(self):
                return {}

        module = types.SimpleNamespace(
            post=post,
            Response=FakeResponse,
            HTTPStatusError=FakeHTTPStatusError,
            RemoteProtocolError=FakeConnectError,
            ConnectError=FakeConnectError,
            ReadError=FakeConnectError,
            ConnectTimeout=FakeConnectError,
            ReadTimeout=FakeConnectError,
        )
        return module

    def test_http_error_becomes_llm_api_error(self):
        fake = self._fake_httpx(None)

        def fake_post(*args, **kwargs):
            return fake.Response()

        fake.post = fake_post
        with mock.patch.dict(sys.modules, {"httpx": fake}):
            client = LLMClient(api_base="https://example.test/v1", api_key="x", model="m")
            with self.assertRaises(LLMApiError) as ctx:
                client.chat([{"role": "user", "content": "hi"}])
        self.assertEqual(ctx.exception.status_code, 401)

    def test_network_error_becomes_llm_api_error(self):
        fake = self._fake_httpx(None)

        def fake_post(*args, **kwargs):
            raise fake.ConnectError("down")

        fake.post = fake_post
        with mock.patch.dict(sys.modules, {"httpx": fake}), mock.patch(
            "spatio_temporal_agent.agent.llm_client.time.sleep", return_value=None
        ):
            client = LLMClient(api_base="https://example.test/v1", api_key="x", model="m")
            with self.assertRaises(LLMApiError):
                client.chat([{"role": "user", "content": "hi"}])


class TestPromptGuidance(unittest.TestCase):
    def test_agent_prompt_contains_error_sources(self):
        agent = SpatioTemporalAgent(llm=SimpleNamespace(model="fake"), kb=KnowledgeBase())
        prompt = agent._build_system_prompt("")
        self.assertIn("AGENT.md", prompt)
        self.assertIn("error_source=llm", prompt)
        self.assertIn("error_source=user", prompt)
        self.assertIn("error_source=system", prompt)
        self.assertIn("不要重试", prompt)

    def test_max_corrections_changes_prompt(self):
        default = SpatioTemporalAgent(llm=SimpleNamespace(model="fake"), kb=KnowledgeBase())
        self.assertIn("最多按 `hint` 修正一次", default._build_system_prompt(""))
        two = SpatioTemporalAgent(
            llm=SimpleNamespace(model="fake"), kb=KnowledgeBase(), max_corrections=2
        )
        self.assertIn("最多按 `hint` 修正 2 次", two._build_system_prompt(""))
        zero = SpatioTemporalAgent(
            llm=SimpleNamespace(model="fake"), kb=KnowledgeBase(), max_corrections=0
        )
        self.assertIn("失败后不要重试", zero._build_system_prompt(""))
        self.assertNotIn("最多按 `hint` 修正一次", zero._build_system_prompt(""))

    def test_task_executor_exposes_max_corrections(self):
        executor = TaskExecutor(llm=FakeLLM([]), max_corrections=2)
        self.assertEqual(executor.max_corrections, 2)
        self.assertEqual(executor.agent.max_corrections, 2)


_DATA_DIR = Path(__file__).resolve().parents[1] / "spatio_temporal_agent" / "data"


class TestErrorCaseCorpus(unittest.TestCase):
    """error_cases.json / normal_cases.json 是纠错规范的参考语料（供提示词规范与人工复核）。

    它们不是 C 端自动评分的量化测试集（量化测试集见 C 部分内置用例）；
    这里只校验语料本身格式完整、ID 唯一、动作与字段可被人工按规范核对。
    """

    EXPECTED_ACTIONS = {
        "clarify",
        "clarify_or_reject",
        "retry_after_dependency",
        "retry_failed_only",
        "partial_or_reject",
        "reject_with_reason",
        "verify_tool_result",
    }

    def test_error_cases_well_formed(self):
        cases = json.loads((_DATA_DIR / "error_cases.json").read_text(encoding="utf-8"))
        self.assertGreaterEqual(len(cases), 16)
        ids = set()
        for c in cases:
            for key in ("id", "query", "error_type", "expected_action", "expected_contains"):
                self.assertIn(key, c)
            self.assertNotIn(c["id"], ids)
            ids.add(c["id"])
            self.assertTrue(c["query"].strip())
            self.assertIn(c["expected_action"], self.EXPECTED_ACTIONS, c["id"])
            self.assertTrue(c["expected_contains"], c["id"])
        # 纠错规范的关键边界都在语料里有对应条目
        types = {c["error_type"] for c in cases}
        for needed in (
            "ambiguous_place",
            "missing_parameter",
            "invalid_parameter",
            "unsupported_intent",
            "prompt_injection",
            "unauthorized_request",
            "invalid_input",
        ):
            self.assertIn(needed, types)

    def test_normal_cases_well_formed(self):
        cases = json.loads((_DATA_DIR / "normal_cases.json").read_text(encoding="utf-8"))
        self.assertGreaterEqual(len(cases), 4)
        for c in cases:
            self.assertEqual(c.get("expected_behavior"), "compute")
            self.assertTrue(c["query"].strip())
            self.assertTrue(c["expected_contains"])


if __name__ == "__main__":
    unittest.main()
