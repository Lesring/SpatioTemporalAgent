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
      toolMs() { return u.sum(this.norm.toolSteps.map(s => s.elapsedMs)); },
      rest() { return Math.max(0, this.norm.meta.elapsedMs - this.toolMs); },
      bad() { return this.norm.toolSteps.map((s, i) => (s.bad ? i : -1)).filter(i => i >= 0); },
    },
    methods: { ms: u.fmtMs, info: S.opInfo },
    template: `
      <div class="card answer">
        <div class="a-label"><ui-icon name="zap" :size="13"/> FINAL ANSWER<span v-if="mock" class="tag red sq">MOCK 模拟数据</span></div>
        <div v-if="norm.answer" class="a-text" v-html="html"></div>
        <div v-else class="a-text muted">当前任务没有返回可展示的最终回答。</div>
        <div v-if="norm.error" class="notice red mt-2"><ui-icon name="alert" :size="15"/><div class="pre">{{ norm.error }}</div></div>
        <div class="meta-row">
          <span class="tag" :class="tone">{{ label }}</span>
          <span class="tag" :class="norm.success ? 'green' : 'red'">success = {{ norm.success }}</span>
          <span class="tag outline"><ui-icon name="clock" :size="12"/> {{ ms(norm.meta.elapsedMs) }}</span>
          <span class="tag outline" v-if="norm.meta.model"><ui-icon name="zap" :size="12"/> {{ norm.meta.model }}</span>
          <span class="tag outline"><ui-icon name="tool" :size="12"/> {{ norm.toolSteps.length }} 次算子调用</span>
          <span class="tag outline" v-if="norm.kbHits.length"><ui-icon name="book" :size="12"/> 命中 {{ norm.kbHits.length }} 条知识</span>
        </div>
        <div class="mt-2" v-if="norm.calledOps.length"><div class="tiny faint mb-2" style="margin-bottom:6px">实际调用链</div><ui-chain :called="norm.calledOps" :bad="bad"/></div>
        <div class="small muted mt-2" v-if="norm.meta.elapsedMs">耗时构成：工具计算 <b>{{ ms(toolMs) }}</b> · LLM 与网络 <b>≈ {{ ms(rest) }}</b></div>
      </div>`,
  };

  // ---------- 执行轨迹 / 知识检索 / 原始 JSON / 契约校验 ----------
  C['trace-panel'] = {
    props: { norm: Object, visibleSteps: { type: Number, default: Infinity }, activeStep: { type: Number, default: -1 }, animate: Boolean },
    emits: ['pick'],
    data() { return { tab: 'trace' }; },
    computed: {
      steps() { return this.visibleSteps === Infinity ? this.norm.steps : this.norm.steps.slice(0, this.visibleSteps); },
      issues() { return M.validate(this.norm.raw); },
      issueErr() { return this.issues.filter(i => i.level === 'error').length; },
    },
    methods: {
      dotCls(s) { return s.bad ? 'bad' : s.skipped ? 'skip' : STEP_CLS[s.type] || 'tool'; },
      icon(s) { return STEP_ICON[s.type] || 'tool'; },
      title(s) { return s.type === 'tool_call' ? s.name || '(未命名算子)' : s.type === 'kb_retrieve' ? '领域知识检索' : s.type === 'llm_answer' ? '生成最终回答' : s.name || '异常'; },
      zh(s) { return s.type === 'tool_call' && S.opMeta[s.name] ? S.opMeta[s.name].zh : ''; },
      tone(s) { return s.bad ? 'red' : s.skipped ? '' : 'green'; },
      statusText(s) { return s.status === 'ok' ? '成功' : s.status === 'error' ? '失败' : s.status === 'skipped' ? '跳过' : s.status; },
      source(s) { const r = s.result; return s.name === 'resolve_place' && r && r.source ? (r.source === 'local' ? '本地词典' : '在线解析') : ''; },
      err(s) { const r = s.result; return s.bad && r && typeof r === 'object' ? [r.error, r.hint].filter(Boolean).join('\n') || s.message : s.bad ? s.message : ''; },
      args(s) { return Object.entries(u.coerceArgs(s.args)).slice(0, 8); },
      ms: u.fmtMs,
      copy(text) { u.copy(text).then(ok => S.store.toast(ok ? '已复制' : '复制失败', ok ? 'ok' : 'error', 1800)); },
      saveRaw() { u.download(`response-${this.norm.id || 'x'}.json`, u.pretty(this.norm.raw), 'application/json'); },
    },
    template: `
      <div class="card">
        <div class="card-h">
          <div><div class="card-t"><ui-icon name="git" :size="16"/> Agent 执行轨迹</div><div class="card-s">按服务端顺序：知识检索 → 算子调用 → 回答；点击步骤可在地图上定位</div></div>
          <div class="seg">
            <button :class="{active: tab==='trace'}" @click="tab='trace'">轨迹<span class="badge">{{ norm.steps.length }}</span></button>
            <button :class="{active: tab==='kb'}" @click="tab='kb'">知识检索<span class="badge">{{ norm.kbHits.length }}</span></button>
            <button :class="{active: tab==='raw'}" @click="tab='raw'">JSON</button>
            <button :class="{active: tab==='contract'}" @click="tab='contract'">契约<span class="badge" :style="issueErr ? 'background:var(--red-soft);color:var(--red)' : ''">{{ issueErr || '✓' }}</span></button>
          </div>
        </div>
        <div class="card-b">
          <div v-if="tab==='trace'" class="timeline">
            <div v-if="!norm.steps.length" class="empty">响应中没有执行步骤。</div>
            <div class="step" :class="{'step-reveal': animate}" v-for="s in steps" :key="s.idx">
              <div class="step-dot" :class="dotCls(s)"><ui-icon :name="icon(s)" :size="15"/></div>
              <div class="step-card" :class="{active: activeStep===s.idx, bad: s.bad}" @click="$emit('pick', s.idx)" style="cursor:pointer">
                <div class="step-top">
                  <span class="faint tiny">#{{ s.step }}</span>
                  <span class="step-name" :class="{mono: s.type==='tool_call'}">{{ title(s) }}</span>
                  <span v-if="zh(s)" class="tag blue sq">{{ zh(s) }}</span>
                  <span class="tag sq" :class="tone(s)">{{ statusText(s) }}</span>
                  <span v-if="source(s)" class="tag teal sq">{{ source(s) }}</span>
                  <span v-if="s.type==='kb_retrieve'" class="tag sq">命中 {{ norm.kbHits.length }} 条</span>
                  <span class="tag outline sq right">{{ ms(s.elapsedMs) }}</span>
                </div>
                <div class="step-msg" v-if="s.message">{{ s.message }}</div>
                <div class="notice red mt-1 small" v-if="err(s)"><ui-icon name="alert" :size="14"/><div class="pre">{{ err(s) }}</div></div>
                <div class="step-kv" v-if="s.type==='tool_call' && args(s).length"><ui-arg v-for="[k, v] in args(s)" :key="k" :k="k" :v="v"/></div>
                <details class="fold" v-if="s.type==='tool_call' || s.result" @click.stop>
                  <summary>参数与返回结果</summary>
                  <div class="tiny faint mt-1">args</div><ui-json :value="s.args" :max="180"/>
                  <div class="tiny faint mt-1">result</div><ui-json :value="s.result" :max="240"/>
                </details>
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
    props: { norm: Object, clientMs: Number, layout: { type: String, default: 'split' }, animate: Boolean, fitKey: { type: [String, Number], default: '' } },
    data() { return { visible: Infinity, focus: -1, timer: null }; },
    computed: { viz() { return S.geo.extract(this.norm.steps); }, running() { return this.visible !== Infinity; } },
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
    },
    template: `
      <div :class="layout==='split' ? 'workspace' : 'col'" style="gap:16px">
        <div class="col" style="gap:16px;min-width:0">
          <slot name="top"/>
          <answer-card :norm="norm" :client-ms="clientMs"/>
          <div v-if="running" class="notice blue row between"><span><ui-icon name="play" :size="14"/> 正在回放执行轨迹（响应已完成，仅为演示节奏）</span><button class="btn sm" @click="skip">跳过动画</button></div>
          <template v-if="layout==='stack'"><viz-panel :viz="viz" :visible-steps="visible" :focus-step="focus" :fit-key="fitKey || norm.id" :height="320" @pick="pick"/></template>
          <trace-panel :norm="norm" :visible-steps="visible" :active-step="focus" :animate="running" @pick="pick"/>
        </div>
        <div class="col" style="gap:16px;min-width:0" v-if="layout==='split'">
          <viz-panel :viz="viz" :visible-steps="visible" :focus-step="focus" :fit-key="fitKey || norm.id" @pick="pick"/>
          <slot name="side"/>
        </div>
      </div>`,
  };
})(window.STA = window.STA || {});
