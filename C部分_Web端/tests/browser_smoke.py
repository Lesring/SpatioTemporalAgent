# -*- coding: utf-8 -*-
"""浏览器冒烟测试：静态服务前端 + Playwright 驱动各页面，收集控制台错误并截图。
用法：先启动后端（真实 B 或 dev/mock_backend.py），再  python tests/browser_smoke.py [输出目录]"""
import functools, http.server, json, os, socketserver, sys, threading, time, traceback
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOTS = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "tests", "shots")
API_BASE = os.environ.get("STA_API_BASE", "http://127.0.0.1:8000")
os.makedirs(SHOTS, exist_ok=True)
PORT = 5173


class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=ROOT, **k)

    def log_message(self, *a):
        pass


socketserver.ThreadingTCPServer.allow_reuse_address = True
srv = socketserver.ThreadingTCPServer(("127.0.0.1", PORT), H)
srv.daemon_threads = True
threading.Thread(target=srv.serve_forever, daemon=True).start()

errors, results = [], []


def step(name):
    def deco(fn):
        t0 = time.time()
        try:
            fn()
            results.append((name, True, "", time.time() - t0))
        except Exception as e:  # noqa: BLE001
            results.append((name, False, str(e).splitlines()[0][:200], time.time() - t0))
            traceback.print_exc(limit=1)
        return fn
    return deco


