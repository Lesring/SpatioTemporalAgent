'use strict';

/**
 * Cross-industry verification helper.
 *
 * Contract: verify(caseId, normalizedModelResponse) returns
 * { case_id, operator, expected, actual, verification_status, verification_detail }.
 * verification_status is one of pass, fail, manual_review_required.
 */

const REQUIRED = {
  CI03: { operator: 'buffer_circle', label: 'bbox(radius=1000m)', test: r => checkBufferBBox(r, 30, 114, 1000) },
  CI04: { operator: 'bounding_box_overlap', label: 'overlap_bbox=[30.3,30.5,114.3,114.5]', test: checkOverlap },
  CI09: { operator: 'destination_point', label: 'coordinates≈(30.008983,114)', test: r => checkCoords(r, 30.008983, 114, 0.0002) },
  CI10: { operator: 'nearest_point', label: 'label=B and distance≈0–200m', test: r => checkNearest(r, 'B', 0, 200) },
  CI14: { operator: 'polygon_centroid', label: 'coordinates≈(30.01,114.01)', test: r => checkCoords(r, 30.01, 114.01, 0.0002) },
  CI15: { operator: 'time_range_filter', label: '完整事件列表[B,D]', test: r => checkEvents(r, ['B', 'D']) },
  CI20: { operator: 'point_in_polygon', label: 'result=true', test: r => hasBoolean(r) && extractBoolean(r) === true },
  CI21: { operator: 'buffer_circle', label: 'bbox(radius=500m)', test: r => checkBufferBBox(r, 30, 114, 500) },
  CI22: { operator: 'time_series_resample', label: '两桶 Unix/avg/count', test: checkBuckets },
  CI25: { operator: 'timezone_convert', label: 'Asia/Shanghai→Asia/Tokyo 09:00', test: r => hasTimezone(r) && /09:00|9:00/.test(JSON.stringify(r)) },
  CI27: { operator: 'nearest_point', label: 'label=B and distance≈0–200m', test: r => checkNearest(r, 'B', 0, 200) },
  CI28: { operator: 'time_range_filter', label: '完整事件列表[E2,E3]', test: r => checkEvents(r, ['E2', 'E3']) },
};

const BASIC = {
  CI01: { operator: 'polygon_area', label: 'area scalar', test: hasScalar },
  CI02: { operator: 'point_in_polygon', label: 'boolean scalar', test: hasBoolean },
  CI07: { operator: 'haversine_distance', label: 'distance scalar', test: hasScalar },
  CI08: { operator: 'bearing', label: 'bearing scalar', test: hasScalar },
  CI13: { operator: 'line_length', label: 'length scalar', test: hasScalar },
  CI16: { operator: 'temporal_distance', label: 'time scalar', test: hasScalar },
  CI19: { operator: 'polygon_area', label: 'area scalar', test: hasScalar },
  CI26: { operator: 'angle_between', label: 'angle scalar', test: hasScalar },
};

