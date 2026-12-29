# ABC 对接指南（Agent 一看就会）

> **schema_version: `1.0`（已锁定）**  
> 变更接口必须三方确认并升版本号。  
> 本仓库由 **成员 B（Agent 核心层）** 维护编排与 HTTP 契约；A 提供算子/知识库/数据；C 做前端与评测。

---

## 0. 一句话分工

| 角色 | 负责什么 | 不要越界做什么 |
|------|----------|----------------|
| **A 基础资源层** | 地理算子实现与单测；知识条目整理与检索实现；业务数据（地名词典等）与说明文档；在线地理 API 适配（如 Nominatim） | 不改 B↔C 响应结构；不写前端 |
| **B Agent 核心层** | 架构与任务执行器；大模型 API / 工具调用；状态管理、异常、日志；**对外 HTTP 接口与固定 JSON 契约**；线程池批量执行 | 不随意改算子公式；不写评测前端页面 |
| **C 前端与评测层** | Web 页面；按契约调 B；测试集 / 指标 / 自动评测；图表报告演示 | 不绕过接口直接改 B 内部；不自造另一套响应字段 |

技术分层（与角色正交）：**算子层 → 知识库层 → 智能体层 → 数据层**。

---

## 1. 最优框架（B 已落地）

```
自然语言 query
    │
    ▼
TaskExecutor（B，唯一对外入口）
    │  1. KnowledgeBase 检索增强（A）
    │  2. LLM function calling 选算子（B）
    │  3. call_operator 执行公式（A）
    │  4. 组装固定 AgentResponse（B）
    ▼
HTTP JSON（schema 1.0）→ C 渲染 / 评测
```

**为何不用强绑 LangChain 等框架？**  
题目需要的是「分层智能体 + 工具调用闭环」。本项目用自研 `SpatioTemporalAgent` 循环 + OpenAI 兼容 tools，能力等价且依赖更轻。若后续要加多轮记忆/复杂工作流，可再评估 LangGraph，**不改变对外 schema**。

关键代码位置：

| 模块 | 路径 | 谁维护 |
|------|------|--------|
| 算子实现 | `spatio_temporal_agent/operators/` | A |
| 知识库 | `spatio_temporal_agent/knowledge_base/` + `data/knowledge_items.json` | A |
| 地名/地理数据 | `spatio_temporal_agent/geocoding.py` + `data/places.json` | A |
| LLM 客户端 | `spatio_temporal_agent/agent/llm_client.py` | B |
| 智能体编排 | `spatio_temporal_agent/agent/spatio_temporal_agent.py` | B |
| 任务执行器 | `spatio_temporal_agent/agent/executor.py` | B |
| 同轮工具并行 | `spatio_temporal_agent/agent/parallel.py` | B |
| 并行效率基准 | `spatio_temporal_agent/benchmark_parallel.py` + `reports/` | B |
| **契约 schema** | `spatio_temporal_agent/agent/schema.py` | B（锁定） |
| **HTTP API** | `spatio_temporal_agent/api/server.py` | B |
| 评测脚本雏形 | `spatio_temporal_agent/evaluate.py` | C 可扩展 |
| Web 前端 | （C 新建，本仓库可不放） | C |

---

## 2. 环境与启动（B 服务）

```bash
pip install -r requirements.txt

# 配置 LLM（勿提交真实 Key）
cp spatio_temporal_agent/config_template.json spatio_temporal_agent/config.json
# 编辑 api_base / api_key / model

# 可选：在 config.json 的 model_profiles 中增加模型，供前端下拉选择；
# 顶层 api_base/api_key/model 自动作为 default profile，Key 只保存在后端

# 启动 API（默认 0.0.0.0:8000，线程池默认 4）
python -m spatio_temporal_agent.api.server
```

常用环境变量：

