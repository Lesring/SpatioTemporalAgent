"""A 层算子、知识库与地名数据测试；不依赖网络和 LLM。"""

import json
import unittest
from collections import defaultdict
from pathlib import Path

from spatio_temporal_agent.knowledge_base import KnowledgeBase
from spatio_temporal_agent.operators.registry import (
    call_operator,
    get_all_schemas,
    list_operator_names,
)

PACKAGE_ROOT = Path(__file__).resolve().parents[1]
PLACES_PATH = PACKAGE_ROOT / "spatio_temporal_agent" / "data" / "places.json"
KNOWLEDGE_PATH = PACKAGE_ROOT / "spatio_temporal_agent" / "data" / "knowledge_items.json"

POLYGON = [[31.2, 121.4], [31.2, 121.5], [31.3, 121.5], [31.3, 121.4]]
SHANGHAI = (31.2304, 121.4737)
BEIJING = (39.9042, 116.4074)


class TestOperatorRegistry(unittest.TestCase):
    def test_all_operators_registered(self):
        names = list_operator_names()
        self.assertEqual(len(names), 16)
        schemas = get_all_schemas()
        self.assertEqual(len(schemas), 16)
        json.dumps(schemas, ensure_ascii=False)
        self.assertIn("resolve_place", names)

    def test_unknown_operator_returns_error(self):
        result = call_operator("not_an_operator")
        self.assertFalse(result["success"])
        self.assertIn("未知算子", result["error"])

    def test_missing_argument_returns_error(self):
        result = call_operator("haversine_distance", lat1=31.2)
        self.assertFalse(result["success"])
        self.assertIn("haversine_distance", result["operator"])


