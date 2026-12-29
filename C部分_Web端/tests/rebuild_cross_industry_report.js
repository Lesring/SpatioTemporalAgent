/* 离线重建跨行业 HTML 展示层；不请求后端、不执行用例。 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

globalThis.window = globalThis;
const webRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(webRoot, '..');
const outPath = path.join(repoRoot, 'reports', 'final', 'cross_industry_30.html');
const runPath = path.join(repoRoot, 'reports', 'final', 'cross_industry_30-run.json');
const verificationPath = path.join(repoRoot, 'reports', 'final', 'cross_industry_30-verification.json');
const load = rel => vm.runInThisContext(fs.readFileSync(path.join(webRoot, rel), 'utf8'), { filename: rel });
[
  'js/core/util.js', 'js/core/icons.js', 'js/data/op_meta.js', 'js/core/model.js',
  'js/core/geoviz.js', 'js/core/charts.js', 'js/core/kb.js', 'js/data/kb_snapshot.js',
  'js/data/testset.js', 'js/core/evaluator.js', 'js/core/report.js',
].forEach(load);

const EXPECTED_BOUNDARY = new Set(['CI05','CI06','CI11','CI12','CI17','CI18','CI23','CI24','CI29','CI30']);
const INDUSTRIES = ['城市规划','物流运输','环境监测','智慧农业','公共安全'];
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function assert(condition, message) { if (!condition) throw new Error(message); }

function main() {
  const envelope = readJson(runPath);
  const verification = readJson(verificationPath);
  assert(envelope && envelope.format === 'sta-run' && envelope.run, '运行 JSON 不是 sta-run v1 结构');
  const run = envelope.run;
  assert(Array.isArray(run.trials), '运行 JSON 缺少 trials');
  assert(Array.isArray(verification.records) && Array.isArray(verification.boundary_reviews), '核验 JSON 缺少 records 或 boundary_reviews');
  const rawCount = run.trials.filter(t => !!t.raw).length;
  const ids = run.trials.map(t => t.caseId);
  assert(run.trials.length === 30, `用例数与预期不同：${run.trials.length}，拒绝写出 HTML`);
  assert(rawCount === 30, `实际响应数与预期不同：${rawCount}/30，拒绝写出 HTML`);
  assert(new Set(ids).size === 30 && EXPECTED_BOUNDARY.size === 10, '用例 ID 有重复或能力边界清单异常');

  const coverage = globalThis.STA.kb.buildCoverage(globalThis.STA.kbSnapshot.items, Object.keys(globalThis.STA.opMeta));
  const criteria = { ...globalThis.STA.evaluator.DEFAULT_CRITERIA };
  const summary = globalThis.STA.evaluator.summarize(run.trials, criteria, { opToTitles: coverage.opToTitles });
  const trials = summary.tes;
  const isBoundary = te => EXPECTED_BOUNDARY.has(String(te.caseId || '').split('#')[0]);
  const basic = trials.filter(te => !isBoundary(te));
  const boundary = trials.filter(isBoundary);
  const map = new Map(verification.records.map(r => [`${r.case_id}#${r.repeat || 1}`, r]));
  const reviewMap = new Map(verification.boundary_reviews.map(r => [`${r.case_id}#${r.repeat || 1}`, r]));
  const structured = basic.filter(te => map.get(`${te.caseId}#${te.repeat || 1}`)?.verification_status === 'pass').length;
  const expected = boundary.filter(te => reviewMap.get(`${te.caseId}#${te.repeat || 1}`)?.label === 'expected_rejection').length;
  const unsupported = boundary.filter(te => reviewMap.get(`${te.caseId}#${te.repeat || 1}`)?.label === 'unsupported_claim').length;
  const manual = boundary.filter(te => reviewMap.get(`${te.caseId}#${te.repeat || 1}`)?.label === 'manual_review_required').length;
  assert(summary.pass === envelope.automatic_score.pass && summary.total === envelope.automatic_score.total,
    '重新调用原 evaluator 得分与运行 JSON 中保存的原评分不一致，拒绝重建');
  assert(basic.length === 20 && structured === 20, `基础任务结构核验不符预期：${structured}/${basic.length}`);
  assert(boundary.length === 10 && expected === 4 && manual === 6 && unsupported === 0,
    `边界标签不符预期：expected_rejection=${expected}, unsupported_claim=${unsupported}, manual_review_required=${manual}`);
  for (const industry of INDUSTRIES) {
    const group = trials.filter(te => String(te.category || '').replace(/^跨行业·/, '') === industry);
    assert(group.length === 6, `${industry} 用例数异常：${group.length}`);
    assert(group.filter(isBoundary).length === 2 && group.filter(te => !isBoundary(te)).length === 4,
      `${industry} 的基础/边界结构异常`);
  }

  const html = globalThis.STA.report.html({ run, summary, criteria, kbCov: coverage, crossIndustry: verification });
  fs.writeFileSync(outPath, html, 'utf8');
  console.log(`已离线重建：${outPath}`);
  console.log(`响应 ${rawCount}/30；原评测器 ${summary.pass}/${summary.total}；基础结构核验 ${structured}/20；边界辅助初判 ${expected}/10；待人工复核 ${manual}/10；不受支持声称 ${unsupported}`);
}

try { main(); } catch (error) { console.error(error.stack || error); process.exitCode = 1; }
