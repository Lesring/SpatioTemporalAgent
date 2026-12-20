"""地名 → 坐标 解析器（Gazetteer）。

三层解析策略（由快到慢）：
1. 本地地名词典（data/places.json）命中 → 离线、最快
2. 未命中 → 调用 Nominatim（OpenStreetMap，免费、无需 Key）在线地理编码
3. 在线解析成功 → **写回本地词典**，下次直接命中（自更新数据库）

在线搜索遵守 Nominatim 使用条款：请求间隔 ≥ 1.1s，遇 429 指数退避重试。

这样用户输入自然语言时只需说"上海到北京"，无需手打经纬度。

【自主实现】
本地词典查询、在线结果文本相关性过滤、限速/重试、错误分类和写回缓存。

【第三方依赖】
httpx；Nominatim / OpenStreetMap 在线地理编码服务。
"""

import json
import os
import re
import threading
import time
from typing import Optional

_DATA_DIR = os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    "data",
)
_PLACES_PATH = os.path.join(_DATA_DIR, "places.json")

_NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
_NOMINATIM_HEADERS = {
    # Nominatim 使用条款要求提供 User-Agent。
    # 简洁的项目名/版本号格式经实测最不易被 OSMF 拒绝（避免 contact= 等异常字段）。
    "User-Agent": "spatio-temporal-agent/1.0"
}
# Nominatim 免费接口限速：至少 1 请求/秒。两次请求间留 1.1s 余量。
_MIN_REQUEST_INTERVAL_S = 1.1
_MAX_RETRIES = 3          # 429 / 网络异常最大重试次数
_RETRY_BACKOFF_BASE_S = 2.0  # 退避基数（秒）：2s, 4s, 8s


def _normalize_match_text(value: str) -> str:
    """去掉空白与常见标点，便于比较查询词与在线结果文本。"""
    return re.sub(r"[\s,，。.;；:：、/\\()（）\[\]【】'\"·\-_]+", "", str(value or "")).lower()


def _online_result_relevant(query: str, display_name: str) -> bool:
    """在线候选必须与查询词有足够文本重合，过滤 Nominatim 的无关首条结果。

    例如查询“不存在的地方”时，Nominatim 可能返回某个真实军事设施；
    这种结果与查询没有共同文本，不能当作有效地名。
    """
    q = _normalize_match_text(query)
    hay = _normalize_match_text(display_name)
    if not q or not hay:
        return False
    if q in hay:
        return True
    chars = set(q)
    if not chars:
        return False
    hits = sum(1 for ch in chars if ch in hay)
    if len(chars) == 1:
        return hits == 1
    return hits / len(chars) >= 0.6

class GeocodeErrorKind:
    """区分在线解析失败的原因，避免把"限速/网络故障"误报成"查无此地"。"""
    NOT_FOUND = "not_found"       # Nominatim 明确返回空结果
    AMBIGUOUS = "ambiguous"        # 同一地名对应多个明显不同的位置
    RATE_LIMITED = "rate_limited"  # 429，重试后仍被限
    BLOCKED = "blocked"           # 403，本机 IP / User-Agent 被 Nominatim 拒绝
    NETWORK = "network_error"     # 连接/超时/5xx/非 JSON 等网络层错误
    UNAVAILABLE = "unavailable"   # 未安装 httpx，在线搜索不可用
    OK = "ok"


# 模块级：记录上次 Nominatim 请求时间，确保调用间隔满足限速
_last_nominatim_call_ts = 0.0
_nominatim_lock = threading.Lock()


