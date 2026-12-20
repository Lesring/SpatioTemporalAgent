(function (S) {
  'use strict';
  const u = S.util, E = S.evaluator;
  const C = (S.comps = S.comps || {});

  C['eval-failures'] = {
    data() { return { active: '', sel: null }; },
    computed: {
      st() { return S.store.state; },
      run() { return S.store.viewRun.value; },
      sum() { return S.store.summary.value; },
      kbCov() { return S.store.kbCoverage.value; },
      types() {
        const s = this.sum;
        if (!s) return [];
        return E.FAIL_META.filter(m => s.anyReason[m.key]).map(m => {
          const keys = s.anyReason[m.key];
          const isFail = keys.some(k => { const te = s.tes.find(t => t.key === k); return te && te.reasons.some(r => r.key === m.key && r.level === 'fail'); });
          const prim = s.failures.find(f => f.key === m.key);
          return { ...m, any: keys.length, primary: prim ? prim.count : 0, isFail, keys };
        });
      },
      cur() { return this.types.find(t => t.key === this.active) || this.types.find(t => t.isFail) || this.types[0] || null; },
      curCases() {
        if (!this.cur) return [];
        return this.cur.keys.map(k => this.sum.tes.find(t => t.key === k)).filter(Boolean);
      },
      donut() {
        const s = this.sum;
        return S.charts.donut({ items: s.failures.map(f => ({ label: f.label, value: f.count, color: f.color })), centerTop: String(s.total - s.pass), centerBottom: '失败用例', empty: '没有失败用例', width: 440 });
      },
      mid() { return S.report.midterm({ run: this.run, summary: this.sum, kbCov: this.kbCov }); },
      midHtml() { return this.mid.lines.map(l => u.esc(l).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')); },
      curIdx() { return this.sel ? this.curCases.findIndex(t => t.key === this.sel) : -1; },
      curTe() { return this.curIdx >= 0 ? this.curCases[this.curIdx] : null; },
    },
    methods: {
      ms: u.fmtMs, expect: S.report.expectOf,
      badIdx(te) { return te.norm ? te.norm.toolSteps.map((s, i) => (s.bad ? i : -1)).filter(i => i >= 0) : []; },
      reasonOf(te, key) { const r = te.reasons.find(x => x.key === key); return r ? r.detail : ''; },
      nav(d) { const n = this.curIdx + d; if (n >= 0 && n < this.curCases.length) this.sel = this.curCases[n].key; },
      async copy(text, msg) { const ok = await u.copy(text); S.store.toast(ok ? msg : '复制失败', ok ? 'ok' : 'error', 2000); },
      copyMid() { this.copy(this.mid.lines.map(l => '- ' + l).join('\n'), '已复制评测结论摘要（Markdown）'); },
      copyCases() {
        const s = this.sum;
        const md = s.failedTrials.slice(0, 15).map(te => {
          const r = te.reasons.filter(x => x.level === 'fail');
          return `- **${te.key}**（${te.category}）${te.query}\n  - 期望调用链：${S.report.expectOf(te)}；实际：${S.report.chainOf(te)}\n  - 原因：${r.map(x => `${E.FAIL[x.key].label}（${x.detail}）`).join('；')}\n  - 改进：${r.length ? E.FAIL[r[0].key].fix : ''}`;
        }).join('\n');
        this.copy(md || '（本轮没有失败用例）', '已复制失败案例（Markdown）');
      },
    },
    template: `
      <div v-if="!sum"><div class="card"><ui-empty icon="alert" title="没有可分析的评测结果" desc="请先运行评测或导入评测记录。"/></div></div>
      <div v-else class="col" style="gap:16px">
        <run-bar/>
        <div class="grid" style="grid-template-columns:minmax(0,1fr) minmax(0,1.15fr);align-items:start">
          <div class="card"><div class="card-h"><div><div class="card-t"><ui-icon name="alert" :size="16"/> 失败类型分布</div><div class="card-s">每个失败用例只按「主因」计一次（优先级见右侧列表顺序）</div></div></div><div class="card-b"><ui-chart :svg="donut"/></div></div>
          <div class="card accent"><div class="card-h"><div><div class="card-t"><ui-icon name="award" :size="16"/> 评测结论摘要（可直接写入报告）</div><div class="card-s">覆盖：真实数据跑通情况 · 指标结果 · 失败分析 · 改进计划</div></div><button class="btn sm" @click="copyMid"><ui-icon name="copy" :size="13"/>复制</button></div>
            <div class="card-b"><div class="row top" v-for="(l, i) in mid.lines" :key="i" style="padding:5px 0"><span class="tag blue sq">{{ i + 1 }}</span>            <div class="small" v-html="midHtml[i]"></div></div></div></div>
        </div>

        <div class="grid" style="grid-template-columns:300px minmax(0,1fr);align-items:start">
          <div class="card"><div class="card-h"><div class="card-t">类型（{{ types.length }}）</div></div><div class="card-b" style="padding-top:8px">
            <ui-empty v-if="!types.length" icon="check" title="没有失败或告警" desc="本轮所有用例均通过且没有告警。"/>
            <div v-for="t in types" :key="t.key" class="hist-item" :class="{active: cur && cur.key === t.key}" @click="active = t.key">
              <span class="dot" :style="{background: t.color}"></span><div class="hq"><div class="ellipsis"><b>{{ t.label }}</b></div><div class="tiny faint">{{ t.isFail ? '失败' : '告警' }} · 涉及 {{ t.any }} 条<template v-if="t.primary"> · 主因 {{ t.primary }}</template></div></div>
            </div>
          </div></div>

          <div class="col" style="gap:14px;min-width:0" v-if="cur">
            <div class="card"><div class="card-b">
              <div class="row"><span class="tag" :style="{background: cur.color + '22', color: cur.color}">{{ cur.label }}</span><span class="tag outline">涉及 {{ cur.any }} 条</span></div>
              <p class="mt-2">{{ cur.desc }}</p>
              <div class="notice blue"><ui-icon name="zap" :size="15"/><div><b>改进建议（自动生成，仅供参考）</b><div class="small">{{ cur.fix }}</div></div></div>
            </div></div>
            <div class="tbl-wrap"><table class="tbl">
              <thead><tr><th>ID</th><th>问题</th><th>期望调用链 / 实际调用链</th><th>详情</th></tr></thead>
              <tbody><tr v-for="t in curCases" :key="t.key" class="click" @click="sel = t.key">
                <td class="nowrap"><code>{{ t.key }}</code></td><td class="q"><div class="case-q">{{ t.query }}</div></td>
                <td style="min-width:220px"><ui-chain :called="t.called" :expect="t.expectGroups" :missing="t.missing" :extra="t.extra" :bad="badIdx(t)"/></td>
                <td class="small pre" style="max-width:360px">{{ reasonOf(t, cur.key) }}</td></tr></tbody>
            </table></div>
            <div class="row"><button class="btn" @click="copyCases"><ui-icon name="copy" :size="14"/>复制全部失败案例（Markdown）</button></div>
          </div>
        </div>
        <case-drawer :te="curTe" :idx="curIdx" :total="curCases.length" @close="sel = null" @nav="nav"/>
      </div>`,
  };
})(window.STA = window.STA || {});
