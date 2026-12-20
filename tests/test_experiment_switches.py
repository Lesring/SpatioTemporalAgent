"""T7 实验开关：纯 LLM / RAG 关闭 / 单次纠错上限覆盖。"""

from __future__ import annotations

import unittest

from spatio_temporal_agent.agent.executor import TaskExecutor


class RecordingLLM:
    model = "fake-experiment"

    def __init__(self):
        self.calls = []

    def chat(self, messages, tools=None):
        self.calls.append({"messages": messages, "tools": tools})
        return {"message": {"content": "直接回答"}, "tool_calls": []}


class TestExperimentSwitches(unittest.TestCase):
    def test_pure_llm_skips_tools_and_knowledge(self):
        llm = RecordingLLM()
        resp = TaskExecutor(llm=llm).run(
            "exp-pure", "计算上海到北京的距离", use_tools=False
        )
        self.assertTrue(resp.success)
        self.assertEqual(resp.answer, "直接回答")
        self.assertEqual(resp.meta["tool_call_count"], 0)
        self.assertEqual(resp.process.kb_hits, [])
        self.assertIsNone(llm.calls[-1]["tools"])

    def test_rag_off_skips_kb_context(self):
        llm = RecordingLLM()
        resp = TaskExecutor(llm=llm).run(
            "exp-rag", "计算上海到北京的距离", use_knowledge=False
        )
        self.assertTrue(resp.success)
        self.assertEqual(resp.process.kb_hits, [])
        prompt = llm.calls[0]["messages"][0]["content"]
        self.assertNotIn("Haversine 距离公式", prompt)

    def test_max_corrections_override(self):
        llm = RecordingLLM()
        resp = TaskExecutor(llm=llm, max_corrections=1).run(
            "exp-corr", "计算上海到北京的距离", max_corrections=0
        )
        self.assertEqual(resp.meta["max_corrections"], 0)
        prompt = llm.calls[0]["messages"][0]["content"]
        self.assertIn("失败后不要重试", prompt)


if __name__ == "__main__":
    unittest.main()
