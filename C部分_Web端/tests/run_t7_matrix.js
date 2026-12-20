/* T7 横向对比脚本：同一测试集下跑 normal / rag_off / correction_off / pure_llm。
 *
 * 用法（先启动后端）：
 *   node tests/run_t7_matrix.js --base-url http://127.0.0.1:8000
 *   node tests/run_t7_matrix.js --base-url http://127.0.0.1:8000 --limit 5 --configs normal,rag_off
 *
 * 默认读取 reports/final/testsets/c_default_100.json；结果写入 reports/final/。
 * 需要真实 LLM 的配置会消耗 API 额度；脚本会逐个配置、按批发送。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

globalThis.window = globalThis;
const root = path.join(__dirname, '..');
const repoRoot = path.join(__dirname, '..', '..');
const load = rel => vm.runInThisContext(fs.readFileSync(path.join(root, rel), 'utf8'), { filename: rel });
[
  'js/core/util.js', 'js/core/icons.js', 'js/data/op_meta.js', 'js/core/model.js',
  'js/core/geoviz.js', 'js/core/charts.js', 'js/core/kb.js', 'js/data/kb_snapshot.js',
  'js/data/testset.js', 'js/core/evaluator.js',
].forEach(load);
const S = globalThis.STA, u = S.util;

function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const baseUrl = arg('base-url', process.env.STA_API_BASE || 'http://127.0.0.1:8000');
const testsetFile = arg('testset', path.join(repoRoot, 'reports', 'final', 'testsets', 'c_default_100.json'));
const outDir = arg('out-dir', path.join(repoRoot, 'reports', 'final'));
const batchSize = Math.max(1, Math.min(50, Number(arg('batch-size', '8')) || 8));
const toolMode = arg('tool-mode', 'batch_parallel');
const limit = process.argv.includes('--limit') ? Math.max(1, Number(arg('limit', '0')) || 1) : null;
const configNames = arg('configs', 'normal,rag_off,correction_off,pure_llm')
  .split(',').map(s => s.trim()).filter(Boolean);

const CONFIGS = {
  normal: {
    label: '正常（RAG 开 / 纠错开）',
    headers: { 'X-Agent-Knowledge': '1' },
  },
  rag_off: {
    label: 'RAG 关闭',
    headers: { 'X-Agent-Knowledge': '0' },
  },
  correction_off: {
    label: '纠错关闭（max_corrections=0）',
    headers: { 'X-Agent-Max-Corrections': '0' },
  },
  pure_llm: {
    label: '纯 LLM baseline（无工具 / 无 RAG / 无经验路径）',
    headers: { 'X-Agent-Pure-LLM': '1' },
  },
};

function headersFor(config) {
  return {
    'Content-Type': 'application/json',
    'X-Agent-Tool-Mode': toolMode,
    'X-Agent-Experience-Path': '0',
    ...config.headers,
  };
}

async function postBatch(items, headers) {
  const res = await fetch(baseUrl.replace(/\/+$/, '') + '/v1/ask/batch', {
    method: 'POST',
    headers,
    body: JSON.stringify({ items }),
    signal: AbortSignal.timeout(900000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
  const data = JSON.parse(text);
  return data.results || [];
}

async function runConfig(name, cases) {
  const config = CONFIGS[name];
  if (!config) throw new Error(`未知配置：${name}`);
  const responses = new Map();
  const errors = new Map();
  const totalBatches = Math.ceil(cases.length / batchSize);
  for (let i = 0; i < cases.length; i += batchSize) {
    const chunk = cases.slice(i, i + batchSize);
    const batchNo = Math.floor(i / batchSize) + 1;
    process.stdout.write(`[${name}] ${batchNo}/${totalBatches}（${chunk.length} 条）...`);
    try {
      const results = await postBatch(
        chunk.map(c => ({ id: c.id, query: c.query })),
        headersFor(config),
      );
      results.forEach(r => { if (r && r.id != null) responses.set(String(r.id), r); });
      chunk.forEach(c => { if (!responses.has(c.id)) errors.set(c.id, { kind: 'missing', message: '批量响应中缺少该 id' }); });
      process.stdout.write(' ok\n');
    } catch (e) {
      chunk.forEach(c => errors.set(c.id, { kind: e.name === 'TimeoutError' ? 'timeout' : 'http', message: e.message }));
      process.stdout.write(' FAIL: ' + String(e.message).slice(0, 120) + '\n');
    }
  }
  return { config, responses, errors };
}

function summarizeConfig(name, cases, run) {
  const trials = cases.map(c => {
    const raw = run.responses.get(c.id) || null;
    const err = run.errors.get(c.id) || null;
    return { key: c.id, caseId: c.id, repeat: 1, case: c, raw, error: raw ? null : err };
  });
  const cov = S.kb.buildCoverage(S.kbSnapshot.items, Object.keys(S.opMeta));
  const kbCtx = { opToTitles: cov.opToTitles };
  const criteria = { ...S.evaluator.DEFAULT_CRITERIA };
  const sum = S.evaluator.summarize(trials, criteria, kbCtx);
  const withResp = trials.map(t => t.raw).filter(Boolean).map(r => S.model.normalize(r));
  const avg = arr => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
  return {
    config: name,
    label: run.config.label,
    headers: headersFor(run.config),
    count: cases.length,
    apiSuccessRate: sum.kpi.api.rate,
    flowRate: sum.kpi.flow.rate,
    opSelectionRate: sum.kpi.op.rate,
    placeRate: sum.kpi.place.rate,
    argsRate: sum.kpi.args.rate,
    resultsRate: sum.kpi.results.rate,
    answerRate: sum.kpi.answer.rate,
    avgLatencyMs: sum.latency.mean,
    avgToolCalls: avg(withResp.map(n => n.toolSteps.length)),
    avgLLMCalls: avg(withResp.map(n => n.meta.llmCallCount).filter(v => v !== null)),
    status: sum.status,
    failures: sum.failures.map(f => ({ key: f.key, label: f.label, count: f.count })),
    trials,
    summary: {
      pass: sum.pass,
      total: sum.total,
    },
  };
}

function pct(v) { return v == null ? '—' : (v * 100).toFixed(1) + '%'; }
function ms(v) { return v == null ? '—' : Math.round(v) + ' ms'; }

async function main() {
  const payload = JSON.parse(fs.readFileSync(testsetFile, 'utf8'));
  const rawCases = payload.cases || payload;
  const cases = rawCases.map(S.testset.normalizeCase);
  const selected = limit ? cases.slice(0, limit) : cases;
  fs.mkdirSync(outDir, { recursive: true });
  console.log(`测试集：${testsetFile}（${selected.length} 条）`);
  console.log(`后端：${baseUrl}  工具模式：${toolMode}  经验路径：关闭（统一基线）`);

  const summaries = [];
  for (const name of configNames) {
    const run = await runConfig(name, selected);
    const result = summarizeConfig(name, selected, run);
    const rawFile = path.join(outDir, `t7_${name}_raw.json`);
    fs.writeFileSync(rawFile, JSON.stringify({
      config: name,
      label: result.label,
      headers: result.headers,
      baseUrl,
      toolMode,
      cases: selected.map(c => ({
        id: c.id, category: c.category, query: c.query,
        raw: run.responses.get(c.id) || null,
        error: run.errors.get(c.id) || null,
      })),
    }, null, 2), 'utf8');
    fs.writeFileSync(path.join(outDir, `t7_${name}_summary.json`), JSON.stringify(result, null, 2), 'utf8');
    summaries.push(result);
    console.log(
      `[${name}] ${result.summary.pass}/${result.summary.total} 通过 · ` +
      `流程 ${pct(result.flowRate)} · 算子 ${pct(result.opSelectionRate)} · 地名 ${pct(result.placeRate)} · ` +
      `平均 ${ms(result.avgLatencyMs)} · LLM ${result.avgLLMCalls == null ? '—' : result.avgLLMCalls.toFixed(2)} 次`
    );
  }

  const matrix = {
    task: 'T7',
    generatedAt: new Date().toISOString(),
    baseUrl,
    testsetFile,
    limit: selected.length,
    toolMode,
    experiencePath: '0',
    configs: summaries.map(s => ({
      config: s.config, label: s.label, headers: s.headers, count: s.count,
      apiSuccessRate: s.apiSuccessRate, flowRate: s.flowRate, opSelectionRate: s.opSelectionRate,
      placeRate: s.placeRate, argsRate: s.argsRate, resultsRate: s.resultsRate, answerRate: s.answerRate,
      avgLatencyMs: s.avgLatencyMs, avgToolCalls: s.avgToolCalls, avgLLMCalls: s.avgLLMCalls,
      status: s.status, failures: s.failures,
    })),
  };
  fs.writeFileSync(path.join(outDir, 't7_matrix.json'), JSON.stringify(matrix, null, 2), 'utf8');
  const md = [
    '# T7 横向对比实验（同一测试集）',
    '',
    `- 测试集：\`${path.relative(repoRoot, testsetFile)}\`（${selected.length} 条）`,
    `- 后端：${baseUrl}`,
    `- 工具模式：${toolMode}`,
    `- 经验路径：关闭（所有配置统一）`,
    `- 生成时间：${matrix.generatedAt}`,
    '',
    '| 配置 | 流程准确率 | 算子选择 | 地名解析 | 平均耗时 | 平均 LLM 调用 | 平均工具调用 |',
    '|---|---:|---:|---:|---:|---:|---:|',
    ...matrix.configs.map(c => `| ${c.label} | ${pct(c.flowRate)} | ${pct(c.opSelectionRate)} | ${pct(c.placeRate)} | ${ms(c.avgLatencyMs)} | ${c.avgLLMCalls == null ? '—' : c.avgLLMCalls.toFixed(2)} | ${c.avgToolCalls == null ? '—' : c.avgToolCalls.toFixed(2)} |`),
    '',
    '> 说明：normal 为 RAG 开、纠错开；rag_off 仅关闭知识库上下文；correction_off 通过 `X-Agent-Max-Corrections: 0` 关闭纠错重试；pure_llm 无工具、无知识库、无经验路径。',
  ];
  fs.writeFileSync(path.join(outDir, 't7_matrix.md'), md.join('\n') + '\n', 'utf8');
  console.log(`写入 ${path.join(outDir, 't7_matrix.md')} / t7_matrix.json 及各配置原始响应`);
}

main().catch(e => { console.error(e); process.exit(1); });
