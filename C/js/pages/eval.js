(function (S) {
  'use strict';
  const P = (S.pages = S.pages || {});

  const TABS = [
    ['testset', '测试集', 'list'],
    ['run', '运行评测', 'play'],
    ['dashboard', '指标看板', 'chart'],
    ['cases', '逐条结果', 'file'],
    ['failures', '失败分析', 'alert'],
    ['compare', '对比实验', 'git'],
    ['report', '报告导出', 'download'],
  ];

  P.eval = {
    computed: {
      st() { return S.store.state; },
      tab() { return this.st.ui.evalTab; },
      ev() { return this.st.evalState; },
      tabs() {
        const sum = S.store.summary.value;
        const badge = {
          testset: this.st.testset.filter(c => c.enabled).length,
          dashboard: sum ? S.util.fmtPct(sum.kpi.flow.rate, 0) : '',
          cases: sum ? sum.total : '',
          failures: sum ? sum.total - sum.pass : '',
          compare: S.store.runs.value.length || '',
        };
        return TABS.map(([key, label, icon]) => ({ key, label, icon, badge: badge[key] }));
      },
    },
    methods: { setTab(t) { S.store.go('eval', t); } },
    template: `
      <section class="page">
        <div class="page-head">
          <div><div class="eyebrow">Evaluation Lab</div><h1>批量评测</h1><p class="sub">建立测试集 → 批量运行 → 自动判定「算子选择 / 地名解析 / 业务流程」→ 失败归因与改进建议 → 一键生成可提交的评测报告。</p></div>
          <div class="actions"><span class="tag blue">对齐题目指标：知识库完整度 · 业务流程准确率</span></div>
        </div>
        <div class="seg" style="margin-bottom:16px">
          <button v-for="t in tabs" :key="t.key" :class="{active: tab === t.key}" @click="setTab(t.key)"><ui-icon :name="t.icon" :size="14"/>{{ t.label }}<span class="badge" v-if="t.badge !== ''">{{ t.badge }}</span><span v-if="t.key==='run' && ev.running" class="spin" style="width:11px;height:11px;color:var(--primary)"></span></button>
        </div>
        <eval-testset v-if="tab === 'testset'"/>
        <eval-run v-else-if="tab === 'run'"/>
        <eval-dashboard v-else-if="tab === 'dashboard'"/>
        <eval-cases v-else-if="tab === 'cases'"/>
        <eval-failures v-else-if="tab === 'failures'"/>
        <eval-compare v-else-if="tab === 'compare'"/>
        <eval-report v-else-if="tab === 'report'"/>
      </section>`,
  };
})(window.STA = window.STA || {});