| 变量 | 含义 | 默认 |
|------|------|------|
| `AGENT_HOST` | 绑定地址 | `0.0.0.0` |
| `AGENT_PORT` | 端口 | `8000` |
| `AGENT_MAX_WORKERS` | 批量线程池大小 | `4` |
| `AGENT_MAX_BATCH_SIZE` | 单次批量上限 | `50` |
| `AGENT_CONFIG` | config.json 路径 | 包内 `config.json` |
| `AGENT_LOG_LEVEL` | 日志级别 | `INFO` |
| `AGENT_PARALLEL_TOOLS` | 默认工具模式：`1` 为同轮并行，`0` 为逐步串行（HTTP 请求头可覆盖） | `1` |
| `AGENT_TOOL_WORKERS` | 同轮并行模式的工具线程池大小 | `8` |
| `AGENT_MAX_CORRECTIONS` | `llm` 类错误最多修正次数（`0` 表示不重试） | `1` |
| `AGENT_SESSION_MAX_TURNS` | 多轮会话保留的最近轮数 | `5` |
| `AGENT_EXPERIENCE_PATH` | 是否启用经验规则快路径（`1` 开启） | `0` |

健康检查：`GET http://127.0.0.1:8000/health`

---

## 3. B↔C 接口规则（锁定）

Base URL：`http://<host>:8000`  
所有业务响应含 `"schema_version": "1.0"`。

### 3.1 `POST /v1/ask` — 单条

**请求：**

```json
{
  "id": "case-001",
  "query": "计算上海到北京的距离",
  "session_id": "可选；传入则启用多轮记忆，省略时与旧版单轮一致"
}
```

可选请求头：`X-Agent-Tool-Mode: step_serial|batch_serial|batch_parallel`，仅覆盖本次 HTTP 请求：

- `step_serial`：每轮最多一个 `tool_call`，执行结果回传 LLM 后再决定下一步。
- `batch_serial`：提示模型把无依赖调用放在同一轮，由服务端逐个执行后再回传结果。
- `batch_parallel`：提示模型把无依赖调用放在同一轮，由线程池并发执行。

三种模式中，有数据依赖的调用都需要分轮。省略新请求头时，沿用 `AGENT_PARALLEL_TOOLS` 默认值。
旧版 `X-Agent-Parallel-Tools: false|true` 仍兼容，分别映射到 `step_serial|batch_parallel`。
响应的 `meta.tool_mode` 和 `meta.llm_call_count` 会回报实际模式与模型调用次数；JSON 请求体和
`AgentResponse` 外层结构不变。

可选请求头 `X-Agent-Experience-Path: 1|0` 按请求强制开启/关闭经验规则快路径，省略时跟随服务端
`AGENT_EXPERIENCE_PATH`（默认关闭）。命中时响应 `meta.experience_hit=true`、`meta.tool_mode="experience"`，
直接执行算子链、不调用 LLM；有多轮历史时快路径自动让位给 LLM，避免模板误吞追问。
经验快路径只处理纯地名的固定句式，并要求模板覆盖整句（允许“是多少 / 并用公里表示”等简单尾缀）；含坐标/经纬度、地名与坐标混用、模板之外的额外任务内容或算子执行失败时会回退 LLM。

实验/消融开关（可选，默认行为不变，仅用于 T7 对比实验）：

- `X-Agent-Knowledge: 1|0`：是否使用知识库上下文（关闭即 RAG off）
- `X-Agent-Pure-LLM: 1`：纯 LLM baseline（无工具、无知识库、无经验路径）
- `X-Agent-Max-Corrections: N`：覆盖本次请求的 `llm` 类错误最大修正次数（非负整数）

可选模型选择（向下兼容，不改变响应外层字段）：

- `GET /v1/model-profiles`：只返回 `id / label / model`，不返回 API Key；
- `X-Agent-Model-Profile: <profile-id>`：按请求选择模型配置，省略时使用 `default_profile`；
- 未知 profile 返回 HTTP 400；响应的 `meta.model_profile` 会回报实际使用的 profile。

**响应（固定结构）：**

