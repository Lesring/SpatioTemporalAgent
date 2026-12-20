# 固定测试集说明（评测基线）

本目录保存评测使用的固定测试集，避免后续修改代码或界面后无法复现报告。
生成时间：2026-12-20；来源提交：`0971bae`。文件校验和见 `manifest.json`。

| 文件 | 条数 | 用途 | 是否调用 LLM |
|---|---:|---|---|
| `c_default_100.json` | 100 | T2 主评测；T7 的 RAG / 纠错 / 纯 LLM baseline；T9 的 100 条全量对比 | T2/T7 需要；T9 离线对比不需要 |
| `retrieval_probes_16.json` | 16 | T6：原字段加权 vs BM25 的 top-1 / top-3 检索探针对比 | 不需要 |
| `tool_mode_cases_30.json` | 30 | T7：三种工具模式基准（逐步串行 / 同轮串行 / 同轮并行） | 需要 |
| `experience_templates_9.json` | 9 | T9：经验快路径 9 条模板/对照专项（7 条模板 + 2 条负例） | 不需要 |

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
