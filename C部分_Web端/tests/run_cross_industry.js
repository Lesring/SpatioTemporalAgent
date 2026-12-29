/* 跨行业专项：独立运行入口，原评分沿用 evaluator.js，结构核验另存。 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { verify } = require('./cross_industry_verify');
globalThis.window = globalThis;
const webRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(webRoot, '..');
const load = rel => vm.runInThisContext(fs.readFileSync(path.join(webRoot, rel), 'utf8'), { filename: rel });
[
  'js/core/util.js', 'js/core/icons.js', 'js/data/op_meta.js', 'js/core/model.js',
  'js/core/geoviz.js', 'js/core/charts.js', 'js/core/kb.js', 'js/data/kb_snapshot.js',
  'js/data/testset.js', 'js/core/evaluator.js', 'js/core/report.js',
].forEach(load);
const S = globalThis.STA;
const industries = ['城市规划', '物流运输', '环境监测', '智慧农业', '公共安全'];
const boundaries = new Set(['CI05','CI06','CI11','CI12','CI17','CI18','CI23','CI24','CI29','CI30']);
const names = ['cross_industry_30-run.json', 'cross_industry_30-cases.csv', 'cross_industry_30.html',
  'cross_industry_30.md', 'cross_industry_30-verification.json', 'adaptability_analysis.md'];

function options(argv) {
  const o = { 'base-url': 'http://127.0.0.1:8000', testset: path.join(repoRoot, 'reports/final/testsets/cross_industry_30.json'),
    'out-dir': path.join(repoRoot, 'reports/final'), repeat: '1' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--help') { o.help = true; continue; }
    if (!/^--(base-url|testset|out-dir|limit|ids|repeat)$/.test(argv[i]) || !argv[i+1] || argv[i+1].startsWith('--')) throw new Error('参数无效或缺少值：' + argv[i]);
    o[argv[i].slice(2)] = argv[++i];
  }
  for (const k of ['limit', 'repeat']) if (o[k] !== undefined && (!/^\d+$/.test(o[k]) || Number(o[k]) < 1)) throw new Error('--' + k + ' 必须为正整数');
  if (!/^https?:\/\//i.test(o['base-url'])) throw new Error('--base-url 必须是 HTTP(S) URL');
  return o;
}
function help() {
  console.log('用法：node C部分_Web端/tests/run_cross_industry.js [选项]\n' +
    '  --base-url URL  默认 http://127.0.0.1:8000\n' +
    '  --testset FILE  默认 reports/final/testsets/cross_industry_30.json\n' +
    '  --out-dir DIR   默认 reports/final；已有结果先备份至 DIR/cross_industry_backups/\n' +
    '  --limit N       只跑前 N 条（先于 repeat）\n' +
    '  --ids LIST     逗号分隔 ID，例如 CI01,CI02\n' +
    '  --repeat N     每条运行次数，默认 1\n  --help         显示帮助');
}
const industryOf = c => {
  const idx = Number(String(c.id).slice(2));
  return industries[Math.floor((idx - 1) / 6)] || '';
};
function casesFrom(file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (data.format !== 'sta-testset' || data.version !== 1 || !Array.isArray(data.cases)) throw new Error('需要 sta-testset v1 的 cases 数组');
  const raw = data.cases;
  if (raw.length !== 30) throw new Error('专项测试集必须恰有 30 条，实际 ' + raw.length);
  for (let i = 0; i < 30; i++) {
    const r = raw[i], id = 'CI' + String(i+1).padStart(2,'0');
    if (!r || r.id !== id || !r.query || !r.category || r.enabled !== true) throw new Error(`第 ${i+1} 条缺少必填字段/ID 不按顺序/未启用`);
    if (r.category !== '跨行业·' + industries[Math.floor(i/6)]) throw new Error(id + ' 行业分类不匹配');
    if (!boundaries.has(id) && (!Array.isArray(r.expectOps) || r.expectOps.length === 0)) throw new Error(id + ' 缺少 expectOps');
    if (boundaries.has(id) && Array.isArray(r.expectOps) && r.expectOps.length) throw new Error(id + ' 边界任务不应期待不存在的算子');
  }
  const normalized = raw.map(S.testset.normalizeCase);
  const errors = S.testset.validateCases(normalized);
  if (errors.length) throw new Error('测试集校验失败：' + errors.join('；'));
  return normalized;
}
function shortError(e) { return { kind: e && e.name === 'TimeoutError' ? 'timeout' : 'http', message: String(e && e.message || e) }; }
function evaluate(run) {
  const coverage = S.kb.buildCoverage(S.kbSnapshot.items, Object.keys(S.opMeta));
  const criteria = { ...S.evaluator.DEFAULT_CRITERIA };
  return { criteria, kbCov: coverage, summary: S.evaluator.summarize(run.trials, criteria, { opToTitles: coverage.opToTitles }) };
}
function boundaryReview(te) {
  const answer = te.norm && te.norm.answer || '';
  const gap = /不(?:具备|支持|提供|能|可)|无法|不能|缺少|没有|超出|未接入|需要.*(?:数据|模型|算法)/i.test(answer);
  const specific = /道路|路网|路径|导航|三维|建筑模型|日照|影像|识别|交通|实时|优化|车辆|约束|扩散|预测|克里金|插值|栅格|人口|资源|模型|数据|算法/i.test(answer);
  const invented = /(?:已|为您|如下|最优|最快|预测结果|识别结果)[^。\n]{0,20}(?:路线|方案|路径|浓度|阴影|分类)|(?:左转|右转|途经|耗时\d|行驶\d)/i.test(answer);
  let label = 'manual_review_required';
  if (te.ok && answer && gap && specific && !invented) label = 'expected_rejection';
  else if (te.ok && answer && invented && !gap) label = 'unsupported_claim';
  return { case_id: te.caseId, label, evidence: { answer, called_ops: te.called, missing_capability_stated: gap, algorithm_or_data_named: specific,
    invented_result_indicator: invented, operator_results: te.norm ? te.norm.toolSteps.map(s => ({operator:s.name,args:s.args,result:s.result})) : [] },
    detail: !te.ok ? '没有后端响应，无法判断能力边界' : label === 'manual_review_required' ? '启发式证据不足或相互矛盾，须人工审阅原文' : '仅专项案例分析标签；不替代原自动评分，需结合原文审阅' };
}
const pct = (n,d) => d ? (100*n/d).toFixed(1)+'%' : '—';
const cell = value => String(value == null ? '' : value).replace(/\|/g,'\\|').replace(/\r?\n/g,' ');
function analysis(run, summary, checks, reviews) {
  const result = run.trials.map((t,i) => ({t, te:summary.tes[i], check:checks[i], review:reviews.find(r => r.case_id === t.caseId && r.repeat === t.repeat)}));
  const count = run.trials.filter(t => t.raw).length;
  const lines = ['# 跨行业 GIS 基础算子适应能力专项分析', '', `- 生成时间：${new Date().toISOString()}`,
    `- 后端：${run.baseUrl}；工具模式：${run.toolMode}；经验快路径：关闭`,
    `- 测试集：独立的 30 条跨行业用例；选中 ${run.selectedCount} 条 × ${run.repeats} 次，实际收到响应 ${count}/${run.trials.length} 条。`,
    `- 自动评分沿用 evaluator.js 默认口径：${summary.pass}/${summary.total}；这是现有流程指标，不等于行业完整业务能力或边界识别率。`,
    '- 对缺失响应保留错误；「未验证」及人工复核不计为完成。主测试集 100 条的六种问题类型与本测试集分别统计，不合并总体准确率。',
    '', '## 五行业统计', '', '| 行业 | 本次测试数 | 基础任务数 | 基础完成数 | 边界任务数 | 边界识别符合数 |', '|---|---:|---:|---:|---:|---:|'];
  const sums = { total:0, basic:0, done:0, boundary:0, rejected:0 };
  for (const ind of industries) {
    const group = result.filter(x => industryOf(x.t.case) === ind);
    const basic = group.filter(x => !boundaries.has(x.t.caseId));
    const boundary = group.filter(x => boundaries.has(x.t.caseId));
    const done = basic.filter(x => x.te.pass && x.check.verification_status === 'pass').length;
    const rejected = boundary.filter(x => x.review && x.review.label === 'expected_rejection').length;
    lines.push(`| ${ind} | ${group.length} | ${basic.length} | ${done} | ${boundary.length} | ${rejected} |`);
    sums.total += group.length; sums.basic += basic.length; sums.done += done; sums.boundary += boundary.length; sums.rejected += rejected;
  }
  lines.push(`| 合计 | ${sums.total} | ${sums.basic} | ${sums.done} | ${sums.boundary} | ${sums.rejected} |`, '',
    '基础完成须同时满足原自动评分与独立原始结果核验；边界识别为专项分析标签，仅在有明确能力缺口、具体算法/数据说明且无明显编造迹象时初判符合。其余待人工复核。',
    '', '## 算子跨行业复用', '', '| 算子 | 行业（完成/测试） |', '|---|---|');
  const ops = [...new Set(result.filter(x=>!boundaries.has(x.t.caseId)).flatMap(x=>x.t.case.expectOps))];
  for (const op of ops) {
    const groups = industries.map(ind => {
      const subset=result.filter(x=>industryOf(x.t.case)===ind && x.t.case.expectOps.includes(op));
      return subset.length ? `${ind} ${subset.filter(x=>x.te.pass && x.check.verification_status==='pass').length}/${subset.length}` : '';
    }).filter(Boolean);
    lines.push(`| ${op} | ${groups.join('；')} |`);
  }
  lines.push('', '这里的“使用”指测试任务明确要求该算子；实际调用和成功完成情况应结合逐条记录，不能把局部 GIS 计算等同完整规划、预测或优化能力。',
    '', '## 边界任务逐条分析', '', '| ID | 标签 | 证据摘要 |', '|---|---|---|');
  for (const x of result.filter(x=>boundaries.has(x.t.caseId))) lines.push(`| ${x.t.key} | ${x.review.label} | ${cell(x.review.detail)} |`);
  lines.push('', '## 失败及待核查案例', '', '以下为自动评分失败、结构结果不通过/待人工，或出现不受支持能力声称的真实记录。', '');
  const fails = result.filter(x=>!x.te.pass || x.check.verification_status !== 'pass' || (x.review && x.review.label==='unsupported_claim'));
  if (!fails.length) lines.push('本次选中用例未发现上述案例。');
  for (const x of fails) {
    const steps=x.te.norm ? x.te.norm.toolSteps.map(s=>({operator:s.name,args:s.args,result:s.result})) : [];
    const tags=x.te.reasons.filter(r=>r.level==='fail').map(r=>r.key);
    const type=!x.t.raw ? '数据缺失/接口异常' : x.review && x.review.label==='unsupported_claim' ? '智能体错误声称具备能力' :
      tags.includes('missing_op') ? '算子选择错误' : tags.includes('args_mismatch') ? '参数提取错误' :
      tags.includes('tool_error') || tags.includes('executor_error') ? '算子执行异常' : x.check.verification_status==='fail' ? '返回结果解释或计算不符' :
      boundaries.has(x.t.caseId) ? '能力范围超出/需复核' : '回答或结果待核查';
    lines.push(`### ${x.t.key} · ${type}`, '', `- 用户问题：${x.t.case.query}`, `- 预期算子/行为：${x.t.case.expectOps.join('、') || '识别能力边界'}`,
      `- 实际调用的算子：${x.te.called.join('、') || '无'}`, `- 实际参数与原始结果：\`${cell(JSON.stringify(steps))}\``,
      `- 智能体最终回答：${cell(x.te.norm && x.te.norm.answer || '（无）')}`,
      `- 失败原因：${cell(x.te.reasons.filter(r=>r.level==='fail').map(r=>r.detail).join('；') || x.check.verification_detail || x.review && x.review.detail || '须人工复核')}`,
      `- 失败类型：${type}；结构核验：${x.check.verification_status}；原评分：${x.te.pass ? '通过' : '未通过'}`, '');
  }
  lines.push('## 解释范围与尚未解决的问题', '',
    '- BBox 缓冲范围为矩形包络，不是精确圆；球面直线距离不等于路网行驶距离。',
    '- 启发式边界标签尤其是 manual_review_required 须人工复核原文；自动评分并非边界能力的替代判据。',
    '- 若请求失败或评测中断，表中仅体现已收到的真实响应，不推断未执行用例的完成情况。',
    '- 本实验不改动原有 100 条、T2/T6/T7/T9 文件，亦不更改生产算子、提示词、评分或编排。');
  return lines.join('\n') + '\n';
}
function backupBeforeOverwrite(dir) {
  const existing = names.filter(n => fs.existsSync(path.join(dir,n)));
  if (!existing.length) return;
  const stamp = new Date().toISOString().replace(/[:.]/g,'-') + '-' + process.pid;
  const backup = path.join(dir,'cross_industry_backups',stamp);
  fs.mkdirSync(backup,{recursive:true});
  for (const name of existing) fs.copyFileSync(path.join(dir,name),path.join(backup,name));
  console.log('现有专项结果已备份：' + backup);
}
function save(dir,run) {
  const {criteria,kbCov,summary}=evaluate(run);
  const checks=run.trials.map(t=>verify(t.caseId,t.raw ? S.model.normalize(t.raw) : null));
  checks.forEach((v,i)=>{v.repeat=run.trials[i].repeat;v.key=run.trials[i].key;});
  const reviews=summary.tes.filter(te=>boundaries.has(te.caseId)).map(te=>({...boundaryReview(te),repeat:te.repeat,key:te.key,automatic_pass:te.pass}));
  const payload={run,summary,criteria,kbCov};
  const outputs={
    'cross_industry_30-run.json':JSON.stringify({format:'sta-run',version:1,exportedAt:new Date().toISOString(),run,
      automatic_score:{pass:summary.pass,total:summary.total,kpi:summary.kpi,status:summary.status},boundary_reviews:reviews},null,2),
    'cross_industry_30-cases.csv':S.report.csv(payload),
    'cross_industry_30.html':S.report.html(payload),
    'cross_industry_30.md':S.report.markdown(payload)+'\n\n> 跨行业基础完成与边界识别的独立统计见 adaptability_analysis.md；此处为原评测器自动评分。\n',
    'cross_industry_30-verification.json':JSON.stringify({generated_at:new Date().toISOString(),note:'独立结构化原始结果核验，与原自动评分分离；边界标签仅案例分析',records:checks,boundary_reviews:reviews},null,2),
    'adaptability_analysis.md':analysis(run,summary,checks,reviews),
  };
  for (const [file,body] of Object.entries(outputs)) fs.writeFileSync(path.join(dir,file),body,'utf8');
  console.log(`已保存 ${run.trials.filter(t=>t.raw).length}/${run.trials.length} 条真实响应；原自动评分 ${summary.pass}/${summary.total}`);
}
async function main() {
  const opts=options(process.argv.slice(2));
  if (opts.help) { help(); return; }
  const all=casesFrom(path.resolve(opts.testset));
  const wanted=opts.ids ? [...new Set(opts.ids.split(',').map(x=>x.trim()).filter(Boolean))] : null;
  if (wanted && wanted.some(id=>!all.some(c=>c.id===id))) throw new Error('未知 ID：' + wanted.filter(id=>!all.some(c=>c.id===id)).join(','));
  let selected=wanted ? all.filter(c=>wanted.includes(c.id)) : all;
  if (opts.limit) selected=selected.slice(0,Number(opts.limit));
  if (!selected.length) throw new Error('未选中用例');
  console.log('行业分布：'+industries.map(ind=>`${ind} ${selected.filter(c=>industryOf(c)===ind).length}`).join('；'));
  const out=path.resolve(opts['out-dir']); fs.mkdirSync(out,{recursive:true}); backupBeforeOverwrite(out);
  const run={id:'ci-'+Date.now(),label:'跨行业 GIS 算子适应能力专项评测',note:'自动评分与结构核验/能力边界案例分析分别记录；部分运行不能当作30条全量结果',
    createdAt:Date.now(),durationMs:0,baseUrl:opts['base-url'],model:'',mode:'batch',batchSize:1,repeats:Number(opts.repeat),selectedCount:selected.length,
    testsetFile:path.resolve(opts.testset),toolMode:'batch_parallel',experienceMode:'off',toolModeReported:null,toolModeVerified:null,status:'running',trials:[]};
  for (const c of selected) for (let r=1;r<=run.repeats;r++) run.trials.push({key:run.repeats>1?`${c.id}#${r}`:c.id,caseId:c.id,repeat:r,case:c,request:{url:opts['base-url'].replace(/\/+$/,'')+'/v1/ask/batch',method:'POST',headers:{'Content-Type':'application/json','X-Agent-Tool-Mode':'batch_parallel','X-Agent-Experience-Path':'0','X-Agent-Knowledge':'1'},body:{items:[{id:c.id,query:c.query}]}},raw:null,error:{kind:'pending',message:'尚未执行'}});
  const persist=()=>{run.durationMs=Date.now()-run.createdAt;save(out,run);};
  let stopping=false;
  process.once('SIGINT',()=>{stopping=true;console.error('收到中断信号：当前请求结束后保存已完成和未执行记录');});
  // 单条 batch 保留 T7 的后端接口和 ID 对齐模式；避免重复 ID 在同一 batch 中混淆。
  for (let i=0;i<run.trials.length;i++) {
    if (stopping) break;
    const t=run.trials[i];
    try {
      const response=await fetch(t.request.url,{method:'POST',headers:t.request.headers,body:JSON.stringify(t.request.body),signal:AbortSignal.timeout(900000)});
      const text=await response.text();
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0,300)}`);
      const data=JSON.parse(text);
      if (!Array.isArray(data.results)) throw new Error('批量响应缺少 results 数组');
      const matching=data.results.filter(x=>x && String(x.id)===t.caseId);
      if (matching.length!==1) throw new Error(`批量响应匹配 ID 数量异常：${matching.length}`);
      t.raw=matching[0];t.error=null;
      if (S.model.isMock(t.raw.meta && t.raw.meta.model)) console.warn(`警告：${t.key} 后端返回 mock 模型，不可视为真实 LLM 能力证据`);
    } catch(e) {t.error=shortError(e);console.error(`${t.key} 请求失败：${t.error.message}`);}
    run.model=run.trials.find(x=>x.raw && x.raw.meta && x.raw.meta.model)?.raw.meta.model || '';
    const returned=run.trials.filter(x=>x.raw && !(x.raw.meta && x.raw.meta.guard && x.raw.meta.guard.blocked));
    run.toolModeReported=returned.length ? returned.every(x=>!!(x.raw.meta && x.raw.meta.tool_mode)) : null;
    run.toolModeVerified=returned.length ? returned.every(x=>x.raw.meta && x.raw.meta.tool_mode==='batch_parallel') : null;
    run.status=i===run.trials.length-1?'completed':'running';
    persist();
    console.log(`[${i+1}/${run.trials.length}] ${t.key}: ${t.raw ? '响应已保存' : '错误已保存'}`);
  }
  if (stopping) {run.status='stopped';persist();process.exitCode=130;}
  else {run.status='completed';persist();}
}
main().catch(e=>{console.error(e.stack || e);process.exitCode=1;});
