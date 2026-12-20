"""经验 / 规则快速路径（T9）。

在调 LLM 前匹配参数化模板，只保存「算子链 + 参数公式」，不存具体答案。
默认关闭（AGENT_EXPERIENCE_PATH=0）；命中时 meta.experience_hit=true。
"""

from __future__ import annotations

import os
import re
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from ..operators.registry import call_operator


def experience_enabled(default: bool = False) -> bool:
    raw = os.environ.get("AGENT_EXPERIENCE_PATH")
    if raw is None:
        return default
    return raw.strip().lower() not in ("0", "false", "no", "off", "")


# 方位词 → 北起顺时针角度（经验规则，非 LLM）
_DIRECTION_BEARING: dict[str, float] = {
    "正北": 0.0,
    "北": 0.0,
    "东北": 45.0,
    "正东": 90.0,
    "东": 90.0,
    "东南": 135.0,
    "正南": 180.0,
    "南": 180.0,
    "西南": 225.0,
    "正西": 270.0,
    "西": 270.0,
    "西北": 315.0,
}


@dataclass
class ExperienceRule:
    """参数化经验：pattern 捕获槽位，chain 描述算子与参数公式。"""

    id: str
    description: str
    pattern: re.Pattern[str]
    # chain 项：{"op": name, "args_fn": callable(slots, resolved)->dict}
    build_plan: Callable[[re.Match[str]], Optional["ExperiencePlan"]]


@dataclass
class ExperiencePlan:
    rule_id: str
    description: str
    # 计划步骤：仅公式级描述，不含最终数值答案
    formula_steps: list[dict[str, Any]]
    # 执行时：先 resolve 地名，再调用计算算子
    place_slots: list[str] = field(default_factory=list)
    compute_ops: list[dict[str, Any]] = field(default_factory=list)
    answer_kind: str = "distance_km"  # distance_km | destination | buffer | bearing


def _clean_place(name: str) -> str:
    s = (name or "").strip()
    s = re.sub(r"^(计算|求|请问|帮我|请|从)\s*", "", s)
    s = re.sub(r"\s+", "", s)
    return s.strip("的了吗？?，,。 ")


_COORDINATE_LIKE = re.compile(
    r"[\d()（）,，°]|坐标|经纬度|\blat\b|\blon\b",
    re.IGNORECASE,
)


def _looks_like_coordinates(value: str) -> bool:
    """地名槽位若含数字/括号/坐标标记，交给 LLM 路径处理，避免与经纬度输入混淆。"""
    return bool(_COORDINATE_LIKE.search(value or ""))


def _parse_distance_to_m(num: str, unit: str) -> float:
    value = float(num.replace(",", ""))
    u = (unit or "米").strip().lower()
    if u in ("公里", "千米", "km"):
        return value * 1000.0
    if u in ("米", "m"):
        return value
    return value


def _plan_distance(match: re.Match[str]) -> Optional[ExperiencePlan]:
    a = _clean_place(match.group("a"))
    b = _clean_place(match.group("b"))
    if (
        not a
        or not b
        or a == b
        or len(a) > 40
        or len(b) > 40
        or _looks_like_coordinates(a)
        or _looks_like_coordinates(b)
    ):
        return None
    return ExperiencePlan(
        rule_id="distance_ab",
        description="A 到 B 的球面距离 → resolve×2 + haversine_distance",
        formula_steps=[
            {"op": "resolve_place", "args": {"place": "$A"}},
            {"op": "resolve_place", "args": {"place": "$B"}},
            {
                "op": "haversine_distance",
                "args": {
                    "lat1": "$A.lat",
                    "lon1": "$A.lon",
                    "lat2": "$B.lat",
                    "lon2": "$B.lon",
                },
            },
        ],
        place_slots=[a, b],
        compute_ops=[{"op": "haversine_distance", "from": [0, 1]}],
        answer_kind="distance_km",
    )


