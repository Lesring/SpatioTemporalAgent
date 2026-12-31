#!/usr/bin/env python3
"""Compare Agent and pure-LLM final-answer numeric accuracy.

Two separate outputs:
- Agent: scores the final answer, and separately labels whether the key
  operator was called and whether its result was in range.
- Pure LLM: outputs raw answers, auxiliary auto-extraction and a manual-review
  Markdown/CSV file; final judgment remains manual.

The reference metadata in reports/final/testsets/numeric_accuracy_30.json:
    reference.operator        key operator to inspect
    reference.result_path     path inside the tool result (default: result)
    reference.result_transform  identity / lon_span / lat_span / iso_hour / bool_to_int
    reference.source_unit     unit of the extracted result
    reference.unit            unit of value/min/max
    reference.min/max         accepted range

Examples:
    python tools/evaluate_numeric_accuracy.py
    python tools/evaluate_numeric_accuracy.py --modes pure
    python tools/evaluate_numeric_accuracy.py --model-profile lfm3 --ids N01,N12
"""

from __future__ import annotations

import argparse
import csv
import json
import re
import statistics
import time
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parent.parent
DEFAULT_CASES = ROOT / "reports/final/testsets/numeric_accuracy_30.json"
DEFAULT_AGENT_OUTPUT = ROOT / "reports/final/numeric_accuracy_30-agent-results.json"
DEFAULT_AGENT_REPORT = ROOT / "reports/final/numeric_accuracy_30-agent-results.md"
DEFAULT_PURE_OUTPUT = ROOT / "reports/final/numeric_accuracy_30-pure-answers.json"
DEFAULT_PURE_MD = ROOT / "reports/final/numeric_accuracy_30-pure-manual-review.md"
DEFAULT_PURE_CSV = ROOT / "reports/final/numeric_accuracy_30-pure-manual-review.csv"

# Bypass Windows/system HTTP proxies for the local project API. Some system
# proxies can return a stale /health 200 and then a 502 on the actual POST.
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))

_LENGTH_TO_M = {"m": 1.0, "km": 1000.0}
_AREA_TO_M2 = {"m2": 1.0, "km2": 1_000_000.0}


def convert_unit(value: float, source_unit: str, target_unit: str) -> float:
    if source_unit == target_unit:
        return float(value)
    if source_unit in _LENGTH_TO_M and target_unit in _LENGTH_TO_M:
        return float(value) * _LENGTH_TO_M[source_unit] / _LENGTH_TO_M[target_unit]
    if source_unit in _AREA_TO_M2 and target_unit in _AREA_TO_M2:
        return float(value) * _AREA_TO_M2[source_unit] / _AREA_TO_M2[target_unit]
    raise ValueError(f"unsupported unit conversion: {source_unit} -> {target_unit}")


def resolve_path(value: Any, path: str) -> Any:
    current = value
    for part in (path or "").split("."):
        if not part:
            continue
        if isinstance(current, dict):
            if part not in current:
                return None
            current = current[part]
        elif isinstance(current, list) and part.isdigit():
            index = int(part)
            if index < 0 or index >= len(current):
                return None
            current = current[index]
        else:
            return None
    return current


def transform_value(value: Any, transform: str) -> float:
    if transform in ("", "identity"):
        return float(value)
    if transform in ("lon_span", "lat_span"):
        if not isinstance(value, dict):
            raise ValueError(f"{transform} requires a bbox object")
        if transform == "lon_span":
            return float(value["max_lon"]) - float(value["min_lon"])
        return float(value["max_lat"]) - float(value["min_lat"])
    if transform == "bool_to_int":
        return 1.0 if bool(value) else 0.0
    if transform == "iso_hour":
        text = str(value).strip()
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        return float(datetime.fromisoformat(text).hour)
    raise ValueError(f"unknown result transform: {transform}")


def check_backend(base_url: str, timeout: float = 5.0) -> tuple[bool, str]:
    url = base_url.rstrip("/") + "/health"
    try:
        with OPENER.open(url, timeout=timeout) as response:
            body = response.read().decode("utf-8", errors="replace")
            return response.status == 200, f"HTTP {response.status}: {body[:200]}"
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        return False, f"HTTP {exc.code}: {body[:200]}"
    except Exception as exc:  # noqa: BLE001
        return False, f"{type(exc).__name__}: {exc}"


