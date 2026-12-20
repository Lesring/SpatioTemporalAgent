"""基本地理信息算子实现。

每个算子返回 dict，包含：
- success: bool
- result: 具体计算结果（数值或描述）
- explanation: 人类可读的结果说明

分为两类：
- 空间算子：距离 / 方位 / 多边形 / 缓冲区 等
- 时间算子：时间间隔 / 时区换算 / 时段过滤 / 时序重采样

【自主实现】
距离、方位、多边形、缓冲区、时间换算等基础算子的公式、参数校验和边界处理。

【第三方依赖】
无，仅 Python 标准库。
"""

import math
import time as _time
from datetime import datetime, timedelta
from typing import Any, Optional, Union
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


def _to_float(value: Any) -> float:
    """将参数值安全转换为 float。"""
    try:
        return float(value)
    except (TypeError, ValueError) as e:
        raise ValueError(f"参数 {value!r} 无法转换为数值: {e}") from e


def _validate_lat_lon(lat: Any, lon: Any, label: str = "点") -> tuple[float, float]:
    """校验经纬度范围，返回 float 值。"""
    latf, lonf = _to_float(lat), _to_float(lon)
    if not -90.0 <= latf <= 90.0:
        raise ValueError(f"{label} 纬度超出 [-90, 90]: {latf}")
    if not -180.0 <= lonf <= 180.0:
        raise ValueError(f"{label} 经度超出 [-180, 180]: {lonf}")
    return latf, lonf


def _parse_polygon(polygon: Any, min_points: int = 3) -> list[list[float]]:
    """把 [[lat, lon], ...] 解析为 float 列表，并检查顶点数。"""
    if not isinstance(polygon, (list, tuple)):
        raise ValueError("多边形必须是 [lat, lon] 顶点列表")
    poly: list[list[float]] = []
    for i, point in enumerate(polygon):
        if not isinstance(point, (list, tuple)) or len(point) < 2:
            raise ValueError(f"多边形第 {i + 1} 个顶点格式错误: {point!r}")
        lat, lon = _validate_lat_lon(point[0], point[1], f"多边形第 {i + 1} 个顶点")
        poly.append([lat, lon])
    if len(poly) < min_points:
        raise ValueError(f"至少需要 {min_points} 个坐标点")
    return poly


def _parse_bbox(bbox: Any, label: str) -> tuple[float, float, float, float]:
    """解析并校验边界框，返回 (min_lat, max_lat, min_lon, max_lon)。"""
    if not isinstance(bbox, dict):
        raise ValueError(f"{label} 必须是包含 min/max 经纬度的对象")
    try:
        min_lat = _to_float(bbox["min_lat"])
        max_lat = _to_float(bbox["max_lat"])
        min_lon = _to_float(bbox["min_lon"])
        max_lon = _to_float(bbox["max_lon"])
    except KeyError as e:
        raise ValueError(f"{label} 缺少字段: {e}") from e
    for lat in (min_lat, max_lat):
        if not -90.0 <= lat <= 90.0:
            raise ValueError(f"{label} 纬度超出 [-90, 90]: {lat}")
    for lon in (min_lon, max_lon):
        if not -180.0 <= lon <= 180.0:
            raise ValueError(f"{label} 经度超出 [-180, 180]: {lon}")
    if min_lat > max_lat or min_lon > max_lon:
        raise ValueError(f"{label} 的 min 不能大于 max")
    return min_lat, max_lat, min_lon, max_lon


def haversine_distance(lat1: Any, lon1: Any, lat2: Any, lon2: Any) -> dict:
    """计算两点之间的 Haversine 距离（单位：米）。

    参数：
        lat1, lon1: 第一个点的纬度、经度（十进制度数）
        lat2, lon2: 第二个点的纬度、经度（十进制度数）
    """
    lat1f, lon1f = _validate_lat_lon(lat1, lon1, "点1")
    lat2f, lon2f = _validate_lat_lon(lat2, lon2, "点2")

    R = 6_371_000.0  # 地球平均半径（米）
    phi1, phi2 = math.radians(lat1f), math.radians(lat2f)
    d_phi = math.radians(lat2f - lat1f)
    d_lambda = math.radians(lon2f - lon1f)

    a = (
        math.sin(d_phi / 2) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(d_lambda / 2) ** 2
    )
    c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))
    distance_m = R * c

    return {
        "success": True,
        "operator": "haversine_distance",
        "result": round(distance_m, 2),
        "unit": "米",
        "explanation": f"两点间距离为 {distance_m / 1000:.2f} 公里（{distance_m:.2f} 米）",
    }


