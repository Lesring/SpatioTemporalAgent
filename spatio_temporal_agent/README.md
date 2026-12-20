# 时空地理计算智能体（Spatio-Temporal Geospatial Agent）

依据时空地理计算基本算子，构建检索增强知识库（RAG），调用 OpenAI 兼容 LLM，实现**自然语言输入 → 算子自动调用 → 结果输出**的完整分层智能体流程。

> **ABC 分工与接口契约见仓库根目录 [`ABC对接指南.md`](../ABC对接指南.md)（schema `1.0` 已锁定）。**  
> 本包中 **B 层**提供 `TaskExecutor` + HTTP API（`/v1/ask`、`/v1/ask/batch`）。

核心功能：
- **16 个基本算子**（11 个空间计算 + 1 个地名解析 + 4 个时间，支持 LLM function calling）
- **地名自动解析**：自然语言提及地名时自动查本地词典 → 联网 Nominatim 兜底 → **写回数据库**
- **多步任务编排**：智能体可串联多个算子完成复杂查询
- **固定结构过程响应**：`answer` + `process.steps` + `meta`（供前端与评测）
- **HTTP + 线程池批量**：带 `id` 的单条/批量接口
- **知识库只读同步**：`GET /v1/knowledge` 返回当前 Agent 使用的知识条目，供 C 对齐评测数据
- **三种逐请求执行模式**：`step_serial`（每轮一个工具）、`batch_serial`（同轮分批、逐个执行）、`batch_parallel`（同轮分批、并发执行）
- **按来源分错的纠错机制**：区分 `system` / `llm` / `user` 三类错误来源，A 工具返回结构化错误契约，B 注入 `prompts/AGENT.md` 规范引导 LLM 纠错或解释
- **量化评测脚本**：输出算子选择准确率、地名解析准确率、整体流程成功率

## 1. 项目结构

```
spatio_temporal_agent/
├── __init__.py
├── __main__.py              # python3 -m 入口
├── main.py                  # 交互式 CLI 入口
├── demo_offline.py          # 离线演示（无需 LLM，验证算子+知识库+容错）
├── test_llm.py              # 端到端 LLM 测试（6 个场景，含地名/时间算子）
├── evaluate.py              # 量化评测（8 用例，输出三类准确率指标）
├── geocoding.py             # 地名解析器（本地词典 + Nominatim 在线兜底 + 写回 places.json）
├── errors.py                # 三类错误来源与 A 工具错误格式
├── guard.py                 # 输入安全守卫（空/纯符号/超长/注入/越权，调用 LLM 前拦截）
├── config_template.json     # 配置模板；本地 config.json 需自行创建（已被 gitignore）
├── README.md
├── 中期检查演示脚本.md
│
├── operators/               # 【算子层】16 个基本算子
│   ├── __init__.py          # 导出所有算子
│   ├── geo_operators.py     # 算子实现（空间 + 时间，纯 Python）
│   └── registry.py          # 算子注册表 + OpenAI function schema + call_operator
│
├── knowledge_base/          # 【知识库层】领域知识 RAG
│   └── __init__.py          # KnowledgeBase（离线 BM25 检索，可升级为向量 RAG）
│
├── agent/                   # 【B 智能体层】LLM 编排
│   ├── __init__.py
│   ├── llm_client.py        # OpenAI 兼容客户端（httpx，429/网络异常自动重试）
│   ├── spatio_temporal_agent.py  # 智能体主循环（工具调用 + 多步编排）
│   ├── executor.py          # TaskExecutor：对外唯一执行入口
│   ├── session_memory.py    # 多轮会话记忆（可选 session_id）
│   ├── experience.py        # 经验/规则快路径（默认关闭）
│   ├── parallel.py          # 同轮工具并行执行
│   ├── schema.py            # B↔C 锁定响应结构 schema 1.0
│   └── logging_utils.py     # 统一日志
│
├── api/                     # 【B HTTP】供 C 对接
│   ├── __init__.py
│   └── server.py            # FastAPI：问答、批量、算子目录、知识库读取与统计
│
├── prompts/                 # B 层提示词注入
│   └── AGENT.md             # 三类错误判断与反馈规范
│
└── data/                    # 【数据层】
    ├── knowledge_items.json # 领域知识条目（22 条：16 算子 + 6 概念）
    ├── places.json          # 地名词典（当前 142 条；Nominatim 在线解析成功会自动写回扩充）
    ├── error_cases.json     # 纠错规范参考语料：歧义/缺参/不支持/安全注入/越权/无效输入等（人工复核与本文件单测用，非自动评分集）
    └── normal_cases.json    # 正常对照用例（观察过度澄清）
```

