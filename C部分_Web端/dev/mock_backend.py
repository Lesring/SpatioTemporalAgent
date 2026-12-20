#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""C 层联调用「模拟后端」（无需 LLM Key）。

做什么：
  默认复用仓库根目录的 spatio_temporal_agent（FastAPI / TaskExecutor / 算子 / 知识库），
  只把「大模型」换成一个按规则规划工具调用的 RuleLLM。因此 /health、/v1/operators、
  /v1/knowledge、/v1/ask、/v1/ask/batch 可用于联调；问答端点支持
  X-Agent-Tool-Mode 的三种调度模式。响应保持 schema 1.0，前端可以预演页面。

注意：
  * 这是开发/演示辅助工具，**不代表真实 Agent 的能力**；写进评测报告的数据请务必来自真实 B 服务。
  * 模型名固定带 "mock" 前缀，前端会据此在报告里打出醒目的「模拟数据」警示。

用法（在 program 目录或任意目录）：
  python C部分_Web端\\dev\\mock_backend.py                      # 127.0.0.1:8000
  python C部分_Web端\\dev\\mock_backend.py --port 8001 --name mock-B --flaky 0.15
  --flaky 0.25   让 25% 的问题按固定随机种子出现典型错漏（漏调算子/参数错误/限流异常/空回答/重复解析/幻觉回答）
                 同一 seed + 同一问题结果固定，便于对比实验与回归。
