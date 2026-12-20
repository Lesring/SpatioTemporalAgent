# 时空地理计算智能体（MultimediaExperiment）

依据时空地理计算基本算子，构建检索增强知识库，并利用大语言模型构建**分层智能体**，实现从自然语言到基本算子自动调用的时空地理计算。

## 先读这个

- **[`ABC对接指南.md`](./ABC对接指南.md)** — A/B/C 职责、最优框架、**锁定的 HTTP/JSON 契约（schema 1.0）**
- **[`spatio_temporal_agent/README.md`](./spatio_temporal_agent/README.md)** — 算子列表、CLI、评测、配置说明
- **[`examples/response_example.json`](./examples/response_example.json)** — 标准响应样例（给前端对照）

## 成员 B 已提供

| 能力 | 说明 |
|------|------|
| `TaskExecutor` | 带 id 的任务执行、异常兜底、统计 |
| 固定 `AgentResponse` | `answer` + `process.steps` + `meta` |
| HTTP API | `POST /v1/ask`、`POST /v1/ask/batch`（线程池）、`GET /v1/knowledge`（只读同步）；请求头 `X-Agent-Tool-Mode` 可选择逐步串行、同轮串行或同轮并行；可选请求体 `session_id` 与请求头 `X-Agent-Experience-Path` 控制多轮记忆与经验快路径，均不改变 schema 1.0 必填字段 |
| 纠错机制 | 按来源分为 `system` / `llm` / `user` 三类错误：A 工具失败返回统一错误契约（`error_type`、`error_source`、`retryable`、`hint`、`handled_by`，歧义时附 `candidates`）；B 注入 `prompts/AGENT.md` 规范引导 LLM 修正或解释；系统类错误立即停止并返回 `meta.error_info`；`TaskExecutor(max_corrections=...)` / `AGENT_MAX_CORRECTIONS` 控制最多修正次数（默认 1） |
| 安全守卫 | `guard.check_query` 在调用 LLM 前拦截空输入、纯符号、超长输入、提示注入与越权请求，返回固定拒绝话术与 `meta.guard`，不调用 LLM、不泄露提示词或凭据 |
| 多轮会话记忆 | 可选 `session_id`：后端保存最近 `AGENT_SESSION_MAX_TURNS`（默认 5）轮问答并注入 LLM；响应 `meta.session_id` / `meta.session_turns`；省略 `session_id` 时与单轮旧行为一致 |
| 经验规则快路径 | 默认关闭（`AGENT_EXPERIENCE_PATH=0`）；匹配参数化模板后直接执行算子链、跳过 LLM 工具循环；可按请求用 `X-Agent-Experience-Path: 1|0` 覆盖，响应 `meta.experience_hit` / `meta.experience_rule` / `meta.experience_formula`。仅处理本地词典中的纯地名、且模板覆盖整句（只允许“是多少 / 并用公里表示”等简单尾缀）的固定句式；含坐标/经纬度、地名与坐标混用、额外任务内容、未收录地名或算子执行失败时自动回退 LLM |
| 日志 | 统一 logging |

## 错误处理一览

| 错误来源 | 典型错误 | 处理方式 |
|---|---|---|
| `llm` | 参数类型/范围错误 `invalid_argument`、未知算子 `unknown_operator`、工具调用格式错误 `invalid_tool_call` | A 返回可修正提示，B 的 LLM 按 `hint` 修正后重试（默认最多 1 次，可配置），不猜测坐标或数值 |
| `user` | 地名歧义 `ambiguous_input`、查无此地 `not_found`、请求超出能力 `unsupported`/`user_error` | B 的 LLM 不再调用工具，直接向用户解释并请其补充或改写（歧义时列出候选） |
| `system` | 算子内部异常 `system_error`、LLM API 失败 `llm_api_error`、外接在线知识库不可用 `online_kb_unavailable` | 内部异常与 LLM API 失败由程序停止/直接提示；`online_kb_unavailable`（`handled_by=llm`）交由 B 的 LLM 向用户解释 |

错误用例与正常对照见 `spatio_temporal_agent/data/error_cases.json`、`normal_cases.json`。两份文件是**纠错规范的参考语料**（供提示词规范、人工复核与格式校验测试使用，`tests/test_error_contract.py` 会校验其字段、ID 与动作合法），**不是自动评分的量化测试集**；自动评分的测试集是 C 端 `C部分_Web端/js/data/testset.js` 的内置用例（含边界·鲁棒与安全·注入专项，两者分工见 C 端 README）。实现见 `spatio_temporal_agent/errors.py`、`guard.py`、`operators/registry.py`、`geocoding.py`、`agent/spatio_temporal_agent.py`、`agent/executor.py`、`agent/session_memory.py`、`agent/experience.py`。更细的规范见 [`spatio_temporal_agent/prompts/AGENT.md`](./spatio_temporal_agent/prompts/AGENT.md)。

## 自主实现说明