def _plan_destination(match: re.Match[str]) -> Optional[ExperiencePlan]:
    origin = _clean_place(match.group("origin"))
    direction = match.group("dir")
    dist_m = _parse_distance_to_m(match.group("num"), match.group("unit"))
    bearing = _DIRECTION_BEARING.get(direction)
    if not origin or bearing is None or dist_m < 0 or _looks_like_coordinates(origin):
        return None
    return ExperiencePlan(
        rule_id="destination_from_place",
        description="从 A 向某方向走 X → resolve + destination_point",
        formula_steps=[
            {"op": "resolve_place", "args": {"place": "$A"}},
            {
                "op": "destination_point",
                "args": {
                    "lat": "$A.lat",
                    "lon": "$A.lon",
                    "distance_m": dist_m,
                    "bearing_deg": bearing,
                },
            },
        ],
        place_slots=[origin],
        compute_ops=[
            {
                "op": "destination_point",
                "from": [0],
                "distance_m": dist_m,
                "bearing_deg": bearing,
            }
        ],
        answer_kind="destination",
    )


def _plan_buffer(match: re.Match[str]) -> Optional[ExperiencePlan]:
    place = _clean_place(match.group("place"))
    radius_m = _parse_distance_to_m(match.group("num"), match.group("unit"))
    if not place or radius_m < 0 or _looks_like_coordinates(place):
        return None
    return ExperiencePlan(
        rule_id="buffer_around_place",
        description="以 A 为中心半径 R → resolve + buffer_circle",
        formula_steps=[
            {"op": "resolve_place", "args": {"place": "$A"}},
            {
                "op": "buffer_circle",
                "args": {"lat": "$A.lat", "lon": "$A.lon", "radius_m": radius_m},
            },
        ],
        place_slots=[place],
        compute_ops=[{"op": "buffer_circle", "from": [0], "radius_m": radius_m}],
        answer_kind="buffer",
    )


def _plan_bearing(match: re.Match[str]) -> Optional[ExperiencePlan]:
    a = _clean_place(match.group("a"))
    b = _clean_place(match.group("b"))
    if (
        not a
        or not b
        or a == b
        or _looks_like_coordinates(a)
        or _looks_like_coordinates(b)
    ):
        return None
    return ExperiencePlan(
        rule_id="bearing_ab",
        description="从 A 看 B 的方位角 → resolve×2 + bearing",
        formula_steps=[
            {"op": "resolve_place", "args": {"place": "$A"}},
            {"op": "resolve_place", "args": {"place": "$B"}},
            {
                "op": "bearing",
                "args": {
                    "lat1": "$A.lat",
                    "lon1": "$A.lon",
                    "lat2": "$B.lat",
                    "lon2": "$B.lon",
                },
            },
        ],
        place_slots=[a, b],
        compute_ops=[{"op": "bearing", "from": [0, 1]}],
        answer_kind="bearing",
    )


_DIR_ALT = "|".join(sorted(_DIRECTION_BEARING.keys(), key=len, reverse=True))

_RULE_INTENTS = {
    "distance_ab": "distance",
    "bearing_ab": "bearing",
    "buffer_around_place": "buffer",
    "destination_from_place": "destination",
}

_INTENT_PATTERNS = {
    "distance": re.compile(r"距离|相距|多远"),
    "bearing": re.compile(r"方位角|方位|方向角"),
    "buffer": re.compile(r"缓冲区|缓冲范围|缓冲"),
    "destination": re.compile(r"终点|向.{0,6}?(?:走|行进|移动)"),
    "time": re.compile(
        r"时区|时间|几点|日期|小时|分钟|间隔|多久|换算|重采样|筛选|时差|时间戳"
    ),
    "other": re.compile(
        r"多边形|面积|周长|长度|最近|质心|重叠|边界框|是否在|内部|坐标|经纬度"
    ),
}

_COMPOUND_MARKERS = re.compile(
    r"另外|以及|同时|然后|接着|顺便|并且|还有|再算|再求|再帮我"
)


def _looks_compound(query: str, plan: ExperiencePlan) -> bool:
    """判断整句是否还包含其他任务意图；复合问题交给 LLM 拆解。"""
    q = query or ""
    if _COMPOUND_MARKERS.search(q):
        return True
    if len(re.findall(r"[？?]", q)) > 1:
        return True
    own = _RULE_INTENTS.get(plan.rule_id, "")
    return any(
        intent != own and pattern.search(q)
        for intent, pattern in _INTENT_PATTERNS.items()
    )