def bearing(lat1: Any, lon1: Any, lat2: Any, lon2: Any) -> dict:
    """计算从点1到点2的方位角（北起顺时针，0-360度）。"""
    lat1f, lon1f = _validate_lat_lon(lat1, lon1, "点1")
    lat2f, lon2f = _validate_lat_lon(lat2, lon2, "点2")

    phi1, phi2 = math.radians(lat1f), math.radians(lat2f)
    d_lambda = math.radians(lon2f - lon1f)

    y = math.sin(d_lambda) * math.cos(phi2)
    x = math.cos(phi1) * math.sin(phi2) - math.sin(phi1) * math.cos(phi2) * math.cos(d_lambda)
    angle = math.atan2(y, x)
    bearing_deg = (math.degrees(angle) + 360) % 360

    return {
        "success": True,
        "operator": "bearing",
        "result": round(bearing_deg, 2),
        "unit": "度（北起顺时针）",
        "explanation": f"从点1到点2的方位角为 {bearing_deg:.2f} 度",
    }


def destination_point(lat: Any, lon: Any, distance_m: Any, bearing_deg: Any) -> dict:
    """根据起点、距离和方位角，计算终点坐标。"""
    latf, lonf = _validate_lat_lon(lat, lon, "起点")
    dfm = _to_float(distance_m)
    if dfm < 0:
        raise ValueError(f"行进距离不能为负: {dfm}")
    b = math.radians(_to_float(bearing_deg))

    R = 6_371_000.0
    dr = dfm / R
    phi1 = math.radians(latf)
    lambda1 = math.radians(lonf)

    phi2 = math.asin(
        math.sin(phi1) * math.cos(dr) + math.cos(phi1) * math.sin(dr) * math.cos(b)
    )
    lambda2 = lambda1 + math.atan2(
        math.sin(b) * math.sin(dr) * math.cos(phi1),
        math.cos(dr) - math.sin(phi1) * math.sin(phi2),
    )
    result_lat = math.degrees(phi2)
    result_lon = ((math.degrees(lambda2) + 540) % 360) - 180

    return {
        "success": True,
        "operator": "destination_point",
        "result": {"lat": round(result_lat, 6), "lon": round(result_lon, 6)},
        "explanation": f"从 ({latf}, {lonf}) 出发，沿 {bearing_deg}° 方向走 {dfm} 米，到达 ({result_lat:.4f}, {result_lon:.4f})",
    }


def point_in_polygon(lat: Any, lon: Any, polygon: list) -> dict:
    """判断点是否在多边形内（射线法）。

    polygon 格式：[[lat, lon], [lat, lon], ...]
    """
    latf, lonf = _validate_lat_lon(lat, lon, "待判断点")

    try:
        poly = _parse_polygon(polygon, min_points=3)
    except ValueError as e:
        return {"success": False, "operator": "point_in_polygon", "error": str(e)}

    # 射线法（以经度为 x，纬度为 y）
    inside = False
    n = len(poly)
    j = n - 1
    for i in range(n):
        yi, xi = poly[i][0], poly[i][1]
        yj, xj = poly[j][0], poly[j][1]
        if ((xi > lonf) != (xj > lonf)) and (
            latf < (yj - yi) * (lonf - xi) / (xj - xi + 1e-12) + yi
        ):
            inside = not inside
        j = i

    return {
        "success": True,
        "operator": "point_in_polygon",
        "result": inside,
        "explanation": f"点 ({latf}, {lonf}) {'在' if inside else '不在'}多边形内部",
    }


