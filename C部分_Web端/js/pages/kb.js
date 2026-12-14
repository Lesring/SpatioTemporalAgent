(function (S) {
  'use strict';
  const u = S.util;
  const P = (S.pages = S.pages || {});

  const blank = () => ({ title: '', description: '', keywords: '', operators: '' });
  const toForm = it => ({ title: it.title, description: it.description, keywords: (it.keywords || []).join(', '), operators: (it.operators || []).join(', ') });
  const split = s => String(s || '').split(/[,，;；\n]/).map(x => x.trim()).filter(Boolean);

  P.kb = {
    data() {
      return { tab: 'coverage', q: '', edit: null, editIdx: -1, err: '', query: '', topK: 3, onlyMiss: true, ret: null, planText: S.store.state.kb.extraPlanned };
    },
    computed: {
      st() { return S.store.state; },
      kb() { return this.st.kb; },
      cov() { return S.store.kbCoverage.value; },
      items() { return this.kb.items; },
      scores() { return this.items.map(it => S.kb.completeness(it)); },
      avgScore() { return this.scores.length ? u.mean(this.scores.map(s => s.score)) : 0; },
      snapshotMismatch() { return this.kb.source === 'snapshot' && this.items.length !== S.kbSnapshot.items.length; },
      snapshotCount() { return S.kbSnapshot.items.length; },
      sim() { return S.kb.simulateRetrieval(this.items, this.st.testset, this.cov.opToTitles, this.topK); },
      simRows() { return this.onlyMiss ? this.sim.rows.filter(r => r.needsKb && !r.hit) : this.sim.rows.filter(r => r.needsKb); },
      gauge() { return S.charts.gauge({ value: this.cov.rate, color: this.cov.rate >= 0.85 ? S.colors.green : this.cov.rate >= 0.5 ? S.colors.primary : S.colors.amber, size: 124 }); },
      gauge2() { return S.charts.gauge({ value: this.sim.rate, color: this.sim.rate >= 0.85 ? S.colors.green : this.sim.rate >= 0.5 ? S.colors.primary : S.colors.amber, size: 124 }); },
      casesByOp() {
        const m = {};
        this.st.testset.filter(c => c.enabled).forEach(c => u.unique(c.expectOps.flatMap(g => g.split('|'))).forEach(o => { m[o] = (m[o] || 0) + 1; }));
        return m;
      },
      shownItems() {
        const q = this.q.trim().toLowerCase();
        return this.items.map((it, i) => ({ it, i, sc: this.scores[i], covers: this.cov.itemCover[i] ? this.cov.itemCover[i].covers : [] }))
          .filter(x => !q || (x.it.title + x.it.description + x.it.keywords.join(' ')).toLowerCase().includes(q));
      },
      formScore() { return this.edit ? S.kb.completeness({ title: this.edit.title, description: this.edit.description, keywords: split(this.edit.keywords) }) : null; },
      srcLabel() { return { snapshot: '内置快照', file: '本地文件', api: '后端服务接口' }[this.kb.source] || this.kb.source; },
      opCount() { return S.store.opNames.value.length; },
      scoreInfo() {
        return '结构完备度是按知识条目编写规范（用途、算法/公式、参数、单位/输出、适用条件/限制、示例、错误处理）对每条知识做的写作自检：条目带对应结构化字段（如 examples），或标题/描述/关键词命中相应表述，即算体现，满分为 7；鼠标悬停维度标签可看命中的词。它只是写作质量提示，不是核心评测指标——知识库对算子与计划项的覆盖率见左侧「知识库覆盖率」。';
      },
    },
    watch: { planText(v) { this.kb.extraPlanned = v; } },
    methods: {
      pct: u.fmtPct,
      zh: op => S.opInfo(op).zh,
      cat: op => S.opInfo(op).cat,
      schemaOf(op) { return this.st.ops.schemas.find(s => s.function && s.function.name === op); },
      openEdit(i) { this.edit = toForm(this.items[i]); this.editIdx = i; this.err = ''; },
      openAdd(draft) { this.edit = draft ? toForm(draft) : blank(); this.editIdx = -1; this.err = ''; this.tab = 'items'; },
      draft(row) {
        if (row.kind === 'operator') this.openAdd(S.kb.draftItem(row.key, this.schemaOf(row.key)));
        else this.openAdd({ title: row.label, description: '（请补充：用途、公式、参数、单位、适用条件、示例与错误处理）', keywords: row.aliases || [], operators: [] });
      },
      save() {
        const f = this.edit;
        if (!f.title.trim()) { this.err = '标题不能为空'; return; }
        if (!f.description.trim()) { this.err = '描述不能为空'; return; }
        const base = this.editIdx >= 0 ? { ...this.items[this.editIdx] } : {};
        const item = { ...base, title: f.title.trim(), description: f.description.trim(), keywords: split(f.keywords) };
        const ops = split(f.operators);
        if (ops.length) item.operators = ops; else delete item.operators;
        if (this.editIdx >= 0) this.items.splice(this.editIdx, 1, item); else this.items.push(item);
        this.kb.source = this.kb.source === 'snapshot' ? 'snapshot' : this.kb.source;
        this.edit = null;
        S.store.toast('条目已保存（仅保存在当前浏览器，可导出 JSON 后合并到知识库文件）', 'ok', 3200);
      },
      del(i) { if (confirm(`删除条目「${this.items[i].title}」？`)) this.items.splice(i, 1); },
      async readFile(file) {
        if (!file) return;
        try {
          const items = S.kb.parseItems(await file.text());
          this.items.splice(0, this.items.length, ...items);
          Object.assign(this.kb, { source: 'file', fileName: file.name, loadedAt: Date.now() });
          S.store.toast(`已载入 ${items.length} 条知识（${file.name}）`, 'ok');
        } catch (e) { S.store.toast('载入失败：' + e.message, 'error', 5000); }
      },
      async syncApi() {
        try {
          const ok = await S.store.syncKnowledgeFromApi();
          S.store.toast(ok ? '已从后端服务同步知识库' : '当前后端未提供 GET /v1/knowledge，请手动载入 knowledge_items.json', ok ? 'ok' : 'warn', 4500);
        } catch (e) {
          S.store.toast('从后端同步知识库失败：' + e.message, 'error', 5000);
        }
      },
      resetSnap() {
        if (!confirm('恢复为内置快照（8 条）？当前编辑将被覆盖。')) return;
        this.items.splice(0, this.items.length, ...S.kbSnapshot.items.map(x => ({ ...x })));
        Object.assign(this.kb, { source: 'snapshot', fileName: '', loadedAt: 0 });
      },
      exportJson() { u.download('knowledge_items.json', JSON.stringify(this.items, null, 2), 'application/json'); },
      searchOne() {
        const q = this.query.trim();
        this.ret = q ? { q, tokens: u.unique(S.kb.tokenize(q)).filter(Boolean), hits: S.kb.search(this.items, q, this.topK) } : null;
      },
      useCase(c) { this.query = c.query; this.searchOne(); this.$nextTick(() => window.scrollTo({ top: 0, behavior: 'smooth' })); },
      mixedTokens(q) { return S.kb.tokenize(q).filter(t => t.length > 3 && /[\u4e00-\u9fff]/.test(t) && /[a-z0-9]/i.test(t)); },
      reason(r) {
        if (!r.covered) return { tone: 'amber', text: '知识库缺条目' };
        if (r.hit) return { tone: 'green', text: '命中' };
        if (r.empty) return { tone: 'red', text: '检索为空' };
        return { tone: 'red', text: '未命中期望条目' };
      },
      hl(text, tokens) {
        let s = u.esc(text);
        const ts = (tokens || []).filter(t => t.length > 1).sort((a, b) => b.length - a.length).slice(0, 12);
        ts.forEach(t => { s = s.split(u.esc(t)).join(`<mark>${u.esc(t)}</mark>`); });
        return s;
      },
      sel(row) { return row.items.length ? row.items.map(x => x.title).join('、') : ''; },
    },
    template: `
      <section class="page">
        <div class="page-head">
          <div><div class="eyebrow">Knowledge Base</div><h1>知识库完整度</h1><p class="sub">评估领域知识库对算子的覆盖、条目结构的完备度，以及检索能否命中期望条目（离线模拟，不调用大模型）。条目内容以知识库文件为准，此处的编辑仅保存在浏览器，用于评估与起草。</p></div>
          <div class="actions">
            <label class="btn" style="cursor:pointer"><ui-icon name="upload" :size="14"/>载入 knowledge_items.json<input type="file" accept=".json" class="hidden" @change="readFile($event.target.files[0])"></label>
            <button class="btn" @click="syncApi" title="需要后端提供 GET /v1/knowledge（可选）"><ui-icon name="refresh" :size="14"/>从后端同步</button>
            <button class="btn" @click="exportJson"><ui-icon name="download" :size="14"/>导出 JSON</button>
          </div>
        </div>
        <div class="notice amber" v-if="snapshotMismatch" style="margin-bottom:14px"><ui-icon name="alert" :size="15"/><div class="small">浏览器保存的旧快照有 {{ items.length }} 条，新版内置快照有 {{ snapshotCount }} 条。为保留本地编辑没有自动覆盖；可点击「从后端同步」或「恢复内置快照」更新。</div></div>

        <div class="grid g4" style="margin-bottom:16px">
          <div class="kpi main"><div class="kt">知识库覆盖率<ui-info text="已有知识条目的算子数 ÷ 计划条目数（注册算子 + 自定义计划项）。对应核心指标「领域知识库完整度」。"/></div><ui-chart :svg="gauge"/><div class="kv2">{{ cov.coveredCount }} / {{ cov.total }} 个计划项已覆盖</div></div>
          <div class="kpi"><div class="kt">离线检索命中率<ui-info text="用与后端一致的关键词检索算法（本地镜像，已与后端 Python 实现逐条对拍）逐条检索测试集，top-k 中含期望算子相关条目的比例。"/></div><ui-chart :svg="gauge2"/><div class="kv2">{{ sim.den ? sim.hit + ' / ' + sim.den : '无适用用例' }} · 空检索 {{ sim.empty }}</div></div>
          <div class="stat"><div class="sl">知识条目</div><div class="sv">{{ items.length }}</div><div class="sn">来源：{{ srcLabel }}<template v-if="kb.fileName"> · {{ kb.fileName }}</template> · 通用条目 {{ cov.general.length }}</div>
            <div class="mt-2 small"><span class="tag teal sq">平均结构完备度 {{ avgScore.toFixed(1) }} / 7</span> <ui-info :text="scoreInfo"/></div></div>
          <div class="stat"><div class="sl">待补缺口</div><div class="sv" :style="{color: cov.total - cov.coveredCount ? 'var(--amber)' : 'var(--green)'}">{{ cov.total - cov.coveredCount }}</div><div class="sn">个算子 / 计划项还没有知识条目<template v-if="sim.gap"> · 影响 {{ sim.gap }} 条测试用例</template></div></div>
        </div>

        <div class="seg" style="margin-bottom:16px">
          <button :class="{active: tab==='coverage'}" @click="tab='coverage'"><ui-icon name="layers" :size="14"/>覆盖矩阵<span class="badge">{{ cov.coveredCount }}/{{ cov.total }}</span></button>
          <button :class="{active: tab==='items'}" @click="tab='items'"><ui-icon name="book" :size="14"/>知识条目<span class="badge">{{ items.length }}</span></button>
          <button :class="{active: tab==='retrieval'}" @click="tab='retrieval'"><ui-icon name="search" :size="14"/>检索实验</button>
          <button :class="{active: tab==='plan'}" @click="tab='plan'"><ui-icon name="flag" :size="14"/>计划清单</button>
        </div>

        <div v-if="tab==='coverage'" class="col" style="gap:14px">
          <div class="notice blue"><ui-icon name="info" :size="15"/><div class="small">覆盖判定：条目显式声明 <code>operators</code>，或标题含算子名 / 中文别名，或关键词含算子英文名。点击缺口行的「起草」可基于算子 schema 自动生成条目建议。</div></div>
          <div class="tbl-wrap"><table class="tbl">
            <thead><tr><th style="width:44px">#</th><th>计划项</th><th>类别</th><th>状态</th><th>覆盖它的知识条目</th><th class="num">测试用例</th><th style="width:96px"></th></tr></thead>
            <tbody>
              <tr v-for="(r, i) in cov.rows" :key="r.key">
                <td class="faint">{{ i + 1 }}</td>
                <td><b>{{ r.kind === 'operator' ? zh(r.key) : r.label }}</b><div class="tiny faint mono" v-if="r.kind==='operator'">{{ r.key }}</div><span class="tag violet sq" v-else>自定义</span></td>
                <td><span class="tag sq" :class="r.kind==='operator' ? (cat(r.key)==='时间' ? 'teal' : cat(r.key)==='地名' ? 'amber' : 'blue') : ''">{{ r.kind==='operator' ? cat(r.key) : '—' }}</span></td>
                <td><span class="tag" :class="r.covered ? 'green' : 'amber'"><ui-icon :name="r.covered ? 'check' : 'alert'" :size="12"/>{{ r.covered ? '已覆盖' : '缺口' }}</span></td>
                <td class="small">{{ sel(r) || '—' }}</td>
                <td class="num">{{ r.kind==='operator' ? (casesByOp[r.key] || 0) : '—' }}</td>
                <td><button class="btn sm" v-if="!r.covered" @click="draft(r)"><ui-icon name="edit" :size="13"/>起草</button></td>
              </tr>
            </tbody>
          </table></div>
          <div class="small muted" v-if="cov.general.length"><ui-icon name="info" :size="13"/> 通用条目（未对应具体算子）：{{ cov.general.join('、') }}</div>
        </div>

        <div v-else-if="tab==='items'" class="col" style="gap:14px">
          <div class="row wrap"><div style="position:relative;flex:1;min-width:200px"><input class="input sm" v-model="q" placeholder="搜索标题 / 描述 / 关键词…" style="padding-left:32px"><span style="position:absolute;left:10px;top:7px;color:var(--faint)"><ui-icon name="search" :size="15"/></span></div><button class="btn primary" @click="openAdd()"><ui-icon name="plus" :size="14"/>新增条目</button><button class="btn ghost" @click="resetSnap"><ui-icon name="refresh" :size="14"/>恢复内置快照</button></div>
          <div class="card" v-for="x in shownItems" :key="x.i"><div class="card-b">
            <div class="row top"><span class="tag blue sq">#{{ x.i + 1 }}</span><div class="grow"><b style="font-size:14.5px">{{ x.it.title }}</b><div class="row wrap mt-1" style="gap:5px"><span class="tag teal sq" v-for="o in x.covers" :key="o" :title="o">覆盖 {{ zh(o) }}</span><span class="tag sq" v-if="!x.covers.length">通用条目</span></div></div><button class="btn ghost sm icon" @click="openEdit(x.i)" title="编辑"><ui-icon name="edit" :size="14"/></button><button class="btn ghost sm icon danger" @click="del(x.i)" title="删除"><ui-icon name="trash" :size="14"/></button></div>
            <p class="mt-2" style="margin-bottom:8px">{{ x.it.description }}</p>
            <div class="row wrap" style="gap:5px;margin-bottom:10px"><span class="tag sq" v-for="k in x.it.keywords" :key="k">{{ k }}</span></div>
            <div class="dim-row"><span class="dim" :class="{ok: d.ok}" v-for="d in x.sc.dims" :key="d.key" :title="d.evidence || '未体现（可在描述或关键词中补充）'">{{ d.label }}</span><span class="tag sq right" :class="x.sc.score >= 5 ? 'green' : x.sc.score >= 3 ? 'amber' : 'red'">结构完备度 {{ x.sc.score }}/{{ x.sc.max }}</span></div>
          </div></div>
          <div class="card" v-if="!shownItems.length"><ui-empty icon="book" title="没有匹配的条目"/></div>
        </div>

        <div v-else-if="tab==='retrieval'" class="col" style="gap:16px">
          <div class="card"><div class="card-h"><div><div class="card-t"><ui-icon name="search" :size="16"/> 单条检索测试</div><div class="card-s">输入一句话，看关键词检索会返回哪些知识条目</div></div><div class="row"><span class="small muted">top-k</span><select class="select sm" v-model.number="topK" style="width:70px" @change="searchOne"><option :value="1">1</option><option :value="3">3</option><option :value="5">5</option></select></div></div>
            <div class="card-b"><div class="row"><input class="input" v-model="query" placeholder="例如：边界框A和边界框B是否重叠？" @keydown.enter="searchOne"><button class="btn primary" @click="searchOne"><ui-icon name="search" :size="14"/>检索</button></div>
              <div v-if="ret" class="mt-3">
                <div class="small muted" style="margin-bottom:8px">分词（含 2-gram）：<span class="tag mono sq" v-for="t in ret.tokens.slice(0, 40)" :key="t" style="margin:0 3px 3px 0">{{ t }}</span></div>
                <div class="notice red mb-2" v-if="!ret.hits.length" style="margin-bottom:10px"><ui-icon name="alert" :size="15"/><div><b>检索结果为空</b><div class="small">注入 LLM 的上下文将是「（暂无相关领域知识）」。<template v-if="mixedTokens(ret.q).length">问题含中英 / 数字混排的长词（{{ mixedTokens(ret.q).join('、') }}），后端的分词器只对「纯中文」片段做 2-gram，这类词只能整体匹配，因此命不中。建议改进分词规则或补充关键词。</template></div></div></div>
                <div class="kbhit" v-for="(h, i) in ret.hits" :key="h.idx"><div class="row"><span class="tag blue sq">#{{ i + 1 }}</span><b>{{ h.item.title }}</b><span class="tag green sq right">得分 {{ h.score }}</span></div><p v-html="hl(h.item.description, h.matched)"></p><div class="small muted">命中词：<span class="tag mono sq" v-for="m in h.matched" :key="m" style="margin-right:3px">{{ m }}</span></div></div>
              </div></div></div>

          <div class="card"><div class="card-h"><div><div class="card-t"><ui-icon name="target" :size="16"/> 对测试集做离线检索评估</div><div class="card-s">命中率 {{ sim.den ? pct(sim.rate) + '（' + sim.hit + '/' + sim.den + '）' : '—' }} · 空检索 {{ sim.empty }} 条 · 知识库缺条目 {{ sim.gap }} 条</div></div><label class="check"><input type="checkbox" v-model="onlyMiss"> 仅看未命中</label></div>
            <div class="card-b"><div class="tbl-wrap"><table class="tbl"><thead><tr><th>ID</th><th>问题</th><th>期望条目</th><th>检索返回（top-{{ topK }}）</th><th>结果</th></tr></thead>
              <tbody><tr v-for="r in simRows" :key="r.id" class="click" @click="useCase(r)">
                <td class="nowrap"><code>{{ r.id }}</code></td><td class="q"><div class="case-q">{{ r.query }}</div><div class="tiny" style="color:var(--amber)" v-if="r.empty && mixedTokens(r.query).length">含中英混排长词：{{ mixedTokens(r.query).join('、') }}</div></td>
                <td class="small">{{ r.required.join('、') || '—（知识库没有对应条目）' }}</td>
                <td class="small"><div v-for="t in r.titles" :key="t" :style="r.required.includes(t) ? 'color:var(--green);font-weight:700' : ''">{{ t }}</div><span v-if="!r.titles.length" class="faint">（空）</span></td>
                <td><span class="tag" :class="reason(r).tone">{{ reason(r).text }}</span></td></tr>
                <tr v-if="!simRows.length"><td colspan="5"><ui-empty icon="check" title="没有未命中的用例" desc="取消「仅看未命中」可查看全部。"/></td></tr></tbody></table></div></div></div>
        </div>

        <div v-else class="grid g2" style="align-items:start">
          <div class="card"><div class="card-h"><div><div class="card-t"><ui-icon name="flag" :size="16"/> 计划条目基准</div><div class="card-s">指标口径：完整度 = 已有条目的计划项数 ÷ 计划条目总数；先确定算子清单作为基准</div></div></div><div class="card-b">
            <p class="small muted">基准 = 后端已注册的 <b>{{ opCount }}</b> 个算子（自动读取 /v1/operators）+ 下面自定义的计划项。例如计划再补「坐标系说明」「单位换算」等通用知识。</p>
            <div class="field"><label class="label">自定义计划项（每行一个：名称 | 别名1, 别名2）</label><textarea class="textarea mono" v-model="planText" style="min-height:140px" placeholder="坐标系与经纬度 | 经纬度, wgs84, 坐标系&#10;单位换算 | 公里, 米, 度"></textarea><div class="hint">条目标题或关键词命中名称 / 别名即视为覆盖。</div></div>
          </div></div>
          <div class="card"><div class="card-h"><div class="card-t">当前基准（{{ cov.total }}）</div></div><div class="card-b"><div class="row wrap" style="gap:6px"><span class="tag sq" :class="r.covered ? 'green' : 'amber'" v-for="r in cov.planned" :key="r.key" :title="r.key">{{ r.label }}</span></div></div></div>
        </div>

        <ui-modal :open="!!edit" :title="editIdx >= 0 ? '编辑知识条目' : '新增知识条目'" @close="edit = null" width="760px">
          <template v-if="edit">
            <div class="field"><label class="label">标题</label><input class="input" v-model="edit.title" placeholder="例如：Haversine 距离公式"></div>
            <div class="field"><label class="label">描述（建议写清：用途、公式、参数、单位、适用条件、示例、错误处理）</label><textarea class="textarea" v-model="edit.description" style="min-height:130px"></textarea></div>
            <div class="field"><label class="label">关键词（逗号分隔；建议包含口语说法与英文名）</label><input class="input" v-model="edit.keywords"></div>
            <div class="field"><label class="label">对应算子（可选，仅前端评估覆盖用；后端会忽略该字段）</label><input class="input mono" v-model="edit.operators" placeholder="haversine_distance"></div>
            <div class="dim-row" v-if="formScore"><span class="dim" :class="{ok: d.ok}" v-for="d in formScore.dims" :key="d.key" :title="d.evidence || '未体现'">{{ d.label }}</span><span class="tag sq right" :class="formScore.score >= 5 ? 'green' : 'amber'">结构完备度 {{ formScore.score }}/{{ formScore.max }}</span></div>
            <div class="notice red mt-2" v-if="err"><ui-icon name="alert" :size="15"/><div>{{ err }}</div></div>
          </template>
          <template #footer><button class="btn" @click="edit = null">取消</button><button class="btn primary" @click="save"><ui-icon name="check" :size="14"/>保存</button></template>
        </ui-modal>
      </section>`,
  };
})(window.STA = window.STA || {});