RULES: list[ExperienceRule] = [
    ExperienceRule(
        id="distance_ab",
        description="A 到 B 的距离",
        pattern=re.compile(
            r"^(?:计算|求|请问|帮我)?(?P<a>.+?)(?:到|至|和|与)(?P<b>.+?)(?:的)?(?:球面)?距离",
            re.UNICODE,
        ),
        build_plan=_plan_distance,
    ),
    ExperienceRule(
        id="destination_from_place",
        description="从 A 出发向某方向走 X",
        pattern=re.compile(
            rf"^(?:从)?(?P<origin>.+?)(?:出发)?向(?P<dir>{_DIR_ALT})"
            rf"(?:方向)?(?:走|行进|移动)(?P<num>[\d,.]+)\s*(?P<unit>公里|千米|km|米|m)",
            re.UNICODE | re.IGNORECASE,
        ),
        build_plan=_plan_destination,
    ),
    ExperienceRule(
        id="buffer_around_place",
        description="以 A 为中心 / A 周围半径缓冲区",
        pattern=re.compile(
            r"^(?:以)?(?P<place>.+?)(?:为中心|周围|周边)(?:半径)?(?P<num>[\d,.]+)\s*(?P<unit>公里|千米|km|米|m)"
            r"(?:的)?(?:圆形)?(?:缓冲区|范围)",
            re.UNICODE | re.IGNORECASE,
        ),
        build_plan=_plan_buffer,
    ),
    ExperienceRule(
        id="bearing_ab",
        description="从 A 看 B 的方位角",
        pattern=re.compile(
            r"^(?:从|以)?(?P<a>.+?)(?:看|朝向|到)(?P<b>.+?)(?:的)?(?:方位角|方位|方向角)",
            re.UNICODE,
        ),
        build_plan=_plan_bearing,
    ),
]


def match_experience(query: str) -> Optional[ExperiencePlan]:
    """对自然语言做模板匹配；命中则返回算子链计划（不含答案）。"""
    q = (query or "").strip()
    if not q or len(q) > 200:
        return None
    plans: list[ExperiencePlan] = []
    for rule in RULES:
        m = rule.pattern.search(q)
        if not m:
            continue
        plan = rule.build_plan(m)
        if plan is not None:
            plans.append(plan)
    # 同时命中多条规则说明可能是复合问题（如“距离和方位角”），交给 LLM 拆解。
    if len(plans) != 1:
        return None
    # 只命中了经验路径的一种意图，但整句还含有时间/其他空间任务，同样交给 LLM。
    return None if _looks_compound(q, plans[0]) else plans[0]


def execute_experience_plan(plan: ExperiencePlan) -> dict[str, Any]:
    """按经验计划执行算子链，返回与 agent.ask 兼容的 raw dict。"""
    tool_calls_made: list[dict] = []
    resolved: list[dict] = []

    for place in plan.place_slots:
        t0 = time.perf_counter()
        result = call_operator("resolve_place", place=place)
        elapsed = (time.perf_counter() - t0) * 1000
        tool_calls_made.append(
            {
                "operator": "resolve_place",
                "args": {"place": place},
                "result": result,
                "elapsed_ms": round(elapsed, 2),
            }
        )
        if not result.get("success"):
            return _pack_experience(
                plan,
                tool_calls_made,
                answer=_fail_answer(place, result),
            )
        resolved.append(result.get("result") or {})

    for step in plan.compute_ops:
        op = step["op"]
        idxs = step.get("from") or []
        args: dict[str, Any] = {}
        if op == "haversine_distance" and len(idxs) >= 2:
            p1, p2 = resolved[idxs[0]], resolved[idxs[1]]
            args = {
                "lat1": p1["lat"],
                "lon1": p1["lon"],
                "lat2": p2["lat"],
                "lon2": p2["lon"],
            }
        elif op == "bearing" and len(idxs) >= 2:
            p1, p2 = resolved[idxs[0]], resolved[idxs[1]]
            args = {
                "lat1": p1["lat"],
                "lon1": p1["lon"],
                "lat2": p2["lat"],
                "lon2": p2["lon"],
            }
        elif op == "destination_point" and idxs:
            p = resolved[idxs[0]]
            args = {
                "lat": p["lat"],
                "lon": p["lon"],
                "distance_m": step["distance_m"],
                "bearing_deg": step["bearing_deg"],
            }
        elif op == "buffer_circle" and idxs:
            p = resolved[idxs[0]]
            args = {
                "lat": p["lat"],
                "lon": p["lon"],
                "radius_m": step["radius_m"],
            }
        else:
            continue

        t0 = time.perf_counter()
        result = call_operator(op, **args)
        elapsed = (time.perf_counter() - t0) * 1000
        tool_calls_made.append(
            {
                "operator": op,
                "args": args,
                "result": result,
                "elapsed_ms": round(elapsed, 2),
            }
        )
        if not result.get("success"):
            return _pack_experience(
                plan,
                tool_calls_made,
                answer=result.get("error") or f"{op} 执行失败",
            )

    answer = _format_answer(plan, tool_calls_made, resolved)
    return _pack_experience(plan, tool_calls_made, answer=answer)