def polygon_area(polygon: list) -> dict:
    """计算多边形面积（基于经纬度近似，单位：平方米）。

    polygon 格式：[[lat, lon], [lat, lon], ...]
    """
    try:
        poly = _parse_polygon(polygon, min_points=3)
    except ValueError as e:
        return {"success": False, "operator": "polygon_area", "error": str(e)}

    # 使用局部平面近似：将经纬度转换为米
    avg_lat = sum(p[0] for p in poly) / len(poly)
    m_per_deg_lat = 111_320.0
    m_per_deg_lon = 111_320.0 * math.cos(math.radians(avg_lat))

    # 鞋带公式
    n = len(poly)
    area2 = 0.0
    for i in range(n):
        j = (i + 1) % n
        xi = poly[i][1] * m_per_deg_lon
        yi = poly[i][0] * m_per_deg_lat
        xj = poly[j][1] * m_per_deg_lon
        yj = poly[j][0] * m_per_deg_lat
        area2 += xi * yj - xj * yi
    area_m2 = abs(area2) / 2.0
    if area_m2 <= 0:
        return {
            "success": False,
            "operator": "polygon_area",
            "error": "多边形面积为 0，顶点可能共线或自相交",
        }

    return {
        "success": True,
        "operator": "polygon_area",
        "result": round(area_m2, 2),
        "unit": "平方米",
        "explanation": f"多边形面积约为 {area_m2 / 1e6:.4f} 平方公里（{area_m2:.2f} 平方米）",
    }


def bounding_box_overlap(
    bbox1: dict, bbox2: dict
) -> dict:
    """判断两个边界框是否重叠。

    每个 bbox 格式：{"min_lat": .., "max_lat": .., "min_lon": .., "max_lon": ..}
    返回重叠区域或 None。
    """
    try:
        a_min_lat, a_max_lat, a_min_lon, a_max_lon = _parse_bbox(bbox1, "bbox1")
        b_min_lat, b_max_lat, b_min_lon, b_max_lon = _parse_bbox(bbox2, "bbox2")
    except ValueError as e:
        return {"success": False, "operator": "bounding_box_overlap", "error": str(e)}

    min_lat = max(a_min_lat, b_min_lat)
    max_lat = min(a_max_lat, b_max_lat)
    min_lon = max(a_min_lon, b_min_lon)
    max_lon = min(a_max_lon, b_max_lon)

    overlaps = min_lat < max_lat and min_lon < max_lon

    if not overlaps:
        return {
            "success": True,
            "operator": "bounding_box_overlap",
            "result": False,
            "explanation": "两个区域无重叠",
        }

    overlap_bbox = {
        "min_lat": min_lat,
        "max_lat": max_lat,
        "min_lon": min_lon,
        "max_lon": max_lon,
    }
    return {
        "success": True,
        "operator": "bounding_box_overlap",
        "result": True,
        "overlap_bbox": overlap_bbox,
        "explanation": f"两个区域重叠，重叠范围: {overlap_bbox}",
    }


def buffer_circle(lat: Any, lon: Any, radius_m: Any) -> dict:
    """生成以某点为圆心、指定半径的圆形缓冲区的边界框。"""
    latf, lonf = _validate_lat_lon(lat, lon, "圆心")
    rf = _to_float(radius_m)
    if rf < 0:
        raise ValueError(f"缓冲区半径不能为负: {rf}")

    delta_lat = rf / 111_320.0
    delta_lon = rf / (111_320.0 * max(math.cos(math.radians(latf)), 1e-10))

    bbox = {
        "min_lat": latf - delta_lat,
        "max_lat": latf + delta_lat,
        "min_lon": lonf - delta_lon,
        "max_lon": lonf + delta_lon,
    }
    return {
        "success": True,
        "operator": "buffer_circle",
        "result": bbox,
        "explanation": f"以 ({latf}, {lonf}) 为圆心，半径 {rf} 米的缓冲区边界框为 {bbox}",
    }


