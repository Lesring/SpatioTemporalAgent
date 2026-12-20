/* 应用入口：导航、页面路由、全局组件注册与挂载。
 *
 * 【自主实现】
 * 页面切换、组件注册、状态初始化和界面布局。
 *
 * 【第三方依赖】
 * Vue 3（vendor/vue/vue.global.prod.js）。
 */
(function (S) {
  'use strict';
  const { createApp } = Vue;

  const NAV = [
    { group: '工作台', items: [['ask', '智能问答', 'chat'], ['eval', '批量评测', 'chart']] },
    { group: '资源', items: [['kb', '知识库', 'book'], ['ops', '算子目录', 'tool']] },
    { group: '系统', items: [['service', '服务与联调', 'server'], ['help', '使用帮助', 'help']] },
  ];
  const TITLES = { ask: '智能问答', eval: '批量评测', kb: '知识库', ops: '算子目录', service: '服务与联调', help: '使用帮助' };
  const STATUS = { online: ['服务在线', 'online'], offline: ['服务未连接', 'offline'], starting: ['服务启动中', 'starting'], unknown: ['尚未检测', ''] };

  const App = {
    computed: {
      st() { return S.store.state; },
      page() { return this.st.ui.page; },
      comp() { return 'page-' + this.page; },
      nav() { return NAV; },
      conn() { return this.st.conn; },
      stat() { return STATUS[this.conn.checking ? 'unknown' : this.conn.status] || STATUS.unknown; },
      mock() { return !!this.conn.health && S.model.isMock(this.conn.health.model); },
      themeIcon() { return document.documentElement.dataset.theme === 'dark' ? 'moon' : 'sun'; },
    },
    watch: { page: { immediate: true, handler(p) { document.title = `${TITLES[p] || ''} · 时空地理计算智能体`; window.scrollTo(0, 0); } } },
    methods: {
      go(p) { S.store.go(p); },
      badge(key) {
        if (key === 'eval') return this.st.evalState.running ? 'run' : S.store.runs.value.length || '';
        if (key === 'kb') { const c = S.store.kbCoverage.value; return `${c.coveredCount}/${c.total}`; }
        if (key === 'ops') return S.store.opNames.value.length || '';
        return '';
      },
      cycleTheme() {
        const order = ['auto', 'light', 'dark'], s = this.st.settings;
        s.theme = order[(order.indexOf(s.theme) + 1) % 3];
        S.store.toast('主题：' + { auto: '跟随系统', light: '浅色', dark: '深色' }[s.theme], 'info', 1500);
      },
      recheck() { S.store.checkHealth(); },
    },
    template: `
      <div class="app">
        <div class="side-mask" v-if="st.ui.sideOpen" @click="st.ui.sideOpen = false"></div>
        <aside class="side" :class="{open: st.ui.sideOpen}">
          <div class="brand"><div class="logo"><ui-icon name="logo" :size="22"/></div><div><b>时空计算智能体</b><small>Web 控制台与评测</small></div></div>
          <template v-for="g in nav" :key="g.group"><div class="nav-group">{{ g.group }}</div>
            <button class="nav-item" v-for="it in g.items" :key="it[0]" :class="{active: page === it[0]}" @click="go(it[0])"><ui-icon :name="it[2]" :size="17"/>{{ it[1] }}<span class="count" v-if="badge(it[0]) === 'run'"><span class="spin" style="width:10px;height:10px"></span></span><span class="count" v-else-if="badge(it[0]) !== ''">{{ badge(it[0]) }}</span></button></template>
          <div class="side-foot">
            <div class="notice mock small" v-if="mock" style="padding:8px 10px;font-size:11.5px"><ui-icon name="alert" :size="13"/>规则模拟模式：结果仅用于功能演示</div>
            <button class="conn" @click="page === 'service' ? recheck() : go('service')" :title="conn.error || '点击查看 / 重新检测'"><span class="dot" :class="stat[1]"></span><div class="grow"><b>{{ stat[0] }}</b><span class="ellipsis">{{ st.settings.baseUrl }}</span></div></button>
            <div class="row between"><button class="btn ghost sm" @click="cycleTheme" title="切换主题（自动 / 浅色 / 深色）"><ui-icon :name="themeIcon" :size="14"/>主题</button><span class="tiny faint">schema 1.0</span></div>
          </div>
        </aside>
        <main class="main">
          <div class="mtop"><button class="btn icon" @click="st.ui.sideOpen = true" aria-label="菜单"><ui-icon name="menu" :size="18"/></button><b class="grow">{{ $options.titles[page] }}</b><span class="dot" :class="stat[1]"></span></div>
          <div class="notice red" v-if="!st.persist.ok" style="margin:0 auto 14px;max-width:1440px"><ui-icon name="alert" :size="15"/><div class="small">{{ st.persist.msg }}</div></div>
          <component :is="comp" :key="page"/>
        </main>
        <div class="toasts"><div class="toast" v-for="t in st.toasts" :key="t.id" :class="t.type"><ui-icon :name="t.type === 'error' ? 'xCircle' : t.type === 'ok' ? 'checkCircle' : t.type === 'warn' ? 'alert' : 'info'" :size="16"/><div class="pre">{{ t.msg }}</div></div></div>
      </div>`,
    titles: TITLES,
  };

  window.addEventListener('beforeunload', e => { if (S.store.state.evalState.running) { e.preventDefault(); e.returnValue = ''; } });

  const app = createApp(App);
  Object.entries(S.comps).forEach(([n, c]) => app.component(n, c));
  Object.entries(S.pages).forEach(([n, c]) => app.component('page-' + n, c));
  app.config.errorHandler = (err, vm, info) => { console.error('[UI error]', info, err); S.store.toast('界面出错：' + ((err && err.message) || err), 'error', 6000); };
  app.mount('#app');
  S.store.init();
})(window.STA = window.STA || {});
