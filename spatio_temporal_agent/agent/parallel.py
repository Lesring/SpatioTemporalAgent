"""同轮工具调用的并行执行器。

设计要点：
- 仅并行「同一轮 LLM 返回的多个 tool_calls」（彼此无数据依赖）
- 跨轮仍串行（后一轮依赖前一轮结果，如 resolve_place → distance）
- 保持 tool_call 原始顺序写回 messages，避免协议错乱
- Nominatim 侧已有全局限速锁，在线解析不会被并行打爆

【自主实现】
同一轮 tool_calls 的并行调度、原始顺序回填和耗时统计。

【第三方依赖】
Python 标准库 concurrent.futures。
"""

from __future__ import annotations

import json
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any, Callable, Optional


def execute_tool_calls(
    tool_calls: list[dict],
    *,
    call_fn: Callable[..., dict],
    max_workers: int = 8,
    parallel: bool = True,
    remaining_quota: Optional[int] = None,
) -> tuple[list[dict], list[dict], dict[str, Any]]:
    """执行一轮 tool_calls。

    参数：
        tool_calls: OpenAI 风格 tool_calls 列表
        call_fn: (name, args) -> result dict
        max_workers: 并行线程上限
        parallel: False 时强制串行（对照基准）
        remaining_quota: 剩余可调用次数；None 表示不限制

    返回：
        (tool_calls_made 片段, messages 要追加的 tool 消息, 本轮统计)
    """
    prepared: list[dict] = []
    quota_hit_msgs: list[dict] = []

    for tc in tool_calls:
        if remaining_quota is not None and remaining_quota <= 0:
            quota_hit_msgs.append({
                "role": "tool",
                "tool_call_id": tc["id"],
                "content": json.dumps({
                    "success": False,
                    "error": "已达本次提问的最大算子调用次数，请立即停止调用工具，"
                              "基于已获得的工具结果输出自然语言总结，并注明信息可能不完整。",
                }, ensure_ascii=False),
            })
            continue

        func_info = tc["function"]
        name = func_info["name"]
        try:
            args = json.loads(func_info["arguments"])
        except json.JSONDecodeError:
            args = {}

        prepared.append({
            "id": tc["id"],
            "operator": name,
            "args": args,
        })
        if remaining_quota is not None:
            remaining_quota -= 1

    if not prepared:
        stats = {
            "parallel": parallel,
            "count": 0,
            "wall_ms": 0.0,
            "sum_ms": 0.0,
            "speedup": 1.0,
        }
        return [], quota_hit_msgs, stats

    def _one(item: dict) -> dict:
        t0 = time.perf_counter()
        try:
            result = call_fn(item["operator"], **item["args"])
        except Exception as exc:
            result = {
                "success": False,
                "operator": item["operator"],
                "error": f"{type(exc).__name__}: {exc}",
            }
        elapsed_ms = (time.perf_counter() - t0) * 1000
        return {
            "operator": item["operator"],
            "args": item["args"],
            "result": result,
            "elapsed_ms": round(elapsed_ms, 2),
            "tool_call_id": item["id"],
        }

    wall_t0 = time.perf_counter()
    results_by_id: dict[str, dict] = {}

    if parallel and len(prepared) > 1:
        workers = min(max_workers, len(prepared))
        with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="tool") as pool:
            futs = {pool.submit(_one, item): item["id"] for item in prepared}
            for fut in as_completed(futs):
                rid = futs[fut]
                results_by_id[rid] = fut.result()
    else:
        for item in prepared:
            results_by_id[item["id"]] = _one(item)

    wall_ms = (time.perf_counter() - wall_t0) * 1000

    made: list[dict] = []
    tool_msgs: list[dict] = []
    for item in prepared:
        rec = results_by_id[item["id"]]
        made.append({
            "operator": rec["operator"],
            "args": rec["args"],
            "result": rec["result"],
            "elapsed_ms": rec["elapsed_ms"],
            "parallel_batch": True if (parallel and len(prepared) > 1) else False,
        })
        tool_msgs.append({
            "role": "tool",
            "tool_call_id": item["id"],
            "content": json.dumps(rec["result"], ensure_ascii=False),
        })

    sum_ms = sum(m["elapsed_ms"] for m in made)
    speedup = (sum_ms / wall_ms) if wall_ms > 0 else 1.0
    stats = {
        "parallel": bool(parallel and len(prepared) > 1),
        "count": len(made),
        "wall_ms": round(wall_ms, 2),
        "sum_ms": round(sum_ms, 2),
        "speedup": round(speedup, 3),
        "workers": min(max_workers, len(prepared)) if (parallel and len(prepared) > 1) else 1,
    }
    return made, quota_hit_msgs + tool_msgs, stats