class TestSpatialOperators(unittest.TestCase):
    def test_haversine_distance(self):
        result = call_operator(
            "haversine_distance",
            lat1=SHANGHAI[0], lon1=SHANGHAI[1],
            lat2=BEIJING[0], lon2=BEIJING[1],
        )
        self.assertTrue(result["success"])
        self.assertAlmostEqual(result["result"], 1067310.17, delta=1000)

    def test_haversine_symmetry(self):
        """数学性质：距离对称 d(A,B)=d(B,A)。"""
        ab = call_operator(
            "haversine_distance",
            lat1=SHANGHAI[0], lon1=SHANGHAI[1],
            lat2=BEIJING[0], lon2=BEIJING[1],
        )
        ba = call_operator(
            "haversine_distance",
            lat1=BEIJING[0], lon1=BEIJING[1],
            lat2=SHANGHAI[0], lon2=SHANGHAI[1],
        )
        self.assertTrue(ab["success"] and ba["success"])
        self.assertAlmostEqual(ab["result"], ba["result"], places=2)

    def test_haversine_rejects_invalid_latitude(self):
        result = call_operator(
            "haversine_distance", lat1=100, lon1=0, lat2=0, lon2=0
        )
        self.assertFalse(result["success"])
        self.assertIn("纬度", result["error"])

    def test_bearing(self):
        result = call_operator(
            "bearing",
            lat1=SHANGHAI[0], lon1=SHANGHAI[1],
            lat2=BEIJING[0], lon2=BEIJING[1],
        )
        self.assertTrue(result["success"])
        self.assertAlmostEqual(result["result"], 336.03, delta=0.1)

    def test_destination_point(self):
        result = call_operator(
            "destination_point",
            lat=SHANGHAI[0], lon=SHANGHAI[1],
            distance_m=1000, bearing_deg=90,
        )
        self.assertTrue(result["success"])
        end = result["result"]
        check = call_operator(
            "haversine_distance",
            lat1=SHANGHAI[0], lon1=SHANGHAI[1],
            lat2=end["lat"], lon2=end["lon"],
        )
        self.assertAlmostEqual(check["result"], 1000, delta=1)

    def test_destination_round_trip(self):
        """数学性质：沿方位角走 d 再反向走 d，应回到起点附近。"""
        out = call_operator(
            "destination_point",
            lat=SHANGHAI[0], lon=SHANGHAI[1],
            distance_m=5000, bearing_deg=45,
        )
        self.assertTrue(out["success"])
        end = out["result"]
        back = call_operator(
            "destination_point",
            lat=end["lat"], lon=end["lon"],
            distance_m=5000, bearing_deg=45 + 180,
        )
        self.assertTrue(back["success"])
        home = back["result"]
        err = call_operator(
            "haversine_distance",
            lat1=SHANGHAI[0], lon1=SHANGHAI[1],
            lat2=home["lat"], lon2=home["lon"],
        )
        self.assertLess(err["result"], 5.0)  # 米级误差

    def test_destination_rejects_negative_distance(self):
        result = call_operator(
            "destination_point", lat=0, lon=0, distance_m=-1, bearing_deg=0
        )
        self.assertFalse(result["success"])

    def test_point_in_polygon(self):
        inside = call_operator(
            "point_in_polygon", lat=31.25, lon=121.45, polygon=POLYGON
        )
        outside = call_operator(
            "point_in_polygon", lat=31.25, lon=121.60, polygon=POLYGON
        )
        self.assertTrue(inside["result"])
        self.assertFalse(outside["result"])

    def test_point_in_polygon_rejects_short_polygon(self):
        result = call_operator(
            "point_in_polygon", lat=0, lon=0, polygon=[[0, 0], [1, 1]]
        )
        self.assertFalse(result["success"])

    def test_polygon_string_is_coerced(self):
        result = call_operator(
            "point_in_polygon", lat=31.25, lon=121.45, polygon=json.dumps(POLYGON)
        )
        self.assertTrue(result["success"])
        self.assertTrue(result["result"])

    def test_polygon_area(self):
        result = call_operator("polygon_area", polygon=POLYGON)
        self.assertTrue(result["success"])
        self.assertAlmostEqual(result["result"], 105941896.41, delta=1_000_000)

    def test_polygon_area_rejects_degenerate(self):
        result = call_operator(
            "polygon_area", polygon=[[0, 0], [1, 1], [1, 0], [0, 1]]
        )
        self.assertFalse(result["success"])

    def test_bbox_overlap(self):
        a = {"min_lat": 31.0, "max_lat": 32.0, "min_lon": 121.0, "max_lon": 122.0}
        b = {"min_lat": 31.5, "max_lat": 32.5, "min_lon": 121.5, "max_lon": 122.5}
        c = {"min_lat": 40.0, "max_lat": 41.0, "min_lon": 130.0, "max_lon": 131.0}
        self.assertTrue(call_operator("bounding_box_overlap", bbox1=a, bbox2=b)["result"])
        self.assertFalse(call_operator("bounding_box_overlap", bbox1=a, bbox2=c)["result"])

    def test_bbox_rejects_invalid_order(self):
        bad = {"min_lat": 32.0, "max_lat": 31.0, "min_lon": 121.0, "max_lon": 122.0}
        result = call_operator("bounding_box_overlap", bbox1=bad, bbox2=bad)
        self.assertFalse(result["success"])

    def test_buffer_circle(self):
        result = call_operator("buffer_circle", lat=31.23, lon=121.47, radius_m=5000)
        bbox = result["result"]
        self.assertLess(bbox["min_lat"], 31.23)
        self.assertGreater(bbox["max_lat"], 31.23)
        self.assertLess(bbox["min_lon"], 121.47)
        self.assertGreater(bbox["max_lon"], 121.47)

    def test_buffer_contains_center(self):
        """数学性质：缓冲区 bbox 必须包含圆心。"""
        lat, lon, r = 31.2304, 121.4737, 8000
        result = call_operator("buffer_circle", lat=lat, lon=lon, radius_m=r)
        self.assertTrue(result["success"])
        bbox = result["result"]
        self.assertLessEqual(bbox["min_lat"], lat)
        self.assertGreaterEqual(bbox["max_lat"], lat)
        self.assertLessEqual(bbox["min_lon"], lon)
        self.assertGreaterEqual(bbox["max_lon"], lon)

    def test_buffer_rejects_negative_radius(self):
        result = call_operator("buffer_circle", lat=0, lon=0, radius_m=-100)
        self.assertFalse(result["success"])

    def test_nearest_point(self):
        result = call_operator(
            "nearest_point",
            target_lat=31.23, target_lon=121.47,
            candidates=[
                {"lat": 31.2304, "lon": 121.4737, "label": "上海·外滩"},
                {"lat": 39.9042, "lon": 116.4074, "label": "北京·故宫"},
            ],
        )
        self.assertTrue(result["success"])
        self.assertEqual(result["result"]["label"], "上海·外滩")

    def test_polygon_centroid(self):
        result = call_operator("polygon_centroid", polygon=POLYGON)
        self.assertTrue(result["success"])
        self.assertAlmostEqual(result["result"]["lat"], 31.25, places=4)
        self.assertAlmostEqual(result["result"]["lon"], 121.45, places=4)

    def test_line_length(self):
        result = call_operator(
            "line_length", line=[[31.2, 121.4], [31.25, 121.45], [31.3, 121.5]]
        )
        self.assertTrue(result["success"])
        self.assertAlmostEqual(result["result"], 14629.10, delta=10)

    def test_angle_between(self):
        result = call_operator(
            "angle_between",
            origin=[31.23, 121.47], a=[31.3, 121.47], b=[31.23, 121.55],
        )
        self.assertTrue(result["success"])
        self.assertAlmostEqual(result["result"], 89.98, delta=0.1)