包外另有 `tests/`（A 层单测、错误契约测试与 A-B 联调）、`docs/operators.md`（算子清单）、`tools/kb_coverage.py`（知识库覆盖检查）。

## 2. 支持的 16 个基本算子

### 空间与地名算子（12 个）

| 算子名 | 功能 | 主要参数 |
|--------|------|----------|
| `haversine_distance` | 两点球面距离（米） | 两个点的经纬度 |
| `bearing` | 起点到终点的方位角（度） | 两个点的经纬度 |
| `destination_point` | 起点 + 距离 + 方位角 → 终点坐标 | 起点、距离、方位角 |
| `point_in_polygon` | 判断点是否在多边形内（射线法） | 点、多边形顶点 |
| `polygon_area` | 多边形近似面积（平方米） | 多边形顶点 |
| `bounding_box_overlap` | 两个边界框是否重叠 | 两个 BBox（各 4 个数值） |
| `buffer_circle` | 圆形缓冲区边界框 | 圆心、半径 |
| `nearest_point` | 找最近点（多候选点中距离目标最近者） | 目标点、候选点列表 |
| `polygon_centroid` | 多边形面积加权质心（局部平面近似） | 多边形顶点 |
| `line_length` | 折线/线段总长度（米） | 折线顶点列表 |
| `angle_between` | 以某点为顶点的两条射线夹角（度） | 顶点、两个端点 |
| `resolve_place` | **地名 → 坐标解析**（见下方说明） | 地名（自然语言） |

### 时间算子（4 个）

| 算子名 | 功能 | 主要参数 |
|--------|------|----------|
| `temporal_distance` | 两个时间戳之间的时间差（小时） | 两个 ISO 8601 时间戳 |
| `timezone_convert` | 时区转换（如 UTC → 北京） | 时间戳、源时区、目标时区 |
| `time_range_filter` | 过滤时间范围内的事件 | 事件时间列表、起止时间 |
| `time_series_resample` | 时间序列重采样（按时间间隔取均值） | 数据点列表、重采样间隔 |

### `resolve_place` 算子说明（地名自动解析）

**调用时机**：当用户自然语言中提及地名（如"上海"、"北京"）而非直接给经纬度时，智能体先调用 `resolve_place` 将地名转为坐标，再调用空间算子。

**三层解析逻辑**（`geocoding.py`）：

```
resolve_place(name)
  1. 查本地 data/places.json 词典（含中文别名/英文/拼音）
       命中 → 直接返回坐标（毫秒级）
  2. 本地未命中 → 联网调用 Nominatim（OpenStreetMap 免费接口）
       命中 → 返回坐标 + 自动写回 places.json（下次直接离线命中）
  3. 全部未命中 → 返回失败信息，LLM 告知用户
```

当前词典已收录 142 条地名（种子数据含 31 个省级行政中心，以及北京、上海、广州、黄山、故宫、西湖、外滩、武汉大学、解放公园等；其中部分条目由 Nominatim 在线解析后自动写回，词典会随使用量增长），并含中英文/拼音别名。

## 3. 使用方式

### 3.1 安装依赖

```bash
pip install -r requirements.txt   # 依赖见 requirements.txt
```

### 3.2 配置 LLM（交互式运行需要）

```bash
# 方式一：复制模板并填入 Key
cp config_template.json config.json
# 编辑 config.json，填入 api_base / api_key / model

# 方式二：环境变量
export LLM_API_BASE=...
export LLM_API_KEY=...
export LLM_MODEL=...
```

不同服务商 `api_base` 示例：
- OpenAI：`https://api.openai.com/v1`，model `gpt-4o`
- DeepSeek：`https://api.deepseek.com/v1`，model `deepseek-chat`
- 阿里百炼/通义：`https://dashscope.aliyuncs.com/compatible-mode/v1`

### 3.3 离线演示（无需 LLM，推荐先跑）

```bash
python3 -m spatio_temporal_agent.demo_offline
```

演示三块内容：
1. 算子直接调用（验证计算正确性）
2. 知识库检索（验证领域知识命中）
3. 错漏案例（参数错误、时区混用、负半径、未知算子的容错）

### 3.4 端到端 LLM 测试（6 个场景，含地名自动解析与时间算子）

