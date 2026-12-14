(function (S) {
  'use strict';
  const u = S.util;
  const C = (S.comps = S.comps || {});

  const blank = () => ({ id: '', category: '', query: '', expectOps: '', ordered: false, forbidOps: '', expectPlaces: '', argsText: '', resultsText: '', answerAll: '', answerAny: '', refAny: '', expectKb: '', note: '', enabled: true });
  const toForm = c => ({
    id: c.id, category: c.category, query: c.query, expectOps: c.expectOps.join(', '), ordered: c.ordered, forbidOps: c.forbidOps.join(', '), expectPlaces: c.expectPlaces.join(', '),
    argsText: c.expectArgs.length ? JSON.stringify(c.expectArgs) : '', resultsText: c.expectResults.length ? JSON.stringify(c.expectResults) : '',
    answerAll: c.answerAll.join('\n'), answerAny: c.answerAny.join('\n'), refAny: c.refAny.join('\n'), expectKb: c.expectKb.join(', '), note: c.note, enabled: c.enabled,
  });
  const split = s => String(s || '').split(/[,，;；\n]/).map(x => x.trim()).filter(Boolean);
  const lines = s => String(s || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);

  C['eval-testset'] = {
    data() { return { q: '', cat: '', edit: null, editIdx: -1, err: '', imp: { open: false, text: '', mode: 'append', over: false, err: '' } }; },
    computed: {
      st() { return S.store.state; },
      cases() { return this.st.testset; },
      cats() { return u.unique(this.cases.map(c => c.category)); },
      shown() {
        const q = this.q.trim().toLowerCase();
        return this.cases.map((c, i) => ({ c, i })).filter(({ c }) => (!this.cat || c.category === this.cat) && (!q || (c.id + c.query + c.note + c.expectOps.join(' ')).toLowerCase().includes(q)));
      },
      enabled() { return this.cases.filter(c => c.enabled).length; },
      cover() {
        const used = new Set(this.cases.filter(c => c.enabled).flatMap(c => c.expectOps.flatMap(g => g.split('|'))));
        const names = S.store.opNames.value;
        return { used: names.filter(n => used.has(n)), miss: names.filter(n => !used.has(n)), total: names.length };
      },
      allOn: {
        get() { return this.shown.length > 0 && this.shown.every(x => x.c.enabled); },
        set(v) { this.shown.forEach(x => { x.c.enabled = v; }); },
      },
      opSuggest() { return S.store.opNames.value; },
    },
    methods: {
      catColor: S.testset.catColor,
      zh(op) { return S.opInfo(op).zh; },
      add() { this.edit = { ...blank(), id: S.testset.nextId(this.cases) }; this.editIdx = -1; this.err = ''; },
      editCase(i) { this.edit = toForm(this.cases[i]); this.editIdx = i; this.err = ''; },
      dup(i) { const c = u.clone(this.cases[i]); c.id = S.testset.nextId(this.cases, 'U'); this.cases.splice(i + 1, 0, c); },
      del(i) { if (confirm(`删除用例 ${this.cases[i].id}？`)) this.cases.splice(i, 1); },
      clearAll() {
        const count = this.cases.length;
        if (!count) return;
        if (!confirm(`确定删除全部 ${count} 条测试用例？已保存的评测记录不会受影响。`)) return;
        this.cases.splice(0, this.cases.length);
        this.cat = '';
        this.q = '';
        S.store.toast(`已删除全部 ${count} 条测试用例`, 'ok');
      },
      save() {
        const f = this.edit;
        let args = [], results = [];
        try { args = f.argsText.trim() ? JSON.parse(f.argsText) : []; if (!Array.isArray(args)) throw new Error('期望参数应为 JSON 数组'); } catch (e) { this.err = '期望参数 JSON 无效：' + e.message; return; }
        try { results = f.resultsText.trim() ? JSON.parse(f.resultsText) : []; if (!Array.isArray(results)) throw new Error('合理性范围应为 JSON 数组'); } catch (e) { this.err = '合理性范围 JSON 无效：' + e.message; return; }
        const c = S.testset.normalizeCase({ ...f, expectOps: split(f.expectOps), forbidOps: split(f.forbidOps), expectPlaces: split(f.expectPlaces), expectKb: split(f.expectKb), answerAll: lines(f.answerAll), answerAny: lines(f.answerAny), refAny: lines(f.refAny), expectArgs: args, expectResults: results });
        const next = this.cases.slice();
        if (this.editIdx >= 0) next[this.editIdx] = c; else next.push(c);
        const errs = S.testset.validateCases(next);
        if (errs.length) { this.err = errs[0]; return; }
        if (this.editIdx >= 0) this.cases[this.editIdx] = c; else this.cases.push(c);
        this.edit = null;
        S.store.toast('用例已保存', 'ok', 1500);
      },
      reset() { if (confirm('恢复为内置测试集？当前自定义用例将被覆盖。')) { this.st.testset.splice(0, this.st.testset.length, ...S.testset.defaults()); S.store.toast('已恢复内置测试集（' + this.st.testset.length + ' 条）', 'ok'); } },
      exportJson() { u.download('spatiotemporal-testset.json', S.testset.toJson(this.cases), 'application/json'); },
      exportCsv() { u.download('spatiotemporal-testset.csv', S.testset.toCsv(this.cases), 'text/csv;charset=utf-8'); },
      openImport() { this.imp = { open: true, text: '', mode: 'append', over: false, err: '' }; },
      async readFile(file) {
        if (!file) return;
        this.imp.text = await file.text();
        this.imp.err = '';
      },
      onDrop(e) { this.imp.over = false; this.readFile(e.dataTransfer.files[0]); },
      doImport() {
        const t = this.imp.text.trim();
        try {
          if (!t) throw new Error('请粘贴内容或选择文件');
          const list = t.startsWith('[') || t.startsWith('{') ? S.testset.fromJson(t) : /^id\s*,/i.test(t.replace(/^\uFEFF/, '')) ? S.testset.fromCsv(t) : S.testset.fromLines(t);
          const errs = S.testset.validateCases(list);
          if (errs.length) throw new Error(errs.slice(0, 3).join('；'));
          let next;
          if (this.imp.mode === 'replace') next = list;
          else {
            const map = new Map(this.cases.map(c => [c.id, c]));
            list.forEach(c => { if (map.has(c.id)) { if (this.imp.mode === 'merge') map.set(c.id, c); else c.id = S.testset.nextId([...map.values()], 'I'), map.set(c.id, c); } else map.set(c.id, c); });
            next = [...map.values()];
          }
          this.st.testset.splice(0, this.st.testset.length, ...next);
          this.imp.open = false;
          S.store.toast(`已导入 ${list.length} 条用例，当前共 ${next.length} 条`, 'ok');
        } catch (e) { this.imp.err = e.message; }
      },
      checks(c) {
        const out = [];
        if (c.expectPlaces.length) out.push(['pin', '地名 ' + c.expectPlaces.length]);
        if (c.expectArgs.length) out.push(['sliders', '参数']);
        if (c.expectResults.length) out.push(['target', '范围']);
        if (c.answerAll.length || c.answerAny.length) out.push(['chat', '回答']);
        if (c.forbidOps.length) out.push(['x', '禁用 ' + c.forbidOps.length]);
        return out;
      },
    },
    template: `
      <div class="col" style="gap:16px">
        <div class="card"><div class="card-b">
          <div class="row wrap">
            <button class="btn primary" @click="add"><ui-icon name="plus" :size="14"/>新增用例</button>
            <button class="btn" @click="openImport"><ui-icon name="upload" :size="14"/>导入</button>
            <button class="btn" @click="exportJson"><ui-icon name="download" :size="14"/>导出 JSON</button>
            <button class="btn" @click="exportCsv"><ui-icon name="file" :size="14"/>导出 CSV</button>
            <button class="btn ghost" @click="reset"><ui-icon name="refresh" :size="14"/>恢复内置测试集</button>
            <button class="btn danger" :disabled="!cases.length" @click="clearAll"><ui-icon name="trash" :size="14"/>删除全部用例</button>
            <span class="right row"><span class="tag blue">已选 {{ enabled }} / {{ cases.length }}</span><span class="tag" :class="cover.miss.length ? 'amber' : 'green'" :title="cover.miss.length ? '测试集尚未覆盖：' + cover.miss.join('、') : '全部算子均有用例'">覆盖算子 {{ cover.used.length }}/{{ cover.total }}</span></span>
          </div>
          <div class="row wrap mt-2">
            <div style="position:relative;flex:1;min-width:200px"><input class="input sm" v-model="q" placeholder="搜索 ID / 问题 / 算子 / 备注…" style="padding-left:32px"><span style="position:absolute;left:10px;top:7px;color:var(--faint)"><ui-icon name="search" :size="15"/></span></div>
            <select class="select sm" v-model="cat" style="width:auto;min-width:130px"><option value="">全部类别</option><option v-for="c in cats" :key="c" :value="c">{{ c }}</option></select>
          </div>
          <div class="notice mt-2" v-if="cover.miss.length"><ui-icon name="info" :size="15"/><div class="small">测试集尚未覆盖的算子：<span class="tag mono sq" v-for="m in cover.miss" :key="m" style="margin:0 4px 2px 0">{{ m }}</span>　评测的代表性取决于测试集覆盖面，建议补充对应用例。</div></div>
        </div></div>

        <div class="tbl-wrap"><table class="tbl">
          <thead><tr><th style="width:36px"><input type="checkbox" v-model="allOn" title="全选 / 全不选（当前筛选）"></th><th>ID</th><th>类别</th><th>问题</th><th>期望算子（调用链）</th><th>附加检查</th><th style="width:120px"></th></tr></thead>
          <tbody>
            <tr v-for="x in shown" :key="x.c.id" :style="{opacity: x.c.enabled ? 1 : .5}">
              <td><input type="checkbox" v-model="x.c.enabled"></td>
              <td class="nowrap"><code>{{ x.c.id }}</code></td>
              <td><span class="tag sq" :style="{background: catColor(x.c.category) + '22', color: catColor(x.c.category)}">{{ x.c.category }}</span></td>
              <td class="q"><div class="case-q">{{ x.c.query }}</div><div class="tiny faint mt-1" v-if="x.c.note">{{ x.c.note }}</div></td>
              <td><div class="chain"><template v-for="(g, i) in x.c.expectOps" :key="i"><span v-if="i" class="arr">{{ x.c.ordered ? '→' : '+' }}</span><span class="op" :title="g.split('|').map(zh).join(' 或 ')">{{ g }}</span></template><span v-if="!x.c.expectOps.length" class="faint small">无（应不调用 / 追问）</span></div></td>
              <td><div class="row wrap" style="gap:4px"><span class="tag outline sq" v-for="k in checks(x.c)" :key="k[1]"><ui-icon :name="k[0]" :size="11"/>{{ k[1] }}</span></div></td>
              <td class="nowrap"><button class="btn ghost sm icon" title="编辑" @click="editCase(x.i)"><ui-icon name="edit" :size="14"/></button><button class="btn ghost sm icon" title="复制" @click="dup(x.i)"><ui-icon name="copy" :size="14"/></button><button class="btn ghost sm icon danger" title="删除" @click="del(x.i)"><ui-icon name="trash" :size="14"/></button></td>
            </tr>
            <tr v-if="!cases.length"><td colspan="7"><ui-empty icon="filter" title="测试集为空" desc="新增或导入用例，也可以恢复内置测试集。"/></td></tr>
            <tr v-else-if="!shown.length"><td colspan="7"><ui-empty icon="filter" title="没有匹配的用例"/></td></tr>
          </tbody>
        </table></div>

        <ui-modal :open="!!edit" :title="editIdx >= 0 ? '编辑用例 ' + (edit && edit.id) : '新增用例'" @close="edit = null" width="820px">
          <template v-if="edit">
            <div class="grid g3"><div class="field"><label class="label">ID（唯一，不含 #）</label><input class="input mono" v-model="edit.id"></div><div class="field"><label class="label">类别</label><input class="input" v-model="edit.category" list="catlist"><datalist id="catlist"><option v-for="c in cats" :key="c" :value="c"></option></datalist></div><div class="field"><label class="label">备注</label><input class="input" v-model="edit.note"></div></div>
            <div class="field"><label class="label">自然语言问题</label><textarea class="textarea" v-model="edit.query" style="min-height:70px"></textarea></div>
            <div class="grid g2">
              <div class="field"><label class="label">期望算子（逗号分隔；a|b 表示任一）</label><input class="input mono" v-model="edit.expectOps" list="oplist" placeholder="resolve_place, haversine_distance"><datalist id="oplist"><option v-for="o in opSuggest" :key="o" :value="o"></option></datalist><label class="check mt-1"><input type="checkbox" v-model="edit.ordered"> 要求按此顺序出现</label></div>
              <div class="field"><label class="label">禁用算子（出现即失败）</label><input class="input mono" v-model="edit.forbidOps" placeholder="haversine_distance"><div class="hint">缺参 / 闲聊类用例常用：不应盲目调用算子</div></div>
              <div class="field"><label class="label">期望解析的地名（a|b 表示别名）</label><input class="input" v-model="edit.expectPlaces" placeholder="上海, 北京|Beijing"></div>
              <div class="field"><label class="label">期望知识条目（标题子串，可空）</label><input class="input" v-model="edit.expectKb" placeholder="留空则按期望算子自动推导"></div>
            </div>
            <div class="field"><label class="label">期望关键参数（JSON，可空）</label><textarea class="textarea mono" v-model="edit.argsText" style="min-height:58px" placeholder='[{"op":"buffer_circle","args":{"radius_m":5000}}]'></textarea><div class="hint">数字按相对容差比较；字符串互含即可；也可用 {"approx":31.23,"tol":0.05}</div></div>
            <div class="field"><label class="label">结果合理性范围（JSON，可空）</label><textarea class="textarea mono" v-model="edit.resultsText" style="min-height:58px" placeholder='[{"op":"haversine_distance","min":0,"max":30000}]'></textarea><div class="hint">校验算子返回的数值是否合理（用于发现同名地名歧义等），不是计算精度要求</div></div>
            <div class="grid g3">
              <div class="field"><label class="label">回答须全部包含（正则，每行一个）</label><textarea class="textarea mono" v-model="edit.answerAll" style="min-height:64px"></textarea></div>
              <div class="field"><label class="label">回答须包含任一（正则）</label><textarea class="textarea mono" v-model="edit.answerAny" style="min-height:64px" placeholder="请提供|需要|补充"></textarea></div>
              <div class="field"><label class="label">参考数值（正则，辅助）</label><textarea class="textarea mono" v-model="edit.refAny" style="min-height:64px" placeholder="1[,，]?067"></textarea></div>
            </div>
            <div class="notice red" v-if="err"><ui-icon name="alert" :size="15"/><div>{{ err }}</div></div>
          </template>
          <template #footer><button class="btn" @click="edit = null">取消</button><button class="btn primary" @click="save"><ui-icon name="check" :size="14"/>保存</button></template>
        </ui-modal>

        <ui-modal :open="imp.open" title="导入测试用例" @close="imp.open = false" width="720px">
          <div class="drop" :class="{over: imp.over}" @dragover.prevent="imp.over = true" @dragleave="imp.over = false" @drop.prevent="onDrop">
            <ui-icon name="upload" :size="22"/><div class="mt-1">拖入 <b>.json / .csv / .txt</b> 文件，或 <label style="color:var(--primary);cursor:pointer;font-weight:700">选择文件<input type="file" accept=".json,.csv,.txt" class="hidden" @change="readFile($event.target.files[0])"></label></div>
            <div class="tiny mt-1">支持：本工具导出的 JSON / CSV；旧版文本（每行 <code>ID | 问题 | 期望算子</code>）</div>
          </div>
          <div class="field mt-2"><label class="label">或直接粘贴内容</label><textarea class="textarea mono" v-model="imp.text" style="min-height:150px" placeholder="case-001 | 计算上海到杭州的距离 | resolve_place, haversine_distance"></textarea></div>
          <div class="field"><label class="label">合并方式</label>
            <div class="seg"><button :class="{active: imp.mode==='append'}" @click="imp.mode='append'">追加（ID 冲突自动改名）</button><button :class="{active: imp.mode==='merge'}" @click="imp.mode='merge'">按 ID 覆盖</button><button :class="{active: imp.mode==='replace'}" @click="imp.mode='replace'">替换全部</button></div></div>
          <div class="notice red" v-if="imp.err"><ui-icon name="alert" :size="15"/><div>{{ imp.err }}</div></div>
          <template #footer><button class="btn" @click="imp.open = false">取消</button><button class="btn primary" @click="doImport"><ui-icon name="check" :size="14"/>导入</button></template>
        </ui-modal>
      </div>`,
  };
})(window.STA = window.STA || {});
