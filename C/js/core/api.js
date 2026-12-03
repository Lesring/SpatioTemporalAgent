(function (S) {
  'use strict';

  class ApiError extends Error {
    constructor(kind, message, extra) {
      super(message);
      this.name = 'ApiError';
      this.kind = kind; // network | timeout | abort | http | parse | unknown
      Object.assign(this, extra || {});
    }
  }

  const cfg = { getBase: () => 'http://127.0.0.1:8000', getTimeoutMs: () => 120000 };

  function detailText(data, raw) {
    const d = data && (data.detail ?? data.error ?? data.message);
    if (Array.isArray(d)) return d.map(x => `${(x.loc || []).join('.')}: ${x.msg}`).join('；');
    if (typeof d === 'string') return d;
    if (d && typeof d === 'object') return JSON.stringify(d);
    return (raw || '').slice(0, 160) || '服务返回错误';
  }

  async function request(path, { method = 'GET', body, timeoutMs, signal } = {}) {
    const base = String(cfg.getBase()).replace(/\/+$/, '');
    const limit = timeoutMs ?? cfg.getTimeoutMs();
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, limit);
    const onAbort = () => ctrl.abort();
    if (signal) { if (signal.aborted) ctrl.abort(); else signal.addEventListener('abort', onAbort, { once: true }); }
    const t0 = performance.now();
    try {
      const res = await fetch(base + path, {
        method, signal: ctrl.signal,
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : {}; } catch (e) { data = null; }
      const ms = performance.now() - t0;
      if (!res.ok) throw new ApiError('http', `HTTP ${res.status}：${detailText(data, text)}`, { status: res.status, data });
      if (data === null) throw new ApiError('parse', '服务返回了非 JSON 内容：' + text.slice(0, 120), { status: res.status });
      return { data, ms, status: res.status };
    } catch (e) {
      if (e instanceof ApiError) throw e;
      if (e && e.name === 'AbortError') {
        if (timedOut) throw new ApiError('timeout', `请求超时（>${Math.round(limit / 1000)} 秒）。请检查 B 服务与大模型接口是否卡住，或在「服务与联调」页调大超时。`);
        throw new ApiError('abort', '请求已取消');
      }
      if (e instanceof TypeError) {
        const mixed = location.protocol === 'https:' && /^http:/i.test(base) ? '（当前页面是 https，浏览器会拦截 http 的 B 服务，请改用 http 打开或为 B 配置 https）' : '';
        throw new ApiError('network', `无法连接 B 服务 ${base}${mixed}。请确认：① 已启动 python -m spatio_temporal_agent.api.server；② 地址与端口正确（跨设备需填局域网 IP）；③ 若控制台提示 CORS，请让 B 允许当前页面来源。`);
      }
      throw new ApiError('unknown', (e && e.message) || String(e));
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  S.api = {
    ApiError,
    configure: o => Object.assign(cfg, o),
    request,
    health: o => request('/health', { timeoutMs: 8000, ...o }),
    operators: o => request('/v1/operators', { timeoutMs: 15000, ...o }),
    stats: o => request('/v1/stats', { timeoutMs: 8000, ...o }),
    ask: (id, query, o) => request('/v1/ask', { method: 'POST', body: { id, query }, ...o }),
    batch: (items, o) => request('/v1/ask/batch', { method: 'POST', body: { items }, ...o }),
    // 非契约端点：若 B 以后提供 GET /v1/knowledge，可自动同步；404 视为未提供
    knowledge: async o => { try { return await request('/v1/knowledge', { timeoutMs: 8000, ...o }); } catch (e) { if (e.kind === 'http' && e.status === 404) return null; throw e; } },
  };
})(window.STA = window.STA || {});
