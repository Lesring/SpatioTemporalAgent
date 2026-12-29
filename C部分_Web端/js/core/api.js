/* API 客户端：请求构造、超时/中止处理、错误分类和批量调用。
 *
 * 【自主实现】
 * fetch 封装、超时与中止、错误信息归一化、批量请求和接口状态处理。
 *
 * 【第三方依赖】
 * 无（浏览器原生 fetch / AbortController）。
 */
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

  async function request(path, { method = 'GET', body, timeoutMs, signal, headers } = {}) {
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
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(headers || {}),
        },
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
        if (timedOut) throw new ApiError('timeout', `请求超时（>${Math.round(limit / 1000)} 秒）。请检查后端服务与大模型接口是否卡住，或在「服务与联调」页调大超时。`);
        throw new ApiError('abort', '请求已取消');
      }
      if (e instanceof TypeError) {
        const mixed = location.protocol === 'https:' && /^http:/i.test(base) ? '（当前页面是 https，浏览器会拦截 http 的后端服务，请改用 http 打开或为后端服务配置 https）' : '';
        throw new ApiError('network', `无法连接后端服务 ${base}${mixed}。请确认：① 已启动 python -m spatio_temporal_agent.api.server；② 地址与端口正确（跨设备需填局域网 IP）；③ 若控制台提示 CORS，请让后端允许当前页面来源。`);
      }
      throw new ApiError('unknown', (e && e.message) || String(e));
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  function requestOptions(options) {
    const { toolMode, parallelTools, experiencePath, modelProfile, headers, ...rest } = options || {};
    const requestHeaders = { ...(headers || {}) };
    if (typeof toolMode === 'string') {
      requestHeaders['X-Agent-Tool-Mode'] = toolMode;
    } else if (typeof parallelTools === 'boolean') {
      // Compatibility for callers not yet migrated to the three-mode header.
      requestHeaders['X-Agent-Parallel-Tools'] = String(parallelTools);
    }
    // 经验快路径：on/true → 1，off/false → 0，auto/省略 → 交给后端环境变量
    if (experiencePath === 'on' || experiencePath === true) {
      requestHeaders['X-Agent-Experience-Path'] = '1';
    } else if (experiencePath === 'off' || experiencePath === false) {
      requestHeaders['X-Agent-Experience-Path'] = '0';
    }
    if (typeof modelProfile === 'string' && modelProfile.trim()) {
      requestHeaders['X-Agent-Model-Profile'] = modelProfile.trim();
    }
    return { ...rest, headers: requestHeaders };
  }

  S.api = {
    ApiError,
    configure: o => Object.assign(cfg, o),
    request,
    health: o => request('/health', { timeoutMs: 8000, ...o }),
    modelProfiles: o => request('/v1/model-profiles', { timeoutMs: 8000, ...o }),
    operators: o => request('/v1/operators', { timeoutMs: 15000, ...o }),
    stats: o => request('/v1/stats', { timeoutMs: 8000, ...o }),
    ask: (id, query, o) => {
      const { sessionId, ...opts } = o || {};
      const body = sessionId ? { id, query, session_id: sessionId } : { id, query };
      return request('/v1/ask', { method: 'POST', body, ...requestOptions(opts) });
    },
    batch: (items, o) => request('/v1/ask/batch', { method: 'POST', body: { items }, ...requestOptions(o) }),
    // 辅助端点：较新版本后端提供知识库同步；404 兼容未提供此端点的旧部署
    knowledge: async o => { try { return await request('/v1/knowledge', { timeoutMs: 8000, ...o }); } catch (e) { if (e.kind === 'http' && e.status === 404) return null; throw e; } },
  };
})(window.STA = window.STA || {});
