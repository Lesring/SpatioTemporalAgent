(function (S) {
  'use strict';
  const u = S.util;
  const C = (S.comps = S.comps || {});
  const P = (S.pages = S.pages || {});

  C['ui-code'] = {
    props: { text: String },
    methods: { copy() { u.copy(this.text).then(ok => S.store.toast(ok ? '已复制' : '复制失败', ok ? 'ok' : 'error', 1500)); } },
    template: `<div class="codebox"><button class="btn sm" @click="copy"><ui-icon name="copy" :size="12"/>复制</button><pre class="json" style="padding-right:84px">{{ text }}</pre></div>`,
  };

  P.help = {
    computed: {
      st() { return S.store.state; },
      checklist() {
        const hist = this.st.ask.history, runs = S.store.runs.value, real = runs.filter(r => !S.report.isMock(r));
        const realAsk = hist.filter(e => e.raw && e.raw.success && !S.model.isMock(e.raw.meta && e.raw.meta.model));
        const sum = real[0] ? S.evaluator.summarize(real[0].trials, this.st.criteria, S.store.kbCtx.value) : null;
        const cov = S.store.kbCoverage.value, cases = this.st.testset.filter(c => c.enabled).length, sc = this.st.selfcheck;
        const fail = sum ? sum.total - sum.pass : 0;
        return [
          { s: realAsk.length ? 'ok' : hist.length ? 'warn' : 'todo', t: '模型跑通并演示：自然语言 → 任务流程 → 输出结果', d: realAsk.length ? `已有 ${realAsk.length} 次真实问答成功` : hist.length ? '目前只有模拟后端的记录，请连接真实 B 服务后再演示' : '到「智能问答」运行一个问题', go: ['ask'] },
          { s: sum && sum.total >= 10 ? 'ok' : sum ? 'warn' : 'todo', t: '真实数据跑通 + 指标初值', d: sum ? `最近一次真实评测：流程准确率 ${u.fmtPct(sum.kpi.flow.rate)}（${sum.pass}/${sum.total}）${sum.total < 10 ? '，用例偏少' : ''}` : runs.length ? '目前只有模拟后端的评测，请对真实 B 服务再跑一次' : '到「批量评测」运行一次', go: ['eval', 'run'] },
          { s: sum ? 'ok' : 'todo', t: '失败 / 错漏案例分析', d: sum ? (fail ? `已归类 ${fail} 条失败，见「失败分析」` : '本轮无失败；建议补充更难的边界用例') : '需要先有评测结果', go: ['eval', 'failures'] },
          { s: sum ? 'ok' : 'todo', t: '改进计划', d: sum ? '「失败分析」页可复制中期检查要点与改进建议草稿（请人工审阅）' : '需要先有评测结果', go: ['eval', 'failures'] },
          { s: cov.rate >= 0.8 ? 'ok' : 'warn', t: '领域知识库完整度', d: `覆盖率 ${u.fmtPct(cov.rate)}（${cov.coveredCount}/${cov.total}）${cov.rate < 0.8 ? '，请让 A 补齐缺口条目' : ''}`, go: ['kb'] },
          { s: cases >= 30 ? 'ok' : 'warn', t: '测试集规模与覆盖', d: `当前启用 ${cases} 条（内置 ${S.testset.DEFAULT.length} 条，覆盖全部 16 个算子）`, go: ['eval', 'testset'] },
          { s: sc.ts ? (S.selfcheck.summarize(sc.results).fail ? 'warn' : 'ok') : 'todo', t: 'B↔C 接口联调自检', d: sc.ts ? `${u.fmtAgo(sc.ts)}运行过` : '到「服务与联调」运行一次', go: ['service'] },
        ];
      },
    },
    methods: { go(g) { S.store.go(g[0], g[1]); }, cls: s => ({ ok: 'ok', warn: 'warn', todo: '' }[s]) },
    template: `
      <section class="page">
        <div class="page-head"><div><div class="eyebrow">Guide</div><h1>使用帮助</h1><p class="sub">快速上手、指标口径与中期检查清单（题目 10：时空地理计算智能体构建 · C 前端与评测层）。</p></div></div>

        <div class="card accent"><div class="card-h"><div><div class="card-t"><ui-icon name="award" :size="16"/> 中期检查清单（第 7/8 周，硬门槛）</div><div class="card-s">根据你当前的使用情况实时判断</div></div></div><div class="card-b checklist">
          <div class="ci" v-for="c in checklist" :key="c.t"><span class="st" :class="cls(c.s)"><ui-icon :name="c.s==='ok' ? 'check' : c.s==='warn' ? 'alert' : 'minus'" :size="13"/></span><div class="grow"><b>{{ c.t }}</b><div class="small muted">{{ c.d }}</div></div><button class="btn sm" @click="go(c.go)">前往 <ui-icon name="arrowRight" :size="12"/></button></div>
        </div></div>

        <div class="grid g2" style="margin-top:16px;align-items:start">
          <div class="card"><div class="card-h"><div class="card-t"><ui-icon name="terminal" :size="16"/> 快速开始</div></div><div class="card-b">
            <p class="small muted"><b>① 启动 B 服务</b>（真实大模型，需先配置 config.json）</p>
            <ui-code text="cd SpatioTemporalAgent&#10;python -m spatio_temporal_agent.api.server"/>
            <p class="small muted mt-2"><b>② 没有 Key？</b>用模拟后端联调（复用 B 的真实接口，仅把 LLM 换成规则）：</p>
            <ui-code text="python C部分_Web端\\dev\\mock_backend.py --flaky 0.2"/>
            <p class="small muted mt-2"><b>③ 打开前端</b>：直接双击 <code>index.html</code>，或运行 <code>启动前端.bat</code>。右上角 / 侧栏显示「服务在线」即可使用。</p>
            <p class="small muted"><b>④ 评测流程</b>：评测 → 测试集（可增删改 / 导入导出）→ 运行评测 → 指标看板 → 失败分析 → 报告导出。</p>
          </div></div>
          <div class="card"><div class="card-h"><div class="card-t"><ui-icon name="target" :size="16"/> 指标口径（对齐题目与 PPT）</div></div><div class="card-b"><div class="tbl-wrap"><table class="tbl"><tbody>
            <tr><td><b>业务流程准确率</b></td><td class="small">通过用例 ÷ 全部用例。通过 = 有回答、期望算子全部调用，且满足所选口径（地名解析、关键参数、顺序、禁用算子、回答要点）。「AI 能聊两句」不算，以工具调用链为准。</td></tr>
            <tr><td><b>算子选择准确率</b></td><td class="small">期望算子 ⊆ 实际调用的算子（<code>meta.operator_names</code>）。</td></tr>
            <tr><td><b>地名解析率</b></td><td class="small">涉及地名的用例中，期望地名都被 <code>resolve_place</code> 成功解析。</td></tr>
            <tr><td><b>知识库完整度</b></td><td class="small">已有知识条目的算子数 ÷ 计划条目数；另有离线「检索命中率」。</td></tr>
            <tr><td><b>不评什么</b></td><td class="small">地理计算的数值准确率题目不要求；参考数值与合理性范围仅作辅助排查。</td></tr></tbody></table></div></div></div>
        </div>

        <div class="card" style="margin-top:16px"><div class="card-h"><div class="card-t"><ui-icon name="help" :size="16"/> 常见问题</div></div><div class="card-b">
          <details class="fold" open><summary>提示「无法连接 B 服务」/ CORS？</summary><p class="small muted">确认 B 已启动、地址端口正确（跨设备用局域网 IP）；B 默认已允许任意来源跨域。若仍失败，看浏览器控制台的具体报错。</p></details>
          <details class="fold"><summary>批量评测很慢或出现 429？</summary><p class="small muted">LLM 接口有速率限制。建议用「批量」模式（由 B 的线程池统一限流），B 端把 <code>AGENT_MAX_WORKERS</code> 设为 2–4；失败用例会被归为「执行器异常」，可单独重跑。</p></details>
          <details class="fold"><summary>模拟后端的数据能写进报告吗？</summary><p class="small muted">不能。模型名带 <code>mock</code> 前缀的评测会在看板、报告中被醒目标注为模拟数据，仅用于联调与预演页面。</p></details>
          <details class="fold"><summary>地图显示「Access blocked」/ 空白？</summary><p class="small muted">这是地图瓦片服务（如 OpenStreetMap）拒绝了请求，常见于双击 file:// 打开或校园网共享出口。默认「自动」底图已避开 OSM；若仍异常，点地图右上角的下拉框换一个底图（高德 / Esri / 离线经纬网）。</p></details>
          <details class="fold"><summary>怎么写一条好的测试用例？</summary><p class="small muted">必填：ID、问题、期望算子（<code>a|b</code> 表示任一即可，勾选「按顺序」检查依赖顺序）。可选：期望地名、关键参数（如 <code>radius_m=5000</code>）、禁用算子（缺参 / 闲聊不应盲算）、回答关键词（应追问 / 说明能力边界）。</p></details>
          <details class="fold"><summary>数据保存在哪里？</summary><p class="small muted">全部在浏览器本地（localStorage + IndexedDB）。换电脑或清缓存前，请在「服务与联调」导出备份，或在评测报告页导出原始记录 JSON。</p></details>
          <details class="fold"><summary>给 A / B 的协作建议</summary><p class="small muted">A：新增算子后，在 <code>js/data/op_meta.js</code> 补中文名；改进知识库分词（中英混排词不会被 2-gram 切分）。B：如提供 <code>GET /v1/knowledge</code> 返回知识条目数组，前端「从 B 同步」即可自动对齐；契约字段保持 schema 1.0 不变。</p></details>
        </div></div>
      </section>`,
  };
})(window.STA = window.STA || {});