```json
{
  "schema_version": "1.0",
  "id": "case-001",
  "success": true,
  "answer": "上海到北京的球面距离约为 1067.31 公里。",
  "process": {
    "kb_context": "...",
    "kb_hits": [
      {"title": "Haversine 距离公式", "description": "...", "keywords": ["距离", "..."]}
    ],
    "steps": [
      {
        "step": 1,
        "type": "kb_retrieve",
        "status": "ok",
        "name": "KnowledgeBase.search",
        "args": {},
        "result": {"preview": "..."},
        "message": "领域知识检索完成",
        "elapsed_ms": 0
      },
      {
        "step": 2,
        "type": "tool_call",
        "status": "ok",
        "name": "resolve_place",
        "args": {"name": "上海"},
        "result": {"success": true, "result": {"lat": 31.23, "lon": 121.47}},
        "message": "...",
        "elapsed_ms": 3.2
      },
      {
        "step": 3,
        "type": "tool_call",
        "status": "ok",
        "name": "haversine_distance",
        "args": {"lat1": 31.23, "lon1": 121.47, "lat2": 39.90, "lon2": 116.40},
        "result": {"success": true, "result": 1067310.12, "unit": "米"},
        "message": "...",
        "elapsed_ms": 0.4
      },
      {
        "step": 4,
        "type": "llm_answer",
        "status": "ok",
        "name": "final_answer",
        "args": {},
        "result": null,
        "message": "生成最终自然语言回答",
        "elapsed_ms": 0
      }
    ],
    "final_status": "completed"
  },
  "error": null,
  "meta": {
    "elapsed_ms": 1820.5,
    "model": "gpt-4o",
    "tool_call_count": 2,
    "operator_names": ["resolve_place", "haversine_distance"]
  }
}
```

**字段语义（C 必须按此解析）：**

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | string | 与请求一致，批量对账用 |
| `success` | bool | 是否拿到可用答案（`partial` 时仍可为 true） |
| `answer` | string | 给用户看的自然语言；失败时可能为空 |
| `process.final_status` | string | `completed` \| `partial` \| `failed` \| `pending` |
| `process.steps[]` | array | **有序**过程；`type` ∈ `kb_retrieve` \| `tool_call` \| `llm_answer` \| `error` |
| `process.steps[].status` | string | `ok` \| `error` \| `skipped` |
| `error` | string\|null | 失败原因；成功时为 `null` |
| `meta.elapsed_ms` | number | 端到端耗时 |
| `meta.llm_call_count` | number | 本次任务的大模型调用次数（含最终回答） |
| `meta.tool_mode` | string | `step_serial` \| `batch_serial` \| `batch_parallel` |
| `meta.parallel.mode` | string | 与 `meta.tool_mode` 相同；保留并行统计对象中的实际模式 |
| `meta.parallel.rounds[]` | array | 每个工具调用轮次的执行批次数量、串并行状态与耗时 |
| `meta.operator_names` | string[] | 实际调用的算子名（评测算子命中率用） |
| `meta.error_info` | object（可选） | 系统类失败时的错误摘要：`error_type`、`error_source`、`retryable`、`handled_by`、`error`、`hint` |
| `meta.guard` | object（可选） | 安全守卫拦截时返回：`blocked`（true）、`category`（`empty` / `symbols` / `too_long` / `prompt_injection` / `unauthorized`）、`reason`、`original_length`；不改变 schema 1.0 必填字段 |
| `meta.max_corrections` | number | 本次执行允许的 `llm` 类错误最多修正次数（与 `AGENT_MAX_CORRECTIONS` 一致） |
| `meta.experience_hit` | bool（可选） | 是否命中经验快路径；命中时 `meta.tool_mode="experience"`、`meta.llm_call_count=0` |
| `meta.experience_rule` / `meta.experience_formula` | string / array（可选） | 命中的规则 id 与参数化算子链，仅用于观测 |
| `meta.session_id` / `meta.session_turns` | string / number（可选） | 请求带 `session_id` 时回显，并给出该会话已保存的轮数 |

