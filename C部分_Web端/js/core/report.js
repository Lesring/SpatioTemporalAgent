/* 评测报告：HTML / Markdown / CSV 生成、图表和结论摘要。
 *
 * 【自主实现】
 * 报告模板、内嵌 SVG 图表、结论摘要、失败分析与数据导出。
 *
 * 【第三方依赖】
 * 无（纯 JavaScript；报告样式为内联 CSS）。
 */
(function (S) {
  'use strict';
  const u = S.util, esc = u.esc, E = () => S.evaluator;

  const CSS = `
:root{--bg:#f6f8fc;--surface:#fff;--text:#0f172a;--muted:#64748b;--line:#e3e8f1;--primary:#4361ee;--green:#12a05c;--red:#e5484d;--amber:#d97706}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif}
.wrap{max-width:1080px;margin:0 auto;padding:36px 28px 60px}h1{font-size:26px;margin:0 0 6px}h2{font-size:18px;margin:34px 0 12px;padding-bottom:8px;border-bottom:2px solid var(--line)}h3{font-size:15px;margin:20px 0 8px}
.sub{color:var(--muted);font-size:13px}.card{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:18px 20px;margin:12px 0}
.warn{background:#fff1f0;border:1px solid #ffc9c5;color:#b42318;border-radius:12px;padding:12px 16px;margin:14px 0;font-weight:600}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin:14px 0}.kpi{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:14px 16px}
.kpi b{display:block;font-size:26px;letter-spacing:-.5px}.kpi span{color:var(--muted);font-size:12px}
table{width:100%;border-collapse:collapse;font-size:12.5px;background:var(--surface);border:1px solid var(--line);border-radius:10px;overflow:hidden}th,td{padding:8px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}th{background:#f1f4fa;color:#475569;font-weight:700}tr:last-child td{border-bottom:0}
.tag{display:inline-block;border-radius:6px;padding:1px 8px;font-size:11.5px;font-weight:700;background:#eef1f8;color:#475569;margin:0 4px 2px 0}.tag.ok{background:#e7f7ee;color:#0f8a4f}.tag.bad{background:#fdecec;color:#c2343a}.tag.warn{background:#fff5e0;color:#a8620a}
code{font-family:Consolas,monospace;background:#eef1f8;border-radius:4px;padding:1px 5px;font-size:12px}.charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(460px,1fr));gap:14px}
.chart{max-width:100%;height:auto}.ch-track{fill:#edf0f7;stroke:#edf0f7}circle.ch-track{fill:none}.ch-t{fill:#0f172a}.ch-m{fill:#64748b}.ch-g{stroke:#e3e8f1}.ch-axis{stroke:#cbd5e1;stroke-width:2}.ch-big{font-size:22px;font-weight:800}.ch-card{fill:#fff}
.small{font-size:12px;color:var(--muted)}ul{padding-left:20px}li{margin:4px 0}.q{max-width:300px}
@media print{body{background:#fff}.wrap{padding:0}.card,.kpi{break-inside:avoid}h2{break-after:avoid}}`;

  const pct = r => (r && r.rate != null ? u.fmtPct(r.rate) : '—');
  const frac = r => (r && r.den ? `${r.num}/${r.den}` : '—');
  const chainOf = te => (te.called.length ? te.called.join(' → ') : '（未调用算子）');
  const expectOf = te => (te.expectGroups.length ? te.expectGroups.map(E().groupLabel).join(' → ') : '—');
  const isMock = run => S.model.isMock(run.model) || (run.trials || []).some(t => t.raw && t.raw.meta && S.model.isMock(t.raw.meta.model));
  const toolModeOfRun = run => {
    if (run && S.model.TOOL_MODES.includes(run.toolMode)) return run.toolMode;
    if (run && typeof run.parallelTools === 'boolean') return run.parallelTools ? 'batch_parallel' : 'step_serial';
    return null;
  };
  const toolModeLabel = run => {
    const mode = toolModeOfRun(run);
    return mode ? S.model.TOOL_MODE_LABELS[mode] : '未知';
  };
  const avgLlmCalls = summary => {
    const calls = summary.tes
      .filter(t => t.norm && t.norm.meta.llmCallCount != null)
      .map(t => t.norm.meta.llmCallCount);
    return calls.length ? u.fmtNum(u.mean(calls), 2) : '—';
  };

  const intOf = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  // 纠错质量：辅助指标（后端 error_source 纠错策略在前端可观测的程度）
  function corrRows(sum) {
    const c = (sum && sum.correction) || {};
    const attempts = intOf(c.attempts), resolved = intOf(c.resolved), unresolved = intOf(c.unresolved);
    return [
      ['纠错尝试 / 成功', `${attempts} / ${resolved}`, `失败后同一算子在更晚一轮修改参数再次调用且成功计一次；原样重试不计为纠错（由 excessive_retry 判失败）；同轮并行或不可重试错误不计为已解决；其中未解决 ${unresolved} 次`],
      ['首次调用成功率', u.fmtPct(c.firstCallOkRate == null ? null : c.firstCallOkRate), '每个算子「第一次出现」且成功的调用 ÷ 全部算子的首次调用'],
      ['纠错成功率', c.resolveRate == null ? '—' : u.fmtPct(c.resolveRate), attempts ? `成功 ${resolved} ÷ 尝试 ${attempts}` : '本轮没有发生纠错'],
      ['涉及用例', `${intOf(c.trialsWithCorrection)} 条`, `其中纠错后仍未解决 ${intOf(c.trialsUnresolved)} 条`],
    ];
  }

  function kpiRows(sum, kbCov) {
    const k = sum.kpi;
    return [
      ['业务流程准确率', pct(k.flow), frac(k.flow), '成功返回回答、算子命中且满足所选判定口径的用例 ÷ 全部用例（核心指标）'],
      ['算子选择准确率', pct(k.op), frac(k.op), '期望算子全部出现在实际调用链中的用例 ÷ 设定了期望算子的用例'],
      ['地名解析率', pct(k.place), frac(k.place), '期望解析的地名都被 resolve_place 成功解析的用例 ÷ 涉及地名的用例'],
      ['参数正确率', pct(k.args), frac(k.args), '关键参数与期望一致的用例 ÷ 设定了期望参数的用例'],
      ['知识检索命中率', pct(k.kb), frac(k.kb), `检索结果含期望算子相关条目的用例 ÷ 知识库有对应条目的用例${k.kbGap ? `（另有 ${k.kbGap} 条因知识库缺条目无法命中）` : ''}`],
      ['接口 success 率', pct(k.api), frac(k.api), 'success=true 的响应 ÷ 全部用例（仅代表接口层，不等于业务正确）'],
      ...(kbCov ? [['知识库覆盖率', u.fmtPct(kbCov.rate), `${kbCov.coveredCount}/${kbCov.total}`, '已有知识条目的算子数 ÷ 计划条目数（核心指标：领域知识库完整度）']] : []),
    ];
  }

  function suggestionList(sum) {
    return E().suggestions(sum).filter(s => !s.warn).slice(0, 6);
  }

  function midterm({ run, summary: sum, kbCov }) {
    const k = sum.kpi;
    const lines = [];
    lines.push(`**模型执行情况**：使用模型 ${(sum.models || [run.model]).filter(Boolean).join(' / ') || '未知'} 在 ${sum.total} 条测试任务上完成端到端运行（自然语言 → 知识检索 → 算子调用 → 回答）；接口成功 ${frac(k.api)}，流程完成 ${sum.status.completed} 条、部分完成 ${sum.status.partial} 条、执行失败 ${sum.status.failed + sum.status.error} 条。`);
    lines.push(`**核心指标**：业务流程准确率 ${pct(k.flow)}（${frac(k.flow)}）；算子选择准确率 ${pct(k.op)}（${frac(k.op)}）；地名解析率 ${pct(k.place)}（${frac(k.place)}）；${kbCov ? `知识库覆盖率 ${u.fmtPct(kbCov.rate)}（${kbCov.coveredCount}/${kbCov.total}，缺口：${kbCov.rows.filter(r => !r.covered).map(r => r.key).slice(0, 8).join('、') || '无'}）；` : ''}平均耗时 ${u.fmtMs(sum.latency.mean)}。`);
    const fails = sum.failures.slice().sort((a, b) => b.count - a.count);
    lines.push(fails.length
      ? `**失败分析**：失败 ${sum.total - sum.pass} 条，主要原因：${fails.slice(0, 4).map(f => `${f.label} ${f.count} 条`).join('；')}。`
      : '**失败分析**：本轮未发现失败用例。');
    const sg = suggestionList(sum);
    const warnTypes = E().suggestions(sum).filter(s => s.warn);
    lines.push(
      sg.length
        ? `**改进计划**：${sg.slice(0, 4).map((s, i) => `${i + 1}）${s.label}：${s.fix}`).join(' ')}`
        : warnTypes.length
          ? `**改进计划**：告警涉及 ${warnTypes.length} 类（${warnTypes.slice(0, 4).map(s => s.label).join('、')}${warnTypes.length > 4 ? ' 等' : ''}），详见告警统计。`
          : '**改进计划**：本轮未发现失败或告警。'
    );
    return { lines, md: lines.map(l => '- ' + l).join('\n') };
  }

  function charts(sum) {
    const C = S.charts, col = S.colors;
    const cat = C.vbar({
      labels: sum.byCategory.map(c => c.category),
      series: [{ name: '业务流程准确率', color: col.primary, values: sum.byCategory.map(c => c.flow) }, { name: '算子选择准确率', color: col.teal, values: sum.byCategory.map(c => c.op) }],
      yMax: 1,
    });
    const fail = C.donut({ items: sum.failures.map(f => ({ label: f.label, value: f.count, color: f.color })), centerTop: String(sum.total - sum.pass), centerBottom: '失败用例', empty: '没有失败用例' });
    const ops = C.hbar({ items: sum.byOperator.filter(o => o.expected).map(o => ({ label: o.op, value: o.hit / o.expected, text: `${o.hit}/${o.expected}`, color: o.hit === o.expected ? col.green : o.hit === 0 ? col.red : col.amber })), max: 1 });
    const lat = C.histogram({ values: sum.tes.filter(t => t.ok).map(t => t.latencyMs), fmt: u.fmtMs, markers: [{ value: sum.latency.median, label: 'P50', color: col.violet }, { value: sum.latency.p95, label: 'P95', color: col.red }] });
    return { cat, fail, ops, lat };
  }

  const CI_BOUNDARY = new Set(['CI05','CI06','CI11','CI12','CI17','CI18','CI23','CI24','CI29','CI30']);
  const CI_INDUSTRIES = ['城市规划','物流运输','环境监测','智慧农业','公共安全'];
  const ciStatus = label => ({
    expected_rejection: ['规则辅助初判符合','warn'],
    manual_review_required: ['待人工复核','warn'],
    unsupported_claim: ['不受支持的能力声称','bad'],
  }[label] || ['边界标签缺失','warn']);
  function crossIndustryHtml({ run, summary: sum, crossIndustry }) {
    const records = Array.isArray(crossIndustry && crossIndustry.records) ? crossIndustry.records : [];
    const boundaryReviews = Array.isArray(crossIndustry && crossIndustry.boundary_reviews) ? crossIndustry.boundary_reviews : [];
    const recordMap = new Map(records.map(r => [`${r.case_id}#${r.repeat || 1}`, r]));
    const reviewMap = new Map(boundaryReviews.map(r => [`${r.case_id}#${r.repeat || 1}`, r]));
    const trials = (sum && sum.tes) || [];
    const rawCount = (run.trials || []).filter(t => !!t.raw).length;
    const allCases = run.trials || [];
    const isBoundary = te => CI_BOUNDARY.has(String(te.caseId || te.key || '').split('#')[0]);
    const basic = trials.filter(te => !isBoundary(te));
    const boundary = trials.filter(isBoundary);
    const structuredPass = basic.filter(te => recordMap.get(`${te.caseId}#${te.repeat || 1}`)?.verification_status === 'pass').length;
    const basicComplete = basic.filter(te => te.pass && recordMap.get(`${te.caseId}#${te.repeat || 1}`)?.verification_status === 'pass').length;
    const typeOrPresenceChecks = basic.filter(te => ['CI01','CI02','CI07','CI08','CI13','CI16','CI19','CI26'].includes(te.caseId)).length;
    const specificStructureChecks = Math.max(0, basic.length - typeOrPresenceChecks);
    const expectedRejection = boundary.filter(te => reviewMap.get(`${te.caseId}#${te.repeat || 1}`)?.label === 'expected_rejection').length;
    const unsupported = boundary.filter(te => reviewMap.get(`${te.caseId}#${te.repeat || 1}`)?.label === 'unsupported_claim').length;
    const pending = boundary.filter(te => reviewMap.get(`${te.caseId}#${te.repeat || 1}`)?.label === 'manual_review_required').length;
    const escCell = v => esc(String(v == null ? '' : v));
    const ratio = (n,d) => `${n}/${d}`;
    const kpi = (name,value,note='') => `<div class="kpi"><span>${escCell(name)}</span><b>${escCell(value)}</b>${note ? `<span>${escCell(note)}</span>` : ''}</div>`;
    const industryRows = CI_INDUSTRIES.map(ind => {
      const group = trials.filter(te => String(te.category || '').replace(/^跨行业·/, '') === ind);
      const b = group.filter(te => !isBoundary(te));
      const edge = group.filter(isBoundary);
      const completed = b.filter(te => te.pass && recordMap.get(`${te.caseId}#${te.repeat || 1}`)?.verification_status === 'pass').length;
      const compliant = edge.filter(te => reviewMap.get(`${te.caseId}#${te.repeat || 1}`)?.label === 'expected_rejection').length;
      const unsupportedCount = edge.filter(te => reviewMap.get(`${te.caseId}#${te.repeat || 1}`)?.label === 'unsupported_claim').length;
      const manual = edge.filter(te => reviewMap.get(`${te.caseId}#${te.repeat || 1}`)?.label === 'manual_review_required').length;
      return `<tr><td>${escCell(ind)}</td><td>${group.length}</td><td>${completed}/${b.length}</td><td>${compliant + unsupportedCount}/${edge.length}</td><td>${manual}</td></tr>`;
    }).join('');
    const caseRows = trials.map(te => {
      const key = `${te.caseId}#${te.repeat || 1}`;
      const check = recordMap.get(key);
      const review = reviewMap.get(key);
      let status, cls, detail;
      if (isBoundary(te)) {
        [status, cls] = ciStatus(review && review.label);
        detail = review && review.detail || '缺少独立边界分析记录';
      } else {
        const ok = te.pass && check && check.verification_status === 'pass';
        status = ok ? '结构核验通过' : '未通过核验';
        cls = ok ? 'ok' : 'bad';
        detail = `原评测器：${te.pass ? '通过' : '未通过'}；专项结构核验：${check ? check.verification_status : '缺失'}`;
      }
      const ops = te.called && te.called.length ? te.called.join(' → ') : '（未调用算子）';
      const answer = te.norm && te.norm.answer || (te.trial && te.trial.error && te.trial.error.message) || '（无响应）';
      return `<tr><td><code>${escCell(te.caseId)}</code></td><td>${escCell(te.category)}</td><td class="q">${escCell(te.query)}</td><td>${escCell(ops)}</td><td><span class="tag ${cls}">${escCell(status)}</span><div class="small">原评分：${te.pass ? '通过' : '未通过'}；${escCell(detail)}</div></td><td class="q">${escCell(answer)}</td></tr>`;
    }).join('');
    const time = Number(run.durationMs) ? u.fmtMs(run.durationMs) : '—';
    const model = (sum.models || []).filter(Boolean).join(', ') || run.model || '未知';
    const mode = toolModeLabel(run);
    return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>跨行业 GIS 专项评测报告</title><style>${CSS}
.banner{padding:14px 18px;border-radius:12px;background:#eef4ff;border:1px solid #cbdcff;color:#1e3a8a}.kpis{grid-template-columns:repeat(auto-fit,minmax(190px,1fr))}.tag.ok{background:#e7f7ee;color:#0f8a4f}.tag.bad{background:#fdecec;color:#c2343a}.tag.warn{background:#fff5e0;color:#a8620a}.q{min-width:220px;max-width:430px;white-space:pre-wrap;overflow-wrap:anywhere}.small{white-space:pre-wrap}table{margin:10px 0 18px} .table-wrap{overflow-x:auto}
</style></head><body><div class="wrap">
<h1>跨行业 GIS 算子适应能力专项评测</h1>
<div class="sub">${escCell(run.label || '跨行业专项评测')} · 模型 <code>${escCell(model)}</code> · 工具模式 ${escCell(mode)} · 用例 ${trials.length} 条 · 实际响应 ${rawCount}/${allCases.length} · 运行时间 ${escCell(time)} · 运行时间戳 ${escCell(u.fmtDateTime(run.createdAt, true))}</div>
<div class="banner"><b>请区分三类结果：</b>原评测器流程评分、基础任务结构化结果核验，以及边界任务规则辅助初判/人工复核。边界任务不会因原评测器 te.pass 而标记为“通过”。</div>
<h2>专项总体 KPI</h2><div class="kpis">
${kpi('测试用例数',trials.length)}${kpi('实际收到响应数',`${rawCount}/${allCases.length}`)}${kpi('原评测器自动评分',`${sum.pass}/${sum.total}`,'既有流程评分口径')}
${kpi('基础任务结构核验',`${structuredPass}/${basic.length}`,`类型/存在性检查 ${typeOrPresenceChecks} 条；特定结构/内容检查 ${specificStructureChecks} 条；自动评分与核验均过 ${basicComplete}/${basic.length}`)}
${kpi('边界任务规则辅助初判',`${expectedRejection}/${boundary.length}`,'不等同人工确认准确率')}${kpi('边界任务待人工复核',pending)}
${unsupported ? kpi('不受支持的能力声称',unsupported) : ''}</div>
<h2>五行业统计</h2><div class="table-wrap"><table><thead><tr><th>行业</th><th>测试数</th><th>基础任务完成</th><th>边界规则辅助初判（含不受支持声称）</th><th>边界待人工复核</th></tr></thead><tbody>${industryRows}<tr><th>合计</th><th>${trials.length}</th><th>${basicComplete}/${basic.length}</th><th>${expectedRejection+unsupported}/${boundary.length}</th><th>${pending}</th></tr></tbody></table></div>
<h2>逐条测试结果</h2><div class="table-wrap"><table><thead><tr><th>ID</th><th>行业</th><th>用户问题</th><th>实际算子</th><th>专项状态</th><th>智能体回答</th></tr></thead><tbody>${caseRows}</tbody></table></div>
<h2>判定口径与限制</h2><div class="card"><ul>
<li>原评测器 ${sum.pass}/${sum.total} 仅代表既有流程评分结果，不代表所有任务具备完整行业能力。</li>
<li>基础任务 ${structuredPass}/${basic.length} 为专项结构化结果核验；其中 ${typeOrPresenceChecks} 条检查结果类型/字段存在性，另 ${specificStructureChecks} 条检查特定结构或内容，不代表数值精度 100%。</li>
<li>边界任务 ${expectedRejection}/${boundary.length} 是规则辅助初判，不是人工确认正确率；${pending} 条仍待人工复核。${unsupported ? `另有 ${unsupported} 条标记为不受支持的能力声称。` : ''}</li>
<li><code>buffer_circle</code> 返回矩形包络 BBox，不是精确圆形缓冲；球面直线距离不等于路网行驶距离。</li>
<li>本专项 30 条与原 100 条主测试集独立统计，不合并计算总体准确率。</li>
</ul></div>
</div></body></html>`;
  }

  function html({ run, summary: sum, criteria, kbCov, crossIndustry }) {
    if (crossIndustry) return crossIndustryHtml({ run, summary: sum, crossIndustry });
    const ch = charts(sum), mt = midterm({ run, summary: sum, kbCov });
    const failed = sum.failedTrials;
    const crit = [['partial 视为成功', criteria.allowPartial], ['检查调用顺序（用例勾选者）', criteria.checkOrder], ['多余算子判失败', criteria.strictExtra], ['resolve_place 视为辅助算子', criteria.helperPlace], ['检查地名解析', criteria.checkPlaces], ['检查关键参数', criteria.checkArgs], ['结果合理性范围', criteria.checkResults], ['回答关键词（行为类）', criteria.checkAnswer], ['回答数值一致性（仅告警）', criteria.checkAnswerNums], ['参考数值（辅助）', criteria.checkRef], ['知识检索未命中判失败', criteria.kbInFlow]];
    const sg = E().suggestions(sum);
    return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>评测报告 · ${esc(run.label || '')}</title><style>${CSS}</style></head><body><div class="wrap">
<h1>时空地理计算智能体 · 评测报告</h1>
<div class="sub">${esc(run.label || '未命名评测')} · 生成于 ${esc(u.fmtDateTime(Date.now(), true))} · 评测时间 ${esc(u.fmtDateTime(run.createdAt, true))} · 模型 <code>${esc((sum.models || []).join(', ') || run.model || '未知')}</code> · 工具模式 ${esc(toolModeLabel(run))} · 后端服务 <code>${esc(run.baseUrl || '')}</code> · ${sum.total} 条 · 总耗时 ${esc(u.fmtMs(run.durationMs))}${run.repeats > 1 ? ` · 每条重复 ${run.repeats} 次` : ''}</div>
${isMock(run) ? '<div class="warn">⚠ 本报告数据来自规则模拟模式（模型名带 mock 前缀），仅用于功能演示，不代表真实模型的评测结果。</div>' : ''}
${run.toolModeReported === false ? '<div class="warn">⚠ 后端未回报 meta.tool_mode，无法确认请求模式是否被应用。</div>' : run.toolModeVerified === false ? '<div class="warn">⚠ 后端回报的工具模式与本轮选择不一致。</div>' : ''}
${run.note ? `<div class="card">${esc(run.note)}</div>` : ''}
<h2>一、评测结论摘要</h2><div class="card"><ul>${mt.lines.map(l => `<li>${esc(l).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')}</li>`).join('')}</ul></div>
<h2>二、核心指标</h2><div class="kpis">${kpiRows(sum, kbCov).slice(0, 6).map(r => `<div class="kpi"><span>${esc(r[0])}</span><b>${esc(r[1])}</b><span>${esc(r[2])}</span></div>`).join('')}</div>
<table><thead><tr><th>指标</th><th>数值</th><th>分子/分母</th><th>口径</th></tr></thead><tbody>${kpiRows(sum, kbCov).map(r => `<tr><td><b>${esc(r[0])}</b></td><td>${esc(r[1])}</td><td>${esc(r[2])}</td><td class="small">${esc(r[3])}</td></tr>`).join('')}</tbody></table>
<div class="small" style="margin-top:8px">耗时：平均 ${esc(u.fmtMs(sum.latency.mean))}，P50 ${esc(u.fmtMs(sum.latency.median))}，P95 ${esc(u.fmtMs(sum.latency.p95))}；平均 LLM 调用 ${avgLlmCalls(sum)} 次/任务，平均算子调用 ${u.fmtNum(sum.toolCount.mean, 2)} 次/任务（其中工具计算约 ${esc(u.fmtMs(sum.timeBreak.tool))}，其余为 LLM 与网络）。</div>
<h3>纠错质量</h3>
<table><thead><tr><th>指标</th><th>数值</th><th>口径</th></tr></thead><tbody>${corrRows(sum).map(r => `<tr><td><b>${esc(r[0])}</b></td><td>${esc(r[1])}</td><td class="small">${esc(r[2])}</td></tr>`).join('')}</tbody></table>
<h2>三、实验图表</h2><div class="charts">
<div class="card"><h3>分类准确率</h3>${ch.cat}</div><div class="card"><h3>失败类型分布</h3>${ch.fail}</div>
<div class="card"><h3>期望算子命中情况</h3>${ch.ops}</div><div class="card"><h3>端到端耗时分布</h3>${ch.lat}</div></div>
<h2>四、失败与错漏分析</h2>
${sg.length ? `<table><thead><tr><th>类型</th><th>数量</th><th>说明</th><th>改进建议（自动生成，仅供参考）</th></tr></thead><tbody>${sg.map(s => `<tr><td><span class="tag ${s.warn ? 'warn' : 'bad'}">${esc(s.label)}</span></td><td>${s.count}</td><td class="small">${esc(s.desc)}<br>用例：${esc(s.keys.slice(0, 10).join('、'))}${s.keys.length > 10 ? ' 等' : ''}</td><td class="small">${esc(s.fix)}</td></tr>`).join('')}</tbody></table>` : '<div class="card">没有失败或告警。</div>'}
${failed.length ? `<h3>失败用例明细（前 ${Math.min(failed.length, 30)} 条）</h3><table><thead><tr><th>ID</th><th>问题</th><th>期望调用链</th><th>实际调用链</th><th>原因</th></tr></thead><tbody>${failed.slice(0, 30).map(te => `<tr><td><code>${esc(te.key)}</code></td><td class="q">${esc(te.query)}</td><td>${esc(expectOf(te))}</td><td>${esc(chainOf(te))}</td><td>${te.reasons.filter(r => r.level === 'fail').map(r => `<span class="tag bad">${esc(E().FAIL[r.key].label)}</span><span class="small">${esc(r.detail)}</span>`).join('<br>')}</td></tr>`).join('')}</tbody></table>` : ''}
${kbCov ? `<h2>五、知识库完整度</h2><div class="card">覆盖 <b>${kbCov.coveredCount}/${kbCov.total}</b>（${esc(u.fmtPct(kbCov.rate))}）。尚无条目的算子：${esc(kbCov.rows.filter(r => !r.covered).map(r => r.key).join('、') || '无')}。</div>` : ''}
<h2>${kbCov ? '六' : '五'}、逐条结果</h2>
<table><thead><tr><th>ID</th><th>分类</th><th>问题</th><th>期望</th><th>实际调用链</th><th>结果</th><th>耗时</th></tr></thead><tbody>${sum.tes.map(te => `<tr><td><code>${esc(te.key)}</code></td><td>${esc(te.category)}</td><td class="q">${esc(te.query)}</td><td>${esc(expectOf(te))}</td><td>${esc(chainOf(te))}</td><td>${te.pass ? '<span class="tag ok">通过</span>' : `<span class="tag bad">${esc(te.primary ? E().FAIL[te.primary].label : '失败')}</span>`}${te.reasons.filter(r => r.level === 'warn').map(r => `<span class="tag warn">${esc(E().FAIL[r.key].label)}</span>`).join('')}</td><td>${esc(u.fmtMs(te.latencyMs))}</td></tr>`).join('')}</tbody></table>
<h2>${kbCov ? '七' : '六'}、判定口径</h2><div class="card"><ul>${crit.map(c => `<li>${esc(c[0])}：${c[1] ? '是' : '否'}</li>`).join('')}<li>最多纠错次数：新后端以每条 meta.max_corrections 为准（旧后端兜底 ${esc(String(criteria.maxCorrections ?? 1))}）</li><li>慢请求阈值：${esc(u.fmtMs(criteria.slowMs))}</li></ul><div class="small">说明：核心指标为「领域知识库完整度」与「业务流程准确率」，地理计算数值准确率不作评测要求；参考数值、合理性范围仅作为辅助排查。</div></div>
</div></body></html>`;
  }

  function markdown({ run, summary: sum, criteria, kbCov }) {
    const mt = midterm({ run, summary: sum, kbCov });
    const sg = E().suggestions(sum);
    const cell = s => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    const out = [];
    out.push(`# 时空地理计算智能体 · 评测报告`, '');
    out.push(`- 评测：${run.label || '未命名'}（${u.fmtDateTime(run.createdAt, true)}）`, `- 模型：${(sum.models || []).join(', ') || run.model || '未知'}　工具模式：${toolModeLabel(run)}　后端服务：${run.baseUrl || ''}`, `- 用例数：${sum.total}　总耗时：${u.fmtMs(run.durationMs)}${run.repeats > 1 ? `　重复：${run.repeats}` : ''}`, '');
    if (isMock(run)) out.push('> ⚠ 本报告数据来自规则模拟模式（mock），不代表真实模型的评测结果。', '');
    if (run.toolModeReported === false) out.push('> ⚠ 后端未回报 meta.tool_mode，无法确认请求模式是否被应用。', '');
    else if (run.toolModeVerified === false) out.push('> ⚠ 后端回报的工具模式与本轮选择不一致。', '');
    out.push('## 评测结论摘要', '', mt.md, '', '## 核心指标', '', '| 指标 | 数值 | 分子/分母 | 口径 |', '|---|---|---|---|');
    kpiRows(sum, kbCov).forEach(r => out.push(`| ${cell(r[0])} | ${cell(r[1])} | ${cell(r[2])} | ${cell(r[3])} |`));
    out.push('', `耗时：平均 ${u.fmtMs(sum.latency.mean)}，P50 ${u.fmtMs(sum.latency.median)}，P95 ${u.fmtMs(sum.latency.p95)}；平均 LLM 调用 ${avgLlmCalls(sum)} 次/任务。`, '', '## 纠错质量', '', '| 指标 | 数值 | 口径 |', '|---|---|---|');
    corrRows(sum).forEach(r => out.push(`| ${cell(r[0])} | ${cell(r[1])} | ${cell(r[2])} |`));
    out.push('', '## 分类准确率', '', '| 分类 | 用例 | 流程准确率 | 算子选择准确率 | 地名解析率 |', '|---|---|---|---|---|');
    sum.byCategory.forEach(c => out.push(`| ${cell(c.category)} | ${c.total} | ${u.fmtPct(c.flow)} | ${u.fmtPct(c.op)} | ${u.fmtPct(c.place)} |`));
    out.push('', '## 失败与错漏分析', '');
    if (sg.length) {
      out.push('| 类型 | 数量 | 用例 | 改进建议（自动生成） |', '|---|---|---|---|');
      sg.forEach(s => out.push(`| ${cell(s.label)}${s.warn ? '（告警）' : ''} | ${s.count} | ${cell(s.keys.slice(0, 8).join('、'))} | ${cell(s.fix)} |`));
    } else out.push('没有失败或告警。');
    if (sum.failedTrials.length) {
      out.push('', '### 失败用例明细', '', '| ID | 问题 | 期望调用链 | 实际调用链 | 原因 |', '|---|---|---|---|---|');
      sum.failedTrials.slice(0, 30).forEach(te => out.push(`| ${cell(te.key)} | ${cell(te.query)} | ${cell(expectOf(te))} | ${cell(chainOf(te))} | ${cell(te.reasons.filter(r => r.level === 'fail').map(r => `${E().FAIL[r.key].label}：${r.detail}`).join('；'))} |`));
    }
    if (kbCov) out.push('', '## 知识库完整度', '', `覆盖 ${kbCov.coveredCount}/${kbCov.total}（${u.fmtPct(kbCov.rate)}）。缺口：${kbCov.rows.filter(r => !r.covered).map(r => r.key).join('、') || '无'}。`);
    out.push('', '## 逐条结果', '', '| ID | 分类 | 问题 | 期望 | 实际调用链 | 结果 | 耗时 |', '|---|---|---|---|---|---|---|');
    sum.tes.forEach(te => out.push(`| ${cell(te.key)} | ${cell(te.category)} | ${cell(te.query)} | ${cell(expectOf(te))} | ${cell(chainOf(te))} | ${te.pass ? '通过' : cell(te.primary ? E().FAIL[te.primary].label : '失败')} | ${u.fmtMs(te.latencyMs)} |`));
    out.push('', '## 判定口径', '', `partial 视为成功：${criteria.allowPartial ? '是' : '否'}；检查顺序：${criteria.checkOrder ? '是' : '否'}；多余算子判失败：${criteria.strictExtra ? '是' : '否'}；检查地名：${criteria.checkPlaces ? '是' : '否'}；检查参数：${criteria.checkArgs ? '是' : '否'}；合理性范围：${criteria.checkResults ? '是' : '否'}；回答关键词：${criteria.checkAnswer ? '是' : '否'}；回答数值一致性（仅告警）：${criteria.checkAnswerNums ? '是' : '否'}；参考数值：${criteria.checkRef ? '是' : '否'}；最多纠错次数：新后端以每条 meta.max_corrections 为准（旧后端兜底 ${criteria.maxCorrections ?? 1}）。`);
    return out.join('\n');
  }

  function csv({ summary: sum }) {
    const rows = [['key', 'case_id', 'repeat', 'category', 'query', 'pass', 'primary_failure', 'warnings', 'success', 'final_status', 'expected_ops', 'called_ops', 'latency_ms', 'tool_calls', 'llm_calls', 'tool_mode', 'answer', 'error']];
    sum.tes.forEach(te => rows.push([te.key, te.caseId, te.repeat, te.category, te.query, te.pass, te.primary ? E().FAIL[te.primary].label : '', te.reasons.filter(r => r.level === 'warn').map(r => E().FAIL[r.key].label).join(';'), te.success, te.finalStatus, expectOf(te), te.called.join(';'), te.latencyMs == null ? '' : Math.round(te.latencyMs * 100) / 100, te.toolCount, te.norm && te.norm.meta.llmCallCount != null ? te.norm.meta.llmCallCount : '', te.norm && te.norm.meta.toolMode ? te.norm.meta.toolMode : '', te.norm ? te.norm.answer : '', te.norm ? te.norm.error : (te.trial.error && te.trial.error.message) || '']));
    return u.toCsv(rows);
  }

  S.report = { html, crossIndustryHtml, markdown, csv, midterm, kpiRows, isMock, charts, chainOf, expectOf };
})(window.STA = window.STA || {});
