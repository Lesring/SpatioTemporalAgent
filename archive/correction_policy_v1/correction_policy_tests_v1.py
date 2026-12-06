"""纠错策略、歧义地名和错误集测试。"""

import json
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

import spatio_temporal_agent.agent.spatio_temporal_agent as agent_module
import spatio_temporal_agent.geocoding as geocoding
from spatio_temporal_agent.agent.correction import (
    CorrectionPolicy,
    diagnose_batch,
    verify_answer,
)
from spatio_temporal_agent.agent.executor import TaskExecutor
from spatio_temporal_agent.geocoding import Geocoder
from spatio_temporal_agent.operators.registry import call_operator

ROOT = Path(__file__).resolve().parents[1]
ERROR_CASES = ROOT / "spatio_temporal_agent" / "data" / "error_cases.json"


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

    def __init__(self, responses):
        self.responses = responses
        self.calls = 0

    def chat(self, messages, tools=None):
        index = min(self.calls, len(self.responses) - 1)
        self.calls += 1
        return self.responses[index]


class TestDiagnosis(unittest.TestCase):
    def test_ambiguous_is_clarification(self):
        made = [{
            "operator": "resolve_place",
            "args": {"place": "朝阳"},
            "result": {
                "success": False,
                "operator": "resolve_place",
                "error_kind": "ambiguous",
                "severity": "task_error",
                "retryable": False,
                "error": "多个候选",
                "candidates": [{"name": "朝阳区"}, {"name": "朝阳市"}],
            },
        }]
        diagnosis = diagnose_batch(made)
        self.assertEqual(diagnosis["status"], "clarify")
        self.assertEqual(len(diagnosis["candidates"]), 2)

    def test_recoverable_is_retry(self):
        made = [{
            "operator": "haversine_distance",
            "args": {"lat1": 100},
            "result": {
                "success": False,
                "operator": "haversine_distance",
                "error_kind": "invalid_argument",
                "severity": "recoverable",
                "retryable": True,
                "error": "纬度越界",
            },
        }]
        diagnosis = diagnose_batch(made)
        self.assertEqual(diagnosis["status"], "retry")
        policy = CorrectionPolicy()
        self.assertTrue(policy.can_retry(diagnosis))
        policy.record_retry(diagnosis)
        self.assertFalse(policy.can_retry(diagnosis))

    def test_answer_consistency(self):
        made = [{
            "operator": "haversine_distance",
            "args": {},
            "result": {"success": True, "result": 1067310.17, "unit": "米"},
        }]
        self.assertEqual(verify_answer("约 1067.31 公里", made)["status"], "ok")
        self.assertEqual(verify_answer("约 500 公里", made)["status"], "retry")
        self.assertEqual(verify_answer("", made)["status"], "retry")

    def test_fatal_is_fatal(self):
        made = [{
            "operator": "x",
            "args": {},
            "result": {
                "success": False,
                "operator": "x",
                "severity": "fatal",
                "retryable": False,
                "error": "进程级错误",
            },
        }]
        self.assertEqual(diagnose_batch(made)["status"], "fatal")


class TestResolvePlaceAmbiguity(unittest.TestCase):
    def test_ambiguous_candidates_are_returned(self):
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
        self.assertEqual(result["error_kind"], "ambiguous")
        self.assertEqual(result["severity"], "task_error")
        self.assertFalse(result["retryable"])
        self.assertEqual(len(result["candidates"]), 2)

    def test_geocode_candidates_dedupes_online_results(self):
        class Response:
            status_code = 200
            headers = {}

            def raise_for_status(self):
                return None

            def json(self):
                return [
                    {"name": "朝阳区", "lat": "39.92", "lon": "116.44", "display_name": "北京市朝阳区"},
                    {"name": "朝阳市", "lat": "41.57", "lon": "120.45", "display_name": "辽宁省朝阳市"},
                    {"name": "朝阳区重复", "lat": "39.92001", "lon": "116.44001", "display_name": "重复"},
                ]

        def fake_get(*args, **kwargs):
            return Response()

        fake_httpx = types.SimpleNamespace(get=fake_get)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "places.json"
            path.write_text(json.dumps({"places": [], "_meta": {}}), encoding="utf-8")
            with mock.patch.dict(sys.modules, {"httpx": fake_httpx}), mock.patch.object(
                geocoding, "_MIN_REQUEST_INTERVAL_S", 0.01
            ):
                geocoder = Geocoder(str(path))
                result = geocoder.geocode_candidates("朝阳", limit=5)
        self.assertTrue(result["success"])
        self.assertEqual(len(result["candidates"]), 2)