class TestTemporalOperators(unittest.TestCase):
    def test_temporal_distance(self):
        result = call_operator(
            "temporal_distance",
            t1="2026-10-18T08:00:00+08:00",
            t2="2026-10-18T18:30:00+08:00",
        )
        self.assertTrue(result["success"])
        self.assertAlmostEqual(result["result"], 10.5, places=6)

    def test_temporal_distance_rejects_mixed_timezone(self):
        result = call_operator(
            "temporal_distance",
            t1="2026-10-18T08:00:00+08:00",
            t2="2026-10-18T02:00:00",
        )
        self.assertFalse(result["success"])
        self.assertIn("时区", result["error"])

    def test_timezone_convert(self):
        result = call_operator(
            "timezone_convert",
            timestamp="2026-10-18T08:00:00",
            from_tz="UTC",
            to_tz="Asia/Shanghai",
        )
        self.assertTrue(result["success"])
        self.assertIn("16:00:00+08:00", result["result"])

    def test_time_range_filter(self):
        events = [
            {"time": "2026-10-18T07:00:00+08:00", "name": "a"},
            {"time": "2026-10-18T12:00:00+08:00", "name": "b"},
            {"time": "2026-10-18T20:00:00+08:00", "name": "c"},
            {"time": "2026-10-19T09:00:00+08:00", "name": "d"},
        ]
        result = call_operator(
            "time_range_filter",
            events=events,
            start="2026-10-18T00:00:00+08:00",
            end="2026-10-18T23:59:59+08:00",
        )
        self.assertTrue(result["success"])
        self.assertEqual(result["count"], 3)

    def test_time_range_rejects_mixed_timezone(self):
        result = call_operator(
            "time_range_filter",
            events=[{"time": "2026-10-18T08:00:00+08:00"}],
            start="2026-10-18T00:00:00+08:00",
            end="2026-10-18T23:59:59",
        )
        self.assertFalse(result["success"])

    def test_time_series_resample(self):
        result = call_operator(
            "time_series_resample",
            times=[
                "2026-10-18T08:00:00+08:00",
                "2026-10-18T09:00:00+08:00",
                "2026-10-18T10:00:00+08:00",
                "2026-10-18T11:00:00+08:00",
            ],
            values=[20, 22, 24, 26],
            interval_hours=4,
        )
        self.assertTrue(result["success"])
        self.assertEqual(len(result["result"]), 1)
        self.assertAlmostEqual(result["result"][0]["avg"], 23.0, places=4)

    def test_resample_rejects_zero_interval(self):
        result = call_operator(
            "time_series_resample",
            times=["2026-10-18T08:00:00+08:00"],
            values=[1],
            interval_hours=0,
        )
        self.assertFalse(result["success"])


class TestGeocoding(unittest.TestCase):
    def test_local_place(self):
        result = call_operator("resolve_place", place="上海", use_online=False)
        self.assertTrue(result["success"])
        self.assertAlmostEqual(result["result"]["lat"], 31.2304, places=4)

    def test_unknown_place_offline(self):
        result = call_operator("resolve_place", place="不存在的地方", use_online=False)
        self.assertFalse(result["success"])
        self.assertEqual(result["error_type"], "not_found")
        self.assertEqual(result["error_source"], "user")


