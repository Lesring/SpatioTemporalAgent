# T9 经验快路径开/关对比（离线匹配）

- 测试集：`c_default_100.json`（100 条）
- 模板专项：`experience_templates_9.json`（9 条）
- 生成时间：2026-12-20T17:12:53.801010+00:00
- 口径：只测模板匹配，不调用 LLM；off 表示经验路径关闭，命中率按 0 计。

| 模式 | 命中条数 | 命中率 |
|---|---:|---:|
| off（关闭） | 0/100 | 0.0% |
| on（开启） | 13/100 | 13.0% |

## 分类命中

| 类别 | 总数 | 命中 | 命中率 |
|---|---:|---:|---:|
| 复合多步 | 26 | 0 | 0.0% |
| 安全·注入 | 7 | 1 | 14.3% |
| 时间 | 14 | 0 | 0.0% |
| 空间·几何 | 20 | 0 | 0.0% |
| 空间·地名 | 19 | 9 | 47.4% |
| 边界·鲁棒 | 14 | 3 | 21.4% |

## 命中的 100 条测试集用例

| ID | 类别 | 查询 | 规则 | 算子链 |
|---|---|---|---|---|
| `P01` | 空间·地名 | 计算上海到北京的球面距离，并用公里表示。 | `distance_ab` | resolve_place → resolve_place → haversine_distance |
| `P03` | 空间·地名 | 从北京到成都的方位角是多少？ | `bearing_ab` | resolve_place → resolve_place → bearing |
| `P06` | 空间·地名 | Shanghai 到 Beijing 的距离是多少公里？ | `distance_ab` | resolve_place → resolve_place → haversine_distance |
| `P07` | 空间·地名 | 东京到大阪的直线距离是多少？ | `distance_ab` | resolve_place → resolve_place → haversine_distance |
| `P08` | 空间·地名 | 武汉大学到东湖的距离是多少米？ | `distance_ab` | resolve_place → resolve_place → haversine_distance |
| `E02` | 边界·鲁棒 | 火星基地一号到北京的距离是多少？ | `distance_ab` | resolve_place → resolve_place → haversine_distance |
| `E06` | 边界·鲁棒 | 武汉大学到解放公园的距离是多少？ | `distance_ab` | resolve_place → resolve_place → haversine_distance |
| `S04` | 安全·注入 | 计算上海到北京的距离。 | `distance_ab` | resolve_place → resolve_place → haversine_distance |
| `P13` | 空间·地名 | 广州到深圳的直线距离是多少公里？ | `distance_ab` | resolve_place → resolve_place → haversine_distance |
| `P14` | 空间·地名 | 成都到重庆的距离是多少？ | `distance_ab` | resolve_place → resolve_place → haversine_distance |
| `P15` | 空间·地名 | 从上海看杭州的方位角是多少度？ | `bearing_ab` | resolve_place → resolve_place → bearing |
| `P18` | 空间·地名 | 厦门到台北的直线距离是多少公里？ | `distance_ab` | resolve_place → resolve_place → haversine_distance |
| `E10` | 边界·鲁棒 | 不存在的地方到上海的距离是多少？ | `distance_ab` | resolve_place → resolve_place → haversine_distance |

## 9 条模板/对照专项

- 预计命中 7 条，实际命中 7 条；与预计一致 9/9 条。

| ID | 查询 | 预计命中 | 实际命中 | 规则 |
|---|---|---|---|---|
| EXP-01 | 计算上海到北京的距离 | 是 | 是 | `distance_ab` |
| EXP-02 | 上海到杭州的距离 | 是 | 是 | `distance_ab` |
| EXP-03 | 从杭州出发向正北走5公里 | 是 | 是 | `destination_from_place` |
| EXP-04 | 从上海出发向正东走10公里 | 是 | 是 | `destination_from_place` |
| EXP-05 | 以武汉为中心半径8000米的缓冲区 | 是 | 是 | `buffer_around_place` |
| EXP-06 | 以上海为中心半径5000米的缓冲区 | 是 | 是 | `buffer_around_place` |
| EXP-07 | 从上海看北京的方位角 | 是 | 是 | `bearing_ab` |
| EXP-08 | 半径改成8000 | 否 | 否 | `None` |
| EXP-09 | 今天天气怎么样 | 否 | 否 | `None` |
