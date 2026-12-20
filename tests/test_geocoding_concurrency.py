"""地名解析并发测试：限速间隔与写回不丢数据。"""

import json
import sys
import tempfile
import time
import types
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest import mock

import spatio_temporal_agent.geocoding as geocoding


class _Response:
    status_code = 200
    headers = {}

    def __init__(self, name):
        self.name = name

    def raise_for_status(self):
        return None

    def json(self):
        return [
            {
                "name": self.name,
                "lat": "1.0",
                "lon": "2.0",
                "display_name": self.name,
            }
        ]


class TestGeocodingConcurrency(unittest.TestCase):
    def test_rate_limit_and_writeback(self):
        calls = []

        def fake_get(*args, **kwargs):
            calls.append(time.monotonic())
            name = (kwargs.get("params") or {}).get("q", "unknown")
            return _Response(name)

        fake_httpx = types.SimpleNamespace(get=fake_get)

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "places.json"
            path.write_text(
                json.dumps({"places": [], "_meta": {}}, ensure_ascii=False),
                encoding="utf-8",
            )

            with mock.patch.dict(sys.modules, {"httpx": fake_httpx}), mock.patch.object(
                geocoding, "_MIN_REQUEST_INTERVAL_S", 0.02
            ):
                geocoder = geocoding.Geocoder(str(path))
                names = ["甲", "乙", "丙", "丁"]
                with ThreadPoolExecutor(max_workers=4) as pool:
                    results = list(pool.map(geocoder.geocode, names))

            self.assertTrue(all(result["success"] for result in results))
            saved = json.loads(path.read_text(encoding="utf-8"))["places"]
            self.assertEqual(sorted(place["name"] for place in saved), sorted(names))
            self.assertEqual(len(calls), 4)
            gaps = [b - a for a, b in zip(calls, calls[1:])]
            self.assertGreaterEqual(min(gaps), 0.015)


class _IrrelevantResponse:
    status_code = 200
    headers = {}

    def raise_for_status(self):
        return None

    def json(self):
        return [
            {
                "name": "中国人民解放军空军地空导弹第12团",
                "lat": "40.79",
                "lon": "116.73",
                "display_name": "中国人民解放军空军地空导弹第12团, 长哨营满族乡, 怀柔区, 北京市, 中国",
            }
        ]


class TestOnlineResultRelevance(unittest.TestCase):
    def test_irrelevant_online_result_is_not_accepted_or_written(self):
        fake_httpx = types.SimpleNamespace(get=lambda *args, **kwargs: _IrrelevantResponse())
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "places.json"
            path.write_text(
                json.dumps({"places": [], "_meta": {}}, ensure_ascii=False),
                encoding="utf-8",
            )
            with mock.patch.dict(sys.modules, {"httpx": fake_httpx}), mock.patch.object(
                geocoding, "_MIN_REQUEST_INTERVAL_S", 0.0
            ):
                geocoder = geocoding.Geocoder(str(path))
                result = geocoder.geocode("不存在的地方")
            saved = json.loads(path.read_text(encoding="utf-8"))["places"]

        self.assertFalse(result["success"])
        self.assertEqual(result["error_kind"], geocoding.GeocodeErrorKind.NOT_FOUND)
        self.assertEqual(saved, [])


if __name__ == "__main__":
    unittest.main()