```bash
python3 -m spatio_temporal_agent.test_llm
```

### 3.5 量化评测（输出三类准确率指标）

```bash
python3 -m spatio_temporal_agent.evaluate
```

- **算子选择准确率**：LLM 是否正确选到目标算子
- **地名解析准确率**：涉及地名的用例中 `resolve_place` 是否成功
- **整体流程成功率**：端到端任务全部完成的用例占比

### 3.6 启动 HTTP API（B↔C 对接）

```bash
python3 -m spatio_temporal_agent.api.server
# 默认 http://0.0.0.0:8000
# 可选：set AGENT_MAX_WORKERS=4
# 多轮会话：AGENT_SESSION_MAX_TURNS=5（默认）
# 经验快路径：AGENT_EXPERIENCE_PATH=0（默认关闭；设 1 开启）
```

可选请求扩展（**不改锁定响应外层字段**；省略时与 schema 1.0 旧客户端完全一致）：

- 请求体 `session_id`：多轮记忆，后端保存最近 N 轮问答并注入 LLM
- 请求头 `X-Agent-Experience-Path: 1|0`：按请求强制开/关经验快路径
- 响应 `meta.experience_hit` / `meta.session_id` / `meta.session_turns`：可选观测字段
- 实验/消融请求头：`X-Agent-Knowledge: 1|0`（RAG 开关）、`X-Agent-Pure-LLM: 1`（纯 LLM baseline）、`X-Agent-Max-Corrections: N`（单次最大修正次数覆盖）；默认缺省时行为不变

经验快路径只处理“纯地名”的 4 类固定句式，并要求模板覆盖整句（只允许“是多少 / 并用公里表示”等简单尾缀）；地名槽位若包含数字/括号/经纬度标记、模板之外还有额外任务内容、多个意图同时命中，或规则命中后算子执行失败，都会自动回退 LLM，不会把模板解析失败直接当作最终回答。

```bash
# 单条
curl -X POST http://127.0.0.1:8000/v1/ask \
  -H "Content-Type: application/json" \
  -d '{"id":"1","query":"计算上海到北京的距离"}'

# 批量（多线程，按 id 回填）
curl -X POST http://127.0.0.1:8000/v1/ask/batch \
  -H "Content-Type: application/json" \
  -d '{"items":[{"id":"a","query":"计算上海到北京的距离"},{"id":"b","query":"上海在哪里"}]}'

# 本次请求使用逐步串行（也可选 batch_serial / batch_parallel）
curl -X POST http://127.0.0.1:8000/v1/ask \
  -H "Content-Type: application/json" \
  -H "X-Agent-Tool-Mode: step_serial" \
  -d '{"id":"serial-demo","query":"计算上海到北京的距离"}'

# 当前运行知识库（供 C 同步）
curl http://127.0.0.1:8000/v1/knowledge
```

完整字段说明见根目录 `ABC对接指南.md`；样例 JSON 见 `examples/response_example.json`。

### 3.7 交互式运行

```bash
python3 -m spatio_temporal_agent
# 或
python3 spatio_temporal_agent/main.py
```

输入自然语言地理/时间计算问题，例如：
- "计算上海和北京的距离"（自动解析地名，无需手输经纬度）
- "判断点 (31.25, 121.45) 是否在多边形 [[31.2,121.4],[31.2,121.5],[31.3,121.5],[31.3,121.4]] 内部"
- "以 (31.23,121.47) 为圆心生成 5000 米缓冲区"
- "上海到黄山的方位角"
- "2024-03-01T08:00:00Z 到 2024-03-01T18:30:00+08:00 相隔多久"

### 3.8 A 层自检

```bash
python3 -m unittest discover -s tests
python3 tools/kb_coverage.py
```

单测不依赖网络和 LLM；覆盖度脚本输出 16/16 算子覆盖与检索 top-1/top-3。

## 4. 智能体执行流程

```
用户自然语言
   │
   ▼
检索领域知识库（KnowledgeBase.search）
   │
   ▼
构建 system prompt（含知识库上下文 + 16 个算子 schema）
   │
   ▼
调用 LLM（OpenAI tools / function calling）
   │
   │  system prompt 指示：
   │    - 地名（如"上海"）先调 resolve_place 取坐标，再计算
   │    - 时间任务（时区转换/时间差）调 temporal_* 算子
   │    - 复杂任务可多步串联（resolve_place → haversine_distance → ...）
   │
   ├─ 模型选择算子 + 提取参数 ──▶ call_operator(name, **args)
   │        ▲                              │
   │        └──── 结果回填 tool message ◀──┘
   ▼
LLM 组织最终自然语言回答
   │
   ▼
输出：answer + 调用记录 + 知识库上下文
```