失败时**结构不变**，`success=false`，`process.final_status="failed"`，`error` 有文案。

### 3.2 `POST /v1/ask/batch` — 批量（多线程）

**请求：**

```json
{
  "items": [
    {"id": "1", "query": "计算上海到杭州的距离"},
    {"id": "2", "query": "判断点(31.25,121.45)是否在多边形内..."}
  ]
}
```

规则：

- 每条必须有唯一 `id`
- 服务端用线程池并发；默认 `AGENT_MAX_WORKERS=4`（LLM IO 密集，过大易触发限流）
- 单次 `items` 上限默认 50
- 可选请求头 `X-Agent-Tool-Mode` 对本批所有任务生效；旧版 `X-Agent-Parallel-Tools` 仍兼容
- 每条 item 也支持可选 `session_id`；可选请求头 `X-Agent-Experience-Path` 对本批所有任务生效
- **响应 `results` 顺序与请求 `items` 顺序一致**（同时每条自带 `id`）

**响应：**

```json
{
  "schema_version": "1.0",
  "count": 2,
  "results": [ { "...单条 AgentResponse..." }, { "..." } ]
}
```

### 3.3 辅助端点

| 方法 | 路径 | 用途 |
|------|------|------|
| GET | `/health` | 探活、模型名、算子列表、stats |
| GET | `/v1/model-profiles` | 前端可选模型列表（id / label / model，不含 Key） |
| GET | `/v1/operators` | 算子名 + function schema（C 可做说明页） |
| GET | `/v1/knowledge` | 只读获取当前运行知识库条目（C 可同步） |
| GET | `/v1/stats` | 累计 success/failed |
| Header | `X-Agent-Tool-Mode` | 选择 `step_serial` / `batch_serial` / `batch_parallel` |
| Header | `X-Agent-Parallel-Tools` | 旧版兼容：`false` → `step_serial`，`true` → `batch_parallel` |
| Header | `X-Agent-Experience-Path` | 按请求强制开/关经验快路径：`1` / `0` |
| Header | `X-Agent-Knowledge` | 实验开关：`1` / `0` 开/关知识库上下文 |
| Header | `X-Agent-Pure-LLM` | 实验开关：`1` 纯 LLM baseline（无工具、无知识库） |
| Header | `X-Agent-Max-Corrections` | 实验覆盖：本次最大修正次数（非负整数） |
| Header | `X-Agent-Model-Profile` | 按请求选择后端配置的模型 profile；省略使用默认 |

`GET /v1/knowledge` 响应示例：`{"schema_version":"1.0","count":22,"items":[...]}`。
`items` 来自服务当前使用的 `KnowledgeBase` 实例，包含原始知识条目字段；该接口只读，不修改知识库。

---

## 4. A 对接约定

