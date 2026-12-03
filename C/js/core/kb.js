(function (S) {
  'use strict';
  const u = S.util;

  // 知识条目结构维度：对应 PPT 中「用途、公式、参数、单位、适用条件、示例与错误处理」
  const DIMS = [
    { key: 'purpose', label: '用途', field: 'purpose', re: /(用于|适用于|用来|常用|可用于|场景|目的)/ },
    { key: 'formula', label: '公式/算法', field: 'formula', re: /(公式|算法|=|sqrt|sin|cos|atan|haversine|射线法|鞋带|取交集|近似|导数)/i },
    { key: 'params', label: '参数', field: 'params', re: /(参数|输入|给定|已知|lat|lon|半径|起点|终点|顶点|时间戳|min_lat|最小|最大)/i },
    { key: 'unit', label: '单位', field: 'unit', re: /(单位|米|公里|千米|平方|度数?|°|小时|秒|分钟|km)/i },
    { key: 'conditions', label: '适用条件/精度', field: 'conditions', re: /(适用|前提|假设|限制|精度|近似|范围|仅|不适用|注意)/ },
    { key: 'example', label: '示例', field: 'example', re: /(示例|例如|例:|例：|比如|如：|e\.g\.)/i },
    { key: 'errors', label: '错误处理', field: 'errors', re: /(错误|异常|失败|缺失|追问|无效|校验|不合法|报错)/ },
  ];

  function parseItems(input) {
    const data = typeof input === 'string' ? JSON.parse(input) : input;
    const list = Array.isArray(data) ? data : Array.isArray(data && data.items) ? data.items : null;
    if (!list) throw new Error('知识库文件应为条目数组（[{title, description, keywords}, ...]）');
    const items = list.filter(u.isObj).map(it => ({ ...it, title: String(it.title ?? ''), description: String(it.description ?? ''), keywords: Array.isArray(it.keywords) ? it.keywords.map(String) : [] }));
    if (!items.length) throw new Error('文件中没有有效的知识条目');
    return items;
  }

  const aliasesOf = op => {
    const info = S.opInfo(op);
    const base = [op, op.replace(/_/g, ' '), ...(info.aliases || [])];
    return u.unique(base.map(x => x.toLowerCase()));
  };

  // 条目是否覆盖某算子：显式 operators 字段 > 标题含别名 > 关键词含算子名/英文别名
  function covers(item, op) {
    if (Array.isArray(item.operators) && item.operators.includes(op)) return true;
    const aliases = aliasesOf(op);
    const title = item.title.toLowerCase();
    if (aliases.some(a => title.includes(a))) return true;
    const strong = aliases.filter(a => /^[a-z _]+$/.test(a));
    return item.keywords.some(k => strong.includes(k.toLowerCase()));
  }

  function parseExtra(text) {
    return String(text || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).map(line => {
      const [name, al = ''] = line.split('|').map(s => s.trim());
      return { key: 'x:' + name, label: name, kind: 'custom', aliases: u.unique([name.toLowerCase(), ...al.split(/[,，;；]/).map(s => s.trim().toLowerCase()).filter(Boolean)]) };
    });
  }

  function buildCoverage(items, opNames, extraText = '') {
    const planned = [
      ...opNames.map(op => ({ key: op, label: S.opInfo(op).zh, kind: 'operator', aliases: aliasesOf(op) })),
      ...parseExtra(extraText),
    ];
    const itemCover = items.map((it, idx) => ({ idx, title: it.title, covers: [] }));
    const rows = planned.map(p => {
      const hit = [];
      items.forEach((it, idx) => {
        const ok = p.kind === 'operator' ? covers(it, p.key) : p.aliases.some(a => it.title.toLowerCase().includes(a) || it.keywords.some(k => k.toLowerCase() === a));
        if (ok) { hit.push({ title: it.title, idx }); itemCover[idx].covers.push(p.key); }
      });
      return { ...p, items: hit, covered: hit.length > 0 };
    });
    const opToTitles = {};
    rows.forEach(r => { opToTitles[r.key] = r.items.map(x => x.title); });
    const coveredCount = rows.filter(r => r.covered).length;
    return {
      planned, rows, opToTitles, itemCover,
      coveredCount, total: rows.length, rate: rows.length ? coveredCount / rows.length : null,
      general: itemCover.filter(c => !c.covers.length).map(c => c.title),
    };
  }

  function completeness(item) {
    const text = [item.title, item.description, ...(item.keywords || [])].join(' ');
    const dims = DIMS.map(d => {
      const structured = item[d.field];
      const hasField = structured != null && String(Array.isArray(structured) ? structured.join('') : structured).trim() !== '';
      return { key: d.key, label: d.label, ok: hasField || d.re.test(text), structured: hasField };
    });
    return { score: dims.filter(d => d.ok).length, max: DIMS.length, dims };
  }

  // 与 B 的 KnowledgeBase._tokenize / search 同算法的本地镜像（关键词 + 中文 2-gram），
  // 用于离线评估检索命中率；以 B 的真实 kb_hits 为准，这里仅做预演与调参参考。
  function tokenize(text) {
    const parts = String(text || '').toLowerCase().split(/[^\p{L}\p{N}_\u4e00-\u9fff]+/u);
    const out = [];
    parts.forEach(t => {
      if (/^[\u4e00-\u9fff]+$/.test(t)) {
        for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
        if (t.length === 1) out.push(t);
      } else out.push(t);
    });
    return out;
  }

  function search(items, query, topK = 3) {
    const q = new Set(tokenize(query));
    const scored = [];
    items.forEach((it, idx) => {
      const toks = new Set(tokenize([it.title || '', it.description || '', (it.keywords || []).join(' ')].join(' ')));
      const matched = [...q].filter(t => t !== '' && toks.has(t));
      const score = [...q].filter(t => toks.has(t)).length;
      if (score > 0) scored.push({ score, idx, item: it, matched });
    });
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK);
  }

  // 用本地镜像检索逐条评估测试集：期望算子对应的知识条目是否出现在 top-k 中
  function simulateRetrieval(items, cases, opToTitles, topK = 3) {
    const rows = cases.filter(c => c.enabled !== false).map(c => {
      const groups = (c.expectOps || []).map(g => g.split('|'));
      const required = u.unique(groups.flat().flatMap(op => opToTitles[op] || []));
      const hits = search(items, c.query, topK);
      const titles = hits.map(h => h.item.title);
      const covered = required.length > 0;
      return { id: c.id, category: c.category, query: c.query, titles, hits, required, covered, hit: covered && required.some(t => titles.includes(t)), empty: titles.length === 0, needsKb: groups.length > 0 };
    });
    const den = rows.filter(r => r.covered);
    return { rows, hit: den.filter(r => r.hit).length, den: den.length, rate: den.length ? den.filter(r => r.hit).length / den.length : null, gap: rows.filter(r => r.needsKb && !r.covered).length, empty: rows.filter(r => r.needsKb && r.empty).length };
  }

  function draftItem(op, schema) {
    const info = S.opInfo(op);
    const fn = (schema && schema.function) || {};
    const props = (fn.parameters && fn.parameters.properties) || {};
    const params = Object.entries(props).map(([k, v]) => `${k}（${(v && v.description) || (v && v.type) || ''}）`).join('；');
    return {
      title: `${info.zh}（${op}）`,
      description: `${fn.description || ''}${params ? ' 参数：' + params + '。' : ''}${info.example ? ' 示例：' + info.example : ' 示例：（待补充）'} 错误处理：参数缺失时向用户追问；算子返回 success=false 时如实说明原因，禁止自行猜测数值。`,
      keywords: u.unique([info.zh, op, ...(info.aliases || []), ...Object.keys(props)]),
      operators: [op],
    };
  }

  S.kb = { DIMS, parseItems, buildCoverage, completeness, draftItem, covers, aliasesOf, tokenize, search, simulateRetrieval };
})(window.STA = window.STA || {});
