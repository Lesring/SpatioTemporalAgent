(function (S) {
  'use strict';
  const u = S.util;
  const C = (S.comps = S.comps || {});

  C['eval-report'] = {
    data() { return { includeKb: true, tab: 'html', busy: '' }; },
    computed: {
      st() { return S.store.state; },
      run() { return S.store.viewRun.value; },
      sum() { return S.store.summary.value; },
      kbCov() { return S.store.kbCoverage.value; },
      payload() { return { run: this.run, summary: this.sum, criteria: this.sum.criteria, kbCov: this.includeKb ? this.kbCov : null }; },
      htmlStr() { return S.report.html(this.payload); },
      mdStr() { return S.report.markdown(this.payload); },
      mock() { return S.report.isMock(this.run); },
      base() { return (this.run.label || 'report').replace(/[^\w\u4e00-\u9fff-]+/g, '_').slice(0, 40); },
      figures() {
        const C2 = S.charts, col = S.colors, s = this.sum, k = s.kpi;
        const base = S.report.charts(s);
        const kp = [['业务流程准确率', k.flow], ['算子选择准确率', k.op], ['地名解析率', k.place], ['关键参数正确率', k.args], ['知识检索命中率', k.kb], ['接口 success 率', k.api]].filter(x => x[1].den);
        const cov = this.kbCov;
        return [
          { key: 'kpi', title: '核心指标', svg: C2.hbar({ items: kp.map(([l, r]) => ({ label: l, value: r.rate, text: `${u.fmtPct(r.rate)}（${r.num}/${r.den}）`, color: l.startsWith('业务') ? col.primary : col.teal })), max: 1, width: 640, labelMax: 150, valueW: 130 }) },
          { key: 'category', title: '各类别准确率', svg: base.cat },
          { key: 'failures', title: '失败类型分布', svg: base.fail },
          { key: 'operators', title: '期望算子命中率', svg: base.ops },
          { key: 'latency', title: '端到端耗时分布', svg: base.lat },
          { key: 'kb', title: '知识库覆盖（按算子）', svg: C2.donut({ items: [{ label: '已有知识条目', value: cov.coveredCount, color: col.green }, { label: '尚无条目（缺口）', value: cov.total - cov.coveredCount, color: col.red }], centerTop: u.fmtPct(cov.rate, 0), centerBottom: '覆盖率', width: 460 }) },
        ];
      },
    },
    methods: {
      ms: u.fmtMs,
      dl(kind) {
        if (kind === 'html') u.download(`${this.base}.html`, this.htmlStr, 'text/html;charset=utf-8');
        else if (kind === 'md') u.download(`${this.base}.md`, this.mdStr, 'text/markdown;charset=utf-8');
        else if (kind === 'csv') u.download(`${this.base}-cases.csv`, S.report.csv({ summary: this.sum }), 'text/csv;charset=utf-8');
        else if (kind === 'json') u.download(`${this.base}-run.json`, S.store.exportRunJson(this.run), 'application/json');
      },
      openWin() {
        const url = URL.createObjectURL(new Blob([this.htmlStr], { type: 'text/html;charset=utf-8' }));
        const w = window.open(url, '_blank');
        if (!w) S.store.toast('浏览器拦截了新窗口，请允许弹窗后重试', 'warn');
        else S.store.toast('已在新窗口打开：按 Ctrl+P 可另存为 PDF', 'ok', 4000);
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      },
      async copyMd() { const ok = await u.copy(this.mdStr); S.store.toast(ok ? 'Markdown 已复制' : '复制失败', ok ? 'ok' : 'error', 1800); },
      figSvg(f) { return S.charts.standalone(f.svg, { title: f.title }); },
      saveSvg(f) { u.download(`${this.base}-${f.key}.svg`, this.figSvg(f), 'image/svg+xml;charset=utf-8'); },
      async savePng(f) {
        this.busy = f.key;
        try { u.download(`${this.base}-${f.key}.png`, await u.svgToPng(this.figSvg(f), 2)); } catch (e) { S.store.toast('导出 PNG 失败：' + e.message, 'error'); } finally { this.busy = ''; }
      },
    },
    template: `
      <div v-if="!sum"><div class="card"><ui-empty icon="file" title="没有可导出的评测结果" desc="请先运行评测或导入评测记录。"/></div></div>
      <div v-else class="col" style="gap:16px">
        <run-bar/>
        <div class="card"><div class="card-b">
          <div class="row wrap">
            <button class="btn primary" @click="dl('html')"><ui-icon name="download" :size="14"/>下载 HTML 报告</button>
            <button class="btn" @click="dl('md')"><ui-icon name="file" :size="14"/>下载 Markdown</button>
            <button class="btn" @click="dl('csv')"><ui-icon name="list" :size="14"/>逐条结果 CSV</button>
            <button class="btn" @click="dl('json')" title="含全部原始响应，可导入回本工具复现"><ui-icon name="database" :size="14"/>原始记录 JSON</button>
            <button class="btn" @click="openWin"><ui-icon name="external" :size="14"/>新窗口打开 / 打印 PDF</button>
            <button class="btn ghost" @click="copyMd"><ui-icon name="copy" :size="14"/>复制 Markdown</button>
            <label class="check right"><input type="checkbox" v-model="includeKb"> 报告包含知识库完整度</label>
          </div>
          <div class="hint mt-2">报告自带样式与内嵌图表，是一个可独立分发的单文件；其中的「改进建议」是根据失败类型生成的草稿，提交前请结合实际情况审阅。</div>
        </div></div>
        <div class="notice mock" v-if="mock"><ui-icon name="alert" :size="16"/><div>该评测来自模拟后端：导出的报告顶部会带醒目的「模拟数据」警示，请勿作为真实评测结果提交。</div></div>

        <div class="card">
          <div class="card-h"><div class="card-t"><ui-icon name="eye" :size="16"/> 报告预览</div><div class="seg"><button :class="{active: tab==='html'}" @click="tab='html'">HTML</button><button :class="{active: tab==='md'}" @click="tab='md'">Markdown 源码</button></div></div>
          <div class="card-b">
            <iframe v-if="tab==='html'" class="rep-frame" sandbox="" :srcdoc="htmlStr" title="评测报告预览"></iframe>
            <pre v-else class="json" style="max-height:720px">{{ mdStr }}</pre>
          </div>
        </div>

        <div class="card"><div class="card-h"><div><div class="card-t"><ui-icon name="chart" :size="16"/> 实验图表导出</div><div class="card-s">白底、内联样式，可直接插入 PPT / 论文；PNG 为 2 倍清晰度</div></div></div>
          <div class="card-b"><div class="charts-grid">
            <div class="card soft" v-for="f in figures" :key="f.key" style="padding:14px"><div class="row between" style="margin-bottom:8px"><b>{{ f.title }}</b><span class="row"><button class="btn sm" @click="saveSvg(f)">SVG</button><button class="btn sm" :disabled="busy===f.key" @click="savePng(f)"><span class="spin" v-if="busy===f.key"></span>PNG</button></span></div><ui-chart :svg="f.svg"/></div>
          </div></div></div>
      </div>`,
  };
})(window.STA = window.STA || {});
