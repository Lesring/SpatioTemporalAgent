(function (S) {
  'use strict';
  const u = S.util;
  const P = (S.pages = S.pages || {});

  const typeText = p => {
    if (!p) return 'any';
    if (p.type === 'array') return 'array<' + typeText(p.items) + '>';
    if (p.type === 'object' && p.properties) return '{' + Object.keys(p.properties).join(', ') + '}';
    return p.type || 'any';
  };

  P.ops = {
    data() { return { q: '', cat: '', raw: false, openRaw: {} }; },
    computed: {
      st() { return S.store.state; },
      ops() { return this.st.ops; },
      cov() { return S.store.kbCoverage.value; },
      casesByOp() {
        const m = {};
        this.st.testset.filter(c => c.enabled).forEach(c => u.unique(c.expectOps.flatMap(g => g.split('|'))).forEach(o => { m[o] = (m[o] || 0) + 1; }));
        return m;
      },
      list() {
        const byName = new Map(this.ops.schemas.map(s => [s.function && s.function.name, s]));
        const names = this.ops.names.length ? this.ops.names : [...byName.keys()];
        return names.map(name => {
          const s = byName.get(name), fn = (s && s.function) || {};
          const props = (fn.parameters && fn.parameters.properties) || {}, req = (fn.parameters && fn.parameters.required) || [];
          const row = this.cov.rows.find(r => r.key === name);
          return {
            name, info: S.opInfo(name), known: !!S.opMeta[name], desc: fn.description || '', schema: s || null,
            params: Object.entries(props).map(([k, v]) => ({ k, type: typeText(v), req: req.includes(k), desc: (v && v.description) || '' })),
            kb: row ? row.covered : false, kbTitles: row ? row.items.map(x => x.title) : [], cases: this.casesByOp[name] || 0,
          };
        });
      },
      cats() { return u.unique(this.list.map(o => o.info.cat)); },
      shown() {
        const q = this.q.trim().toLowerCase();
        return this.list.filter(o => (!this.cat || o.info.cat === this.cat) && (!q || (o.name + o.info.zh + o.desc).toLowerCase().includes(q)));
      },
      orphan() { return this.ops.loaded ? Object.keys(S.opMeta).filter(k => !this.ops.names.includes(k)) : []; },
      unknown() { return this.list.filter(o => !o.known).map(o => o.name); },
      noCase() { return this.list.filter(o => !o.cases).length; },
      noKb() { return this.list.filter(o => !o.kb && o.name).length; },
    },
    methods: {
      tryIt(o) {
        this.st.ask.query = o.info.example || `请调用 ${o.name} 完成一个示例计算。`;
        S.store.go('ask');
      },
      catTone(c) { return c === '时间' ? 'teal' : c === '地名' ? 'amber' : 'blue'; },
      refresh() { S.store.loadOperators(); },
      copyJson() { u.copy(u.pretty({ schema_version: '1.0', operators: this.ops.names, schemas: this.ops.schemas })).then(ok => S.store.toast(ok ? '已复制 /v1/operators 内容' : '复制失败', ok ? 'ok' : 'error', 1800)); },
    },
    mounted() { if (!this.ops.loaded && S.store.state.conn.status !== 'offline') S.store.loadOperators(); },
    template: `
      <section class="page">
        <div class="page-head">
          <div><div class="eyebrow">Tool Registry</div><h1>算子目录</h1><p class="sub">直接读取 B 的 <code>/v1/operators</code>：展示实际注册的工具、参数 schema，并对照知识库覆盖与测试集覆盖，方便三方核对。</p></div>
          <div class="actions"><button class="btn" @click="copyJson" :disabled="!ops.loaded"><ui-icon name="copy" :size="14"/>复制原始 JSON</button><button class="btn primary" @click="refresh" :disabled="ops.loading"><span class="spin" v-if="ops.loading"></span><ui-icon v-else name="refresh" :size="14"/>刷新算子</button></div>
        </div>

        <div class="notice red" v-if="ops.error" style="margin-bottom:14px"><ui-icon name="alert" :size="15"/><div><b>读取失败</b><div class="small pre">{{ ops.error }}</div></div></div>
        <div class="notice" v-if="unknown.length" style="margin-bottom:14px"><ui-icon name="info" :size="15"/><div class="small">以下算子是新注册的，前端还没有登记中文名 / 示例：<span class="tag mono sq" v-for="n in unknown" :key="n" style="margin-right:4px">{{ n }}</span>　可在 <code>js/data/op_meta.js</code> 补充，不补充也不影响使用。</div></div>
        <div class="notice" v-if="orphan.length" style="margin-bottom:14px"><ui-icon name="alert" :size="15"/><div class="small">前端登记了、但 B 当前未注册的算子：<span class="tag mono sq" v-for="n in orphan" :key="n" style="margin-right:4px">{{ n }}</span>（可能被 B 改名 / 移除，请确认接口一致）</div></div>

        <div class="grid g4" style="margin-bottom:16px" v-if="list.length">
          <div class="stat"><div class="sl">已注册算子</div><div class="sv">{{ list.length }}</div><div class="sn">{{ cats.map(c => c + ' ' + list.filter(o => o.info.cat === c).length).join(' · ') }}</div></div>
          <div class="stat"><div class="sl">知识库已覆盖</div><div class="sv" style="color:var(--green)">{{ list.length - noKb }}<span class="small muted"> / {{ list.length }}</span></div><div class="sn">缺口 {{ noKb }} 个</div></div>
          <div class="stat"><div class="sl">测试集已覆盖</div><div class="sv" style="color:var(--primary)">{{ list.length - noCase }}<span class="small muted"> / {{ list.length }}</span></div><div class="sn">无用例 {{ noCase }} 个</div></div>
          <div class="stat"><div class="sl">schema 版本</div><div class="sv">1.0</div><div class="sn">{{ st.conn.health ? '模型 ' + (st.conn.health.model || '—') : '' }}</div></div>
        </div>

        <div class="row wrap" style="margin-bottom:14px">
          <div style="position:relative;flex:1;min-width:200px"><input class="input sm" v-model="q" placeholder="搜索算子名 / 中文名 / 描述…" style="padding-left:32px"><span style="position:absolute;left:10px;top:7px;color:var(--faint)"><ui-icon name="search" :size="15"/></span></div>
          <div class="seg"><button :class="{active: !cat}" @click="cat=''">全部</button><button v-for="c in cats" :key="c" :class="{active: cat===c}" @click="cat=c">{{ c }}</button></div>
        </div>

        <div class="card" v-if="!list.length"><ui-empty icon="tool" title="还没有读取到算子" desc="请确认 B 服务在线后点击「刷新算子」。"><button class="btn primary" @click="refresh"><ui-icon name="refresh" :size="14"/>刷新算子</button></ui-empty></div>
        <div class="grid g2" v-else>
          <div class="card op-card" v-for="o in shown" :key="o.name">
            <div class="row top"><div class="grow"><div class="on">{{ o.name }}</div><div class="row wrap mt-1" style="gap:5px"><span class="tag sq" :class="catTone(o.info.cat)">{{ o.info.cat }}</span><b style="font-size:13px">{{ o.info.zh }}</b></div></div>
              <span class="tag sq" :class="o.kb ? 'green' : 'amber'" :title="o.kb ? '知识条目：' + o.kbTitles.join('、') : '知识库中还没有对应条目'"><ui-icon name="book" :size="11"/>{{ o.kb ? '有知识' : '缺知识' }}</span>
              <span class="tag sq" :class="o.cases ? 'blue' : 'amber'" :title="'测试集中期望该算子的用例数'"><ui-icon name="list" :size="11"/>{{ o.cases }} 用例</span></div>
            <p class="small muted mt-2" style="margin-bottom:6px">{{ o.desc || '（B 未提供 description）' }}</p>
            <table class="param-tbl" v-if="o.params.length"><tbody><tr v-for="p in o.params" :key="p.k"><td>{{ p.k }}<span v-if="p.req" style="color:var(--red)"> *</span></td><td class="mono muted">{{ p.type }}</td><td class="muted">{{ p.desc }}</td></tr></tbody></table>
            <div class="row mt-2"><button class="btn sm" @click="tryIt(o)"><ui-icon name="play" :size="12"/>试一试</button><button class="btn ghost sm" v-if="o.schema" @click="openRaw[o.name] = !openRaw[o.name]"><ui-icon name="code" :size="12"/>schema</button><span class="tiny faint ellipsis right" v-if="o.info.example" :title="o.info.example" style="max-width:55%">例：{{ o.info.example }}</span></div>
            <div class="mt-2" v-if="openRaw[o.name]"><ui-json :value="o.schema" :max="260"/></div>
          </div>
        </div>
        <div class="card" v-if="list.length && !shown.length"><ui-empty icon="filter" title="没有匹配的算子"/></div>
      </section>`,
  };
})(window.STA = window.STA || {});
