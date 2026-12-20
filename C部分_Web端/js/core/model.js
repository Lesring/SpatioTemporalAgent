/* 响应模型：后端响应归一化与 schema 契约校验。
 *
 * 【自主实现】
 * 工具步骤/知识命中/元数据提取、状态归一化、响应校验和 mock 判断。
 *
 * 【第三方依赖】
 * 无（纯 JavaScript）。
 */
(function (S) {
  'use strict';
  const u = S.util;

  const STEP_TYPES = ['kb_retrieve', 'tool_call', 'llm_answer', 'error'];
  const STEP_STATUS = ['ok', 'error', 'skipped'];
  const FINAL = ['completed', 'partial', 'failed', 'pending'];
  const TOOL_MODES = ['step_serial', 'batch_serial', 'batch_parallel'];
  const TOOL_MODE_LABELS = {
    step_serial: '逐步串行',
    batch_serial: '同轮串行',
    batch_parallel: '同轮并行',
    experience: '经验快路径',
  };

  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : 0);

  // 把任意（可能残缺的）后端响应整理成前端稳定使用的视图模型；不会改动原始 JSON
  function normalize(raw) {
    const r = u.isObj(raw) ? raw : {};
    const proc = u.isObj(r.process) ? r.process : {};
    const meta = u.isObj(r.meta) ? r.meta : {};
    const parallelMeta = u.isObj(meta.parallel) ? meta.parallel : null;
    const rawToolMode = meta.tool_mode || (parallelMeta && parallelMeta.mode) || '';
    const experienceHit = meta.experience_hit === true;
    const toolMode = experienceHit
      ? 'experience'
      : TOOL_MODES.includes(rawToolMode)
      ? rawToolMode
      : parallelMeta && typeof parallelMeta.enabled === 'boolean'
        ? (parallelMeta.enabled ? 'batch_parallel' : 'step_serial')
        : null;
    const toolExecutions = [];
    if (parallelMeta && Array.isArray(parallelMeta.rounds)) {
      parallelMeta.rounds.forEach((round, i) => {
        if (!u.isObj(round)) return;
        const count = Math.max(0, Math.floor(num(round.count)));
        for (let j = 0; j < count; j++) {
          toolExecutions.push({
            round: i + 1,
            parallel: round.parallel === true,
            mode: toolMode,
            count,
            position: j + 1,
            first: j === 0,
            workers: num(round.workers),
            wallMs: num(round.wall_ms),
            sumMs: num(round.sum_ms),
            speedup: num(round.speedup),
          });
        }
      });
    }
    let toolExecutionIndex = 0;
    const steps = (Array.isArray(proc.steps) ? proc.steps : []).map((s, i) => {
      const st = u.isObj(s) ? s : {};
      const status = st.status || 'ok';
      const type = st.type || 'tool_call';
      return {
        idx: i,
        step: st.step ?? i + 1,
        type,
        status,
        name: st.name || '',
        args: u.isObj(st.args) ? st.args : {},
        result: st.result === undefined ? null : st.result,
        message: st.message || '',
        elapsedMs: num(st.elapsed_ms),
        bad: status === 'error' || type === 'error',
        skipped: status === 'skipped',
        execution: type === 'tool_call' ? (toolExecutions[toolExecutionIndex++] || null) : null,
      };
    });
    const toolSteps = steps.filter(s => s.type === 'tool_call');
    const metaOps = Array.isArray(meta.operator_names) ? meta.operator_names.filter(Boolean) : [];
    const calledOps = toolSteps.length ? toolSteps.map(s => s.name).filter(Boolean) : metaOps;
    const success = typeof r.success === 'boolean' ? r.success : !!r.answer;
    const placeCalls = toolSteps.filter(s => s.name === 'resolve_place').map(s => {
      const res = u.isObj(s.result) ? s.result : {};
      const out = u.isObj(res.result) ? res.result : {};
      const errorType = res.error_type || res.error_kind || '';
      return {
        place: String(u.coerce(s.args.place ?? s.args.name ?? s.args.query) ?? ''),
        ok: !s.bad && res.success !== false,
        name: out.name || '',
        lat: out.lat,
        lon: out.lon,
        source: res.source || '',
        errorKind: errorType, // 兼容旧字段名
        errorType,
        errorSource: res.error_source || '',
        retryable: typeof res.retryable === 'boolean' ? res.retryable : null,
        handledBy: res.handled_by || '',
        hint: res.hint || '',
        candidates: Array.isArray(res.candidates) ? res.candidates.filter(u.isObj) : [],
        error: res.error || '',
      };
    });
    // 纠错可见性：同一算子在「更晚的一轮」用修改后的参数再次调用且成功，才算一次已解决纠错。
    // - 同一轮并行发出的多个调用彼此独立，不算纠错；
    // - 参数未变不是修正（与 excessive_retry 一致）；
    // - error_source=user/system 或 retryable=false 的失败不可重试，不计为已解决。
    const callBad = s => s.bad || (u.isObj(s.result) && s.result.success === false);
    const roundOf = s => (s.execution && Number.isFinite(s.execution.round) ? s.execution.round : null);
    const retryAllowed = res => {
      const source = res.error_source || '';
      const retryable = typeof res.retryable === 'boolean' ? res.retryable : null;
      return !(source === 'user' || source === 'system' || retryable === false);
    };
    const corrections = [];
    const pendingFails = new Map();
    toolSteps.forEach(s => {
      const op = s.name || '';
      const round = roundOf(s);
      if (callBad(s)) {
        if (!pendingFails.has(op)) {
          const res = u.isObj(s.result) ? s.result : {};
          pendingFails.set(op, {
            failedStep: s.idx,
            failedRound: round,
            argsKey: u.canonical(u.coerceArgs(s.args)),
            errorType: res.error_type || res.error_kind || '',
            errorSource: res.error_source || '',
            retryable: typeof res.retryable === 'boolean' ? res.retryable : null,
            allowed: retryAllowed(res),
          });
        }
        return;
      }
      const p = pendingFails.get(op);
      if (!p) return;
      const argsKey = u.canonical(u.coerceArgs(s.args));
      const argsChanged = argsKey !== p.argsKey;
      const roundsKnown = p.failedRound !== null && round !== null;
      if (roundsKnown && round === p.failedRound) return; // 同轮并行调用，不是重试
      if (!p.allowed || !argsChanged) return; // 非 llm 错误或原样重试不算修正
      pendingFails.delete(op);
      corrections.push({
        operator: op,
        failedStep: p.failedStep,
        retriedStep: s.idx,
        resolved: true,
        errorType: p.errorType,
        errorSource: p.errorSource,
        argsChanged,
        failedRound: p.failedRound,
        retryRound: round,
      });
    });
    pendingFails.forEach((p, op) => corrections.push({
      operator: op, failedStep: p.failedStep, retriedStep: null, resolved: false,
      errorType: p.errorType, errorSource: p.errorSource, argsChanged: false,
      failedRound: p.failedRound, retryRound: null,
    }));
    corrections.sort((a, b) => a.failedStep - b.failedStep);
    const correctionStats = {
      attempts: corrections.length,
      resolved: corrections.filter(c => c.resolved).length,
      unresolved: corrections.filter(c => !c.resolved).length,
    };
    const rawErrorInfo = u.isObj(meta.error_info) ? meta.error_info : null;
    const errorInfo = rawErrorInfo ? {
      errorType: rawErrorInfo.error_type || '',
      errorSource: rawErrorInfo.error_source || '',
      retryable: typeof rawErrorInfo.retryable === 'boolean' ? rawErrorInfo.retryable : null,
      handledBy: rawErrorInfo.handled_by || '',
      error: rawErrorInfo.error || '',
      hint: rawErrorInfo.hint || '',
    } : null;
    return {
      raw: r,
      schemaVersion: r.schema_version || '',
      id: r.id == null ? '' : String(r.id),
      success,
      answer: typeof r.answer === 'string' ? r.answer : '',
      error: r.error == null ? null : String(r.error),
      finalStatus: proc.final_status || (success ? 'completed' : 'failed'),
      steps,
      toolSteps,
      toolErrors: toolSteps.filter(s => s.bad),
      corrections,
      correctionStats,
      placeCalls,
      kbHits: Array.isArray(proc.kb_hits) ? proc.kb_hits.filter(u.isObj) : [],
      kbContext: typeof proc.kb_context === 'string' ? proc.kb_context : '',
      guard: u.isObj(meta.guard) ? meta.guard : null,
      calledOps,
      meta: {
        elapsedMs: num(meta.elapsed_ms),
        model: meta.model || '',
        toolCallCount: meta.tool_call_count == null ? toolSteps.length : num(meta.tool_call_count),
        toolMode,
        llmCallCount: meta.llm_call_count == null
          ? (parallelMeta && Array.isArray(parallelMeta.rounds) ? parallelMeta.rounds.length + 1 : null)
          : num(meta.llm_call_count),
        serialToolCallsTrimmed: num(meta.serial_tool_calls_trimmed),
        operatorNames: metaOps,
        maxCorrections: meta.max_corrections == null ? null : num(meta.max_corrections),
        experienceHit,
        experienceRule: typeof meta.experience_rule === 'string' ? meta.experience_rule : '',
        experienceFormula: Array.isArray(meta.experience_formula) ? meta.experience_formula : [],
        sessionId: typeof meta.session_id === 'string' ? meta.session_id : '',
        sessionTurns: num(meta.session_turns),
        traceback: meta.traceback || '',
        errorInfo,
        parallel: parallelMeta ? {
          enabled: typeof parallelMeta.enabled === 'boolean' ? parallelMeta.enabled : null,
          mode: toolMode,
          workers: num(parallelMeta.workers),
          rounds: Array.isArray(parallelMeta.rounds) ? parallelMeta.rounds : [],
          parallelBatches: num(parallelMeta.parallel_batches),
          toolWallMs: num(parallelMeta.tool_wall_ms),
          toolSumMs: num(parallelMeta.tool_sum_ms),
          toolSpeedup: num(parallelMeta.tool_speedup),
        } : null,
      },
    };
  }

  // 对照接口契约 §3 校验响应结构，供「联调自检」与告警使用
  function validate(raw) {
    const issues = [];
    const add = (level, path, msg) => issues.push({ level, path, msg });
    if (!u.isObj(raw)) { add('error', '$', '响应不是 JSON 对象'); return issues; }
    const need = (obj, key, type, path, level = 'error') => {
      const v = obj[key];
      const t = Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v;
      const ok = type.split('|').includes(t);
      if (!ok) add(level, path + key, `类型应为 ${type}，实际为 ${v === undefined ? '缺失' : t}`);
      return ok;
    };
    if (raw.schema_version !== '1.0') add(raw.schema_version ? 'warn' : 'error', 'schema_version', `期望 "1.0"，实际 ${JSON.stringify(raw.schema_version)}`);
    need(raw, 'id', 'string', '');
    need(raw, 'success', 'boolean', '');
    need(raw, 'answer', 'string', '');
    need(raw, 'error', 'string|null', '');
    if (need(raw, 'process', 'object', '')) {
      const p = raw.process;
      need(p, 'kb_context', 'string', 'process.', 'warn');
      if (need(p, 'kb_hits', 'array', 'process.')) {
        p.kb_hits.forEach((h, i) => { if (!u.isObj(h) || typeof h.title !== 'string') add('warn', `process.kb_hits[${i}]`, '条目应含 title 字符串'); });
      }
      if (!FINAL.includes(p.final_status)) add('error', 'process.final_status', `应为 ${FINAL.join('|')}，实际 ${JSON.stringify(p.final_status)}`);
      if (need(p, 'steps', 'array', 'process.')) {
        p.steps.forEach((s, i) => {
          const path = `process.steps[${i}].`;
          if (!u.isObj(s)) { add('error', path, '步骤应为对象'); return; }
          need(s, 'step', 'number', path);
          if (!STEP_TYPES.includes(s.type)) add('error', path + 'type', `应为 ${STEP_TYPES.join('|')}，实际 ${JSON.stringify(s.type)}`);
          if (!STEP_STATUS.includes(s.status)) add('error', path + 'status', `应为 ${STEP_STATUS.join('|')}，实际 ${JSON.stringify(s.status)}`);
          need(s, 'name', 'string', path, 'warn');
          need(s, 'args', 'object', path, 'warn');
          need(s, 'message', 'string', path, 'warn');
          need(s, 'elapsed_ms', 'number', path, 'warn');
          if (s.step !== i + 1) add('warn', path + 'step', `步骤序号应连续（期望 ${i + 1}，实际 ${s.step}）`);
        });
        if (p.steps.length && p.steps[0].type !== 'kb_retrieve' && p.steps[0].type !== 'error') add('warn', 'process.steps[0]', '首步通常为 kb_retrieve');
      }
    }
    if (need(raw, 'meta', 'object', '')) {
      need(raw.meta, 'elapsed_ms', 'number', 'meta.');
      need(raw.meta, 'model', 'string', 'meta.', 'warn');
      if (raw.success) {
        need(raw.meta, 'tool_call_count', 'number', 'meta.', 'warn');
        need(raw.meta, 'operator_names', 'array', 'meta.', 'warn');
      }
      if (raw.meta.error_info !== undefined) {
        const ei = raw.meta.error_info;
        if (!u.isObj(ei)) add('warn', 'meta.error_info', '应为对象');
        else {
          ['error_type', 'error_source', 'error', 'hint'].forEach(k => need(ei, k, 'string', 'meta.error_info.', 'warn'));
          if (ei.error_source && !['system', 'llm', 'user'].includes(ei.error_source)) add('warn', 'meta.error_info.error_source', `应为 system|llm|user，实际 ${JSON.stringify(ei.error_source)}`);
          if (ei.handled_by && !['program', 'llm'].includes(ei.handled_by)) add('warn', 'meta.error_info.handled_by', `应为 program|llm，实际 ${JSON.stringify(ei.handled_by)}`);
          if (typeof ei.retryable !== 'boolean') add('warn', 'meta.error_info.retryable', '应为 boolean');
        }
      }
      if (raw.meta.guard !== undefined) {
        const g = raw.meta.guard;
        if (!u.isObj(g)) add('warn', 'meta.guard', '应为对象');
        else {
          if (typeof g.blocked !== 'boolean') add('warn', 'meta.guard.blocked', '应为 boolean');
          if (g.category !== undefined && !['ok', 'empty', 'symbols', 'too_long', 'prompt_injection', 'unauthorized'].includes(g.category)) {
            add('warn', 'meta.guard.category', `未知守卫类别：${JSON.stringify(g.category)}`);
          }
          need(g, 'reason', 'string', 'meta.guard.', 'warn');
          need(g, 'message', 'string', 'meta.guard.', 'warn');
          need(g, 'original_length', 'number', 'meta.guard.', 'warn');
          if (g.blocked === true && raw.success === true) add('warn', 'meta.guard.blocked', '守卫拦截时 success 应为 false');
        }
      }
      if (raw.meta.experience_hit !== undefined && typeof raw.meta.experience_hit !== 'boolean') add('warn', 'meta.experience_hit', '应为 boolean');
      if (raw.meta.session_id !== undefined && typeof raw.meta.session_id !== 'string') add('warn', 'meta.session_id', '应为 string');
      if (raw.meta.session_turns !== undefined && typeof raw.meta.session_turns !== 'number') add('warn', 'meta.session_turns', '应为 number');
      if (raw.meta.max_corrections !== undefined && typeof raw.meta.max_corrections !== 'number') add('warn', 'meta.max_corrections', '应为 number');
    }
    if (u.isObj(raw.process) && Array.isArray(raw.process.steps) && u.isObj(raw.meta)) {
      const tools = raw.process.steps.filter(s => s && s.type === 'tool_call');
      if (typeof raw.meta.tool_call_count === 'number' && raw.meta.tool_call_count !== tools.length) add('warn', 'meta.tool_call_count', `与 tool_call 步骤数不一致（${raw.meta.tool_call_count} vs ${tools.length}）`);
      if (Array.isArray(raw.meta.operator_names) && u.canonical(raw.meta.operator_names) !== u.canonical(tools.map(s => s.name))) add('warn', 'meta.operator_names', '与 tool_call 步骤的算子名顺序不一致');
    }
    if (raw.success === false) {
      if (raw.error == null) add('warn', 'error', 'success=false 时 error 应有文案');
      if (u.isObj(raw.process) && raw.process.final_status !== 'failed') add('warn', 'process.final_status', 'success=false 时应为 failed');
    }
    return issues;
  }

  S.model = {
    STEP_TYPES, STEP_STATUS, FINAL, TOOL_MODES, TOOL_MODE_LABELS, normalize, validate,
    isMock: model => /^mock/i.test(String(model || '')),
    stepLabel: { kb_retrieve: '知识库检索', tool_call: '算子调用', llm_answer: '生成回答', error: '异常' },
    statusLabel: { completed: '已完成', partial: '部分完成', failed: '执行失败', pending: '等待中' },
  };
})(window.STA = window.STA || {});
