(function (S) {
  'use strict';
  const u = S.util;
  const C = (S.comps = S.comps || {});

  C['eval-run'] = {
    data() { return { label: '', note: '', cats: [], elapsed: 0, timer: null, only: '' }; },
    computed: {
      st() { return S.store.state; },
      cfg() { return this.st.settings; },
      ev() { return this.st.evalState; },
      allCats() { return u.unique(this.st.testset.map(c => c.category)); },
      picked() { return this.st.testset.filter(c => c.enabled); },
      jobs() { return this.picked.length * Math.max(1, this.cfg.repeats); },
      online() { return this.st.conn.status === 'online'; },
      mock() { return S.model.isMock(this.st.conn.health && this.st.conn.health.model); },
      pct() { const p = this.ev.progress; return p.total ? Math.round((p.done / p.total) * 100) : 0; },
      run() { return S.store.viewRun.value; },
      live() { return this.ev.running && this.run ? this.run.trials.filter(t => t.raw || t.error).slice(-8).reverse() : []; },
      stat() {
        const r = this.ev.running ? this.run : null;
        if (!r) return null;
        const done = r.trials.filter(t => t.raw || t.error);
        return { done: done.length, ok: done.filter(t => t.raw && t.raw.success).length, bad: done.filter(t => t.error || (t.raw && !t.raw.success)).length };
      },
      eta() {
        const p = this.ev.progress;
        if (!this.ev.running || !p.done || !this.elapsed) return '';
        return u.fmtMs((this.elapsed / p.done) * (p.total - p.done));
      },
      modelLabel() {
        const list = this.st.modelProfiles || [];
        const selected = list.find(p => p.id === this.cfg.modelProfile);
        if (selected) return `${selected.label} · ${selected.model}`;
        const fallback = list.find(p => p.id === this.st.modelProfilesDefault);
        if (fallback) return `${fallback.label} · ${fallback.model}`;
        return (this.st.conn.health && this.st.conn.health.model) || '';
      },
      defaultLabel() { return `评测 ${u.fmtDateTime(Date.now())}${this.modelLabel ? ' · ' + this.modelLabel : ''} · ${S.model.TOOL_MODE_LABELS[this.cfg.toolMode]}`; },
    },
    watch: {
      'ev.running'(v) {
        clearInterval(this.timer);
        if (v) { const t0 = Date.now(); this.elapsed = 0; this.timer = setInterval(() => { this.elapsed = Date.now() - t0; }, 250); }
      },
    },
    beforeUnmount() { clearInterval(this.timer); },
    methods: {
      pick(cat) { this.st.testset.forEach(c => { c.enabled = !cat || c.category === cat; }); },
      async start() {
        if (!this.online) { S.store.toast('后端服务未连接，请先在「服务与联调」检查连接', 'warn'); return; }
        const run = await S.store.runEvaluation({
          label: this.label.trim() || this.defaultLabel,
          note: this.note,
          toolMode: this.cfg.toolMode,
          cases: this.picked.map(c => u.clone(c)),
        });
        if (run && run.trials.length) {
          S.store.toast(run.status === 'stopped' ? `评测已中止（已完成 ${run.trials.length} 条）` : '评测完成，已生成指标', 'ok');
          if (run.status === 'done') S.store.go('eval', 'dashboard');
        }
      },
      stop() { S.store.stopEvaluation(); },
      modeLabel: mode => S.model.TOOL_MODE_LABELS[mode] || mode || '未知',
      expLabel: mode => ({ auto: '跟随服务端', on: '开启', off: '关闭' }[mode] || '跟随服务端'),
      ms: u.fmtMs,
      go(t) { S.store.go('eval', t); },
    },
    template: `
      <div class="grid" style="grid-template-columns:minmax(0,.9fr) minmax(0,1.1fr);align-items:start">
        <div class="card"><div class="card-h"><div><div class="card-t"><ui-icon name="sliders" :size="16"/> 运行配置</div><div class="card-s">向后端服务发起批量请求并按契约校验</div></div></div>
          <div class="card-b">
            <div class="notice red mb-2" v-if="!online" style="margin-bottom:14px"><ui-icon name="alert" :size="15"/><div class="small">后端服务当前不可用（{{ st.conn.status }}）。<a href="#/service">去检查连接 →</a></div></div>
            <div class="notice mock mb-2" v-else-if="mock" style="margin-bottom:14px"><ui-icon name="alert" :size="15"/><div class="small">当前连接的是<b>规则模拟模式（{{ st.conn.health.model }}）</b>：结果仅用于功能演示，报告中会标注为模拟数据。</div></div>
            <div class="field"><label class="label">评测名称</label><input class="input" v-model="label" :placeholder="defaultLabel"><div class="hint">建议写明模型 / 配置，例如「deepseek-chat + 知识库」，便于之后做对比实验。</div></div>
            <div class="field"><label class="label">备注（随报告导出）</label><input class="input" v-model="note" placeholder="例如：知识库 22 条；本地地名词典 142 条"></div>
            <div class="field" v-if="(st.modelProfiles || []).length">
              <label class="label">模型</label>
              <select class="select" v-model="cfg.modelProfile" :disabled="ev.running">
                <option value="">服务端默认</option>
                <option v-for="p in st.modelProfiles" :key="p.id" :value="p.id">{{ p.label }} · {{ p.model }}</option>
              </select>
              <div class="hint">通过请求头 <code>X-Agent-Model-Profile</code> 选择后端配置的模型；Key 只保存在后端。做模型对比时建议先关闭经验快路径。</div>
            </div>
            <div class="field"><label class="label">请求方式</label>
              <div class="seg"><button :class="{active: cfg.mode==='batch'}" @click="cfg.mode='batch'">批量 /v1/ask/batch（推荐）</button><button :class="{active: cfg.mode==='single'}" @click="cfg.mode='single'">逐条 /v1/ask</button></div>
              <div class="hint" v-if="cfg.mode==='batch'">由后端的线程池并发执行并统一限流；响应按 id 校验。以「批」为单位刷新进度。</div>
              <div class="hint" v-else>前端并发发起请求，可看到逐条进度；注意不会受后端线程池（AGENT_MAX_WORKERS）限流保护，可能触发 LLM 429。</div></div>
            <div class="field"><label class="label">单个任务内的算子执行模式</label>
              <div class="seg">
                <button :disabled="ev.running" :class="{active: cfg.toolMode==='step_serial'}" @click="cfg.toolMode='step_serial'">逐步串行</button>
                <button :disabled="ev.running" :class="{active: cfg.toolMode==='batch_serial'}" @click="cfg.toolMode='batch_serial'">同轮串行</button>
                <button :disabled="ev.running" :class="{active: cfg.toolMode==='batch_parallel'}" @click="cfg.toolMode='batch_parallel'">同轮并行</button>
              </div>
              <div class="hint">逐步串行每轮一个工具；同轮串行把无依赖工具合批后逐个执行；同轮并行把无依赖工具合批并发执行。模式会记录在评测记录和报告中。</div></div>
            <div class="field"><label class="label">经验快路径</label>
              <div class="seg">
                <button :disabled="ev.running" :class="{active: cfg.experienceMode==='auto'}" @click="cfg.experienceMode='auto'">跟随服务端</button>
                <button :disabled="ev.running" :class="{active: cfg.experienceMode==='on'}" @click="cfg.experienceMode='on'">开启</button>
                <button :disabled="ev.running" :class="{active: cfg.experienceMode==='off'}" @click="cfg.experienceMode='off'">关闭</button>
              </div>
              <div class="hint">通过请求头覆盖服务端默认开关（默认关闭）。命中规则模板时直接执行算子链，不调用大模型；做模型能力对比时建议选择「关闭」。</div></div>
            <div class="grid g3">
              <div class="field" v-if="cfg.mode==='batch'"><label class="label">每批条数</label><input class="input" type="number" min="1" max="50" v-model.number="cfg.batchSize"></div>
              <div class="field" v-else><label class="label">并发数</label><input class="input" type="number" min="1" max="8" v-model.number="cfg.concurrency"></div>
              <div class="field"><label class="label">每条重复次数</label><input class="input" type="number" min="1" max="10" v-model.number="cfg.repeats"><div class="hint">&gt;1 可评估稳定性</div></div>
              <div class="field"><label class="label">单次超时（秒）</label><input class="input" type="number" min="10" max="900" v-model.number="cfg.timeoutSec"></div>
            </div>
            <div class="field"><label class="label">选择用例</label>
              <div class="row wrap" style="gap:6px"><button class="chip" @click="pick('')">全部</button><button class="chip" v-for="c in allCats" :key="c" @click="pick(c)">仅 {{ c }}</button><a class="small" href="#/eval/testset" style="margin-left:6px">去编辑测试集 →</a></div></div>
            <div class="notice blue" style="margin-bottom:14px"><ui-icon name="info" :size="15"/><div class="small">将运行 <b>{{ picked.length }}</b> 条用例 × <b>{{ cfg.repeats }}</b> 次 = <b>{{ jobs }}</b> 次请求；算子模式：<b>{{ modeLabel(cfg.toolMode) }}</b>。真实 LLM 通常每条 3–15 秒，请预留时间并避开 API 限流。</div></div>
            <div class="row">
              <button v-if="!ev.running" class="btn primary grow" :disabled="!picked.length || !online" @click="start"><ui-icon name="play" :size="14"/> 开始评测</button>
              <button v-else class="btn danger grow" :disabled="ev.stopping" @click="stop"><ui-icon name="stop" :size="14"/> {{ ev.stopping ? '正在中止…' : '中止评测' }}</button>
            </div>
          </div></div>

        <div class="col" style="gap:16px;min-width:0">
          <div class="card"><div class="card-h"><div><div class="card-t"><ui-icon name="activity" :size="16"/> 运行进度</div><div class="card-s">{{ ev.running || ev.progress.total ? ev.progress.phase : '尚未开始' }}</div></div><span class="tag" :class="ev.running ? 'amber' : ev.progress.total ? 'green' : ''">{{ ev.running ? '运行中' : ev.progress.total ? '已结束' : '空闲' }}</span></div>
            <div class="card-b">
              <div class="row between" style="margin-bottom:8px"><b style="font-size:26px;letter-spacing:-.03em">{{ pct }}%</b><span class="muted small">{{ ev.progress.done }} / {{ ev.progress.total }}<template v-if="ev.running"> · 已用 {{ ms(elapsed) }}<template v-if="eta"> · 预计剩余 {{ eta }}</template></template></span></div>
              <div class="progress" :class="{indet: ev.running && !ev.progress.done && cfg.mode==='batch'}"><i :style="{width: pct + '%'}"></i></div>
              <div class="grid g3 mt-3" v-if="stat"><div class="stat"><div class="sl">已完成</div><div class="sv">{{ stat.done }}</div></div><div class="stat"><div class="sl">接口成功</div><div class="sv" style="color:var(--green)">{{ stat.ok }}</div></div><div class="stat"><div class="sl">失败 / 异常</div><div class="sv" :style="{color: stat.bad ? 'var(--red)' : ''}">{{ stat.bad }}</div></div></div>
              <ui-empty v-if="!ev.progress.total" icon="activity" title="准备就绪" desc="配置好测试集与参数后，点击左侧「开始评测」。"/>
            </div></div>
          <div class="card" v-if="live.length"><div class="card-h"><div class="card-t"><ui-icon name="list" :size="16"/> 最近完成</div></div><div class="card-b">
            <div class="row" v-for="t in live" :key="t.key" style="padding:5px 0;border-bottom:1px dashed var(--line)"><span class="dot" :style="{background: t.error ? 'var(--red)' : t.raw && t.raw.success ? 'var(--green)' : 'var(--amber)'}"></span><code>{{ t.key }}</code><span class="grow ellipsis small muted">{{ t.case.query }}</span><span class="tiny faint">{{ t.raw && t.raw.meta ? ms(t.raw.meta.elapsed_ms) : '—' }}</span></div>
          </div></div>
          <div class="notice red" v-if="run && !ev.running && run.toolModeReported === false"><ui-icon name="alert" :size="15"/><div class="small">后端响应未提供 <code>meta.tool_mode</code>，无法确认本次请求的工具模式是否已生效；请连接最新版本的后端服务。</div></div>
          <div class="notice red" v-else-if="run && !ev.running && run.toolModeVerified === false"><ui-icon name="alert" :size="15"/><div class="small">后端回报的工具模式与本次选择不一致，请检查后端版本和 <code>X-Agent-Tool-Mode</code> 支持。</div></div>
          <div class="card accent" v-if="!ev.running && run && ev.progress.total"><div class="card-b row"><ui-icon name="chart" :size="20"/><div class="grow"><b>{{ run.label }}</b><div class="small muted">共 {{ run.trials.length }} 条 · {{ ms(run.durationMs) }} · {{ modeLabel(run.toolMode) }} · 经验快路径：{{ expLabel(run.experienceMode) }}</div></div><button class="btn primary" @click="go('dashboard')">查看指标 →</button></div></div>
        </div>
      </div>`,
  };
})(window.STA = window.STA || {});
