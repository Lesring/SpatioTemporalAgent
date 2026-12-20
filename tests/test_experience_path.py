"""T9：经验 / 规则快速路径单测（离线，不调 LLM）。"""

from __future__ import annotations

import os
import unittest
from unittest import mock

from spatio_temporal_agent.agent.experience import (
    execute_experience_plan,
    experience_enabled,
    match_experience,
    try_experience_path,
)
from spatio_temporal_agent.agent.executor import TaskExecutor


class SilentLLM:
    """经验路径不应调用 LLM；若调用则失败。"""

    model = "should-not-be-called"

    def chat(self, messages, tools=None):
        raise AssertionError("经验快路径不应调用 LLM")


class TestExperienceMatching(unittest.TestCase):
    def test_distance_template(self):
        plan = match_experience("计算上海到北京的距离")
        self.assertIsNotNone(plan)
        self.assertEqual(plan.rule_id, "distance_ab")
        self.assertEqual(plan.place_slots, ["上海", "北京"])
        ops = [s["op"] for s in plan.formula_steps]
        self.assertEqual(ops, ["resolve_place", "resolve_place", "haversine_distance"])

    def test_destination_template(self):
        plan = match_experience("从上海出发向正东走10公里")
        self.assertIsNotNone(plan)
        self.assertEqual(plan.rule_id, "destination_from_place")
        self.assertEqual(plan.compute_ops[0]["bearing_deg"], 90.0)
        self.assertEqual(plan.compute_ops[0]["distance_m"], 10000.0)

    def test_buffer_template(self):
        plan = match_experience("以上海为中心半径5000米的缓冲区")
        self.assertIsNotNone(plan)
        self.assertEqual(plan.rule_id, "buffer_around_place")

    def test_bearing_template(self):
        plan = match_experience("从上海看北京的方位角")
        self.assertIsNotNone(plan)
        self.assertEqual(plan.rule_id, "bearing_ab")

    def test_non_match(self):
        self.assertIsNone(match_experience("今天天气怎么样"))
        self.assertIsNone(match_experience("半径改成8000"))

    def test_coordinate_like_slots_fall_back(self):
        self.assertIsNone(match_experience("计算(31.2, 121.4)到(39.9, 116.4)的距离"))
        self.assertIsNone(match_experience("计算点(31.2,121.4)到点(39.9,116.4)的距离"))
        self.assertIsNone(match_experience("上海到(39.9,116.4)的距离"))
        self.assertIsNone(match_experience("以(31.2,121.4)为中心半径5000米的缓冲区"))

    def test_composite_query_falls_back(self):
        self.assertIsNone(match_experience("计算上海到北京的距离和方位角"))
        self.assertIsNone(
            match_experience(
                "上海到北京的距离是多少？另外，北京时间 2026-10-18 08:00 对应的伦敦时间是几点？"
            )
        )
        self.assertIsNone(
            match_experience("计算上海到北京的距离，并告诉我从上海看北京的方位角")
        )
        self.assertIsNone(match_experience("上海到北京的距离，伦敦现在什么时候？"))
        # 仅有一个任务意图、带常见后缀的简单问法仍走经验路径
        self.assertIsNotNone(match_experience("上海到北京的距离是多少？"))
        self.assertIsNotNone(match_experience("计算上海到北京的球面距离，并用公里表示。"))


