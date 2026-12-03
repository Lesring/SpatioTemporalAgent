/* 集成测试：前端 API 层 + 契约校验 + 联调自检 + 评测器，对着真实运行的 B 服务（或 dev/mock_backend.py）跑一遍。
 * 用法：先启动后端，再  node tests/integration_live.js [http://127.0.0.1:8000]
 * 说明：只读取响应并核对前端的解析 / 判定逻辑；默认测试集中「真实 LLM」才能答对的用例在 mock 下失败是正常的。 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

globalThis.window = globalThis;
const root = path.join(__dirname, '..');
const load = rel => vm.runInThisContext(fs.readFileSync(path.join(root, rel), 'utf8'), { filename: rel });
['js/core/util.js', 'js/core/icons.js', 'js/data/op_meta.js', 'js/core/model.js', 'js/core/geoviz.js', 'js/core/charts.js', 'js/core/kb.js', 'js/data/kb_snapshot.js',
  'js/data/testset.js', 'js/core/evaluator.js', 'js/core/report.js', 'js/core/api.js', 'js/core/selfcheck.js'].forEach(load);

const S = globalThis.STA, u = S.util;
const base = process.argv[2] || 'http://127.0.0.1:8000';
S.api.configure({ getBase: () => base, getTimeoutMs: () => 120000 });

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { failed++; console.log('  ✗ ' + name + '\n    ' + (e && e.stack || e)); }
};

(async () => {
  console.log(`\n对 ${base} 运行集成测试`);

  await test('/health 与 /v1/operators 可解析', async () => {
    const h = (await S.api.health()).data;
    assert.strictEqual(h.schema_version, '1.0');
    const o = (await S.api.operators()).data;
    assert.ok(o.operators.length >= 16 && Array.isArray(o.schemas) && o.schemas[0].function.name);
    console.log(`    模型 ${h.model}，${o.operators.length} 个算子`);
  });

  await test('联调自检（完整模式）：没有「不符」项', async () => {
    const results = await S.selfcheck.run(true);
    const c = S.selfcheck.summarize(results);
    results.forEach(r => console.log(`    [${r.level.padEnd(4)}] ${r.name} — ${String(r.detail).slice(0, 110)}`));
    assert.strictEqual(c.fail, 0, '存在失败项：' + results.filter(r => r.level === 'fail').map(r => r.name + '：' + r.detail).join(' | '));
    assert.ok(S.selfcheck.toMarkdown(results, { baseUrl: base }).includes('联调自检'));
  });

  await test('单条问答：响应通过契约校验，normalize 后调用链正确', async () => {
    const { data } = await S.api.ask('it-1', '计算上海到北京的球面距离，并用公里表示。');
    assert.deepStrictEqual(S.model.validate(data).filter(i => i.level === 'error'), []);
    const n = S.model.normalize(data);
    assert.deepStrictEqual(n.calledOps, ['resolve_place', 'resolve_place', 'haversine_distance']);
    assert.ok(n.success && n.finalStatus === 'completed' && /1067|1,067/.test(n.answer), n.answer);
    const v = S.geo.extract(n.steps);
    assert.ok(v.hasMap && v.features.some(f => f.kind === 'line'));
  });

  await test('批量问答：按 id 对账，评测器给出指标', async () => {
    const cases = S.testset.defaults().filter(c => ['P01', 'P03', 'G01', 'T01', 'T03', 'E01'].includes(c.id));
    const { data } = await S.api.batch(cases.map(c => ({ id: c.id, query: c.query })));
    assert.deepStrictEqual(data.results.map(r => r.id), cases.map(c => c.id));
    const trials = cases.map((c, i) => ({ key: c.id, caseId: c.id, repeat: 1, case: c, raw: data.results[i], error: null }));
    const cov = S.kb.buildCoverage(S.kbSnapshot.items, (await S.api.operators()).data.operators);
    const s = S.evaluator.summarize(trials, S.evaluator.DEFAULT_CRITERIA, { opToTitles: cov.opToTitles });
    console.log(`    流程准确率 ${u.fmtPct(s.kpi.flow.rate)}（${s.pass}/${s.total}） 算子选择 ${u.fmtPct(s.kpi.op.rate)} 地名 ${u.fmtPct(s.kpi.place.rate)} 平均 ${u.fmtMs(s.latency.mean)}`);
    s.tes.forEach(t => console.log(`    ${t.pass ? '✓' : '✗'} ${t.key} ${t.pass ? '' : '→ ' + (t.primary || '') + '：' + t.reasons.filter(r => r.level === 'fail').map(r => r.detail).join('；')}`));
    assert.strictEqual(s.total, 6);
    assert.ok(s.kpi.op.rate >= 0.8, '算子选择准确率过低');
    const html = S.report.html({ run: { id: 'r', label: 'it', createdAt: Date.now(), model: data.results[0].meta.model, baseUrl: base, durationMs: 1000, repeats: 1, trials }, summary: s, criteria: s.criteria, kbCov: cov });
    assert.ok(html.length > 5000 && !/NaN|undefined/.test(html.replace(/<style[\s\S]*?<\/style>/, '')));
  });

  await test('失败路径：空问题 / 重复 id / 未知端点的错误文案可读', async () => {
    const { data } = await S.api.ask('it-empty', '   ');
    assert.strictEqual(data.success, false);
    assert.ok(S.model.normalize(data).error);
    await assert.rejects(() => S.api.batch([{ id: 'x', query: 'a' }, { id: 'x', query: 'b' }]), e => e.kind === 'http' && e.status === 400 && /唯一/.test(e.message));
    await assert.rejects(() => S.api.request('/nope'), e => e.kind === 'http' && e.status === 404);
  });

  await test('连接失败时给出可操作的错误提示（kind=network）', async () => {
    S.api.configure({ getBase: () => 'http://127.0.0.1:1' });
    globalThis.location = { protocol: 'http:' };
    await assert.rejects(() => S.api.health(), e => e.kind === 'network' && /无法连接 B 服务/.test(e.message));
    S.api.configure({ getBase: () => base });
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