function isObj(x) { return x && typeof x === 'object' && !Array.isArray(x); }
function values(x) {
  if (Array.isArray(x)) return x;
  if (isObj(x)) return Object.values(x);
  return [];
}
function walk(x, fn, seen = new Set()) {
  if (!x || typeof x !== 'object' || seen.has(x)) return false;
  seen.add(x);
  if (fn(x)) return true;
  return values(x).some(v => walk(v, fn, seen));
}
function hasKey(x, keys) { return walk(x, o => keys.some(k => Object.prototype.hasOwnProperty.call(o, k))); }
function approx(a, b, tol) { return typeof a === 'number' && Math.abs(a - b) <= tol; }
function findObject(r, pred) { let out = null; walk(r, o => { if (!out && pred(o)) out = o; return !!out; }); return out; }
function checkBufferBBox(r, lat, lon, radius) {
  const b = findObject(r, o => ['min_lat','max_lat','min_lon','max_lon'].every(k => typeof o[k] === 'number'));
  if (!b) return false;
  const dlat = radius / 111320, dlon = radius / (111320 * Math.cos(lat * Math.PI / 180));
  return approx(b.min_lat, lat-dlat, dlat*.02) && approx(b.max_lat, lat+dlat, dlat*.02) && approx(b.min_lon, lon-dlon, dlon*.02) && approx(b.max_lon, lon+dlon, dlon*.02);
}
function checkOverlap(r) {
  const b = findObject(r, o => o.min_lat === 30.3 && o.max_lat === 30.5 && o.min_lon === 114.3 && o.max_lon === 114.5);
  return !!b && (walk(r, o => o.overlap === true) || walk(r, o => o.result === true));
}
function checkCoords(r, lat, lon, tol) { return walk(r, o => approx(o.lat, lat, tol) && approx(o.lon, lon, tol)); }
function checkNearest(r, label, min, max) { return walk(r, o => String(o.label || '').toUpperCase() === label && typeof o.distance_m === 'number' && o.distance_m >= min && o.distance_m <= max); }
function checkEvents(r, names) { return walk(r, o => Array.isArray(o.result) && o.result.length === names.length && o.result.map(e => e && e.name).sort().join('|') === names.slice().sort().join('|')); }
function checkBuckets(r) { return walk(r, o => Array.isArray(o.result) && o.result.length === 2 && o.result.every((b, i) => b.bucket_start_utc_unix === [1792281600, 1792288800][i] && approx(b.avg, [15,35][i], 0.001) && b.count === 2)); }
function extractBoolean(r) { let v; walk(r, o => { if (v === undefined && typeof o.result === 'boolean') v = o.result; return v !== undefined; }); return v; }
function hasBBox(r) { return hasKey(r, ['bbox', 'bounding_box', 'bounds']) || walk(r, o => ['min_lat','max_lat','min_lon','max_lon'].every(k => k in o)); }
function hasOverlapBBox(r) { return hasKey(r, ['overlap_bbox', 'overlapBbox', 'intersection_bbox', 'intersection']); }
function hasCoordinates(r) {
  return walk(r, o => (('lat' in o || 'latitude' in o) && ('lon' in o || 'lng' in o || 'longitude' in o)) || ('coordinates' in o));
}
function hasEventList(r) {
  return walk(r, o => ['events', 'filtered_events', 'items'].some(k => Array.isArray(o[k]) && o[k].every(e => isObj(e) && ('time' in e || 'timestamp' in e))));
}
function hasUnixBucket(r) {
  return walk(r, o => ['unix_bucket', 'unixBucket', 'bucket_start', 'bucket_start_unix', 'epoch', 'timestamp'].some(k => k in o && (typeof o[k] === 'number' || /^\d{9,}$/.test(String(o[k])))));
}
function hasBoolean(r) { return walk(r, o => typeof o.result === 'boolean' || typeof o.inside === 'boolean' || typeof o.overlap === 'boolean' || typeof o.contains === 'boolean'); }
function hasLabelDistance(r) {
  return walk(r, o => {
    const label = ['label', 'name', 'id', 'candidate', 'point'].some(k => typeof o[k] === 'string' && o[k].length > 0);
    const distance = ['distance', 'distance_m', 'distanceMeters', 'meters'].some(k => typeof o[k] === 'number');
    return label && distance;
  });
}
function hasTimezone(r) {
  return walk(r, o => ['timezone', 'time_zone', 'from_tz', 'to_tz', 'source_timezone', 'target_timezone'].some(k => k in o) || (typeof o.result === 'string' && /(?:UTC|Asia\/|Europe\/|America\/|[+-]\d{2}:?\d{2})/.test(o.result)));
}
function hasScalar(r) { return walk(r, o => typeof o.result === 'number' || typeof o.value === 'number' || typeof o.distance === 'number' || typeof o.area === 'number'); }
function hasArrayOrScalar(r) { return hasScalar(r) || walk(r, o => Array.isArray(o.result) || Array.isArray(o.events)); }

function stepOperator(s) { return s && (s.operator || s.name || s.op || (s.result && s.result.operator)); }
function successfulSteps(response) {
  const steps = Array.isArray(response && response.toolSteps) ? response.toolSteps : [];
  return steps.filter(s => {
    const r = s && s.result;
    return !(r && typeof r === 'object' && r.success === false) && s.status !== 'error' && s.bad !== true;
  });
}

function verify(caseId, normalizedModelResponse) {
  const id = String(caseId || '');
  const spec = REQUIRED[id] || BASIC[id];
  const steps = Array.isArray(normalizedModelResponse && normalizedModelResponse.toolSteps)
    ? normalizedModelResponse.toolSteps : [];
  const expected = spec ? `${spec.operator}: ${spec.label}` : '未配置该用例的机器核验规则';
  if (!spec) return { case_id: id, operator: null, expected, actual: null, verification_status: 'manual_review_required', verification_detail: '未知用例，无法安全推断验收条件。' };
  const relevant = spec.operator === '*' ? steps : steps.filter(s => stepOperator(s) === spec.operator);
  if (!steps.length || !relevant.length) return { case_id: id, operator: spec.operator, expected, actual: [], verification_status: 'fail', verification_detail: '未调用期望算子，缺少原始 toolSteps 证据。' };
  const failed = relevant.find(s => s && ((s.result && s.result.success === false) || s.status === 'error' || s.bad === true));
  if (failed) return { case_id: id, operator: spec.operator, expected, actual: failed.result || failed, verification_status: 'fail', verification_detail: '期望算子调用失败，不能视为通过。' };
  const actual = relevant.map(s => s.result);
  const ok = relevant.some(s => spec.test(s.result));
  if (!ok) return { case_id: id, operator: spec.operator, expected, actual, verification_status: 'manual_review_required', verification_detail: `调用成功但 result 未明确包含${spec.label}证据，需人工核对。` };
  return { case_id: id, operator: spec.operator, expected, actual, verification_status: 'pass', verification_detail: `成功 toolSteps 的 result 已明确包含${spec.label}。` };
}

module.exports = { verify };
