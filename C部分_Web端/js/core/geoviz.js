/* 地理几何辅助：坐标校验、多边形/折线处理、可视化数据准备。
 *
 * 【自主实现】
 * 坐标归一化、多边形与折线辅助计算、地图几何数据转换。
 *
 * 【第三方依赖】
 * 无（纯 JavaScript；地图渲染由 Leaflet 组件负责）。
 */
(function (S) {
  'use strict';
  const u = S.util;

  const rad = d => (d * Math.PI) / 180;
  const deg = r => (r * 180) / Math.PI;
  const finite = Number.isFinite;
  const validLat = v => finite(v) && Math.abs(v) <= 90;
  const validLon = v => finite(v) && Math.abs(v) <= 540;
  const validPt = p => Array.isArray(p) && p.length >= 2 && validLat(Number(p[0])) && validLon(Number(p[1]));
  const toPt = p => [Number(p[0]), Number(p[1])];

  function haversine(a, b) {
    const dLat = rad(b[0] - a[0]), dLon = rad(b[1] - a[1]);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
    return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  // 大圆插值；经度做展开，避免跨日界线时折线横穿整张地图
  function geodesic(a, b) {
    const dist = haversine(a, b);
    if (dist < 30000) return [a, b];
    const n = u.clamp(Math.round(dist / 60000), 8, 120);
    const [lat1, lon1, lat2, lon2] = [rad(a[0]), rad(a[1]), rad(b[0]), rad(b[1])];
    const d = dist / 6371000;
    if (Math.abs(Math.sin(d)) < 1e-9) return [a, b];
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const f = i / n;
      const A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
      const x = A * Math.cos(lat1) * Math.cos(lon1) + B * Math.cos(lat2) * Math.cos(lon2);
      const y = A * Math.cos(lat1) * Math.sin(lon1) + B * Math.cos(lat2) * Math.sin(lon2);
      const z = A * Math.sin(lat1) + B * Math.sin(lat2);
      pts.push([deg(Math.atan2(z, Math.hypot(x, y))), deg(Math.atan2(y, x))]);
    }
    pts[0] = [a[0], a[1]];
    for (let i = 1; i < pts.length; i++) {
      while (pts[i][1] - pts[i - 1][1] > 180) pts[i][1] -= 360;
      while (pts[i][1] - pts[i - 1][1] < -180) pts[i][1] += 360;
    }
    return pts;
  }

  const merc = lat => Math.log(Math.tan(Math.PI / 4 + rad(u.clamp(lat, -85, 85)) / 2));
  // 墨卡托下两点连线的屏幕方向（顺时针，从正东起算），用于旋转箭头
  const screenAngle = (a, b) => deg(Math.atan2(-(merc(b[0]) - merc(a[0])), rad(b[1] - a[1])));

  const boxToPoly = b => [[b.min_lat, b.min_lon], [b.min_lat, b.max_lon], [b.max_lat, b.max_lon], [b.max_lat, b.min_lon]];
  const toBox = o => {
    if (!u.isObj(o)) return null;
    const b = { min_lat: Number(o.min_lat), max_lat: Number(o.max_lat), min_lon: Number(o.min_lon), max_lon: Number(o.max_lon) };
    return Object.values(b).every(finite) && validLat(b.min_lat) && validLat(b.max_lat) ? b : null;
  };
  const meanPt = pts => [u.mean(pts.map(p => p[0])), u.mean(pts.map(p => p[1]))];

  // ---- 时间解析（naive 时间按“墙上时间”当作 UTC，保证坐标轴上数值一致）----
  function parseIso(s) {
    const str = String(s ?? '').trim();
    const m = str.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i);
    if (!m) {
      const d = new Date(str);
      return Number.isNaN(d.getTime()) ? null : { ms: d.getTime(), offset: null, raw: str };
    }
    const [, y, mo, d, h = '00', mi = '00', se = '00', tz] = m;
    let ms = Date.UTC(+y, +mo - 1, +d, +h, +mi, +se);
    let offset = null;
    if (tz) {
      if (tz.toUpperCase() === 'Z') offset = 0;
      else {
        const sign = tz[0] === '-' ? -1 : 1;
        const t = tz.slice(1).replace(':', '');
        offset = sign * (parseInt(t.slice(0, 2), 10) * 60 + parseInt(t.slice(2, 4), 10));
      }
      ms -= offset * 60000;
    }
    return { ms, offset, raw: str };
  }
  const wallString = (ms, offset = 0, withSec = false) => {
    const d = new Date(ms + (offset || 0) * 60000);
    const base = `${d.getUTCFullYear()}-${u.pad(d.getUTCMonth() + 1)}-${u.pad(d.getUTCDate())} ${u.pad(d.getUTCHours())}:${u.pad(d.getUTCMinutes())}`;
    return withSec ? base + ':' + u.pad(d.getUTCSeconds()) : base;
  };
  const offsetLabel = min => (min == null ? '' : 'UTC' + (min < 0 ? '−' : '+') + u.pad(Math.floor(Math.abs(min) / 60)) + (Math.abs(min) % 60 ? ':' + u.pad(Math.abs(min) % 60) : ''));

  function tzOffsetMinutes(tz, ms) {
    try {
      const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const p = Object.fromEntries(f.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
      const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
      return Math.round((wall - Math.floor(ms / 1000) * 1000) / 60000);
    } catch (e) { return null; }
  }

  const PRIORITY = { place: 1, candidate: 1, vertex: 0, target: 2, start: 3, end: 3, centroid: 4, inside: 4, outside: 4, nearest: 4 };

  function extract(steps) {
    const F = [], T = [];
    const point = (lat, lon, p) => {
      lat = Number(lat); lon = Number(lon);
      if (!validLat(lat) || !validLon(lon)) return null;
      const near = F.find(f => f.kind === 'point' && f.role !== 'vertex' && Math.abs(f.lat - lat) < 0.004 && Math.abs(f.lon - lon) < 0.004);
      if (near && p.role !== 'vertex') {
        if ((PRIORITY[p.role] || 0) > (PRIORITY[near.role] || 0)) near.role = p.role;
        if (!near.label && p.label) near.label = p.label;
        if (!near.sub && p.sub) near.sub = p.sub;
        if (!near.steps.includes(p.step)) near.steps.push(p.step);
        return near;
      }
      const f = { kind: 'point', lat, lon, label: p.label || '', sub: p.sub || '', role: p.role || 'place', steps: [p.step] };
      F.push(f);
      return f;
    };
    const line = (pts, p) => { if (pts.length >= 2 && pts.every(validPt)) F.push({ kind: 'line', pts: pts.map(toPt), geodesic: !!p.geodesic, arrow: !!p.arrow, label: p.label || '', role: p.role || 'route', dashed: !!p.dashed, steps: [p.step] }); };
    const poly = (pts, p) => { if (pts.length >= 3 && pts.every(validPt)) F.push({ kind: 'poly', pts: pts.map(toPt), label: p.label || '', role: p.role || 'poly', steps: [p.step] }); };
    const box = (b, p) => { if (b) F.push({ kind: 'bbox', box: b, label: p.label || '', role: p.role || 'boxA', steps: [p.step] }); };
    const badge = (pt, text, step) => { if (pt && finite(pt[0]) && finite(pt[1])) F.push({ kind: 'badge', lat: pt[0], lon: pt[1], text, steps: [step] }); };
    const arr = v => { const c = u.coerce(v); return Array.isArray(c) ? c : []; };

    steps.forEach((s, i) => {
      if (s.type !== 'tool_call' || s.bad) return;
      const res = u.isObj(s.result) ? s.result : null;
      if (!res || res.success === false) return;
      const A = u.coerceArgs(s.args);
      const R = res.result;
      const n = k => Number(A[k]);
      switch (s.name) {
        case 'resolve_place':
          if (u.isObj(R)) point(R.lat, R.lon, { label: R.name || String(A.place || ''), sub: res.source === 'local' ? '本地词典' : res.source ? 'Nominatim 在线' : '', role: 'place', step: i });
          break;
        case 'haversine_distance': {
          const a = [n('lat1'), n('lon1')], b = [n('lat2'), n('lon2')];
          if (validPt(a) && validPt(b)) {
            point(a[0], a[1], { role: 'start', step: i });
            point(b[0], b[1], { role: 'end', step: i });
            line(geodesic(a, b), { geodesic: true, label: u.fmtDist(Number(R)), role: 'route', step: i });
          }
          break;
        }
        case 'bearing': {
          const a = [n('lat1'), n('lon1')], b = [n('lat2'), n('lon2')];
          if (validPt(a) && validPt(b)) {
            point(a[0], a[1], { role: 'start', step: i });
            point(b[0], b[1], { role: 'end', step: i });
            line(geodesic(a, b), { geodesic: true, arrow: true, label: `方位角 ${Number(R).toFixed(2)}°`, role: 'bearing', step: i });
          }
          break;
        }
        case 'destination_point': {
          const a = [n('lat'), n('lon')], b = u.isObj(R) ? [Number(R.lat), Number(R.lon)] : null;
          if (validPt(a) && b && validPt(b)) {
            point(a[0], a[1], { role: 'start', step: i });
            point(b[0], b[1], { role: 'end', label: '终点', step: i });
            line(geodesic(a, b), { geodesic: true, arrow: true, label: `${u.fmtDist(n('distance_m'))} · ${n('bearing_deg')}°`, role: 'bearing', step: i });
          }
          break;
        }
        case 'point_in_polygon': {
          const pg = arr(A.polygon);
          poly(pg, { label: '多边形', role: 'poly', step: i });
          point(n('lat'), n('lon'), { role: R ? 'inside' : 'outside', label: R ? '在多边形内' : '不在多边形内', step: i });
          break;
        }
        case 'polygon_area': {
          const pg = arr(A.polygon);
          poly(pg, { role: 'poly', step: i });
          if (pg.length >= 3 && pg.every(validPt)) badge(meanPt(pg.map(toPt)), '面积 ' + u.fmtArea(Number(R)), i);
          break;
        }
        case 'polygon_centroid': {
          const pg = arr(A.polygon);
          poly(pg, { role: 'poly', step: i });
          if (u.isObj(R)) point(R.lat, R.lon, { role: 'centroid', label: '质心', step: i });
          break;
        }
        case 'bounding_box_overlap': {
          box(toBox(A.bbox1), { role: 'boxA', label: '区域 A', step: i });
          box(toBox(A.bbox2), { role: 'boxB', label: '区域 B', step: i });
          if (R === true) box(toBox(res.overlap_bbox), { role: 'overlap', label: '重叠区域', step: i });
          break;
        }
        case 'buffer_circle': {
          const c = [n('lat'), n('lon')], r = n('radius_m');
          if (validPt(c) && r > 0) {
            point(c[0], c[1], { role: 'target', step: i });
            F.push({ kind: 'circle', lat: c[0], lon: c[1], r, label: `缓冲半径 ${u.fmtDist(r)}`, role: 'buffer', steps: [i] });
            box(toBox(R), { role: 'bufferBox', label: '外接边界框', step: i });
          }
          break;
        }
        case 'nearest_point': {
          const t = [n('target_lat'), n('target_lon')];
          if (validPt(t)) point(t[0], t[1], { role: 'target', label: '目标点', step: i });
          arr(A.candidates).forEach(c => {
            const lat = Array.isArray(c) ? c[0] : c && c.lat, lon = Array.isArray(c) ? c[1] : c && c.lon;
            point(lat, lon, { role: 'candidate', label: (c && c.label) || '', step: i });
          });
          if (u.isObj(R) && validPt([R.lat, R.lon]) && validPt(t)) {
            point(R.lat, R.lon, { role: 'nearest', label: R.label ? `最近：${R.label}` : '最近点', step: i });
            line([t, [Number(R.lat), Number(R.lon)]], { label: u.fmtDist(Number(R.distance_m)), role: 'route', step: i });
          }
          break;
        }
        case 'line_length': {
          const ln = arr(A.line);
          if (ln.length >= 2 && ln.every(validPt)) {
            line(ln.map(toPt), { label: '', role: 'route', step: i });
            ln.forEach((p, k) => point(p[0], p[1], { role: 'vertex', label: String(k + 1), step: i }));
            badge(toPt(ln[Math.floor(ln.length / 2)]), '总长 ' + u.fmtDist(Number(R)), i);
          }
          break;
        }
        case 'angle_between': {
          const o = arr(A.origin), a = arr(A.a), b = arr(A.b);
          if ([o, a, b].every(validPt)) {
            line([toPt(o), toPt(a)], { role: 'rayA', step: i });
            line([toPt(o), toPt(b)], { role: 'rayB', step: i });
            point(o[0], o[1], { role: 'start', label: `夹角 ${Number(R).toFixed(2)}°`, step: i });
            point(a[0], a[1], { role: 'vertex', label: 'a', step: i });
            point(b[0], b[1], { role: 'vertex', label: 'b', step: i });
          }
          break;
        }
        case 'temporal_distance':
          T.push({ kind: 'temporal_distance', t1: String(A.t1 ?? ''), t2: String(A.t2 ?? ''), hours: Number(R), text: res.explanation || '', step: i });
          break;
        case 'timezone_convert':
          T.push({ kind: 'timezone_convert', ts: String(A.timestamp ?? ''), from: String(A.from_tz ?? ''), to: String(A.to_tz ?? ''), out: String(R ?? ''), text: res.explanation || '', step: i });
          break;
        case 'time_range_filter':
          T.push({ kind: 'time_range_filter', events: arr(A.events), start: String(A.start ?? ''), end: String(A.end ?? ''), matched: Array.isArray(R) ? R : [], text: res.explanation || '', step: i });
          break;
        case 'time_series_resample':
          T.push({ kind: 'time_series_resample', buckets: Array.isArray(R) ? R : [], interval: Number(A.interval_hours), text: res.explanation || '', step: i });
          break;
        default:
      }
    });

    // 折线上的顶点编号仅在顶点未与命名地点重合时保留
    const named = F.filter(f => f.kind === 'point' && f.role !== 'vertex');
    const feats = F.filter(f => !(f.kind === 'point' && f.role === 'vertex' && named.some(p => Math.abs(p.lat - f.lat) < 0.004 && Math.abs(p.lon - f.lon) < 0.004)));
    return { features: feats, times: T, hasMap: feats.length > 0, hasTime: T.length > 0 };
  }

  function boundsOf(features) {
    let minLat = 90, maxLat = -90, minLon = 540, maxLon = -540, any = false;
    const add = (lat, lon) => { if (!finite(lat) || !finite(lon)) return; any = true; minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat); minLon = Math.min(minLon, lon); maxLon = Math.max(maxLon, lon); };
    features.forEach(f => {
      if (f.kind === 'point' || f.kind === 'badge') add(f.lat, f.lon);
      else if (f.kind === 'line' || f.kind === 'poly') f.pts.forEach(p => add(p[0], p[1]));
      else if (f.kind === 'bbox') boxToPoly(f.box).forEach(p => add(p[0], p[1]));
      else if (f.kind === 'circle') {
        const dLat = deg(f.r / 6371000), dLon = dLat / Math.max(Math.cos(rad(f.lat)), 0.01);
        add(f.lat - dLat, f.lon - dLon); add(f.lat + dLat, f.lon + dLon);
      }
    });
    return any ? [[minLat, minLon], [maxLat, maxLon]] : null;
  }

  // 高德（GCJ-02）与 WGS-84 的换算：只在高德底图下对叠加图形做偏移，保证标记落在正确位置
  const outOfChina = (lat, lon) => lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271;
  const inChina = (lat, lon) => lat >= 18 && lat <= 54 && lon >= 73 && lon <= 135;
  const tLat = (x, y) => {
    let r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    r += ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3;
    r += ((20 * Math.sin(y * Math.PI) + 40 * Math.sin((y / 3) * Math.PI)) * 2) / 3;
    return r + ((160 * Math.sin((y / 12) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30)) * 2) / 3;
  };
  const tLon = (x, y) => {
    let r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    r += ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3;
    r += ((20 * Math.sin(x * Math.PI) + 40 * Math.sin((x / 3) * Math.PI)) * 2) / 3;
    return r + ((150 * Math.sin((x / 12) * Math.PI) + 300 * Math.sin((x / 30) * Math.PI)) * 2) / 3;
  };
  function wgs2gcj(lat, lon) {
    if (outOfChina(lat, lon)) return [lat, lon];
    const a = 6378245.0, ee = 0.00669342162296594323, rad = (lat / 180) * Math.PI;
    let magic = Math.sin(rad);
    magic = 1 - ee * magic * magic;
    const sq = Math.sqrt(magic);
    const dLat = (tLat(lon - 105, lat - 35) * 180) / (((a * (1 - ee)) / (magic * sq)) * Math.PI);
    const dLon = (tLon(lon - 105, lat - 35) * 180) / ((a / sq) * Math.cos(rad) * Math.PI);
    return [lat + dLat, lon + dLon];
  }

  S.geo = { rad, deg, haversine, geodesic, screenAngle, boxToPoly, parseIso, wallString, offsetLabel, tzOffsetMinutes, extract, boundsOf, validPt, wgs2gcj, inChina };
})(window.STA = window.STA || {});
