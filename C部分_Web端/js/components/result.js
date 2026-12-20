(function (S) {
  'use strict';
  const u = S.util, M = S.model;
  const C = (S.comps = S.comps || {});

  const STEP_ICON = { kb_retrieve: 'book', tool_call: 'tool', llm_answer: 'chat', error: 'alert' };
  const STEP_CLS = { kb_retrieve: 'kb', tool_call: 'tool', llm_answer: 'llm', error: 'bad' };

  // ---------- 时间类可视化 ----------
  C['time-viz'] = {
    props: { times: { type: Array, default: () => [] } },
    methods: {
      svg(t) {
        const T = S.charts.time;
        if (t.kind === 'temporal_distance') return T.temporal(t);
        if (t.kind === 'timezone_convert') return T.zone(t);
        if (t.kind === 'time_range_filter') return T.range(t);
        if (t.kind === 'time_series_resample') return T.resample(t);
        return '';
      },
      title(t) { return S.opInfo(t.kind).zh; },
    },
    template: `
      <div>
        <div class="time-card" v-for="(t, i) in times" :key="i">
          <div class="row between mb-2"><span class="tag teal"><ui-icon name="clock" :size="12"/> {{ title(t) }}</span><span class="small muted ellipsis" :title="t.text">{{ t.text }}</span></div>
          <div class="chart-box" v-html="svg(t)"></div>
        </div>
      </div>`,
  };

  // ---------- 可视化面板：地图 / 时间轴 ----------
  C['viz-panel'] = {
    props: {
      viz: { type: Object, required: true },
      visibleSteps: { type: Number, default: Infinity },
      focusStep: { type: Number, default: -1 },
      fitKey: { type: [String, Number], default: '' },
      height: { type: Number, default: 400 },
      fallbackLabel: { type: String, default: '' },
    },
    emits: ['pick'],
    data() { return { tab: '' }; },
    computed: {
      basemap() { return S.store.state.settings.basemap; },
      features() { return this.visibleSteps === Infinity ? this.viz.features : this.viz.features.filter(f => Math.min(...f.steps) < this.visibleSteps); },
      times() { return this.visibleSteps === Infinity ? this.viz.times : this.viz.times.filter(t => t.step < this.visibleSteps); },
      curTab() { return this.tab || (this.viz.hasMap ? 'map' : 'time'); },
      both() { return this.viz.hasMap && this.viz.hasTime; },
    },
    watch: { fitKey() { this.tab = ''; } },
    template: `
      <div class="card">
        <div class="card-h">
          <div><div class="card-t"><ui-icon name="map" :size="16"/> 结果可视化</div><div class="card-s">由 process.steps 中的算子参数与返回值自动绘制</div></div>
          <div class="seg" v-if="both"><button :class="{active: curTab==='map'}" @click="tab='map'">地图</button><button :class="{active: curTab==='time'}" @click="tab='time'">时间轴</button></div>
        </div>
        <div class="card-b">
          <div v-if="fallbackLabel" class="notice blue mb-2"><ui-icon name="info" :size="15"/><div class="small">{{ fallbackLabel }}</div></div>
          <template v-if="viz.hasMap || viz.hasTime">
            <geo-map v-if="viz.hasMap" v-show="curTab==='map'" :features="features" :fit-to="viz.features" :basemap="basemap" :active="curTab==='map'" :focus-step="focusStep" :fit-key="fitKey" :height="height" @pick="$emit('pick', $event)"/>
            <time-viz v-if="viz.hasTime" v-show="curTab==='time'" :times="times"/>
          </template>
          <div v-else class="viz-empty"><div><div class="big empty" style="padding:0"><div class="big"><ui-icon name="map" :size="24"/></div></div><b>没有可绘制的内容</b><div class="small mt-1">本次任务没有调用带坐标 / 时间输出的算子，<br>或算子执行失败。</div></div></div>
        </div>
      </div>`,
  };

  // ---------- 答案卡片 ----------
  C['answer-card'] = {
    props: { norm: Object, clientMs: Number },
    computed: {
      st() { return this.norm ? this.norm.finalStatus : ''; },
      tone() { return { completed: 'green', partial: 'amber', failed: 'red', pending: '' }[this.st] || ''; },
      label() { return M.statusLabel[this.st] || this.st; },
      html() { return u.mdLite(this.norm.answer); },
      mock() { return M.isMock(this.norm.meta.model); },
      errInfo() { return this.norm.meta.errorInfo; },
      toolMs() { return u.sum(this.norm.toolSteps.map(s => s.elapsedMs)); },
      rest() { return Math.max(0, this.norm.meta.elapsedMs - this.toolMs); },
      bad() { return this.norm.toolSteps.map((s, i) => (s.bad ? i : -1)).filter(i => i >= 0); },
      corr() { return this.norm.correctionStats || { attempts: 0, resolved: 0, unresolved: 0 }; },
      corrTone() {
        const c = this.corr;
        if (!c.attempts) return '';
        return c.unresolved ? (c.resolved ? 'amber' : 'red') : 'green';
      },
      noTools() { return this.norm.success === true && this.norm.meta.experienceHit !== true && this.norm.toolSteps.length === 0; },
      reusedContext() { return this.noTools && this.norm.meta.sessionTurns > 1; },
      sidShort() { return String(this.norm.meta.sessionId || '').slice(-8); },
    },
    methods: { ms: u.fmtMs, info: S.opInfo, modeLabel: mode => M.TOOL_MODE_LABELS[mode] || mode },
    template: `
      <div class="card answer">
        <div class="a-label"><ui-icon name="zap" :size="13"/> FINAL ANSWER<span v-if="mock" class="tag red sq">规则模拟 · 非真实模型</span></div>
        <div v-if="norm.answer" class="a-text" v-html="html"></div>
        <div v-else class="a-text muted">当前任务没有返回可展示的最终回答。</div>
        <div v-if="norm.guard && norm.guard.blocked" class="notice amber mt-2"><ui-icon name="alert" :size="15"/><div class="small"><b>安全守卫拦截（{{ norm.guard.category }}）</b>：{{ norm.guard.reason }}。该请求未调用大模型。</div></div>
        <div v-if="norm.error" class="notice red mt-2"><ui-icon name="alert" :size="15"/><div class="pre">{{ norm.error }}</div></div>
        <div v-if="errInfo && (errInfo.hint || errInfo.errorType)" class="notice amber mt-2"><ui-icon name="alert" :size="15"/><div><div class="small"><b>{{ errInfo.errorType || errInfo.error || 'error_info' }}</b><span v-if="errInfo.errorSource"> · 来源 {{ errInfo.errorSource }}</span><span v-if="errInfo.handledBy"> · 处理方 {{ errInfo.handledBy }}</span><span v-if="errInfo.retryable !== null"> · 可重试 {{ errInfo.retryable ? '是' : '否' }}</span></div><div class="small pre" v-if="errInfo.hint">{{ errInfo.hint }}</div></div></div>
        <div class="meta-row">
          <span class="tag" :class="tone">{{ label }}</span>
          <span class="tag" :class="norm.success ? 'green' : 'red'">success = {{ norm.success }}</span>
          <span class="tag outline"><ui-icon name="clock" :size="12"/> {{ ms(norm.meta.elapsedMs) }}</span>
          <span class="tag outline" v-if="norm.meta.model"><ui-icon name="zap" :size="12"/> {{ norm.meta.model }}</span>
          <span class="tag outline"><ui-icon name="tool" :size="12"/> {{ norm.toolSteps.length }} 次算子调用</span>
          <span class="tag" :class="corrTone" v-if="corr.attempts > 0"><ui-icon name="git" :size="12"/> 纠错 {{ corr.attempts }} 次（成功 {{ corr.resolved }}）</span>
          <span class="tag outline" v-if="norm.kbHits.length"><ui-icon name="book" :size="12"/> 命中 {{ norm.kbHits.length }} 条知识</span>
          <span class="tag outline" v-if="norm.meta.toolMode && norm.meta.toolMode !== 'experience'">工具模式：{{ modeLabel(norm.meta.toolMode) }}</span>
          <span class="tag amber" v-if="norm.meta.maxCorrections !== null">最多纠错 {{ norm.meta.maxCorrections }} 次</span>
          <span class="tag green" v-if="norm.meta.experienceHit" :title="norm.meta.experienceRule || '命中经验规则，跳过 LLM 工具循环'">经验快路径命中</span>
          <span class="tag outline" v-if="norm.meta.sessionId">会话 {{ sidShort }} · {{ norm.meta.sessionTurns }} 轮</span>
          <span class="tag amber" v-if="norm.guard && norm.guard.blocked">安全守卫：{{ norm.guard.category }}</span>
          <span class="tag amber" v-if="noTools">未调用算子 · LLM 直接回答</span>
          <span class="tag amber" v-if="reusedContext" title="响应未包含 tool_call 步骤，但检测到会话历史">可能复用会话上下文</span>
          <span class="tag outline" v-if="norm.meta.llmCallCount !== null">LLM 调用 {{ norm.meta.llmCallCount }} 次</span>
          <span class="tag outline" v-if="norm.meta.parallel && norm.meta.parallel.parallelBatches">同轮并行 {{ norm.meta.parallel.parallelBatches }} 批</span>
          <span class="tag amber" v-if="norm.meta.toolMode === 'batch_parallel' && (!norm.meta.parallel || !norm.meta.parallel.parallelBatches)">本题无同轮并行批次</span>
          <span class="tag amber" v-if="norm.meta.serialToolCallsTrimmed">逐步串行模式本轮截断 {{ norm.meta.serialToolCallsTrimmed }} 个额外调用</span>
        </div>
        <div class="mt-2" v-if="norm.calledOps.length"><div class="tiny faint mb-2" style="margin-bottom:6px">实际调用链</div><ui-chain :called="norm.calledOps" :bad="bad"/></div>
        <div class="small muted mt-2" v-if="norm.meta.elapsedMs">耗时构成：工具计算 <b>{{ ms(toolMs) }}</b> · {{ norm.meta.experienceHit ? '规则模板与网络' : 'LLM 与网络' }} <b>≈ {{ ms(rest) }}</b></div>
      </div>`,
  };

  // ---------- 执行轨迹 / 知识检索 / 原始 JSON / 契约校验 ----------
  C['trace-panel'] = {
    props: { norm: Object, visibleSteps: { type: Number, default: Infinity }, activeStep: { type: Number, default: -1 }, animate: Boolean },
    emits: ['pick'],
    data() { return { tab: 'trace' }; },
    computed: {
      steps() { return this.visibleSteps === Infinity ? this.norm.steps : this.norm.steps.slice(0, this.visibleSteps); },
      traceGroups() {
        const groups = [];
        this.steps.forEach(s => {
          const execution = s.execution || null;
          const round = execution ? execution.round : null;
          const key = round === null ? `step-${s.idx}` : `round-${round}`;
          let group = groups[groups.length - 1];
          if (!group || group.key !== key) {
            group = { key, round, execution, steps: [] };
            groups.push(group);
          }
          group.steps.push(s);
        });
        return groups;
      },
      issues() { return M.validate(this.norm.raw); },
      issueErr() { return this.issues.filter(i => i.level === 'error').length; },
      noTools() { return this.norm.success === true && this.norm.meta.experienceHit !== true && this.norm.toolSteps.length === 0; },
      hasContext() { return this.noTools && this.norm.meta.sessionTurns > 1; },
      corrections() { return Array.isArray(this.norm.corrections) ? this.norm.corrections : []; },
      corrRetry() {
        const m = {};
        this.corrections.forEach(c => { if (c.retriedStep != null && !m[c.retriedStep]) m[c.retriedStep] = c; });
        return m;
      },
      corrResolvedFail() {
        const m = {};
        this.corrections.forEach(c => { if (c.resolved && !m[c.failedStep]) m[c.failedStep] = c; });
        return m;
      },
    },
    methods: {
      dotCls(s) { return s.bad ? 'bad' : s.skipped ? 'skip' : STEP_CLS[s.type] || 'tool'; },
      hasCorr(group) { return group.steps.some(s => !!this.corrRetry[s.idx]); },
      icon(s) { return STEP_ICON[s.type] || 'tool'; },
      title(s) {
        if (s.type === 'tool_call') return s.name || '(未命名算子)';
        if (s.type === 'kb_retrieve') return '领域知识检索';
        if (s.type === 'llm_answer') return this.norm.meta.experienceHit ? '规则模板生成回答' : '生成最终回答';
        return s.name || '异常';
      },
      zh(s) { return s.type === 'tool_call' && S.opMeta[s.name] ? S.opMeta[s.name].zh : ''; },
      tone(s) { return s.bad ? 'red' : s.skipped ? '' : 'green'; },
      modeLabel(mode) { return M.TOOL_MODE_LABELS[mode] || mode; },
      statusText(s) { return s.status === 'ok' ? '成功' : s.status === 'error' ? '失败' : s.status === 'skipped' ? '跳过' : s.status; },
      source(s) { const r = s.result; return s.name === 'resolve_place' && r && r.source ? (r.source === 'local' ? '本地词典' : '在线解析') : ''; },
      err(s) { const r = s.result; return s.bad && r && typeof r === 'object' ? [r.error, r.hint].filter(Boolean).join('\n') || s.message : s.bad ? s.message : ''; },
      errMeta(s) {
        const r = s.result;
        if (!s.bad || !r || typeof r !== 'object') return '';
        return [r.error_type || r.error_kind, r.error_source, r.handled_by ? 'handled_by=' + r.handled_by : '', typeof r.retryable === 'boolean' ? 'retryable=' + r.retryable : ''].filter(Boolean).join(' · ');
      },
      errCandidates(s) {
        const r = s.result;
        return s.bad && r && typeof r === 'object' && Array.isArray(r.candidates) ? r.candidates.filter(c => c && typeof c === 'object') : [];
      },
      args(s) { return Object.entries(u.coerceArgs(s.args)).slice(0, 8); },
      ms: u.fmtMs,
      copy(text) { u.copy(text).then(ok => S.store.toast(ok ? '已复制' : '复制失败', ok ? 'ok' : 'error', 1800)); },
      saveRaw() { u.download(`response-${this.norm.id || 'x'}.json`, u.pretty(this.norm.raw), 'application/json'); },
    },
    template: `
      <div class="card">
        <div class="card-h">
          <div>          <div class="card-t"><ui-icon name="git" :size="16"/> Agent 执行轨迹</div><div class="card-s">并行工具会按同一 LLM 轮次框在一起；串行模式每个工具结果都会回到 LLM 后再决定下一步</div></div>
          <div class="seg">
            <button :class="{active: tab==='trace'}" @click="tab='trace'">轨迹<span class="badge">{{ norm.steps.length }}</span></button>
            <button :class="{active: tab==='kb'}" @click="tab='kb'">知识检索<span class="badge">{{ norm.kbHits.length }}</span></button>
            <button :class="{active: tab==='raw'}" @click="tab='raw'">JSON</button>
            <button :class="{active: tab==='contract'}" @click="tab='contract'">契约<span class="badge" :style="issueErr ? 'background:var(--red-soft);color:var(--red)' : ''">{{ issueErr || '✓' }}</span></button>
          </div>
        </div>
        <div class="card-b">
          <div v-if="noTools" class="notice amber mb-2">
            <ui-icon name="alert" :size="15"/>
            <div v-if="hasContext">
              <b>本次未调用任何算子</b>：回答由 LLM 直接生成。检测到会话上下文（共 {{ norm.meta.sessionTurns }} 轮），模型可能直接复用了上一轮结果；如果需要重新计算，请点「新会话」或关闭多轮会话后重试。
            </div>
            <div v-else>
              <b>本次未调用任何算子</b>：回答由 LLM 直接生成，没有经过算子计算。
            </div>
          </div>
          <div v-if="norm.meta.experienceHit" class="notice blue mb-2">
            <ui-icon name="zap" :size="15"/>
            <div>
              <b>经验快路径命中</b>：使用规则 <code>{{ norm.meta.experienceRule || '—' }}</code>，本次未调用大模型（LLM 调用 0 次），以下算子链由规则直接执行。
              <details class="fold" v-if="norm.meta.experienceFormula.length" @click.stop>
                <summary>经验规则 / 参数化算子公式</summary>
                <pre class="json">{{ JSON.stringify(norm.meta.experienceFormula, null, 2) }}</pre>
              </details>
            </div>
          </div>
          <div v-if="tab==='trace'" class="timeline">
            <div v-if="!norm.steps.length" class="empty">响应中没有执行步骤。</div>
            <div
              v-for="group in traceGroups"
              :key="group.key"
              class="trace-round"
              :class="{parallel: group.execution && group.execution.parallel, serial: group.execution && !group.execution.parallel, plain: !group.execution}"
            >
            <div class="trace-round-head" v-if="group.execution">
              <span class="tag outline sq">LLM 第 {{ group.round }} 次</span>
              <span class="tag sq" :class="group.execution.parallel ? 'violet' : 'teal'">
                {{ modeLabel(group.execution.mode) }} · {{ group.execution.count }} 个工具
              </span>
              <span class="small muted">
                墙钟 {{ ms(group.execution.wallMs) }} · 单项合计 {{ ms(group.execution.sumMs) }}
                <template v-if="group.execution.parallel"> · {{ group.execution.speedup.toFixed(2) }}× 并行效率</template>
                <template v-if="group.steps.length < group.execution.count"> · 正在显示 {{ group.steps.length }}/{{ group.execution.count }}</template>
              </span>
              <span v-if="hasCorr(group)" class="tag violet sq">含纠错</span>
            </div>
            <div class="step" :class="{'step-reveal': animate}" v-for="s in group.steps" :key="s.idx">
              <div class="step-dot" :class="dotCls(s)"><ui-icon :name="icon(s)" :size="15"/></div>
              <div class="step-card" :class="{active: activeStep===s.idx, bad: s.bad}" @click="$emit('pick', s.idx)" style="cursor:pointer">
                <div class="step-top">
                  <span class="faint tiny">#{{ s.step }}</span>
                  <span class="step-name" :class="{mono: s.type==='tool_call'}">{{ title(s) }}</span>
                  <span v-if="zh(s)" class="tag blue sq">{{ zh(s) }}</span>
                  <span class="tag sq" :class="tone(s)">{{ statusText(s) }}</span>
                  <span v-if="source(s)" class="tag teal sq">{{ source(s) }}</span>
                  <span v-if="corrRetry[s.idx]" class="tag violet sq">纠错重试</span>
                  <span v-if="corrRetry[s.idx] && corrRetry[s.idx].argsChanged" class="tag amber sq">参数已变更</span>
                  <span v-if="corrResolvedFail[s.idx]" class="tag green sq">纠错后已成功</span>
                  <span v-if="s.type==='kb_retrieve'" class="tag sq">命中 {{ norm.kbHits.length }} 条</span>
                  <span v-if="s.type==='llm_answer' && norm.meta.experienceHit" class="tag green sq">经验模板 · 未调用 LLM</span>
                  <span v-else-if="s.type==='llm_answer' && norm.meta.llmCallCount !== null" class="tag outline sq">LLM 第 {{ norm.meta.llmCallCount }} 次</span>
                  <span class="tag outline sq right">{{ ms(s.elapsedMs) }}</span>
                </div>
                <div class="step-msg" v-if="s.message">{{ s.message }}</div>
                <div class="notice red mt-1 small" v-if="err(s)"><ui-icon name="alert" :size="14"/><div class="pre">{{ err(s) }}</div></div>
                <div class="row wrap mt-1" v-if="errMeta(s)" style="gap:5px"><span class="tag red sq mono">{{ errMeta(s) }}</span></div>
                <div class="notice amber mt-1 small" v-if="errCandidates(s).length"><ui-icon name="alert" :size="14"/><div><b>候选地点（请用户选择）</b><div v-for="(c, ci) in errCandidates(s)" :key="ci">{{ c.name || '?' }} — {{ c.display_name || '' }}（{{ c.lat }}, {{ c.lon }}）</div></div></div>
                <div class="step-kv" v-if="s.type==='tool_call' && args(s).length"><ui-arg v-for="[k, v] in args(s)" :key="k" :k="k" :v="v"/></div>
                <details class="fold" v-if="s.type==='tool_call' || s.result" @click.stop>
                  <summary>参数与返回结果</summary>
                  <div class="tiny faint mt-1">args</div><ui-json :value="s.args" :max="180"/>
                  <div class="tiny faint mt-1">result</div><ui-json :value="s.result" :max="240"/>
                </details>
              </div>
            </div>
            </div>
          </div>

          <div v-else-if="tab==='kb'">
            <ui-empty v-if="!norm.kbHits.length" icon="book" title="没有检索到相关知识" desc="kb_hits 为空：关键词未命中任何条目，可能是知识库缺口。"/>
            <div v-for="(h, i) in norm.kbHits" :key="i" class="kbhit">
              <div class="row"><span class="tag blue sq">#{{ i + 1 }}</span><b>{{ h.title }}</b></div>
              <p>{{ h.description }}</p>
              <div class="row wrap" style="gap:5px"><span class="tag sq" v-for="k in (h.keywords || [])" :key="k">{{ k }}</span></div>
            </div>
            <details class="fold" v-if="norm.kbContext"><summary>注入给 LLM 的上下文（kb_context）</summary><pre class="json" style="max-height:220px">{{ norm.kbContext }}</pre></details>
          </div>

          <div v-else-if="tab==='raw'" class="codebox">
            <div class="row" style="justify-content:flex-end;margin-bottom:8px"><button class="btn sm" @click="copy(JSON.stringify(norm.raw, null, 2))"><ui-icon name="copy" :size="13"/>复制</button><button class="btn sm" @click="saveRaw"><ui-icon name="download" :size="13"/>下载</button></div>
            <ui-json :value="norm.raw" :max="520"/>
          </div>

          <div v-else class="checklist">
            <div class="ci" v-if="!issues.length"><span class="st ok"><ui-icon name="check" :size="13"/></span><div><b>符合 schema 1.0</b><div class="small muted">字段齐全、枚举合法、meta 与步骤一致。</div></div></div>
            <div class="ci" v-for="(i, k) in issues" :key="k"><span class="st" :class="i.level==='error' ? 'bad' : 'warn'"><ui-icon :name="i.level==='error' ? 'x' : 'alert'" :size="13"/></span><div><code>{{ i.path }}</code><div class="small muted">{{ i.msg }}</div></div></div>
          </div>
        </div>
      </div>`,
  };

  // ---------- 组合视图：答案 + 可视化 + 轨迹（含逐步回放）----------
  C['result-view'] = {
    props: {
      norm: Object, clientMs: Number, layout: { type: String, default: 'split' }, animate: Boolean,
      fitKey: { type: [String, Number], default: '' },
      fallbackSteps: { type: Array, default: null },
      fallbackLabel: { type: String, default: '' },
    },
    data() { return { visible: Infinity, focus: -1, timer: null }; },
    computed: {
      ownViz() { return S.geo.extract(this.norm.steps); },
      fallbackViz() { return this.fallbackSteps && this.fallbackSteps.length ? S.geo.extract(this.fallbackSteps) : null; },
      ownDrawable() { return this.ownViz.hasMap || this.ownViz.hasTime; },
      fallbackDrawable() { return !!(this.fallbackViz && (this.fallbackViz.hasMap || this.fallbackViz.hasTime)); },
      usingFallback() { return !this.ownDrawable && this.fallbackDrawable; },
      viz() { return this.usingFallback ? this.fallbackViz : this.ownViz; },
      running() { return this.visible !== Infinity; },
    },
    watch: { norm: { immediate: true, handler() { this.start(); } } },
    beforeUnmount() { clearInterval(this.timer); },
    methods: {
      start() {
        clearInterval(this.timer);
        this.focus = -1;
        if (!this.animate || !this.norm.steps.length) { this.visible = Infinity; return; }
        this.visible = 1;
        this.timer = setInterval(() => {
          if (this.visible >= this.norm.steps.length) { this.skip(); return; }
          this.visible++;
        }, 520);
      },
      skip() { clearInterval(this.timer); this.visible = Infinity; },
      pick(i) { this.focus = this.focus === i ? -1 : i; },
      onPick(i) { if (!this.usingFallback) this.pick(i); },
    },
    template: `
      <div :class="layout==='split' ? 'workspace' : 'col'" style="gap:16px">
        <div class="col" style="gap:16px;min-width:0">
          <slot name="top"/>
          <answer-card :norm="norm" :client-ms="clientMs"/>
          <div v-if="running" class="notice blue row between"><span><ui-icon name="play" :size="14"/> 正在回放执行轨迹（响应已完整返回，以下仅作动画展示）</span><button class="btn sm" @click="skip">跳过动画</button></div>
          <template v-if="layout==='stack'"><viz-panel :viz="viz" :visible-steps="usingFallback ? Infinity : visible" :focus-step="usingFallback ? -1 : focus" :fit-key="fitKey || norm.id" :height="320" :fallback-label="usingFallback ? fallbackLabel : ''" @pick="onPick"/></template>
          <trace-panel :norm="norm" :visible-steps="visible" :active-step="focus" :animate="running" @pick="pick"/>
        </div>
        <div class="col" style="gap:16px;min-width:0" v-if="layout==='split'">
          <viz-panel :viz="viz" :visible-steps="usingFallback ? Infinity : visible" :focus-step="usingFallback ? -1 : focus" :fit-key="fitKey || norm.id" :fallback-label="usingFallback ? fallbackLabel : ''" @pick="onPick"/>
          <slot name="side"/>
        </div>
      </div>`,
  };
})(window.STA = window.STA || {});
