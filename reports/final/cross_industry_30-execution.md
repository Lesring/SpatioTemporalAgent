# 跨行业 GIS 专项评测执行说明

## 新增文件

- `reports/final/testsets/cross_industry_30.json`：五行业 30 条用例（CI01–CI30）。
- `C部分_Web端/tests/run_cross_industry.js`：独立专项运行入口，支持 `--base-url`、`--testset`、`--out-dir`、`--limit`、`--ids`、`--repeat`、`--help`。
- `C部分_Web端/tests/cross_industry_verify.js`：复杂返回值的独立原始结果核验模块。
- `reports/final/cross_industry_30-run.json`、`cross_industry_30-cases.csv`、`cross_industry_30.html`、`cross_industry_30.md`、`cross_industry_30-verification.json`、`adaptability_analysis.md`：真实运行结果、自动评分报告、结构化核验和专项分析。

## 实际复用的原有模块

脚本通过 Node `vm` 装载并复用 `util.js`、`model.js`、`kb.js`、`kb_snapshot.js`、`testset.js`、`evaluator.js` 和 `report.js`。请求沿用 T7 的 `POST /v1/ask/batch`、`{items:[{id,query}]}` 及 ID 对齐方式。没有导入浏览器状态模块，也没有重写 evaluator.js 的评分规则。

## 执行命令与环境

```text
node C部分_Web端/tests/run_cross_industry.js --help
node C部分_Web端/tests/run_cross_industry.js --limit 2 --out-dir reports/final
node C部分_Web端/tests/run_cross_industry.js --base-url http://127.0.0.1:8000 --out-dir reports/final
```

实际后端为项目原有 `python -m spatio_temporal_agent.api.server`，健康检查为 `http://127.0.0.1:8000/health`，报告中记录的模型为 `deepseek-flash`，工具模式为 `batch_parallel`，经验快路径关闭。最终全量运行 30/30 条均收到真实响应，自动评分为 29/30；复杂结果核验为 20 条通过、0 条失败、10 条 `manual_review_required`（边界任务单独记录）。

## 结果与保护

- 结果统一位于 `reports/final/`。
- 重跑前自动把已有专项结果备份到 `reports/final/cross_industry_backups/<timestamp>-<pid>/`；已有两轮结果已保留。
- 原有 16 个算子、`evaluator.js`、提示词、知识库、算子注册表、智能体编排、100 条主测试集及 T2/T6/T7/T9 结果文件未修改、未覆盖。
- 复杂返回值与边界能力分析不替代原自动评分；`manual_review_required` 不计为通过。

## 尚未解决的问题

边界识别采用保守启发式并保留原文，CI05、CI11、CI12、CI29、CI30 等案例仍需人工审阅；测试结果不能证明行业级路网、遥感、日照、扩散、克里金或多目标优化能力。`buffer_circle` 的真实返回是矩形 BBox，不是精确圆形区域。
