/* SVG 统计图表：环形图、柱状图、仪表盘等。
 *
 * 【自主实现】
 * SVG 拼接、坐标计算、标签避让、图例和空数据状态。
 *
 * 【第三方依赖】
 * 无（浏览器原生 SVG）。
 */
(function (S) {
  'use strict';
  const u = S.util, esc = u.esc;
  const C = S.colors;

  const svg = (w, h, inner, cls = '') => `<svg class="chart ${cls}" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid meet" role="img" xmlns="http://www.w3.org/2000/svg">${inner}</svg>`;
  const f1 = v => (Math.round(v * 10) / 10).toString();
  const fit = (s, maxW, size = 12) => {
    s = String(s ?? '');
    if (u.textWidth(s, size) <= maxW) return s;
    let out = s;
    while (out.length > 1 && u.textWidth(out + '…', size) > maxW) out = out.slice(0, -1);
    return out + '…';
  };
  const pctText = v => (v == null ? '—' : f1(v * 100) + '%');

  function gauge({ value, size = 124, color = C.primary, sub = '', thick = 11 }) {
    const c = size / 2, r = (size - thick) / 2 - 1, len = 2 * Math.PI * r;
    const v = value == null || Number.isNaN(value) ? 0 : u.clamp(value, 0, 1);
    return svg(size, size, `
      <circle class="ch-track" cx="${c}" cy="${c}" r="${r}" fill="none" stroke-width="${thick}"/>
      ${v > 0 ? `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${color}" stroke-width="${thick}" stroke-linecap="round" stroke-dasharray="${f1(len * v)} ${f1(len)}" transform="rotate(-90 ${c} ${c})"/>` : ''}
      <text class="ch-t ch-big" x="${c}" y="${c + (sub ? 2 : 8)}" text-anchor="middle">${pctText(value == null ? null : v)}</text>
      ${sub ? `<text class="ch-m" x="${c}" y="${c + 20}" text-anchor="middle" font-size="11">${esc(sub)}</text>` : ''}`, 'chart-gauge');
  }

  function hbar({ items, width = 560, rowH = 30, barH = 14, max, fmt = v => String(v), labelMax = 190, valueW = 74 }) {
    if (!items.length) return svg(width, 40, `<text class="ch-m" x="${width / 2}" y="24" text-anchor="middle">暂无数据</text>`);
    const lw = Math.min(labelMax, Math.max(48, ...items.map(i => u.textWidth(i.label, 12))) + 8);
    const bw = Math.max(40, width - lw - valueW - 8);
    const m = max ?? Math.max(...items.map(i => i.value), 1e-9);
    const rows = items.map((it, i) => {
      const y = i * rowH + 6, w = bw * u.clamp(it.value / m, 0, 1);
      return `<g><title>${esc(it.label)}：${esc(it.text ?? fmt(it.value))}${it.sub ? ' · ' + esc(it.sub) : ''}</title>
        <text class="ch-t" x="${lw}" y="${y + barH / 2 + 4}" text-anchor="end" font-size="12">${esc(fit(it.label, lw - 8))}</text>
        <rect class="ch-track" x="${lw + 8}" y="${y}" width="${bw}" height="${barH}" rx="4"/>
        ${w > 0 ? `<rect x="${lw + 8}" y="${y}" width="${Math.max(w, 3)}" height="${barH}" rx="4" fill="${it.color || C.primary}"/>` : ''}
        <text class="ch-m" x="${lw + 16 + bw}" y="${y + barH / 2 + 4}" font-size="11.5">${esc(it.text ?? fmt(it.value))}</text></g>`;
    }).join('');
    return svg(width, items.length * rowH + 10, rows, 'chart-hbar');
  }

  function vbar({ labels, series, width = 620, height = 270, yMax, yFmt = v => f1(v * 100) + '%', ticks = 4, legend = true, valueLabels = true }) {
    const padL = 46, padR = 12, padT = legend ? 30 : 14, padB = 46;
    const pw = width - padL - padR, ph = height - padT - padB;
    const mx = yMax ?? Math.max(...series.flatMap(s => s.values.map(v => v ?? 0)), 1e-9);
    const g = [];
    for (let i = 0; i <= ticks; i++) {
      const y = padT + ph - (ph * i) / ticks;
      g.push(`<line class="ch-g" x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}"/><text class="ch-m" x="${padL - 6}" y="${y + 4}" text-anchor="end" font-size="10.5">${esc(yFmt((mx * i) / ticks))}</text>`);
    }
    const gw = pw / Math.max(labels.length, 1), bw = Math.min(34, (gw * 0.72) / series.length);
    const bars = labels.map((lab, i) => {
      const gx = padL + gw * i + (gw - bw * series.length) / 2;
      const cols = series.map((s, k) => {
        const v = s.values[i];
        if (v == null) return '';
        const h = ph * u.clamp(v / mx, 0, 1), x = gx + bw * k, y = padT + ph - h;
        return `<g><title>${esc(lab)} · ${esc(s.name)}：${esc(yFmt(v))}</title><rect x="${x + 1}" y="${y}" width="${bw - 2}" height="${Math.max(h, 1)}" rx="3" fill="${s.color}"/>
          ${valueLabels && h > 14 ? `<text x="${x + bw / 2}" y="${y - 4}" text-anchor="middle" font-size="10" class="ch-m">${esc(yFmt(v))}</text>` : ''}</g>`;
      }).join('');
      return `${cols}<text class="ch-t" x="${padL + gw * i + gw / 2}" y="${height - padB + 17}" text-anchor="middle" font-size="11.5"><title>${esc(lab)}</title>${esc(fit(lab, gw - 6, 11.5))}</text>`;
    }).join('');
    const lg = legend && series.length > 1 ? series.map((s, k) => {
      const x = padL + k * 130;
      return `<rect x="${x}" y="8" width="10" height="10" rx="3" fill="${s.color}"/><text class="ch-m" x="${x + 15}" y="17" font-size="11.5">${esc(s.name)}</text>`;
    }).join('') : '';
    return svg(width, height, g.join('') + bars + lg, 'chart-vbar');
  }

  function donut({ items, size = 168, centerTop = '', centerBottom = '', width = 520, empty = '暂无数据' }) {
    const total = u.sum(items.map(i => i.value));
    const c = size / 2, thick = 24, r = c - thick / 2 - 2, len = 2 * Math.PI * r;
    let acc = 0;
    const segs = total ? items.filter(i => i.value > 0).map(it => {
      const l = (it.value / total) * len, off = -acc;
      acc += l;
      return `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${it.color}" stroke-width="${thick}" stroke-dasharray="${Math.max(l - 1.6, 0.5)} ${len}" stroke-dashoffset="${off}" transform="rotate(-90 ${c} ${c})"><title>${esc(it.label)}：${it.value}（${f1((it.value / total) * 100)}%）</title></circle>`;
    }).join('') : '';
    const rows = items.map((it, i) => {
      const y = 14 + i * 24;
      return `<rect x="${size + 22}" y="${y - 9}" width="11" height="11" rx="3" fill="${it.color}"/>
        <text class="ch-t" x="${size + 40}" y="${y}" font-size="12">${esc(fit(it.label, width - size - 130))}</text>
        <text class="ch-m" x="${width - 4}" y="${y}" text-anchor="end" font-size="12">${it.value}${total ? ' · ' + f1((it.value / total) * 100) + '%' : ''}</text>`;
    }).join('');
    const h = Math.max(size, items.length * 24 + 10);
    return svg(width, h, `
      <circle class="ch-track" cx="${c}" cy="${c}" r="${r}" fill="none" stroke-width="${thick}"/>${segs}
      <text class="ch-t ch-big" x="${c}" y="${c + (centerBottom ? 2 : 7)}" text-anchor="middle">${esc(total ? centerTop : '—')}</text>
      ${centerBottom ? `<text class="ch-m" x="${c}" y="${c + 20}" text-anchor="middle" font-size="11">${esc(centerBottom)}</text>` : ''}
      ${total ? rows : `<text class="ch-m" x="${size + 22}" y="${c}" font-size="12">${esc(empty)}</text>`}`, 'chart-donut');
  }

  function histogram({ values, bins = 10, width = 560, height = 230, color = C.primary, fmt = v => String(Math.round(v)), markers = [] }) {
    const v = values.filter(Number.isFinite);
    if (!v.length) return svg(width, 50, `<text class="ch-m" x="${width / 2}" y="28" text-anchor="middle">暂无数据</text>`);
    const lo = Math.min(...v), hi = Math.max(...v);
    const span = hi - lo || Math.max(Math.abs(hi), 1);
    const n = hi === lo ? 1 : Math.min(bins, Math.max(3, v.length));
    const bw = span / n;
    const cnt = Array(n).fill(0);
    v.forEach(x => { cnt[Math.min(n - 1, Math.floor((x - lo) / bw))]++; });
    const padL = 36, padR = 12, padT = 24, padB = 38;
    const pw = width - padL - padR, ph = height - padT - padB, cm = Math.max(...cnt);
    const barW = pw / n;
    const bars = cnt.map((c, i) => {
      const h = (ph * c) / cm, x = padL + barW * i, a = lo + bw * i, b = a + bw;
      return `<g><title>${esc(fmt(a))} – ${esc(fmt(b))}：${c} 条</title><rect x="${x + 1.5}" y="${padT + ph - h}" width="${barW - 3}" height="${h}" rx="3" fill="${color}" opacity=".85"/>
        ${c ? `<text class="ch-m" x="${x + barW / 2}" y="${padT + ph - h - 4}" text-anchor="middle" font-size="10.5">${c}</text>` : ''}</g>`;
    }).join('');
    const xs = i => padL + (hi === lo ? pw / 2 : (pw * (i - lo)) / (hi - lo || 1));
    const ticks = [0, 0.5, 1].map(t => `<text class="ch-m" x="${padL + pw * t}" y="${height - padB + 16}" text-anchor="${t === 0 ? 'start' : t === 1 ? 'end' : 'middle'}" font-size="10.5">${esc(fmt(lo + span * t))}</text>`).join('');
    const mk = markers.map((m, k) => `<line x1="${xs(m.value)}" y1="${padT - 6}" x2="${xs(m.value)}" y2="${padT + ph}" stroke="${m.color}" stroke-width="1.6" stroke-dasharray="4 3"/><text x="${Math.min(width - 60, xs(m.value) + 4)}" y="${padT - 9 + k * 0}" font-size="10.5" fill="${m.color}">${esc(m.label)} ${esc(fmt(m.value))}</text>`).join('');
    return svg(width, height, `<line class="ch-g" x1="${padL}" y1="${padT + ph}" x2="${width - padR}" y2="${padT + ph}"/>${bars}${ticks}${mk}`, 'chart-hist');
  }

  function stack({ rows, width = 560, rowH = 34, fmt = v => String(v), labelW = 120 }) {
    const bw = width - labelW - 16;
    const body = rows.map((r, i) => {
      const y = i * rowH + 8, tot = u.sum(r.parts.map(p => p.value)) || 1;
      let x = labelW + 8;
      const segs = r.parts.map(p => {
        const w = (bw * p.value) / tot;
        const seg = `<g><title>${esc(r.label)} · ${esc(p.name)}：${esc(fmt(p.value))}</title><rect x="${x}" y="${y}" width="${Math.max(w, 0.5)}" height="16" fill="${p.color}"/></g>`;
        x += w;
        return seg;
      }).join('');
      return `<text class="ch-t" x="${labelW}" y="${y + 12}" text-anchor="end" font-size="12">${esc(fit(r.label, labelW - 4))}</text>
        <clipPath id="sc${i}"><rect x="${labelW + 8}" y="${y}" width="${bw}" height="16" rx="5"/></clipPath><g clip-path="url(#sc${i})">${segs}</g>`;
    }).join('');
    const lg = rows[0] ? rows[0].parts.map((p, k) => `<rect x="${labelW + 8 + k * 120}" y="${rows.length * rowH + 14}" width="10" height="10" rx="3" fill="${p.color}"/><text class="ch-m" x="${labelW + 22 + k * 120}" y="${rows.length * rowH + 23}" font-size="11.5">${esc(p.name)}</text>`).join('') : '';
    return svg(width, rows.length * rowH + 34, body + lg, 'chart-stack');
  }

  function spark(values, { width = 120, height = 34, color = C.primary } = {}) {
    const v = values.filter(Number.isFinite);
    if (v.length < 2) return svg(width, height, '');
    const lo = Math.min(...v), hi = Math.max(...v), span = hi - lo || 1;
    const pts = v.map((x, i) => `${(i * (width - 4)) / (v.length - 1) + 2},${height - 4 - ((x - lo) / span) * (height - 8)}`);
    return svg(width, height, `<polygon points="2,${height - 2} ${pts.join(' ')} ${width - 2},${height - 2}" fill="${color}" opacity=".12"/><polyline points="${pts.join(' ')}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>`, 'chart-spark');
  }

  // ---------------- 时间算子可视化 ----------------
  const G = () => S.geo;
  const timeEmpty = msg => svg(560, 70, `<text class="ch-m" x="280" y="38" text-anchor="middle">${esc(msg)}</text>`);

  function timeTemporal({ t1, t2, hours }) {
    const a = G().parseIso(t1), b = G().parseIso(t2);
    if (!a || !b) return timeEmpty('时间戳无法解析');
    const W = 600, H = 168, x1 = 70, x2 = 530, y = 92;
    const lo = Math.min(a.ms, b.ms), hi = Math.max(a.ms, b.ms);
    const pos = ms => (hi === lo ? (x1 + x2) / 2 : x1 + ((ms - lo) / (hi - lo)) * (x2 - x1));
    const pa = pos(a.ms), pb = pos(b.ms);
    const stamp = p => `${G().wallString(p.ms, p.offset || 0)}${p.offset != null ? ' ' + G().offsetLabel(p.offset) : ''}`;
    const mid = (pa + pb) / 2;
    const dur = u.fmtHours(Number.isFinite(hours) ? hours : (b.ms - a.ms) / 3600000);
    const hasSpan = hi !== lo;
    return svg(W, H, `
      <line class="ch-axis" x1="30" y1="${y}" x2="${W - 30}" y2="${y}"/>
      ${hasSpan ? `<rect x="${Math.min(pa, pb)}" y="${y - 5}" width="${Math.abs(pb - pa)}" height="10" rx="5" fill="${C.teal}" opacity=".28"/>
      <path d="M${Math.min(pa, pb)} ${y - 26} v-8 H${Math.max(pa, pb)} v8" fill="none" stroke="${C.teal}" stroke-width="1.6"/>
      <text class="ch-t" x="${mid}" y="${y - 44}" text-anchor="middle" font-size="14" font-weight="700">Δ ${esc(dur)}</text>
      <text class="ch-m" x="${mid}" y="${y - 28}" text-anchor="middle" font-size="11" dy="-14"></text>` : `<text class="ch-t" x="${mid}" y="${y - 40}" text-anchor="middle" font-size="14" font-weight="700">Δ 0（两个时间相同）</text>`}
      <circle cx="${pa}" cy="${y}" r="8" fill="${C.primary}"/><circle cx="${pb}" cy="${y}" r="8" fill="${C.teal}"/>
      <text class="ch-t" x="${pa}" y="${y + 30}" text-anchor="${pa <= pb ? 'end' : 'start'}" font-size="12" font-weight="700" dx="${pa <= pb ? 14 : -14}">T1</text>
      <text class="ch-t" x="${pb}" y="${y + 30}" text-anchor="${pa <= pb ? 'start' : 'end'}" font-size="12" font-weight="700" dx="${pa <= pb ? -14 : 14}">T2</text>
      <text class="ch-m" x="${pa}" y="${y + 48}" text-anchor="middle" font-size="11">${esc(stamp(a))}</text>
      <text class="ch-m" x="${pb}" y="${y + 66 - (Math.abs(pa - pb) > 150 ? 18 : 0)}" text-anchor="middle" font-size="11">${esc(stamp(b))}</text>`, 'chart-time');
  }

  function timeZone({ ts, from, to, out }) {
    const g = G(), p = g.parseIso(ts), o = g.parseIso(out);
    if (!p || !o) return timeEmpty('时间戳无法解析');
    let fromOff = p.offset;
    if (fromOff == null) {
      const guess = g.tzOffsetMinutes(from, p.ms);
      fromOff = guess == null ? null : g.tzOffsetMinutes(from, p.ms - guess * 60000);
    }
    const toOff = o.offset != null ? o.offset : g.tzOffsetMinutes(to, o.ms);
    const diff = fromOff != null && toOff != null ? (toOff - fromOff) / 60 : null;
    const card = (x, title, tz, time, off, col) => `
      <rect x="${x}" y="22" width="230" height="112" rx="14" class="ch-card" stroke="${col}" stroke-width="1.6"/>
      <text class="ch-m" x="${x + 16}" y="46" font-size="11.5">${esc(title)}</text>
      <text class="ch-t" x="${x + 16}" y="72" font-size="13" font-weight="700">${esc(tz)}</text>
      <text class="ch-t" x="${x + 16}" y="104" font-size="20" font-weight="700" font-family="Consolas,monospace">${esc(time)}</text>
      <text class="ch-m" x="${x + 16}" y="124" font-size="11.5">${esc(g.offsetLabel(off))}</text>`;
    return svg(600, 156, `
      ${card(20, '源时区', from, g.wallString(p.ms, fromOff || 0), fromOff, C.primary)}
      ${card(350, '目标时区', to, g.wallString(o.ms, toOff || 0), toOff, C.teal)}
      <line x1="262" y1="78" x2="338" y2="78" stroke="${C.gray}" stroke-width="2"/><polygon points="338,78 328,72 328,84" fill="${C.gray}"/>
      <text class="ch-t" x="300" y="64" text-anchor="middle" font-size="12" font-weight="700">${diff == null ? '' : (diff >= 0 ? '+' : '−') + Math.abs(diff) + ' h'}</text>
      <text class="ch-m" x="300" y="102" text-anchor="middle" font-size="10.5">同一时刻</text>`, 'chart-time');
  }

  function timeRange({ events, start, end, matched }) {
    const g = G(), s = g.parseIso(start), e = g.parseIso(end);
    const evs = events.map((ev, i) => ({ ev, t: g.parseIso(ev && ev.time), i })).filter(x => x.t);
    if (!s || !e || !evs.length) return timeEmpty('事件或区间无法解析');
    const left = [...evs.map(x => x.t.ms), s.ms, e.ms], lo = Math.min(...left), hi = Math.max(...left), span = hi - lo || 1;
    const W = 620, H = 190, pad = 44, y = 108;
    const X = ms => pad + ((ms - lo) / span) * (W - pad * 2);
    const pool = new Map();
    matched.forEach(m => pool.set(u.canonical(m), (pool.get(u.canonical(m)) || 0) + 1));
    let inCount = 0;
    const dots = evs.map((x, k) => {
      const key = u.canonical(x.ev), left = pool.get(key) || 0;
      const inside = left > 0;
      if (inside) { pool.set(key, left - 1); inCount++; }
      const px = X(x.t.ms), up = k % 2 === 0;
      const label = (x.ev && (x.ev.name || x.ev.label)) || `#${x.i + 1}`;
      return `<g><title>${esc(label)} · ${esc(x.t.raw)} · ${inside ? '在区间内' : '不在区间内'}</title>
        <line x1="${px}" y1="${y}" x2="${px}" y2="${up ? y - 26 : y + 26}" stroke="${inside ? C.green : C.gray}" stroke-width="1.4"/>
        <circle cx="${px}" cy="${y}" r="7" fill="${inside ? C.green : C.gray}"/>
        <text class="${inside ? 'ch-t' : 'ch-m'}" x="${px}" y="${up ? y - 32 : y + 42}" text-anchor="middle" font-size="11.5" font-weight="${inside ? 700 : 400}">${esc(fit(label, 70, 11.5))}</text>
        <text class="ch-m" x="${px}" y="${up ? y - 46 : y + 56}" text-anchor="middle" font-size="10">${esc(g.wallString(x.t.ms, x.t.offset || 0).slice(5))}</text></g>`;
    }).join('');
    const xs = X(s.ms), xe = X(e.ms);
    return svg(W, H, `
      <rect x="${xs}" y="${y - 52}" width="${Math.max(xe - xs, 2)}" height="104" rx="8" fill="${C.green}" opacity=".10" stroke="${C.green}" stroke-dasharray="5 4"/>
      <line class="ch-axis" x1="${pad - 16}" y1="${y}" x2="${W - pad + 16}" y2="${y}"/>
      ${dots}
      <text class="ch-m" x="${xs}" y="${H - 8}" font-size="10.5">${esc(g.wallString(s.ms, s.offset || 0))}</text>
      <text class="ch-m" x="${xe}" y="${H - 8}" font-size="10.5" text-anchor="end">${esc(g.wallString(e.ms, e.offset || 0))}</text>
      <text class="ch-t" x="${pad - 16}" y="16" font-size="12" font-weight="700">时间窗口内 ${inCount} / ${evs.length} 条事件</text>`, 'chart-time');
  }

  function timeResample({ buckets, interval }) {
    if (!buckets.length) return timeEmpty('没有重采样结果');
    const g = G();
    const labels = buckets.map(b => g.wallString(b.bucket_start_utc_unix * 1000, 0).slice(5));
    return vbar({
      labels, width: Math.max(420, 90 * buckets.length + 80), height: 240,
      series: [{ name: `均值（桶宽 ${interval || '?'} h，UTC）`, color: C.teal, values: buckets.map(b => Number(b.avg)) }],
      yFmt: v => f1(v), legend: true,
    });
  }

  // 导出单张图表：内联样式 + 白底 + 可选标题，脱离页面 CSS 也能正确显示（用于文档或演示文稿）
  const STANDALONE_CSS = 'text{font-family:-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}.ch-t{fill:#0f172a}.ch-m{fill:#64748b}.ch-g{stroke:#e3e8f1;stroke-width:1}.ch-axis{stroke:#cbd5e1;stroke-width:2;stroke-linecap:round}.ch-track{fill:#edf0f7;stroke:#edf0f7}circle.ch-track{fill:none}.ch-big{font-size:21px;font-weight:800}.ch-card{fill:#fff}';
  function standalone(svgStr, { title = '', pad = 16 } = {}) {
    const m = String(svgStr).match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
    const w = m ? +m[1] : 600, h = m ? +m[2] : 300, th = title ? 30 : 0;
    const inner = String(svgStr).replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
    const W = Math.round(w + pad * 2), H = Math.round(h + pad * 2 + th);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><style>${STANDALONE_CSS}</style><rect width="100%" height="100%" fill="#ffffff"/>${title ? `<text x="${pad}" y="${pad + 14}" font-size="15" font-weight="700" fill="#0f172a">${esc(title)}</text>` : ''}<g transform="translate(${pad},${pad + th})">${inner}</g></svg>`;
  }

  S.charts = { svg, gauge, hbar, vbar, donut, histogram, stack, spark, fit, standalone, time: { temporal: timeTemporal, zone: timeZone, range: timeRange, resample: timeResample } };
})(window.STA = window.STA || {});
