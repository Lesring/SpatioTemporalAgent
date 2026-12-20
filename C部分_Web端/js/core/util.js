/* 通用工具函数。
 *
 * 【自主实现】
 * 字符串与数值格式化、时间/百分比显示、下载、复制、颜色与数组辅助。
 *
 * 【第三方依赖】
 * 无（浏览器原生 API）。
 */
(function (S) {
  'use strict';
  const u = {};

  u.esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  u.uid = (p = 'id') => p + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  u.clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  u.sleep = ms => new Promise(r => setTimeout(r, ms));
  u.sum = arr => arr.reduce((s, x) => s + (Number(x) || 0), 0);
  u.mean = arr => (arr.length ? u.sum(arr) / arr.length : 0);
  u.unique = arr => [...new Set(arr)];
  u.clone = v => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  u.pretty = v => { try { return JSON.stringify(v, null, 2); } catch (e) { return String(v); } };
  u.isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

  u.percentile = (arr, p) => {
    if (!arr.length) return 0;
    const a = [...arr].sort((x, y) => x - y);
    const idx = (a.length - 1) * p;
    const lo = Math.floor(idx), hi = Math.ceil(idx);
    return a[lo] + (a[hi] - a[lo]) * (idx - lo);
  };
  u.stats = arr => {
    const a = arr.filter(x => Number.isFinite(x));
    if (!a.length) return { n: 0, mean: 0, median: 0, p95: 0, min: 0, max: 0 };
    return { n: a.length, mean: u.mean(a), median: u.percentile(a, 0.5), p95: u.percentile(a, 0.95), min: Math.min(...a), max: Math.max(...a) };
  };
  u.groupBy = (arr, fn) => arr.reduce((m, x) => { const k = fn(x); (m[k] = m[k] || []).push(x); return m; }, {});

  u.fmtPct = (x, d = 1) => (x == null || Number.isNaN(x) ? '—' : (x * 100).toFixed(d) + '%');
  u.fmtNum = (x, d = 2) => (x == null || !Number.isFinite(Number(x)) ? '—' : Number(x).toLocaleString('zh-CN', { maximumFractionDigits: d }));
  u.fmtMs = ms => {
    if (ms == null || !Number.isFinite(ms)) return '—';
    if (ms >= 60000) return (ms / 60000).toFixed(1) + ' min';
    if (ms >= 1000) return (ms / 1000).toFixed(2) + ' s';
    return (ms >= 100 ? Math.round(ms) : ms.toFixed(ms >= 10 ? 1 : 2)) + ' ms';
  };
  u.fmtDist = m => (!Number.isFinite(m) ? '—' : m >= 1000 ? u.fmtNum(m / 1000, 2) + ' km' : u.fmtNum(m, 1) + ' m');
  u.fmtArea = m2 => (!Number.isFinite(m2) ? '—' : m2 >= 1e6 ? u.fmtNum(m2 / 1e6, 3) + ' km²' : u.fmtNum(m2, 1) + ' m²');
  u.fmtHours = h => {
    if (!Number.isFinite(h)) return '—';
    const neg = h < 0, s = Math.abs(h) * 3600;
    const d = Math.floor(s / 86400), hh = Math.floor((s % 86400) / 3600), mm = Math.floor((s % 3600) / 60), ss = Math.round(s % 60);
    const parts = [];
    if (d) parts.push(d + ' 天');
    if (hh) parts.push(hh + ' 时');
    if (mm) parts.push(mm + ' 分');
    if (ss || !parts.length) parts.push(ss + ' 秒');
    return (neg ? '−' : '') + parts.join(' ');
  };
  u.pad = n => String(n).padStart(2, '0');
  u.fmtDateTime = (ts, withSec = false) => {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '—';
    return `${d.getFullYear()}-${u.pad(d.getMonth() + 1)}-${u.pad(d.getDate())} ${u.pad(d.getHours())}:${u.pad(d.getMinutes())}${withSec ? ':' + u.pad(d.getSeconds()) : ''}`;
  };
  u.fmtAgo = ts => {
    const s = Math.max(0, (Date.now() - ts) / 1000);
    if (s < 60) return '刚刚';
    if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
    if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
    return Math.floor(s / 86400) + ' 天前';
  };

  // 与后端的 registry._coerce_value 保持一致：LLM 传来的字符串形态参数先还原再使用
  u.coerce = v => {
    if (typeof v !== 'string') return v;
    const s = v.trim();
    if (s && (s[0] === '[' || s[0] === '{')) { try { return JSON.parse(s); } catch (e) { return v; } }
    if (s !== '' && Number.isFinite(Number(s))) return Number(s);
    return v;
  };
  u.coerceArgs = o => (u.isObj(o) ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, u.coerce(v)])) : {});

  u.canonical = v => {
    if (Array.isArray(v)) return '[' + v.map(u.canonical).join(',') + ']';
    if (u.isObj(v)) return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + u.canonical(v[k])).join(',') + '}';
    return JSON.stringify(v);
  };

  const normStr = s => String(s ?? '').trim().toLowerCase();
  u.normStr = normStr;
  // 期望值匹配：数字容差 / {approx,tol} / 字符串互含 / 数组逐项 / 对象取子集
  u.matchValue = (actual, expected) => {
    if (u.isObj(expected) && 'approx' in expected) {
      const a = Number(u.coerce(actual));
      const tol = expected.tol ?? 1e-6 * Math.max(1, Math.abs(expected.approx));
      return Number.isFinite(a) && Math.abs(a - expected.approx) <= tol;
    }
    if (typeof expected === 'number') {
      const a = Number(u.coerce(actual));
      return Number.isFinite(a) && Math.abs(a - expected) <= 1e-6 * Math.max(1, Math.abs(expected));
    }
    if (typeof expected === 'boolean') return u.coerce(actual) === expected || normStr(actual) === String(expected);
    if (typeof expected === 'string') {
      const a = normStr(actual), e = normStr(expected);
      return !!a && (a === e || a.includes(e) || e.includes(a));
    }
    if (Array.isArray(expected)) {
      const a = u.coerce(actual);
      return Array.isArray(a) && a.length === expected.length && expected.every((x, i) => u.matchValue(a[i], x));
    }
    if (u.isObj(expected)) {
      const a = u.coerce(actual);
      return u.isObj(a) && Object.keys(expected).every(k => k in a && u.matchValue(a[k], expected[k]));
    }
    return actual === expected;
  };

  u.regexOf = (src, flags = 'i') => { try { return new RegExp(src, flags); } catch (e) { return new RegExp(String(src).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags); } };

  // 仅做转义 + **粗体** / `代码`，换行交给 CSS white-space:pre-wrap
  u.mdLite = text => u.esc(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`\n]+)`/g, '<code>$1</code>');

  u.jsonHtml = v => {
    let s = typeof v === 'string' ? v : u.pretty(v);
    s = u.esc(s);
    return s.replace(/(&quot;(?:\\.|[^&\\]|&(?!quot;))*?&quot;)(\s*:)?|\b(true|false|null)\b|(-?\d+\.?\d*(?:[eE][+-]?\d+)?)/g, (m, str, colon, kw, num) => {
      if (str) return colon ? `<span class="j-key">${str}</span>${colon}` : `<span class="j-str">${str}</span>`;
      if (kw) return `<span class="j-kw">${kw}</span>`;
      if (num) return `<span class="j-num">${num}</span>`;
      return m;
    });
  };

  u.toCsv = rows => '\uFEFF' + rows.map(r => r.map(v => {
    const s = v == null ? '' : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }).join(',')).join('\r\n');

  u.parseCsv = text => {
    const rows = [];
    let row = [], cur = '', q = false;
    const src = text.replace(/^\uFEFF/, '');
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (q) {
        if (c === '"') { if (src[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cur); cur = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && src[i + 1] === '\n') i++;
        row.push(cur); cur = '';
        if (row.some(x => x !== '')) rows.push(row);
        row = [];
      } else cur += c;
    }
    row.push(cur);
    if (row.some(x => x !== '')) rows.push(row);
    return rows;
  };

  u.download = (filename, content, mime = 'text/plain;charset=utf-8') => {
    const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };

  // SVG 字符串 → PNG Blob（需浏览器 canvas；scale=2 即 2 倍清晰度）
  u.svgToPng = (svgStr, scale = 2) => new Promise((resolve, reject) => {
    const m = String(svgStr).match(/width="([\d.]+)" height="([\d.]+)"/);
    const w = m ? +m[1] : 800, h = m ? +m[2] : 400;
    const img = new Image();
    const url = URL.createObjectURL(new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' }));
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = Math.round(w * scale); c.height = Math.round(h * scale);
      const ctx = c.getContext('2d');
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      c.toBlob(b => (b ? resolve(b) : reject(new Error('生成 PNG 失败'))), 'image/png');
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('SVG 渲染失败')); };
    img.src = url;
  });

  u.copy = async text => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0;left:-999px';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
      ta.remove();
      return ok;
    }
  };

  u.debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  // 估算 SVG 文本宽度（CJK 约 1em，其余约 0.56em），用于图表自适应标签
  u.textWidth = (s, size = 12) => [...String(s ?? '')].reduce((w, ch) => w + (/[\u2e80-\u9fff\uff00-\uffef]/.test(ch) ? size : size * 0.56), 0);
  u.truncate = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
  u.hash = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };

  S.util = u;
})(window.STA = window.STA || {});
