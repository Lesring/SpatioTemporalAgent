(function (S) {
  'use strict';
  const u = S.util;
  const C = (S.comps = S.comps || {});

  C['ui-icon'] = {
    props: { name: String, size: { type: Number, default: 16 } },
    computed: { html() { return S.icons[this.name] || ''; } },
    template: `<svg class="ico" :width="size" :height="size" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="html"></svg>`,
  };

  C['ui-json'] = {
    props: { value: null, max: { type: Number, default: 340 } },
    computed: { html() { return u.jsonHtml(this.value === undefined ? 'undefined' : this.value); } },
    template: `<pre class="json" :style="{maxHeight: max + 'px'}" v-html="html"></pre>`,
  };

  C['ui-chart'] = {
    props: { svg: String },
    template: `<div class="chart-box" v-html="svg"></div>`,
  };

  C['ui-info'] = {
    props: { text: String },
    template: `<span class="info-dot" :title="text" tabindex="0">i</span>`,
  };

  C['ui-empty'] = {
    props: { icon: { type: String, default: 'layers' }, title: String, desc: String },
    template: `<div class="empty"><div class="big"><ui-icon :name="icon" :size="26"/></div><b v-if="title">{{ title }}</b><div v-if="desc" class="small">{{ desc }}</div><div class="mt-2"><slot/></div></div>`,
  };

  C['ui-modal'] = {
    props: { open: Boolean, title: String, width: { type: String, default: '760px' } },
    emits: ['close'],
    watch: {
      open(v) {
        document.body.style.overflow = v ? 'hidden' : '';
        if (v) this.$nextTick(() => { const el = this.$refs.box && this.$refs.box.querySelector('input,textarea,select'); if (el) el.focus(); });
      },
    },
    mounted() { this._esc = e => { if (e.key === 'Escape' && this.open) this.$emit('close'); }; window.addEventListener('keydown', this._esc); },
    beforeUnmount() { window.removeEventListener('keydown', this._esc); document.body.style.overflow = ''; },
    template: `
      <teleport to="body"><div v-if="open" class="modal-mask" @mousedown.self="$emit('close')">
        <div class="modal" ref="box" role="dialog" aria-modal="true" :style="{width: width}">
          <div class="modal-h"><b>{{ title }}</b><button class="btn ghost icon" @click="$emit('close')" aria-label="关闭"><ui-icon name="x"/></button></div>
          <div class="modal-b"><slot/></div>
          <div class="modal-f" v-if="$slots.footer"><slot name="footer"/></div>
        </div></div></teleport>`,
  };

  C['ui-drawer'] = {
    props: { open: Boolean, title: String },
    emits: ['close'],
    watch: { open(v) { document.body.style.overflow = v ? 'hidden' : ''; } },
    mounted() { this._esc = e => { if (e.key === 'Escape' && this.open) this.$emit('close'); }; window.addEventListener('keydown', this._esc); },
    beforeUnmount() { window.removeEventListener('keydown', this._esc); document.body.style.overflow = ''; },
    template: `
      <teleport to="body"><template v-if="open"><div class="drawer-mask" @click="$emit('close')"></div>
        <aside class="drawer" role="dialog" aria-modal="true">
          <div class="drawer-h"><div class="grow"><slot name="title"><b>{{ title }}</b></slot></div><slot name="actions"/><button class="btn ghost icon" @click="$emit('close')" aria-label="关闭"><ui-icon name="x"/></button></div>
          <div class="drawer-b"><slot/></div>
        </aside></template></teleport>`,
  };

  // 期望调用链 vs 实际调用链（✓ 命中 / 虚线=漏选 / 黄色=多余）
  C['ui-chain'] = {
    props: { called: { type: Array, default: () => [] }, expect: { type: Array, default: null }, missing: { type: Array, default: () => [] }, extra: { type: Array, default: () => [] }, bad: { type: Array, default: () => [] } },
    computed: {
      hasExpect() { return Array.isArray(this.expect); },
      expectedItems() {
        const missingNames = new Set(this.missing.map(g => g.join('|')));
        return (this.expect || []).map((g, i) => {
          const name = Array.isArray(g) ? g.join('|') : String(g);
          return { k: 'e' + i, name, cls: missingNames.has(name) ? 'miss' : 'ok' };
        });
      },
      actualItems() {
        const expected = new Set((this.expect || []).flat());
        return this.called.map((c, i) => ({
          k: 'c' + i, name: c,
          cls: this.bad.includes(i) ? 'bad' : this.extra.includes(c) ? 'extra' : expected.has(c) ? 'ok' : '',
        }));
      },
      items() {
        const exp = new Set((this.expect || []).flat());
        const out = this.called.map((c, i) => ({ k: 'c' + i, name: c, cls: this.bad.includes(i) ? 'bad' : this.extra.includes(c) ? 'extra' : exp.has(c) ? 'ok' : '' }));
        this.missing.forEach((g, i) => out.push({ k: 'm' + i, name: g.join('|'), cls: 'miss' }));
        return out;
      },
    },
    template: `<div v-if="hasExpect" class="chain-rows">
      <div class="chain-row"><span class="chain-label">期望</span><div class="chain"><template v-for="(it, i) in expectedItems" :key="it.k"><span v-if="i" class="arr">→</span><span class="op" :class="it.cls" :title="it.cls==='miss' ? '期望但未调用' : ''">{{ it.name }}</span></template><span v-if="!expectedItems.length" class="faint small">（无期望算子）</span></div></div>
      <div class="chain-row"><span class="chain-label">实际</span><div class="chain"><template v-for="(it, i) in actualItems" :key="it.k"><span v-if="i" class="arr">→</span><span class="op" :class="it.cls" :title="it.cls==='extra' ? '多余调用' : ''">{{ it.name }}</span></template><span v-if="!actualItems.length" class="faint small">（未调用算子）</span></div></div>
    </div><div v-else class="chain"><template v-for="(it, i) in items" :key="it.k"><span v-if="i" class="arr">→</span><span class="op" :class="it.cls" :title="it.cls==='miss' ? '期望但未调用' : it.cls==='extra' ? '多余调用' : ''">{{ it.name }}</span></template><span v-if="!items.length" class="faint small">（未调用算子）</span></div>`,
  };

  // 通用：把任意值转成简短文本，用于参数 chip
  C['ui-arg'] = {
    props: { k: String, v: null },
    computed: {
      text() {
        const v = this.v;
        const s = typeof v === 'string' ? v : JSON.stringify(v);
        return u.truncate(s, 46);
      },
    },
    template: `<span class="argchip" :title="typeof v === 'string' ? v : JSON.stringify(v)"><b>{{ k }}</b>={{ text }}</span>`,
  };
})(window.STA = window.STA || {});
