/* 页面状态与持久化：设置、评测记录、会话、知识库和运行控制。
 *
 * 【自主实现】
 * 状态管理、IndexedDB/localStorage 持久化、评测运行与中止、
 * 工具模式校验、会话请求和知识库同步。
 *
 * 【第三方依赖】
 * Vue 3（reactive / computed / watch / markRaw）。
 */
(function (S) {
  'use strict';
  const { reactive, computed, watch, markRaw } = Vue;
  const u = S.util;

  const DEFAULT_SETTINGS = {
    baseUrl: 'http://127.0.0.1:8000',
    timeoutSec: 120,
    mode: 'batch', // batch | single
    toolMode: 'batch_parallel',
    batchSize: 8,
    concurrency: 2,
    repeats: 1,
    theme: 'auto',
    basemap: 'auto',
    basemapV: 2,
    animate: true,
    autoHealth: true,
    sessionEnabled: false, // 多轮会话，关闭时与旧版单轮请求完全一致
    experienceMode: 'auto', // 经验快路径 auto（跟随后端）| on | off
    modelProfile: '', // 模型 profile；空字符串表示使用后端 default_profile
  };

  const lsGet = (k, d) => { try { const v = localStorage.getItem('sta.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem('sta.' + k, JSON.stringify(v)); return true; } catch (e) { return false; } };
  const normalizeSettings = saved => {
    const source = u.isObj(saved) ? saved : {};
    const compatible = source.basemapV === 2
      ? source
      : { ...source, basemap: 'auto', basemapV: 2 };
    const settings = { ...DEFAULT_SETTINGS, ...compatible };
    if (!S.model.TOOL_MODES.includes(source.toolMode)) {
      settings.toolMode = typeof source.parallelTools === 'boolean'
        ? source.parallelTools ? 'batch_parallel' : 'step_serial'
        : DEFAULT_SETTINGS.toolMode;
    }
    if (!['auto', 'on', 'off'].includes(settings.experienceMode)) settings.experienceMode = 'auto';
    if (typeof settings.modelProfile !== 'string') settings.modelProfile = '';
    settings.sessionEnabled = settings.sessionEnabled === true;
    delete settings.parallelTools;
    return settings;
  };
  const reportedToolMode = raw => {
    const meta = raw && raw.meta;
    if (!u.isObj(meta)) return null;
    if (meta.experience_hit === true || meta.tool_mode === 'experience') return 'experience';
    if (S.model.TOOL_MODES.includes(meta.tool_mode)) return meta.tool_mode;
    const mode = meta.parallel && meta.parallel.mode;
    if (S.model.TOOL_MODES.includes(mode)) return mode;
    if (meta.parallel && typeof meta.parallel.enabled === 'boolean') {
      return meta.parallel.enabled ? 'batch_parallel' : 'step_serial';
    }
    return null;
  };
  const normalizeRunToolMode = run => {
    if (S.model.TOOL_MODES.includes(run.toolMode)) return run.toolMode;
    if (typeof run.parallelTools === 'boolean') {
      run.toolMode = run.parallelTools ? 'batch_parallel' : 'step_serial';
    } else {
      const trial = (run.trials || []).find(t => t.raw);
      run.toolMode = reportedToolMode(trial && trial.raw);
    }
    return run.toolMode;
  };
  const toolModeCheck = (run, expectedMode) => {
    const reportedModes = (run.trials || [])
      .filter(t => t.raw && !(t.raw.meta && t.raw.meta.guard && t.raw.meta.guard.blocked))
      .map(t => reportedToolMode(t.raw));
    const reported = reportedModes.length === 0 ? null : reportedModes.every(v => v !== null);
    return {
      toolModeReported: reported,
      toolModeVerified: reported === true && reportedModes.every(v => v === expectedMode || v === 'experience'),
    };
  };

  // ---- IndexedDB：历史与评测记录（体积较大，不放 localStorage）----
  const idb = (() => {
    let dbp = null;
    const open = () => dbp || (dbp = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB 不可用'));
      const r = indexedDB.open('sta-c-part', 1);
      r.onupgradeneeded = () => { const db = r.result; db.createObjectStore('history', { keyPath: 'id' }); db.createObjectStore('runs', { keyPath: 'id' }); };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    }));
    const tx = async (store, mode, fn) => {
      const db = await open();
      return new Promise((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        t.oncomplete = () => resolve(req ? req.result : undefined);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      });
    };
    return {
      all: store => tx(store, 'readonly', s => s.getAll()),
      put: (store, v) => tx(store, 'readwrite', s => s.put(JSON.parse(JSON.stringify(v)))),
      del: (store, k) => tx(store, 'readwrite', s => s.delete(k)),
      clear: store => tx(store, 'readwrite', s => s.clear()),
    };
  })();

  const state = reactive({
    settings: normalizeSettings(lsGet('settings', {})),
    criteria: { ...S.evaluator.DEFAULT_CRITERIA, ...lsGet('criteria', {}) },
    testset: (() => {
      const saved = lsGet('testset', null);
      if (Array.isArray(saved)) return saved.map(S.testset.normalizeCase);
      return S.testset.defaults();
    })(),
    conn: { status: 'unknown', health: null, error: '', checkedAt: 0, checking: false },
    modelProfiles: [],
    modelProfilesDefault: '',
    modelProfilesLoaded: false,
    modelProfilesLoading: false,
    modelProfilesError: '',
    ops: { loaded: false, loading: false, names: [], schemas: [], error: '' },
    kb: (() => {
      const saved = lsGet('kb', null);
      const base = { items: S.kbSnapshot.items.map(x => ({ ...x })), source: 'snapshot', fileName: '', loadedAt: 0, extraPlanned: '' };
      if (saved && Array.isArray(saved.items) && saved.items.length) return { ...base, ...saved };
      return base;
    })(),
    ask: { query: lsGet('lastQuery', ''), running: false, startedAt: 0, error: '', current: null, history: [], sessionId: '' },
    selfcheck: { running: false, ts: 0, mode: '', results: [] },
    evalState: { running: false, stopping: false, progress: { done: 0, total: 0, phase: '' }, runs: [], selectedRunId: null, compareIds: [], error: '' },
    ui: { page: 'ask', evalTab: 'testset', sideOpen: false, askDraft: '' },
    toasts: [],
    persist: { ok: true, msg: '' },
  });

  // ---------- 持久化 ----------
  watch(() => state.settings, v => lsSet('settings', v), { deep: true });
  watch(() => state.criteria, v => lsSet('criteria', v), { deep: true });
  watch(() => state.testset, v => lsSet('testset', v), { deep: true });
  watch(() => state.kb, v => lsSet('kb', { items: v.items, source: v.source, fileName: v.fileName, loadedAt: v.loadedAt, extraPlanned: v.extraPlanned }), { deep: true });
  watch(() => state.ask.query, v => lsSet('lastQuery', v));
  watch(() => state.settings.baseUrl, () => {
    // 换后端地址后，模型 profile 列表必须重新拉取；旧的 profile id 不能跨服务端复用。
    state.modelProfilesLoaded = false;
    state.modelProfiles = [];
    state.modelProfilesDefault = '';
    state.modelProfilesError = '';
    state.settings.modelProfile = '';
  });

  S.api.configure({ getBase: () => state.settings.baseUrl, getTimeoutMs: () => Math.max(5, state.settings.timeoutSec) * 1000 });

  // ---------- 提示 ----------
  let toastSeq = 0;
  function toast(msg, type = 'info', ms = 3600) {
    const t = { id: ++toastSeq, msg: String(msg), type };
    state.toasts.push(t);
    setTimeout(() => { const i = state.toasts.findIndex(x => x.id === t.id); if (i >= 0) state.toasts.splice(i, 1); }, ms);
  }

  // ---------- 主题 ----------
  const mq = typeof matchMedia !== 'undefined' ? matchMedia('(prefers-color-scheme: dark)') : null;
  function applyTheme() {
    const t = state.settings.theme;
    const dark = t === 'dark' || (t === 'auto' && mq && mq.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  }
  watch(() => state.settings.theme, applyTheme);
  if (mq && mq.addEventListener) mq.addEventListener('change', applyTheme);

  // ---------- 路由（hash）----------
  const PAGES = ['ask', 'eval', 'kb', 'ops', 'service', 'help'];
  const EVAL_TABS = ['testset', 'run', 'dashboard', 'cases', 'failures', 'compare', 'report'];
  function parseHash() {
    const [, page, sub] = (location.hash || '').split('/');
    state.ui.page = PAGES.includes(page) ? page : 'ask';
    if (state.ui.page === 'eval' && EVAL_TABS.includes(sub)) state.ui.evalTab = sub;
    state.ui.sideOpen = false;
  }
  function go(page, sub) {
    const h = '#/' + page + (sub ? '/' + sub : '');
    if (location.hash === h) parseHash(); else location.hash = h;
  }
  window.addEventListener('hashchange', parseHash);

  // ---------- 派生数据 ----------
  const opNames = computed(() => (state.ops.names.length ? state.ops.names : Object.keys(S.opMeta)));
  const kbCoverage = computed(() => S.kb.buildCoverage(state.kb.items, opNames.value, state.kb.extraPlanned));
  const kbCtx = computed(() => ({ opToTitles: kbCoverage.value.opToTitles }));
  const runs = computed(() => [...state.evalState.runs].sort((a, b) => b.createdAt - a.createdAt));
  const viewRun = computed(() => runs.value.find(r => r.id === state.evalState.selectedRunId) || runs.value[0] || null);
  const summary = computed(() => (viewRun.value ? S.evaluator.summarize(viewRun.value.trials, state.criteria, kbCtx.value) : null));

  // ---------- 动作 ----------
  async function checkHealth(silent = false) {
    const c = state.conn;
    if (c.checking) return;
    c.checking = true;
    try {
      const { data } = await S.api.health();
      c.health = data;
      c.status = data.status === 'ok' ? 'online' : 'starting';
      c.error = '';
      if (Array.isArray(data.operators) && data.operators.length && !state.ops.loaded) state.ops.names = data.operators;
      if (c.status === 'online' && !state.modelProfilesLoaded && !state.modelProfilesLoading) {
        loadModelProfiles();
      }
    } catch (e) {
      c.status = 'offline';
      c.error = e.message;
      if (!silent) toast(e.message, 'error', 6000);
    } finally {
      c.checkedAt = Date.now();
      c.checking = false;
    }
  }

  async function loadOperators() {
    const o = state.ops;
    if (o.loading) return;
    o.loading = true;
    try {
      const { data } = await S.api.operators();
      o.names = Array.isArray(data.operators) ? data.operators : [];
      o.schemas = Array.isArray(data.schemas) ? data.schemas : Object.values(data.schemas || {});
      o.loaded = true;
      o.error = '';
    } catch (e) {
      o.error = e.message;
    } finally {
      o.loading = false;
    }
  }

  async function loadModelProfiles() {
    if (state.modelProfilesLoading) return;
    state.modelProfilesLoading = true;
    try {
      const { data } = await S.api.modelProfiles();
      const list = Array.isArray(data.profiles) ? data.profiles : [];
      state.modelProfiles = list
        .filter(p => p && p.id && p.model)
        .map(p => ({ id: String(p.id), label: String(p.label || p.model), model: String(p.model) }));
      state.modelProfilesDefault = String(data.default_profile || '');
      state.modelProfilesError = '';
      state.modelProfilesLoaded = true;
      if (state.settings.modelProfile && !state.modelProfiles.some(p => p.id === state.settings.modelProfile)) {
        state.settings.modelProfile = '';
      }
    } catch (e) {
      if (e.kind === 'http' && e.status === 404) {
        // 兼容尚未提供模型列表接口的旧后端：保持隐藏下拉框，继续使用默认模型。
        state.modelProfiles = [];
        state.modelProfilesDefault = '';
        state.modelProfilesLoaded = true;
        state.modelProfilesError = '';
        state.settings.modelProfile = '';
      } else {
        state.modelProfilesError = e.message;
      }
    } finally {
      state.modelProfilesLoading = false;
    }
  }

  async function syncKnowledgeFromApi() {
    const r = await S.api.knowledge();
    if (!r) return false;
    if (r.data.schema_version !== '1.0') {
      throw new Error(`知识库接口 schema_version 应为 "1.0"，实际为 ${JSON.stringify(r.data.schema_version)}`);
    }
    const items = S.kb.parseItems(r.data);
    if (r.data.count !== items.length) {
      throw new Error(`知识库接口 count 与条目数不符（${r.data.count} vs ${items.length}）`);
    }
    state.kb.items = items;
    state.kb.source = 'api';
    state.kb.fileName = '';
    state.kb.loadedAt = Date.now();
    return true;
  }

  let askCtrl = null;
  async function ask(query) {
    const q = String(query || '').trim();
    const a = state.ask;
    if (!q || a.running) return null;
    a.running = true;
    a.error = '';
    a.startedAt = Date.now();
    askCtrl = new AbortController();
    const id = 'ui-' + Date.now().toString(36);
    const sid = state.settings.sessionEnabled ? (a.sessionId || (a.sessionId = u.uid('sess'))) : '';
    const experiencePath = state.settings.experienceMode === 'on' ? 'on' : state.settings.experienceMode === 'off' ? 'off' : 'auto';
    try {
      const { data, ms } = await S.api.ask(id, q, {
        signal: askCtrl.signal,
        toolMode: state.settings.toolMode,
        modelProfile: state.settings.modelProfile || undefined,
        sessionId: sid || undefined,
        experiencePath,
      });
      const entry = {
        id, query: q, ts: Date.now(), clientMs: ms,
        toolMode: state.settings.toolMode,
        sessionId: sid,
        experienceMode: state.settings.experienceMode,
        raw: markRaw(data),
      };
      a.current = entry;
      a.history.unshift(entry);
      if (a.history.length > 60) a.history.length = 60;
      idb.put('history', entry).catch(() => {});
      const bad = S.model.validate(data).filter(i => i.level === 'error');
      if (bad.length) toast(`响应与 schema 1.0 契约有 ${bad.length} 处不符（见「服务与联调」自检）`, 'warn', 5000);
      return entry;
    } catch (e) {
      if (e.kind !== 'abort') a.error = e.message;
      return null;
    } finally {
      a.running = false;
      askCtrl = null;
    }
  }
  const cancelAsk = () => { if (askCtrl) askCtrl.abort(); };
  const newSession = () => { state.ask.sessionId = ''; toast('已开始新会话', 'ok', 1800); };
  const resumeSession = sessionId => {
    const sid = String(sessionId || '').trim();
    if (!sid) return;
    state.settings.sessionEnabled = true;
    state.ask.sessionId = sid;
    state.ask.error = '';
    toast(`已切换到会话 ${sid.slice(-8)}，后续提问会接在该会话之后`, 'ok', 2600);
  };

  async function loadHistoryEntry(e) { state.ask.current = e; state.ask.query = e.query; }
  async function deleteHistory(id) {
    const i = state.ask.history.findIndex(x => x.id === id);
    if (i >= 0) state.ask.history.splice(i, 1);
    if (state.ask.current && state.ask.current.id === id) state.ask.current = null;
    idb.del('history', id).catch(() => {});
  }
  async function clearHistory() { state.ask.history.splice(0); state.ask.current = null; idb.clear('history').catch(() => {}); }

  const persistRun = run => idb.put('runs', run).catch(() => { state.persist.ok = false; state.persist.msg = '评测记录无法写入浏览器存储，刷新后可能丢失，请及时导出。'; });

  let evalCtrl = null;
  async function runEvaluation(opts) {
    const ev = state.evalState;
    if (ev.running) return null;
    const st = state.settings;
    const o = {
      label: '', note: '', repeats: st.repeats, mode: st.mode,
      batchSize: st.batchSize, concurrency: st.concurrency,
      toolMode: st.toolMode, experienceMode: st.experienceMode, cases: [], ...opts,
      modelProfile: st.modelProfile,
    };
    const jobs = [];
    o.cases.forEach(c => { for (let r = 1; r <= o.repeats; r++) jobs.push({ key: o.repeats > 1 ? `${c.id}#${r}` : c.id, caseId: c.id, repeat: r, case: u.clone(c), raw: null, error: null }); });
    if (!jobs.length) { toast('没有选中的测试用例', 'warn'); return null; }

    const run = reactive({
      id: u.uid('run'), label: o.label || `评测 ${u.fmtDateTime(Date.now())}`, note: o.note || '', createdAt: Date.now(), durationMs: 0, baseUrl: st.baseUrl, model: '',
      mode: o.mode, batchSize: o.batchSize, repeats: o.repeats,
      toolMode: o.toolMode, toolModeReported: null, toolModeVerified: null,
      experienceMode: o.experienceMode,
      modelProfile: o.modelProfile || '',
      status: 'running', trials: jobs,
    });
    const trials = run.trials; // 通过响应式代理修改，页面才能实时刷新进度
    ev.runs.push(run);
    ev.selectedRunId = run.id;
    ev.running = true; ev.stopping = false; ev.error = '';
    ev.progress = { done: 0, total: trials.length, phase: '准备中' };
    evalCtrl = new AbortController();
    const signal = evalCtrl.signal;
    const timeoutMs = Math.max(5, st.timeoutSec) * 1000;
    const workers = Math.max(1, (state.conn.health && state.conn.health.max_workers) || 4);

    try {
      if (o.mode === 'batch') {
        const size = u.clamp(Math.round(o.batchSize) || 8, 1, 50);
        for (let i = 0; i < trials.length && !signal.aborted; i += size) {
          const chunk = trials.slice(i, i + size);
          ev.progress.phase = `批量请求 ${Math.floor(i / size) + 1}/${Math.ceil(trials.length / size)}（${chunk.length} 条）`;
          try {
            const { data } = await S.api.batch(
              chunk.map(j => ({ id: j.key, query: j.case.query })),
              {
                signal,
                timeoutMs: timeoutMs * Math.max(1, Math.ceil(chunk.length / workers)),
                toolMode: o.toolMode,
                experiencePath: o.experienceMode,
                modelProfile: o.modelProfile,
              },
            );
            const byId = new Map((data.results || []).map(r => [String(r.id), r]));
            chunk.forEach(t => {
              const r = byId.get(t.key);
              if (r) t.raw = markRaw(r); else t.error = { kind: 'missing', message: '批量响应中缺少该 id' };
            });
          } catch (e) {
            if (e.kind === 'abort') break;
            chunk.forEach(t => { t.error = { kind: e.kind, message: e.message }; });
          }
          ev.progress.done += chunk.length;
        }
      } else {
        let next = 0;
        ev.progress.phase = `逐条请求（并发 ${o.concurrency}）`;
        const worker = async () => {
          while (!signal.aborted) {
            const t = trials[next++];
            if (!t) return;
            try {
              const { data } = await S.api.ask(t.key, t.case.query, {
                signal, timeoutMs, toolMode: o.toolMode, experiencePath: o.experienceMode,
                modelProfile: o.modelProfile,
              });
              t.raw = markRaw(data);
            } catch (e) {
              if (e.kind === 'abort') { next = trials.length; return; }
              t.error = { kind: e.kind, message: e.message };
            }
            ev.progress.done++;
          }
        };
        await Promise.all(Array.from({ length: Math.max(1, Math.min(8, o.concurrency)) }, worker));
      }
    } finally {
      const aborted = signal.aborted;
      run.trials = run.trials.filter(t => t.raw || t.error);
      // 守卫拦截不会进入工具循环，不能用来判断工具模式是否生效；
      // 经验快路径命中时后端回报 experience，不视为与所选工具模式冲突。
      Object.assign(run, toolModeCheck(run, o.toolMode));
      run.durationMs = Date.now() - run.createdAt;
      run.status = aborted ? 'stopped' : 'done';
      const first = run.trials.find(t => t.raw && t.raw.meta && t.raw.meta.model);
      run.model = first ? first.raw.meta.model : '';
      ev.running = false; ev.stopping = false; evalCtrl = null;
      ev.progress.phase = aborted ? '已中止' : '已完成';
      if (run.trials.length) persistRun(run); else ev.runs.splice(ev.runs.indexOf(run), 1);
    }
    return run;
  }
  const stopEvaluation = () => { if (evalCtrl) { state.evalState.stopping = true; evalCtrl.abort(); } };

  function regrade(run) {
    const byId = new Map(state.testset.map(c => [c.id, c]));
    let n = 0;
    run.trials.forEach(t => { const c = byId.get(t.caseId); if (c) { t.case = u.clone(c); n++; } });
    persistRun(run);
    return n;
  }
  function renameRun(run, label, note) { run.label = label; if (note !== undefined) run.note = note; persistRun(run); }
  function deleteRun(run) {
    const i = state.evalState.runs.findIndex(r => r.id === run.id);
    if (i >= 0) state.evalState.runs.splice(i, 1);
    state.evalState.compareIds = state.evalState.compareIds.filter(x => x !== run.id);
    idb.del('runs', run.id).catch(() => {});
  }
  function exportRunJson(run) { return JSON.stringify({ format: 'sta-run', version: 1, exportedAt: new Date().toISOString(), run }, null, 1); }
  function importRunJson(text) {
    const d = JSON.parse(text);
    const run = d && d.format === 'sta-run' ? d.run : d;
    if (!run || !Array.isArray(run.trials)) throw new Error('不是有效的评测记录文件（缺少 trials）');
    run.trials.forEach(t => { if (t.raw) t.raw = markRaw(t.raw); });
    normalizeRunToolMode(run);
    if (state.evalState.runs.some(r => r.id === run.id)) run.id = u.uid('run');
    run.label = (run.label || '导入的评测') + '（导入）';
    run.status = run.status === 'running' ? 'stopped' : run.status || 'done';
    const r = reactive(run);
    state.evalState.runs.push(r);
    state.evalState.selectedRunId = r.id;
    persistRun(r);
    return r;
  }

  async function init() {
    applyTheme();
    parseHash();
    try {
      const [h, r] = await Promise.all([idb.all('history'), idb.all('runs')]);
      state.ask.history = h.sort((a, b) => b.ts - a.ts).slice(0, 60).map(x => { x.raw = markRaw(x.raw); return x; });
      if (!state.ask.current && state.ask.history[0]) state.ask.current = state.ask.history[0];
      state.evalState.runs = r.map(run => {
        run.trials.forEach(t => { if (t.raw) t.raw = markRaw(t.raw); });
        normalizeRunToolMode(run);
        Object.assign(run, toolModeCheck(run, run.toolMode));
        if (run.status === 'running') run.status = 'stopped';
        return reactive(run);
      });
      state.evalState.selectedRunId = (runs.value[0] || {}).id || null;
    } catch (e) {
      state.persist.ok = false;
      state.persist.msg = '浏览器存储不可用：历史与评测记录仅在本次会话内保留，请及时导出。';
    }
    await checkHealth(true);
    if (state.conn.status === 'online') loadOperators();
    setInterval(() => { if (state.settings.autoHealth && !document.hidden && !state.evalState.running && !state.ask.running) checkHealth(true); }, 15000);
  }

  S.store = {
    state, DEFAULT_SETTINGS, PAGES, EVAL_TABS, opNames, kbCoverage, kbCtx, runs, viewRun, summary,
    toast, go, applyTheme, checkHealth, loadOperators, loadModelProfiles, syncKnowledgeFromApi, ask, cancelAsk, newSession, resumeSession, loadHistoryEntry, deleteHistory, clearHistory,
    runEvaluation, stopEvaluation, regrade, renameRun, deleteRun, exportRunJson, importRunJson, persistRun, init, idb, lsGet, lsSet,
    resetAllData: async () => { Object.keys(localStorage).filter(k => k.startsWith('sta.')).forEach(k => localStorage.removeItem(k)); await Promise.all([idb.clear('history'), idb.clear('runs')]).catch(() => {}); },
  };
})(window.STA = window.STA || {});
