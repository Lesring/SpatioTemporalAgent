(function (S) {
  'use strict';
  const u = S.util;
  const P = (S.pages = S.pages || {});
  const LV = { ok: ['green', 'check', '通过'], warn: ['amber', 'alert', '告警'], fail: ['red', 'x', '不符'], skip: ['', 'minus', '跳过'], run: ['blue', 'refresh', '检查中'], pending: ['', 'clock', '等待'] };

  P.service = {
    data() { return { draft: S.store.state.settings.baseUrl, open: {}, stats: null }; },
    computed: {
      st() { return S.store.state; },
      cfg() { return this.st.settings; },
      conn() { return this.st.conn; },
      h() { return this.conn.health; },
      toolModeLabel() { return S.model.TOOL_MODE_LABELS[this.cfg.toolMode]; },
      mock() { return !!this.h && S.model.isMock(this.h.model); },
      sc() { return this.st.selfcheck; },
      counts() { return S.selfcheck.summarize(this.sc.results); },
      presets() { return u.unique(['http://127.0.0.1:8000', 'http://localhost:8000', location.protocol.startsWith('http') ? location.origin : '']).filter(Boolean); },
      storage() {
        const ev = this.st.evalState;
        let bytes = 0;
        try { Object.keys(localStorage).filter(k => k.startsWith('sta.')).forEach(k => { bytes += (localStorage.getItem(k) || '').length * 2; }); } catch (e) { /* ignore */ }
        return { runs: ev.runs.length, trials: u.sum(ev.runs.map(r => r.trials.length)), history: this.st.ask.history.length, cases: this.st.testset.length, kb: this.st.kb.items.length, bytes };
      },
      mixed() { return location.protocol === 'https:' && /^http:/i.test(this.cfg.baseUrl); },
    },
    methods: {
      LV: k => LV[k] || LV.pending, ms: u.fmtMs, ago: u.fmtAgo,
      tone(s) { return s === 'online' ? 'green' : s === 'offline' ? 'red' : 'amber'; },
      norm(v) { v = String(v || '').trim().replace(/\/+$/, ''); return v && !/^https?:\/\//i.test(v) ? 'http://' + v : v; },
      async apply(v) {
        const url = this.norm(v === undefined ? this.draft : v);
        if (!url) return;
        this.cfg.baseUrl = this.draft = url;
        await S.store.checkHealth();
        if (this.conn.status === 'online') { S.store.toast('已连接：' + url, 'ok', 2200); S.store.loadOperators(); this.fetchStats(); }
      },
      async fetchStats() { try { this.stats = (await S.api.stats()).data; } catch (e) { this.stats = null; } },
      async refresh() { await S.store.checkHealth(); if (this.conn.status === 'online') this.fetchStats(); },
      async runCheck(full) {
        const sc = this.sc;
        if (sc.running) return;
        if (full && !confirm('完整自检会向后端发送 3 条真实请求（单条问答 1 条 + 批量问答 2 条），将调用大模型并可能产生费用。继续？')) return;
        sc.running = true; sc.mode = full ? 'full' : 'basic'; sc.results = [];
        try { await S.selfcheck.run(full, r => { sc.results = r; }); sc.ts = Date.now(); } finally { sc.running = false; }
        const c = this.counts;
        S.store.toast(c.fail ? `自检完成：${c.fail} 项不符` : c.warn ? `自检完成：${c.warn} 项告警` : '自检通过：接口与契约一致', c.fail ? 'error' : c.warn ? 'warn' : 'ok', 4000);
      },
      mdReport() { return S.selfcheck.toMarkdown(this.sc.results, { ts: this.sc.ts, baseUrl: this.cfg.baseUrl, model: this.h && this.h.model }); },
      async copyMd() { const ok = await u.copy(this.mdReport()); S.store.toast(ok ? '已复制自检结果（Markdown）' : '复制失败', ok ? 'ok' : 'error', 2200); },
      dlMd() { u.download('abc-selfcheck.md', this.mdReport(), 'text/markdown;charset=utf-8'); },
      exportAll() {
        const s = this.st;
        u.download(`sta-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ format: 'sta-backup', version: 1, exportedAt: new Date().toISOString(), settings: s.settings, criteria: s.criteria, testset: s.testset, kb: { items: s.kb.items, extraPlanned: s.kb.extraPlanned }, runs: s.evalState.runs }), 'application/json');
      },
      async importAll(file) {
        if (!file) return;
        try {
          const d = JSON.parse(await file.text());
          if (d.format !== 'sta-backup') throw new Error('不是本工具导出的备份文件');
          if (!confirm('导入将覆盖当前的测试集、知识库与判定口径；评测记录会追加。继续？')) return;
          const s = this.st;
          if (d.settings) {
            const settings = { ...d.settings };
            if (!S.model.TOOL_MODES.includes(settings.toolMode)) {
              settings.toolMode = typeof settings.parallelTools === 'boolean'
                ? settings.parallelTools ? 'batch_parallel' : 'step_serial'
                : s.settings.toolMode;
            }
            delete settings.parallelTools;
            Object.assign(s.settings, settings);
          }
          if (Array.isArray(d.testset)) s.testset.splice(0, s.testset.length, ...d.testset.map(S.testset.normalizeCase));
          if (d.kb && Array.isArray(d.kb.items)) { s.kb.items.splice(0, s.kb.items.length, ...S.kb.parseItems(d.kb.items)); s.kb.extraPlanned = d.kb.extraPlanned || ''; s.kb.source = 'file'; }
          if (d.criteria) Object.assign(s.criteria, d.criteria);
          (d.runs || []).forEach(r => S.store.importRunJson(JSON.stringify({ format: 'sta-run', run: r })));
          S.store.toast('备份已导入', 'ok');
        } catch (e) { S.store.toast('导入失败：' + e.message, 'error', 5000); }
      },
      clearRuns() { if (confirm('删除全部评测记录？不可恢复。')) [...this.st.evalState.runs].forEach(r => S.store.deleteRun(r)); },
      clearHist() { if (confirm('清空问答历史？')) S.store.clearHistory(); },
      async resetAll() { if (confirm('重置全部数据（设置、测试集、知识库编辑、评测记录、历史）？不可恢复。')) { await S.store.resetAllData(); location.reload(); } },
    },
    mounted() { this.fetchStats(); },
    template: `
      <section class="page">
        <div class="page-head">
          <div><div class="eyebrow">Service &amp; Integration</div><h1>服务与联调</h1><p class="sub">配置后端服务地址，一键自检接口契约（schema 1.0），管理偏好与本地数据。</p></div>
          <div class="actions"><button class="btn primary" @click="refresh" :disabled="conn.checking"><span class="spin" v-if="conn.checking"></span><ui-icon v-else name="refresh" :size="14"/>检测连接</button></div>
        </div>

        <div class="grid g2" style="align-items:start">
          <div class="card"><div class="card-h"><div class="card-t"><ui-icon name="server" :size="16"/> 连接设置</div></div><div class="card-b">
            <div class="field"><label class="label">后端服务地址（Base URL）</label><div class="row"><input class="input mono" v-model="draft" spellcheck="false" @keydown.enter="apply()"><button class="btn primary" @click="apply()">应用并检测</button></div>
              <div class="row wrap mt-1" style="gap:6px"><span class="tiny faint">快捷：</span><button class="chip" v-for="p in presets" :key="p" @click="apply(p)">{{ p }}</button></div>
              <div class="hint">跨设备访问请填写后端服务所在机器的局域网 IP（后端默认监听 0.0.0.0:8000）。</div></div>
            <div class="notice red" v-if="mixed" style="margin-bottom:12px"><ui-icon name="alert" :size="15"/><div class="small">当前页面是 https，浏览器会拦截 http 的后端服务（混合内容）。请改用 http 打开本页。</div></div>
            <div class="grid g2"><div class="field"><label class="label">单次请求超时（秒）</label><input class="input" type="number" min="10" max="900" v-model.number="cfg.timeoutSec"></div>
              <div class="field"><label class="label">自动健康检查</label><label class="opt" style="border:0;padding:6px 0"><span class="switch"><input type="checkbox" v-model="cfg.autoHealth"><i></i></span><span class="d">每 15 秒检测一次</span></label></div></div>
            <div class="field"><label class="label">算子执行模式（本浏览器发起的请求）</label>
              <span class="tag" :class="cfg.toolMode==='batch_parallel' ? 'blue' : cfg.toolMode==='batch_serial' ? 'violet' : 'teal'">{{ toolModeLabel }}</span>
              <div class="hint">在「智能问答」或「批量评测」中切换。前端通过 <code>X-Agent-Tool-Mode</code> 按请求覆盖后端的默认模式，不影响其他请求。</div></div>
            <div class="small muted">系统只通过 HTTP 接口与后端服务通信，前端不接触大模型 API Key，也不直接调用后端算子。</div>
          </div></div>

          <div class="card"><div class="card-h"><div class="card-t"><ui-icon name="activity" :size="16"/> 后端服务状态</div><span class="tag" :class="tone(conn.status)"><span class="dot" :class="conn.status"></span>{{ {online:'在线', offline:'离线', starting:'启动中', unknown:'未检测'}[conn.status] }}</span></div><div class="card-b">
            <div class="notice red" v-if="conn.status==='offline'" style="margin-bottom:12px"><ui-icon name="alert" :size="15"/><div class="small pre">{{ conn.error }}</div></div>
            <div class="notice mock" v-if="mock" style="margin-bottom:12px"><ui-icon name="alert" :size="15"/><div class="small">当前是<b>规则模拟模式</b>（{{ h.model }}）：仅用于功能演示，结果不代表真实模型能力。</div></div>
            <div class="kv" v-if="h"><span>模型</span><b>{{ h.model || '未返回' }}</b><span>schema 版本</span><b>{{ h.schema_version }}</b><span>线程池</span><b>{{ h.max_workers }} <span class="faint small">（批量请求并发上限）</span></b><span>请求模式</span><b>{{ toolModeLabel }}</b><span>注册算子</span><b>{{ (h.operators || []).length }}</b>
              <span>累计任务</span><div><template v-if="stats && stats.stats">共 {{ stats.stats.total }} · <span style="color:var(--green)">成功 {{ stats.stats.success }}</span> · <span style="color:var(--red)">失败 {{ stats.stats.failed }}</span></template><template v-else>{{ h.stats ? '共 ' + h.stats.total : '—' }}</template></div>
              <span>上次检测</span><span>{{ conn.checkedAt ? ago(conn.checkedAt) : '—' }}</span></div>
            <ui-empty v-else icon="server" title="尚未连接" desc="请先启动后端服务：python -m spatio_temporal_agent.api.server"/>
          </div></div>
        </div>

        <div class="card" style="margin-top:16px"><div class="card-h"><div><div class="card-t"><ui-icon name="check" :size="16"/> 接口联调自检 <span class="tag blue">schema 1.0</span></div><div class="card-s">逐项核对前后端契约：字段 / 枚举 / id 对账 / 顺序 / 错误处理。「接口自检」不调用大模型（空问题与提示注入由安全守卫拦截，同样零成本）；「完整自检」会发起 3 条真实请求（单条问答 1 条与批量问答 2 条）。</div></div>
          <div class="row"><button class="btn primary" :disabled="sc.running" @click="runCheck(false)"><span class="spin" v-if="sc.running && sc.mode==='basic'"></span><ui-icon v-else name="zap" :size="14"/>接口自检</button><button class="btn" :disabled="sc.running" @click="runCheck(true)" title="含 3 条真实请求（调用 LLM）"><span class="spin" v-if="sc.running && sc.mode==='full'"></span>完整自检</button></div></div>
          <div class="card-b">
            <ui-empty v-if="!sc.results.length" icon="check" title="尚未运行自检" desc="部署或演示前先运行一次，能提前发现字段缺失、顺序错乱、状态码不符等问题。"/>
            <template v-else>
              <div class="row wrap" style="margin-bottom:10px"><span class="tag green">通过 {{ counts.ok }}</span><span class="tag amber" v-if="counts.warn">告警 {{ counts.warn }}</span><span class="tag red" v-if="counts.fail">不符 {{ counts.fail }}</span><span class="tag" v-if="counts.skip">跳过 {{ counts.skip }}</span><span class="tiny faint" v-if="sc.ts">{{ ago(sc.ts) }}</span><span class="right row"><button class="btn sm" @click="copyMd" :disabled="sc.running"><ui-icon name="copy" :size="13"/>复制结果</button><button class="btn sm" @click="dlMd" :disabled="sc.running"><ui-icon name="download" :size="13"/>下载 .md</button></span></div>
              <div class="checklist"><div class="ci" v-for="r in sc.results" :key="r.id">
                <span class="st" :class="{ok: r.level==='ok', bad: r.level==='fail', warn: r.level==='warn'}"><span class="spin" v-if="r.level==='run'" style="width:12px;height:12px"></span><ui-icon v-else :name="LV(r.level)[1]" :size="13"/></span>
                <div class="grow"><div class="row wrap"><b class="mono" style="font-size:13px">{{ r.name }}</b><span class="tag sq" :class="LV(r.level)[0]">{{ LV(r.level)[2] }}</span><span class="tag outline sq" v-if="r.full">调用 LLM</span><span class="tiny faint right" v-if="r.ms">{{ ms(r.ms) }}</span></div>
                  <div class="small muted">{{ r.desc }}</div><div class="small pre" :style="{color: r.level==='fail' ? 'var(--red)' : r.level==='warn' ? 'var(--amber)' : 'var(--text-2)'}">{{ r.detail }}</div>
                  <details class="fold" v-if="r.sample"><summary>响应样例</summary><ui-json :value="r.sample" :max="220"/></details></div></div></div>
            </template>
          </div></div>

        <div class="grid g2" style="margin-top:16px;align-items:start">
          <div class="card"><div class="card-h"><div class="card-t"><ui-icon name="sliders" :size="16"/> 界面偏好</div></div><div class="card-b">
            <div class="field"><label class="label">主题</label><div class="seg"><button :class="{active: cfg.theme==='auto'}" @click="cfg.theme='auto'">跟随系统</button><button :class="{active: cfg.theme==='light'}" @click="cfg.theme='light'"><ui-icon name="sun" :size="13"/>浅色</button><button :class="{active: cfg.theme==='dark'}" @click="cfg.theme='dark'"><ui-icon name="moon" :size="13"/>深色</button></div></div>
            <div class="field"><label class="label">地图底图</label><select class="select" v-model="cfg.basemap"><option v-for="(b, k) in $options.basemaps" :key="k" :value="k">{{ b.name }}</option></select><div class="hint">自动：国内用高德（中文地名），境外用 Esri；加载失败会自动换下一个，最后降级为离线经纬网。地图右上角也可随时切换。</div></div>
            <div class="opt" style="border:0"><label class="switch"><input type="checkbox" v-model="cfg.animate"><i></i></label><div><div class="t">逐步回放执行轨迹</div><div class="d">新问答完成后，按步骤依次出现并同步更新地图</div></div></div>
          </div></div>
          <div class="card"><div class="card-h"><div class="card-t"><ui-icon name="database" :size="16"/> 本地数据</div></div><div class="card-b">
            <div class="notice red" v-if="!st.persist.ok" style="margin-bottom:12px"><ui-icon name="alert" :size="15"/><div class="small">{{ st.persist.msg }}</div></div>
            <div class="kv" style="margin-bottom:12px"><span>评测记录</span><b>{{ storage.runs }} 次（{{ storage.trials }} 条结果）</b><span>问答历史</span><b>{{ storage.history }} 条</b><span>测试用例</span><b>{{ storage.cases }} 条</b><span>知识条目</span><b>{{ storage.kb }} 条</b><span>设置占用</span><b>{{ (storage.bytes / 1024).toFixed(1) }} KB</b></div>
            <div class="small muted" style="margin-bottom:10px">所有数据只保存在本浏览器（localStorage / IndexedDB），换电脑请导出备份。</div>
            <div class="row wrap"><button class="btn sm" @click="exportAll"><ui-icon name="download" :size="13"/>导出备份</button><label class="btn sm" style="cursor:pointer"><ui-icon name="upload" :size="13"/>导入备份<input type="file" accept=".json" class="hidden" @change="importAll($event.target.files[0])"></label><button class="btn sm danger" @click="clearHist">清空历史</button><button class="btn sm danger" @click="clearRuns">清空评测记录</button><button class="btn sm danger" @click="resetAll">重置全部</button></div>
          </div></div>
        </div>
      </section>`,
    basemaps: S.basemaps,
  };
})(window.STA = window.STA || {});
