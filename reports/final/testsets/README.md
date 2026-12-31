# 固定测试集说明（评测基线）

本目录保存评测使用的固定测试集，避免后续修改代码或界面后无法复现报告。
生成时间：2026-12-20；来源提交：`0971bae`。文件校验和见 `manifest.json`。

| 文件 | 条数 | 用途 | 是否调用 LLM |
|---|---:|---|---|
| `c_default_100.json` | 100 | T2 主评测；T7 的 RAG / 纠错 / 纯 LLM baseline；T9 的 100 条全量对比 | T2/T7 需要；T9 离线对比不需要 |
| `retrieval_probes_16.json` | 16 | T6：原字段加权 vs BM25 的 top-1 / top-3 检索探针对比 | 不需要 |
| `tool_mode_cases_30.json` | 30 | T7：三种工具模式基准（逐步串行 / 同轮串行 / 同轮并行） | 需要 |
| `experience_templates_9.json` | 9 | T9：经验快路径 9 条模板/对照专项（7 条模板 + 2 条负例） | 不需要 |
| `numeric_accuracy_30.json` | 30 | 数值准确性专项：比较纯 LLM 与 Agent 最终回答的数值（不替代业务流程评测） | 需要 |

## 使用约定

- **T2、T7 RAG 开/关、纠错开/关、纯 LLM baseline、T9 全量对比**：统一以 `c_default_100.json` 为输入，保持同模型、同日期、同测试集。
- **T7 三种工具模式**：任务允许直接引用已有 30 条真实基准，使用 `tool_mode_cases_30.json`；它和 `c_default_100.json` 是不同口径，报告中需注明。
- **T6**：使用 `retrieval_probes_16.json`，它是检索算法探针，不是端到端测试集。
- **T9**：主对比建议在 100 条上做离线统计；`experience_templates_9.json` 作为模板专项补充。

## 导入 C 端

`c_default_100.json` 是 C 端「测试集 → 导出 JSON」的格式，可在「批量评测 → 测试集」页面直接导入。
如果浏览器里还残留旧版 41/43/47 条测试集，先点「恢复内置测试集」，确认显示 100 条后再导出/运行。

## 说明

- `c_default_100.json` 包含 26 条复合多步用例，以及地名、几何、时间、边界鲁棒、安全注入各类别。
- 其他三个文件是专项固定集合，字段和来源分别为：
  - `retrieval_probes_16.json`：`tools/kb_coverage.py` 的 `PROBES`
  - `tool_mode_cases_30.json`：`benchmark_tool_modes.py` 的 `CASES`
  - `experience_templates_9.json`：`spatio_temporal_agent/benchmark_experience.py` 的 `CASES`
- 后续脚本应显式读取本目录文件，不要依赖代码里可能变化的默认数组。

## 数值准确性专项

`numeric_accuracy_30.json` 专供 `tools/evaluate_numeric_accuracy.py` 使用，字段为 `reference`（参考值、允许区间、单位，以及 Agent 的关键算子 `operator`、结果路径 `result_path`、结果变换 `result_transform` 和 `source_unit`），与 C 端 100 条主测试集的 `expectOps` / `expectResults` 格式不同，不能直接作为 C 端测试集导入。

脚本默认分别输出两套结果：

- **Agent**：主准确率只看最终回答中提取出的数值，与 `min` / `max` 比较；关键算子是否调用、其结果是否在范围内只作流程标注，不影响主通过率。
- **纯 LLM**：输出逐题原始回答、题目、参考答案、自动提取/自动判定（辅助）和空白的“人工判定 / 备注”列；最终以人工核对为准。

脚本默认每条 `/v1/ask` 等待 600 秒；遇到 HTTP/接口错误或后端返回 `success=false` 时默认重试 2 次（可用 `--retries`、`--retry-delay` 调整）。纯 LLM 若模型正常拒答但没有数值，不会重试；这是模型回答，不是接口错误。

Qwen 的思考模式可以通过 profile 的 `"enable_thinking": false` 关闭；当前 `qwen-4b`、`qwen-27b` 已关闭。本地 Ollama 的 LFM3 通过 `"reasoning_effort": "none"` 关闭思考，当前 `lfm3` 已配置。pure 与 Agent 使用同一 profile 设置；修改配置后需重启后端。

结果 JSON 记录每条的脚本端总耗时 `elapsed_s`（含重试）和后端处理耗时 `backend_elapsed_ms`；报告和人工核对清单也会显示耗时，并给出 Agent / 纯 LLM 的平均、中位数和最大耗时。

默认输出文件名包含实际模型 id 的 slug，例如 `deepseek-flash`、`Qwen_Qwen3.5-4B`、`lfm3`，避免多个模型互相覆盖：

```text
reports/final/numeric_accuracy_30-<model-slug>-agent-results.json
reports/final/numeric_accuracy_30-<model-slug>-agent-results.md
reports/final/numeric_accuracy_30-<model-slug>-pure-answers.json
reports/final/numeric_accuracy_30-<model-slug>-pure-manual-review.md
reports/final/numeric_accuracy_30-<model-slug>-pure-manual-review.csv
```