核心源码文件头部使用 `【自主实现】` / `【第三方依赖】` 标明实现边界；第三方库和外部服务不计入自主实现。

| 模块 | 自主实现内容 | 第三方或外部服务 |
|---|---|---|
| 地理/时间算子 | 距离、方位、多边形、缓冲区、时间换算等算子的公式、参数校验和边界处理 | 无，仅 Python 标准库 |
| 知识库检索 | 中文 2-gram + 英文/数字分词、字段权重、BM25 排序、上下文拼装 | 无 |
| 地名解析 | 本地词典、在线结果文本相关性过滤、限速重试、错误分类、写回缓存 | httpx；Nominatim / OpenStreetMap |
| Agent 编排 | 工具循环、纠错、并行调度、经验路径、会话记忆、统一响应封装 | DeepSeek / OpenAI 兼容 LLM API；httpx |
| 安全守卫 | 空输入、超长、提示注入和越权请求的规则拦截 | 无 |
| API 服务 | FastAPI 路由、请求校验、批量并发、请求头开关和响应组装 | FastAPI、Pydantic、uvicorn |
| 前端核心与数据 | 契约解析、评测器、知识库镜像、调用链判定、报告与可视化配置 | Vue 3；Leaflet（`vendor/`，保留原 LICENSE） |
| 测试与语料 | 100 条主测试集、检索/工具模式/经验模板探针、离线单测与浏览器冒烟 | 测试数据与用例为项目自建 |

## 快速启动

```bash
pip install -r requirements.txt
cp spatio_temporal_agent/config_template.json spatio_temporal_agent/config.json
# 编辑 config.json 填入 LLM api_base / api_key / model

python -m spatio_temporal_agent.api.server
```

```bash
curl -X POST http://127.0.0.1:8000/v1/ask ^
  -H "Content-Type: application/json" ^
  -d "{\"id\":\"demo\",\"query\":\"计算上海到北京的距离\"}"
```

## 三种工具模式基准

`benchmark_tool_modes.py` 会将 30 条复合时空问题分别提交给 `step_serial`、`batch_serial`、
`batch_parallel` 三种模式，统计客户端端到端时间、LLM 调用次数、各模式平均耗时，以及每题最快模式次数。
默认会发送 90 个问答请求；每个请求可能触发多次 LLM 调用并产生 API 费用。建议先查看运行计划：

```bash
python benchmark_tool_modes.py --dry-run
# 小规模联调（会真实调用后端；limit=1 即 3 个请求）
python benchmark_tool_modes.py --limit 1 --base-url http://127.0.0.1:8000
# 完整 30 题 × 3 模式
python benchmark_tool_modes.py
```

完整结果保存为带时间戳的 JSON 和 CSV，默认放在 `reports/`。最快模式只在三种模式都成功的题目上比较；
遇到接近的耗时会按 `--tie-tolerance-ms` 计为并列。若后端使用 `mock` 模型，报告会提示结果仅供联调。

## 评测脚本与固定测试集

固定测试集保存在 `reports/final/testsets/`（C 端 100 条主测试集、16 条检索探针、30 条工具模式用例、9 条经验模板探针）。

- **T2 主评测**：C 端「批量评测」默认使用 100 条内置测试集，跑完导出 HTML / Markdown / 原始 JSON 到 `reports/final/`。
- **T6 检索对比**：`python tools/compare_retrieval.py`，输出 `reports/final/t6_retrieval_compare.md/.json`。
- **T9 经验对比**：`python tools/compare_experience.py`，输出 `reports/final/t9_experience_compare.md/.json`。
- **T7 横向对比**：先启动真实后端，再运行：
  ```bash
  node C部分_Web端/tests/run_t7_matrix.js --base-url http://127.0.0.1:8000
  ```
  默认对 100 条测试集依次跑 normal / rag_off / correction_off / pure_llm 四个配置；可用 `--limit 5 --configs normal,rag_off` 先小规模验证。结果写入 `reports/final/t7_matrix.md/.json` 和各配置原始响应。
  三种工具模式仍由 `benchmark_tool_modes.py` 的 30 条专项基准覆盖（已有真实数据可直接引用）。

## 目录概览

```
├── ABC对接指南.md              # 三方对接（必读）
├── README.md
├── requirements.txt
├── benchmark_tool_modes.py     # 30 题 × 三种工具模式的端到端耗时基准
├── docs/operators.md           # 16 个算子的输入输出、算法与失败情形
├── examples/response_example.json
├── reports/                    # 并行效率与工具模式基准的落盘结果
├── tests/                      # 101 个离线单测（算子、地理编码并发与在线结果过滤、数学性质、A-B 联调、错误契约、安全守卫、会话记忆、经验快路径、实验开关与语料校验）
└── spatio_temporal_agent/      # 主代码包（A 算子/知识库 + B Agent/API）
```

## 许可证

课程实验项目，仅供学习使用。
