# 基本算子清单

本文是 A 层的算子说明，代码路径相对 `SpatioTemporalAgent/`（如 `spatio_temporal_agent/operators/registry.py`）。每个算子都通过 `operators/registry.py` 注册为 LLM 可调用的工具，统一返回 `success/result/explanation`；失败时由 `errors.py` 补齐为统一错误契约（含 `error`、`error_type`、`error_source`、`retryable`、`hint`、`handled_by`，地名歧义时另含 `candidates`）。

## 1. 分类与清单

| 算子 | 分类 | 输入 | 输出/单位 | 算法与假设 | 主要失败情形 |
|---|---|---|---|---|---|
| `haversine_distance` | 空间度量 | 两个经纬度点 | 米 | Haversine，地球半径 6371000 米 | 经纬度越界、非数值 |
| `bearing` | 空间度量 | 两个经纬度点 | 度，北起顺时针 0-360 | 球面方位角 | 经纬度越界 |
| `destination_point` | 空间构造 | 起点、距离（米）、方位角 | 终点经纬度 | 球面公式；距离不能为负 | 距离为负、坐标越界 |
| `point_in_polygon` | 空间关系 | 点、至少 3 个有序顶点 | 布尔值 | 射线法；边界点结果不保证 | 顶点不足、格式错误 |
| `polygon_area` | 空间度量 | 至少 3 个有序顶点 | 平方米 | 局部平面近似 + 鞋带公式；只支持简单多边形 | 面积为 0、顶点不足 |
| `bounding_box_overlap` | 空间关系 | 两个 BBox | 布尔值；重叠时附 `overlap_bbox` | min/max 交集 | 字段缺失、min 大于 max |
| `buffer_circle` | 空间构造 | 圆心、半径（米） | BBox | 按纬度换算经纬度跨度；返回矩形，不是圆形多边形 | 半径为负、坐标越界 |
| `nearest_point` | 空间关系 | 目标点、候选点列表 | 最近点坐标/标签/距离 | 逐个候选点算 Haversine | 候选为空、格式错误 |
| `polygon_centroid` | 空间构造 | 至少 3 个有序顶点 | 质心经纬度 | 面积加权质心（局部平面）；退化时顶点平均 | 顶点不足、面积为 0 |
| `line_length` | 空间度量 | 至少 2 个有序点 | 米 | 相邻点 Haversine 累加 | 点数不足、坐标越界 |
| `angle_between` | 空间度量 | origin、a、b 三个点 | 度，0-180 | 两条射线的方位角之差 | 坐标格式错误 |
| `resolve_place` | 地名解析 | 地名，可选 `use_online` | 经纬度、来源；歧义时 `candidates` | 本地 `places.json` 优先；未命中查 Nominatim（最多 5 个候选）并写回；多个不同候选返回 `ambiguous` | 查无此地、地名歧义、限速、403、网络异常、缺 httpx |
| `temporal_distance` | 时间 | 两个 ISO 8601 时间戳 | 小时 | 同一时区感知状态才能相减 | 混用 aware/naive、解析失败 |
| `timezone_convert` | 时间 | 时间戳、源时区、目标时区 | ISO 8601 字符串 | IANA 时区；naive 时间按 `from_tz` 解释 | 时区名无效、解析失败 |
| `time_range_filter` | 时间 | 事件列表、start、end | 过滤后列表、条数 | `[start, end]` 闭区间；start/end 同时 aware 或同时 naive | 混用 aware/naive、start 晚于 end |
| `time_series_resample` | 时间 | 时间戳列表、数值列表、间隔小时 | 每个时间桶的均值 | 按 Unix 时间对齐固定小时桶 | 间隔 <= 0、长度不一致、混用 aware/naive |

## 2. 返回值约定

成功时：

```json
{
  "success": true,
  "operator": "haversine_distance",
  "result": 1067310.17,
  "unit": "米",
  "explanation": "两点间距离为 1067.31 公里"
}
```

失败时：

```json
{
  "success": false,
  "operator": "buffer_circle",
  "error_type": "invalid_argument",
  "error_source": "llm",
  "retryable": true,
  "handled_by": "llm",
  "error": "算子 buffer_circle 参数错误: 缓冲区半径不能为负: -100.0",
  "hint": "请修正参数类型或取值范围后重试，不要猜测坐标或数值。"
}
```

B 依赖 `success` 判断步骤状态，依赖 `result` 展示/评测，依赖 `explanation`/`error` 写步骤说明。A 层错误额外带：

| 字段 | 含义 |
|---|---|
| `error_type` | 错误类型，如 `invalid_argument`、`unknown_operator`、`ambiguous_input`、`not_found`、`unsupported`、`online_kb_unavailable`、`system_error` |
| `error_source` | 错误来源：`system` / `llm` / `user` |
| `handled_by` | `program` 表示程序停止；`llm` 表示交给 B 的 LLM 解释 |
| `retryable` | 是否允许 B 的 LLM 修正后重试 |
| `hint` | 给 B/LLM 的处理建议 |
| `candidates` | 地名歧义时的候选列表 |

`error_source=llm` 表示工具调用本身可修正（如参数越界、未知算子）；`user` 表示需要用户补充或改写（如地名歧义 `ambiguous_input`、查无此地 `not_found`）；`system` 表示系统/依赖故障（如算子内部异常、外接在线知识库不可用），不应由 LLM 反复重试。其中 `online_kb_unavailable` 虽属 `system`，但 `handled_by=llm`，由 B 的 LLM 向用户解释并建议改用本地地名或直接给经纬度。完整规范见 `spatio_temporal_agent/prompts/AGENT.md` 与 `errors.py`。

算子名和已有参数名不要随意改；改名会同时影响 LLM prompt 和 C 的测试用例。

## 3. 已知近似与边界

- `buffer_circle` 返回边界框，圆形会被矩形多覆盖四个角；适合粗筛，不是精确圆形缓冲区。
- `polygon_area`、`polygon_centroid` 使用局部平面近似；跨经度很大或跨越 180 度经线时误差增大。
- `point_in_polygon` 不保证边界点的内外判定；多边形必须按顺序给出，且只支持简单多边形。
- `polygon_area` 只支持简单多边形；自相交未做完整校验，对称蝴蝶结会得到 0 并被当作退化处理。
- `resolve_place` 的坐标是城市中心或地标近似值，不是测绘级坐标；在线结果来自 OpenStreetMap/Nominatim，需遵守其使用条款。

## 4. 候选但未实现

| 候选能力 | 未实现原因 |
|---|---|
| POI 检索（Overpass 等） | 依赖在线服务与限速；当前用少量候选点验证替代 |
| 真圆形缓冲区多边形 | 当前只返回 BBox，满足粗筛；精确缓冲区需要更多几何计算 |
| 坐标转换（WGS84/GCJ02/BD09） | 当前测试集未要求，且需要额外的转换规则与验证 |
| 路径规划、叠置分析 | 超出“基本算子”范围，依赖更多数据/算法 |

这些能力在 C 的测试集明确需要时再评估，不在中期前阻塞主线。
