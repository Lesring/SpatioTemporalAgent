# 纠错策略 v1 归档

归档日期：2026-12-06。

本目录保存已经撤出运行时的自动纠错实现，仅用于审计和复现，不被 `spatio_temporal_agent` 导入。

## 为什么归档

真实 LLM 对比（DeepSeek `deepseek-flash`，12 条边界错误 + 3 条正常对照，3 次独立运行）没有显示稳定收益：

- baseline 总正确数为 11、12、12 / 15；
- 纠错版总正确数为 13、9、11 / 15；
- 三次合计：纠错版多正确 3 次、回退 5 次；
- 纠错版在“朝阳”等可解析地名上出现过过度澄清。

因此自动重试、自动澄清和回答改写不再作为默认运行时行为。A 层结构化错误字段、错误诊断纯函数和数值一致性校验保留。

## 文件

| 文件 | 内容 |
|---|---|
| `correction_policy.py` | 原 `agent/correction.py`，含 `CorrectionPolicy` 和自动处置逻辑 |
| `spatio_temporal_agent_with_policy.py` | 原智能体主循环，含自动重试/澄清分支 |
| `executor_with_policy.py` | 原执行器，含 `correction_enabled` 和 correction 状态映射 |
| `evaluate_errors.py` | 原 baseline vs correction 对比脚本 |
| `correction_policy_tests_v1.py` | 原纠错测试 |
| `error_eval_tests_v1.py` | 原对比脚本测试 |

## 恢复方式

这些文件不是可直接替换的模块：`spatio_temporal_agent_with_policy.py` 和 `executor_with_policy.py` 依赖原包内导入路径。恢复前需要同时恢复 `correction_policy.py` 为 `agent/correction.py`，并恢复对应的 `__init__.py` 导出。

原设计说明保存在 `AI_Reports/archive/A_error_correction_design_v1.md`。