with sync_playwright() as p:
    try:
        br = p.chromium.launch()
    except Exception:
        br = p.chromium.launch(channel="msedge")
    ctx = br.new_context(viewport={"width": 1440, "height": 900}, locale="zh-CN")
    ctx.add_init_script(
        "if (window.top === window && (location.protocol === 'http:' || location.protocol === 'https:')) {"
        "localStorage.setItem('sta.settings', JSON.stringify({"
        f"baseUrl: {json.dumps(API_BASE)}, basemap: 'auto', basemapV: 2, "
        "parallelTools: false})); }"
    )
    page = ctx.new_page()
    page.set_default_timeout(20000)
    page.on("console", lambda m: errors.append((m.type, m.text[:300])) if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append(("pageerror", str(e)[:300])))
    page.on("dialog", lambda d: d.accept())
    page.on("requestfailed", lambda r: None if "tile" in r.url or "autonavi" in r.url or "cartocdn" in r.url else errors.append(("requestfailed", r.url[:120])))
    shot = lambda n: page.screenshot(path=os.path.join(SHOTS, n + ".png"))
    base = f"http://127.0.0.1:{PORT}/index.html"

    @step("加载首页并检测到服务在线")
    def _():
        page.goto(base + "#/ask")
        page.wait_for_selector(".app")
        page.wait_for_function("document.body.innerText.includes('服务在线')", timeout=20000)

    @step("问答与评测：三种工具模式切换并持久化")
    def _():
        page.goto(base + "#/ask")
        page.wait_for_selector(".composer")
        assert "active" in page.locator(".composer button:has-text('逐步串行')").get_attribute("class")
        page.click(".composer button:has-text('同轮串行')")
        assert page.evaluate("JSON.parse(localStorage.getItem('sta.settings')).toolMode") == "batch_serial"
        page.goto(base + "#/eval/run")
        page.wait_for_selector("button:has-text('同轮串行')")
        page.click("button:has-text('同轮串行')")
        assert page.evaluate("JSON.parse(localStorage.getItem('sta.settings')).toolMode") == "batch_serial"
        page.wait_for_selector("button:has-text('同轮并行')")
        page.click("button:has-text('同轮并行')")
        assert page.evaluate("JSON.parse(localStorage.getItem('sta.settings')).toolMode") == "batch_parallel"
        page.goto(base + "#/ask")

    @step("问答：三种模式轮次与轨迹分组")
    def _():
        query = "计算上海到北京的球面距离，并用公里表示。"
        page.goto(base + "#/ask")
        page.wait_for_selector(".composer")
        page.click(".composer button:has-text('逐步串行')")
        page.fill("textarea.textarea", query)
        page.click("button:has-text('运行 Agent')")
        page.wait_for_function("document.querySelector('.meta-row') && document.querySelector('.meta-row').innerText.includes('LLM 调用 4 次')", timeout=40000)
        page.wait_for_function("document.querySelectorAll('.step-card').length >= 5", timeout=10000)
        assert page.locator(".trace-round.serial").count() >= 3

        page.click(".composer button:has-text('同轮串行')")
        page.fill("textarea.textarea", query)
        page.click("button:has-text('运行 Agent')")
        page.wait_for_function("document.querySelector('.meta-row') && document.querySelector('.meta-row').innerText.includes('LLM 调用 3 次')", timeout=40000)
        page.wait_for_function("document.querySelectorAll('.step-card').length >= 5", timeout=10000)
        assert page.locator(".trace-round.serial .step-card").count() == 3
        assert page.locator(".trace-round.serial").count() == 2

        page.click(".composer button:has-text('同轮并行')")
        page.fill("textarea.textarea", query)
        page.click("button:has-text('运行 Agent')")
        page.wait_for_function("document.querySelector('.meta-row') && document.querySelector('.meta-row').innerText.includes('LLM 调用 3 次')", timeout=40000)
        page.wait_for_function("document.querySelectorAll('.step-card').length >= 5", timeout=10000)
        assert page.locator(".trace-round.parallel .step-card").count() == 2, "并行工具没有被放在同一轨迹框中"

    @step("问答：经验快路径 → 答案与执行轨迹明确标注")
    def _():
        page.goto(base + "#/ask")
        page.wait_for_selector(".composer")
        page.click(".composer button:text-is('开启')")
        page.fill("textarea.textarea", "计算上海到北京的距离")
        page.click("button:has-text('运行 Agent')")
        page.wait_for_function("document.querySelector('.meta-row') && document.querySelector('.meta-row').innerText.includes('经验快路径命中')", timeout=40000)
        page.wait_for_function("document.querySelector('.a-text') && document.querySelector('.a-text').innerText.includes('1067')", timeout=40000)
        page.wait_for_selector(".notice.blue:has-text('经验快路径命中')")
        page.wait_for_function("document.querySelectorAll('.step-card').length >= 5", timeout=15000)
        row = page.inner_text(".meta-row")
        assert "LLM 调用 0 次" in row, row
        page.wait_for_selector(".step-card:has-text('规则模板生成回答')", timeout=10000)
        page.wait_for_selector(".step-card:has-text('经验模板 · 未调用 LLM')", timeout=10000)
        assert page.locator(".step-card:has-text('LLM 第 0 次')").count() == 0, "经验快路径不应显示 LLM 第 0 次"
        shot("00_ask_experience")
        page.click(".composer button:text-is('跟随服务端')")
        assert page.evaluate("JSON.parse(localStorage.getItem('sta.settings')).experienceMode") == "auto"

    @step("问答：多轮会话中未调用算子 → 轨迹与答案卡片标注上下文复用")
    def _():
        page.goto(base + "#/ask")
        page.wait_for_selector(".composer")
        page.check(".composer input[type=checkbox]")
        q = "你好，你能做什么？"
        page.fill("textarea.textarea", q)
        page.click("button:has-text('运行 Agent')")
        page.wait_for_function("document.querySelector('.meta-row') && document.querySelector('.meta-row').innerText.includes('1 轮')", timeout=40000)
        page.wait_for_selector(".meta-row:has-text('未调用算子 · LLM 直接回答')", timeout=10000)
        page.fill("textarea.textarea", q)
        page.click("button:has-text('运行 Agent')")
        page.wait_for_function("document.querySelector('.meta-row') && document.querySelector('.meta-row').innerText.includes('2 轮')", timeout=40000)
        page.wait_for_selector(".meta-row:has-text('可能复用会话上下文')", timeout=10000)
        page.wait_for_function("document.querySelectorAll('.step-card').length === 2", timeout=15000)
        page.wait_for_selector("text=检测到会话上下文", timeout=10000)
        assert page.locator(".step-card:has-text('LLM 第 1 次')").count() == 1, "无算子直答应保留 LLM 第 1 次标记"
        assert page.locator(".hsess-h:has-text('当前会话')").count() >= 1, "历史未标出当前会话"
        assert page.locator(".hsess:has(.hsess-h:has-text('当前会话')) .hist-item").count() == 2, "当前会话应聚合两轮问答"
        assert page.locator(".hist-item .hturn").count() >= 2, "多轮问答应显示 #1/#2 轮次"
        shot("00_ask_no_tools")
        page.click(".composer button:text-is('新会话')")
        page.uncheck(".composer input[type=checkbox]")

    @step("问答：历史按会话分组，可继续已有会话")
    def _():
        page.goto(base + "#/ask")
        page.wait_for_selector(".composer")
        page.wait_for_selector(".hsess-h button:has-text('继续')", timeout=15000)
        assert page.locator(".hsess-h:has-text('会话')").count() >= 1
        page.locator(".hsess-h button:has-text('继续')").first.click()
        page.wait_for_function("JSON.parse(localStorage.getItem('sta.settings')).sessionEnabled === true")
        assert page.evaluate("String(window.STA.store.state.ask.sessionId || '').startsWith('sess-')"), "继续会话后应恢复 session_id"
        page.wait_for_selector(".hsess-h:has-text('当前会话')", timeout=10000)
        page.click(".composer button:text-is('新会话')")
        page.uncheck(".composer input[type=checkbox]")

    @step("问答：会话上下文无算子直答 → 可视化沿用上一轮结果")
    def _():
        page.goto(base + "#/ask")
        page.wait_for_selector(".composer")
        page.check(".composer input[type=checkbox]")
        page.fill("textarea.textarea", "计算上海到北京的距离")
        page.click("button:has-text('运行 Agent')")
        page.wait_for_function("document.querySelector('.meta-row') && document.querySelector('.meta-row').innerText.includes('1 轮')", timeout=40000)
        page.wait_for_function("document.querySelectorAll('.step-card').length >= 5", timeout=15000)
        page.wait_for_selector(".leaflet-interactive", timeout=15000)
        page.fill("textarea.textarea", "请总结一下上一轮的结果")
        page.click("button:has-text('运行 Agent')")
        page.wait_for_function("document.querySelector('.meta-row') && document.querySelector('.meta-row').innerText.includes('2 轮')", timeout=40000)
        page.wait_for_selector(".meta-row:has-text('未调用算子 · LLM 直接回答')", timeout=10000)
        page.wait_for_selector(".notice.blue:has-text('沿用会话第 1 轮')", timeout=10000)
        page.wait_for_function("document.querySelectorAll('.leaflet-interactive').length >= 2", timeout=15000)
        assert page.locator(".notice.amber:has-text('本次未调用任何算子')").count() >= 1
        shot("00_ask_fallback_viz")
        page.click(".composer button:text-is('新会话')")
        page.uncheck(".composer input[type=checkbox]")

    @step("问答：距离任务 → 回答 / 地图 / 轨迹")
    def _():
        page.fill("textarea.textarea", "计算上海到北京的球面距离，并用公里表示。")
        page.click("button:has-text('运行 Agent')")
        page.wait_for_selector(".a-text", timeout=40000)
        txt = page.inner_text(".a-text")
        assert "1067" in txt or "1,067" in txt, "回答中没有距离: " + txt[:80]
        page.wait_for_function("document.querySelectorAll('.step-card').length >= 4", timeout=15000)
        page.wait_for_selector(".leaflet-container")
        page.wait_for_function("document.querySelectorAll('.leaflet-interactive').length >= 2", timeout=10000)
        page.wait_for_timeout(1800)
        shot("01_ask_distance")

    @step("问答：时区换算 → 时间可视化")
    def _():
        page.click(".chip:has-text('时区换算')")
        page.click("button:has-text('运行 Agent')")
        page.wait_for_function("document.querySelector('.a-text') && document.querySelector('.a-text').innerText.includes('01:00')", timeout=40000)
        page.wait_for_selector(".time-card", timeout=10000)
        shot("02_ask_time")

    @step("评测：运行默认测试集 → 自动跳转看板")
    def _():
        page.goto(base + "#/eval/run")
        page.wait_for_selector("button:has-text('开始评测')")
        page.click("button:has-text('开始评测')")
        page.wait_for_selector(".kpis", timeout=150000)
        page.wait_for_timeout(600)
        shot("03_eval_dashboard")
        assert page.locator(".kpi").count() == 5

    @step("评测：逐条结果与抽屉详情")
    def _():
        page.goto(base + "#/eval/run")
        page.wait_for_selector(".card")
        assert page.locator("text=后端响应未提供 meta.tool_mode").count() == 0, "守卫用例不应触发缺失 tool_mode 警告"
        page.goto(base + "#/eval/cases")
        page.wait_for_selector("tr.click")
        labels = page.locator(".tbl .chain-row .chain-label").all_inner_texts()
        assert "期望" in labels and "实际" in labels, f"逐条结果未分开显示期望/实际调用链：{labels[:6]}"
        page.click("tr.click >> nth=0")
        page.wait_for_selector(".drawer")
        page.wait_for_selector(".drawer .leaflet-container")
        drawer_labels = page.locator(".drawer .chain-row .chain-label").all_inner_texts()
        assert "期望" in drawer_labels and "实际" in drawer_labels, "抽屉未分开显示期望/实际调用链"
        page.wait_for_timeout(500)
        shot("04_case_drawer")
        before = page.inner_text(".drawer-h code")
        page.keyboard.press("ArrowRight")
        page.wait_for_function("document.querySelector('.drawer-h code').innerText !== %r" % before)
        page.keyboard.press("Escape")
        exec_filter = "select[title='按后端原始执行状态筛选']"
        page.wait_for_selector(exec_filter)
        opts = page.locator(exec_filter + " option").all_inner_texts()
        assert any("失败或异常" in x for x in opts), f"逐条结果缺少执行状态筛选：{opts}"
        page.select_option(exec_filter, "failed")
        page.wait_for_timeout(200)
        assert page.locator(".tbl tbody tr").count() >= 1, "按失败或异常筛选后没有结果"

    @step("评测：失败分析 / 对比 / 报告 / 测试集")
    def _():
        page.goto(base + "#/eval/failures"); page.wait_for_selector(".checklist, .hist-item, .empty"); shot("05_failures")
        body = page.inner_text("body")
        assert "可直接写入报告" not in body, "失败分析页仍出现面向报告写作的提示语"
        assert "模型跑通情况" not in body, "失败分析页仍使用不正式的执行情况表述"
        page.goto(base + "#/eval/report"); page.wait_for_selector("iframe.rep-frame"); page.wait_for_selector(".charts-grid svg"); shot("06_report")
        page.goto(base + "#/eval/compare"); page.wait_for_selector(".tbl"); shot("07_compare")
        page.goto(base + "#/eval/testset"); page.wait_for_selector(".tbl tbody tr"); shot("08_testset")
        n = page.locator(".tbl tbody tr").count()
        assert n >= 40, f"测试集行数 {n}"

    @step("知识库：覆盖矩阵 / 检索实验")
    def _():
        page.goto(base + "#/kb"); page.wait_for_selector(".tbl tbody tr"); shot("09_kb")
        page.click(".seg button:has-text('检索实验')")
        page.fill(".card input.input", "边界框A和边界框B是否重叠？")
        page.click(".card button.primary:has-text('检索')")
        page.wait_for_selector(".kbhit")
        assert "边界框重叠判断" in page.locator(".kbhit").first.inner_text()
        shot("10_kb_retrieval")

    @step("算子目录")
    def _():
        page.goto(base + "#/ops"); page.wait_for_selector(".op-card"); shot("11_ops")
        assert page.locator(".op-card").count() == 16, "算子卡片数 %d" % page.locator(".op-card").count()

    @step("服务与联调：接口自检")
    def _():
        page.goto(base + "#/service")
        page.click("button:has-text('接口自检')")
        page.wait_for_function("document.querySelectorAll('.checklist .ci .st.ok').length >= 8", timeout=40000)
        shot("12_service")

    @step("测试集：新增 / 导入 / 恢复")
    def _():
        page.goto(base + "#/eval/testset")
        page.wait_for_selector(".tbl tbody tr")
        n0 = page.locator(".tbl tbody tr").count()
        page.click("button:has-text('新增用例')")
        page.wait_for_selector(".modal")
        page.locator(".modal textarea.textarea").first.fill("计算北京到成都的方位角")
        page.fill(".modal input[placeholder='resolve_place, haversine_distance']", "resolve_place, bearing")
        page.click(".modal button.primary:has-text('保存')")
        page.wait_for_function("document.querySelectorAll('.tbl tbody tr').length === %d" % (n0 + 1))
        page.click("button:has-text('导入')")
        page.wait_for_selector(".modal")
        page.locator(".modal textarea.textarea").first.fill("x1 | 计算上海到杭州的距离 | resolve_place, haversine_distance")
        page.click(".modal button.primary:has-text('导入')")
        page.wait_for_function("document.querySelectorAll('.tbl tbody tr').length === %d" % (n0 + 2))
        shot("16_testset_edit")
        page.click("button:has-text('恢复内置测试集')")
        page.wait_for_function("document.querySelectorAll('.tbl tbody tr').length === %d" % n0)

    @step("测试集：删除全部后保持空集并可恢复")
    def _():
        page.goto(base + "#/eval/testset")
        page.wait_for_selector("button:has-text('删除全部用例')")
        page.click("button:has-text('删除全部用例')")
        page.wait_for_function("window.STA.store.state.testset.length === 0")
        assert page.evaluate("JSON.parse(localStorage.getItem('sta.testset'))") == []
        assert page.locator("button:has-text('删除全部用例')").is_disabled()
        page.reload()
        page.wait_for_function("window.STA.store.state.testset.length === 0")
        assert page.locator("text=测试集为空").count() > 0
        page.click("button:has-text('恢复内置测试集')")
        page.wait_for_function("window.STA.store.state.testset.length >= 40")

    @step("知识库：自定义计划缺口起草 / 新增 / 删除")
    def _():
        page.goto(base + "#/kb")
        page.wait_for_selector(".tbl tbody tr")
        page.click(".seg button:has-text('计划清单')")
        page.locator(".card textarea.textarea").first.fill("浏览器冒烟计划 | browser-smoke")
        page.click(".seg button:has-text('覆盖矩阵')")
        page.click("button:has-text('起草') >> nth=0")
        page.wait_for_selector(".modal")
        assert page.locator(".modal input.input").first.input_value().strip() != ""
        page.keyboard.press("Escape")
        page.wait_for_selector(".modal", state="detached")
        page.click(".seg button:has-text('计划清单')")
        page.locator(".card textarea.textarea").first.fill("")
        page.click(".seg button:has-text('知识条目')")
        page.click("button:has-text('新增条目')")
        page.fill(".modal input[placeholder^='例如']", "测试条目")
        page.locator(".modal textarea").first.fill("用于测试：公式 haversine，参数 lat lon，单位 米，示例：略。")
        page.click(".modal button.primary:has-text('保存')")
        page.wait_for_function("document.body.innerText.includes('测试条目')")
        page.click(".card:has-text('测试条目') button[title='删除']")
        page.wait_for_function("!document.body.innerText.includes('测试条目')")

    @step("算子目录：试一试 → 跳转问答并填入示例")
    def _():
        page.goto(base + "#/ops")
        page.wait_for_selector(".op-card")
        page.click(".op-card button:has-text('试一试') >> nth=0")
        page.wait_for_selector("textarea.textarea")
        assert page.input_value("textarea.textarea").strip() != ""

    @step("评测：第二次运行（仅时间类）+ 对比实验")
    def _():
        page.goto(base + "#/eval/run")
        page.wait_for_selector("button:has-text('开始评测')")
        page.click(".chip:has-text('仅 时间')")
        page.fill("input[placeholder^='评测']", "仅时间类 · 第二次")
        page.click("button:has-text('开始评测')")
        page.wait_for_selector(".kpis", timeout=120000)
        page.goto(base + "#/eval/compare")
        page.wait_for_selector(".tbl tbody tr")
        boxes = page.locator(".tbl input[type=checkbox]")
        assert boxes.count() >= 2
        boxes.nth(0).check()
        boxes.nth(1).check()
        page.wait_for_selector(".matrix")
        page.wait_for_selector(".chart-box svg.chart")
        shot("17_compare")

    @step("评测：运行中途中止 → 保留已完成结果")
    def _():
        page.goto(base + "#/eval/run")
        page.wait_for_selector("button:has-text('开始评测')")
        page.click(".chip:has-text('全部')")
        page.click("button:has-text('开始评测')")
        page.wait_for_selector("button:has-text('中止评测')")
        page.wait_for_function("(() => { const s=[...document.querySelectorAll('.stat')].find(e=>e.innerText.includes('已完成')); return s && parseInt(s.querySelector('.sv').innerText) >= 8; })()", timeout=40000)
        page.click("button:has-text('中止评测')")
        page.wait_for_selector("button:has-text('开始评测')")
        page.goto(base + "#/eval/dashboard")
        page.wait_for_selector(".runbar .tag:has-text('已中止')")

    @step("刷新页面后评测记录仍在（IndexedDB）")
    def _():
        page.reload()
        page.goto(base + "#/eval/compare")
        page.wait_for_function("document.querySelectorAll('.tbl tbody tr').length >= 3", timeout=15000)

    @step("报告导出：HTML 下载 + 图表 PNG")
    def _():
        page.goto(base + "#/eval/report")
        page.wait_for_selector("iframe.rep-frame")
        with page.expect_download() as d:
            page.click("button:has-text('下载 HTML 报告')")
        html = open(d.value.path(), encoding="utf-8").read()
        assert "评测报告" in html and "模拟" in html and "NaN" not in html
        page.wait_for_selector(".card.soft svg.chart")
        with page.expect_download() as d2:
            page.click(".card.soft button:has-text('PNG') >> nth=0")
        assert os.path.getsize(d2.value.path()) > 2000

    @step("服务：完整自检（含真实问答）")
    def _():
        page.goto(base + "#/service")
        page.click("button:has-text('完整自检')")
        page.wait_for_function("document.querySelectorAll('.checklist .ci .st.ok').length >= 10", timeout=60000)

    @step("B 服务离线时的提示与恢复")
    def _():
        page.goto(base + "#/service")
        page.fill(".input.mono >> nth=0", "http://127.0.0.1:9")
        page.click("button:has-text('应用并检测')")
        page.wait_for_function("document.querySelector('.side-foot .conn').innerText.includes('服务未连接')")
        page.goto(base + "#/ask")
        page.wait_for_selector("text=后端服务未连接")
        shot("18_offline")
        page.goto(base + "#/service")
        page.fill(".input.mono >> nth=0", API_BASE)
        page.click("button:has-text('应用并检测')")
        page.wait_for_function("document.querySelector('.side-foot .conn').innerText.includes('服务在线')")

    @step("帮助页 / 深色主题 / 移动端")
    def _():
        page.goto(base + "#/help"); page.wait_for_selector(".checklist .ci"); shot("13_help")
        page.goto(base + "#/ask"); page.click(".side-foot button:has-text('主题')"); page.click(".side-foot button:has-text('主题')")
        page.wait_for_function("document.documentElement.dataset.theme === 'dark'")
        page.wait_for_selector(".a-text"); page.wait_for_timeout(800); shot("14_dark")
        page.set_viewport_size({"width": 390, "height": 844}); page.wait_for_timeout(500); shot("15_mobile")

    def ask_on_file_page(q, block=None, tiles=None):
        # 每次用全新上下文：否则页面会恢复上一次问答的历史结果，干扰底图判断
        c = br.new_context(viewport={"width": 1440, "height": 900}, locale="zh-CN")
        pg = c.new_page()
        pg.on("pageerror", lambda e: errors.append(("file.pageerror", str(e)[:200])))
        # file:// 页面没有服务器注入的默认配置，把本次测试使用的后端地址写入本地设置，
        # 让 file:// 用例也使用 STA_API_BASE（例如模拟后端 8010）。
        pg.add_init_script(
            "try { const k='sta.settings'; const v=JSON.parse(localStorage.getItem(k)||'{}');"
            " v.baseUrl=%s; localStorage.setItem(k, JSON.stringify(v)); } catch (e) {}"
            % json.dumps(API_BASE)
        )
        if tiles is not None:
            pg.on("response", lambda r: tiles.append((r.url.split("/")[2], r.status)) if r.request.resource_type == "image" and "{" not in r.url else None)
        if block:
            pg.route(block, lambda r: r.abort())
        pg.goto("file:///" + ROOT.replace("\\", "/") + "/index.html#/ask", wait_until="domcontentloaded")
        pg.wait_for_function("document.body.innerText.includes('服务在线')", timeout=20000)
        pg.fill("textarea.textarea", q)
        pg.click("button:has-text('运行 Agent')")
        pg.wait_for_selector(".leaflet-container", timeout=40000)
        return c, pg

    @step("file:// 双击打开：国内任务用高德底图，不走 OSM")
    def _():
        tiles = []
        c, pg = ask_on_file_page("以武汉大学为圆心做半径 2 公里的缓冲区，并判断东湖是否在这个范围内。", tiles=tiles)
        pg.wait_for_function("document.querySelectorAll('.leaflet-tile-loaded').length >= 4", timeout=20000)
        pg.wait_for_timeout(1500)
        hosts = {h for h, s in tiles}
        assert any("autonavi" in h for h in hosts), hosts
        assert not any("openstreetmap" in h for h in hosts), hosts
        assert all(s == 200 for h, s in tiles if "autonavi" in h)
        pg.screenshot(path=os.path.join(SHOTS, "19_file_amap.png"))
        c.close()

    @step("file:// 境外任务自动用 Esri；高德被拦截时自动降级")
    def _():
        tiles = []
        c, pg = ask_on_file_page("纽约到伦敦的距离是多少？再告诉我从纽约看伦敦的方位角。", tiles=tiles)
        pg.wait_for_function("document.querySelectorAll('.leaflet-tile-loaded').length >= 2", timeout=20000)
        hosts = {h for h, s in tiles}
        assert any("arcgisonline" in h for h in hosts) and not any("autonavi" in h or "openstreetmap" in h for h in hosts), hosts
        pg.screenshot(path=os.path.join(SHOTS, "20_file_esri.png"))
        c.close()
        c, pg = ask_on_file_page("计算上海到北京的球面距离，并用公里表示。", block="**/*autonavi.com/**")
        pg.wait_for_selector(".geo-note .tag:has-text('已改用')", timeout=30000)
        pg.wait_for_function("document.querySelectorAll('.leaflet-tile-loaded').length >= 2", timeout=20000)
        pg.screenshot(path=os.path.join(SHOTS, "21_fallback.png"))
        c.close()

    br.close()

srv.shutdown()
print("\n===== 结果 =====")
for n, ok, msg, dt in results:
    print(("PASS " if ok else "FAIL ") + f"{n} ({dt:.1f}s) {msg}")
print(f"\n控制台/页面错误 {len(errors)} 条：")
seen = set()
for t, m in errors:
    if (t, m) not in seen:
        seen.add((t, m)); print(f"  [{t}] {m}")
sys.exit(0 if all(r[1] for r in results) else 1)
