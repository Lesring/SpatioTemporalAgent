"""A-B 联调测试：用假 LLM 验证 B 能调用 A 的知识库和算子。"""

import json
import unittest

try:
    from spatio_temporal_agent.agent.executor import TaskExecutor
except ImportError:
    TaskExecutor = None


class FakeLLM:
    """按工具结果数量返回固定的 tool_call 序列，不访问网络。"""

    model = "fake-llm"

    def chat(self, messages, tools=None):
        tool_count = sum(1 for message in messages if message.get("role") == "tool")
        if tool_count == 0:
            return self._tool_call("call-1", "resolve_place", {"place": "上海"})
        if tool_count == 1:
            return self._tool_call("call-2", "resolve_place", {"place": "北京"})
        if tool_count == 2:
            return self._tool_call(
                "call-3",
                "haversine_distance",
                {"lat1": 31.2304, "lon1": 121.4737, "lat2": 39.9042, "lon2": 116.4074},
            )
        return {
            "message": {"content": "上海到北京的球面距离约为 1067.31 公里。"},
            "tool_calls": [],
        }

    @staticmethod
    def _tool_call(call_id, name, arguments):
        return {
            "message": {"content": None},
            "tool_calls": [
                {
                    "id": call_id,
                    "type": "function",
                    "function": {
                        "name": name,
                        "arguments": json.dumps(arguments, ensure_ascii=False),
                    },
                }
            ],
        }


class MultiToolFakeLLM:
    """Returns two independent tool calls in one round without network access."""

    model = "fake-multi-tool-llm"

    def __init__(self):
        self.chat_calls = 0

    def chat(self, messages, tools=None):
        self.chat_calls += 1
        tool_count = sum(1 for message in messages if message.get("role") == "tool")
        serial_mode = "逐步串行工具模式" in messages[0].get("content", "")
        if (serial_mode and tool_count >= 2) or (not serial_mode and tool_count > 0):
            return {
                "message": {"content": "两项计算已完成。"},
                "tool_calls": [],
            }

        calls = [
            ("call-distance-1", {
                "lat1": 31.2304, "lon1": 121.4737,
                "lat2": 39.9042, "lon2": 116.4074,
            }),
            ("call-distance-2", {
                "lat1": 30.2741, "lon1": 120.1551,
                "lat2": 30.5928, "lon2": 114.3055,
            }),
        ]
        tool_calls = [
            {
                "id": call_id,
                "type": "function",
                "function": {
                    "name": "haversine_distance",
                    "arguments": json.dumps(args),
                },
            }
            for call_id, args in calls
        ]
        if serial_mode:
            tool_calls = tool_calls[tool_count:]
        return {
            "message": {"content": None},
            "tool_calls": tool_calls,
        }


@unittest.skipIf(TaskExecutor is None, "需要 B 的 agent 模块；合并到 B 仓库后再运行")
class TestABIntegration(unittest.TestCase):
    def test_task_executor_uses_a_knowledge_and_operators(self):
        executor = TaskExecutor(llm=FakeLLM())
        response = executor.run("ab-1", "上海到北京的距离")

        self.assertTrue(response.success)
        self.assertIsNone(response.error)
        self.assertEqual(response.process.final_status, "completed")
        self.assertIn("1067.31", response.answer)
        self.assertEqual(
            response.meta["operator_names"],
            ["resolve_place", "resolve_place", "haversine_distance"],
        )
        self.assertEqual(response.meta["tool_call_count"], 3)

        kb_titles = [item["title"] for item in response.process.kb_hits]
        self.assertIn("Haversine 距离公式", kb_titles)
        self.assertIn("Haversine", response.process.kb_context)

        steps = response.process.steps
        self.assertEqual(steps[0].type, "kb_retrieve")
        self.assertEqual(
            [step.name for step in steps[1:4]],
            ["resolve_place", "resolve_place", "haversine_distance"],
        )
        self.assertEqual(steps[-1].type, "llm_answer")

    def test_request_modes_separate_step_batch_and_execution_parallelism(self):
        executor = TaskExecutor(llm=MultiToolFakeLLM(), parallel_tools=True)
        query = "计算两组坐标距离"

        step_serial = executor.run("step-serial", query, tool_mode="step_serial")
        self.assertEqual(step_serial.meta["tool_mode"], "step_serial")
        self.assertFalse(step_serial.meta["parallel"]["enabled"])
        self.assertEqual(step_serial.meta["parallel"]["parallel_batches"], 0)
        self.assertEqual(step_serial.meta["tool_call_count"], 2)
        self.assertEqual(step_serial.meta["llm_call_count"], 3)
        self.assertEqual(step_serial.meta["serial_tool_calls_trimmed"], 1)
        self.assertEqual(len(step_serial.meta["parallel"]["rounds"]), 2)

        batch_serial = executor.run("batch-serial", query, tool_mode="batch_serial")
        self.assertEqual(batch_serial.meta["tool_mode"], "batch_serial")
        self.assertFalse(batch_serial.meta["parallel"]["enabled"])
        self.assertEqual(batch_serial.meta["tool_call_count"], 2)
        self.assertEqual(batch_serial.meta["llm_call_count"], 2)
        self.assertEqual(len(batch_serial.meta["parallel"]["rounds"]), 1)
        self.assertEqual(batch_serial.meta["parallel"]["rounds"][0]["count"], 2)
        self.assertFalse(batch_serial.meta["parallel"]["rounds"][0]["parallel"])

        batch_parallel = executor.run("batch-parallel", query, tool_mode="batch_parallel")
        self.assertEqual(batch_parallel.meta["tool_mode"], "batch_parallel")
        self.assertTrue(batch_parallel.meta["parallel"]["enabled"])
        self.assertEqual(batch_parallel.meta["parallel"]["parallel_batches"], 1)
        self.assertEqual(batch_parallel.meta["tool_call_count"], 2)
        self.assertEqual(batch_parallel.meta["llm_call_count"], 2)
        self.assertTrue(batch_parallel.meta["parallel"]["rounds"][0]["parallel"])
        self.assertTrue(executor.agent.parallel_tools)


if __name__ == "__main__":
    unittest.main()
