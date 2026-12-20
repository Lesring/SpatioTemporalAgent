(function (S) {
  'use strict';
  const u = S.util, E = S.evaluator;
  const C = (S.comps = S.comps || {});

  C['run-bar'] = {
    computed: {
      st() { return S.store.state; },
      runs() { return S.store.runs.value; },
      run() { return S.store.viewRun.value; },
      mock() { return this.run && (S.model.isMock(this.run.model) || this.run.trials.some(t => t.raw && t.raw.meta && S.model.isMock(t.raw.meta.model))); },
      selId: {
        get() { return this.run ? this.run.id : ''; },
        set(v) { this.st.evalState.selectedRunId = v; },
      },
    },
    methods: {
      ms: u.fmtMs, fdt: u.fmtDateTime,
      rename() {
        const v = prompt('评测名称', this.run.label);
        if (v != null && v.trim()) S.store.renameRun(this.run, v.trim());
      },
      note() {
        const v = prompt('备注（会写入报告）', this.run.note || '');
        if (v != null) S.store.renameRun(this.run, this.run.label, v);
      },
      regrade() {
        const n = S.store.regrade(this.run);
        S.store.toast(`已用当前测试集的期望重新判定 ${n} 条（原始响应不变）`, 'ok');
      },
      exportJson() { u.download(`run-${this.run.label.replace(/[^\w\u4e00-\u9fff-]+/g, '_')}.json`, S.store.exportRunJson(this.run), 'application/json'); },
      del() { if (confirm(`删除评测记录「${this.run.label}」？此操作不可恢复。`)) S.store.deleteRun(this.run); },
    },
    template: `
      <div v-if="run">
        <div class="runbar">
          <ui-icon name="activity" :size="16"/>
          <select class="select sm" v-model="selId" style="width:auto;max-width:340px"><option v-for="r in runs" :key="r.id" :value="r.id">{{ r.label }}</option></select>
          <span class="tag blue">{{ run.trials.length }} 条</span>
          <span class="tag outline" v-if="run.model"><ui-icon name="zap" :size="11"/>{{ run.model }}</span>
          <span class="tag outline"><ui-icon name="clock" :size="11"/>{{ fdt(run.createdAt) }}</span>
          <span class="tag outline">耗时 {{ ms(run.durationMs) }}</span>
          <span class="tag outline" v-if="run.repeats > 1">×{{ run.repeats }} 次</span>
          <span class="tag amber" v-if="run.status==='stopped'">已中止</span><span class="tag amber" v-if="run.status==='running'">运行中</span>
          <span class="tag red" v-if="mock">模拟数据</span>
          <span class="right row" style="gap:4px"><button class="btn ghost sm" @click="rename"><ui-icon name="edit" :size="13"/>重命名</button><button class="btn ghost sm" @click="note" title="编辑备注"><ui-icon name="file" :size="13"/>备注</button><button class="btn ghost sm" @click="regrade" title="用当前测试集的期望重新判定这次的原始响应"><ui-icon name="refresh" :size="13"/>重新判定</button><button class="btn ghost sm" @click="exportJson"><ui-icon name="download" :size="13"/>导出</button><button class="btn ghost sm danger" @click="del"><ui-icon name="trash" :size="13"/></button></span>
        </div>
        <div class="notice mock" v-if="mock" style="margin-bottom:14px"><ui-icon name="alert" :size="16"/><div>这次评测来自规则模拟模式（模型名带 mock 前缀）：仅用于功能演示，请勿把这些数据当作真实模型的评测结果写入报告。</div></div>
        <div class="small muted" v-if="run.note" style="margin:-6px 0 14px"><ui-icon name="file" :size="13"/> {{ run.note }}</div>
      </div>`,
  };

  const KPI_DEF = {
    flow: '业务流程准确率（核心指标）= 通过的用例 ÷ 全部用例。通过 = 有回答、期望算子全部命中，且满足下方所选判定口径（地名解析、关键参数、合理性范围、回答关键词等）。',
    op: '算子选择准确率 = 期望算子全部出现在实际调用链中的用例 ÷ 设定了期望算子的用例（期望算子 ⊆ meta.operator_names）。',
    place: '地名解析率 = 期望解析的地名都被 resolve_place 成功解析的用例 ÷ 涉及地名的用例。',
    kb: '知识检索命中率 = 检索结果含期望算子相关知识条目的用例 ÷ 知识库中有对应条目的用例。知识库没有条目的用例单独计为「缺口」。',
    api: '接口 success 率 = 响应 success=true 的用例 ÷ 全部用例。仅代表接口层成功，不等于业务正确。',
  };

  C['eval-dashboard'] = {
    data() { return { critOpen: false }; },
    computed: {
      st() { return S.store.state; },
      run() { return S.store.viewRun.value; },
      sum() { return S.store.summary.value; },
      kbCov() { return S.store.kbCoverage.value; },
      cr() { return this.st.criteria; },
      kpis() {
        const k = this.sum.kpi, col = S.colors;
        const tone = r => (r.rate == null ? col.gray : r.rate >= 0.85 ? col.green : r.rate >= 0.6 ? col.primary : r.rate >= 0.4 ? col.amber : col.red);
        const g = (key, title, r, sub, main) => ({ key, title, main, def: KPI_DEF[key], sub: sub || (r.den ? `${r.num} / ${r.den}` : '无适用用例'), svg: S.charts.gauge({ value: r.rate, color: tone(r), size: 124 }) });
        return [
          g('flow', '业务流程准确率', k.flow, '', true),
          g('op', '算子选择准确率', k.op),
          g('place', '地名解析率', k.place),
          g('kb', '知识检索命中率', k.kb, k.kb.den ? `${k.kb.num} / ${k.kb.den}${k.kbGap ? ' · 缺口 ' + k.kbGap : ''}` : (k.kbGap ? `知识库缺口 ${k.kbGap} 条` : '无适用用例')),
          g('api', '接口 success 率', k.api),
        ];
      },
      charts() {
        const C2 = S.charts, col = S.colors, s = this.sum;
        const base = S.report.charts(s);
        const ops = C2.hbar({
          items: s.byOperator.filter(o => o.calls || o.expected).sort((a, b) => b.calls - a.calls).slice(0, 14).map(o => ({ label: o.op, value: o.calls, text: `${o.calls}${o.errors ? ' · 报错 ' + o.errors : ''}`, color: o.errors ? col.amber : col.primary })),
        });
        const lat = C2.hbar({
          items: s.byCategory.map(c => ({ label: c.category, value: c.latency || 0, text: u.fmtMs(c.latency), color: col.violet })), fmt: u.fmtMs,
        });
        const hit = C2.hbar({
          items: s.byOperator.filter(o => o.expected).sort((a, b) => a.hit / a.expected - b.hit / b.expected || b.expected - a.expected).slice(0, 14)
            .map(o => ({ label: o.op, value: o.hit / o.expected, text: `${o.hit}/${o.expected}`, color: o.hit === o.expected ? col.green : o.hit === 0 ? col.red : col.amber })), max: 1,
        });
        return { ...base, ops, lat2: lat, hit };
      },
      insights() {
        const s = this.sum, out = [];
        if (!s.total) return out;
        const cats = s.byCategory.filter(c => c.total >= 1).sort((a, b) => a.flow - b.flow);
        if (cats.length > 1 && cats[0].flow < 1) out.push({ icon: 'flag', tone: 'amber', text: `「${cats[0].category}」类别流程准确率最低：${u.fmtPct(cats[0].flow)}（${cats[0].pass}/${cats[0].total}），建议优先分析。` });
        const worstOp = s.byOperator.filter(o => o.expected && o.hit < o.expected).sort((a, b) => (b.expected - b.hit) - (a.expected - a.hit))[0];
        if (worstOp) out.push({ icon: 'tool', tone: 'violet', text: `算子 ${worstOp.op} 被期望 ${worstOp.expected} 次，实际漏选 ${worstOp.expected - worstOp.hit} 次（命中率 ${u.fmtPct(worstOp.hit / worstOp.expected)}）。` });
        const top = s.failures.slice().sort((a, b) => b.count - a.count)[0];
        if (top) out.push({ icon: 'alert', tone: 'red', text: `最主要的失败原因是「${top.label}」：${top.count} 条，占失败用例的 ${u.fmtPct(top.count / Math.max(1, s.total - s.pass), 0)}。` });
        else out.push({ icon: 'check', tone: 'green', text: '本轮没有失败用例，建议补充更难的边界用例以检验鲁棒性。' });
        const slow = s.tes.filter(t => t.ok).sort((a, b) => b.latencyMs - a.latencyMs)[0];
        if (slow) out.push({ icon: 'clock', tone: '', text: `最慢的用例是 ${slow.key}（${u.fmtMs(slow.latencyMs)}，${slow.toolCount} 次算子调用）；平均 ${u.fmtMs(s.latency.mean)}，P95 ${u.fmtMs(s.latency.p95)}。` });
        const gaps = this.kbCov.rows.filter(r => !r.covered).length;
        if (gaps) out.push({ icon: 'book', tone: 'blue', text: `知识库覆盖率 ${u.fmtPct(this.kbCov.rate)}：${gaps} 个算子尚无知识条目${s.kpi.kbGap ? `，影响 ${s.kpi.kbGap} 条用例的知识检索` : ''}。` });
        if (s.redundantTrials) out.push({ icon: 'copy', tone: '', text: `${s.redundantTrials} 条用例存在重复算子调用（如同一地名多次解析）。` });
        return out;
      },
      toggles() {
        return [
          ['allowPartial', 'partial 视为流程成功', '有算子报错但最终给出了回答（final_status=partial）仍算成功（接口契约口径）'],
          ['checkOrder', '检查调用顺序', '仅对用例中勾选「要求按顺序」的生效'],
          ['strictExtra', '多余算子判失败', '默认只告警；开启后期望之外的算子调用会让用例失败'],
          ['helperPlace', 'resolve_place 视为辅助算子', '关闭后：未列入期望的 resolve_place 也算多余'],
          ['checkPlaces', '检查地名解析', '期望解析的地名必须被 resolve_place 成功解析'],
          ['checkArgs', '检查关键参数', '用例中设定的期望参数必须出现在某次调用中'],
          ['checkResults', '检查结果合理性范围', '发现同名地名歧义、坐标错误等；不是计算精度要求'],
          ['checkAnswer', '检查回答关键词（行为类）', '例如缺参应追问、能力边界应说明'],
          ['checkAnswerNums', '检查回答数值一致性（仅告警）', '回答中带单位的距离/角度/时间应能在某次算子成功结果中找到，允许单位换算与千分位；不影响流程准确率'],
          ['checkRef', '检查参考数值（辅助）', '地理计算数值准确率不在评测范围内，默认关闭'],
          ['kbInFlow', '知识检索未命中判失败', '默认只告警，不影响流程准确率'],
        ];
      },
    },
    methods: {
      ms: u.fmtMs, pct: u.fmtPct,
      resetCr() { Object.assign(this.st.criteria, S.evaluator.DEFAULT_CRITERIA); },
      go(t) { S.store.go('eval', t); },
    },
    template: `
      <div v-if="!run"><div class="card"><ui-empty icon="chart" title="还没有评测记录" desc="先运行一次批量评测，或导入队友 / 之前导出的评测记录。"><button class="btn primary" @click="go('run')"><ui-icon name="play" :size="14"/>去运行评测</button></ui-empty></div></div>
      <div v-else class="col" style="gap:16px">
        <run-bar/>

        <div class="kpis">
          <div class="kpi" :class="{main: k.main}" v-for="k in kpis" :key="k.key"><div class="kt">{{ k.title }}<ui-info :text="k.def"/></div><ui-chart :svg="k.svg"/><div class="kv2">{{ k.sub }}</div></div>
        </div>

        <div class="grid g4">
          <div class="stat"><div class="sl">平均端到端耗时</div><div class="sv">{{ ms(sum.latency.mean) }}</div><div class="sn">P50 {{ ms(sum.latency.median) }} · P95 {{ ms(sum.latency.p95) }}</div></div>
          <div class="stat"><div class="sl">平均算子调用</div><div class="sv">{{ sum.toolCount.mean.toFixed(2) }} <span class="small muted">次/任务</span></div><div class="sn">工具计算 {{ ms(sum.timeBreak.tool) }} · LLM/网络 ≈ {{ ms(sum.timeBreak.other) }}</div></div>
          <div class="stat" title="按后端原始响应统计（success / final_status）：守卫拦截的 success=false 会计入失败或异常，但业务评测可按预期拒绝判通过；因此这里不等于业务流程通过数"><div class="sl">原始执行状态</div><div class="sv"><span style="color:var(--green)">{{ sum.status.completed }}</span> <span class="faint">/</span> <span style="color:var(--amber)">{{ sum.status.partial }}</span> <span class="faint">/</span> <span style="color:var(--red)">{{ sum.status.failed + sum.status.error }}</span></div><div class="sn">已完成 / 部分完成 / 失败或异常（原始响应口径）</div></div>
          <div class="stat" v-if="sum.repeats"><div class="sl">稳定性（每条 ×{{ sum.repeats.k }}）</div><div class="sv">{{ pct(sum.repeats.consistent, 0) }}</div><div class="sn">结果一致 · pass@any {{ pct(sum.repeats.passAny, 0) }} · pass@all {{ pct(sum.repeats.passAll, 0) }}</div></div>
          <div class="stat" v-else><div class="sl">算子级召回 / 精确</div><div class="sv">{{ pct(sum.opMicro.recall, 0) }} <span class="faint">/</span> {{ pct(sum.opMicro.precision, 0) }}</div><div class="sn">期望算子被调用的比例 / 调用中属于期望的比例</div></div>
        </div>

        <div class="card"><div class="card-h"><div class="card-t"><ui-icon name="zap" :size="16"/> 关键发现</div><span class="tag">自动生成</span></div><div class="card-b">
          <div class="row top" v-for="(it, i) in insights" :key="i" style="padding:6px 0"><span class="tag sq" :class="it.tone"><ui-icon :name="it.icon" :size="13"/></span><div>{{ it.text }}</div></div>
        </div></div>

        <div class="charts-grid">
          <div class="card chart-card"><div class="card-h"><div><div class="card-t">分类准确率</div><div class="card-s">各测试类别的流程准确率与算子选择准确率</div></div></div><div class="card-b"><ui-chart :svg="charts.cat"/></div></div>
          <div class="card chart-card"><div class="card-h"><div><div class="card-t">失败类型分布</div><div class="card-s">按「主因」归类，详见「失败分析」</div></div></div><div class="card-b"><ui-chart :svg="charts.fail"/></div></div>
          <div class="card chart-card"><div class="card-h"><div><div class="card-t">期望算子命中率（由低到高）</div><div class="card-s">哪些算子最容易被漏选</div></div></div><div class="card-b"><ui-chart :svg="charts.hit"/></div></div>
          <div class="card chart-card"><div class="card-h"><div><div class="card-t">算子调用频次</div><div class="card-s">黄色表示出现过报错</div></div></div><div class="card-b"><ui-chart :svg="charts.ops"/></div></div>
          <div class="card chart-card"><div class="card-h"><div><div class="card-t">端到端耗时分布</div><div class="card-s">含 LLM 多轮调用与网络</div></div></div><div class="card-b"><ui-chart :svg="charts.lat"/></div></div>
          <div class="card chart-card"><div class="card-h"><div><div class="card-t">各类别平均耗时</div></div></div><div class="card-b"><ui-chart :svg="charts.lat2"/></div></div>
        </div>

        <div class="card"><div class="card-h" style="cursor:pointer" @click="critOpen = !critOpen"><div><div class="card-t"><ui-icon name="sliders" :size="16"/> 判定口径 <span class="tag">改动即时重算，无需重跑</span></div><div class="card-s">指标由原始响应 + 下列规则实时计算；报告会写明所用口径</div></div><ui-icon :name="critOpen ? 'chevDown' : 'chevRight'" :size="16"/></div>
          <div class="card-b" v-if="critOpen">
            <div class="grid g2"><div class="opt" v-for="t in toggles" :key="t[0]"><label class="switch"><input type="checkbox" v-model="cr[t[0]]"><i></i></label><div><div class="t">{{ t[1] }}</div><div class="d">{{ t[2] }}</div></div></div></div>
            <div class="row mt-2"><label class="label">最多纠错次数（兜底）</label><select class="select sm" v-model.number="cr.maxCorrections" style="width:120px"><option :value="0">0（不重试）</option><option :value="1">1（默认）</option><option :value="2">2</option><option :value="3">3</option></select><span class="small muted">新后端以每条响应 meta.max_corrections 为准，此值仅作旧后端兜底</span><label class="label" style="margin-left:18px">慢请求告警阈值（秒）</label><input class="input sm" type="number" min="0" style="width:90px" :value="cr.slowMs/1000" @input="cr.slowMs = Math.max(0, Number($event.target.value) || 0) * 1000"><button class="btn ghost sm right" @click="resetCr">恢复默认口径</button></div>
          </div></div>
      </div>`,
  };
})(window.STA = window.STA || {});
