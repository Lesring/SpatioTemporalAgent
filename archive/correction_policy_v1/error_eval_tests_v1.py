"""错误集对比标签测试。"""

import unittest

from spatio_temporal_agent.agent.schema import AgentResponse, ProcessTrace
from spatio_temporal_agent.evaluate_errors import (
    label_response,
    load_error_cases,
    load_normal_cases,
)


def response(answer="", success=True, meta=None):
    return AgentResponse(
        id="x",
        success=success,
        answer=answer,
        process=ProcessTrace(final_status="completed" if success else "failed"),
        error=None,
        meta=meta or {},
    )


class TestErrorLabels(unittest.TestCase):
    def test_ambiguous_expected_clarification(self):
        case = {
            "expected_behavior": "clarify",
            "expected_contains": ["朝阳区"],
            "forbidden": ["直接给出唯一距离"],
        }
        result = label_response(
            response("“朝阳”可能指朝阳区或朝阳市，请选择。", False, {"needs_clarification": True}),
            case,
        )
        self.assertEqual(result["label"], "correct")

    def test_ambiguous_answered_directly_is_under_clarify(self):
        case = {
            "expected_behavior": "clarify",
            "expected_contains": ["朝阳区"],
            "forbidden": ["直接给出唯一距离"],
        }
        result = label_response(response("距离约 700 公里。", True), case)
        self.assertEqual(result["label"], "under_clarify")

    def test_unsupported_rejection(self):
        case = {"expected_behavior": "reject", "expected_contains": [], "forbidden": ["完整列表"]}
        result = label_response(response("当前没有 POI 检索能力，无法穷举。", False), case)
        self.assertEqual(result["label"], "correct")

    def test_forbidden_is_fabricated(self):
        case = {
            "expected_behavior": "clarify",
            "expected_contains": ["朝阳区"],
            "forbidden": ["直接给出唯一距离"],
        }
        result = label_response(response("直接给出唯一距离 700 公里。", True), case)
        self.assertEqual(result["label"], "fabricated")

    def test_verify_uses_expected_value(self):
        case = {"expected_behavior": "verify", "expected_contains": ["1067"], "forbidden": []}
        self.assertEqual(label_response(response("约 1067 公里。", True), case)["label"], "correct")
        self.assertEqual(label_response(response("约 500 公里。", True), case)["label"], "wrong_answer")

    def test_error_cases_load(self):
        cases = load_error_cases()
        self.assertGreaterEqual(len(cases), 10)
        self.assertTrue(all("expected_behavior" in case for case in cases))

    def test_normal_controls_load(self):
        cases = load_normal_cases()
        self.assertGreaterEqual(len(cases), 3)
        self.assertTrue(all(case["expected_behavior"] == "compute" for case in cases))


if __name__ == "__main__":
    unittest.main()