class Geocoder:
    """地名解析器，带本地词典 + Nominatim 在线兜底 + 写回。"""

    def __init__(self, places_path: str = _PLACES_PATH):
        self.places_path = places_path
        self._records: list[dict] = []
        self._index: dict[str, dict] = {}  # 小写名/别名 -> record
        self._load()
        self._last_online_hit: Optional[dict] = None
        self._write_lock = threading.Lock()

    # ── 加载 / 写回 ──────────────────────────────────────────
    def _load(self) -> None:
        if not os.path.exists(self.places_path):
            self._records = []
            self._index = {}
            return
        with open(self.places_path, encoding="utf-8") as f:
            data = json.load(f)
        self._records = data.get("places", [])
        self._rebuild_index()

    def _rebuild_index(self) -> None:
        self._index = {}
        for rec in self._records:
            self._index[rec["name"].lower()] = rec
            for alias in rec.get("aliases", []):
                self._index[alias.lower()] = rec

    def save(self) -> None:
        """把当前词典（含在线回填的新条目）写回磁盘。"""
        os.makedirs(os.path.dirname(self.places_path), exist_ok=True)
        with open(self.places_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        # 用内存中的 records 覆盖 places（保留 _meta）
        data["places"] = self._records
        data.setdefault("_meta", {})
        data["_meta"]["updated_at"] = time.strftime("%Y-%m-%d")
        data["_meta"]["note"] = "地名词典。Nominatim 在线解析成功后会回填此文件。"
        with open(self.places_path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)

    # ── 解析 ─────────────────────────────────────────────────
    def lookup_local(self, name: str) -> Optional[dict]:
        """仅查本地词典（离线）。返回 record 或 None。"""
        return self._index.get(name.strip().lower())

    def lookup_local_candidates(self, name: str) -> list[dict]:
        """查本地词典中名称/别名完全匹配的全部记录。"""
        key = name.strip().lower()
        if not key:
            return []
        found: list[dict] = []
        seen: set[int] = set()
        for rec in self._records:
            aliases = [rec.get("name", ""), *rec.get("aliases", [])]
            if any(str(alias).strip().lower() == key for alias in aliases):
                marker = id(rec)
                if marker not in seen:
                    seen.add(marker)
                    found.append(rec)
        return found

    def geocode(
        self, name: str, use_online: bool = True, write_back: bool = True
    ) -> dict:
        """解析地名为坐标。

        返回 dict：
        - 成功：{"success": True, "name", "lat", "lon", "display_name", "source"}
        - 失败：{"success": False, "name", "error_kind", "error"}
          error_kind ∈ GeocodeErrorKind
        """
        rec = self.lookup_local(name)
        if rec:
            return {
                "success": True,
                "name": rec["name"],
                "lat": rec["lat"],
                "lon": rec["lon"],
                "display_name": rec["name"],
                "source": "local",
            }

        if not use_online:
            return {
                "success": False,
                "name": name,
                "error_kind": GeocodeErrorKind.NOT_FOUND,
                "error": f"未在地名词典中找到：{name}",
            }

        online, err_kind = self._nominatim_search(name)
        if online is None:
            msg = {
                GeocodeErrorKind.NOT_FOUND: f"未找到地名『{name}』：本地词典与在线搜索均未命中（该地名确实无法解析）",
                GeocodeErrorKind.RATE_LIMITED: f"在线搜索被限速（429），暂时无法解析『{name}』，请稍后重试",
                GeocodeErrorKind.BLOCKED: f"Nominatim 拒绝本机访问（403），在线搜索不可用，无法解析『{name}』；可改用本地词典已收录地名或直接提供经纬度",
                GeocodeErrorKind.NETWORK: f"在线搜索网络异常，暂时无法解析『{name}』，请稍后重试",
                GeocodeErrorKind.UNAVAILABLE: f"未安装 httpx，在线搜索不可用，无法解析『{name}』；可改用本地词典已收录地名或直接提供经纬度",
            }.get(err_kind, f"在线搜索失败：{name}")
            return {
                "success": False,
                "name": name,
                "error_kind": err_kind,
                "error": msg,
            }

        self._last_online_hit = online
        if write_back:
            with self._write_lock:
                self._upsert_from_online(online)
                try:
                    self.save()
                except Exception:
                    # 写盘失败不影响本次解析
                    pass
        return {
            "success": True,
            "name": online["name"],
            "lat": online["lat"],
            "lon": online["lon"],
            "display_name": online["display_name"],
            "source": online["source"],
        }

    def geocode_candidates(
        self,
        name: str,
        use_online: bool = True,
        write_back: bool = True,
        limit: int = 5,
    ) -> dict:
        """返回地名的候选位置；多个不同候选由调用方判断是否歧义。

        成功返回 {"success": True, "candidates": [...], "source": ...}。
        候选字段至少含 name/lat/lon/display_name/source。
        """
        local = self.lookup_local_candidates(name)
        if local:
            return {
                "success": True,
                "candidates": [self._candidate_from_record(rec, "local") for rec in local],
                "source": "local",
            }

        if not use_online:
            return self._candidate_error(name, GeocodeErrorKind.NOT_FOUND)

        results, err_kind = self._nominatim_request(name, limit=max(1, limit))
        if err_kind != GeocodeErrorKind.OK:
            return self._candidate_error(name, err_kind)
        if not results:
            return self._candidate_error(name, GeocodeErrorKind.NOT_FOUND)

        candidates = self._dedupe_candidates(results)
        if not candidates:
            return self._candidate_error(name, GeocodeErrorKind.NOT_FOUND)

        # 只有一个候选时才写回；歧义结果不写回，避免污染词典
        if len(candidates) == 1 and write_back:
            self._last_online_hit = candidates[0]
            with self._write_lock:
                self._upsert_from_online(candidates[0])
                try:
                    self.save()
                except Exception:
                    pass
        return {"success": True, "candidates": candidates, "source": "nominatim"}

    @staticmethod
    def _candidate_from_record(rec: dict, source: str) -> dict:
        return {
            "name": rec.get("name", ""),
            "lat": rec.get("lat"),
            "lon": rec.get("lon"),
            "display_name": rec.get("display_name") or rec.get("name", ""),
            "source": source,
            "type": rec.get("type") or rec.get("osm_type"),
        }

    @staticmethod
    def _dedupe_candidates(candidates: list[dict]) -> list[dict]:
        unique: list[dict] = []
        seen: set[tuple[float, float]] = set()
        for rec in candidates:
            try:
                key = (round(float(rec["lat"]), 4), round(float(rec["lon"]), 4))
            except (KeyError, TypeError, ValueError):
                continue
            if key in seen:
                continue
            seen.add(key)
            unique.append(rec)
        return unique

    @staticmethod
    def _candidate_error(name: str, err_kind: str) -> dict:
        msg = {
            GeocodeErrorKind.NOT_FOUND: f"未找到地名『{name}』：本地词典与在线搜索均未命中",
            GeocodeErrorKind.RATE_LIMITED: f"在线搜索被限速（429），暂时无法解析『{name}』",
            GeocodeErrorKind.BLOCKED: f"Nominatim 拒绝本机访问（403），无法解析『{name}』",
            GeocodeErrorKind.NETWORK: f"在线搜索网络异常，暂时无法解析『{name}』",
            GeocodeErrorKind.UNAVAILABLE: f"未安装 httpx，在线搜索不可用，无法解析『{name}』",
        }.get(err_kind, f"在线搜索失败：{name}")
        return {"success": False, "name": name, "error_kind": err_kind, "error": msg}

    # ── Nominatim 在线搜索 ───────────────────────────────────
    def _nominatim_request(
        self, name: str, limit: int = 1
    ) -> tuple[list[dict], str]:
        """请求 Nominatim 候选列表，遵守限速并区分失败原因。"""
        try:
            import httpx
        except ImportError:
            return [], GeocodeErrorKind.UNAVAILABLE

        global _last_nominatim_call_ts
        last_error = GeocodeErrorKind.NETWORK

        for attempt in range(_MAX_RETRIES):
            # 限速：确保距上次请求 ≥ 1.1s；加锁避免并发线程同时发请求
            with _nominatim_lock:
                wait = _MIN_REQUEST_INTERVAL_S - (
                    time.monotonic() - _last_nominatim_call_ts
                )
                if wait > 0:
                    time.sleep(wait)
                _last_nominatim_call_ts = time.monotonic()
            params = {
                "q": name,
                "format": "json",
                "limit": max(1, limit),
                "addressdetails": 0,
            }
            try:
                resp = httpx.get(
                    _NOMINATIM_URL,
                    params=params,
                    headers=_NOMINATIM_HEADERS,
                    timeout=15,
                )
                if resp.status_code == 429:
                    last_error = GeocodeErrorKind.RATE_LIMITED
                    backoff = _RETRY_BACKOFF_BASE_S * (2 ** attempt)
                    time.sleep(backoff)
                    continue
                if resp.status_code == 403:
                    # Nominatim 持续拒绝本机 IP / User-Agent，重试无效
                    last_error = GeocodeErrorKind.BLOCKED
                    break
                if resp.status_code >= 500:
                    last_error = GeocodeErrorKind.NETWORK
                    backoff = _RETRY_BACKOFF_BASE_S * (2 ** attempt)
                    time.sleep(backoff)
                    continue

                resp.raise_for_status()
                results = resp.json()
            except Exception:
                last_error = GeocodeErrorKind.NETWORK
                backoff = _RETRY_BACKOFF_BASE_S * (2 ** attempt)
                time.sleep(backoff)
                continue

            if not results:
                return [], GeocodeErrorKind.NOT_FOUND

            candidates: list[dict] = []
            for r in results:
                try:
                    lat = float(r["lat"])
                    lon = float(r["lon"])
                except (KeyError, TypeError, ValueError):
                    continue
                display_name = r.get("display_name") or r.get("name") or ""
                if not _online_result_relevant(name, display_name):
                    continue
                candidates.append({
                    "name": r.get("name") or str(display_name).split(",")[0].strip() or name,
                    "lat": lat,
                    "lon": lon,
                    "display_name": display_name or name,
                    "source": "nominatim",
                    "osm_type": r.get("type"),
                    "place_id": r.get("place_id"),
                })
            if not candidates:
                return [], GeocodeErrorKind.NOT_FOUND
            return candidates, GeocodeErrorKind.OK

        # 所有重试均失败
        return [], last_error

    def _nominatim_search(
        self, name: str
    ) -> tuple[Optional[dict], str]:
        """兼容单结果接口：返回第一个候选。"""
        candidates, err_kind = self._nominatim_request(name, limit=1)
        if err_kind != GeocodeErrorKind.OK or not candidates:
            return None, err_kind
        return candidates[0], GeocodeErrorKind.OK

    def _upsert_from_online(self, rec: dict) -> None:
        """把在线结果并入本地词典（若不存在），并注册别名。"""
        key = rec["name"].strip().lower()
        if key in self._index:
            return
        entry = {
            "name": rec["name"],
            "lat": rec["lat"],
            "lon": rec["lon"],
            "type": "city",
            "aliases": [],
            "_origin": "nominatim",
        }
        self._records.append(entry)
        self._index[key] = entry
        for alias in [rec.get("display_name"), rec.get("osm_type")]:
            if alias and alias.lower() not in self._index:
                entry["aliases"].append(alias)
                self._index[alias.lower()] = entry
