/* 知识库辅助：条目解析、覆盖度统计、检索实验与 BM25 前端镜像。
 *
 * 【自主实现】
 * 知识条目解析、算子覆盖矩阵、检索模拟和与后端一致的 BM25 分词/排序。
 *
 * 【第三方依赖】
 * 无（纯 JavaScript）。
 */
(function (S) {
  'use strict';
  const u = S.util;

  // 知识条目结构维度：知识条目编写规范的 7 个要素「用途、算法/公式、参数、单位/输出、适用条件/限制、示例、错误处理」。
  // 判定分两层：① 条目带对应结构化字段（兼容后端的 examples 字段名）直接算体现；
  // ② 否则在「标题 + 描述 + 关键词」里做关键词识别，并记录命中的词（evidence）便于人工核对。
  // 这是前端给知识库编写用的自检清单，不是核心评测指标（核心指标是覆盖矩阵里的「领域知识库完整度」）。
  const DIMS = [
    { key: 'purpose', label: '用途', field: 'purpose', aliases: ['purpose'],
      re: /(用于|适用于|适合|用来|常用|可用于|场景|目的|支持|负责|计算|判断|把|将|筛选|找出|生成|换算|解析|回答|表示|说明|返回|使用|统计)/ },
    { key: 'formula', label: '算法/公式', field: 'formula', aliases: ['formula'],
      re: /(公式|射线法|射线|鞋带|haversine|累加|取交集|交集|加权|均值|平均|方位角之差|方向角|局部平面近似|平面近似|按顺序|分桶|桶内|IANA|时区数据库|词典|在线搜索|写回|回退|重试|闭区间|换算|对齐|取整|定义|规则)/i },
    { key: 'params', label: '参数', field: 'params', aliases: ['params'],
      re: /(输入|参数|给定|已知|经纬度|min_lat|max_lat|min_lon|max_lon|半径|起点|终点|顶点|时间戳|候选|地名|地址|事件|times|values|origin|from_tz|from|开始|结束|target|多边形|折线|坐标|两点|待判点|目标点)/i },
    { key: 'unit', label: '单位/输出', field: 'unit', aliases: ['unit'],
      re: /(单位|输出|返回|\d+\s*度|°|米|公里|千米|平方|小时|秒|分钟|布尔|经纬度|坐标|标签|间隔|ISO 8601|字符串|列表|是否|true|false)/i },
    { key: 'conditions', label: '适用条件/限制', field: 'conditions', aliases: ['conditions'],
      re: /(适合|适用于|仅|只|必须|需要|要求|前提|假设|限制|局限|近似|范围|不支持|不是|不能|不会|有限|退化|回退|不一致|跳过|尽量|随.*变小|至少)/ },
    { key: 'example', label: '示例', field: 'example', aliases: ['example', 'examples'],
      re: /(示例|例如|例:|例：|比如|如：|e\.g\.)/i },
    { key: 'errors', label: '错误处理', field: 'errors', aliases: ['errors'],
      re: /(错误|异常|失败|缺失|缺参数|缺参|追问|无效|校验|不合法|报错|不支持|重试|限速|不猜|不要猜|跳过|回退)/ },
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

  // 支持前端新增条目的 operators 字段和后端知识条目的 operator 字段。
  function covers(item, op) {
    if (Array.isArray(item.operators) && item.operators.includes(op)) return true;
    if (item.operator === op) return true;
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

  const nonEmptyField = (item, keys) => keys.find(k => {
    const v = item[k];
    return v != null && String(Array.isArray(v) ? v.join('') : v).trim() !== '';
  });

  function completeness(item) {
    const text = [item.title, item.description, ...(item.keywords || [])].join(' ');
    const dims = DIMS.map(d => {
      const viaField = nonEmptyField(item, d.aliases);
      const hit = viaField ? null : d.re.exec(text);
      return {
        key: d.key, label: d.label, ok: !!viaField || !!hit, structured: !!viaField,
        evidence: viaField ? `结构化字段 ${viaField}` : hit ? `文本命中「${hit[0]}」` : '',
      };
    });
    return { score: dims.filter(d => d.ok).length, max: DIMS.length, dims };
  }

  const STOPWORDS = new Set([
    '的', '了', '在', '是', '和', '与', '及', '或', '从', '到', '对', '为',
    '把', '被', '请', '帮', '给', '我', '你', '他', '她', '它',
    '一个', '两个', '一下', '可以', '能否', '是否', '什么', '怎么', '如何',
    '多少', '哪里', '哪个', '哪些', '这个', '那个', '之间', '时候', '现在',
    '计算', '查询', '告诉', '结果', '然后', '以及',
    'the', 'a', 'an', 'of', 'to', 'in', 'on', 'for', 'and', 'or', 'is',
    'are', 'what', 'how', 'please', 'calculate', 'compute',
  ]);

  // BM25 参数与字段权重；必须与后端 knowledge_base/__init__.py 保持一致。
  const BM25_K1 = 1.2, BM25_B = 0.75, FIELD_WEIGHTS = { title: 3, keywords: 2, description: 1 };

  // 保持与后端 KnowledgeBase 相同的分词、字段权重和 BM25 参数。
  function tokenize(text) {
    if (typeof text !== 'string' || !text.trim()) return [];
    const parts = text.toLowerCase().match(/[\u4e00-\u9fff]+|[a-zA-Z0-9]+/g) || [];
    const out = [];
    parts.forEach(t => {
      if (/^[\u4e00-\u9fff]+$/.test(t)) {
        for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
        if (t.length === 1) out.push(t);
      } else out.push(t);
    });
    return out.filter(t => t && !STOPWORDS.has(t));
  }

  function search(items, query, topK = 3) {
    if (!Array.isArray(items) || topK <= 0) return [];
    const q = new Set(tokenize(query));
    if (!q.size) return [];

    const docs = [];
    const df = new Map();
    let totalLength = 0;
    items.forEach((it, idx) => {
      const titleTokens = tokenize(it.title || '');
      const keywordTokens = tokenize((it.keywords || []).join(' '));
      const descriptionTokens = tokenize(it.description || '');
      const tf = new Map();
      const add = (tokens, weight) => tokens.forEach(t => tf.set(t, (tf.get(t) || 0) + weight));
      add(titleTokens, FIELD_WEIGHTS.title);
      add(keywordTokens, FIELD_WEIGHTS.keywords);
      add(descriptionTokens, FIELD_WEIGHTS.description);
      const docLength = FIELD_WEIGHTS.title * titleTokens.length
        + FIELD_WEIGHTS.keywords * keywordTokens.length
        + FIELD_WEIGHTS.description * descriptionTokens.length;
      totalLength += docLength;
      for (const token of tf.keys()) df.set(token, (df.get(token) || 0) + 1);
      docs.push({ idx, item: it, tf, docLength });
    });

    const totalDocs = docs.length;
    const avgdl = docs.length ? totalLength / docs.length : 1;
    const scored = [];
    docs.forEach(({ idx, item, tf, docLength }) => {
      const lengthNorm = 1 - BM25_B + BM25_B * (docLength / (avgdl || 1));
      let score = 0;
      const matched = [];
      q.forEach(token => {
        const frequency = tf.get(token) || 0;
        if (!frequency) return;
        const docFreq = df.get(token) || 0;
        const idf = Math.log(1 + (totalDocs - docFreq + 0.5) / (docFreq + 0.5));
        score += idf * (frequency * (BM25_K1 + 1) / (frequency + BM25_K1 * lengthNorm));
        matched.push(token);
      });
      if (score > 0) scored.push({ score, idx, item, matched });
    });
    scored.sort((a, b) => {
      const scoreOrder = b.score - a.score;
      if (scoreOrder) return scoreOrder;
      const titleA = a.item.title || '', titleB = b.item.title || '';
      return titleA < titleB ? -1 : titleA > titleB ? 1 : 0;
    });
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

  S.kb = { DIMS, BM25_K1, BM25_B, FIELD_WEIGHTS, parseItems, buildCoverage, completeness, draftItem, covers, aliasesOf, tokenize, search, simulateRetrieval };
})(window.STA = window.STA || {});