def _fail_answer(place: str, result: dict) -> str:
    err = result.get("error") or "地名解析失败"
    hint = result.get("hint") or ""
    return f"未能解析地名「{place}」：{err}" + (f"。{hint}" if hint else "")


def _format_answer(
    plan: ExperiencePlan,
    tool_calls: list[dict],
    resolved: list[dict],
) -> str:
    names = [
        (r.get("name") or r.get("display_name") or plan.place_slots[i])
        for i, r in enumerate(resolved)
    ]
    last = tool_calls[-1]["result"] if tool_calls else {}
    kind = plan.answer_kind
    if kind == "distance_km":
        meters = float(last.get("result") or 0)
        a, b = names[0], names[1]
        return f"{a}到{b}的球面距离约为 {meters / 1000:.2f} 公里（{meters:.2f} 米）。"
    if kind == "bearing":
        deg = float(last.get("result") or 0)
        return f"从{names[0]}看{names[1]}的方位角约为 {deg:.2f} 度（北起顺时针）。"
    if kind == "destination":
        end = last.get("result") or {}
        step = plan.compute_ops[0]
        return (
            f"从{names[0]}出发，沿 {step['bearing_deg']:.0f}° 方向走 "
            f"{step['distance_m']:.0f} 米，终点约为 "
            f"({end.get('lat')}, {end.get('lon')})。"
        )
    if kind == "buffer":
        bbox = last.get("result") or {}
        step = plan.compute_ops[0]
        return (
            f"以{names[0]}为圆心、半径 {step['radius_m']:.0f} 米的缓冲区边界框为："
            f"纬度 [{bbox.get('min_lat')}, {bbox.get('max_lat')}]，"
            f"经度 [{bbox.get('min_lon')}, {bbox.get('max_lon')}]。"
        )
    return last.get("explanation") or "计算完成。"


def _pack_experience(
    plan: ExperiencePlan,
    tool_calls_made: list[dict],
    answer: str,
) -> dict[str, Any]:
    return {
        "answer": answer,
        "tool_calls_made": tool_calls_made,
        "kb_context": "",
        "kb_hits": [],
        "llm_call_count": 0,
        "serial_tool_calls_trimmed": 0,
        "tool_mode": "experience",
        "experience_hit": True,
        "experience_rule": plan.rule_id,
        "experience_formula": plan.formula_steps,
        "parallel_stats": {
            "enabled": False,
            "mode": "experience",
            "workers": 1,
            "rounds": [],
            "parallel_batches": 0,
            "tool_wall_ms": round(
                sum(float(tc.get("elapsed_ms") or 0) for tc in tool_calls_made), 2
            ),
            "tool_sum_ms": round(
                sum(float(tc.get("elapsed_ms") or 0) for tc in tool_calls_made), 2
            ),
            "tool_speedup": 1.0,
        },
    }


def try_experience_path(
    query: str,
    *,
    force: bool = False,
) -> Optional[dict[str, Any]]:
    """若启用（或 force）且命中模板，返回 ask 兼容结果；否则 None。"""
    if not force and not experience_enabled():
        return None
    plan = match_experience(query)
    if plan is None:
        return None
    return execute_experience_plan(plan)
