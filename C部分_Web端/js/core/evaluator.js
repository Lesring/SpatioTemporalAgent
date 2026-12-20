/* 评测器：单条用例判定、调用链检查、指标汇总与失败归因。
 *
 * 【自主实现】
 * 算子/地名/参数/回答判定、禁用算子检查、纠错质量统计、
 * 数值一致性告警、KPI 和失败类型汇总。
 *
 * 【第三方依赖】
 * 无（纯 JavaScript）。
 */
(function (S) {
  'use strict';
  const u = S.util, M = S.model;

  // 失败类型：优先级（数组顺序）= 主因判定顺序；level 为默认级别
  const FAIL_META = [
    { key: 'http_error', label: '接口/网络异常', color: '#e5484d', desc: '没有拿到合法的 JSON 响应（服务未启动、地址错误、CORS、超时、HTTP 4xx/5xx）。', fix: '先在「服务与联调」页自检；确认后端服务在线、Base URL 正确；适当增大前端超时，减小批大小。' },
    { key: 'executor_error', label: '执行器异常', color: '#e5484d', desc: '后端的执行器抛出异常（常见为 LLM 接口 429 限流 / 鉴权失败 / 网络错误），process.steps 中出现 error 步骤。', fix: '降低并发（AGENT_MAX_WORKERS=2）并增加重试与退避；查看 meta.traceback 与后端日志定位；评测时避开限流高峰。' },
    { key: 'no_answer', label: '无最终回答', color: '#f97316', desc: 'success=false 且未抛异常：模型没有给出可用的自然语言回答（或回答被清洗为空）。', fix: '对空回答做一次兜底重试；检查 _strip_tool_call_artifacts 是否误删；最后一轮强制总结并给出明确的失败说明。' },
    { key: 'place_fail', label: '地名解析失败', color: '#f59e0b', desc: '期望解析的地名没有被成功解析（未调用 resolve_place，或解析返回失败）。', fix: '扩充 places.json（别名/英文名/校园 POI）；对在线解析加缓存与退避；提示词强调「先 resolve_place 再计算，禁止凭记忆填坐标」；同名地名增加城市限定。' },
    { key: 'missing_op', label: '漏选算子', color: '#7c3aed', desc: '期望的算子没有出现在实际调用链中。', fix: '为该算子补充知识库条目与口语关键词；在算子 description 中写清触发场景；加入 few-shot；复合任务先规划步骤再逐步执行。' },
    { key: 'forbidden_op', label: '误用算子', color: '#7c3aed', desc: '调用了不应出现的算子（缺参时盲算、闲聊也调用工具等）。', fix: '加入「缺参先追问」规则；对高风险算子增加前置参数校验；在提示词中明确何时不调用工具。' },
    { key: 'wrong_order', label: '调用顺序不符', color: '#8b5cf6', desc: '算子都调用了，但依赖顺序不符合预期（如先算距离后解析地名）。', fix: '提示词写明依赖顺序；采用分层规划（Planner 先产出步骤，Executor 按序执行）。' },
    { key: 'args_mismatch', label: '参数不符', color: '#d97706', desc: '算子被调用，但关键参数与期望不一致（单位换算、方位词→角度、时区名等）。', fix: '在 schema 描述中写清单位（米/度）；知识库条目加入换算示例（1 公里=1000 米，正东=90°）；对参数做归一化。' },
    { key: 'result_mismatch', label: '结果不合理', color: '#d97706', desc: '用例期望的算子数值结果没有拿到（调用失败或未返回数值），或返回的数值超出合理范围（多由同名地名歧义、坐标错误或算子失败引起）。', fix: '核对工具错误契约并按提示修正参数后重试；对地名解析结果做合理性校验（与上下文城市比对）；修正词典中指向外地的同名条目。' },
    { key: 'answer_mismatch', label: '回答不符', color: '#ca8a04', desc: '最终回答缺少期望内容（应追问 / 说明能力边界 / 给出关键结论）。', fix: '规范系统提示的输出格式；对「缺参」「能力边界」场景提供标准话术；回答中必须带上数值、单位与关键坐标。' },
    { key: 'tool_error', label: '算子报错', color: '#f97316', desc: '至少一次算子调用返回 success=false（参数格式、未知算子、地名解析失败等），流程为 partial。单次失败且随后如实说明属于正常纠错过程，因此默认只告警；是否遵守重试上限由「过度重试」单独判定。', fix: '检查参数类型（字符串化 JSON / 数字）；补充参数校验与更明确的错误提示；在 schema 中写清参数格式。' },
    { key: 'excessive_retry', label: '过度重试', color: '#dc2626', desc: '违反纠错规范与 max_corrections（默认 1）：失败后参数未变就再次调用；error_source=user/system 或 retryable=false 的失败继续调用；或超过配置的修正次数后继续调用。', fix: '只对 error_source=llm 且 retryable=true 的失败，按 hint 修改参数重试，次数不超过 max_corrections；参数未变不是修正；达到上限后停止并如实说明。' },
    { key: 'extra_op', label: '多余算子', color: '#64748b', desc: '调用了期望之外的算子，增加耗时与成本（默认仅告警）。', fix: '提示词强调「信息足够立即停止调用」；限制 max_tool_calls；为常见任务提供标准调用链示例。' },
    { key: 'redundant_call', label: '重复调用', color: '#64748b', desc: '同一算子以相同参数被重复调用，多为重复解析 / 重复计算，仅浪费调用次数（告警）。失败后的原样重试与超过一次修正由「过度重试」判失败。', fix: '在 Agent 层对 resolve_place 做会话级缓存与去重。' },
    { key: 'slow', label: '耗时过长', color: '#64748b', desc: '端到端耗时超过阈值。', fix: '并行 tool_calls、减少对话轮次、缓存地名解析、选用更快的模型。' },
    { key: 'kb_miss', label: '知识检索未命中', color: '#0891b2', desc: '未检索到与期望算子相关的知识条目（默认仅告警；若知识库本身没有对应条目则属于完整度缺口）。', fix: '补充条目与口语化关键词；检索改为「向量 + 关键词」混合并提高 top_k；为缺口算子补写条目。' },
    { key: 'answer_number_mismatch', label: '回答数值不一致', color: '#ca8a04', desc: '回答中带单位的距离/角度/时间数值无法在本次响应某次算子成功返回结果中找到（允许单位换算与千分位）。仅告警，不影响流程准确率。', fix: '回答应引用算子实际返回值，避免自行估算或改写；若属于可接受的近似，可在判据中关闭「检查回答数值一致性」。' },
  ];
  const FAIL = Object.fromEntries(FAIL_META.map((m, i) => [m.key, { ...m, order: i }]));

  const DEFAULT_CRITERIA = {
    allowPartial: true,   // partial（有算子报错但给出回答）仍视为流程成功，对齐接口契约口径
    checkOrder: true,     // 仅对用例里勾选「顺序」的生效
    strictExtra: false,   // 多余算子视为失败
    helperPlace: true,    // resolve_place 视为辅助算子，不算多余
    checkPlaces: true,
    checkArgs: true,
    checkResults: true,   // 合理性范围
    checkAnswer: true,    // answerAll / answerAny：行为类关键词（追问、能力边界等）
    checkAnswerNums: true, // 回答中带单位的数值应能在算子结果中找到；仅 warn
    checkRef: false,      // refAny：数值参考，辅助项（地理计算数值准确率不作评测要求）
    kbInFlow: false,      // 知识检索未命中也判流程失败
    slowMs: 60000,
    maxCorrections: 1,    // 与后端 TaskExecutor.max_corrections 同口径（默认 1）
  };

  const parseGroup = spec => String(spec).split('|').map(s => s.trim()).filter(Boolean);
  const groupLabel = g => g.join('|');
  const ratio = (num, den) => ({ num, den, rate: den ? num / den : null });
  const strHit = (a, b) => { const x = u.normStr(a), y = u.normStr(b); return !!x && !!y && (x === y || x.includes(y) || y.includes(x)); };

  // 期望算子按相对顺序出现（允许中间夹其他调用）
  function orderedSubsequence(called, groups) {
    let pos = 0;
    for (const g of groups) {
      const i = called.findIndex((c, k) => k >= pos && g.includes(c));
      if (i < 0) return false;
      pos = i + 1;
    }
    return true;
  }

  const numOf = v => { const n = Number(v); return Number.isFinite(n) ? n : null; };

  // 纠错规范（后端 prompts/AGENT.md）：
  // - 只有 error_source=llm 且 retryable 不为 false 的失败允许修正；
  // - 参数必须变化，原样重试不算修正；
  // - 最多修正 max_corrections 次（默认 1），达到上限后继续调用算过度重试；
  // - 同一轮并行的独立调用不消耗修正机会。
  function excessiveRetries(toolSteps, maxCorrections = 1) {
    const rawLimit = Number(maxCorrections);
    const limit = Number.isFinite(rawLimit) ? Math.max(0, Math.floor(rawLimit)) : 1;
    const issues = [];
    const state = new Map();
    const isBad = s => s.bad || (u.isObj(s.result) && s.result.success === false);
    const policyOf = s => {
      const res = u.isObj(s.result) ? s.result : {};
      const source = res.error_source || '';
      const retryable = typeof res.retryable === 'boolean' ? res.retryable : null;
      if (source === 'user') return { allowed: false, reason: 'error_source=user' };
      if (source === 'system') return { allowed: false, reason: 'error_source=system' };
      if (retryable === false) return { allowed: false, reason: 'retryable=false' };
      return { allowed: true, reason: '' };
    };

    toolSteps.forEach(s => {
      const op = s.name || '';
      const round = s.execution && Number.isFinite(s.execution.round) ? s.execution.round : s.idx;
      const argsKey = u.canonical(u.coerceArgs(s.args));
      const bad = isBad(s);
      const st = state.get(op);
      if (!st) {
        if (bad) {
          const policy = policyOf(s);
          const open = policy.allowed && limit > 0;
          state.set(op, {
            stage: open ? 'open' : 'blocked',
            attempts: 0,
            limit,
            argsKey,
            round,
            step: s.step,
            correctedStep: null,
            correctedRound: round,
            reason: !policy.allowed ? policy.reason : (limit === 0 ? 'max_corrections=0' : ''),
          });
        }
        return;
      }
      if (round === st.round) return; // 同一轮并行调用彼此独立
      if (st.stage === 'blocked') {
        issues.push({
          operator: op,
          kind: st.reason === 'max_corrections=0' ? 'no_correction' : 'non_retryable',
          step: s.step,
          firstStep: st.step,
          reason: st.reason,
          sameArgs: argsKey === st.argsKey,
        });
        return;
      }
      if (st.stage === 'exhausted') {
        issues.push({
          operator: op,
          kind: 'after_exhausted',
          step: s.step,
          firstStep: st.step,
          correctedStep: st.correctedStep,
          limit: st.limit,
        });
        return;
      }
      if (bad) {
        if (argsKey === st.argsKey) {
          issues.push({ operator: op, kind: 'unchanged_retry', step: s.step, firstStep: st.step });
          return;
        }
        st.attempts += 1;
        if (st.attempts >= st.limit) {
          st.stage = 'exhausted';
          st.correctedStep = s.step;
          st.correctedRound = round;
        }
        return;
      }
      if (argsKey === st.argsKey) {
        issues.push({ operator: op, kind: 'unchanged_retry', step: s.step, firstStep: st.step });
        state.delete(op);
        return;
      }
      state.delete(op); // 不同参数且成功：修正已解决
    });
    return issues;
  }

  // ---- 回答数值一致性（仅 warn，不参与流程准确率）----
  // 只抽取“带单位”的距离 / 角度 / 时间数值，避免把坐标、日期、计数误当成度量；
  // 允许千分位与公里/米、小时/分钟/秒换算，与任意一次成功算子的返回数值比对。
  const ANSWER_MEASURE_RE = /(-?\d[\d,]*(?:\.\d+)?)\s*(公里|千米|km|米|m|度|°|小时|分钟|秒)/gi;

  function _collectNumbers(value, out) {
    if (typeof value === 'number') {
      if (Number.isFinite(value)) out.push(value);
      return;
    }
    if (Array.isArray(value)) { value.forEach(v => _collectNumbers(v, out)); return; }
    if (value && typeof value === 'object') {
      Object.values(value).forEach(v => _collectNumbers(v, out));
      return;
    }
    if (typeof value === 'string') {
      const re = /-?\d[\d,]*(?:\.\d+)?/g;
      let m;
      while ((m = re.exec(value))) {
        const x = Number(m[0].replace(/,/g, ''));
        if (Number.isFinite(x)) out.push(x);
      }
    }
  }

  function _answerMeasurements(answer) {
    const out = [];
    const re = new RegExp(ANSWER_MEASURE_RE.source, 'gi');
    let m;
    while ((m = re.exec(String(answer || '')))) {
      const value = Number(m[1].replace(/,/g, ''));
      if (!Number.isFinite(value)) continue;
      const rawUnit = m[2].toLowerCase();
      let kind = '', base = value;
      if (rawUnit === '公里' || rawUnit === '千米' || rawUnit === 'km') { kind = 'distance'; base = value * 1000; }
      else if (rawUnit === '米' || rawUnit === 'm') { kind = 'distance'; base = value; }
      else if (rawUnit === '度' || rawUnit === '°') { kind = 'angle'; base = value; }
      else if (rawUnit === '小时') { kind = 'time'; base = value * 3600; }
      else if (rawUnit === '分钟') { kind = 'time'; base = value * 60; }
      else if (rawUnit === '秒') { kind = 'time'; base = value; }
      if (kind) out.push({ text: m[0].trim(), value, unit: m[2], kind, base });
    }
    return out;
  }

  function _closeNumber(a, b) {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    return Math.abs(a - b) <= Math.max(Math.abs(b) * 0.01, 0.5);
  }

  function checkAnswerNumericConsistency(norm) {
    const answer = norm && typeof norm.answer === 'string' ? norm.answer : '';
    const measures = _answerMeasurements(answer);
    if (!measures.length) return [];
    const candidates = [];
    (norm && norm.toolSteps ? norm.toolSteps : []).forEach(s => {
      const r = s.result;
      if (!r || (typeof r === 'object' && r.success === false)) return;
      _collectNumbers(r, candidates);
    });
    return measures.filter(m => !candidates.some(x => {
      if (m.kind === 'distance') return _closeNumber(m.base, x) || _closeNumber(m.base, x * 1000) || _closeNumber(m.base, x / 1000);
      if (m.kind === 'angle') return _closeNumber(m.base, x);
      if (m.kind === 'time') return _closeNumber(m.base, x) || _closeNumber(m.base, x * 3600) || _closeNumber(m.base, x * 60);
      return false;
    }));
  }

  function evalTrial(trial, cr, ctx) {
    const c = trial.case || {};
    const te = {
      key: trial.key, caseId: trial.caseId, repeat: trial.repeat || 1, category: c.category || '', query: c.query || '',
      case: c, trial, norm: null, ok: false, pass: false, reasons: [], primary: null,
      called: [], expectGroups: (c.expectOps || []).map(parseGroup).filter(g => g.length),
      opHit: null, missing: [], extra: [], forbidden: [], orderOk: null,
      placeOk: null, placeDetail: [], argsOk: null, argsDetail: [], resultsOk: null, resultsDetail: [],
      answerOk: null, refOk: null, kb: null, redundant: 0,
      answerNumIssues: [],
      corrections: [], correctionStats: { attempts: 0, resolved: 0, unresolved: 0 },
      latencyMs: null, toolMs: 0, toolCount: 0, success: false, finalStatus: '', retryIssues: [], guard: null,
    };
    const add = (key, level, detail) => te.reasons.push({ key, level, detail });

    if (!trial.raw) {
      add('http_error', 'fail', (trial.error && trial.error.message) || '没有收到响应');
      // 没有响应就没有证据：各项期望一律按未满足计入分母，避免基础设施故障抬高准确率
      if (te.expectGroups.length) { te.opHit = false; te.missing = te.expectGroups; }
      if ((c.expectPlaces || []).length && cr.checkPlaces) te.placeOk = false;
      if ((c.expectArgs || []).length && cr.checkArgs) te.argsOk = false;
      if ((c.expectResults || []).length && cr.checkResults) te.resultsOk = false;
      if (((c.answerAll || []).length || (c.answerAny || []).length) && cr.checkAnswer) te.answerOk = false;
      return finish(te);
    }
    const n = M.normalize(trial.raw);
    te.norm = n;
    te.ok = true;
    te.corrections = n.corrections;
    te.correctionStats = n.correctionStats;
    te.called = n.calledOps;
    te.latencyMs = n.meta.elapsedMs;
    te.toolCount = n.toolSteps.length;
    te.toolMs = u.sum(n.toolSteps.map(s => s.elapsedMs));
    te.success = n.success;
    te.finalStatus = n.finalStatus;
    te.guard = n.guard;
    const guardBlocked = !!(n.guard && n.guard.blocked === true);

    if (!n.success && !guardBlocked) {
      if (n.steps.some(s => s.type === 'error')) add('executor_error', 'fail', n.error || '执行器异常');
      else add('no_answer', 'fail', n.error || '未能生成最终回答');
    }

    const errs = n.toolErrors;
    if (errs.length) {
      const first = errs[0];
      const r = u.isObj(first.result) ? first.result : {};
      add('tool_error', cr.allowPartial ? 'warn' : 'fail', `${first.name}：${r.error || first.message || '执行失败'}${errs.length > 1 ? `（共 ${errs.length} 次）` : ''}`);
    }

    const calledSet = new Set(n.calledOps);
    const groups = te.expectGroups;
    if (groups.length) {
      te.missing = groups.filter(g => !g.some(x => calledSet.has(x)));
      te.opHit = te.missing.length === 0;
      if (!te.opHit) add('missing_op', 'fail', '未调用：' + te.missing.map(groupLabel).join('、'));
      if (te.opHit && c.ordered && cr.checkOrder && groups.length > 1) {
        te.orderOk = orderedSubsequence(n.calledOps, groups);
        if (!te.orderOk) add('wrong_order', 'fail', `期望顺序 ${groups.map(groupLabel).join(' → ')}，实际 ${n.calledOps.join(' → ')}`);
      }
      const allowed = new Set(groups.flat());
      if (cr.helperPlace) allowed.add('resolve_place');
      te.extra = u.unique(n.calledOps.filter(x => !allowed.has(x)));
      if (te.extra.length) add('extra_op', cr.strictExtra ? 'fail' : 'warn', '多余算子：' + te.extra.join('、'));
    }
    te.forbidden = (c.forbidOps || []).filter(x => calledSet.has(x));
    if (te.forbidden.length) add('forbidden_op', 'fail', '不应调用：' + te.forbidden.join('、'));

    const seen = new Map();
    n.toolSteps.forEach(s => { const k = s.name + u.canonical(u.coerceArgs(s.args)); seen.set(k, (seen.get(k) || 0) + 1); });
    te.redundant = [...seen.values()].reduce((a, v) => a + Math.max(0, v - 1), 0);
    if (te.redundant) add('redundant_call', 'warn', `重复调用 ${te.redundant} 次（同算子同参数）`);

    // 后端在 meta.max_corrections 回报本次实际生效的修正上限；旧后端缺失时退回评分口径。
    const corrLimit = n.meta.maxCorrections !== null ? n.meta.maxCorrections : cr.maxCorrections;
    te.retryIssues = excessiveRetries(n.toolSteps, corrLimit);
    if (te.retryIssues.length) {
      add('excessive_retry', 'fail', te.retryIssues.map(it => {
        if (it.kind === 'unchanged_retry') {
          return `${it.operator} 失败后未修改参数即重试（步骤 #${it.firstStep} → #${it.step}）：原样重试不是修正`;
        }
        if (it.kind === 'non_retryable') {
          return `${it.operator} 的失败 ${it.reason} 不可重试，但又在步骤 #${it.step} 调用${it.sameArgs ? '（未修改参数即重试）' : ''}`;
        }
        if (it.kind === 'no_correction') {
          return `${it.operator} 配置 max_corrections=0，失败后不应再调用（步骤 #${it.firstStep} → #${it.step}）`;
        }
        return `${it.operator} 已修正重试 ${it.limit == null ? '?' : it.limit} 次仍失败（步骤 #${it.firstStep} → #${it.correctedStep}），之后又继续调用（步骤 #${it.step}）：修正后仍失败应停止并如实说明`;
      }).join('；'));
    }

    if ((c.expectPlaces || []).length && cr.checkPlaces) {
      te.placeDetail = c.expectPlaces.map(spec => {
        const alts = parseGroup(spec);
        const related = n.placeCalls.filter(pc => alts.some(a => strHit(pc.place, a) || strHit(pc.name, a)));
        const good = related.find(pc => pc.ok);
        return { expected: spec, ok: !!good, called: related.length > 0, error: related.find(pc => !pc.ok) };
      });
      te.placeOk = te.placeDetail.every(d => d.ok);
      if (!te.placeOk) {
        const bad = te.placeDetail.filter(d => !d.ok);
        add('place_fail', 'fail', bad.map(d => {
          const et = d.error && (d.error.errorType || d.error.errorKind);
          return d.called ? `「${d.expected}」解析失败${et ? '（' + et + '）' : ''}` : `未对「${d.expected}」调用 resolve_place`;
        }).join('；'));
      }
    }

    if ((c.expectArgs || []).length && cr.checkArgs) {
      te.argsDetail = c.expectArgs.map(spec => {
        const calls = n.toolSteps.filter(s => s.name === spec.op);
        const ok = calls.some(s => { const a = u.coerceArgs(s.args); return Object.entries(spec.args || {}).every(([k, ev]) => k in a && u.matchValue(a[k], ev)); });
        return { op: spec.op, expected: spec.args, ok, found: calls.length > 0, actual: calls[0] ? u.coerceArgs(calls[0].args) : null };
      });
      te.argsOk = te.argsDetail.every(d => d.ok);
      const bad = te.argsDetail.filter(d => d.found && !d.ok);
      if (bad.length) add('args_mismatch', 'fail', bad.map(d => `${d.op} 期望 ${JSON.stringify(d.expected)}，实际 ${JSON.stringify(d.actual)}`).join('；'));
    }

    if ((c.expectResults || []).length && cr.checkResults) {
      // 期望结果必须真正拿到：算子被调用但失败/没有返回数值 → result_mismatch 失败；
      // 算子完全没被调用属于 missing_op，不再重复计入结果 KPI 分母（status = na）。
      te.resultsDetail = c.expectResults.map(spec => {
        const calls = n.toolSteps.filter(s => s.name === spec.op);
        const vals = calls.filter(s => !s.bad).map(s => numOf(u.isObj(s.result) ? s.result.result : null)).filter(v => v != null);
        const found = vals.length > 0;
        const called = calls.length > 0;
        const ok = found && vals.some(v => (spec.min == null || v >= spec.min) && (spec.max == null || v <= spec.max));
        const status = ok ? 'pass' : (called ? 'fail' : 'na');
        return { op: spec.op, min: spec.min, max: spec.max, values: vals, ok: ok ? true : (status === 'na' ? null : false), found, called, failedCalls: calls.filter(s => s.bad).length, status };
      });
      const applicable = te.resultsDetail.filter(d => d.status !== 'na');
      te.resultsOk = applicable.length ? applicable.every(d => d.status === 'pass') : null;
      const bad = te.resultsDetail.filter(d => d.status === 'fail');
      if (bad.length) add('result_mismatch', 'fail', bad.map(d => {
        if (!d.found) return `${d.op} 未获得成功的数值结果（期望落在 [${d.min ?? '−∞'}, ${d.max ?? '+∞'}]，实际调用 ${d.failedCalls || 1} 次失败或未返回数值）`;
        return `${d.op} 结果 ${d.values.map(v => u.fmtNum(v, 2)).join('/')} 不在合理范围 [${d.min ?? '−∞'}, ${d.max ?? '+∞'}]`;
      }).join('；'));
    }

    const ans = n.answer;
    if (((c.answerAll || []).length || (c.answerAny || []).length) && cr.checkAnswer) {
      const allOk = (c.answerAll || []).every(p => u.regexOf(p).test(ans));
      const anyOk = !(c.answerAny || []).length || c.answerAny.some(p => u.regexOf(p).test(ans));
      te.answerOk = allOk && anyOk;
      if (!te.answerOk) add('answer_mismatch', 'fail', '回答未包含期望内容：' + [...(allOk ? [] : c.answerAll), ...(anyOk ? [] : ['任一 ' + c.answerAny.join(' / ')])].join('；'));
    }
    if ((c.refAny || []).length && cr.checkRef) {
      te.refOk = c.refAny.some(p => u.regexOf(p).test(ans));
      if (!te.refOk) add('answer_mismatch', 'fail', '回答未出现参考数值：' + c.refAny.join(' / '));
    }
    if (cr.checkAnswerNums) {
      const issues = checkAnswerNumericConsistency(n);
      if (issues.length) {
        te.answerNumIssues = issues;
        add('answer_number_mismatch', 'warn', '回答中的带单位数值未在算子结果中找到：' + issues.map(i => i.text).join('、'));
      }
    }

    if (ctx && ctx.opToTitles && (groups.length || (c.expectKb || []).length)) {
      const explicit = c.expectKb || [];
      const required = explicit.length ? explicit : u.unique(groups.flat().flatMap(op => ctx.opToTitles[op] || []));
      const titles = n.kbHits.map(h => String(h.title || ''));
      const covered = explicit.length > 0 || required.length > 0;
      const hit = required.some(rq => titles.some(t => (explicit.length ? t.toLowerCase().includes(rq.toLowerCase()) : t === rq)));
      te.kb = { covered, hit, titles, required };
      if (!hit) add('kb_miss', cr.kbInFlow ? 'fail' : 'warn', covered ? `未检索到：${required.slice(0, 3).join('、')}` : '知识库中暂无对应条目（完整度缺口）');
    }

    if (cr.slowMs && te.latencyMs > cr.slowMs) add('slow', 'warn', `耗时 ${u.fmtMs(te.latencyMs)}`);
    return finish(te);
  }

  function finish(te) {
    const fails = te.reasons.filter(r => r.level === 'fail').sort((a, b) => FAIL[a.key].order - FAIL[b.key].order);
    te.pass = te.ok && fails.length === 0;
    te.primary = fails.length ? fails[0].key : null;
    return te;
  }

  function summarize(trials, cr, ctx) {
    const criteria = { ...DEFAULT_CRITERIA, ...(cr || {}) };
    const tes = trials.map(t => evalTrial(t, criteria, ctx));
    const total = tes.length;
    const withResp = tes.filter(t => t.ok);
    const cnt = fn => tes.filter(fn).length;

    const opDen = tes.filter(t => t.opHit !== null);
    const placeDen = tes.filter(t => t.placeOk !== null);
    const argsDen = tes.filter(t => t.argsOk !== null);
    const resDen = tes.filter(t => t.resultsOk !== null);
    const ansDen = tes.filter(t => t.answerOk !== null);
    const kbDen = tes.filter(t => t.kb && t.kb.covered);

    let tp = 0, expTotal = 0, calledTotal = 0;
    opDen.forEach(t => {
      expTotal += t.expectGroups.length;
      tp += t.expectGroups.length - t.missing.length;
      const exp = new Set(t.expectGroups.flat());
      calledTotal += u.unique(t.called).filter(x => exp.has(x)).length + t.extra.length;
    });

    const status = {
      completed: cnt(t => t.ok && t.finalStatus === 'completed'),
      partial: cnt(t => t.ok && t.finalStatus === 'partial'),
      failed: cnt(t => t.ok && !t.success),
      error: cnt(t => !t.ok),
    };

    const lat = u.stats(withResp.map(t => t.latencyMs));
    const tool = u.stats(withResp.map(t => t.toolCount));
    const toolMs = u.mean(withResp.map(t => t.toolMs));
    const timeBreak = { tool: toolMs, other: Math.max(0, lat.mean - toolMs) };

    const byCat = Object.entries(u.groupBy(tes, t => t.category || '未分类')).map(([category, list]) => {
      const od = list.filter(t => t.opHit !== null), pd = list.filter(t => t.placeOk !== null);
      return {
        category, total: list.length, pass: list.filter(t => t.pass).length,
        flow: list.filter(t => t.pass).length / list.length,
        op: od.length ? od.filter(t => t.opHit).length / od.length : null,
        place: pd.length ? pd.filter(t => t.placeOk).length / pd.length : null,
        latency: u.mean(list.filter(t => t.ok).map(t => t.latencyMs)),
      };
    });

    const opStat = {};
    const slot = k => (opStat[k] = opStat[k] || { op: k, expected: 0, hit: 0, calls: 0, errors: 0 });
    tes.forEach(t => {
      t.expectGroups.forEach(g => { const s = slot(groupLabel(g)); s.expected++; if (!t.missing.includes(g)) s.hit++; });
      if (t.norm) t.norm.toolSteps.forEach(st => { const s = slot(st.name || '(未知)'); s.calls++; if (st.bad) s.errors++; });
    });
    const byOperator = Object.values(opStat).sort((a, b) => b.expected - a.expected || b.calls - a.calls);

    const dist = {};
    tes.filter(t => !t.pass).forEach(t => { const k = t.primary || 'unknown'; (dist[k] = dist[k] || []).push(t.key); });
    const failures = FAIL_META.filter(m => dist[m.key]).map(m => ({ key: m.key, label: m.label, color: m.color, count: dist[m.key].length, keys: dist[m.key] }));
    const warns = {};
    tes.forEach(t => t.reasons.filter(r => r.level === 'warn').forEach(r => { (warns[r.key] = warns[r.key] || []).push(t.key); }));
    const anyReason = {};
    tes.forEach(t => u.unique(t.reasons.map(r => r.key)).forEach(k => { (anyReason[k] = anyReason[k] || []).push(t.key); }));

    let repeats = null;
    const byCase = u.groupBy(tes, t => t.caseId);
    if (tes.some(t => t.repeat > 1)) {
      const groups = Object.values(byCase);
      repeats = {
        k: Math.max(...tes.map(t => t.repeat)),
        cases: groups.length,
        passAny: groups.filter(g => g.some(t => t.pass)).length / groups.length,
        passAll: groups.filter(g => g.every(t => t.pass)).length / groups.length,
        consistent: groups.filter(g => g.every(t => t.pass === g[0].pass)).length / groups.length,
      };
    }

    // 纠错质量：辅助指标，只做统计，不参与 pass/fail 判定
    let cAttempts = 0, cResolved = 0, cUnresolved = 0, firstOk = 0, firstTotal = 0, trialsWithCorr = 0, trialsUnres = 0;
    withResp.forEach(t => {
      const cs = t.correctionStats || { attempts: 0, resolved: 0, unresolved: 0 };
      cAttempts += cs.attempts; cResolved += cs.resolved; cUnresolved += cs.unresolved;
      if (cs.attempts > 0) trialsWithCorr++;
      if (cs.unresolved > 0) trialsUnres++;
      const seen = new Set();
      t.norm.toolSteps.forEach(st => {
        const op = st.name || '';
        if (seen.has(op)) return;
        seen.add(op);
        firstTotal++;
        if (!(st.bad || (u.isObj(st.result) && st.result.success === false))) firstOk++;
      });
    });
    const correction = {
      attempts: cAttempts, resolved: cResolved, unresolved: cUnresolved,
      firstCallOkRate: firstTotal ? firstOk / firstTotal : null,
      resolveRate: cAttempts ? cResolved / cAttempts : null,
      trialsWithCorrection: trialsWithCorr, trialsUnresolved: trialsUnres,
    };

    return {
      criteria, tes, total,
      pass: cnt(t => t.pass),
      kpi: {
        flow: ratio(cnt(t => t.pass), total),
        op: ratio(opDen.filter(t => t.opHit).length, opDen.length),
        place: ratio(placeDen.filter(t => t.placeOk).length, placeDen.length),
        args: ratio(argsDen.filter(t => t.argsOk).length, argsDen.length),
        results: ratio(resDen.filter(t => t.resultsOk).length, resDen.length),
        answer: ratio(ansDen.filter(t => t.answerOk).length, ansDen.length),
        kb: ratio(kbDen.filter(t => t.kb.hit).length, kbDen.length),
        kbGap: tes.filter(t => t.kb && !t.kb.covered).length,
        kbNonEmpty: ratio(withResp.filter(t => t.norm.kbHits.length > 0).length, withResp.length),
        api: ratio(cnt(t => t.ok && t.success), total),
        completed: ratio(status.completed, total),
      },
      opMicro: { tp, expected: expTotal, called: calledTotal, recall: expTotal ? tp / expTotal : null, precision: calledTotal ? tp / calledTotal : null },
      status, latency: lat, toolCount: tool, timeBreak, byCategory: byCat, byOperator, failures, warns, anyReason, repeats,
      correction,
      redundantTrials: cnt(t => t.redundant > 0), extraTrials: cnt(t => t.extra.length > 0),
      failedTrials: tes.filter(t => !t.pass),
      models: u.unique(withResp.map(t => t.norm.meta.model).filter(Boolean)),
    };
  }

  function suggestions(summary) {
    return summary.failures.map(f => ({ ...FAIL[f.key], count: f.count, keys: f.keys }))
      .concat(Object.keys(summary.warns).filter(k => !summary.failures.some(f => f.key === k)).map(k => ({ ...FAIL[k], count: summary.warns[k].length, keys: summary.warns[k], warn: true })));
  }

  S.evaluator = { FAIL, FAIL_META, DEFAULT_CRITERIA, parseGroup, groupLabel, orderedSubsequence, checkAnswerNumericConsistency, evalTrial, summarize, suggestions };
})(window.STA = window.STA || {});