class TestExperienceExecution(unittest.TestCase):
    def test_execute_distance(self):
        plan = match_experience("上海到杭州的距离")
        raw = execute_experience_plan(plan)
        self.assertTrue(raw["experience_hit"])
        self.assertEqual(raw["llm_call_count"], 0)
        self.assertIn("haversine_distance", [tc["operator"] for tc in raw["tool_calls_made"]])
        self.assertIn("公里", raw["answer"])
        # 公式不含最终答案数值字段
        self.assertTrue(all("result" not in step or "lat" in str(step) for step in raw["experience_formula"]))

    def test_default_disabled(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("AGENT_EXPERIENCE_PATH", None)
            self.assertFalse(experience_enabled())
            self.assertIsNone(try_experience_path("上海到北京的距离"))

    def test_enabled_via_env(self):
        with mock.patch.dict(os.environ, {"AGENT_EXPERIENCE_PATH": "1"}):
            raw = try_experience_path("上海到北京的距离")
            self.assertIsNotNone(raw)
            self.assertTrue(raw["experience_hit"])

    def test_executor_force_on_skips_llm(self):
        ex = TaskExecutor(llm=SilentLLM(), parallel_tools=False)
        resp = ex.run("e1", "计算上海到北京的距离", use_experience=True)
        self.assertTrue(resp.success)
        self.assertTrue(resp.meta.get("experience_hit"))
        self.assertEqual(resp.meta.get("experience_rule"), "distance_ab")
        self.assertEqual(resp.meta.get("llm_call_count"), 0)
        self.assertIn("resolve_place", resp.meta["operator_names"])
        self.assertIn("haversine_distance", resp.meta["operator_names"])
        self.assertIn("经验规则模板生成回答", resp.process.steps[-1].message)
        self.assertNotIn("LLM 第", resp.process.steps[-1].message)

    def test_executor_default_off_calls_llm(self):
        class OneShotLLM:
            model = "fake"

            def chat(self, messages, tools=None):
                return {"message": {"content": "走 LLM 路径"}, "tool_calls": []}

        with mock.patch.dict(os.environ, {"AGENT_EXPERIENCE_PATH": "0"}):
            ex = TaskExecutor(llm=OneShotLLM(), parallel_tools=False)
            resp = ex.run("e2", "计算上海到北京的距离", use_experience=False)
            self.assertTrue(resp.success)
            self.assertFalse(resp.meta.get("experience_hit"))
            self.assertEqual(resp.answer, "走 LLM 路径")

    def test_operator_failure_falls_back_to_llm(self):
        class FallbackLLM:
            model = "fake-fallback"

            def __init__(self):
                self.called = False

            def chat(self, messages, tools=None):
                self.called = True
                return {"message": {"content": "LLM 兜底回答"}, "tool_calls": []}

        llm = FallbackLLM()
        failed = {"success": False, "error": "模拟算子失败", "error_type": "system_error",
                  "error_source": "system", "retryable": False, "handled_by": "program"}
        with mock.patch(
            "spatio_temporal_agent.agent.experience.call_operator",
            return_value=failed,
        ):
            ex = TaskExecutor(llm=llm, parallel_tools=False)
            resp = ex.run("e3", "计算上海到北京的距离", use_experience=True)
        self.assertTrue(llm.called, "经验路径算子失败后应回退到 LLM")
        self.assertFalse(resp.meta.get("experience_hit"))
        self.assertEqual(resp.answer, "LLM 兜底回答")


class TestExperienceOnOffCompare(unittest.TestCase):
    """用同一测试集对比开/关经验路径（离线）。"""

    CASES = [
        "计算上海到北京的距离",
        "从杭州出发向正北走5公里",
        "以武汉为中心半径8000米的缓冲区",
        "从上海看北京的方位角",
    ]

    def test_on_off_hit_rates(self):
        off_hits = 0
        on_hits = 0
        on_answers = []
        for q in self.CASES:
            with mock.patch.dict(os.environ, {"AGENT_EXPERIENCE_PATH": "0"}):
                if try_experience_path(q) is not None:
                    off_hits += 1
            with mock.patch.dict(os.environ, {"AGENT_EXPERIENCE_PATH": "1"}):
                raw = try_experience_path(q)
                if raw and raw.get("experience_hit"):
                    on_hits += 1
                    on_answers.append(raw["answer"])

        self.assertEqual(off_hits, 0, "默认关闭时不应命中")
        self.assertEqual(on_hits, len(self.CASES))
        self.assertTrue(all(a.strip() for a in on_answers))


if __name__ == "__main__":
    unittest.main()
