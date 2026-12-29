(function (S) {
  'use strict';
  const u = S.util;
  const C = (S.comps = S.comps || {});
  const P = (S.pages = S.pages || {});

  const EXAMPLES = [
    { g: '空间', items: [['两地距离', 'P01'], ['方位角', 'P03'], ['缓冲区', 'P04'], ['终点推算', 'P05'], ['点在多边形内', 'G01'], ['边界框重叠', 'G05'], ['折线长度', 'G07']] },
    { g: '时间', items: [['时间间隔', 'T02'], ['时区换算', 'T03'], ['事件筛选', 'T05'], ['时序重采样', 'T06']] },
    { g: '复合', items: [['距离 + 方位角', 'C01'], ['空间 + 时间', 'C03'], ['缓冲区 + 判断', 'C05'], ['出发再回算', 'C04']] },
    { g: '边界', items: [['缺少参数', 'E01'], ['未知地名', 'E02'], ['POI 能力边界', 'E03'], ['地名歧义', 'E06']] },
  ];
  const queryOf = id => { const c = S.testset.DEFAULT.find(x => x.id === id); return c ? c.query : ''; };

  C['ask-composer'] = {
    props: { running: Boolean, elapsed: Number },
    emits: ['run', 'cancel'],
    computed: {
      st() { return S.store.state; },
      groups() { return EXAMPLES; },
      len() { return this.st.ask.query.length; },
      sidShort() { return String(this.st.ask.sessionId || '').slice(-8); },
      modeDescription() {
        return {
          step_serial: '每轮一个工具；结果回传后再问 LLM。',
          batch_serial: '无依赖工具同轮返回，由后端逐个执行后再回传。',
          batch_parallel: '无依赖工具同轮返回，由后端并发执行后再回传。',
        }[this.st.settings.toolMode];
      },
    },
    methods: {
      ex(id) { this.st.ask.query = queryOf(id); this.$nextTick(() => this.$refs.ta && this.$refs.ta.focus()); },
      run() { this.$emit('run', this.st.ask.query); },
      clear() { this.st.ask.query = ''; this.$refs.ta && this.$refs.ta.focus(); },
      newSess() { S.store.newSession(); },
    },
    template: `
      <div class="card composer">
        <div class="row between" style="margin-bottom:8px">
          <div class="card-t"><ui-icon name="send" :size="16"/> 提出一个时空计算任务</div>
          <span class="tiny faint">{{ len }}/4000 · <kbd>Ctrl</kbd>+<kbd>Enter</kbd> 运行</span>
        </div>
        <textarea ref="ta" class="textarea" v-model="st.ask.query" maxlength="4000" placeholder="用自然语言描述任务，例如：计算武汉大学到东湖的距离，以及从武汉大学看东湖的方位角。" @keydown.ctrl.enter.prevent="run" @keydown.meta.enter.prevent="run"></textarea>
        <div class="chip-group" v-for="g in groups" :key="g.g"><span class="cl">{{ g.g }}</span><button class="chip" v-for="it in g.items" :key="it[1]" @click="ex(it[1])" :title="'示例：' + it[1]">{{ it[0] }}</button></div>
        <div class="field mt-2"><label class="label">本次工具模式</label>
          <div class="seg">
            <button :disabled="running" :class="{active: st.settings.toolMode==='step_serial'}" @click="st.settings.toolMode='step_serial'">逐步串行</button>
            <button :disabled="running" :class="{active: st.settings.toolMode==='batch_serial'}" @click="st.settings.toolMode='batch_serial'">同轮串行</button>
            <button :disabled="running" :class="{active: st.settings.toolMode==='batch_parallel'}" @click="st.settings.toolMode='batch_parallel'">同轮并行</button>
          </div>
          <div class="tiny faint mt-1">{{ modeDescription }}</div>
        </div>
        <div class="field mt-2" v-if="(st.modelProfiles || []).length">
          <label class="label">模型</label>
          <select class="select" v-model="st.settings.modelProfile" :disabled="running">
            <option value="">服务端默认</option>
            <option v-for="p in st.modelProfiles" :key="p.id" :value="p.id">{{ p.label }} · {{ p.model }}</option>
          </select>
          <div class="tiny faint mt-1">切换后仅影响之后发起的请求；模型 API Key 保存在后端配置中。</div>
        </div>
        <div class="field mt-2"><label class="label">多轮会话与经验快路径</label>
          <div class="row wrap" style="gap:10px;align-items:center">
            <label class="small" style="cursor:pointer"><input type="checkbox" v-model="st.settings.sessionEnabled" :disabled="running"> 启用多轮会话</label>
            <span class="tiny faint" v-if="st.settings.sessionEnabled">会话 {{ sidShort || '尚未创建' }}</span>
            <button class="btn ghost sm" v-if="st.settings.sessionEnabled" :disabled="running" @click="newSess">新会话</button>
            <span class="label" style="margin-left:8px">经验快路径</span>
            <div class="seg">
              <button :disabled="running" :class="{active: st.settings.experienceMode==='auto'}" @click="st.settings.experienceMode='auto'">跟随服务端</button>
              <button :disabled="running" :class="{active: st.settings.experienceMode==='on'}" @click="st.settings.experienceMode='on'">开启</button>
              <button :disabled="running" :class="{active: st.settings.experienceMode==='off'}" @click="st.settings.experienceMode='off'">关闭</button>
            </div>
          </div>
          <div class="tiny faint mt-1">多轮会话：同一会话内继承最近若干轮上下文；经验快路径：命中规则模板时直接执行算子链，不调用大模型（默认跟随服务端设置）。</div>
        </div>
        <div class="row mt-3">
          <button v-if="!running" class="btn primary grow" :disabled="!st.ask.query.trim()" @click="run"><ui-icon name="play" :size="14"/> 运行 Agent</button>
          <button v-else class="btn danger grow" @click="$emit('cancel')"><span class="spin"></span> 执行中 {{ (elapsed / 1000).toFixed(1) }}s · 点击取消</button>
          <button class="btn" @click="clear" :disabled="running || !st.ask.query"><ui-icon name="x" :size="14"/> 清空</button>
        </div>
        <div v-if="st.ask.error" class="notice red mt-2"><ui-icon name="alert" :size="15"/><div class="pre">{{ st.ask.error }}</div></div>
      </div>`,
  };

  C['ask-history'] = {
    props: { currentId: String },
    emits: ['load'],
    computed: {
      st() { return S.store.state; },
      list() { return this.st.ask.history; },
      groups() {
        const map = new Map();
        const groups = [];
        let single = null;
        [...this.list].sort((a, b) => (a.ts || 0) - (b.ts || 0)).forEach(e => {
          const meta = e.raw && e.raw.meta && typeof e.raw.meta === 'object' ? e.raw.meta : {};
          const sid = String(e.sessionId || meta.session_id || '').trim();
          if (!sid) {
            if (!single) { single = { key: 'single', kind: 'single', id: '', short: '', entries: [], latest: 0 }; groups.push(single); }
            single.entries.push({ entry: e, turn: null });
            single.latest = Math.max(single.latest, e.ts || 0);
            return;
          }
          let g = map.get(sid);
          if (!g) { g = { key: 'session:' + sid, kind: 'session', id: sid, short: sid.slice(-8), entries: [], latest: 0 }; map.set(sid, g); groups.push(g); }
          const t = Number(meta.session_turns);
          g.entries.push({ entry: e, turn: Number.isFinite(t) && t > 0 ? t : null });
          g.latest = Math.max(g.latest, e.ts || 0);
        });
        groups.forEach(g => {
          if (g.kind === 'single') g.entries.reverse();
          else g.entries.forEach((it, i) => { if (!it.turn) it.turn = i + 1; });
          g.current = g.kind === 'session' && g.id === this.st.ask.sessionId;
        });
        groups.sort((a, b) => b.latest - a.latest);
        return groups;
      },
      currentGroup() { return this.groups.find(g => g.current) || null; },
      pendingSession() { return this.st.settings.sessionEnabled && this.st.ask.sessionId && !this.currentGroup; },
      pendingShort() { return String(this.st.ask.sessionId || '').slice(-8); },
    },
    methods: {
      tone(e) { const f = e.raw && e.raw.process && e.raw.process.final_status; return f === 'completed' ? 'var(--green)' : f === 'partial' ? 'var(--amber)' : 'var(--red)'; },
      ago: u.fmtAgo, ms: u.fmtMs,
      del(e) { S.store.deleteHistory(e.id); },
      clear() { if (confirm('确定清空全部问答历史？')) S.store.clearHistory(); },
      resume(g) { S.store.resumeSession(g.id); },
    },
    template: `
      <div class="card">
        <div class="card-h"><div class="card-t"><ui-icon name="history" :size="16"/> 问答历史 <span class="tag">{{ list.length }}</span></div><button class="btn ghost sm" v-if="list.length" @click="clear"><ui-icon name="trash" :size="13"/>清空</button></div>
        <div class="card-b">
          <ui-empty v-if="!list.length" icon="history" title="还没有记录" desc="每次运行的完整响应都会保存在浏览器里，可随时回看。"/>
          <div class="hist" v-else>
            <div v-if="pendingSession" class="hsess-h"><span class="tag green sq">会话 {{ pendingShort }}</span><span class="tiny faint">当前会话 · 尚无问答</span></div>
            <div class="hsess" v-for="g in groups" :key="g.key">
              <div class="hsess-h">
                <template v-if="g.kind === 'session'">
                  <span class="tag sq" :class="g.current ? 'green' : 'outline'">会话 {{ g.short }}</span>
                  <span class="tiny faint">{{ g.entries.length }} 轮</span>
                  <span v-if="g.current" class="tiny" style="color:var(--green)">当前会话</span>
                  <button v-else class="btn ghost sm" @click.stop="resume(g)" title="将后续提问接在该会话之后">继续</button>
                </template>
                <template v-else><span class="tag outline sq">单轮问答</span><span class="tiny faint">未开启多轮会话</span></template>
              </div>
              <div class="hist-item" v-for="it in g.entries" :key="it.entry.id" :class="{active: it.entry.id === currentId}" @click="$emit('load', it.entry)">
                <span v-if="it.turn" class="tag outline sq hturn">#{{ it.turn }}</span>
                <span class="dot" :style="{background: tone(it.entry)}"></span>
                <div class="hq"><div class="ellipsis" :title="it.entry.query">{{ it.entry.query }}</div><div class="tiny faint">{{ ago(it.entry.ts) }} · {{ ms(it.entry.raw && it.entry.raw.meta && it.entry.raw.meta.elapsed_ms) }}</div></div>
                <button class="btn ghost sm icon x" @click.stop="del(it.entry)" aria-label="删除"><ui-icon name="x" :size="13"/></button>
              </div>
            </div>
          </div>
        </div>
      </div>`,
  };

  P.ask = {
    data() { return { fresh: false, elapsed: 0, timer: null }; },
    computed: {
      st() { return S.store.state; },
      norm() { const c = this.st.ask.current; return c ? S.model.normalize(c.raw) : null; },
      contextFallback() {
        const st = this.st;
        const cur = st.ask.current;
        const n = this.norm;
        if (!cur || !n) return null;
        if (!n.success || n.meta.experienceHit || n.toolSteps.length) return null;
        const sid = n.meta.sessionId;
        const turns = n.meta.sessionTurns;
        if (!sid || !(turns > 1)) return null;
        let best = null;
        for (const e of st.ask.history) {
          if (!e || e.id === cur.id) continue;
          const meta = e.raw && e.raw.meta && typeof e.raw.meta === 'object' ? e.raw.meta : {};
          const esid = String(e.sessionId || meta.session_id || '');
          if (esid !== sid) continue;
          const pn = S.model.normalize(e.raw);
          if (!pn.toolSteps.length) continue;
          const pv = S.geo.extract(pn.steps);
          if (!(pv.hasMap || pv.hasTime)) continue;
          const t = Number(meta.session_turns);
          const score = Number.isFinite(t) ? t : 0;
          if (!best || score > best.score || (score === best.score && (e.ts || 0) > (best.entry.ts || 0))) {
            best = { entry: e, steps: pn.steps, score, turn: Number.isFinite(t) && t > 0 ? t : null };
          }
        }
        if (!best) return null;
        return {
          steps: best.steps,
          label: `本轮未调用算子，以下为沿用会话${best.turn ? '第 ' + best.turn + ' 轮' : '中上一轮'}「${u.truncate(best.entry.query, 40)}」的可视化结果（算子调用与结果来自上一轮）。`,
        };
      },
      running() { return this.st.ask.running; },
      offline() { return this.st.conn.status === 'offline'; },
    },
    watch: {
      running(v) {
        clearInterval(this.timer);
        if (v) { this.elapsed = 0; const t0 = Date.now(); this.timer = setInterval(() => { this.elapsed = Date.now() - t0; }, 100); }
      },
    },
    beforeUnmount() { clearInterval(this.timer); },
    methods: {
      async run(q) { const e = await S.store.ask(q); this.fresh = !!e; },
      load(e) { this.fresh = false; S.store.loadHistoryEntry(e); },
      cancel() { S.store.cancelAsk(); },
      check() { S.store.checkHealth(); },
      go(p) { S.store.go(p); },
      copyCmd() { u.copy('python -m spatio_temporal_agent.api.server').then(() => S.store.toast('启动命令已复制', 'ok', 1800)); },
    },
    template: `
      <section class="page">
        <div class="page-head">
          <div><div class="eyebrow">Agent Playground</div><h1>智能问答</h1><p class="sub">用自然语言发起空间与时间计算，完整查看「知识检索 → 算子调用 → 回答」执行链路，并在地图 / 时间轴上直观看到结果。</p></div>
          <div class="actions"><span class="tag blue">schema 1.0</span><button class="btn" @click="go('eval')"><ui-icon name="chart" :size="14"/> 批量评测</button></div>
        </div>

        <div v-if="offline" class="notice red mb-2" style="margin-bottom:14px">
          <ui-icon name="alert" :size="16"/>
          <div class="grow"><b>后端服务未连接</b>（{{ st.settings.baseUrl }}）。请先在后端项目目录运行 <code>python -m spatio_temporal_agent.api.server</code>，并确认地址与端口正确。
            <div class="row mt-1"><button class="btn sm" @click="check"><ui-icon name="refresh" :size="13"/>重新检测</button><button class="btn sm" @click="copyCmd"><ui-icon name="copy" :size="13"/>复制启动命令</button><button class="btn sm" @click="go('service')"><ui-icon name="sliders" :size="13"/>修改地址</button></div></div>
        </div>

        <result-view v-if="norm && !running" :norm="norm" :client-ms="st.ask.current.clientMs" :animate="fresh && st.settings.animate" :fit-key="st.ask.current.id" :fallback-steps="contextFallback ? contextFallback.steps : null" :fallback-label="contextFallback ? contextFallback.label : ''">
          <template #top><ask-composer :running="running" :elapsed="elapsed" @run="run" @cancel="cancel"/></template>
          <template #side><ask-history :current-id="st.ask.current && st.ask.current.id" @load="load"/></template>
        </result-view>

        <div v-else class="workspace">
          <div class="col" style="gap:16px;min-width:0">
            <ask-composer :running="running" :elapsed="elapsed" @run="run" @cancel="cancel"/>
            <div v-if="running" class="card answer"><div class="thinking"><span class="pulse-dots"><span></span><span></span><span></span></span><div><b>Agent 正在工作</b><div class="small">检索领域知识 → 规划任务 → 调用算子 → 组织回答（LLM 多轮调用通常需要数秒）</div></div></div>
              <div class="skeleton mt-3" style="height:14px;width:92%"></div><div class="skeleton mt-1" style="height:14px;width:76%"></div><div class="skeleton mt-1" style="height:14px;width:58%"></div></div>
            <div v-else class="card"><ui-empty icon="chat" title="等待你的第一个问题" desc="选择上方的示例，或直接输入自然语言。回答、算子调用链、知识库命中与地图可视化会显示在这里。"/></div>
          </div>
          <div class="col" style="gap:16px;min-width:0">
            <div class="card"><div class="card-h"><div class="card-t"><ui-icon name="map" :size="16"/> 结果可视化</div></div><div class="card-b"><div class="viz-empty"><div><div class="big empty" style="padding:0"><div class="big"><ui-icon name="globe" :size="24"/></div></div><b>地图与时间轴</b><div class="small mt-1">运行后会按算子结果自动绘制：<br>距离连线 · 方位箭头 · 缓冲圆 · 多边形 · 时间区间</div></div></div></div></div>
            <ask-history :current-id="''" @load="load"/>
          </div>
        </div>
      </section>`,
  };
})(window.STA = window.STA || {});