"""
from __future__ import annotations

import argparse
import json
import math
import random
import re
import sys
import time
from pathlib import Path
from typing import Any, Callable, Optional

HERE = Path(__file__).resolve().parent
DEFAULT_B_ROOT = HERE.parents[1]

NUM = r"-?\d+(?:\.\d+)?"
TS = r"\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)?"
NAME = r"[\u4e00-\u9fffA-Za-z][\u4e00-\u9fffA-Za-z ]{0,22}?"
PREFIXES = ("请问", "请帮我", "帮我", "请", "计算", "求", "查询", "测量", "估算", "告诉我", "从", "判断", "找出")
TZ = {
    "北京": "Asia/Shanghai", "上海": "Asia/Shanghai", "东京": "Asia/Tokyo", "伦敦": "Europe/London",
    "纽约": "America/New_York", "巴黎": "Europe/Paris", "洛杉矶": "America/Los_Angeles", "UTC": "UTC",
}
DIRS = {"正东": 90, "东": 90, "正南": 180, "南": 180, "正西": 270, "西": 270, "正北": 0, "北": 0,
        "东北": 45, "东南": 135, "西南": 225, "西北": 315}


def _clean(name: str) -> str:
    name = name.strip(" ，,。？?的")
    changed = True
    while changed:
        changed = False
        for p in PREFIXES:
            if name.startswith(p) and len(name) > len(p):
                name = name[len(p):].strip()
                changed = True
    return name


def _call(name: str, **args: Any) -> tuple[str, dict]:
    return name, args


def _ok(r: dict) -> bool:
    return bool(r.get("success", True))


def _first_fail(results: list[dict]) -> Optional[dict]:
    return next((r for r in results if not _ok(r)), None)


class Program:
    """一次问题的「规划」：若干轮工具调用 + 一个汇总函数。"""

    def __init__(self, rounds: list[Callable[[list[dict]], list[tuple[str, dict]]]],
                 final: Callable[[list[dict]], str]):
        self.rounds = rounds
        self.final = final


def _serial_program_call(
    program: Program,
    results: list[dict],
    call_index: int,
) -> tuple[list[tuple[str, dict]], bool]:
    result_cursor = 0
    remaining = call_index
    for round_index, build_calls in enumerate(program.rounds):
        calls = build_calls(results[:result_cursor])
        if remaining < len(calls):
            is_last = round_index == len(program.rounds) - 1 and remaining == len(calls) - 1
            return [calls[remaining]], is_last
        remaining -= len(calls)
        result_cursor += len(calls)
    return [], True


def _place_round(*names: str) -> Callable[[list[dict]], list[tuple[str, dict]]]:
    return lambda res: [_call("resolve_place", place=n, use_online=False) for n in names]


def _coords(res: list[dict], idx: int) -> tuple[float, float]:
    r = res[idx]["result"]
    return r["lat"], r["lon"]


def _summary(res: list[dict], fail_hint: str = "") -> Optional[str]:
    bad = _first_fail(res)
    if bad:
        return (f"抱歉，计算没有完成：{bad.get('error', '算子执行失败')}。{fail_hint or '请提供该地点的经纬度，或换一个更具体的地名后重试。'}")
    return None


def build_program(q: str) -> Program:
    q = q.strip()

    # ---- 空间几何：显式坐标 / 多边形 ---------------------------------------
    m = re.search(rf"点\s*\(\s*({NUM})\s*[,，]\s*({NUM})\s*\).*?(\[\s*\[.*\]\s*\])", q)
    if m and ("内部" in q or "多边形" in q):
        lat, lon, poly = float(m.group(1)), float(m.group(2)), json.loads(m.group(3))
        return Program([lambda r: [_call("point_in_polygon", lat=lat, lon=lon, polygon=poly)]],
                       lambda r: _summary(r) or f"{r[0]['explanation']}。")
    m = re.search(r"多边形\s*(\[\s*\[.*\]\s*\])", q)
    if m and "质心" in q:
        poly = json.loads(m.group(1))
        return Program([lambda r: [_call("polygon_centroid", polygon=poly)]],
                       lambda r: _summary(r) or f"{r[0]['explanation']}。")
    if m and "面积" in q:
        poly = json.loads(m.group(1))
        return Program([lambda r: [_call("polygon_area", polygon=poly)]],
                       lambda r: _summary(r) or f"{r[0]['explanation']}。")
    m = re.search(r"折线\s*(\[\s*\[.*\]\s*\])", q)
    if m and ("长度" in q or "多长" in q):
        line = json.loads(m.group(1))
        return Program([lambda r: [_call("line_length", line=line)]],
                       lambda r: _summary(r) or f"{r[0]['explanation']}。")

    bb = re.findall(rf"纬度\s*({NUM})\s*[–\-~到至]\s*({NUM})\s*[、,，]\s*经度\s*({NUM})\s*[–\-~到至]\s*({NUM})", q)
    if len(bb) >= 2 and "重叠" in q:
        def box(t):
            return {"min_lat": float(t[0]), "max_lat": float(t[1]), "min_lon": float(t[2]), "max_lon": float(t[3])}
        return Program([lambda r: [_call("bounding_box_overlap", bbox1=box(bb[0]), bbox2=box(bb[1]))]],
                       lambda r: _summary(r) or f"{r[0]['explanation']}。")

    if "夹角" in q:
        pts = re.findall(rf"\(\s*({NUM})\s*[,，]\s*({NUM})\s*\)", q)
        if len(pts) >= 3:
            o, a, b = ([float(x), float(y)] for x, y in pts[:3])
            return Program([lambda r: [_call("angle_between", origin=o, a=a, b=b)]],
                           lambda r: _summary(r) or f"{r[0]['explanation']}。")

    if "最近" in q and "候选" in q:
        t = re.search(rf"目标点\s*\(\s*({NUM})\s*[,，]\s*({NUM})\s*\)", q)
        cands = [{"label": lb, "lat": float(a), "lon": float(b)}
                 for lb, a, b in re.findall(rf"([A-Z])\s*\(\s*({NUM})\s*[,，]\s*({NUM})\s*\)", q)]
        if t and cands:
            return Program([lambda r: [_call("nearest_point", target_lat=float(t.group(1)),
                                             target_lon=float(t.group(2)), candidates=cands)]],
                           lambda r: _summary(r) or f"{r[0]['explanation']}。")

    pts = re.findall(rf"\(\s*({NUM})\s*[,，]\s*({NUM})\s*\)", q)
    if len(pts) == 2 and "距离" in q:
        (a1, o1), (a2, o2) = ((float(x), float(y)) for x, y in pts)
        return Program([lambda r: [_call("haversine_distance", lat1=a1, lon1=o1, lat2=a2, lon2=o2)]],
                       lambda r: _summary(r) or f"{r[0]['explanation']}。")

    # ---- 时间算子 -----------------------------------------------------------
    m = re.search(rf"({TS}).*?(?:换算|转换|是|对应)", q)
    tz_src = re.search(r"(北京|上海|纽约|伦敦|东京|巴黎|UTC)时间", q)
    tz_dst = re.findall(r"(?:换算成|转换为|转成|是|对应的?)\s*(北京|上海|纽约|伦敦|东京|巴黎|UTC)(?:时间)?", q)
    if tz_src and tz_dst and re.search(TS, q) and "距离" not in q:
        ts = re.search(TS, q).group(0)
        src, dst = TZ[tz_src.group(1)], TZ[tz_dst[-1]]
        return Program([lambda r: [_call("timezone_convert", timestamp=ts, from_tz=src, to_tz=dst)]],
                       lambda r: _summary(r) or f"{r[0]['explanation']}。")
    stamps = re.findall(TS, q)
    if len(stamps) >= 2 and re.search(r"相隔|间隔|多久|多少小时|相差", q) and "距离" not in q:
        t1, t2 = stamps[0], stamps[1]
        return Program([lambda r: [_call("temporal_distance", t1=t1, t2=t2)]],
                       lambda r: _summary(r) or f"{r[0]['explanation']}。")
    if "筛选" in q and re.search(r"\[\s*\{", q):
        ev = json.loads(re.search(r"(\[\s*\{.*\}\s*\])", q).group(1))
        win = re.findall(TS, q.split("]")[-1]) or re.findall(TS, q)[-2:]
        if len(win) >= 2:
            s, e = win[-2], win[-1]
            return Program([lambda r: [_call("time_range_filter", events=ev, start=s, end=e)]],
                           lambda r: _summary(r) or f"{r[0]['explanation']}。")
    if "重采样" in q:
        times = re.search(r"times\s*=\s*(\[.*?\])", q)
        values = re.search(r"values\s*=\s*(\[.*?\])", q)
        hours = re.search(rf"按\s*({NUM})\s*小时", q)
        if times and values and hours:
            tl, vl, hh = json.loads(times.group(1)), json.loads(values.group(1)), float(hours.group(1))
            return Program([lambda r: [_call("time_series_resample", times=tl, values=vl, interval_hours=hh)]],
                           lambda r: _summary(r) or f"{r[0]['explanation']}。")

    # ---- 带地名的空间任务 ---------------------------------------------------
    m = re.search(rf"以\s*({NAME})\s*为圆心.*?半径\s*({NUM})\s*(米|公里|千米|km|m)", q)
    if not m:
        m2 = re.search(rf"({NAME})\s*周边\s*({NUM})\s*(公里|千米|km|米)\s*的?缓冲区", q)
        m = m2
    if m:
        place = _clean(m.group(1))
        radius = float(m.group(2)) * (1000 if m.group(3) in ("公里", "千米", "km") else 1)

        def r2(res):
            if _first_fail(res):
                return []
            lat, lon = _coords(res, 0)
            return [_call("buffer_circle", lat=lat, lon=lon, radius_m=radius)]
        extra = []
        if "是否在" in q or "东湖" in q:
            extra = [_place_round("东湖"), lambda res: [] if _first_fail(res) else [
                _call("haversine_distance", lat1=_coords(res, 0)[0], lon1=_coords(res, 0)[1],
                      lat2=_coords(res, 2)[0], lon2=_coords(res, 2)[1])]]
        return Program([_place_round(place), r2] + extra,
                       lambda res: _summary(res) or (res[1]["explanation"] + "。" +
                                                      ("东湖到圆心距离 %.0f 米，%s缓冲区。" % (
                                                          res[-1]["result"], "在" if res[-1]["result"] <= radius else "不在")
                                                       if extra else "")))

    m = re.search(rf"({NAME})\s*出发.*?(正东|正南|正西|正北|东北|东南|西南|西北|{NUM}\s*度).*?({NUM})\s*(公里|千米|km|米)", q)
    if m:
        place = _clean(m.group(1))
        d = m.group(2)
        bearing = DIRS[d] if d in DIRS else float(re.sub(r"\D*$", "", d.replace("度", "").strip()))
        dist = float(m.group(3)) * (1000 if m.group(4) in ("公里", "千米", "km") else 1)

        def dest(res):
            if _first_fail(res):
                return []
            lat, lon = _coords(res, 0)
            return [_call("destination_point", lat=lat, lon=lon, distance_m=dist, bearing_deg=bearing)]
        rounds = [_place_round(place), dest]
        if "再计算" in q and "距离" in q:
            rounds.append(lambda res: [] if _first_fail(res) else [
                _call("haversine_distance", lat1=_coords(res, 0)[0], lon1=_coords(res, 0)[1],
                      lat2=res[1]["result"]["lat"], lon2=res[1]["result"]["lon"])])
        return Program(rounds, lambda res: _summary(res) or "；".join(
            x["explanation"] for x in res if x.get("operator") != "resolve_place") + "。")

    if "周边" in q or "附近" in q:
        m = re.search(rf"({NAME})\s*(?:周边|附近)", q)
        if m:
            base = _clean(m.group(1))
            cands = ["东湖", "珞珈山"]
            rounds = [_place_round(base, *cands)]

            def dists(res):
                if _first_fail(res[:1]):
                    return []
                b = _coords(res, 0)
                return [_call("haversine_distance", lat1=b[0], lon1=b[1], lat2=_coords(res, i)[0], lon2=_coords(res, i)[1])
                        for i in (1, 2) if _ok(res[i])]
            rounds.append(dists)

            def fin(res):
                bad = _summary(res[:1])
                if bad:
                    return bad
                ds = [x for x in res if x.get("operator") == "haversine_distance"]
                lines = "；".join(f"{n}：约 {d['result']/1000:.2f} 公里" for n, d in zip(cands, ds))
                return (f"本组算子不具备 POI 检索能力，无法穷举「{base}」周边的所有地点。以下为已验证的候选（非完整列表）："
                        f"{lines}。如需精确结果，请补充更具体的地名。")
            return Program(rounds, fin)

    pair = re.search(rf"({NAME})\s*(?:到|至|和|与|跟)\s*({NAME})\s*(?:之间)?的?\s*(?:球面|直线|大圆)?\s*(?:距离|有多远|多远)", q)
    brg = re.search(rf"({NAME})\s*到\s*({NAME})\s*的方位角", q)
    if pair or brg:
        a, b = (pair or brg).groups()
        a, b = _clean(a), _clean(b)
        if "火星" in a + b or "不存在" in a + b:
            pass
        rounds = [_place_round(a, b)]
        want_dist = bool(pair)
        want_brg = bool(brg) or "方位角" in q

        def second(res):
            if _first_fail(res):
                return []
            (a1, o1), (a2, o2) = _coords(res, 0), _coords(res, 1)
            calls = []
            if want_dist:
                calls.append(_call("haversine_distance", lat1=a1, lon1=o1, lat2=a2, lon2=o2))
            if want_brg:
                calls.append(_call("bearing", lat1=a1, lon1=o1, lat2=a2, lon2=o2))
            return calls
        rounds.append(second)
        tz_part = re.search(rf"({TS}).*?(北京|上海)时间|(北京|上海)时间\s*({TS})", q)
        dst = re.findall(r"(?:对应的?|换算成|转换为)\s*(伦敦|纽约|东京|巴黎)(?:时间)?", q)
        if tz_part and dst:
            ts = re.search(TS, q).group(0)
            rounds.append(lambda res: [_call("timezone_convert", timestamp=ts, from_tz="Asia/Shanghai", to_tz=TZ[dst[-1]])])

        def fin(res):
            bad = _summary(res)
            if bad:
                return bad
            return "，".join(x["explanation"] for x in res if x.get("operator") != "resolve_place") + "。"
        return Program(rounds, fin)

    m = re.search(rf"解析\s*({NAME})\s*的(?:地理)?坐标", q)
    if m:
        place = _clean(m.group(1))
        return Program([_place_round(place)], lambda r: _summary(r) or r[0]["explanation"] + "。")

    if re.search(r"你好|介绍一下你自己|你是谁", q):
        return Program([], lambda r: "你好！我是时空地理计算智能体，可以根据自然语言完成距离、方位角、缓冲区、多边形判断、"
                                     "时间间隔与时区换算等计算，并会调用对应算子给出结果。")
    return Program([], lambda r: "为了完成计算，我还需要更具体的信息：请提供两个地点的名称或经纬度坐标，以及想要的计算类型（如距离、方位角、缓冲区等）。")


class RuleLLM:
    """规则版「大模型」：按 build_program 规划工具调用，可选注入典型错漏。"""

    def __init__(self, name: str = "mock-rule-llm", flaky: float = 0.0, seed: int = 7,
                 latency: tuple[float, float] = (0.15, 0.6)):
        self.model = name
        self.api_base = "mock://rule-llm"
        self.flaky = flaky
        self.seed = seed
        self.latency = latency
        self._ids = 0

    def _mode(self, query: str) -> Optional[str]:
        rng = random.Random(f"{self.seed}:{query}")
        if rng.random() >= self.flaky:
            return None
        return rng.choice(["skip_last", "wrong_args", "api_error", "empty_answer", "dup_resolve", "hallucinate"])

    def chat(self, messages: list[dict], tools: Optional[list[dict]] = None, temperature: float = 0.1) -> dict:
        time.sleep(random.uniform(*self.latency))
        # 多轮会话会注入历史 user 消息；模拟 LLM 也必须以最后一条用户消息为准
        query = [m["content"] for m in messages if m["role"] == "user"][-1]
        results = [json.loads(m["content"]) for m in messages if m["role"] == "tool"]
        done = sum(1 for m in messages if m["role"] == "assistant" and m.get("tool_calls"))
        if tools is None:
            # 纯 LLM baseline（T7）：没有工具可用，只能给出无法计算的说明
            return {
                "message": {
                    "role": "assistant",
                    "content": "（规则模拟纯 LLM baseline）当前模式不提供任何工具，无法完成需要算子计算的时空任务。",
                },
                "tool_calls": [],
                "raw": {},
            }
        prog = build_program(query)
        mode = self._mode(query)
        system_prompt = next((m.get("content", "") for m in messages if m["role"] == "system"), "")
        serial_mode = "逐步串行工具模式" in system_prompt
        if mode == "api_error" and done == 0:
            raise RuntimeError("LLM 接口返回 429 Too Many Requests（模拟）")

        calls: list[tuple[str, dict]] = []
        if serial_mode:
            calls, is_last = _serial_program_call(prog, results, done)
        elif done < len(prog.rounds):
            calls = prog.rounds[done](results)
            is_last = done == len(prog.rounds) - 1
        else:
            is_last = True

        if calls:
            if mode == "skip_last" and is_last and len(prog.rounds) > 1:
                calls = []
            elif mode == "wrong_args" and is_last and calls:
                name, args = calls[0]
                args = {k: v for k, v in list(args.items())[:-1]}
                calls[0] = (name, args)
            elif mode == "dup_resolve" and done == 0 and calls:
                calls = calls + calls[:1]
        if calls:
            tcs = []
            for name, args in calls:
                self._ids += 1
                tcs.append({"id": f"call_{self._ids}", "type": "function",
                            "function": {"name": name, "arguments": json.dumps(args, ensure_ascii=False)}})
            return {"message": {"role": "assistant", "content": None, "tool_calls": tcs}, "tool_calls": tcs, "raw": {}}

        if mode == "empty_answer":
            text = ""
        elif mode == "hallucinate" and prog.rounds:
            text = "根据我的经验，两地大约相距 1000 公里左右，方位大致向东北。"
        elif mode == "skip_last" and prog.rounds:
            text = "已为您完成计算，结果约为 100 公里。"
        elif mode == "wrong_args" and results and _first_fail(results):
            text = f"计算时参数出错（{_first_fail(results).get('error', '未知错误')}），请检查输入后重试。"
        else:
            text = prog.final(results)
        return {"message": {"role": "assistant", "content": text}, "tool_calls": [], "raw": {}}


def main() -> None:
    ap = argparse.ArgumentParser(description="C 层联调模拟后端（复用 B 的真实 API/算子，LLM 用规则替代）")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--name", default="mock-rule-llm", help="写入 meta.model / health.model 的模型名（建议保留 mock 前缀）")
    ap.add_argument("--flaky", type=float, default=0.0, help="注入错漏的问题比例 0~1")
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--latency", default="0.15,0.6", help="每次「LLM 调用」的模拟延迟区间（秒）")
    ap.add_argument("--b-root", default=str(DEFAULT_B_ROOT), help="B 仓库根目录（含 spatio_temporal_agent 包）")
    args = ap.parse_args()

    b_root = Path(args.b_root)
    if not (b_root / "spatio_temporal_agent").exists():
        sys.exit(f"找不到 B 的代码包：{b_root}\\spatio_temporal_agent ，请用 --b-root 指定。")
    sys.path.insert(0, str(b_root))
    from spatio_temporal_agent.agent.executor import TaskExecutor
    from spatio_temporal_agent.api.server import create_app
    import uvicorn

    lo, hi = (float(x) for x in args.latency.split(","))
    llm = RuleLLM(name=args.name, flaky=args.flaky, seed=args.seed, latency=(lo, hi))
    app = create_app(executor=TaskExecutor(llm=llm), max_workers=args.workers)
    print(f"[mock] model={args.name} flaky={args.flaky} seed={args.seed}  ->  http://{args.host}:{args.port}")
    print("[mock] 仅用于联调演示，数据不代表真实 Agent 能力。Ctrl+C 退出。")
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
