(function (S) {
  'use strict';
  const u = S.util;

  const STEP_TYPES = ['kb_retrieve', 'tool_call', 'llm_answer', 'error'];
  const STEP_STATUS = ['ok', 'error', 'skipped'];
  const FINAL = ['completed', 'partial', 'failed', 'pending'];

  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : 0);

  // 把任意（可能残缺的）B 响应整理成前端稳定使用的视图模型；不会改动原始 JSON
  function normalize(raw) {
    const r = u.isObj(raw) ? raw : {};
    const proc = u.isObj(r.process) ? r.process : {};
    const meta = u.isObj(r.meta) ? r.meta : {};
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
      };
    });
    const toolSteps = steps.filter(s => s.type === 'tool_call');
    const metaOps = Array.isArray(meta.operator_names) ? meta.operator_names.filter(Boolean) : [];
    const calledOps = toolSteps.length ? toolSteps.map(s => s.name).filter(Boolean) : metaOps;
    const success = typeof r.success === 'boolean' ? r.success : !!r.answer;
    const placeCalls = toolSteps.filter(s => s.name === 'resolve_place').map(s => {
      const res = u.isObj(s.result) ? s.result : {};
      const out = u.isObj(res.result) ? res.result : {};
      return {
        place: String(u.coerce(s.args.place ?? s.args.name ?? s.args.query) ?? ''),
        ok: !s.bad && res.success !== false,
        name: out.name || '',
        lat: out.lat,
        lon: out.lon,
        source: res.source || '',
        errorKind: res.error_kind || '',
        error: res.error || '',
      };
    });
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
      placeCalls,
      kbHits: Array.isArray(proc.kb_hits) ? proc.kb_hits.filter(u.isObj) : [],
      kbContext: typeof proc.kb_context === 'string' ? proc.kb_context : '',
      calledOps,
      meta: {
        elapsedMs: num(meta.elapsed_ms),
        model: meta.model || '',
        toolCallCount: meta.tool_call_count == null ? toolSteps.length : num(meta.tool_call_count),
        operatorNames: metaOps,
        traceback: meta.traceback || '',
      },
    };
  }

  // 对照 ABC 对接指南 §3 校验响应结构，供「联调自检」与告警使用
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
    STEP_TYPES, STEP_STATUS, FINAL, normalize, validate,
    isMock: model => /^mock/i.test(String(model || '')),
    stepLabel: { kb_retrieve: '知识库检索', tool_call: '算子调用', llm_answer: '生成回答', error: '异常' },
    statusLabel: { completed: '已完成', partial: '部分完成', failed: '执行失败', pending: '等待中' },
  };
})(window.STA = window.STA || {});