class TestKnowledgeBase(unittest.TestCase):
    def setUp(self):
        self.kb = KnowledgeBase()
        self.operator_names = set(list_operator_names())
        self.items = json.loads(KNOWLEDGE_PATH.read_text(encoding="utf-8"))

    def test_entries_have_required_fields(self):
        self.assertGreaterEqual(len(self.items), 22)
        titles = set()
        for item in self.items:
            for field in ("title", "description", "keywords"):
                self.assertIn(field, item)
                self.assertTrue(item[field])
            self.assertNotIn(item["title"], titles)
            titles.add(item["title"])

    def test_every_operator_has_entry(self):
        covered = {item.get("operator") for item in self.items if item.get("operator")}
        self.assertEqual(covered, self.operator_names)

    def test_operator_probes_hit_top_three(self):
        probes = [
            ("计算上海到北京的距离", "Haversine 距离公式"),
            ("从北京到成都的方位角", "方位角（Bearing）"),
            ("从上海出发沿90度走1公里到哪里", "终点坐标计算"),
            ("判断点是否在多边形内部", "点在多边形内判断"),
            ("计算多边形面积", "多边形面积计算"),
            ("两个区域是否重叠", "边界框重叠判断"),
            ("生成半径5000米的缓冲区", "圆形缓冲区（边界框）"),
            ("最近的点", "最近点/最近邻"),
            ("多边形质心", "多边形质心"),
            ("折线长度", "折线长度"),
            ("两条射线的夹角", "两射线夹角"),
            ("上海在哪里", "地名解析（地理编码）"),
            ("两个时间相隔多少小时", "时间差计算"),
            ("把北京时间 2026-10-18 08:00 换算成伦敦时间", "时区换算"),
            ("筛选时间范围内的事件", "时间范围过滤"),
            ("按小时对时间序列重采样", "时间序列重采样"),
        ]
        for query, expected in probes:
            with self.subTest(query=query):
                titles = [item["title"] for item in self.kb.search(query, top_k=3)]
                self.assertIn(expected, titles)

    def test_distance_query_ranks_distance_first(self):
        titles = [item["title"] for item in self.kb.search("计算两个城市之间的距离", top_k=3)]
        self.assertEqual(titles[0], "Haversine 距离公式")


class TestPlacesData(unittest.TestCase):
    def setUp(self):
        self.places = json.loads(PLACES_PATH.read_text(encoding="utf-8"))["places"]
        self.by_name = {place["name"]: place for place in self.places}

    def test_names_are_unique(self):
        self.assertEqual(len(self.places), len(self.by_name))
        self.assertGreaterEqual(len(self.places), 117)

    def test_coordinates_in_range(self):
        for place in self.places:
            self.assertGreaterEqual(place["lat"], -90)
            self.assertLessEqual(place["lat"], 90)
            self.assertGreaterEqual(place["lon"], -180)
            self.assertLessEqual(place["lon"], 180)

    def test_aliases_do_not_collide(self):
        owners = defaultdict(set)
        for place in self.places:
            for alias in [place["name"], *place.get("aliases", [])]:
                owners[alias.lower()].add(place["name"])
        collisions = {alias: names for alias, names in owners.items() if len(names) > 1}
        self.assertEqual(collisions, {})

    def test_common_places_added(self):
        for name in ("香港", "澳门", "故宫", "西湖", "外滩", "苏州"):
            self.assertIn(name, self.by_name)

    def test_wuhan_jiefang_park_points_to_wuhan(self):
        # 评测用例 E06：武汉大学到解放公园应在 30 公里内（该条目曾误写为银川的解放公园）
        park = self.by_name["解放公园"]
        self.assertAlmostEqual(park["lat"], 30.6106, delta=0.05)
        self.assertAlmostEqual(park["lon"], 114.2938, delta=0.05)
        self.assertIn("武汉解放公园", park.get("aliases", []))
        result = call_operator(
            "haversine_distance",
            lat1=30.5389,
            lon1=114.365,
            lat2=park["lat"],
            lon2=park["lon"],
        )
        self.assertTrue(result["success"])
        self.assertLess(result["result"], 30000)


if __name__ == "__main__":
    unittest.main()
