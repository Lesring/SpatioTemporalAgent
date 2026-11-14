"""检查知识库对 16 个算子的覆盖与检索命中。

用法：
    python3 tools/kb_coverage.py

退出码 0 表示覆盖 16/16 且 top-3 命中 >= 15/16。
"""

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from spatio_temporal_agent.knowledge_base import KnowledgeBase
from spatio_temporal_agent.operators.registry import list_operator_names

PROBES = [
    ("haversine_distance", "计算上海到北京的距离", "Haversine 距离公式"),
    ("bearing", "从北京到成都的方位角", "方位角（Bearing）"),
    ("destination_point", "从上海出发沿90度走1公里到哪里", "终点坐标计算"),
    ("point_in_polygon", "判断点是否在多边形内部", "点在多边形内判断"),
    ("polygon_area", "计算多边形面积", "多边形面积计算"),
    ("bounding_box_overlap", "两个区域是否重叠", "边界框重叠判断"),
    ("buffer_circle", "生成半径5000米的缓冲区", "圆形缓冲区（边界框）"),
    ("nearest_point", "最近的点", "最近点/最近邻"),
    ("polygon_centroid", "多边形质心", "多边形质心"),
    ("line_length", "折线长度", "折线长度"),
    ("angle_between", "两条射线的夹角", "两射线夹角"),
    ("resolve_place", "上海在哪里", "地名解析（地理编码）"),
    ("temporal_distance", "两个时间相隔多少小时", "时间差计算"),
    ("timezone_convert", "把北京时间 2026-10-18 08:00 换算成伦敦时间", "时区换算"),
    ("time_range_filter", "筛选时间范围内的事件", "时间范围过滤"),
    ("time_series_resample", "按小时对时间序列重采样", "时间序列重采样"),
]


def main() -> int:
    kb = KnowledgeBase()
    names = list_operator_names()
    items = kb.all_items
    covered = {item.get("operator") for item in items if item.get("operator")}
    missing = [name for name in names if name not in covered]

    top1 = 0
    top3 = 0
    print(f"知识条目：{len(items)} 条")
    print(f"算子覆盖：{len(names) - len(missing)}/{len(names)}")
    if missing:
        print("缺少条目的算子：" + ", ".join(missing))
    print()
    print(f"{'算子':24s} {'top-1':6s} {'top-3':6s} 检索结果")
    for operator, query, expected in PROBES:
        titles = [item["title"] for item in kb.search(query, top_k=3)]
        hit1 = bool(titles and titles[0] == expected)
        hit3 = expected in titles
        top1 += hit1
        top3 += hit3
        print(f"{operator:24s} {'Y' if hit1 else '-':6s} {'Y' if hit3 else '-':6s} {titles}")

    print()
    print(f"探针 top-1：{top1}/{len(PROBES)}")
    print(f"探针 top-3：{top3}/{len(PROBES)}")
    ok = not missing and top3 >= 15
    print("结果：" + ("通过" if ok else "未通过"))
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
