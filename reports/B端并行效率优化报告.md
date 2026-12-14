# B 端架构优化报告：同轮工具多线并行

**报告日期：** 2026-12-02  
**范围：** 成员 B（Agent 核心层）处理效率  
**仓库：** [Lesring/SpatioTemporalAgent](https://github.com/Lesring/SpatioTemporalAgent)  
**基准数据：** `reports/parallel_bench.json`  
**复现命令：** `python -m spatio_temporal_agent.benchmark_parallel --latency-ms 50 --rounds 3`

---

## 1. 问题与目标

复合型自然语言问题（多地名、多组距离、时空混合）在同一轮 LLM 响应里往往会带出**多个无依赖的 tool_calls**。  
优化前，B 端在 `SpatioTemporalAgent.ask` 内对这些调用**逐个串行执行**，墙钟时间近似为各算子耗时之和。

**目标：**

1. 对无依赖同轮工具调用做多线程并行；
2. 用同一组复合问题做串行 / 并行前后对比；
3. 形成可复现基准与独立报告。

---

## 2. 架构改动（前后）

### 2.1 优化前

```
LLM round → tool_call_1 → tool_call_2 → … → tool_call_n → 下一轮 LLM
              （串行累加）
```

### 2.2 优化后

```
LLM round → ┌ tool_call_1 ┐
            │ tool_call_2 │  ThreadPoolExecutor（默认 8 workers）
            └ tool_call_n ┘
         → 按原顺序回填 tool messages → 下一轮 LLM
```

| 模块 | 作用 |
|------|------|
| `agent/parallel.py` | `execute_tool_calls`：同轮并行/串行可切换，保留调用顺序 |
| `agent/spatio_temporal_agent.py` | 接入并行执行；prompt 引导「无依赖同轮批出」 |
| `agent/executor.py` | `parallel_tools` / `parallel_workers`；`meta.parallel` 回传统计 |
| `api/server.py` | `AGENT_PARALLEL_TOOLS`、`AGENT_TOOL_WORKERS` |
| `benchmark_parallel.py` | 4 组复合场景前后对比脚本 |

**不变的约束：**

- **跨轮仍串行**（如必须先 `resolve_place` 再 `haversine_distance`）；
- Nominatim 全局限速锁仍在，在线解析不会被并行打爆；
- B↔C `schema 1.0` 字段不破坏，仅 `meta.parallel` 增量。

---

## 3. 复合问题场景设计

| ID | 复合问题（摘要） | 并行结构 |
|----|------------------|----------|
| S1 | 同时解析沪/京/杭/蓉/汉五城坐标 | 1 轮 × 5 `resolve_place` |
| S2 | 三组城际距离 + 上海→黄山方位 | 轮1：5 解析；轮2：3 距离 + 1 方位 |
| S3 | 三城 5km 缓冲区 + bbox 重叠 | 轮1：3 解析；轮2：3 buffer + 1 overlap |
| S4 | 时区换算 + 时间间隔 + 南京/西安解析 | 1 轮 × 4 混合算子 |

共 **25** 次工具调用，覆盖「单轮大批次」与「多轮依赖 + 轮内并行」。

---

## 4. 测评方法

- **指标：** 同轮工具执行**墙钟时间**（不含 LLM HTTP；端到端总时仍以模型为主）。
- **对照：** 同一调用列表，`parallel=False` vs `parallel=True`。
- **口径边界：** 本基准只比较同一批 `tool_calls` 的执行器耗时；此处「串行」是同轮列表内逐个执行，不包含严格串行模式额外产生的 LLM 往返。完整串并行端到端对比请使用 C 的批量评测，并同时看 `meta.llm_call_count`。
- **延迟模型：** 每次算子调用注入 **50 ms** 睡眠，模拟本地词典命中外的 IO/地理编码等待；每场景每轮重复 3 次取均值。
- **说明：** 纯 CPU、零注入延迟时，线程调度开销可能使「并行更慢」——见附录；本报告主结论基于 IO 模拟工况（与真实地名/网络等待更接近）。

---

## 5. 前后对比结果

### 5.1 总体

| 指标 | 串行（前） | 并行（后） | 变化 |
|------|------------|------------|------|
| 四场景工具墙钟合计 | **1304.7 ms** | **312.8 ms** | **↓ 76.0%** |
| 加速比 | 1.00× | **4.17×** | — |
| 场景数 / 工具调用数 | 4 / 25 | 4 / 25 | 相同负载 |

### 5.2 分场景

| 场景 | 串行 ms | 并行 ms | 加速比 | 耗时降低 |
|------|---------|---------|--------|----------|
| S1 五城批量解析 | 253.4 | 52.6 | **4.82×** | **79.2%** |
| S2 多距离+方位（两轮） | 453.6 | 104.3 | **4.35×** | **77.0%** |
| S3 缓冲+重叠（两轮） | 353.9 | 103.7 | **3.41×** | **70.7%** |
| S4 时空混合单轮 | 243.8 | 52.2 | **4.67×** | **78.6%** |

### 5.3 解读

1. **同轮调用数越多，加速越接近「min(n, workers)」上界**（50 ms 量级 IO 时，5 路约 4.8×）。
2. **多轮复合题**（S2/S3）轮与轮之间仍串行，但每轮内部并行后，整题工具段仍降约 70%+。
3. 端到端若 LLM 占 80%+ 时间，用户感知加速会被摊薄；**复合题工具段**仍是明确收益点，且 `meta.parallel` 可观测。

---

## 6. 使用与开关

```bash
# 默认开启同轮并行
python -m spatio_temporal_agent.api.server

# 关闭并行（对照 / 排障）
set AGENT_PARALLEL_TOOLS=0

# 调整工具线程数
set AGENT_TOOL_WORKERS=8

# 复现本报告基准
python -m spatio_temporal_agent.benchmark_parallel --latency-ms 50 --rounds 3
```

响应 `meta.parallel` 示例字段：`enabled`、`tool_wall_ms`、`tool_sum_ms`、`tool_speedup`、`parallel_batches`。

---

## 7. 结论

1. B 端已支持**同轮多工具并行**，复合问题可在一轮内「多线」消化无依赖算子。
2. 在 50 ms/call IO 模拟下，四组复合场景工具墙钟合计 **1304.7 → 312.8 ms，约 4.17×，耗时降低约 76%**。
3. 最优实践：prompt 已要求模型将无依赖调用**同轮批出**；有依赖则分轮——并行与正确性兼得。

---

## 附录：零注入延迟（纯算子）

`reports/parallel_bench_zero_latency.json`：多数场景工具本身亚毫秒，线程池开销占主导，加速比无意义甚至为负。  
**结论：** 并行优化针对的是 **IO / 地理编码 / 批量工具** 场景，而非纯内存公式微基准。
