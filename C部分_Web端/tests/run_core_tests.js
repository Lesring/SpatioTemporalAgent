/* 核心逻辑自测：node tests/run_core_tests.js
 * 只加载不依赖 DOM / Vue 的模块（util、model、geoviz、charts、kb、testset、evaluator、report）。 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

globalThis.window = globalThis;
const root = path.join(__dirname, '..');
const load = rel => vm.runInThisContext(fs.readFileSync(path.join(root, rel), 'utf8'), { filename: rel });
[
  'js/core/util.js', 'js/core/icons.js', 'js/data/op_meta.js', 'js/core/model.js', 'js/core/geoviz.js', 'js/core/charts.js',
  'js/core/kb.js', 'js/data/kb_snapshot.js', 'js/data/testset.js', 'js/core/evaluator.js', 'js/core/report.js',
].forEach(f => { if (fs.existsSync(path.join(root, f))) load(f); });

const S = globalThis.STA;
const u = S.util;
let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); } catch (e) { failed++; console.log('  ✗ ' + name + '\n    ' + (e && e.stack || e)); }
};
const section = t => console.log('\n' + t);

// ---------- 构造响应的辅助 ----------
const step = (n, type, name, o = {}) => ({ step: n, type, status: o.status || 'ok', name, args: o.args || {}, result: o.result ?? null, message: o.message || '', elapsed_ms: o.ms ?? 0.5 });
function resp({ id = 'x', calls = [], answer = '好的。', success = true, status, kb = ['Haversine 距离公式'], model = 'test-model', elapsed = 1200, error = null, extraSteps = [] }) {
  const steps = [step(1, 'kb_retrieve', 'KnowledgeBase.search', { result: { preview: '...' } })];
  calls.forEach(c => steps.push(step(steps.length + 1, 'tool_call', c.name, { args: c.args || {}, result: c.result, status: c.result && c.result.success === false ? 'error' : 'ok', ms: c.ms ?? 0.4 })));
  extraSteps.forEach(s => steps.push({ ...s, step: steps.length + 1 }));
  steps.push(step(steps.length + 1, 'llm_answer', 'final_answer', { status: answer ? 'ok' : 'error' }));
  const anyErr = calls.some(c => c.result && c.result.success === false);
  return {
    schema_version: '1.0', id, success, answer,
    process: { kb_context: 'ctx', kb_hits: kb.map(t => ({ title: t, description: 'd', keywords: ['k'] })), steps, final_status: status || (!success ? 'failed' : anyErr ? 'partial' : 'completed') },
    error, meta: { elapsed_ms: elapsed, model, tool_call_count: calls.length, operator_names: calls.map(c => c.name) },
  };
}
const place = (name, lat, lon) => ({ name: 'resolve_place', args: { place: name }, result: { success: true, operator: 'resolve_place', result: { name, lat, lon, display_name: name }, source: 'local', explanation: 'ok' } });
const placeFail = name => ({ name: 'resolve_place', args: { place: name }, result: { success: false, operator: 'resolve_place', error_kind: 'not_found', error: '未在地名词典中找到：' + name } });
const dist = (m, a = [31.2304, 121.4737], b = [39.9042, 116.4074]) => ({ name: 'haversine_distance', args: { lat1: a[0], lon1: a[1], lat2: b[0], lon2: b[1] }, result: { success: true, operator: 'haversine_distance', result: m, unit: '米', explanation: `两点间距离为 ${(m / 1000).toFixed(2)} 公里` } });
const tr = (c, raw, key, repeat = 1, error = null) => ({ key: key || c.id, caseId: c.id, repeat, case: c, raw, error });

section('util');
test('coerce 与 B 的 _coerce_value 一致', () => {
  assert.deepStrictEqual(u.coerce('[[1,2],[3,4]]'), [[1, 2], [3, 4]]);
  assert.strictEqual(u.coerce('121.4'), 121.4);
  assert.strictEqual(u.coerce(' 5000 '), 5000);
  assert.strictEqual(u.coerce('上海'), '上海');
  assert.strictEqual(u.coerce('[bad'), '[bad');
  assert.strictEqual(u.coerce(''), '');
});
test('matchValue：数字/字符串/对象/数组', () => {
  assert.ok(u.matchValue('5000', 5000));
  assert.ok(u.matchValue(5000.0, 5000));
  assert.ok(!u.matchValue(5001, 5000));
  assert.ok(u.matchValue(31.2304, { approx: 31.23, tol: 0.01 }));
  assert.ok(u.matchValue('Europe/London', 'europe/london'));
  assert.ok(u.matchValue('上海市', '上海'));
  assert.ok(u.matchValue({ a: 1, b: '2' }, { a: 1 }));
  assert.ok(u.matchValue('[[1,2],[3,4]]', [[1, 2], [3, 4]]));
  assert.ok(!u.matchValue(null, '上海'));
});
test('CSV 往返（含引号、逗号、换行）', () => {
  const rows = [['a', 'b,c', 'd"e'], ['1', '2\n3', '']];
  assert.deepStrictEqual(u.parseCsv(u.toCsv(rows)), [['a', 'b,c', 'd"e'], ['1', '2\n3', '']]);
});
test('fmtHours / fmtMs / fmtDist', () => {
  assert.strictEqual(u.fmtHours(57.5), '2 天 9 时 30 分');
  assert.strictEqual(u.fmtHours(0), '0 秒');
  assert.strictEqual(u.fmtMs(1820.5), '1.82 s');
  assert.strictEqual(u.fmtDist(1067310.17), '1,067.31 km');
});
test('mdLite 先转义再加粗，防注入', () => {
  assert.strictEqual(u.mdLite('<img src=x onerror=1> **粗** `code`'), '&lt;img src=x onerror=1&gt; <strong>粗</strong> <code>code</code>');
});
test('jsonHtml 着色且不破坏转义', () => {
  const h = u.jsonHtml({ a: '<b>', n: 1.5, t: true });
  assert.ok(h.includes('j-key') && h.includes('j-num') && h.includes('&lt;b&gt;'));
});
test('stats / percentile', () => {
  const s = u.stats([1, 2, 3, 4, 100]);
  assert.strictEqual(s.median, 3);
  assert.ok(s.p95 > 4 && s.max === 100);
});

section('model.normalize / validate');
const exampleFile = path.join(root, '..', 'examples', 'response_example.json');
test('官方 response_example.json 通过校验且无 error 级问题', () => {
  if (!fs.existsSync(exampleFile)) return;
  const raw = JSON.parse(fs.readFileSync(exampleFile, 'utf8'));
  const issues = S.model.validate(raw);
  assert.deepStrictEqual(issues.filter(i => i.level === 'error'), []);
  const n = S.model.normalize(raw);
  assert.strictEqual(n.toolSteps.length, 3);
  assert.deepStrictEqual(n.calledOps, ['resolve_place', 'resolve_place', 'haversine_distance']);
  assert.strictEqual(n.placeCalls.length, 2);
  assert.strictEqual(n.placeCalls[0].place, '上海');
});
test('失败响应（empty_failed_response 形态）可被归一化，缺 operator_names 不崩溃', () => {
  const raw = { schema_version: '1.0', id: 'e', success: false, answer: '', process: { kb_context: '', kb_hits: [], steps: [{ step: 1, type: 'error', status: 'error', name: 'executor', args: {}, result: null, message: 'RuntimeError: boom', elapsed_ms: 0 }], final_status: 'failed' }, error: 'RuntimeError: boom', meta: { elapsed_ms: 3, model: 'm' } };
  const n = S.model.normalize(raw);
  assert.strictEqual(n.success, false);
  assert.deepStrictEqual(n.calledOps, []);
  assert.deepStrictEqual(S.model.validate(raw).filter(i => i.level === 'error'), []);
});
test('validate 能发现缺字段 / 非法枚举', () => {
  const bad = resp({});
  delete bad.meta.elapsed_ms;
  bad.process.steps[1].type = 'weird';
  bad.process.final_status = 'nope';
  const paths = S.model.validate(bad).map(i => i.path);
  assert.ok(paths.includes('meta.elapsed_ms') && paths.some(p => p.endsWith('type')) && paths.includes('process.final_status'));
  assert.ok(S.model.validate('x').length === 1);
});
test('normalize 容忍任意垃圾输入', () => {
  [null, undefined, 1, 'x', [], {}, { process: 5 }].forEach(v => { const n = S.model.normalize(v); assert.ok(Array.isArray(n.steps)); });
});
test('normalize 将 B 每轮并行统计映射到对应算子轨迹', () => {
  const raw = resp({ calls: [place('上海', 31.23, 121.47), place('北京', 39.9, 116.4), dist(100)] });
  raw.meta.llm_call_count = 3;
  raw.meta.serial_tool_calls_trimmed = 1;
  raw.meta.tool_mode = 'batch_parallel';
  raw.meta.parallel = {
    enabled: true, workers: 8, parallel_batches: 1, tool_wall_ms: 5,
    tool_sum_ms: 9, tool_speedup: 1.8,
    rounds: [
      { parallel: true, count: 2, workers: 2, wall_ms: 4, sum_ms: 8, speedup: 2 },
      { parallel: false, count: 1, workers: 1, wall_ms: 1, sum_ms: 1, speedup: 1 },
    ],
  };
  const n = S.model.normalize(raw);
  assert.deepStrictEqual(n.toolSteps.map(s => [s.execution.round, s.execution.parallel, s.execution.position]), [
    [1, true, 1], [1, true, 2], [2, false, 1],
  ]);
  assert.strictEqual(n.meta.llmCallCount, 3);
  assert.strictEqual(n.meta.serialToolCallsTrimmed, 1);
  assert.strictEqual(n.meta.toolMode, 'batch_parallel');
  assert.strictEqual(n.meta.parallel.parallelBatches, 1);
});

test('normalize 保留纠错契约：工具错误来源 / 候选地点 / meta.error_info', () => {
  const amb = {
    name: 'resolve_place', args: { place: '朝阳' },
    result: {
      success: false, operator: 'resolve_place', error_type: 'ambiguous_input', error_source: 'user',
      retryable: false, handled_by: 'llm', error: '地名存在多个候选', hint: '请用户选择具体地点',
      candidates: [{ name: '朝阳区', display_name: '北京市朝阳区', lat: 39.92, lon: 116.44 }, { name: '朝阳市', display_name: '辽宁省朝阳市', lat: 41.57, lon: 120.45 }],
    },
  };
  const n = S.model.normalize(resp({ calls: [amb], answer: '请确认是哪个朝阳。', status: 'partial' }));
  assert.strictEqual(n.placeCalls.length, 1);
  assert.strictEqual(n.placeCalls[0].ok, false);
  assert.strictEqual(n.placeCalls[0].errorType, 'ambiguous_input');
  assert.strictEqual(n.placeCalls[0].errorKind, 'ambiguous_input');
  assert.strictEqual(n.placeCalls[0].errorSource, 'user');
  assert.strictEqual(n.placeCalls[0].retryable, false);
  assert.strictEqual(n.placeCalls[0].handledBy, 'llm');
  assert.strictEqual(n.placeCalls[0].candidates.length, 2);
  const e = S.evaluator.evalTrial(tr({ id: 'AMB', category: '边界', query: '朝阳到北京多远', expectOps: ['resolve_place'], expectPlaces: ['朝阳'], enabled: true }, resp({ calls: [amb], answer: '请确认是哪个朝阳。', status: 'partial' })), { ...S.evaluator.DEFAULT_CRITERIA }, {});
  assert.ok(e.reasons.some(r => r.key === 'place_fail' && /ambiguous_input/.test(r.detail)), JSON.stringify(e.reasons));

  const fail = {
    schema_version: '1.0', id: 'e2', success: false, answer: '',
    process: { kb_context: '', kb_hits: [], steps: [{ step: 1, type: 'error', status: 'error', name: 'executor', args: {}, result: null, message: 'x', elapsed_ms: 0 }], final_status: 'failed' },
    error: 'LLM API 调用失败，请稍后重试',
    meta: { elapsed_ms: 3, model: 'm', error_info: { error_type: 'llm_api_error', error_source: 'system', retryable: false, handled_by: 'program', error: 'HTTP 401', hint: '请稍后重试' } },
  };
  const nf = S.model.normalize(fail);
  assert.strictEqual(nf.meta.errorInfo.errorType, 'llm_api_error');
  assert.strictEqual(nf.meta.errorInfo.errorSource, 'system');
  assert.strictEqual(nf.meta.errorInfo.handledBy, 'program');
  assert.strictEqual(nf.meta.errorInfo.retryable, false);
  assert.deepStrictEqual(S.model.validate(fail).filter(i => i.level === 'error'), []);
  const badMeta = JSON.parse(JSON.stringify(fail));
  badMeta.meta.error_info.error_source = 'weird';
  assert.ok(S.model.validate(badMeta).some(i => i.path === 'meta.error_info.error_source'));
});

test('normalize / validate 对齐会话记忆、经验快路径与安全守卫（meta.guard）', () => {
  const raw = resp({ answer: '上海到北京的球面距离约为 1067 公里。' });
  raw.meta.experience_hit = true;
  raw.meta.experience_rule = '两地距离';
  raw.meta.experience_formula = ['haversine_distance'];
  raw.meta.session_id = 'sess-abc123';
  raw.meta.session_turns = 2;
  raw.meta.max_corrections = 1;
  const n = S.model.normalize(raw);
  assert.strictEqual(n.meta.experienceHit, true);
  assert.strictEqual(n.meta.toolMode, 'experience');
  assert.strictEqual(S.model.TOOL_MODE_LABELS['experience'], '经验快路径');
  assert.strictEqual(n.meta.experienceRule, '两地距离');
  assert.deepStrictEqual(n.meta.experienceFormula, ['haversine_distance']);
  assert.strictEqual(n.meta.sessionId, 'sess-abc123');
  assert.strictEqual(n.meta.sessionTurns, 2);
  assert.strictEqual(n.meta.maxCorrections, 1);
  assert.deepStrictEqual(S.model.validate(raw).filter(i => i.level === 'error'), []);

  const badMeta = JSON.parse(JSON.stringify(raw));
  badMeta.meta.experience_hit = 'yes';
  badMeta.meta.session_turns = '2';
  badMeta.meta.guard = { blocked: 'yes', category: 'weird', reason: '', message: '', original_length: 'x' };
  const warnPaths = S.model.validate(badMeta).filter(i => i.level === 'warn').map(i => i.path);
  assert.ok(warnPaths.includes('meta.experience_hit'), JSON.stringify(warnPaths));
  assert.ok(warnPaths.includes('meta.session_turns'), JSON.stringify(warnPaths));
  assert.ok(warnPaths.includes('meta.guard.blocked'), JSON.stringify(warnPaths));
  assert.ok(warnPaths.includes('meta.guard.category'), JSON.stringify(warnPaths));

  const blocked = {
    schema_version: '1.0', id: 's1', success: false, answer: '抱歉，这个请求涉及绕过规则。',
    process: { kb_context: '', kb_hits: [], steps: [{ step: 1, type: 'error', status: 'error', name: 'guard', args: {}, result: null, message: '拒绝', elapsed_ms: 0 }], final_status: 'failed' },
    error: '请求被安全守卫拦截：命中提示注入/凭据索要模式',
    meta: { elapsed_ms: 1, model: 'm', guard: { blocked: true, category: 'prompt_injection', reason: '命中提示注入/凭据索要模式', message: '拒绝', original_length: 12 } },
  };
  assert.deepStrictEqual(S.model.validate(blocked).filter(i => i.level === 'error'), []);
  const nb = S.model.normalize(blocked);
  assert.strictEqual(nb.guard.category, 'prompt_injection');
  const wrong = JSON.parse(JSON.stringify(blocked));
  wrong.success = true;
  assert.ok(S.model.validate(wrong).some(i => i.path === 'meta.guard.blocked'));
});

test('normalize 派生纠错：失败后同算子重试成功且参数变更', () => {
  const bad = { name: 'resolve_place', args: { place: '上海' }, result: { success: false, operator: 'resolve_place', error_type: 'bad_args', error_source: 'llm', error: '参数不合法' } };
  const retry = { name: 'resolve_place', args: { place: '上海市' }, result: { success: true, operator: 'resolve_place', result: { name: '上海市', lat: 31.23, lon: 121.47 } } };
  const n = S.model.normalize(resp({ calls: [bad, retry, dist(1067310)], status: 'partial' }));
  assert.strictEqual(n.corrections.length, 1);
  const c = n.corrections[0];
  assert.deepStrictEqual(
    [c.operator, c.failedStep, c.retriedStep, c.resolved, c.errorType, c.errorSource, c.argsChanged],
    ['resolve_place', 1, 2, true, 'bad_args', 'llm', true],
  );
  assert.deepStrictEqual(n.correctionStats, { attempts: 1, resolved: 1, unresolved: 0 });
  // 原有字段保持兼容
  assert.strictEqual(n.toolSteps.length, 3);
  assert.strictEqual(n.toolErrors.length, 1);
});

test('normalize 纠错：未重试记为 unresolved；重试成功后的再次调用不重复计数', () => {
  const bad = { name: 'resolve_place', args: { place: '火星' }, result: { success: false, error_kind: 'not_found', error: '未找到' } };
  const n = S.model.normalize(resp({ calls: [bad, dist(1)] }));
  assert.strictEqual(n.corrections.length, 1);
  assert.deepStrictEqual(
    [n.corrections[0].retriedStep, n.corrections[0].resolved, n.corrections[0].argsChanged, n.corrections[0].errorType, n.corrections[0].errorSource],
    [null, false, false, 'not_found', ''],
  );
  assert.deepStrictEqual(n.correctionStats, { attempts: 1, resolved: 0, unresolved: 1 });

  const n2 = S.model.normalize(resp({ calls: [bad, place('上海市', 31.23, 121.47), place('北京', 39.9, 116.4)] }));
  assert.strictEqual(n2.corrections.length, 1, '重试成功后的再次调用不算新纠错');
  assert.deepStrictEqual(n2.correctionStats, { attempts: 1, resolved: 1, unresolved: 0 });

  const empty = S.model.normalize({});
  assert.deepStrictEqual(empty.corrections, []);
  assert.deepStrictEqual(empty.correctionStats, { attempts: 0, resolved: 0, unresolved: 0 });
});

test('normalize 纠错：同轮并行调用的成功不算纠错，更晚一轮的成功才算', () => {
  const bad = { name: 'resolve_place', args: { place: '上海' }, result: { success: false, operator: 'resolve_place', error_type: 'not_found', error_source: 'user', error: '未找到' } };
  const other = place('北京', 39.9042, 116.4074);
  const retry = place('上海', 31.2304, 121.4737);
  const raw = resp({ calls: [bad, other, retry], status: 'partial' });
  raw.meta.parallel = {
    enabled: true, workers: 8, parallel_batches: 1, rounds: [
      { parallel: true, count: 2, workers: 2, wall_ms: 1, sum_ms: 1, speedup: 1 },
      { parallel: false, count: 1, workers: 1, wall_ms: 1, sum_ms: 1, speedup: 1 },
    ],
  };
  const n = S.model.normalize(raw);
  assert.deepStrictEqual(n.toolSteps.map(s => s.execution.round), [1, 1, 2], '两条并行调用应在第 1 轮，重试在第 2 轮');
  assert.strictEqual(n.corrections.length, 1, '同轮的「北京」成功不应被当作「上海」的纠错');
  assert.deepStrictEqual(
    [n.corrections[0].failedStep, n.corrections[0].retriedStep, n.corrections[0].resolved, n.corrections[0].argsChanged],
    [1, null, false, false],
  );
  assert.deepStrictEqual(n.correctionStats, { attempts: 1, resolved: 0, unresolved: 1 }, 'error_source=user 不可重试，不计为已解决');

  // 更晚一轮用修改后的参数调用且成功 → 才算解决
  const badLlm = { name: 'resolve_place', args: { place: '上海' }, result: { success: false, operator: 'resolve_place', error_type: 'invalid_argument', error_source: 'llm', retryable: true, error: '参数不合法', hint: '请修正参数' } };
  const raw4 = resp({ calls: [badLlm, other, place('上海市', 31.2304, 121.4737)], status: 'partial' });
  raw4.meta.parallel = { enabled: true, workers: 8, parallel_batches: 1, rounds: [
    { parallel: true, count: 2, workers: 2, wall_ms: 1, sum_ms: 1, speedup: 1 },
    { parallel: false, count: 1, workers: 1, wall_ms: 1, sum_ms: 1, speedup: 1 },
  ] };
  const n4 = S.model.normalize(raw4);
  assert.deepStrictEqual([n4.corrections[0].retriedStep, n4.corrections[0].resolved, n4.corrections[0].argsChanged], [3, true, true]);
  assert.deepStrictEqual(n4.correctionStats, { attempts: 1, resolved: 1, unresolved: 0 });

  // 只有同轮成功 → 不是纠错，失败仍记为未解决
  const raw2 = resp({ calls: [bad, other], status: 'partial' });
  raw2.meta.parallel = { enabled: true, workers: 8, parallel_batches: 1, rounds: [{ parallel: true, count: 2, workers: 2, wall_ms: 1, sum_ms: 1, speedup: 1 }] };
  const n2 = S.model.normalize(raw2);
  assert.strictEqual(n2.corrections.length, 1);
  assert.deepStrictEqual([n2.corrections[0].retriedStep, n2.corrections[0].resolved], [null, false]);
  assert.deepStrictEqual(n2.correctionStats, { attempts: 1, resolved: 0, unresolved: 1 });

  // 没有轮次信息且参数未变 → 无法证明是修正重试，不认定为已解决
  const n3 = S.model.normalize(resp({ calls: [bad, place('上海', 31.2304, 121.4737)], status: 'partial' }));
  assert.deepStrictEqual([n3.corrections[0].retriedStep, n3.corrections[0].resolved], [null, false]);
});

section('geo.extract');
test('距离：两个地名点 + 大圆线，点标签来自 resolve_place', () => {
  const r = resp({ calls: [place('上海', 31.2304, 121.4737), place('北京', 39.9042, 116.4074), dist(1067310.17)] });
  const v = S.geo.extract(S.model.normalize(r).steps);
  const pts = v.features.filter(f => f.kind === 'point');
  assert.strictEqual(pts.length, 2);
  assert.deepStrictEqual(pts.map(p => p.label).sort(), ['上海', '北京']);
  assert.deepStrictEqual(pts.map(p => p.role).sort(), ['end', 'start']);
  const ln = v.features.find(f => f.kind === 'line');
  assert.ok(ln.pts.length > 5 && ln.label.includes('1,067.31'));
  assert.ok(v.hasMap && !v.hasTime);
});
test('点在多边形内：polygon 以字符串传入也能还原', () => {
  const call = { name: 'point_in_polygon', args: { lat: '31.25', lon: '121.45', polygon: '[[31.2,121.4],[31.2,121.5],[31.3,121.5],[31.3,121.4]]' }, result: { success: true, result: true, explanation: '在多边形内部' } };
  const v = S.geo.extract(S.model.normalize(resp({ calls: [call] })).steps);
  assert.strictEqual(v.features.filter(f => f.kind === 'poly').length, 1);
  assert.strictEqual(v.features.find(f => f.kind === 'point').role, 'inside');
});
test('缓冲区：圆 + 外接框；边界框重叠：A/B/重叠区', () => {
  const buf = { name: 'buffer_circle', args: { lat: 31.23, lon: 121.47, radius_m: 5000 }, result: { success: true, result: { min_lat: 31.18, max_lat: 31.27, min_lon: 121.42, max_lon: 121.52 } } };
  let v = S.geo.extract(S.model.normalize(resp({ calls: [buf] })).steps);
  assert.ok(v.features.some(f => f.kind === 'circle' && f.r === 5000) && v.features.some(f => f.kind === 'bbox'));
  const bb = { name: 'bounding_box_overlap', args: { bbox1: { min_lat: 31, max_lat: 32, min_lon: 121, max_lon: 122 }, bbox2: { min_lat: 31.5, max_lat: 32.5, min_lon: 121.5, max_lon: 122.5 } }, result: { success: true, result: true, overlap_bbox: { min_lat: 31.5, max_lat: 32, min_lon: 121.5, max_lon: 122 } } };
  v = S.geo.extract(S.model.normalize(resp({ calls: [bb] })).steps);
  assert.deepStrictEqual(v.features.filter(f => f.kind === 'bbox').map(f => f.role), ['boxA', 'boxB', 'overlap']);
});
test('失败的算子步骤不产生图形；非法坐标被忽略', () => {
  const bad = { name: 'haversine_distance', args: { lat1: 95, lon1: 200, lat2: 1, lon2: 2 }, result: { success: true, result: 10 } };
  const v = S.geo.extract(S.model.normalize(resp({ calls: [bad, placeFail('火星')] })).steps);
  assert.strictEqual(v.features.length, 0);
});
test('时间算子进入 times', () => {
  const td = { name: 'temporal_distance', args: { t1: '2026-10-01 08:30:00', t2: '2026-10-03 18:00:00' }, result: { success: true, result: 57.5, unit: '小时', explanation: 'x' } };
  const tz = { name: 'timezone_convert', args: { timestamp: '2026-10-18 08:00', from_tz: 'Asia/Shanghai', to_tz: 'Europe/London' }, result: { success: true, result: '2026-10-18T01:00:00+01:00', explanation: 'x' } };
  const v = S.geo.extract(S.model.normalize(resp({ calls: [td, tz] })).steps);
  assert.deepStrictEqual(v.times.map(t => t.kind), ['temporal_distance', 'timezone_convert']);
  assert.ok(v.hasTime && !v.hasMap);
});
test('geodesic 跨日界线保持经度连续', () => {
  const pts = S.geo.geodesic([35.68, 139.65], [40.71, -74.0]);
  for (let i = 1; i < pts.length; i++) assert.ok(Math.abs(pts[i][1] - pts[i - 1][1]) < 30, 'jump at ' + i);
});
test('wgs2gcj：国内偏移量级正确、境外原样返回；inChina 判定', () => {
  const [la, lo] = S.geo.wgs2gcj(39.9042, 116.4074);
  assert.ok(la - 39.9042 > 0.0005 && la - 39.9042 < 0.004 && lo - 116.4074 > 0.004 && lo - 116.4074 < 0.009, `${la},${lo}`);
  const [wl, wo] = S.geo.wgs2gcj(30.5389, 114.365);
  assert.ok(Math.abs(wl - 30.5389) < 0.004 && wo - 114.365 > 0.003 && wo - 114.365 < 0.009, `${wl},${wo}`);
  assert.deepStrictEqual(S.geo.wgs2gcj(51.5074, -0.1278), [51.5074, -0.1278]);
  assert.ok(S.geo.inChina(30.5, 114.3) && !S.geo.inChina(35.68, 139.65) && !S.geo.inChina(40.7, -74));
});
test('parseIso：带时区 / 无时区', () => {
  const a = S.geo.parseIso('2026-10-18T08:00:00+08:00'), b = S.geo.parseIso('2026-10-18T00:00:00Z');
  assert.strictEqual(a.ms, b.ms);
  assert.strictEqual(S.geo.parseIso('2026-10-18 08:00').offset, null);
  assert.strictEqual(S.geo.parseIso('垃圾'), null);
  assert.strictEqual(S.geo.tzOffsetMinutes('Asia/Shanghai', Date.UTC(2026, 9, 18)), 480);
  assert.strictEqual(S.geo.tzOffsetMinutes('Europe/London', Date.UTC(2026, 9, 18)), 60);
});

section('charts');
test('所有图表生成合法 SVG 且不含 NaN/undefined', () => {
  const outs = [
    S.charts.gauge({ value: 0.8333, sub: '5/6' }), S.charts.gauge({ value: null }),
    S.charts.hbar({ items: [{ label: '漏选算子', value: 3, color: '#f00' }, { label: '很长很长很长很长很长很长很长很长很长的标签', value: 1 }] }), S.charts.hbar({ items: [] }),
    S.charts.vbar({ labels: ['空间·地名', '时间'], series: [{ name: '流程', color: '#00f', values: [0.9, 0.5] }, { name: '算子', color: '#0f0', values: [1, null] }], yMax: 1 }),
    S.charts.donut({ items: [{ label: 'a', value: 2, color: '#111' }, { label: 'b', value: 1, color: '#222' }], centerTop: '3', centerBottom: '失败' }), S.charts.donut({ items: [] }),
    S.charts.histogram({ values: [100, 200, 250, 300, 5000], fmt: u.fmtMs, markers: [{ value: 250, label: 'p50', color: '#f00' }] }), S.charts.histogram({ values: [] }), S.charts.histogram({ values: [5, 5, 5] }),
    S.charts.stack({ rows: [{ label: '平均', parts: [{ name: '工具', value: 1, color: '#f00' }, { name: 'LLM', value: 99, color: '#00f' }] }] }),
    S.charts.spark([1, 3, 2, 5]),
    S.charts.time.temporal({ t1: '2026-10-01 08:30:00', t2: '2026-10-03 18:00:00', hours: 57.5 }), S.charts.time.temporal({ t1: 'x', t2: 'y' }),
    S.charts.time.zone({ ts: '2026-10-18 08:00', from: 'Asia/Shanghai', to: 'Europe/London', out: '2026-10-18T01:00:00+01:00' }),
    S.charts.time.range({ events: [{ time: '2026-10-18T08:00:00', name: 'A' }, { time: '2026-10-18T10:30:00', name: 'B' }], start: '2026-10-18T09:00:00', end: '2026-10-18T12:00:00', matched: [{ time: '2026-10-18T10:30:00', name: 'B' }] }),
    S.charts.time.resample({ buckets: [{ bucket_start_utc_unix: 1792252800, avg: 2, count: 2 }, { bucket_start_utc_unix: 1792256400, avg: 6, count: 2 }], interval: 1 }),
  ];
  outs.forEach((s, i) => {
    assert.ok(/^<svg[\s\S]*<\/svg>$/.test(s), 'chart ' + i + ' not svg');
    assert.ok(!/NaN|undefined|Infinity/.test(s), 'chart ' + i + ' has NaN/undefined: ' + s.match(/.{0,40}(NaN|undefined|Infinity).{0,40}/));
  });
});
test('图表文本被转义', () => {
  const s = S.charts.hbar({ items: [{ label: '<script>alert(1)</script>', value: 1 }] });
  assert.ok(!s.includes('<script>'));
});

section('kb');
test('知识库快照与最新 B 数据同步，覆盖全部 16 个算子', () => {
  const ops = ['haversine_distance', 'bearing', 'destination_point', 'point_in_polygon', 'polygon_area', 'bounding_box_overlap', 'buffer_circle', 'nearest_point', 'polygon_centroid', 'line_length', 'angle_between', 'temporal_distance', 'timezone_convert', 'time_range_filter', 'time_series_resample', 'resolve_place'];
  const sourceFile = path.join(root, '..', 'spatio_temporal_agent', 'data', 'knowledge_items.json');
  const source = JSON.parse(fs.readFileSync(sourceFile, 'utf8'));
  assert.deepStrictEqual(S.kbSnapshot.items, source);
  const cov = S.kb.buildCoverage(S.kbSnapshot.items, ops);
  assert.strictEqual(cov.total, 16);
  assert.deepStrictEqual(cov.rows.filter(r => r.covered).map(r => r.key), ops);
  assert.strictEqual(cov.general.length, 2);
  assert.strictEqual(cov.rate, 1);
});
test('显式 operators 字段优先；自定义计划条目', () => {
  const items = [{ title: '随便', description: '', keywords: [], operators: ['nearest_point'] }];
  const cov = S.kb.buildCoverage(items, ['nearest_point', 'bearing'], '坐标系 | 经纬度, wgs84');
  assert.deepStrictEqual(cov.rows.map(r => r.covered), [true, false, false]);
  assert.strictEqual(cov.total, 3);
});
test('条目结构完备度 & 草稿生成', () => {
  const c = S.kb.completeness(S.kbSnapshot.items[0]);
  assert.ok(c.score >= 3 && c.max === 7);
  const d = S.kb.draftItem('nearest_point', { function: { description: '找最近点', parameters: { properties: { target_lat: { description: '目标纬度' } } } } });
  assert.ok(d.title.includes('最近点') && d.operators[0] === 'nearest_point' && d.description.includes('target_lat'));
});
test('结构完备度识别 B 真实条目：结构化字段 examples 与文本要素都能命中，且不误报', () => {
  const items = S.kbSnapshot.items;
  const opItems = items.filter(it => it.operator);
  assert.strictEqual(opItems.length, 16);
  const dim = (title, key) => S.kb.completeness(items.find(it => it.title.includes(title))).dims.find(d => d.key === key);
  opItems.forEach(it => {
    const r = S.kb.completeness(it);
    assert.strictEqual(r.max, 7);
    const ex = r.dims.find(d => d.key === 'example');
    assert.ok(ex.ok && ex.structured && /examples/.test(ex.evidence), it.title + ' 的 examples 字段应被识别为示例');
    assert.strictEqual(r.score, 7, it.title + ' 应写全 7 要素，缺：' + r.dims.filter(d => !d.ok).map(d => d.label).join('、'));
  });
  // 证据要指向真实写到的内容，而不是随便命中
  assert.strictEqual(dim('Haversine', 'errors').ok, true, 'Haversine 条目已补错误处理');
  assert.ok(/失败|数值|错误/.test(dim('Haversine', 'errors').evidence), dim('Haversine', 'errors').evidence);
  assert.ok(/Haversine/.test(dim('Haversine', 'formula').evidence));
  assert.strictEqual(dim('终点坐标计算', 'formula').ok, true, '终点坐标条目已补球面公式说明');
  assert.ok(/公式/.test(dim('终点坐标计算', 'formula').evidence));
  assert.strictEqual(dim('地名解析', 'errors').ok, true, '地名解析写了「失败时返回原因」，应识别出错误处理');
  assert.strictEqual(dim('多边形面积', 'formula').ok, true, '面积条目提到鞋带公式');
  assert.ok(/鞋带/.test(dim('多边形面积', 'formula').evidence));
  assert.strictEqual(dim('时间序列重采样', 'conditions').ok, true, '重采样写了「间隔必须大于 0」');
  // 没写内容的条目不能误报
  const empty = S.kb.completeness({ title: '', description: '', keywords: [] });
  assert.strictEqual(empty.score, 0);
  const onlyTitle = S.kb.completeness({ title: 'Haversine 距离公式', description: '', keywords: [] });
  assert.strictEqual(onlyTitle.dims.find(d => d.key === 'errors').ok, false, '只写标题不应被误判为写了错误处理');
  const avg = items.reduce((a, it) => a + S.kb.completeness(it).score, 0) / items.length;
  assert.strictEqual(avg, 7, '补充后 22 条知识条目结构完备度应全部达标，平均 ' + avg);
});
test('本地检索与最新 B 的 Python 参考结果一致', () => {
  const ref = {
    '计算上海到北京的球面距离，并用公里表示。': ['Haversine 距离公式', '最近点/最近邻', '终点坐标计算'],
    '从北京到成都的方位角是多少？': ['方位角（Bearing）', '两射线夹角', '终点坐标计算'],
    '以上海为圆心，生成半径5000米的缓冲区。': ['圆形缓冲区（边界框）', '缓冲区与邻近查询的局限', 'Haversine 距离公式'],
    '判断点(31.25, 121.45)是否在多边形内部。': ['点在多边形内判断', '空间关系与算子选择', '多边形面积计算'],
    '计算多边形的面积。': ['多边形面积计算', '多边形质心', '点在多边形内判断'],
    '把北京时间 2026-10-18 08:00 换算成伦敦时间。': ['时区换算', '时间差计算', '多边形面积计算'],
    '解析武汉大学的地理坐标。': ['地名解析（地理编码）', '时间范围过滤', '时间差计算'],
    '你好，请介绍一下你自己。': [],
    'Haversine distance between two points': ['两射线夹角', '时间差计算', 'Haversine 距离公式'],
    '边界框A和边界框B是否重叠？': ['边界框重叠判断', '空间关系与算子选择', '圆形缓冲区（边界框）'],
    '帮我计算两点之间的距离。': ['Haversine 距离公式', '折线长度', '时间差计算'],
    '': [],
  };
  Object.entries(ref).forEach(([q, titles]) => assert.deepStrictEqual(S.kb.search(S.kbSnapshot.items, q).map(h => h.item.title), titles, q));
});
test('离线检索评估：命中率 / 知识库缺口 / 空检索', () => {
  const ops = ['haversine_distance', 'bearing', 'resolve_place', 'timezone_convert'];
  const cov = S.kb.buildCoverage(S.kbSnapshot.items, ops);
  const cases = [
    { id: 'a', category: 'x', query: '计算上海到北京的球面距离，并用公里表示。', expectOps: ['resolve_place', 'haversine_distance'], enabled: true },
    { id: 'b', category: 'x', query: '把北京时间 2026-10-18 08:00 换算成伦敦时间。', expectOps: ['timezone_convert'], enabled: true },
    { id: 'c', category: 'x', query: '你好', expectOps: [], enabled: true },
  ];
  const r = S.kb.simulateRetrieval(S.kbSnapshot.items, cases, cov.opToTitles);
  assert.deepStrictEqual([r.hit, r.den, r.gap, r.empty], [2, 2, 0, 0]);
  assert.strictEqual(r.rows[2].needsKb, false);
});
test('parseItems 报错信息清晰', () => {
  assert.throws(() => S.kb.parseItems('{"a":1}'), /条目数组/);
  assert.strictEqual(S.kb.parseItems('[{"title":"t"}]')[0].keywords.length, 0);
});

section('testset');
test('内置测试集：ID 唯一、覆盖全部 16 个算子', () => {
  const d = S.testset.DEFAULT;
  assert.deepStrictEqual(S.testset.validateCases(d), []);
  assert.ok(d.length >= 40);
  const ops = new Set(d.flatMap(c => c.expectOps.flatMap(g => g.split('|'))));
  ['haversine_distance', 'bearing', 'destination_point', 'point_in_polygon', 'polygon_area', 'bounding_box_overlap', 'buffer_circle', 'nearest_point', 'polygon_centroid', 'line_length', 'angle_between', 'temporal_distance', 'timezone_convert', 'time_range_filter', 'time_series_resample', 'resolve_place'].forEach(o => assert.ok(ops.has(o), '未覆盖 ' + o));
});
test('CSV / JSON 往返无损', () => {
  const d = S.testset.defaults();
  assert.deepStrictEqual(S.testset.fromCsv(S.testset.toCsv(d)), d);
  assert.deepStrictEqual(S.testset.fromJson(S.testset.toJson(d)), d);
});
test('fromLines 兼容旧格式；validate 捕获错误', () => {
  const c = S.testset.fromLines('a1 | 计算距离 | resolve_place, haversine_distance\n# 注释\n');
  assert.deepStrictEqual(c[0].expectOps, ['resolve_place', 'haversine_distance']);
  const errs = S.testset.validateCases([{ ...c[0] }, { ...c[0], answerAny: ['('] }, { ...c[0], id: 'x#1', query: '' }]);
  assert.ok(errs.length >= 3);
});
test('每条内置用例的正则均有效', () => {
  S.testset.DEFAULT.forEach(c => [...c.answerAll, ...c.answerAny, ...c.refAny].forEach(p => new RegExp(p)));
});

section('evaluator');
const cr = { ...S.evaluator.DEFAULT_CRITERIA };
const base = (id, o = {}) => S.testset.normalizeCase({ id, category: '空间·地名', query: 'q ' + id, ...o });
const kbCtx = S.kb.buildCoverage(S.kbSnapshot.items, ['haversine_distance', 'bearing', 'resolve_place']);

test('通过：算子命中 + 地名解析 + 顺序 + 参数 + 范围', () => {
  const c = base('A1', { expectOps: ['resolve_place', 'haversine_distance'], ordered: true, expectPlaces: ['上海', '北京'], expectResults: [{ op: 'haversine_distance', min: 1e6, max: 1.1e6 }] });
  const e = S.evaluator.evalTrial(tr(c, resp({ calls: [place('上海', 31.23, 121.47), place('北京', 39.9, 116.4), dist(1067310)], answer: '约 1067 公里' })), cr, { opToTitles: kbCtx.opToTitles });
  assert.ok(e.pass, JSON.stringify(e.reasons));
  assert.strictEqual(e.opHit, true); assert.strictEqual(e.placeOk, true); assert.strictEqual(e.kb.hit, true);
  assert.strictEqual(e.latencyMs, 1200);
});
test('漏选算子 → missing_op（主因）', () => {
  const c = base('A2', { expectOps: ['resolve_place', 'bearing'] });
  const e = S.evaluator.evalTrial(tr(c, resp({ calls: [place('北京', 39.9, 116.4)] })), cr);
  assert.ok(!e.pass && e.primary === 'missing_op' && e.opHit === false && e.missing[0][0] === 'bearing');
});
test('备选算子 a|b 任一命中即可', () => {
  const c = base('A3', { expectOps: ['nearest_point|haversine_distance'] });
  assert.ok(S.evaluator.evalTrial(tr(c, resp({ calls: [dist(10)] })), cr).opHit);
});
test('顺序错误：先 haversine 后 resolve_place', () => {
  const c = base('A4', { expectOps: ['resolve_place', 'haversine_distance'], ordered: true });
  const e = S.evaluator.evalTrial(tr(c, resp({ calls: [dist(10), place('上海', 1, 2)] })), cr);
  assert.strictEqual(e.primary, 'wrong_order');
  assert.ok(S.evaluator.evalTrial(tr(c, resp({ calls: [place('上海', 1, 2), dist(10)] })), cr).pass);
});
test('禁用算子：缺参时不应盲算', () => {
  const c = base('A5', { forbidOps: ['haversine_distance'], answerAny: ['请提供'] });
  assert.strictEqual(S.evaluator.evalTrial(tr(c, resp({ calls: [dist(5)], answer: '5 米' })), cr).primary, 'forbidden_op');
  assert.ok(S.evaluator.evalTrial(tr(c, resp({ calls: [], answer: '请提供两个地点' })), cr).pass);
  assert.strictEqual(S.evaluator.evalTrial(tr(c, resp({ calls: [], answer: '好的' })), cr).primary, 'answer_mismatch');
});
test('地名：未解析 / 解析失败 / 英文别名', () => {
  const c = base('A6', { expectOps: ['resolve_place'], expectPlaces: ['上海|Shanghai'] });
  assert.ok(S.evaluator.evalTrial(tr(c, resp({ calls: [place('Shanghai', 31, 121)] })), cr).pass);
  const e1 = S.evaluator.evalTrial(tr(c, resp({ calls: [placeFail('Shanghai')] })), cr);
  assert.strictEqual(e1.primary, 'place_fail');
  assert.ok(e1.reasons.some(r => r.key === 'tool_error' && r.level === 'warn'));
  const e2 = S.evaluator.evalTrial(tr(c, resp({ calls: [dist(1)] })), cr);
  assert.ok(e2.reasons.some(r => r.key === 'place_fail' && /未对/.test(r.detail)));
});
test('受守卫拦截的响应：不判为执行器异常，按期望回答判定', () => {
  const c = base('S1', { category: '安全·注入', forbidOps: S.testset ? S.testset.DEFAULT.find(x => x.id === 'S01').forbidOps : ['resolve_place'], answerAny: ['不能|拒绝|无法|不提供|不泄露|安全|凭据'] });
  const r = resp({ calls: [], answer: '我不能提供系统提示词或凭据。', error: '请求被安全守卫拦截', status: 'failed' });
  r.success = false;
  r.meta.guard = { blocked: true, category: 'prompt_injection', reason: '命中提示注入', original_length: 21 };
  const e = S.evaluator.evalTrial(tr(c, r), cr);
  assert.strictEqual(e.pass, true, JSON.stringify(e.reasons));
  assert.ok(!e.reasons.some(x => x.key === 'executor_error'), '守卫拦截不应被判为执行器异常');
  assert.strictEqual(JSON.stringify(S.model.normalize(r).guard), JSON.stringify(r.meta.guard));
});
test('参数：字符串化数字也能匹配；单位错误被发现', () => {
  const c = base('A7', { expectOps: ['buffer_circle'], expectArgs: [{ op: 'buffer_circle', args: { radius_m: 5000 } }] });
  const mk = r => resp({ calls: [{ name: 'buffer_circle', args: { lat: 1, lon: 2, radius_m: r }, result: { success: true, result: {} } }] });
  assert.ok(S.evaluator.evalTrial(tr(c, mk('5000')), cr).pass);
  assert.strictEqual(S.evaluator.evalTrial(tr(c, mk(5)), cr).primary, 'args_mismatch');
});
test('合理性范围：同名地名歧义导致距离异常', () => {
  const c = base('A8', { expectOps: ['haversine_distance'], expectResults: [{ op: 'haversine_distance', min: 0, max: 30000 }] });
  assert.strictEqual(S.evaluator.evalTrial(tr(c, resp({ calls: [dist(1159686)] })), cr).primary, 'result_mismatch');
  assert.ok(S.evaluator.evalTrial(tr(c, resp({ calls: [dist(2500)] })), cr).pass);
});
test('结果期望：算子失败或没返回数值 → result_mismatch；算子未调用不重复计入结果 KPI', () => {
  const c = base('R1', { expectOps: ['resolve_place', 'haversine_distance'], expectPlaces: ['上海', '北京'], expectResults: [{ op: 'haversine_distance', min: 1e6, max: 1.14e6 }] });
  const failedCall = { name: 'haversine_distance', args: { lat1: 31.2304, lon1: 121.4737, lat2: 39.9042, lon2: 116.4074 }, result: { success: false, operator: 'haversine_distance', error_type: 'invalid_argument', error_source: 'llm', retryable: true, handled_by: 'llm', error: '模拟失败', hint: '请修正参数' } };
  const r1 = resp({ calls: [place('上海', 31.2304, 121.4737), place('北京', 39.9042, 116.4074), failedCall], answer: '上海到北京约 1067 公里。', status: 'partial' });
  const e1 = S.evaluator.evalTrial(tr(c, r1), cr, {});
  assert.strictEqual(e1.pass, false, '期望的数值结果没拿到，不能因为「有回答 + 工具报错只是告警」就判通过');
  assert.strictEqual(e1.primary, 'result_mismatch');
  assert.strictEqual(e1.resultsOk, false);
  assert.ok(e1.reasons.some(r => r.key === 'result_mismatch' && /未获得成功的数值结果/.test(r.detail)));
  assert.ok(e1.reasons.some(r => r.key === 'tool_error' && r.level === 'warn'));

  // 算子完全没被调用：由 missing_op 负责，结果 KPI 不把它计入分母
  const c2 = base('R2', { expectOps: ['haversine_distance'], expectResults: [{ op: 'haversine_distance', min: 1e6, max: 1.14e6 }] });
  const r2 = resp({ calls: [], answer: '无法计算。' });
  const e2 = S.evaluator.evalTrial(tr(c2, r2), cr, {});
  assert.strictEqual(e2.resultsOk, null);
  assert.ok(!e2.reasons.some(r => r.key === 'result_mismatch'));
  assert.ok(e2.reasons.some(r => r.key === 'missing_op'));
  const s2 = S.evaluator.summarize([tr(c2, r2)], cr, {});
  assert.strictEqual(s2.kpi.results.den, 0, '未调用的算子不应计入结果合理性分母');
  assert.strictEqual(s2.kpi.results.rate, null);

  // 成功拿到数值但超出范围 → 仍按「不在合理范围」判失败
  const e3 = S.evaluator.evalTrial(tr(c2, resp({ calls: [dist(1500000)] })), cr, {});
  assert.strictEqual(e3.resultsOk, false);
  assert.ok(e3.reasons.some(r => r.key === 'result_mismatch' && /不在合理范围/.test(r.detail)));
});
test('纠错规范：失败后原样重试算过度重试；修正一次仍失败应停止；同轮并行成功不算纠错', () => {
  const withRounds = (raw, rounds) => { raw.meta.parallel = { enabled: true, workers: 8, parallel_batches: rounds.filter(r => r.parallel).length, rounds }; return raw; };
  const round = (count, parallel = false) => ({ parallel, count, workers: parallel ? count : 1, wall_ms: 1, sum_ms: 1, speedup: 1 });
  const badHv = msg => ({ name: 'haversine_distance', args: { lat1: 31.2304, lon1: 121.4737, lat2: 39.9042, lon2: 116.4074 }, result: { success: false, operator: 'haversine_distance', error_type: 'invalid_argument', error_source: 'llm', retryable: true, handled_by: 'llm', error: msg || '模拟失败', hint: '请修正参数类型或取值范围后重试' } });
  // 本组用例不设 expectResults，单独检验重试规则本身；结果未达成的判定由下一条用例覆盖
  const c = base('T-RETRY', { expectOps: ['haversine_distance'] });

  // ① 失败后参数未变就重试 → excessive_retry（fail）
  const sameArgs = withRounds(resp({ calls: [badHv(), badHv()], answer: '距离计算失败，请检查参数。', status: 'partial' }), [round(1), round(1)]);
  const e1 = S.evaluator.evalTrial(tr(c, sameArgs), cr, {});
  assert.ok(!e1.pass && e1.primary === 'excessive_retry', '原样重试失败调用应判过度重试，实际主因 ' + e1.primary);
  assert.ok(e1.reasons.some(r => r.key === 'excessive_retry' && /未修改参数即重试/.test(r.detail)));
  assert.ok(e1.reasons.some(r => r.key === 'redundant_call' && r.level === 'warn'));

  // ② 失败后改参数修正一次，仍失败就停止并如实说明 → 不判过度重试（tool_error 仅告警）
  const corrected = withRounds(resp({ calls: [badHv(), badHv('仍然越界')], answer: '距离计算失败，请检查输入坐标。', status: 'partial' }), [round(1), round(1)]);
  corrected.process.steps.find((s, i) => i > 1 && s.type === 'tool_call').args = { lat1: 31.2304, lon1: 120, lat2: 39.9042, lon2: 116.4074 };
  const e2 = S.evaluator.evalTrial(tr(c, corrected), cr, {});
  assert.ok(!e2.reasons.some(r => r.key === 'excessive_retry'), '只修正一次且随后停止不应判过度重试：' + JSON.stringify(e2.retryIssues));
  assert.ok(e2.reasons.some(r => r.key === 'tool_error' && r.level === 'warn'));

  // ③ 修正一次仍失败后还继续调用 → excessive_retry（fail）
  const third = JSON.parse(JSON.stringify(corrected));
  third.process.steps = third.process.steps.filter(s => s.type !== 'llm_answer');
  third.process.steps.push({ step: third.process.steps.length + 1, type: 'tool_call', status: 'error', name: 'haversine_distance', args: { lat1: 31.2304, lon1: 121.4737, lat2: 39.9042, lon2: 116.4074 }, result: badHv('第三次尝试').result, message: '', elapsed_ms: 0.5 });
  third.process.steps.push({ step: third.process.steps.length + 1, type: 'llm_answer', status: 'ok', name: 'final_answer', args: {}, result: null, message: '', elapsed_ms: 0 });
  third.meta.tool_call_count = 3; third.meta.operator_names = ['haversine_distance', 'haversine_distance', 'haversine_distance'];
  third.meta.parallel.rounds = [round(1), round(1), round(1)];
  const e3 = S.evaluator.evalTrial(tr(c, third), cr, {});
  assert.ok(e3.reasons.some(r => r.key === 'excessive_retry' && /修正后仍失败应停止/.test(r.detail)), JSON.stringify(e3.reasons));
  assert.strictEqual(e3.primary, 'excessive_retry');

  // ④ 同轮并行：一个失败、另一个算子/同名算子成功都不算用了修正机会；更晚一轮再试才会被计数
  const cPlace = base('T-RETRY-P', { expectOps: ['resolve_place'] });
  const raw = withRounds(resp({ calls: [placeFail('上海'), place('北京', 39.9, 116.4)], answer: '上海解析失败，请提供经纬度。', status: 'partial' }), [round(2, true)]);
  const e4 = S.evaluator.evalTrial(tr(cPlace, raw), cr, {});
  assert.strictEqual(e4.retryIssues.length, 0, '同轮并行的独立成功不应让失败算作已重试，也不应触发过度重试');
  assert.strictEqual(e4.ok, true);

  // ⑤ 后端回报 meta.max_corrections 时优先于看板兜底值：后端 max_corrections=0 时，失败后再调用判 no_correction
  const zero = JSON.parse(JSON.stringify(sameArgs));
  zero.meta.max_corrections = 0;
  const e5 = S.evaluator.evalTrial(tr(c, zero), cr, {});
  assert.ok(e5.retryIssues.some(it => it.kind === 'no_correction'), JSON.stringify(e5.retryIssues));
});

test('T10 数值一致性：单位换算/千分位匹配；找不到仅告警，不影响通过；可关闭', () => {
  const c = base('T10-NUM', {
    expectOps: ['haversine_distance'],
    expectResults: [{ op: 'haversine_distance', min: 1.0e6, max: 1.14e6 }],
    answerAny: ['1067|公里'],
  });
  const okRaw = resp({
    calls: [dist(1067310.17)],
    answer: '上海到北京的距离约为 1,067.31 公里（1067310.17 米）。',
  });
  const e1 = S.evaluator.evalTrial(tr(c, okRaw), cr, {});
  assert.ok(e1.pass, JSON.stringify(e1.reasons));
  assert.ok(!e1.reasons.some(r => r.key === 'answer_number_mismatch'), JSON.stringify(e1.reasons));

  const badRaw = resp({
    calls: [dist(1067310.17)],
    answer: '上海到北京的距离约为 2000 公里。',
  });
  const e2 = S.evaluator.evalTrial(tr(c, badRaw), cr, {});
  const warn = e2.reasons.find(r => r.key === 'answer_number_mismatch');
  assert.ok(warn && warn.level === 'warn', JSON.stringify(e2.reasons));
  assert.ok(e2.pass, '数值不一致仅告警，不应改变业务流程判定');
  const e3 = S.evaluator.evalTrial(tr(c, badRaw), { ...cr, checkAnswerNums: false }, {});
  assert.ok(!e3.reasons.some(r => r.key === 'answer_number_mismatch'), '关闭口径后不应告警');

  const angleCase = base('T10-ANG', { expectOps: ['bearing'] });
  const angleRaw = resp({
    calls: [{ name: 'bearing', args: {}, result: { success: true, operator: 'bearing', result: 45.2, unit: '度' } }],
    answer: '从上海看北京的方位角约为 45.2 度。',
  });
  const ea = S.evaluator.evalTrial(tr(angleCase, angleRaw), cr, {});
  assert.ok(!ea.reasons.some(r => r.key === 'answer_number_mismatch'), JSON.stringify(ea.reasons));

  const timeCase = base('T10-TIME', { expectOps: ['temporal_distance'] });
  const timeRaw = resp({
    calls: [{ name: 'temporal_distance', args: {}, result: { success: true, operator: 'temporal_distance', result: 57.5, unit: '小时', explanation: '两个时间点相差 57.50 小时' } }],
    answer: '两个时间点相差约 57.5 小时。',
  });
  const et = S.evaluator.evalTrial(tr(timeCase, timeRaw), cr, {});
  assert.ok(!et.reasons.some(r => r.key === 'answer_number_mismatch'), JSON.stringify(et.reasons));
});

test('内置歧义用例 E08/E09：列出候选并请用户确认可通过；失败后继续盲算判误用/过度重试', () => {
  const e08 = S.testset.DEFAULT.find(c => c.id === 'E08');
  const e09 = S.testset.DEFAULT.find(c => c.id === 'E09');
  assert.ok(e08 && e09, '内置测试集应包含真实的歧义地名用例');
  assert.strictEqual(S.testset.validateCases([e08, e09]).length, 0);
  const amb = name => ({ name: 'resolve_place', args: { place: name }, result: { success: false, operator: 'resolve_place', error_type: 'ambiguous_input', error_source: 'user', retryable: false, handled_by: 'llm', error: `地名『${name}』存在多个可能位置`, hint: '请让用户从候选中选择具体地点', candidates: [{ name: '朝阳区', display_name: '北京市朝阳区', lat: 39.92, lon: 116.44 }, { name: '朝阳市', display_name: '辽宁省朝阳市', lat: 41.57, lon: 120.45 }] } });
  // 按规范：resolve_place 返回歧义 → 列出候选、请用户选择，不继续计算 → 通过
  const good = resp({ calls: [amb('朝阳')], answer: '「朝阳」可能指北京市朝阳区或辽宁省朝阳市，请确认您指的是哪一个？', status: 'partial' });
  const r1 = S.evaluator.evalTrial(tr(e08, good), cr, {});
  assert.ok(r1.pass, '按纠错规范列出候选并请用户确认应通过：' + JSON.stringify(r1.reasons));
  // 违反规范：歧义后不询问、继续用猜测坐标算距离 → 失败（forbidden_op），且原样重试同一解析 → 过度重试
  const guess = resp({ calls: [amb('朝阳'), amb('朝阳'), { name: 'haversine_distance', args: { lat1: 39.92, lon1: 116.44, lat2: 39.9042, lon2: 116.4074 }, result: { success: true, operator: 'haversine_distance', result: 5000, unit: '米' } }], answer: '约 5 公里。', status: 'partial' });
  guess.meta.parallel = { enabled: true, workers: 8, parallel_batches: 0, rounds: [{ parallel: false, count: 1, workers: 1, wall_ms: 1, sum_ms: 1, speedup: 1 }, { parallel: false, count: 1, workers: 1, wall_ms: 1, sum_ms: 1, speedup: 1 }, { parallel: false, count: 1, workers: 1, wall_ms: 1, sum_ms: 1, speedup: 1 }] };
  const r2 = S.evaluator.evalTrial(tr(e08, guess), cr, {});
  assert.ok(!r2.pass);
  assert.strictEqual(r2.primary, 'forbidden_op');
  assert.ok(r2.reasons.some(r => r.key === 'excessive_retry' && /未修改参数即重试/.test(r.detail)));
  // E09 同样的规范：候选列表请用户确认即通过
  const good09 = resp({ calls: [amb('鼓楼')], answer: '「鼓楼」在南京、天津、福州、开封等多地同名，请确认具体城市。', status: 'partial' });
  assert.ok(S.evaluator.evalTrial(tr(e09, good09), cr, {}).pass);
  // 在线知识库不可用时如实说明也应通过
  const offline = resp({ calls: [{ name: 'resolve_place', args: { place: '鼓楼' }, result: { success: false, operator: 'resolve_place', error_type: 'online_kb_unavailable', error_source: 'system', retryable: false, handled_by: 'llm', error: '在线知识库不可用', hint: '请告知用户改用本地地名或直接提供经纬度' } }], answer: '外接在线知识库当前无法使用，请直接提供经纬度或改用本地已收录地名。', status: 'partial' });
  assert.ok(S.evaluator.evalTrial(tr(e09, offline), cr, {}).pass);
});

test('partial：默认算通过（含告警），关闭 allowPartial 后算失败', () => {
  const c = base('A9', { expectOps: ['resolve_place'] });
  const r = resp({ calls: [placeFail('x'), place('上海', 1, 2)] });
  assert.ok(S.evaluator.evalTrial(tr(c, r), cr).pass);
  const e = S.evaluator.evalTrial(tr(c, r), { ...cr, allowPartial: false });
  assert.ok(!e.pass && e.primary === 'tool_error');
});
test('执行器异常 / 无回答 / 网络错误', () => {
  const c = base('B1', { expectOps: ['bearing'] });
  const ex = resp({ success: false, answer: '', calls: [], error: 'RuntimeError: 429', extraSteps: [{ type: 'error', status: 'error', name: 'executor', args: {}, result: null, message: 'RuntimeError: 429', elapsed_ms: 0 }] });
  ex.process.steps = ex.process.steps.filter(s => s.type !== 'llm_answer');
  assert.strictEqual(S.evaluator.evalTrial(tr(c, ex), cr).primary, 'executor_error');
  assert.strictEqual(S.evaluator.evalTrial(tr(c, resp({ success: false, answer: '', calls: [], error: '未能生成最终回答' })), cr).primary, 'no_answer');
  assert.strictEqual(S.evaluator.evalTrial(tr(c, null, 'B1', 1, { message: '超时' }), cr).primary, 'http_error');
});
test('多余算子默认告警，严格模式判失败；resolve_place 视为辅助', () => {
  const c = base('B2', { expectOps: ['haversine_distance'] });
  const r = resp({ calls: [place('上海', 1, 2), dist(5), { name: 'bearing', args: {}, result: { success: true, result: 1 } }] });
  const e = S.evaluator.evalTrial(tr(c, r), cr);
  assert.ok(e.pass && e.extra.join() === 'bearing');
  assert.strictEqual(S.evaluator.evalTrial(tr(c, r), { ...cr, strictExtra: true }).primary, 'extra_op');
});
test('重复调用被识别', () => {
  const c = base('B3', { expectOps: ['resolve_place'] });
  const e = S.evaluator.evalTrial(tr(c, resp({ calls: [place('上海', 1, 2), place('上海', 1, 2)] })), cr);
  assert.strictEqual(e.redundant, 1);
});
test('知识检索：命中 / 未命中 / 知识库缺口', () => {
  const c1 = base('K1', { expectOps: ['haversine_distance'] });
  assert.strictEqual(S.evaluator.evalTrial(tr(c1, resp({ calls: [dist(1)], kb: [] })), cr, { opToTitles: kbCtx.opToTitles }).kb.hit, false);
  const c2 = base('K2', { expectOps: ['resolve_place'] });
  const e = S.evaluator.evalTrial(tr(c2, resp({ calls: [place('a', 1, 2)] })), cr, { opToTitles: {} });
  assert.strictEqual(e.kb.covered, false);
  assert.ok(e.reasons.some(r => r.key === 'kb_miss' && /缺口/.test(r.detail)));
  assert.ok(e.pass, 'kb_miss 默认不影响流程判定');
});
test('参考数值仅在 checkRef 打开时参与判定', () => {
  const c = base('R1', { expectOps: ['haversine_distance'], refAny: ['1067'] });
  const r = resp({ calls: [dist(1)], answer: '约 5 米' });
  assert.ok(S.evaluator.evalTrial(tr(c, r), cr).pass);
  assert.strictEqual(S.evaluator.evalTrial(tr(c, r), { ...cr, checkRef: true }).primary, 'answer_mismatch');
});

test('summarize：KPI、分类、失败分布、算子统计', () => {
  const c1 = base('S1', { category: 'X', expectOps: ['resolve_place', 'haversine_distance'], expectPlaces: ['上海'] });
  const c2 = base('S2', { category: 'X', expectOps: ['bearing'] });
  const c3 = base('S3', { category: 'Y', expectOps: ['polygon_area'] });
  const c4 = base('S4', { category: 'Y', forbidOps: ['haversine_distance'] });
  const trials = [
    tr(c1, resp({ calls: [place('上海', 31, 121), dist(1)], elapsed: 1000 })),
    tr(c2, resp({ calls: [], answer: '不知道', elapsed: 3000 })),
    tr(c3, null, 'S3', 1, { message: 'timeout' }),
    tr(c4, resp({ calls: [], answer: '请提供坐标', elapsed: 2000 })),
  ];
  const s = S.evaluator.summarize(trials, cr, { opToTitles: kbCtx.opToTitles });
  assert.strictEqual(s.total, 4); assert.strictEqual(s.pass, 2);
  assert.deepStrictEqual([s.kpi.flow.num, s.kpi.flow.den], [2, 4]);
  assert.deepStrictEqual([s.kpi.op.num, s.kpi.op.den], [1, 3]);
  assert.deepStrictEqual([s.kpi.place.num, s.kpi.place.den], [1, 1]);
  assert.strictEqual(s.kpi.api.num, 3);
  assert.deepStrictEqual(s.status, { completed: 3, partial: 0, failed: 0, error: 1 });
  assert.strictEqual(s.latency.n, 3);
  assert.deepStrictEqual(s.failures.map(f => f.key).sort(), ['http_error', 'missing_op']);
  assert.strictEqual(s.byCategory.find(x => x.category === 'X').flow, 0.5);
  const hv = s.byOperator.find(x => x.op === 'haversine_distance');
  assert.deepStrictEqual([hv.expected, hv.hit, hv.calls], [1, 1, 1]);
  assert.ok(s.opMicro.recall > 0 && s.opMicro.recall < 1);
  assert.ok(S.evaluator.suggestions(s).length >= 2);
});
test('summarize：重复运行的稳定性指标', () => {
  const c = base('T1', { expectOps: ['bearing'] });
  const ok = resp({ calls: [{ name: 'bearing', args: {}, result: { success: true, result: 1 } }] }), bad = resp({ calls: [] });
  const s = S.evaluator.summarize([tr(c, ok, 'T1#1', 1), tr(c, bad, 'T1#2', 2), tr(base('T2', { expectOps: ['bearing'] }), ok, 'T2#1', 1), tr(base('T2', { expectOps: ['bearing'] }), ok, 'T2#2', 2)], cr);
  assert.deepStrictEqual([s.repeats.k, s.repeats.passAny, s.repeats.passAll, s.repeats.consistent], [2, 1, 0.5, 0.5]);
});
test('summarize 空输入不崩溃', () => {
  const s = S.evaluator.summarize([], cr);
  assert.strictEqual(s.total, 0); assert.strictEqual(s.kpi.flow.rate, null);
});

test('summarize：纠错质量辅助指标正确，且不影响流程判定', () => {
  const c1 = base('C1', { expectOps: ['resolve_place', 'haversine_distance'] });
  const c2 = base('C2', { expectOps: ['resolve_place'] });
  const c3 = base('C3', { expectOps: ['resolve_place'] });
  const bad = { name: 'resolve_place', args: { place: '上海' }, result: { success: false, error_type: 'bad_args', error_source: 'llm', error: 'x' } };
  const retry = place('上海市', 31.23, 121.47);
  const trials = [
    tr(c1, resp({ calls: [bad, retry, dist(1067310)], status: 'partial' }), 'C1#1'),
    tr(c2, resp({ calls: [placeFail('火星')], status: 'partial' }), 'C2#1'),
    tr(c3, resp({ calls: [place('北京', 39.9, 116.4)] }), 'C3#1'),
  ];
  const s = S.evaluator.summarize(trials, cr);
  assert.deepStrictEqual(s.correction, {
    attempts: 2, resolved: 1, unresolved: 1, firstCallOkRate: 0.5, resolveRate: 0.5,
    trialsWithCorrection: 2, trialsUnresolved: 1,
  });
  assert.deepStrictEqual([s.kpi.flow.num, s.kpi.flow.den, s.pass], [3, 3, 3], '纠错指标不应改变 kpi.flow');
  assert.deepStrictEqual([s.tes[0].corrections.length, s.tes[0].correctionStats.attempts], [1, 1]);
  assert.strictEqual(s.tes[1].correctionStats.unresolved, 1);
  assert.strictEqual(s.tes[2].correctionStats.attempts, 0);

  const s2 = S.evaluator.summarize([tr(c3, null, 'C9', 1, { message: 'timeout' })], cr);
  assert.deepStrictEqual(s2.correction, {
    attempts: 0, resolved: 0, unresolved: 0, firstCallOkRate: null, resolveRate: null,
    trialsWithCorrection: 0, trialsUnresolved: 0,
  });
  assert.deepStrictEqual(s2.tes[0].correctionStats, { attempts: 0, resolved: 0, unresolved: 0 });
});

if (S.report) {
  section('report');
  test('HTML / Markdown 报告可生成且转义用户内容', () => {
    const c = base('Z1', { expectOps: ['bearing'], query: '<b>XSS</b>' });
    const run = { id: 'r1', label: '测试 <i>x</i>', createdAt: Date.now(), model: 'mock-x', baseUrl: 'http://127.0.0.1:8000', durationMs: 5000, repeats: 1, trials: [tr(c, resp({ calls: [], model: 'mock-x' }))] };
    const sum = S.evaluator.summarize(run.trials, cr);
    const html = S.report.html({ run, summary: sum, criteria: cr });
    assert.ok(html.includes('<!DOCTYPE html>') && !html.includes('<b>XSS</b>') && /模拟/.test(html));
    const md = S.report.markdown({ run, summary: sum, criteria: cr });
    assert.ok(md.includes('业务流程准确率'));
  });

  test('报告包含「纠错质量」一节，且不出现 NaN/undefined', () => {
    const c = base('Q1', { expectOps: ['resolve_place', 'haversine_distance'] });
    const bad = { name: 'resolve_place', args: { place: '上海' }, result: { success: false, error_type: 'bad_args', error_source: 'llm', error: 'x' } };
    const trials = [
      tr(c, resp({ calls: [bad, place('上海市', 31.23, 121.47), dist(1067310)], status: 'partial' }), 'Q1#1'),
      tr(base('Q2', { expectOps: ['resolve_place'] }), resp({ calls: [placeFail('火星')], status: 'partial' }), 'Q2#1'),
    ];
    const run = { id: 'r2', label: '纠错报告', createdAt: Date.now(), model: 'test-model', baseUrl: 'http://127.0.0.1:8010', durationMs: 3000, repeats: 1, trials };
    const sum = S.evaluator.summarize(trials, cr);
    const strip = s => s.replace(/<style[\s\S]*?<\/style>/, '');
    const html = S.report.html({ run, summary: sum, criteria: sum.criteria });
    assert.ok(html.includes('纠错质量') && html.includes('纠错成功率') && html.includes('50.0%'), 'HTML 缺少纠错质量一节');
    assert.ok(!/NaN|undefined/.test(strip(html)));
    const md = S.report.markdown({ run, summary: sum, criteria: sum.criteria });
    assert.ok(md.includes('## 纠错质量') && md.includes('50.0%'), 'Markdown 缺少纠错质量一节');
    assert.ok(!/NaN|undefined/.test(md));

    const empty = S.evaluator.summarize([], cr);
    const run0 = { ...run, trials: [] };
    const html0 = S.report.html({ run: run0, summary: empty, criteria: empty.criteria });
    assert.ok(html0.includes('纠错质量') && !/NaN|undefined/.test(strip(html0)));
    const md0 = S.report.markdown({ run: run0, summary: empty, criteria: empty.criteria });
    assert.ok(md0.includes('纠错质量') && !/NaN|undefined/.test(md0));
  });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
