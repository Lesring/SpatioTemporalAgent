(function (S) {
  'use strict';
  const u = S.util, E = S.evaluator;
  const C = (S.comps = S.comps || {});

  C['eval-compare'] = {
    data() { return { onlyDiff: true, over: false }; },
    computed: {
      st() { return S.store.state; },
      runs() { return S.store.runs.value; },
      ids: { get() { return this.st.evalState.compareIds; }, set(v) { this.st.evalState.compareIds = v; } },
      sums() {
        const ctx = S.store.kbCtx.value;
        return this.runs.filter(r => this.ids.includes(r.id)).map((r, i) => ({ run: r, sum: E.summarize(r.trials, this.st.criteria, ctx), color: S.palette[i % S.palette.length] }));
      },
      all() {
        const ctx = S.store.kbCtx.value;
        return this.runs.map(r => ({ run: r, sum: E.summarize(r.trials, this.st.criteria, ctx) }));
      },
      metrics() {
        const rows = [
          ['业务流程准确率', s => s.kpi.flow.rate, 'pct', true], ['算子选择准确率', s => s.kpi.op.rate, 'pct', true], ['地名解析率', s => s.kpi.place.rate, 'pct', true],
          ['关键参数正确率', s => s.kpi.args.rate, 'pct', true], ['知识检索命中率', s => s.kpi.kb.rate, 'pct', true], ['接口 success 率', s => s.kpi.api.rate, 'pct', true],
          ['失败用例数', s => s.total - s.pass, 'int', false], ['平均耗时', s => s.latency.mean, 'ms', false], ['P95 耗时', s => s.latency.p95, 'ms', false], ['平均算子调用 / 任务', s => s.toolCount.mean, 'num', null],
        ];
        return rows.map(([label, fn, kind, hi]) => {
          const vals = this.sums.map(x => fn(x.sum));
          const valid = vals.filter(v => v != null && Number.isFinite(v));
          const best = hi === null || valid.length < 2 ? null : hi ? Math.max(...valid) : Math.min(...valid);
          const allSame = valid.length > 1 && valid.every(v => v === valid[0]);
          return { label, kind, vals, best: allSame ? null : best };
        });
      },
      chart() {
        if (this.sums.length < 2) return '';
        const labels = ['业务流程', '算子选择', '地名解析', '参数', '知识检索', '接口 success'];
        return S.charts.vbar({
          labels, width: 720, height: 280, yMax: 1,
          series: this.sums.map(x => ({ name: x.run.label.length > 16 ? x.run.label.slice(0, 15) + '…' : x.run.label, color: x.color, values: [x.sum.kpi.flow.rate, x.sum.kpi.op.rate, x.sum.kpi.place.rate, x.sum.kpi.args.rate, x.sum.kpi.kb.rate, x.sum.kpi.api.rate] })),
          valueLabels: this.sums.length <= 3,
        });
      },
      matrix() {
        if (this.sums.length < 2) return { rows: [], reg: 0, imp: 0, same: 0 };
        const order = [], seen = new Set();
        this.sums.forEach(x => x.sum.tes.forEach(t => { if (!seen.has(t.key)) { seen.add(t.key); order.push(t.key); } }));
        const maps = this.sums.map(x => new Map(x.sum.tes.map(t => [t.key, t])));
        let reg = 0, imp = 0, same = 0;
        const rows = order.map(k => {
          const cells = maps.map(m => m.get(k) || null);
          const states = cells.map(c => (c ? (c.pass ? 1 : 0) : -1));
          const diff = new Set(states.filter(s => s >= 0)).size > 1;
          const base = states[0];
          const last = states[states.length - 1];
          if (base >= 0 && last >= 0) { if (base === 1 && last === 0) reg++; else if (base === 0 && last === 1) imp++; else same++; }
          const any = cells.find(Boolean);
          return { key: k, query: any.query, category: any.category, cells, diff };
        });
        return { rows: this.onlyDiff ? rows.filter(r => r.diff) : rows, reg, imp, same, total: rows.length };
      },
    },
    methods: {
      ms: u.fmtMs, fdt: u.fmtDateTime,
      fmt(kind, v) { return v == null || !Number.isFinite(v) ? '—' : kind === 'pct' ? u.fmtPct(v) : kind === 'ms' ? u.fmtMs(v) : kind === 'int' ? String(v) : v.toFixed(2); },
      toggle(id) { this.ids = this.ids.includes(id) ? this.ids.filter(x => x !== id) : [...this.ids, id]; },
      selectAll() { this.ids = this.runs.map(r => r.id); },
      isMock(r) { return S.model.isMock(r.model); },
      flow(r) { const x = this.all.find(a => a.run.id === r.id); return x ? x.sum.kpi.flow.rate : null; },
      view(r) { this.st.evalState.selectedRunId = r.id; S.store.go('eval', 'dashboard'); },
      del(r) { if (confirm(`删除评测记录「${r.label}」？`)) S.store.deleteRun(r); },
      async readFile(file) {
        if (!file) return;
        try { const r = S.store.importRunJson(await file.text()); S.store.toast(`已导入「${r.label}」`, 'ok'); } catch (e) { S.store.toast('导入失败：' + e.message, 'error', 5000); }
      },
      onDrop(e) { this.over = false; [...e.dataTransfer.files].forEach(f => this.readFile(f)); },
      cellTip(c) { return c ? (c.pass ? '通过' : c.primary ? E.FAIL[c.primary].label : '失败') : '该次评测未包含此用例'; },
    },
    template: `
      <div class="col" style="gap:16px">
        <div class="card"><div class="card-h"><div><div class="card-t"><ui-icon name="history" :size="16"/> 评测历史 <span class="tag">{{ runs.length }}</span></div><div class="card-s">勾选 2 次及以上评测进行对比（如不同模型 / 有无知识库 / 修复前后）；第一个勾选的作为基线</div></div>
          <div class="row"><label class="btn sm" style="cursor:pointer"><ui-icon name="upload" :size="13"/>导入记录<input type="file" accept=".json" multiple class="hidden" @change="readFile($event.target.files[0])"></label><button class="btn sm" @click="selectAll" v-if="runs.length > 1">全选</button></div></div>
          <div class="card-b" @dragover.prevent="over = true" @dragleave="over = false" @drop.prevent="onDrop">
            <ui-empty v-if="!runs.length" icon="history" title="还没有评测记录" desc="运行评测后会自动保存在浏览器里；也可以把导出的 .json 记录拖到这里导入。"/>
            <div class="tbl-wrap" v-else :class="{drop: over}"><table class="tbl">
              <thead><tr><th style="width:36px"></th><th>评测</th><th>模型</th><th>时间</th><th class="num">用例</th><th class="num">流程准确率</th><th class="num">耗时</th><th style="width:90px"></th></tr></thead>
              <tbody><tr v-for="r in runs" :key="r.id" :class="{sel: ids.includes(r.id)}">
                <td><input type="checkbox" :checked="ids.includes(r.id)" @change="toggle(r.id)"></td>
                <td><b>{{ r.label }}</b> <span class="tag red sq" v-if="isMock(r)">MOCK</span> <span class="tag amber sq" v-if="r.status==='stopped'">已中止</span><div class="tiny faint" v-if="r.note">{{ r.note }}</div></td>
                <td><code>{{ r.model || '—' }}</code></td><td class="nowrap small">{{ fdt(r.createdAt) }}</td><td class="num">{{ r.trials.length }}</td>
                <td class="num"><b>{{ fmt('pct', flow(r)) }}</b></td><td class="num nowrap">{{ ms(r.durationMs) }}</td>
                <td class="nowrap"><button class="btn ghost sm icon" title="查看指标" @click="view(r)"><ui-icon name="eye" :size="14"/></button><button class="btn ghost sm icon danger" title="删除" @click="del(r)"><ui-icon name="trash" :size="14"/></button></td></tr></tbody>
            </table></div>
          </div></div>

        <div v-if="sums.length >= 2" class="col" style="gap:16px">
          <div class="card"><div class="card-h"><div><div class="card-t"><ui-icon name="chart" :size="16"/> 指标对比</div><div class="card-s">加粗为该指标上最优的一次评测</div></div><div class="legend"><span v-for="x in sums" :key="x.run.id"><i :style="{background: x.color}"></i>{{ x.run.label }}</span></div></div>
            <div class="card-b"><div class="grid" style="grid-template-columns:minmax(0,1fr) minmax(0,1.1fr);align-items:start"><div class="tbl-wrap"><table class="tbl">
              <thead><tr><th>指标</th><th class="num" v-for="x in sums" :key="x.run.id"><span class="dot" :style="{background: x.color, display:'inline-block', marginRight:'6px'}"></span>{{ x.run.label.length > 14 ? x.run.label.slice(0, 13) + '…' : x.run.label }}</th></tr></thead>
              <tbody><tr v-for="m in metrics" :key="m.label"><td>{{ m.label }}</td><td class="num" v-for="(v, i) in m.vals" :key="i" :style="m.best != null && v === m.best ? 'font-weight:800;color:var(--green)' : ''">{{ fmt(m.kind, v) }}</td></tr></tbody></table></div>
              <ui-chart :svg="chart"/></div></div></div>

          <div class="card"><div class="card-h"><div><div class="card-t"><ui-icon name="git" :size="16"/> 逐用例对比</div><div class="card-s">以第一个勾选的评测为基线：改进 <b style="color:var(--green)">{{ matrix.imp }}</b> · 退步 <b style="color:var(--red)">{{ matrix.reg }}</b> · 不变 {{ matrix.same }}</div></div><label class="check"><input type="checkbox" v-model="onlyDiff"> 仅看有差异</label></div>
            <div class="card-b"><div class="tbl-wrap"><table class="tbl matrix"><thead><tr><th style="text-align:left">ID</th><th style="text-align:left">问题</th><th v-for="x in sums" :key="x.run.id"><span class="dot" :style="{background: x.color, display:'inline-block'}"></span></th></tr></thead>
              <tbody><tr v-for="r in matrix.rows" :key="r.key" :class="{'cell-diff': false}"><td style="text-align:left"><code>{{ r.key }}</code></td><td style="text-align:left;max-width:420px"><div class="case-q ellipsis" :title="r.query">{{ r.query }}</div></td>
                <td v-for="(c, i) in r.cells" :key="i" :class="{'cell-diff': r.diff}" :title="cellTip(c)"><span v-if="!c" class="faint">—</span><span v-else-if="c.pass" class="cell-ok">✓</span><span v-else class="cell-bad">✗</span></td></tr>
                <tr v-if="!matrix.rows.length"><td :colspan="2 + sums.length"><ui-empty icon="check" title="各次评测的用例结果完全一致"/></td></tr></tbody></table></div></div></div>
        </div>
        <div class="card" v-else-if="runs.length"><div class="card-b"><div class="notice blue"><ui-icon name="info" :size="15"/><div class="small">请在上方勾选至少 2 次评测。典型对比实验：同一测试集下，换模型 / 开关知识库 / 修复前后各跑一次，并在「运行配置」里给每次起一个清晰的名字。</div></div></div></div>
      </div>`,
  };
})(window.STA = window.STA || {});