def fetch_model_profiles(base_url: str, timeout: float = 5.0) -> dict[str, Any]:
    url = base_url.rstrip("/") + "/v1/model-profiles"
    with OPENER.open(url, timeout=timeout) as response:
        body = json.loads(response.read().decode("utf-8", errors="replace"))
    return body


def safe_filename_part(text: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", (text or "").strip())
    return cleaned.strip("._-") or "model"


NUM_PATTERN = (
    r"[-+]?(?:(?:\d{1,3}(?:[,，]\d{3})+|\d+)(?:\.\d+)?|\.\d+)"
    r"(?:[eE][-+]?\d+)?"
)

PURE_UNIT_PATTERNS: dict[str, list[tuple[str, float]]] = {
    "km": [
        (r"公里|千米|km", 1.0),
        (r"(?<!千)米|(?<![A-Za-z])m(?![A-Za-z])", 0.001),
    ],
    "m": [
        (r"公里|千米|km", 1000.0),
        (r"(?<!千)米|(?<![A-Za-z])m(?![A-Za-z])", 1.0),
    ],
    "km2": [
        (r"平方公里|平方千米|km²|km2", 1.0),
        (r"平方米|㎡|m²|m2", 1e-6),
    ],
    "m2": [
        (r"平方公里|平方千米|km²|km2", 1e6),
        (r"平方米|㎡|m²|m2", 1.0),
    ],
    "degree": [(r"°|度", 1.0)],
    "hour": [(r"小时|小时数|时|点", 1.0)],
    "count": [(r"条|个|件|项|次", 1.0)],
    "number": [],
}


def _number_candidates(text: str, unit_pattern: str = "") -> list[dict[str, Any]]:
    pattern = NUM_PATTERN + (r"\s*(?:" + unit_pattern + r")" if unit_pattern else "")
    regex = re.compile(pattern, re.IGNORECASE)
    found: list[dict[str, Any]] = []
    seen: set[tuple[int, int, str]] = set()
    for match in regex.finditer(text):
        raw_number = match.group(0)
        if unit_pattern:
            raw_number = re.sub(
                r"\s*(?:" + unit_pattern + r")$", "", raw_number, flags=re.IGNORECASE
            )
        try:
            value = float(raw_number.replace(",", "").replace("，", ""))
        except ValueError:
            continue
        key = (match.start(), match.end(), f"{value:.12g}")
        if key in seen:
            continue
        seen.add(key)
        found.append(
            {"value": value, "raw": match.group(0), "start": match.start(), "end": match.end()}
        )
    return found


def extract_answer_value(answer: str, reference: dict[str, Any]) -> dict[str, Any]:
    """Extract a numeric final answer for either Agent or pure LLM."""
    target = str(reference.get("unit") or "number")
    keyword = str(reference.get("keyword") or "")
    text = answer or ""
    fallback = False
    if target == "number":
        candidates = _number_candidates(text)
    else:
        candidates: list[dict[str, Any]] = []
        for unit_re, factor in PURE_UNIT_PATTERNS[target]:
            for item in _number_candidates(text, unit_re):
                item = dict(item)
                item["value"] *= factor
                candidates.append(item)
        dedup: dict[tuple[int, int, str], dict[str, Any]] = {}
        for item in candidates:
            dedup[(item["start"], item["end"], f"{item['value']:.12g}")] = item
        candidates = list(dedup.values())
        if not candidates:
            candidates = _number_candidates(text)
            fallback = True

    if not candidates:
        return {
            "auto_value": None,
            "auto_passed": False,
            "auto_reason": "no_number",
            "auto_ambiguous": False,
            "auto_fallback_without_unit": False,
        }
    chosen = candidates[0]
    positions = [m.start() for m in re.finditer(re.escape(keyword), text)] if keyword else []
    if positions:
        after = [item for item in candidates if item["start"] >= positions[-1]]
        chosen = after[0] if after else max(candidates, key=lambda item: item["end"])
    value = float(chosen["value"])
    passed = bool(float(reference["min"]) <= value <= float(reference["max"]))
    return {
        "auto_value": value,
        "auto_passed": passed,
        "auto_reason": "" if passed else "out_of_range",
        "auto_ambiguous": len(candidates) > 1,
        "auto_fallback_without_unit": fallback,
    }


def call_ask(
    base_url: str,
    case: dict[str, Any],
    mode: str,
    timeout: float,
    model_profile: str = "",
    instruction: str = "",
    retries: int = 2,
    retry_delay: float = 3.0,
) -> dict[str, Any]:
    payload = {
        "id": f"numeric-{mode}-{case['id']}",
        "query": case["query"] + ((" " + instruction) if instruction else ""),
    }
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if model_profile:
        headers["X-Agent-Model-Profile"] = model_profile
    if mode == "agent":
        headers["X-Agent-Tool-Mode"] = "batch_parallel"
        headers["X-Agent-Experience-Path"] = "0"
        headers["X-Agent-Knowledge"] = "1"
    else:
        headers["X-Agent-Pure-LLM"] = "1"
        headers["X-Agent-Experience-Path"] = "0"

    total_started = time.perf_counter()
    attempts: list[dict[str, Any]] = []
    last: dict[str, Any] = {
        "http_status": None,
        "response": {"success": False, "answer": "", "error": "not attempted"},
    }
    max_attempts = max(1, int(retries) + 1)
    for attempt in range(max_attempts):
        request = urllib.request.Request(
            base_url.rstrip("/") + "/v1/ask",
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        attempt_started = time.perf_counter()
        http_status: int | None = None
        response: dict[str, Any]
        try:
            with OPENER.open(request, timeout=timeout) as raw_response:
                http_status = raw_response.status
                body = raw_response.read().decode("utf-8", errors="replace")
                response = json.loads(body)
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", errors="replace")
            http_status = exc.code
            response = {"success": False, "answer": "", "error": f"HTTP {exc.code}: {body[:800]}"}
        except Exception as exc:  # noqa: BLE001
            response = {"success": False, "answer": "", "error": f"{type(exc).__name__}: {exc}"}
        if not isinstance(response, dict):
            response = {
                "success": False,
                "answer": "",
                "error": "response is not a JSON object",
            }

        attempts.append(
            {
                "attempt": attempt + 1,
                "http_status": http_status,
                "elapsed_s": round(time.perf_counter() - attempt_started, 2),
                "error": response.get("error") if isinstance(response, dict) else "non-object response",
            }
        )
        last = {"http_status": http_status, "response": response}

        # Retry transport failures and API-level failures, but not an ordinary
        # model answer. Agent-specific scoring failures happen after this call
        # (for example a missing key operator) and are not retried here.
        is_api_error = (
            http_status != 200
            or not isinstance(response, dict)
            or response.get("success") is False
        )
        if not is_api_error or attempt == max_attempts - 1:
            break
        wait = max(0.0, float(retry_delay)) * (attempt + 1)
        print(
            f"  [retry] {case['id']} {mode}: {response.get('error') or 'interface error'}; "
            f"waiting {wait:.1f}s ({attempt + 1}/{retries})",
            flush=True,
        )
        if wait:
            time.sleep(wait)

    last["attempts"] = attempts
    last["attempt_count"] = len(attempts)
    last["elapsed_s"] = round(time.perf_counter() - total_started, 2)
    return last


def score_agent_response(response: dict[str, Any], reference: dict[str, Any]) -> dict[str, Any]:
    """Inspect the last successful call of the key operator as a diagnostic."""
    operator = str(reference.get("operator") or "")
    steps = (response.get("process") or {}).get("steps") or []
    calls = [
        step
        for step in steps
        if step.get("type") == "tool_call" and step.get("name") == operator
    ]
    successful = [
        step
        for step in calls
        if step.get("status") != "error"
        and not (isinstance(step.get("result"), dict) and step["result"].get("success") is False)
    ]
    result: dict[str, Any] = {
        "operator": operator,
        "operator_call_count": len(calls),
        "successful_call_count": len(successful),
        "tool_call_names": [
            step.get("name")
            for step in steps
            if step.get("type") == "tool_call" and step.get("name")
        ],
        "raw_result": None,
        "operator_value": None,
        "operator_passed": False,
        "operator_reason": "",
    }
    if not operator:
        result["operator_reason"] = "reference_operator_missing"
        return result
    if not calls:
        result["operator_reason"] = "key_operator_not_called"
        return result
    if not successful:
        result["operator_reason"] = "key_operator_all_failed"
        return result

    payload = successful[-1].get("result") or {}
    raw = resolve_path(payload, str(reference.get("result_path") or "result"))
    result["raw_result"] = raw
    if raw is None:
        result["operator_reason"] = "result_path_missing"
        return result

    try:
        transformed = transform_value(raw, str(reference.get("result_transform") or "identity"))
        value = convert_unit(
            transformed,
            str(reference.get("source_unit") or reference["unit"]),
            str(reference["unit"]),
        )
    except Exception as exc:  # noqa: BLE001
        result["operator_reason"] = f"result_parse_error: {exc}"
        return result

    result["operator_value"] = value
    result["operator_passed"] = bool(float(reference["min"]) <= value <= float(reference["max"]))
    if not result["operator_passed"]:
        result["operator_reason"] = "out_of_range"
    return result


def evaluate_agent(
    cases: list[dict[str, Any]],
    base_url: str,
    timeout: float,
    model_profile: str,
    instruction: str,
    retries: int,
    retry_delay: float,
) -> list[dict[str, Any]]:
    results = []
    for index, case in enumerate(cases, 1):
        print(f"[agent] {index}/{len(cases)} {case['id']} ...", flush=True)
        call = call_ask(
            base_url, case, "agent", timeout, model_profile, instruction, retries, retry_delay
        )
        response = call.get("response") or {}
        answer = str(response.get("answer") or "")
        operator_scored = score_agent_response(response, case["reference"])
        answer_scored = extract_answer_value(answer, case["reference"])
        operator_reason = operator_scored.get("operator_reason") or ""
        operator_status = (
            "合规"
            if operator_scored.get("operator_passed")
            else {
                "key_operator_not_called": "未调用关键算子",
                "key_operator_all_failed": "关键算子失败",
                "out_of_range": "关键算子结果超范围",
                "result_path_missing": "关键算子结果缺失",
                "reference_operator_missing": "未配置关键算子",
            }.get(operator_reason.split(":", 1)[0], "关键算子异常")
        )
        results.append(
            {
                "id": case["id"],
                "mode": "agent",
                "category": case["category"],
                "success": response.get("success"),
                "http_status": call.get("http_status"),
                "elapsed_s": call.get("elapsed_s"),
                "backend_elapsed_ms": (
                    (response.get("meta") or {}).get("elapsed_ms")
                    if isinstance(response.get("meta"), dict)
                    else None
                ),
                "http_attempts": call.get("attempts") or [],
                "error": response.get("error"),
                "answer": answer,
                "reference": case["reference"],
                **operator_scored,
                "answer_value": answer_scored["auto_value"],
                "answer_passed": answer_scored["auto_passed"],
                "answer_reason": answer_scored["auto_reason"],
                "answer_ambiguous": answer_scored["auto_ambiguous"],
                "answer_fallback_without_unit": answer_scored["auto_fallback_without_unit"],
                "operator_compliant": bool(operator_scored.get("operator_passed")),
                "operator_status": operator_status,
                "value": answer_scored["auto_value"],
                "passed": answer_scored["auto_passed"],
                "reason": answer_scored["auto_reason"],
            }
        )
    return results


def evaluate_pure(
    cases: list[dict[str, Any]],
    base_url: str,
    timeout: float,
    model_profile: str,
    instruction: str,
    retries: int,
    retry_delay: float,
) -> list[dict[str, Any]]:
    results = []
    for index, case in enumerate(cases, 1):
        print(f"[pure] {index}/{len(cases)} {case['id']} ...", flush=True)
        call = call_ask(
            base_url, case, "pure", timeout, model_profile, instruction, retries, retry_delay
        )
        response = call.get("response") or {}
        answer = str(response.get("answer") or "")
        results.append(
            {
                "id": case["id"],
                "mode": "pure",
                "category": case["category"],
                "query": case["query"],
                "success": response.get("success"),
                "http_status": call.get("http_status"),
                "elapsed_s": call.get("elapsed_s"),
                "backend_elapsed_ms": (
                    (response.get("meta") or {}).get("elapsed_ms")
                    if isinstance(response.get("meta"), dict)
                    else None
                ),
                "http_attempts": call.get("attempts") or [],
                "error": response.get("error"),
                "answer": answer,
                "reference": case["reference"],
                **extract_answer_value(answer, case["reference"]),
            }
        )
    return results


def summarize_agent(cases: list[dict[str, Any]], results: list[dict[str, Any]]) -> dict[str, Any]:
    passed = sum(1 for r in results if r.get("passed"))
    operator_passed = sum(1 for r in results if r.get("operator_passed"))
    by_category: dict[str, dict[str, int]] = {}
    for case, result in zip(cases, results):
        bucket = by_category.setdefault(case["category"], {"total": 0, "passed": 0})
        bucket["total"] += 1
        bucket["passed"] += int(bool(result.get("passed")))
    return {
        "total": len(results),
        "passed": passed,
        "accuracy": (passed / len(results)) if results else 0.0,
        "failed_ids": [r["id"] for r in results if not r.get("passed")],
        "operator_passed": operator_passed,
        "operator_accuracy": (operator_passed / len(results)) if results else 0.0,
        "operator_issue_ids": [r["id"] for r in results if not r.get("operator_passed")],
        "by_category": by_category,
    }


def summarize_timing(results: list[dict[str, Any]]) -> dict[str, Any]:
    values = [float(r["elapsed_s"]) for r in results if r.get("elapsed_s") is not None]
    if not values:
        return {}
    return {
        "count": len(values),
        "mean_s": round(statistics.mean(values), 3),
        "median_s": round(statistics.median(values), 3),
        "min_s": round(min(values), 3),
        "max_s": round(max(values), 3),
    }


def fmt_number(value: Any) -> str:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return str(value)
    if number == int(number):
        return str(int(number))
    if abs(number) >= 1_000_000:
        return f"{number:,.2f}"
    return f"{number:.6g}"


def reference_text(reference: dict[str, Any]) -> str:
    unit = reference["unit"]
    return (
        f"{fmt_number(reference['value'])} {unit}"
        f"（允许 {fmt_number(reference['min'])}–{fmt_number(reference['max'])} {unit}）"
    )


def render_agent_markdown(
    cases: list[dict[str, Any]],
    results: list[dict[str, Any]],
    summary: dict[str, Any],
    model_profile: str,
    model_name: str = "",
    enable_thinking: bool | None = None,
) -> str:
    model_line = f"模型 profile：`{model_profile or 'default'}`"
    if model_name:
        model_line += f" ｜ 实际模型：`{model_name}`"
    if enable_thinking is not None:
        model_line += f" ｜ 思考模式：{'开启' if enable_thinking else '关闭'}"
    lines = [
        "# Agent 最终回答数值核验",
        "",
        model_line,
        "",
        "判定方式：主准确率只比较 Agent 最终回答中提取的数值与参考范围。关键算子是否调用、结果是否超范围仅作流程标注，不影响主通过率。",
        "",
        "## 汇总",
        "",
        "| 最终回答通过 | 总数 | 准确率 |",
        "|---:|---:|---:|",
        f"| {summary['passed']} | {summary['total']} | {summary['accuracy'] * 100:.1f}% |",
    ]
    timing = summary.get("timing") or {}
    if timing:
        lines.extend(
            [
                "",
                (
                    f"耗时统计：平均 {timing.get('mean_s')} 秒，"
                    f"中位数 {timing.get('median_s')} 秒，"
                    f"最大 {timing.get('max_s')} 秒（脚本端总耗时，含重试）。"
                ),
            ]
        )
    lines.extend(
        [
            "",
            (
                f"关键算子合规：{summary.get('operator_passed', 0)}/{summary.get('total', 0)}"
                + (
                    "；未合规：" + "、".join(summary.get("operator_issue_ids") or [])
                    if summary.get("operator_issue_ids")
                    else ""
                )
            ),
        ]
    )
    lines.extend([
        "",
        "## 逐题",
        "",
        "| ID | 类别 | 参考范围 | Agent 最终回答提取 | 判定 | 关键算子 | 关键算子执行 | 耗时 (s) |",
        "|---|---|---|---|---|---|---|---|",
    ])
    for case, result in zip(cases, results):
        ref = case["reference"]
        if result.get("value") is None:
            actual = "未提取"
        else:
            actual = f"{fmt_number(result['value'])} {ref['unit']}"
        lines.append(
            "| {id} | {cat} | {ref} | {actual} | {verdict} | `{op}` | {operator_status} | {elapsed} |".format(
                id=case["id"],
                cat=case["category"],
                op=ref.get("operator", ""),
                ref=reference_text(ref),
                actual=actual,
                verdict="通过" if result.get("passed") else "不通过",
                operator_status=result.get("operator_status") or "—",
                elapsed=(
                    f"{float(result['elapsed_s']):.2f}"
                    if result.get("elapsed_s") is not None
                    else "—"
                ),
            )
        )
    failed = [r for r in results if not r.get("passed")]
    if failed:
        lines.extend(["", "## 未通过原因", ""])
        for item in failed:
            reason = item.get("reason") or item.get("error") or "unknown"
            lines.append(f"- **{item['id']}**：{reason}")
    operator_issues = [r for r in results if not r.get("operator_passed")]
    if operator_issues:
        lines.extend(["", "## 关键算子标注（不影响主准确率）", ""])
        for item in operator_issues:
            lines.append(
                f"- **{item['id']}**：{item.get('operator_status') or item.get('operator_reason') or '未合规'}"
            )
    return "\n".join(lines) + "\n"


def md_cell(value: Any) -> str:
    return str(value or "").replace("|", "\\|").replace("\n", "<br>")


def render_pure_markdown(
    cases: list[dict[str, Any]],
    results: list[dict[str, Any]],
    model_profile: str,
    model_name: str = "",
    enable_thinking: bool | None = None,
) -> str:
    by_id = {r["id"]: r for r in results}
    model_line = f"模型 profile：`{model_profile or 'default'}`"
    if model_name:
        model_line += f" ｜ 实际模型：`{model_name}`"
    if enable_thinking is not None:
        model_line += f" ｜ 思考模式：{'开启' if enable_thinking else '关闭'}"
    lines = [
        "# 纯 LLM 回答人工核对清单",
        "",
        model_line,
        "",
        "“自动提取 / 自动判定”只是辅助，最终以人工核对为准。请根据“参考答案（允许区间）”核对“纯 LLM 回答”，在“人工判定”列填写“通过”或“不通过”，可在备注中记录原因。",
        "",
        "| ID | 类别 | 题目 | 参考答案（允许区间） | 自动提取 | 自动判定（辅助） | 纯 LLM 回答 | 耗时 (s) | 人工判定 | 备注 |",
        "|---|---|---|---|---|---|---|---|---|---|",
    ]
    for case in cases:
        result = by_id.get(case["id"], {})
        answer = result.get("answer") or ""
        if not answer and result.get("error"):
            answer = f"[接口错误] {result['error']}"
        auto_value = result.get("auto_value")
        if auto_value is None:
            auto_text = "未提取"
            auto_verdict = "—"
        else:
            auto_text = f"{fmt_number(auto_value)} {case['reference']['unit']}"
            auto_verdict = "通过" if result.get("auto_passed") else "不通过"
            if result.get("auto_ambiguous") or result.get("auto_fallback_without_unit"):
                auto_verdict += "（需人工确认）"
        lines.append(
            "| {id} | {cat} | {query} | {ref} | {auto_text} | {auto_verdict} | {answer} | {elapsed} |  |  |".format(
                id=case["id"],
                cat=md_cell(case["category"]),
                query=md_cell(case["query"]),
                ref=md_cell(reference_text(case["reference"])),
                auto_text=md_cell(auto_text),
                auto_verdict=md_cell(auto_verdict),
                answer=md_cell(answer),
                elapsed=(
                    f"{float(result['elapsed_s']):.2f}"
                    if result.get("elapsed_s") is not None
                    else "—"
                ),
            )
        )
    return "\n".join(lines) + "\n"


def write_pure_csv(
    path: Path,
    cases: list[dict[str, Any]],
    results: list[dict[str, Any]],
) -> None:
    by_id = {r["id"]: r for r in results}
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(
            handle,
            fieldnames=[
                "id",
                "category",
                "question",
                "reference_value",
                "reference_min",
                "reference_max",
                "reference_unit",
                "auto_extracted",
                "auto_verdict",
                "pure_llm_answer",
                "elapsed_s",
                "backend_elapsed_ms",
                "manual_verdict",
                "notes",
            ],
        )
        writer.writeheader()
        for case in cases:
            result = by_id.get(case["id"], {})
            answer = result.get("answer") or ""
            if not answer and result.get("error"):
                answer = f"[接口错误] {result['error']}"
            ref = case["reference"]
            auto_value = result.get("auto_value")
            writer.writerow(
                {
                    "id": case["id"],
                    "category": case["category"],
                    "question": case["query"],
                    "reference_value": ref["value"],
                    "reference_min": ref["min"],
                    "reference_max": ref["max"],
                    "reference_unit": ref["unit"],
                    "auto_extracted": "" if auto_value is None else auto_value,
                    "auto_verdict": (
                        ""
                        if auto_value is None
                        else ("通过" if result.get("auto_passed") else "不通过")
                    ),
                    "pure_llm_answer": answer,
                    "elapsed_s": result.get("elapsed_s"),
                    "backend_elapsed_ms": result.get("backend_elapsed_ms"),
                    "manual_verdict": "",
                    "notes": "",
                }
            )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cases", type=Path, default=DEFAULT_CASES)
    parser.add_argument("--base-url", default="http://127.0.0.1:8000")
    parser.add_argument("--model-profile", default="")
    parser.add_argument("--modes", choices=["agent", "pure", "both"], default="both")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--ids", default="", help="comma-separated case IDs")
    parser.add_argument("--timeout", type=float, default=600.0)
    parser.add_argument("--retries", type=int, default=2, help="retries after interface errors")
    parser.add_argument("--retry-delay", type=float, default=3.0)
    parser.add_argument("--agent-output", type=Path, default=None)
    parser.add_argument("--agent-report", type=Path, default=None)
    parser.add_argument("--pure-output", type=Path, default=None)
    parser.add_argument("--pure-manual", type=Path, default=None)
    parser.add_argument("--pure-csv", type=Path, default=None)
    args = parser.parse_args()

    healthy, detail = check_backend(args.base_url)
    if not healthy:
        print(f"Backend unavailable at {args.base_url}/health: {detail}")
        print("Start the backend first, then rerun this script.")
        return 3
    profile_data: dict[str, Any] = {}
    try:
        profile_data = fetch_model_profiles(args.base_url)
    except Exception as exc:  # noqa: BLE001
        if args.model_profile:
            print(f"Warning: 无法校验模型 profile：{exc}")
    profiles = list(profile_data.get("profiles") or [])
    default_profile = str(profile_data.get("default_profile") or "default")
    selected_id = str(args.model_profile or default_profile or "default")
    if args.model_profile and profiles:
        ids = {str(p.get("id")) for p in profiles}
        if args.model_profile not in ids:
            print(
                f"未知的模型 profile：{args.model_profile}。"
                "脚本的 --model-profile 需要填 profile 的 id，不是模型名。"
            )
            matched = [
                p for p in profiles
                if p.get("model") == args.model_profile or p.get("label") == args.model_profile
            ]
            if matched:
                print(
                    "该值是模型名/label，对应 profile id："
                    + ", ".join(str(p.get("id")) for p in matched)
                )
            print("可用 profile：")
            for profile in profiles:
                print(f"  {profile.get('id')}  model={profile.get('model')}")
            return 4
    selected_profile = next(
        (p for p in profiles if str(p.get("id")) == selected_id),
        None,
    )
    selected_model = str((selected_profile or {}).get("model") or "")
    selected_thinking = (
        selected_profile.get("enable_thinking")
        if isinstance(selected_profile, dict)
        else None
    )
    if selected_thinking is None and isinstance(selected_profile, dict):
        effort = selected_profile.get("reasoning_effort")
        if isinstance(effort, str) and effort.strip().lower() == "none":
            selected_thinking = False
        elif isinstance(effort, str) and effort.strip():
            selected_thinking = True
    tag = safe_filename_part(selected_model or selected_id)
    if args.agent_output is None:
        args.agent_output = ROOT / f"reports/final/numeric_accuracy_30-{tag}-agent-results.json"
    if args.agent_report is None:
        args.agent_report = ROOT / f"reports/final/numeric_accuracy_30-{tag}-agent-results.md"
    if args.pure_output is None:
        args.pure_output = ROOT / f"reports/final/numeric_accuracy_30-{tag}-pure-answers.json"
    if args.pure_manual is None:
        args.pure_manual = ROOT / f"reports/final/numeric_accuracy_30-{tag}-pure-manual-review.md"
    if args.pure_csv is None:
        args.pure_csv = ROOT / f"reports/final/numeric_accuracy_30-{tag}-pure-manual-review.csv"

    spec = json.loads(args.cases.read_text(encoding="utf-8"))
    all_cases = spec["cases"]
    selected_ids = [x.strip() for x in args.ids.split(",") if x.strip()]
    cases = [c for c in all_cases if not selected_ids or c["id"] in selected_ids]
    if args.limit > 0:
        cases = cases[: args.limit]
    if not cases:
        print("No cases selected.")
        return 2
    for case in cases:
        ref = case.get("reference") or {}
        if not ref.get("operator"):
            raise ValueError(f"{case['id']} missing reference.operator")

    modes = ["agent", "pure"] if args.modes == "both" else [args.modes]
    instruction = str(spec.get("answer_instruction") or "")
    output_paths: dict[str, Path] = {}

    if "agent" in modes:
        agent_results = evaluate_agent(
            cases,
            args.base_url,
            args.timeout,
            args.model_profile,
            instruction,
            args.retries,
            args.retry_delay,
        )
        summary = summarize_agent(cases, agent_results)
        summary["timing"] = summarize_timing(agent_results)
        args.agent_output.parent.mkdir(parents=True, exist_ok=True)
        args.agent_output.write_text(
            json.dumps(
                {
                    "spec": spec.get("name"),
                    "mode": "agent",
                    "base_url": args.base_url,
                    "model_profile": selected_id,
                    "model": selected_model,
                    "enable_thinking": selected_thinking,
                    "case_count": len(cases),
                    "summary": summary,
                    "results": agent_results,
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
        args.agent_report.parent.mkdir(parents=True, exist_ok=True)
        args.agent_report.write_text(
            render_agent_markdown(
                cases,
                agent_results,
                summary,
                selected_id,
                selected_model,
                selected_thinking,
            ),
            encoding="utf-8",
        )
        print(f"\nAgent summary: {summary['passed']}/{summary['total']} = {summary['accuracy'] * 100:.1f}%")
        output_paths["agent_json"] = args.agent_output
        output_paths["agent_report"] = args.agent_report

    if "pure" in modes:
        pure_results = evaluate_pure(
            cases,
            args.base_url,
            args.timeout,
            args.model_profile,
            instruction,
            args.retries,
            args.retry_delay,
        )
        pure_auto_passed = sum(1 for r in pure_results if r.get("auto_passed"))
        pure_summary = {
            "total": len(pure_results),
            "auto_passed": pure_auto_passed,
            "auto_accuracy": (
                pure_auto_passed / len(pure_results) if pure_results else 0.0
            ),
            "note": "自动提取仅作辅助，最终以人工核对为准。",
        }
        pure_summary["timing"] = summarize_timing(pure_results)
        args.pure_output.parent.mkdir(parents=True, exist_ok=True)
        args.pure_output.write_text(
            json.dumps(
                {
                    "spec": spec.get("name"),
                    "mode": "pure",
                    "base_url": args.base_url,
                    "model_profile": selected_id,
                    "model": selected_model,
                    "enable_thinking": selected_thinking,
                    "case_count": len(cases),
                    "summary": pure_summary,
                    "note": "纯 LLM 回答自动提取仅作辅助，最终需人工核对。",
                    "results": pure_results,
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
        args.pure_manual.parent.mkdir(parents=True, exist_ok=True)
        args.pure_manual.write_text(
            render_pure_markdown(
                cases,
                pure_results,
                selected_id,
                selected_model,
                selected_thinking,
            ),
            encoding="utf-8",
        )
        write_pure_csv(args.pure_csv, cases, pure_results)
        print(
            f"Pure LLM answers written for manual review ({len(pure_results)} cases); "
            f"auxiliary auto-check: {pure_auto_passed}/{len(pure_results)}"
        )
        output_paths["pure_json"] = args.pure_output
        output_paths["pure_manual"] = args.pure_manual
        output_paths["pure_csv"] = args.pure_csv

    print("\nFiles:")
    for label, path in output_paths.items():
        print(f"  {label}: {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
