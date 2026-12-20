/* 地图组件：底图切换、几何图层和标注渲染。
 *
 * 【自主实现】
 * 地图配置、覆盖物和标注绘制、底图降级及图例交互。
 *
 * 【第三方依赖】
 * Leaflet 1.9（vendor/leaflet）；底图瓦片来自高德、Esri、OpenStreetMap。
 */
(function (S) {
  'use strict';
  const u = S.util;
  const C = (S.comps = S.comps || {});

  const ROLE = {
    place: { color: '#4361ee', label: '地名' }, start: { color: '#12a05c', label: '起点' }, end: { color: '#e5484d', label: '终点' },
    target: { color: '#4361ee', label: '目标 / 圆心' }, candidate: { color: '#94a3b8', label: '候选点' }, nearest: { color: '#12a05c', label: '最近点' },
    inside: { color: '#12a05c', label: '在内部' }, outside: { color: '#e5484d', label: '在外部' }, centroid: { color: '#d97706', label: '质心' }, vertex: { color: '#64748b', label: '顶点' },
  };
  const SHAPE = {
    route: '#4361ee', bearing: '#7c3aed', poly: '#4361ee', buffer: '#7c3aed', bufferBox: '#7c3aed', boxA: '#4361ee', boxB: '#f59e0b', overlap: '#12a05c', rayA: '#4361ee', rayB: '#f59e0b',
  };

  // 底图：auto 按位置选（国内高德，境外 Esri），失败自动换下一个，最后降级为离线经纬网。
  // OSM 官方瓦片服务器会拦截「无 Referer（双击 file:// 打开）/ 共享出口 IP」的请求，并返回一张「加载成功」的
  // Access blocked 图片，页面无法识别这种坏图，所以 OSM 不作为默认；CARTO 现已要求 API Key，已移除。
  const BASEMAPS = {
    auto: { name: '自动（推荐）' },
    amap: { name: '高德地图（中文）', url: 'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}', attr: '© 高德地图', subdomains: '1234', maxZoom: 18, gcj: true },
    esri: { name: 'Esri 街道图', url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', attr: 'Tiles © Esri', maxZoom: 18 },
    osm: { name: 'OpenStreetMap（部分网络会被拦截）', url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', attr: '© OpenStreetMap 贡献者', maxZoom: 19 },
    grid: { name: '离线经纬网' },
  };
  S.basemaps = BASEMAPS;
  const short = k => BASEMAPS[k].name.replace(/（.*$/, '');

  // 离线经纬网：在瓦片坐标系里画 graticule，没有网络也能看出空间位置关系
  function makeGraticule(L) {
    return L.GridLayer.extend({
      createTile(coords) {
        const size = this.getTileSize();
        const tile = L.DomUtil.create('canvas', 'leaflet-tile');
        tile.width = size.x; tile.height = size.y;
        const ctx = tile.getContext('2d');
        const n = 2 ** coords.z;
        const lon0 = (coords.x / n) * 360 - 180, lon1 = ((coords.x + 1) / n) * 360 - 180;
        const lat = y => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
        const lat0 = lat(coords.y), lat1 = lat(coords.y + 1);
        const steps = [60, 30, 10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01, 0.005, 0.002, 0.001];
        const span = lon1 - lon0;
        const step = steps.find(s => span / s >= 1.5) || steps[steps.length - 1];
        const mercY = la => Math.log(Math.tan(Math.PI / 4 + (la * Math.PI) / 360));
        const yTop = mercY(lat0), yBot = mercY(lat1);
        const py = la => ((yTop - mercY(la)) / (yTop - yBot)) * size.y;
        const px = lo => ((lo - lon0) / span) * size.x;
        const dark = document.documentElement.dataset.theme === 'dark';
        ctx.fillStyle = dark ? '#16213a' : '#eef2f9'; ctx.fillRect(0, 0, size.x, size.y);
        ctx.strokeStyle = dark ? '#2a3a63' : '#cfd8ea'; ctx.lineWidth = 1;
        ctx.fillStyle = dark ? '#6f82ad' : '#8a98b5'; ctx.font = '10px sans-serif';
        for (let lo = Math.ceil(lon0 / step) * step; lo < lon1; lo += step) {
          const x = Math.round(px(lo)) + 0.5;
          ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, size.y); ctx.stroke();
          ctx.fillText(`${+lo.toFixed(4)}°`, x + 3, 11);
        }
        for (let la = Math.floor(Math.min(lat0, lat1) / step) * step; la <= Math.max(lat0, lat1); la += step) {
          if (la < Math.min(lat0, lat1) || la > Math.max(lat0, lat1)) continue;
          const y = Math.round(py(la)) + 0.5;
          ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(size.x, y); ctx.stroke();
          ctx.fillText(`${+la.toFixed(4)}°`, 3, y - 3);
        }
        return tile;
      },
    });
  }

  C['geo-map'] = {
    props: {
      features: { type: Array, default: () => [] },
      basemap: { type: String, default: 'auto' },
      active: { type: Boolean, default: true },
      focusStep: { type: Number, default: -1 },
      fitKey: { type: [String, Number], default: '' },
      fitTo: { type: Array, default: null },
      height: { type: Number, default: 400 },
    },
    emits: ['pick'],
    data() { return { notice: '', usedBase: '' }; },
    computed: {
      bases() { return BASEMAPS; },
      legend() {
        const seen = new Map();
        this.features.forEach(f => {
          if (f.kind === 'point' && ROLE[f.role] && f.role !== 'vertex') seen.set(f.role, ROLE[f.role]);
          if (f.kind === 'circle') seen.set('buffer', { color: SHAPE.buffer, label: '缓冲区' });
          if (f.kind === 'bbox') seen.set(f.role, { color: SHAPE[f.role] || '#4361ee', label: { boxA: '边界框 A', boxB: '边界框 B', overlap: '重叠区', bufferBox: '外接框' }[f.role] || '边界框' });
          if (f.kind === 'poly') seen.set('poly', { color: SHAPE.poly, label: '多边形' });
        });
        return [...seen.values()];
      },
    },
    template: `
      <div class="geomap">
        <div ref="el" class="geomap-el" :style="{height: height + 'px'}"></div>
        <div class="geo-note" v-if="notice"><span class="tag amber">{{ notice }}</span></div>
        <div class="geo-tools">
          <select class="select sm" :value="basemap" @change="pickBase($event.target.value)" title="切换底图（地图显示异常 / 空白时换一个）"><option v-for="(b, k) in bases" :key="k" :value="k">{{ b.name }}</option></select>
          <button class="btn sm icon" title="适应显示范围" @click="fit"><ui-icon name="target"/></button>
        </div>
        <div class="geo-legend" v-if="legend.length"><span v-for="l in legend" :key="l.label"><i :style="{background: l.color}"></i>{{ l.label }}</span></div>
      </div>`,
    mounted() {
      const L = window.L;
      if (!L) { this.notice = '地图库未加载'; return; }
      const map = L.map(this.$refs.el, { zoomSnap: 0.25, zoomDelta: 0.5, attributionControl: false, worldCopyJump: true, minZoom: 1 }).setView([30.5, 114.3], 5);
      L.control.attribution({ prefix: false }).addTo(map);
      this.gm = { L, map, layer: L.layerGroup().addTo(map), base: null, byStep: {}, Graticule: makeGraticule(L), stats: { ok: 0, err: 0 } };
      this._failed = new Set();
      this.draw();
      this.fit();
      this._ro = new ResizeObserver(() => { if (this.active && this.gm) this.gm.map.invalidateSize(); });
      this._ro.observe(this.$refs.el);
    },
    beforeUnmount() {
      clearTimeout(this._tt);
      if (this._ro) this._ro.disconnect();
      if (this.gm) { this.gm.map.remove(); this.gm = null; }
    },
    watch: {
      features() { this.draw(); },
      fitKey() { this.$nextTick(() => this.fit()); },
      basemap() { this._failed = new Set(); this.notice = ''; this.draw(); this.fit(); },
      active(v) { if (v && this.gm) this.$nextTick(() => { this.gm.map.invalidateSize(); this.fit(); }); },
      focusStep() { this.applyFocus(); },
    },
    methods: {
      pickBase(v) { S.store.state.settings.basemap = v; },
      pickKey() {
        const ok = k => k === 'grid' || !this._failed.has(k);
        if (navigator.onLine === false) return 'grid';
        if (this.basemap !== 'auto' && this.basemap in BASEMAPS && ok(this.basemap)) return this.basemap;
        const b = S.geo.boundsOf(this.fitTo || this.features);
        const cn = !b || S.geo.inChina((b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2);
        return (cn ? ['amap', 'esri', 'osm'] : ['esri', 'osm', 'amap']).find(ok) || 'grid';
      },
      ensureBase() {
        const key = this.pickKey();
        if (key !== this.usedBase) this.setBase(key);
      },
      setBase(key) {
        const g = this.gm;
        if (!g) return;
        if (g.base) { g.map.removeLayer(g.base); g.base = null; }
        clearTimeout(this._tt);
        this.usedBase = key;
        g.stats = { ok: 0, err: 0 };
        if (key === 'grid') {
          g.base = new g.Graticule({ attribution: '离线经纬网' });
          if (navigator.onLine === false) this.notice = '当前离线，已使用离线经纬网';
        } else {
          const cfg = BASEMAPS[key];
          g.base = g.L.tileLayer(cfg.url, { attribution: cfg.attr, subdomains: cfg.subdomains || 'abc', maxZoom: 19, maxNativeZoom: cfg.maxZoom });
          g.base.on('tileload', () => { g.stats.ok++; });
          g.base.on('tileerror', () => { g.stats.err++; if (g.stats.ok === 0 && g.stats.err >= 4) this.fail(key); });
          this._tt = setTimeout(() => { if (g.stats.ok === 0 && g.stats.err > 0) this.fail(key); }, 7000);
        }
        g.base.addTo(g.map);
        if (g.base.bringToBack) g.base.bringToBack();
      },
      fail(key) {
        if (this.usedBase !== key) return;
        this._failed.add(key);
        const next = this.pickKey();
        this.notice = `底图「${short(key)}」加载失败，已改用「${short(next)}」（可在右上角切换）`;
        this.draw();
        this.fit();
      },
      toGcj(f) {
        const T = S.geo.wgs2gcj, P = p => T(p[0], p[1]);
        if (f.kind === 'point' || f.kind === 'badge' || f.kind === 'circle') { const [lat, lon] = T(f.lat, f.lon); return { ...f, lat, lon }; }
        if (f.kind === 'line' || f.kind === 'poly') return { ...f, pts: f.pts.map(P) };
        if (f.kind === 'bbox') { const a = T(f.box.min_lat, f.box.min_lon), b = T(f.box.max_lat, f.box.max_lon); return { ...f, box: { min_lat: a[0], min_lon: a[1], max_lat: b[0], max_lon: b[1] } }; }
        return f;
      },
      draw() {
        const g = this.gm;
        if (!g) return;
        this.ensureBase();
        const { L } = g;
        const feats = BASEMAPS[this.usedBase].gcj ? this.features.map(f => this.toGcj(f)) : this.features;
        g.layer.clearLayers();
        g.byStep = {};
        const reg = (layer, steps) => { (steps || []).forEach(s => { (g.byStep[s] = g.byStep[s] || []).push(layer); }); layer.on('click', () => this.$emit('pick', Math.min(...(steps || [0])))); return layer; };
        const badge = (lat, lon, text, steps, off) => {
          const o = off || [0, 0];
          return reg(L.marker([lat, lon], { icon: L.divIcon({ className: 'geo-badge', html: `<span style="transform:translate(calc(-50% + ${o[0]}px),calc(-50% + ${o[1]}px))">${u.esc(text)}</span>`, iconSize: [0, 0] }), interactive: true, keyboard: false }), steps).addTo(g.layer);
        };
        const arrow = (pts, color, steps) => {
          if (pts.length < 2) return;
          const i = Math.max(0, Math.min(pts.length - 2, Math.floor((pts.length - 1) * 0.86)));
          let a = pts[i], b = pts[i + 1];
          if (pts.length === 2) { a = pts[0]; b = pts[1]; }
          const pos = pts.length === 2 ? [a[0] + (b[0] - a[0]) * 0.86, a[1] + (b[1] - a[1]) * 0.86] : a;
          const ang = S.geo.screenAngle(a, b);
          reg(L.marker(pos, { icon: L.divIcon({ className: 'geo-arrow', html: `<svg width="24" height="24" viewBox="-12 -12 24 24" style="transform:rotate(${ang}deg)"><path d="M-8 -7 L8 0 L-8 7 L-3.5 0 Z" fill="${color}" stroke="#fff" stroke-width="1.3" stroke-linejoin="round"/></svg>`, iconSize: [24, 24], iconAnchor: [12, 12] }), interactive: false, keyboard: false }), steps).addTo(g.layer);
        };
        // 线上的标签沿法线方向上移，避免压住两端地名标签
        const lineBadge = (pts, text, steps) => {
          const n = pts.length, k = Math.floor((n - 1) / 2), a = pts[k], b = pts[Math.min(n - 1, k + 1)];
          const mid = n === 2 ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : a;
          const r = (S.geo.screenAngle(a, b) * Math.PI) / 180;
          let px = -Math.sin(r), py = Math.cos(r);
          if (py > 0) { px = -px; py = -py; }
          badge(mid[0], mid[1], text, steps, [Math.round(px * 15), Math.round(py * 15)]);
        };
        // 面 / 线先画，点与标签后画，保证点位在最上层
        const order = { poly: 0, bbox: 0, circle: 0, line: 1, point: 2, badge: 3 };
        [...feats].sort((a, b) => order[a.kind] - order[b.kind]).forEach(f => {
          if (f.kind === 'poly') {
            reg(L.polygon(f.pts, { color: SHAPE.poly, weight: 2.5, fillColor: SHAPE.poly, fillOpacity: 0.14 }), f.steps).addTo(g.layer);
          } else if (f.kind === 'bbox') {
            const col = SHAPE[f.role] || '#4361ee';
            const r = L.rectangle([[f.box.min_lat, f.box.min_lon], [f.box.max_lat, f.box.max_lon]], { color: col, weight: f.role === 'overlap' ? 2.5 : 2, fillColor: col, fillOpacity: f.role === 'overlap' ? 0.36 : 0.08, dashArray: f.role === 'bufferBox' ? '6 5' : null });
            if (f.label && f.role !== 'bufferBox') r.bindTooltip(f.label, { permanent: true, direction: 'center', className: 'geo-label' });
            reg(r, f.steps).addTo(g.layer);
          } else if (f.kind === 'circle') {
            reg(L.circle([f.lat, f.lon], { radius: f.r, color: SHAPE.buffer, weight: 2.5, fillColor: SHAPE.buffer, fillOpacity: 0.12 }), f.steps).addTo(g.layer);
            if (f.label) badge(f.lat + (f.r / 111320) * 1.0, f.lon, f.label, f.steps);
          } else if (f.kind === 'line') {
            const col = SHAPE[f.role] || '#4361ee';
            reg(L.polyline(f.pts, { color: col, weight: f.role === 'route' ? 3 : 3.5, opacity: 0.92, dashArray: f.dashed ? '6 6' : null, lineJoin: 'round' }), f.steps).addTo(g.layer);
            if (f.arrow) arrow(f.pts, col, f.steps);
            if (f.label) lineBadge(f.pts, f.label, f.steps);
          } else if (f.kind === 'point') {
            const r = ROLE[f.role] || ROLE.place;
            const m = L.circleMarker([f.lat, f.lon], { radius: f.role === 'vertex' ? 5 : 8, color: '#fff', weight: 2.2, fillColor: r.color, fillOpacity: 1 });
            const text = [f.label, f.sub && f.role !== 'vertex' ? f.sub : ''].filter(Boolean);
            if (f.label) m.bindTooltip(f.sub && f.role === 'place' ? `${u.esc(f.label)} <span style="opacity:.6;font-weight:400">· ${u.esc(f.sub)}</span>` : u.esc(f.label), { permanent: true, direction: 'top', offset: [0, -6], className: 'geo-label' });
            else if (text.length) m.bindTooltip(text.join(' · '), { direction: 'top' });
            reg(m, f.steps).addTo(g.layer);
          } else if (f.kind === 'badge') {
            badge(f.lat, f.lon, f.text, f.steps);
          }
        });
        this.applyFocus();
      },
      fit() {
        const g = this.gm;
        if (!g) return;
        g.map.invalidateSize();
        const b = S.geo.boundsOf(this.fitTo || this.features);
        if (!b) return;
        const bounds = g.L.latLngBounds(b[0], b[1]);
        if (bounds.getSouthWest().equals(bounds.getNorthEast())) g.map.setView(bounds.getCenter(), 12);
        else g.map.fitBounds(bounds, { padding: [48, 48], maxZoom: 15, animate: false });
      },
      applyFocus() {
        const g = this.gm;
        if (!g) return;
        Object.entries(g.byStep).forEach(([s, layers]) => {
          const on = Number(s) === this.focusStep;
          layers.forEach(l => {
            if (l.setStyle) { const base = l.options.__w || (l.options.__w = l.options.weight); l.setStyle({ weight: on ? base + 2.5 : base }); if (on && l.bringToFront) l.bringToFront(); }
          });
        });
        if (this.focusStep >= 0 && g.byStep[this.focusStep] && g.byStep[this.focusStep].length) {
          const grp = g.L.featureGroup(g.byStep[this.focusStep].filter(l => l.getBounds || l.getLatLng));
          try { const bd = grp.getBounds(); if (bd.isValid()) g.map.fitBounds(bd, { padding: [70, 70], maxZoom: 15, animate: true }); } catch (e) { /* ignore */ }
        }
      },
    },
  };
})(window.STA = window.STA || {});