# ── 新增空间算子 ─────────────────────────────────────────────

def nearest_point(target_lat: Any, target_lon: Any, candidates: list) -> dict:
    """在一组候选点中找距离目标最近的一个。

    candidates 格式：[{"lat": .., "lon": .., "label": 可选}, ...]
    返回最近点的标签/坐标与距离。
    """
    tlat, tlon = _validate_lat_lon(target_lat, target_lon, "目标点")
    if not isinstance(candidates, (list, tuple)) or not candidates:
        return {"success": False, "operator": "nearest_point", "error": "候选点列表为空"}
    best = None
    best_dist = None
    for c in candidates:
        try:
            if isinstance(c, dict):
                lat, lon = _validate_lat_lon(c["lat"], c["lon"], "候选点")
            else:
                lat, lon = _validate_lat_lon(c[0], c[1], "候选点")
        except (KeyError, IndexError, TypeError, ValueError):
            continue
        d = _haversine(tlat, tlon, lat, lon)
        if best_dist is None or d < best_dist:
            best_dist = d
            label = c.get("label") if isinstance(c, dict) else None
            best = {"lat": lat, "lon": lon, "label": label, "distance_m": round(d, 2)}
    if best is None:
        return {"success": False, "error": "候选点列表为空或格式错误"}
    label = best.get("label") or f"({best['lat']}, {best['lon']})"
    return {
        "success": True,
        "operator": "nearest_point",
        "result": best,
        "explanation": f"最近点是 {label}，距离目标 {best['distance_m']} 米",
    }


def polygon_centroid(polygon: list) -> dict:
    """计算多边形面积加权质心（局部平面近似）；退化时回退顶点平均。"""
    try:
        poly = _parse_polygon(polygon, min_points=3)
    except ValueError as e:
        return {"success": False, "operator": "polygon_centroid", "error": str(e)}

    avg_lat = sum(p[0] for p in poly) / len(poly)
    avg_lon = sum(p[1] for p in poly) / len(poly)
    cos_lat = max(math.cos(math.radians(avg_lat)), 1e-10)
    xs = [(p[1] - avg_lon) * cos_lat for p in poly]
    ys = [p[0] - avg_lat for p in poly]

    area2 = 0.0
    cx = 0.0
    cy = 0.0
    n = len(poly)
    for i in range(n):
        j = (i + 1) % n
        cross = xs[i] * ys[j] - xs[j] * ys[i]
        area2 += cross
        cx += (xs[i] + xs[j]) * cross
        cy += (ys[i] + ys[j]) * cross

    if abs(area2) < 1e-15:
        lat, lon = avg_lat, avg_lon
        method = "顶点算术平均（面积为 0）"
    else:
        lat = avg_lat + cy / (3.0 * area2)
        lon = avg_lon + (cx / (3.0 * area2)) / cos_lat
        method = "面积加权质心"

    return {
        "success": True,
        "operator": "polygon_centroid",
        "result": {"lat": round(lat, 6), "lon": round(lon, 6)},
        "explanation": f"多边形{method}为 ({lat:.4f}, {lon:.4f})",
    }


def line_length(line: list) -> dict:
    """计算折线（按顺序的坐标串）总长度（米），用相邻点 Haversine 累加。

    line 格式：[[lat, lon], [lat, lon], ...]
    """
    try:
        pts = _parse_polygon(line, min_points=2)
    except ValueError as e:
        return {"success": False, "operator": "line_length", "error": str(e)}
    total = sum(
        _haversine(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1])
        for i in range(len(pts) - 1)
    )
    return {
        "success": True,
        "operator": "line_length",
        "result": round(total, 2),
        "unit": "米",
        "explanation": f"折线总长度约 {total/1000:.2f} 公里（{total:.2f} 米）",
    }