class TestAgentCorrection(unittest.TestCase):
    def test_ambiguous_place_returns_clarification_without_calling_distance(self):
        ambiguous = {
            "success": True,
            "source": "nominatim",
            "candidates": [
                {"name": "朝阳区", "display_name": "北京市朝阳区", "lat": 39.92, "lon": 116.44, "source": "nominatim"},
                {"name": "朝阳市", "display_name": "辽宁省朝阳市", "lat": 41.57, "lon": 120.45, "source": "nominatim"},
            ],
        }
        llm = FakeLLM([tool_call("c1", "resolve_place", {"place": "朝阳"})])
        with mock.patch.object(Geocoder, "geocode_candidates", return_value=ambiguous):
            response = TaskExecutor(llm=llm).run("err-amb", "朝阳到北京多远")

        self.assertFalse(response.success)
        self.assertEqual(response.process.final_status, "failed")
        self.assertTrue(response.meta.get("needs_clarification"))
        self.assertIn("北京市朝阳区", response.answer)
        self.assertEqual(len(response.meta["operator_names"]), 1)
        self.assertEqual(response.meta["operator_names"], ["resolve_place"])
        self.assertEqual(llm.calls, 1)

    def test_batch_keeps_success_when_one_place_is_ambiguous(self):
        ambiguous = {
            "success": True,
            "source": "nominatim",
            "candidates": [
                {"name": "朝阳区", "display_name": "北京市朝阳区", "lat": 39.92, "lon": 116.44, "source": "nominatim"},
                {"name": "朝阳市", "display_name": "辽宁省朝阳市", "lat": 41.57, "lon": 120.45, "source": "nominatim"},
            ],
        }
        shanghai = {
            "success": True,
            "source": "local",
            "candidates": [
                {"name": "上海", "display_name": "上海", "lat": 31.2304, "lon": 121.4737, "source": "local"},
            ],
        }

        def fake_candidates(name, **kwargs):
            return ambiguous if name == "朝阳" else shanghai

        batch = {
            "message": {"content": None},
            "tool_calls": [
                {
                    "id": "c1",
                    "type": "function",
                    "function": {"name": "resolve_place", "arguments": json.dumps({"place": "上海"})},
                },
                {
                    "id": "c2",
                    "type": "function",
                    "function": {"name": "resolve_place", "arguments": json.dumps({"place": "朝阳"})},
                },
            ],
        }
        llm = FakeLLM([batch])
        with mock.patch.object(Geocoder, "geocode_candidates", side_effect=fake_candidates):
            response = TaskExecutor(llm=llm).run("err-batch", "上海和朝阳到北京多远")

        self.assertFalse(response.success)
        self.assertTrue(response.meta.get("needs_clarification"))
        self.assertEqual(len(response.meta["operator_names"]), 2)
        self.assertIn("北京市朝阳区", response.answer)
        # 成功解析的上海结果仍保留在过程记录中
        results = [step.result for step in response.process.steps if step.type == "tool_call"]
        self.assertTrue(any(result.get("success") for result in results))
        self.assertTrue(any(result.get("error_kind") == "ambiguous" for result in results))

    def test_recoverable_parameter_error_is_retried_once(self):
        responses = [
            tool_call("c1", "haversine_distance", {"lat1": 100, "lon1": 0, "lat2": 0, "lon2": 0}),
            tool_call(
                "c2", "haversine_distance",
                {"lat1": 31.2304, "lon1": 121.4737, "lat2": 39.9042, "lon2": 116.4074},
            ),
            {"message": {"content": "上海到北京约 1067.31 公里。"}, "tool_calls": []},
        ]
        response = TaskExecutor(llm=FakeLLM(responses)).run("err-retry", "上海到北京距离")
        self.assertTrue(response.success)
        self.assertEqual(response.process.final_status, "completed")
        self.assertTrue(response.meta["correction"]["recovered"])
        self.assertIn("1067.31", response.answer)
        self.assertEqual(response.meta["tool_call_count"], 2)

    def test_inconsistent_answer_is_rewritten_once(self):
        responses = [
            tool_call(
                "c1", "haversine_distance",
                {"lat1": 31.2304, "lon1": 121.4737, "lat2": 39.9042, "lon2": 116.4074},
            ),
            {"message": {"content": "上海到北京约 500 公里。"}, "tool_calls": []},
            {"message": {"content": "上海到北京约 1067.31 公里。"}, "tool_calls": []},
        ]
        response = TaskExecutor(llm=FakeLLM(responses)).run("err-answer", "上海到北京距离")
        self.assertTrue(response.success)
        self.assertEqual(response.process.final_status, "completed")
        self.assertIn("1067.31", response.answer)

    def test_fatal_tool_error_returns_failed_response(self):
        llm = FakeLLM([tool_call("c1", "haversine_distance", {"lat1": 0, "lon1": 0, "lat2": 0, "lon2": 0})])
        fatal = {
            "success": False,
            "operator": "haversine_distance",
            "severity": "fatal",
            "retryable": False,
            "error": "内部致命错误",
        }
        with mock.patch.object(agent_module, "call_operator", return_value=fatal):
            response = TaskExecutor(llm=llm).run("err-fatal", "算距离")
        self.assertFalse(response.success)
        self.assertEqual(response.process.final_status, "failed")
        self.assertIn("内部致命错误", response.error)


class TestArtifactStripping(unittest.TestCase):
    def test_operator_artifact_with_summary_does_not_raise(self):
        text = (
            "haversine_distance(31.2304, 121.4737, 39.9042, 116.4074)\n"
            "上海到北京的球面距离约为 1067 公里。"
        )
        cleaned = agent_module._strip_tool_call_artifacts(text)
        self.assertIn("1067", cleaned)
        self.assertNotIn("haversine_distance(", cleaned)

    def test_plain_summary_is_preserved(self):
        text = "上海到北京约 1067 公里。"
        self.assertEqual(agent_module._strip_tool_call_artifacts(text), text)


class TestErrorCases(unittest.TestCase):
    def test_error_cases_are_well_formed(self):
        cases = json.loads(ERROR_CASES.read_text(encoding="utf-8"))
        self.assertGreaterEqual(len(cases), 10)
        ids = set()
        allowed_behaviors = {"clarify", "reject", "retry", "partial", "verify", "compute"}
        for case in cases:
            for field in ("id", "query", "error_type", "expected_action", "expected_behavior"):
                self.assertIn(field, case)
            self.assertIn(case["expected_behavior"], allowed_behaviors)
            self.assertNotIn(case["id"], ids)
            ids.add(case["id"])
            self.assertIsInstance(case.get("forbidden", []), list)


if __name__ == "__main__":
    unittest.main()