1. **新增算子**：在 `operators/geo_operators.py` 实现 → `operators/registry.py` 注册 schema → 保证 `call_operator` 返回统一 dict：`success` / `result` / `explanation`（失败含 `error`）。
2. **知识库**：扩 `data/knowledge_items.json`（`title` / `description` / `keywords`）；检索逻辑在 `knowledge_base/`。升级向量 RAG 时保持 `search` / `build_context` 接口。
3. **数据层**：`places.json` 作本地缓存；未知地名走在线 API 并写回。不要追求「存下全世界 POI」；「附近 2km 公园」类需另提供 POI 检索算子（Overpass 等），由 A 实现、B 自动可调。
4. **错误反馈格式（A）**：失败时在 `success=false` 基础上返回 `error_type`、`error_source`（`system` / `llm` / `user`）、`retryable`、`hint`、`handled_by`（`program` / `llm`）；地名歧义时带 `candidates`。外接在线知识库不可用时返回 `online_kb_unavailable` 并交给 B 的 LLM 解释。A 只负责反馈，不在工具内部做对话重试。
5. **错误判断（B）**：B 的 LLM 根据 `spatio_temporal_agent/prompts/AGENT.md` 判断：`llm` 错误按 `hint` 修正工具调用（默认最多一次，可由 `AGENT_MAX_CORRECTIONS` / `max_corrections` 配置）；`user` 错误直接解释并请用户补充；`system` 错误停止并报告。B-C 必填字段未变。错误/边界用例在 `data/error_cases.json`（纠错规范参考语料，供人工复核与格式测试使用；自动评分的量化测试集以 C 端内置测试集为准）。
6. **安全守卫（B）**：`TaskExecutor.run` 在调用 LLM 前执行 `guard.check_query`，拦截空输入、纯符号、超长、提示注入与越权请求，返回固定拒绝话术和 `meta.guard`，不调用 LLM、不泄露提示词或凭据；拦截响应仍是标准 `AgentResponse`（`success=false`、`process.final_status=failed`），C 端不应判为执行器异常。
7. **禁止**：改 `agent/schema.py` 字段名或删减 `process.steps` 结构。

---

## 5. C 对接约定

1. 前端只依赖 **§3 契约**；逐步展示用 `process.steps`。
2. 评测建议指标（对齐题目）：
   - **算子选择准确率**：期望算子 ⊆ `meta.operator_names`
   - **业务流程准确率**：`success && final_status in (completed, partial)` 且算子命中
   - **地名解析率**：涉及地名的用例是否调用且成功 `resolve_place`
   - **知识库完整度**：条目覆盖率 + 检索命中率（可另调 A 的检索接口或看 `kb_hits`）
3. 测试用例 **由 C（或全组）自建**；仓库 `evaluate.py` 仅是 8 条样例。
4. 「AI 能聊两句」**不算**业务流程准确；必须以工具调用链为准。
5. 大量语料务必走 `/v1/ask/batch`，用 `id` 对账；注意限流，可把 `AGENT_MAX_WORKERS` 调到 2~4。
6. 多轮会话与经验快路径是**可选扩展**：C 端按需传 `session_id` / `X-Agent-Experience-Path`，省略时与旧版契约完全一致；守卫拦截同样是标准 `AgentResponse`（`success=false`、`meta.guard`），不要判成执行器异常。

示例前端伪代码：

```javascript
const res = await fetch("http://127.0.0.1:8000/v1/ask", {
  method: "POST",
  headers: { "Content-Type": "application/json", "X-Agent-Experience-Path": "0" },
  body: JSON.stringify({ id: "ui-1", query: userText, session_id: sessionId }),
});
const data = await res.json();
// data.answer → 主回答区
// data.process.steps → 过程时间线
// data.meta → 调试/评测
```

---

## 6. 评测与题目指标（共识）

| 指标 | 怎么评 | 谁主责 |
|------|--------|--------|
| 领域知识库完整度 | 条目是否覆盖主算子/场景；检索是否命中 | A 内容，C 指标与报表 |
| 业务流程准确率 | 固定测试集上：选对算子 + 执行成功 + 有答案 | C 用例与跑分，B 保证可观测字段 |
| 地理计算准确率 | 算子公式可复核（通常弱化） | A |

「检索增强」= 先检索知识再注入 LLM 上下文（当前为离线 BM25 RAG，可升级向量）。

---

## 7. 联调检查清单

- [ ] A：离线 `python -m spatio_temporal_agent.demo_offline` 算子与知识库 OK  
- [ ] B：配置 `config.json` 后 `python -m spatio_temporal_agent.api.server`，`/health` 返回 ok  
- [ ] B↔C：单条 `/v1/ask` 字段齐全；批量 id 顺序正确  
- [ ] C：前端按 `steps` 渲染过程；评测脚本只读契约字段  
- [ ] 密钥：`config.json` 已 gitignore，勿提交真实 API Key  



**当前锁定版本：`1.0`。**