def angle_between(origin: list, a: list, b: list) -> dict:
    """计算以 origin 为顶点，射线 origin→a 与 origin→b 之间的夹角（度）。

    每个参数格式 [lat, lon]。
    """
    olat, olon = _validate_lat_lon(origin[0], origin[1], "origin")
    alat, alon = _validate_lat_lon(a[0], a[1], "a")
    blat, blon = _validate_lat_lon(b[0], b[1], "b")
    ba = _bearing(olat, olon, alat, alon)
    bb = _bearing(olat, olon, blat, blon)
    diff = abs(ba - bb) % 360
    angle = min(diff, 360 - diff)
    return {
        "success": True,
        "operator": "angle_between",
        "result": round(angle, 2),
        "unit": "度",
        "explanation": f"以 origin 为顶点，a 与 b 两射线的夹角为 {angle:.2f} 度",
    }


# ── 时间算子 ─────────────────────────────────────────────────

def temporal_distance(t1: str, t2: str) -> dict:
    """计算两个 ISO 8601 时间戳之间的时间间隔。

    支持带时区偏移的字符串（如 '2026-10-18T08:00:00+08:00'）或 naive 时间。
    返回小时数与人类可读描述。
    """
    try:
        d1 = _parse_iso(t1)
        d2 = _parse_iso(t2)
    except ValueError as e:
        return {"success": False, "operator": "temporal_distance", "error": f"时间解析失败: {e}"}
    if (d1.tzinfo is None) != (d2.tzinfo is None):
        return {
            "success": False,
            "operator": "temporal_distance",
            "error": "两个时间戳必须同时带时区或同时不带时区",
        }
    total_seconds = (d2 - d1).total_seconds()
    hours = total_seconds / 3600
    sign = "" if total_seconds >= 0 else "-"
    abs_s = abs(total_seconds)
    d, rem = int(abs_s // 86400), abs_s % 86400
    h, rem = int(rem // 3600), rem % 3600
    m, s = int(rem // 60), int(rem % 60)
    return {
        "success": True,
        "operator": "temporal_distance",
        "result": round(hours, 4),
        "unit": "小时",
        "explanation": f"两个时间点相差 {sign}{d}天 {h}时 {m}分 {s}秒（约 {hours:.2f} 小时）",
    }


def timezone_convert(timestamp: str, from_tz: str, to_tz: str) -> dict:
    """将某时间戳从 from_tz 时区换算到 to_tz 时区。

    timestamp: ISO 8601（可带时区；若不带，则视为 from_tz 本地时间）
    from_tz / to_tz: IANA 时区名，如 'Asia/Shanghai', 'Europe/London'
    若 timestamp 自带偏移，以时间戳自身偏移为准。
    """
    try:
        dt = _parse_iso(timestamp)
        tz_from = ZoneInfo(from_tz)
        tz_to = ZoneInfo(to_tz)
    except (ValueError, TypeError, ZoneInfoNotFoundError) as e:
        return {"success": False, "operator": "timezone_convert", "error": f"时间或时区无效: {e}"}
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=tz_from)
    converted = dt.astimezone(tz_to)
    return {
        "success": True,
        "operator": "timezone_convert",
        "result": converted.isoformat(),
        "explanation": f"{timestamp} 在 {from_tz} 相当于 {to_tz} 的 {converted.strftime('%Y-%m-%d %H:%M:%S %Z')}",
    }


def time_range_filter(events: list, start: str, end: str) -> dict:
    """从带时间戳的事件列表中，筛选出落在 [start, end] 时间范围内的条目。

    events 格式：[{"time": "ISO时间戳", ...其他字段}, ...]
    start / end: ISO 8601 时间戳
    """
    if not isinstance(events, (list, tuple)):
        return {"success": False, "operator": "time_range_filter", "error": "events 必须是列表"}
    try:
        s = _parse_iso(start)
        e = _parse_iso(end)
    except ValueError as ex:
        return {"success": False, "operator": "time_range_filter", "error": f"时间范围解析失败: {ex}"}
    if (s.tzinfo is None) != (e.tzinfo is None):
        return {
            "success": False,
            "operator": "time_range_filter",
            "error": "start 与 end 必须同时带时区或同时不带时区",
        }
    if s > e:
        return {"success": False, "operator": "time_range_filter", "error": "start 不能晚于 end"}

    aware = s.tzinfo is not None
    in_range = []
    skipped = 0
    for ev in events:
        try:
            t = _parse_iso(ev.get("time"))
        except (ValueError, AttributeError, TypeError):
            skipped += 1
            continue
        if aware and t.tzinfo is None:
            t = t.replace(tzinfo=s.tzinfo)
        elif not aware and t.tzinfo is not None:
            skipped += 1
            continue
        if s <= t <= e:
            in_range.append(ev)

    skip_note = f"，跳过 {skipped} 条时间格式不一致或无效事件" if skipped else ""
    return {
        "success": True,
        "operator": "time_range_filter",
        "result": in_range,
        "count": len(in_range),
        "skipped": skipped,
        "explanation": f"共 {len(events)} 条事件，其中 {len(in_range)} 条落在 [{start}, {end}] 范围内{skip_note}",
    }


def time_series_resample(times: list, values: list, interval_hours: Any) -> dict:
    """对时序数据按固定间隔（小时）重采样，输出每个桶内的均值。

    times: ISO 时间戳列表（升序）；values: 对应数值列表；interval_hours: 桶宽（小时）
    返回每个时间桶的 [桶起, 桶止, 均值]。
    """
    if not isinstance(times, (list, tuple)) or not isinstance(values, (list, tuple)):
        return {"success": False, "operator": "time_series_resample", "error": "times 与 values 必须是列表"}
    if len(times) != len(values):
        return {"success": False, "operator": "time_series_resample", "error": "times 与 values 长度不一致"}
    if not times:
        return {"success": False, "operator": "time_series_resample", "error": "时序数据为空"}
    try:
        parsed = [(_parse_iso(t), float(v)) for t, v in zip(times, values)]
        iv = _to_float(interval_hours)
    except (ValueError, TypeError) as e:
        return {"success": False, "operator": "time_series_resample", "error": f"参数解析失败: {e}"}
    if iv <= 0:
        return {"success": False, "operator": "time_series_resample", "error": "重采样间隔必须大于 0"}
    if len({t.tzinfo is not None for t, _ in parsed}) > 1:
        return {"success": False, "operator": "time_series_resample", "error": "times 必须同时带时区或同时不带时区"}

    parsed.sort(key=lambda x: x[0])
    bucket_size_s = int(round(iv * 3600))
    if bucket_size_s <= 0:
        return {"success": False, "operator": "time_series_resample", "error": "重采样间隔过小"}
    buckets: dict[int, list] = {}
    for t, v in parsed:
        # 用 Unix 时间戳对齐桶（统一用 int 避免浮点字符串问题）
        key = int(t.timestamp() // bucket_size_s) * bucket_size_s
        buckets.setdefault(key, []).append(v)
    result = []
    for k in sorted(buckets):
        vals = buckets[k]
        result.append({
            "bucket_start_utc_unix": k,
            "avg": round(sum(vals) / len(vals), 4),
            "count": len(vals),
        })
    return {
        "success": True,
        "operator": "time_series_resample",
        "result": result,
        "explanation": f"按 {iv} 小时重采样，得到 {len(result)} 个时间桶的均值",
    }


# ── 内部辅助函数 ─────────────────────────────────────────────

def _haversine(lat1, lon1, lat2, lon2):
    """返回两点距离（米），复用 haversine_distance 的核心。"""
    return haversine_distance(lat1, lon1, lat2, lon2)["result"]


def _bearing(lat1, lon1, lat2, lon2):
    """返回方位角（度），复用 bearing 核心。"""
    return bearing(lat1, lon1, lat2, lon2)["result"]


def _parse_iso(s: str) -> datetime:
    """解析 ISO 8601 时间戳，兼容带/不带时区的格式。"""
    if not isinstance(s, str) or not s.strip():
        raise ValueError("时间戳必须是非空字符串")
    s = s.strip()
    # Python 3.11+ fromisoformat 支持 Z；旧版本替换
    s = s.replace("Z", "+00:00")
    return datetime.fromisoformat(s)
