# 确定性诊断 v2 归档

归档日期：2026-12-06。

本目录保存上一版“只保留确定性诊断”的实现，仅作参考，不被运行时导入。

## 文件

| 文件 | 内容 |
|---|---|
| `correction_diagnostics.py` | 原 `agent/correction.py`：`diagnose_batch()`、`verify_answer()` |
| `test_diagnostics_legacy.py` | 原 `tests/test_diagnostics.py` |

## 为什么再次替换

新的错误处理方案按错误来源分为：

- `system`：系统自身无法完成，按程序错误处理；
- `llm`：B 的 LLM 调用 A 工具出错，由 A 工具反馈结构化错误；
- `user`：用户请求不合逻辑或超出能力，由 B 的 LLM 根据提示词反馈。

上一版的 `diagnose_batch()` / `verify_answer()` 不再作为新的错误处理入口；错误分类、A 工具错误格式和 B 提示词改为在 active 代码中重新实现。