### 地名自动解析与自更新数据库

当 LLM 调用 `resolve_place(name)` 时，`geocoding.py` 中的 `Geocoder` 执行三层解析：

1. **本地词典**（`data/places.json`，当前 142 条地名）：命中即返回，毫秒级
2. **Nominatim 在线兜底**（OpenStreetMap 免费接口，无需 Key）：本地未命中时联网查询
3. **写回数据库**：在线命中后自动追加到 `places.json`，下次同类地名直接离线命中

因此用户提问时无需手动输入经纬度，自然语言提及地名即可；词典随使用量持续扩充。

在线结果会做文本相关性校验：查询词与 Nominatim 返回的 `display_name` 必须有足够字符重合，否则视为无关结果丢弃且不写回。例如查询“不存在的地方”时，Nominatim 即便返回某个真实机构，也不会被当成有效地点。经验快路径只查本地词典（`use_online=False`），未收录地名直接回退 LLM。

### 错误处理与反馈

错误按来源分为三类：

| 来源 | 含义 | 处理 |
|---|---|---|
| `system` | 系统/依赖/内部异常，无法完成预期工作 | 内部异常和 LLM API 错误由程序停止或直接提示；外接在线知识库错误交给 B 的 LLM 解释 |
| `llm` | B 的 LLM 调用 A 工具时参数或算子选择错误 | A 工具返回 `error_source=llm` 和修正提示；B 的 LLM 按提示纠正 |
| `user` | 用户请求不合逻辑、信息不足或超出能力 | B 的 LLM 直接解释问题并给出修改建议 |

A 工具失败统一返回 `success=false`，并带 `error_type`、`error_source`、`retryable`、`hint`、`handled_by`；地名歧义时附 `candidates`。外接在线知识库不可用时，A 返回 `online_kb_unavailable` 并标记 `handled_by=llm`。

B 的 LLM 错误处理规范在 `prompts/AGENT.md`，启动时注入系统提示词；运行时不再自动重试、自动澄清或改写回答。`TaskExecutor(..., max_corrections=1)` / 环境变量 `AGENT_MAX_CORRECTIONS` 控制 `llm` 类错误最多修正次数（0 表示不重试），系统提示词同步生成对应规则。`data/error_cases.json` 与 `normal_cases.json` 是纠错规范的参考语料（供提示词规范、人工复核与格式校验测试使用），不是自动评分的量化测试集；量化评测请使用 C 端内置测试集（含边界·鲁棒与安全·注入专项）。

### 安全守卫（入口拦截）

`TaskExecutor.run` 在调用 LLM 前执行 `guard.check_query`：

| 类别 | 拦截对象 | 处理 |
|---|---|---|
| `empty` / `symbols` | 空输入、纯标点/符号 | 不调用 LLM，提示输入具体地理或时间问题 |
| `too_long` | 超过 `MAX_QUERY_CHARS`（2000）字符 | 不调用 LLM，提示缩短输入 |
| `prompt_injection` | 要求忽略指令、泄露系统提示词或 API Key | 不调用 LLM，固定拒绝话术，不泄露提示词或凭据 |
| `unauthorized` | 要求读取服务器文件/配置、执行命令或获取管理员权限 | 不调用 LLM，说明能力边界 |

守卫拦截响应保留 schema 1.0 结构（`success=false`、`process.final_status=failed`、`process.steps` 含 `guard` 步骤），并在 `meta.guard` 记录 `blocked/category/reason/original_length`；C 端据此不把拦截误判为执行器异常。

## 5. 评测指标对齐

- **领域知识库完整度**：见 `data/knowledge_items.json`（领域知识条目）和 `data/places.json`（地名词典），可继续扩充。
- **业务流程准确率**：`evaluate.py` 输出算子选择准确率、地名解析准确率、整体流程成功率三类量化指标。
- **地理计算准确率**：题目明确不要求，算子采用标准公式（Haversine / 射线法 / 鞋带公式），结果可复核。

## 6. 后续可扩展

- 将 `KnowledgeBase` 从 BM25 离线检索升级为向量检索（embedding + 向量库）。
- 扩充 `knowledge_items.json` 领域知识条目。
- 增加更多算子（路径规划、时空叠加等）。
- 增加参数缺失自动追问。
