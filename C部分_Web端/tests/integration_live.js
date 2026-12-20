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
    const k = await S.api.knowledge();
    assert.ok(k && k.data.schema_version === '1.0' && k.data.count === k.data.items.length);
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
    const { data } = await S.api.ask('it-1', '计算上海到北京的球面距离，并用公里表示。', { toolMode: 'step_serial' });
    assert.deepStrictEqual(S.model.validate(data).filter(i => i.level === 'error'), []);
    const n = S.model.normalize(data);
    assert.deepStrictEqual(n.calledOps, ['resolve_place', 'resolve_place', 'haversine_distance']);
    assert.ok(n.success && n.finalStatus === 'completed' && /1067|1,067/.test(n.answer), n.answer);
    assert.strictEqual(n.meta.toolMode, 'step_serial');
    assert.strictEqual(n.meta.parallel.parallelBatches, 0, '串行模式不应记录并行工具批次');
    assert.ok(data.meta.llm_call_count >= data.meta.tool_call_count + 1, '严格串行每个工具结果都应经过 LLM 往返');
    const v = S.geo.extract(n.steps);
    assert.ok(v.hasMap && v.features.some(f => f.kind === 'line'));
  });

  await test('同轮串行：一次模型分组，算子顺序执行', async () => {
    const { data } = await S.api.ask(
      'it-batch-serial',
      '计算上海到北京的球面距离，并用公里表示。',
      { toolMode: 'batch_serial' },
    );
    const n = S.model.normalize(data);
    assert.strictEqual(n.meta.toolMode, 'batch_serial');
    assert.strictEqual(data.meta.parallel.rounds[0].count, 2);
    assert.strictEqual(data.meta.parallel.rounds[0].parallel, false);
    assert.strictEqual(data.meta.llm_call_count, 3);
  });

  await test('批量问答：按 id 对账，评测器给出指标', async () => {
    const cases = S.testset.defaults().filter(c => ['P01', 'P03', 'G01', 'T01', 'T03', 'E01'].includes(c.id));
    const { data } = await S.api.batch(cases.map(c => ({ id: c.id, query: c.query })), { toolMode: 'batch_parallel' });
    assert.deepStrictEqual(data.results.map(r => r.id), cases.map(c => c.id));
    assert.ok(data.results.every(r => r.meta.tool_mode === 'batch_parallel'));
    assert.ok(data.results.every(r => r.meta.parallel.enabled === true), '批量请求应按 header 使用并行模式');
    assert.ok(data.results.every(r => r.meta.llm_call_count === r.meta.parallel.rounds.length + 1), '并行模式应按工具轮次计数 LLM 调用');
    assert.ok(data.results.some(r => r.meta.parallel.parallel_batches > 0), '至少一条复合任务应实际产生同轮并行批次');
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

  await test('会话记忆（T8）与经验快路径（T9）：可选扩展字段对齐', async () => {
    const sid = 'it-sess-' + Date.now();
    const r1 = await S.api.ask('it-s1', '上海在哪里？', { sessionId: sid });
    assert.strictEqual(r1.data.meta.session_id, sid);
    assert.ok(r1.data.meta.session_turns >= 1, '首次会话应回写 1 轮');
    const r2 = await S.api.ask('it-s2', '北京在哪里？', { sessionId: sid });
    assert.strictEqual(r2.data.meta.session_id, sid);
    assert.strictEqual(r2.data.meta.session_turns, 2);
    assert.deepStrictEqual(S.model.validate(r2.data).filter(i => i.level === 'error'), []);

    const exp = await S.api.ask('it-exp', '计算上海到北京的距离', { experiencePath: 'on' });
    assert.strictEqual(exp.data.meta.experience_hit, true, '应命中经验快路径');
    assert.strictEqual(exp.data.meta.llm_call_count, 0, '经验快路径不应调用 LLM');
    assert.ok(exp.data.success && exp.data.answer, '经验快路径应返回答案');
    const n = S.model.normalize(exp.data);
    assert.strictEqual(n.meta.experienceHit, true);
    assert.strictEqual(n.meta.toolMode, 'experience');
    const off = await S.api.ask('it-exp-off', '计算上海到北京的距离', { experiencePath: 'off' });
    assert.strictEqual(off.data.meta.experience_hit, false);
  });

  await test('安全守卫与失败路径：空问题被守卫拦截 / 重复 id / 未知端点的错误文案可读', async () => {
    const { data } = await S.api.ask('it-empty', '   ');
    assert.deepStrictEqual(S.model.validate(data).filter(i => i.level === 'error'), []);
    const n = S.model.normalize(data);
    assert.strictEqual(n.success, false);
    assert.strictEqual(n.finalStatus, 'failed');
    assert.ok(n.error, '空问题失败时应有错误文案');
    assert.ok(n.guard && n.guard.blocked === true && n.guard.category === 'empty', '空问题应由安全守卫拦截并返回 meta.guard');
    await assert.rejects(() => S.api.batch([{ id: 'x', query: 'a' }, { id: 'x', query: 'b' }]), e => e.kind === 'http' && e.status === 400 && /唯一/.test(e.message));
    await assert.rejects(() => S.api.request('/nope'), e => e.kind === 'http' && e.status === 404);
  });

  await test('连接失败时给出可操作的错误提示（kind=network）', async () => {
    S.api.configure({ getBase: () => 'http://127.0.0.1:1' });
    globalThis.location = { protocol: 'http:' };
    await assert.rejects(() => S.api.health(), e => e.kind === 'network' && /无法连接后端服务/.test(e.message));
    S.api.configure({ getBase: () => base });
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
