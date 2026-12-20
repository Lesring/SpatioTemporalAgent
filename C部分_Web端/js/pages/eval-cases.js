(function (S) {
  'use strict';
  const u = S.util, E = S.evaluator;
  const C = (S.comps = S.comps || {});

  const checksOf = te => {
    const out = [];
    const c = (label, ok, detail) => out.push({ label, ok, detail: detail || '' });
    if (te.opHit !== null) c('期望算子全部调用', te.opHit, te.opHit ? '' : '缺少：' + te.missing.map(E.groupLabel).join('、'));
    if (te.orderOk !== null) c('调用顺序符合预期', te.orderOk, te.orderOk ? '' : `实际 ${te.called.join(' → ')}`);
    if (te.case.forbidOps && te.case.forbidOps.length) c('未调用禁用算子', !te.forbidden.length, te.forbidden.length ? '调用了：' + te.forbidden.join('、') : '');
    te.placeDetail.forEach(d => c(`地名「${d.expected}」已解析`, d.ok, d.ok ? '' : d.called ? '解析失败' : '未调用 resolve_place'));
    te.argsDetail.forEach(d => c(`${d.op} 关键参数`, d.ok, d.ok ? JSON.stringify(d.expected) : `期望 ${JSON.stringify(d.expected)}，实际 ${JSON.stringify(d.actual)}`));
    te.resultsDetail.forEach(d => c(`${d.op} 结果在合理范围`, d.ok, `范围 [${d.min ?? '−∞'}, ${d.max ?? '+∞'}]，实际 ${d.values.length ? d.values.map(v => u.fmtNum(v, 2)).join(' / ') : '无'}`));
    if (te.answerOk !== null) c('回答包含期望内容', te.answerOk, te.answerOk ? '' : (te.case.answerAny || []).join(' / '));
    if (te.refOk !== null) c('回答出现参考数值', te.refOk, (te.case.refAny || []).join(' / '));
    if (te.kb) c('知识检索命中', te.kb.hit, te.kb.covered ? `期望：${te.kb.required.slice(0, 3).join('、')}；实际：${te.kb.titles.join('、') || '无'}` : '知识库缺少对应条目');
    return out;
  };

  C['case-drawer'] = {
    props: { te: Object, idx: Number, total: Number },
    emits: ['close', 'nav'],
    computed: {
      open() { return !!this.te; },
      checks() { return this.te ? checksOf(this.te) : []; },
      bad() { return this.te && this.te.norm ? this.te.norm.toolSteps.map((s, i) => (s.bad ? i : -1)).filter(i => i >= 0) : []; },
      mock() { return this.te && this.te.norm && S.model.isMock(this.te.norm.meta.model); },
    },
    methods: { F: k => E.FAIL[k], ms: u.fmtMs },
    mounted() {
      this._k = e => { if (!this.open || /INPUT|TEXTAREA|SELECT/.test((e.target || {}).tagName || '')) return; if (e.key === 'ArrowLeft') this.$emit('nav', -1); if (e.key === 'ArrowRight') this.$emit('nav', 1); };
      window.addEventListener('keydown', this._k);
    },
    beforeUnmount() { window.removeEventListener('keydown', this._k); },
    template: `
      <ui-drawer :open="open" @close="$emit('close')">
        <template #title><div v-if="te" class="row"><code style="font-size:14px">{{ te.key }}</code><span class="tag" :class="te.pass ? 'green' : 'red'">{{ te.pass ? '通过' : (te.primary ? F(te.primary).label : '失败') }}</span><span class="tag sq" v-for="r in te.reasons.filter(x => x.level==='warn')" :key="r.key" :title="r.detail">{{ F(r.key).label }}</span></div></template>
        <template #actions><span class="tiny faint">{{ idx + 1 }} / {{ total }}</span><button class="btn ghost sm icon" @click="$emit('nav', -1)" title="上一条 (←)"><ui-icon name="chevLeft"/></button><button class="btn ghost sm icon" @click="$emit('nav', 1)" title="下一条 (→)"><ui-icon name="chevRight"/></button></template>
        <template v-if="te">
          <div class="card pad">
            <div class="tiny faint">问题</div><div style="font-size:15px;font-weight:650;margin:2px 0 10px" class="pre">{{ te.query }}</div>
            <div class="row top wrap" style="gap:18px">
              <div><div class="tiny faint" style="margin-bottom:5px">期望调用链 / 实际调用链</div><ui-chain :called="te.called" :expect="te.expectGroups" :missing="te.missing" :extra="te.extra" :bad="bad"/></div>
              <div v-if="te.case.note" class="small muted"><ui-icon name="info" :size="13"/> {{ te.case.note }}</div>
            </div>
          </div>
          <div class="card" v-if="te.reasons.length"><div class="card-h"><div class="card-t"><ui-icon name="alert" :size="16"/> 判定原因</div></div><div class="card-b">
            <div class="row top" v-for="(r, i) in te.reasons" :key="i" style="padding:5px 0"><span class="tag sq" :class="r.level==='fail' ? 'red' : 'amber'" style="min-width:86px;justify-content:center">{{ F(r.key).label }}</span><div class="small pre">{{ r.detail }}</div></div>
          </div></div>
          <div class="card" v-if="checks.length"><div class="card-h"><div class="card-t"><ui-icon name="check" :size="16"/> 逐项检查</div></div><div class="card-b checklist">
            <div class="ci" v-for="(c, i) in checks" :key="i"><span class="st" :class="c.ok ? 'ok' : 'bad'"><ui-icon :name="c.ok ? 'check' : 'x'" :size="13"/></span><div><b>{{ c.label }}</b><div class="small muted pre" v-if="c.detail">{{ c.detail }}</div></div></div>
          </div></div>
          <template v-if="te.norm"><result-view layout="stack" :norm="te.norm" :fit-key="te.key"/></template>
          <div v-else class="notice red"><ui-icon name="alert" :size="16"/><div><b>没有收到合法响应</b><div class="small pre">{{ te.trial.error && te.trial.error.message }}</div></div></div>
        </template>
      </ui-drawer>`,
  };

  C['eval-cases'] = {
    data() { return { status: 'all', cat: '', exec: '', fail: '', q: '', sort: 'order', sel: -1 }; },
    computed: {
      st() { return S.store.state; },
      run() { return S.store.viewRun.value; },
      sum() { return S.store.summary.value; },
      cats() { return this.sum ? u.unique(this.sum.tes.map(t => t.category)) : []; },
      fails() { return this.sum ? this.sum.failures : []; },
      rows() {
        if (!this.sum) return [];
        const q = this.q.trim().toLowerCase();
        let r = this.sum.tes.filter(t => {
          if (this.status === 'pass' && !t.pass) return false;
          if (this.status === 'fail' && t.pass) return false;
          if (this.status === 'warn' && !(t.pass && t.reasons.length)) return false;
          if (this.cat && t.category !== this.cat) return false;
          if (this.exec === 'completed' && !(t.ok && t.finalStatus === 'completed')) return false;
          if (this.exec === 'partial' && !(t.ok && t.finalStatus === 'partial')) return false;
          if (this.exec === 'failed' && !(!t.ok || !t.success)) return false;
          if (this.fail && t.primary !== this.fail) return false;
          if (q && !(t.key + t.query + t.called.join(' ')).toLowerCase().includes(q)) return false;
          return true;
        });
        if (this.sort === 'latency') r = r.slice().sort((a, b) => (b.latencyMs || 0) - (a.latencyMs || 0));
        else if (this.sort === 'tools') r = r.slice().sort((a, b) => b.toolCount - a.toolCount);
        return r;
      },
      curTe() { return this.sel >= 0 ? this.rows[this.sel] || null : null; },
    },
    methods: {
      F: k => E.FAIL[k], ms: u.fmtMs, catColor: S.testset.catColor,
      execLabel(t) {
        if (!t.ok) return '异常';
        if (t.finalStatus === 'partial') return '部分完成';
        if (!t.success) return '失败';
        if (t.finalStatus === 'completed') return '完成';
        return '—';
      },
      execClass(t) {
        if (!t.ok || !t.success) return 'red';
        if (t.finalStatus === 'partial') return 'amber';
        return 'green';
      },
      badIdx(te) { return te.norm ? te.norm.toolSteps.map((s, i) => (s.bad ? i : -1)).filter(i => i >= 0) : []; },
      nav(d) { const n = this.sel + d; if (n >= 0 && n < this.rows.length) this.sel = n; },
      exportCsv() { u.download('evaluation-cases.csv', S.report.csv({ summary: this.sum }), 'text/csv;charset=utf-8'); },
    },
    template: `
      <div v-if="!sum"><div class="card"><ui-empty icon="list" title="没有可查看的评测结果" desc="请先运行评测或导入评测记录。"/></div></div>
      <div v-else class="col" style="gap:14px">
        <run-bar/>
        <div class="card"><div class="card-b row wrap">
          <div class="seg"><button :class="{active: status==='all'}" @click="status='all'">全部 <span class="badge">{{ sum.total }}</span></button><button :class="{active: status==='pass'}" @click="status='pass'">通过 <span class="badge">{{ sum.pass }}</span></button><button :class="{active: status==='fail'}" @click="status='fail'">失败 <span class="badge">{{ sum.total - sum.pass }}</span></button><button :class="{active: status==='warn'}" @click="status='warn'">通过但有告警</button></div>
          <select class="select sm" v-model="cat" style="width:auto"><option value="">全部类别</option><option v-for="c in cats" :key="c" :value="c">{{ c }}</option></select>
          <select class="select sm" v-model="exec" style="width:auto" title="按后端原始执行状态筛选"><option value="">全部执行状态</option><option value="completed">已完成（{{ sum.status.completed }}）</option><option value="partial">部分完成（{{ sum.status.partial }}）</option><option value="failed">失败或异常（{{ sum.status.failed + sum.status.error }}）</option></select>
          <select class="select sm" v-model="fail" style="width:auto"><option value="">全部失败类型</option><option v-for="f in fails" :key="f.key" :value="f.key">{{ f.label }}（{{ f.count }}）</option></select>
          <select class="select sm" v-model="sort" style="width:auto"><option value="order">按用例顺序</option><option value="latency">按耗时降序</option><option value="tools">按调用次数降序</option></select>
          <div style="position:relative;flex:1;min-width:160px"><input class="input sm" v-model="q" placeholder="搜索 ID / 问题 / 算子…" style="padding-left:32px"><span style="position:absolute;left:10px;top:7px;color:var(--faint)"><ui-icon name="search" :size="15"/></span></div>
          <button class="btn sm" @click="exportCsv"><ui-icon name="download" :size="13"/>导出 CSV</button>
        </div></div>
        <div class="tbl-wrap"><table class="tbl">
          <thead><tr><th style="width:60px">结果</th><th>ID</th><th style="width:84px">执行状态</th><th>类别</th><th>问题</th><th>期望调用链 / 实际调用链</th><th>原因</th><th class="num">耗时</th><th class="num">调用</th></tr></thead>
          <tbody>
            <tr v-for="(t, i) in rows" :key="t.key" class="click" :class="{sel: i === sel}" @click="sel = i">
              <td><span class="tag" :class="t.pass ? 'green' : 'red'">{{ t.pass ? '通过' : '失败' }}</span></td>
              <td class="nowrap"><code>{{ t.key }}</code></td>
              <td><span class="tag sq" :class="execClass(t)" :title="'原始响应 success=' + t.success + '，final_status=' + (t.finalStatus || '—')">{{ execLabel(t) }}</span></td>
              <td><span class="tag sq" :style="{background: catColor(t.category) + '22', color: catColor(t.category)}">{{ t.category }}</span></td>
              <td class="q"><div class="case-q">{{ t.query }}</div></td>
              <td style="min-width:240px"><ui-chain :called="t.called" :expect="t.expectGroups" :missing="t.missing" :extra="t.extra" :bad="badIdx(t)"/></td>
              <td><div class="row wrap" style="gap:4px"><span class="tag sq" :class="r.level==='fail' ? 'red' : 'amber'" v-for="r in t.reasons" :key="r.key + r.detail" :title="r.detail">{{ F(r.key).label }}</span><span v-if="!t.reasons.length" class="faint">—</span></div></td>
              <td class="num nowrap">{{ ms(t.latencyMs) }}</td><td class="num">{{ t.toolCount }}</td>
            </tr>
            <tr v-if="!rows.length"><td colspan="9"><ui-empty icon="filter" title="没有符合筛选条件的结果"/></td></tr>
          </tbody>
        </table></div>
        <case-drawer :te="curTe" :idx="sel" :total="rows.length" @close="sel = -1" @nav="nav"/>
      </div>`,
  };
})(window.STA = window.STA || {});
