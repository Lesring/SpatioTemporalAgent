"""FastAPI 服务：B↔C 锁定接口。

端点：
- GET  /health              健康检查 + 线程池状态
- GET  /v1/operators        可用算子列表（C 可展示）
- GET  /v1/knowledge        当前运行知识库条目（只读）
- POST /v1/ask              单条：{id, query} → AgentResponse
- POST /v1/ask/batch        批量：{items:[{id,query},...]} → {results:[...]}
- GET  /v1/stats            执行器累计统计

问答端点可用 X-Agent-Tool-Mode 请求头选择逐步串行、同轮串行或同轮并行；
旧的 X-Agent-Parallel-Tools 布尔请求头仍兼容。
可选 session_id（T8）写入请求体，不改变锁定响应字段；省略时行为与旧版一致。
批量请求走 ThreadPoolExecutor，响应按 id 回填，结构固定。

【自主实现】
FastAPI 路由、请求校验、批量并发、请求头开关、CORS 和响应组装。

【第三方依赖】
FastAPI、Pydantic、uvicorn。
"""

from __future__ import annotations

import json
import os
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any, Optional

from fastapi import FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from ..agent.executor import TaskExecutor
from ..agent.llm_client import LLMClient
from ..agent.logging_utils import get_logger, setup_logging
from ..agent.schema import SCHEMA_VERSION, empty_failed_response
from ..agent.session_memory import DEFAULT_MAX_TURNS
from ..agent.spatio_temporal_agent import TOOL_MODES, resolve_tool_mode
from ..operators.registry import get_all_schemas, list_operator_names

logger = get_logger()

# 默认线程池大小：LLM 多为 IO 等待，4~8 较稳；可用环境变量覆盖
_DEFAULT_MAX_WORKERS = int(os.environ.get("AGENT_MAX_WORKERS", "4"))
_MAX_BATCH_SIZE = int(os.environ.get("AGENT_MAX_BATCH_SIZE", "50"))
_SESSION_MAX_TURNS = int(os.environ.get("AGENT_SESSION_MAX_TURNS", str(DEFAULT_MAX_TURNS)))


class AskRequest(BaseModel):
    id: str = Field(..., description="请求唯一 id，响应原样带回")
    query: str = Field(..., description="自然语言任务")
    # T8：可选；省略时与 schema 1.0 旧客户端完全兼容
    session_id: Optional[str] = Field(
        default=None,
        description="可选会话 id；传入则启用多轮记忆，不改变锁定响应外层字段",
    )


class BatchAskRequest(BaseModel):
    items: list[AskRequest] = Field(..., min_length=1)


class HealthResponse(BaseModel):
    status: str
    schema_version: str
    model: str
    max_workers: int
    operators: list[str]
    stats: dict[str, int]


def _resolve_config_path() -> Path:
    env = os.environ.get("AGENT_CONFIG")
    if env:
        return Path(env)
    return Path(__file__).resolve().parent.parent / "config.json"


def _load_model_profiles(cfg_path: Path) -> tuple[list[dict[str, Any]], str]:
    """读取配置中的模型 profile；顶层单模型配置自动成为 default profile。

    支持两种写法：
    - 旧配置：只有 api_base / api_key / model，自动生成 id=default 的 profile；
    - 新配置：在 model_profiles 中增加命名 profile，顶层配置仍作为 default 保留。
    返回值只包含后端需要的字段；API Key 不会通过 /v1/model-profiles 暴露。
    """
    if not cfg_path.exists():
        raise ValueError(f"配置文件不存在：{cfg_path}")
    try:
        cfg = json.loads(cfg_path.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"无法读取模型配置 {cfg_path}: {exc}") from exc

    profiles: list[dict[str, Any]] = []
    seen: set[str] = set()

    def add(pid: str, raw: dict[str, Any], fallback_label: str) -> None:
        pid = str(pid).strip()
        if not pid:
            raise ValueError("模型 profile id 不能为空")
        if pid in seen:
            raise ValueError(f"模型 profile id 重复：{pid}")
        api_base = str(raw.get("api_base") or "").strip()
        api_key = str(raw.get("api_key") or "").strip()
        model = str(raw.get("model") or "").strip()
        if not api_base or not api_key or not model:
            raise ValueError(
                f"模型 profile {pid} 缺少 api_base / api_key / model；"
                "本地 Ollama 可把 api_key 设为任意非空占位符"
            )
        enable_thinking = raw.get("enable_thinking")
        if enable_thinking is not None and not isinstance(enable_thinking, bool):
            raise ValueError(
                f"模型 profile {pid} 的 enable_thinking 必须是 true 或 false"
            )
        reasoning_effort = raw.get("reasoning_effort")
        if reasoning_effort is not None and not isinstance(reasoning_effort, str):
            raise ValueError(
                f"模型 profile {pid} 的 reasoning_effort 必须是字符串"
            )
        profiles.append(
            {
                "id": pid,
                "label": str(raw.get("label") or fallback_label or model).strip(),
                "api_base": api_base,
                "api_key": api_key,
                "model": model,
                **(
                    {"enable_thinking": enable_thinking}
                    if enable_thinking is not None
                    else {}
                ),
                **(
                    {"reasoning_effort": reasoning_effort.strip()}
                    if isinstance(reasoning_effort, str) and reasoning_effort.strip()
                    else {}
                ),
            }
        )
        seen.add(pid)

    top = {
        "api_base": cfg.get("api_base"),
        "api_key": cfg.get("api_key"),
        "model": cfg.get("model"),
        "enable_thinking": cfg.get("enable_thinking"),
        "reasoning_effort": cfg.get("reasoning_effort"),
    }
    raw_profiles = cfg.get("model_profiles") or {}
    if not isinstance(raw_profiles, dict):
        raise ValueError("model_profiles 必须是对象")
    # 顶层配置作为 default；如果用户在 model_profiles 中显式写了 default，
    # 以显式 profile 为准，避免重复 id。
    if any(top.values()) and "default" not in raw_profiles:
        add("default", top, str(top.get("model") or "默认模型"))
    for pid, raw in raw_profiles.items():
        if not isinstance(raw, dict):
            raise ValueError(f"模型 profile {pid} 必须是对象")
        add(pid, raw, str(raw.get("model") or pid))

    if not profiles:
        raise ValueError("配置中未找到任何模型 profile")
    default_id = str(cfg.get("default_profile") or "").strip()
    if not default_id:
        default_id = "default" if "default" in seen else profiles[0]["id"]
    if default_id not in seen:
        raise ValueError(f"default_profile 指向不存在的 profile：{default_id}")
    return profiles, default_id


def _parse_optional_bool(raw: Optional[str], label: str = "X-Agent-Experience-Path") -> Optional[bool]:
    if raw is None:
        return None
    v = raw.strip().lower()
    if v in ("1", "true", "yes", "on"):
        return True
    if v in ("0", "false", "no", "off"):
        return False
    raise HTTPException(
        status_code=400,
        detail=f"{label} 应为 1/true 或 0/false",
    )


def _parse_optional_int(raw: Optional[str], label: str) -> Optional[int]:
    if raw is None:
        return None
    try:
        value = int(raw.strip())
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f"{label} 应为非负整数") from exc
    if value < 0:
        raise HTTPException(status_code=400, detail=f"{label} 应为非负整数")
    return value


def _request_tool_mode(
    executor: TaskExecutor,
    tool_mode: Optional[str],
    parallel_tools: Optional[bool],
) -> str:
    if tool_mode is not None and parallel_tools is not None:
        raise HTTPException(
            status_code=400,
            detail="X-Agent-Tool-Mode 与旧版 X-Agent-Parallel-Tools 不能同时指定",
        )
    default_parallel = bool(
        getattr(getattr(executor, "agent", None), "parallel_tools", True)
    )
    try:
        return resolve_tool_mode(tool_mode, parallel_tools, default_parallel)
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail=f"X-Agent-Tool-Mode 必须是以下之一：{', '.join(TOOL_MODES)}",
        ) from exc


def create_app(
    executor: Optional[TaskExecutor] = None,
    max_workers: int = _DEFAULT_MAX_WORKERS,
) -> FastAPI:
    setup_logging(os.environ.get("AGENT_LOG_LEVEL", "INFO"))

    app = FastAPI(
        title="Spatio-Temporal Agent API",
        description="成员 B：Agent 核心层 HTTP 接口（schema_version=" + SCHEMA_VERSION + "）",
        version=SCHEMA_VERSION,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    state: dict[str, Any] = {
        "executor": executor,
        "executors": {},
        "profiles": [],
        "default_profile": "default",
        "pool": None,
        "max_workers": max(1, max_workers),
        "model": "",
    }

    @app.on_event("startup")
    def _startup() -> None:
        if state["executor"] is None:
            cfg = _resolve_config_path()
            try:
                profiles, default_id = _load_model_profiles(cfg)
            except ValueError as e:
                logger.error("LLM 配置失败: %s", e)
                raise RuntimeError(str(e)) from e
            parallel = os.environ.get("AGENT_PARALLEL_TOOLS", "1").strip() not in (
                "0", "false", "False", "no",
            )
            workers = int(os.environ.get("AGENT_TOOL_WORKERS", "8"))
            max_corrections = int(os.environ.get("AGENT_MAX_CORRECTIONS", "1"))
            state["profiles"] = [
                {
                    "id": p["id"],
                    "label": p["label"],
                    "model": p["model"],
                    "enable_thinking": p.get("enable_thinking"),
                    "reasoning_effort": p.get("reasoning_effort"),
                }
                for p in profiles
            ]
            state["default_profile"] = default_id
            for p in profiles:
                llm = LLMClient(
                    api_base=p["api_base"],
                    api_key=p["api_key"],
                    model=p["model"],
                    enable_thinking=p.get("enable_thinking"),
                    reasoning_effort=p.get("reasoning_effort"),
                )
                state["executors"][p["id"]] = TaskExecutor(
                    llm=llm,
                    parallel_tools=parallel,
                    parallel_workers=workers,
                    max_corrections=max_corrections,
                    session_max_turns=_SESSION_MAX_TURNS,
                )
            state["executor"] = state["executors"][default_id]
            state["model"] = state["executor"].llm.model
            logger.info(
                "TaskExecutor ready model=%s profiles=%s parallel_tools=%s tool_workers=%s "
                "max_corrections=%s config=%s",
                state["model"], [p["id"] for p in profiles], parallel, workers,
                max_corrections, cfg,
            )
        else:
            state["model"] = getattr(state["executor"].llm, "model", "")
            state["executors"] = {"default": state["executor"]}
            state["profiles"] = [
                {
                    "id": "default",
                    "label": state["model"] or "默认模型",
                    "model": state["model"],
                }
            ]
            state["default_profile"] = "default"
        state["pool"] = ThreadPoolExecutor(
            max_workers=state["max_workers"],
            thread_name_prefix="agent-worker",
        )
        logger.info("thread pool started max_workers=%s", state["max_workers"])

    @app.on_event("shutdown")
    def _shutdown() -> None:
        pool = state.get("pool")
        if pool is not None:
            pool.shutdown(wait=False, cancel_futures=True)

    def _exec() -> TaskExecutor:
        return _exec_profile(None)[0]

    def _exec_profile(profile_id: Optional[str]) -> tuple[TaskExecutor, str]:
        pid = str(profile_id or state.get("default_profile") or "default").strip()
        if not pid:
            pid = state.get("default_profile") or "default"
        ex = state.get("executors", {}).get(pid)
        if ex is None:
            raise HTTPException(
                status_code=400,
                detail=f"未知的模型 profile：{pid}",
            )
        return ex, pid

    @app.get("/health", response_model=HealthResponse)
    def health() -> HealthResponse:
        ex = state.get("executor")
        return HealthResponse(
            status="ok" if ex is not None else "starting",
            schema_version=SCHEMA_VERSION,
            model=state.get("model") or "",
            max_workers=state["max_workers"],
            operators=list_operator_names(),
            stats=ex.stats if ex else {},
        )

    @app.get("/v1/model-profiles")
    def model_profiles() -> dict:
        """可选模型列表：只返回 id / label / model，不返回 API Key。"""
        return {
            "schema_version": SCHEMA_VERSION,
            "default_profile": state.get("default_profile") or "default",
            "profiles": list(state.get("profiles") or []),
        }

    @app.get("/v1/operators")
    def operators() -> dict:
        return {
            "schema_version": SCHEMA_VERSION,
            "operators": list_operator_names(),
            "schemas": get_all_schemas(),
        }

    @app.get("/v1/knowledge")
    def knowledge() -> dict:
        items = _exec().knowledge_items
        return {
            "schema_version": SCHEMA_VERSION,
            "count": len(items),
            "items": items,
        }

    @app.get("/v1/stats")
    def stats() -> dict:
        return {
            "schema_version": SCHEMA_VERSION,
            "stats": _exec().stats,
            "max_workers": state["max_workers"],
        }

    @app.post("/v1/ask")
    def ask(
        body: AskRequest,
        model_profile: Optional[str] = Header(
            default=None,
            alias="X-Agent-Model-Profile",
            description="可选：模型 profile id，例如 qwen-7b；省略时使用 default_profile",
        ),
        tool_mode: Optional[str] = Header(
            default=None,
            alias="X-Agent-Tool-Mode",
            description="step_serial | batch_serial | batch_parallel；省略时使用服务启动配置",
        ),
        parallel_tools: Optional[bool] = Header(
            default=None,
            alias="X-Agent-Parallel-Tools",
            description="旧版兼容请求头；false 映射逐步串行，true 映射同轮并行",
        ),
        experience_path: Optional[str] = Header(
            default=None,
            alias="X-Agent-Experience-Path",
            description="可选：1/true 强制开启经验快路径，0/false 强制关闭；省略则跟环境变量 AGENT_EXPERIENCE_PATH",
        ),
        knowledge: Optional[str] = Header(
            default=None,
            alias="X-Agent-Knowledge",
            description="可选实验开关：1/true 使用知识库上下文（默认），0/false 关闭 RAG",
        ),
        pure_llm: Optional[str] = Header(
            default=None,
            alias="X-Agent-Pure-LLM",
            description="可选实验开关：1/true 纯 LLM 基线（无工具、无知识库、无经验路径）",
        ),
        max_corrections_header: Optional[str] = Header(
            default=None,
            alias="X-Agent-Max-Corrections",
            description="可选实验覆盖：本次请求的 llm 类错误最多修正次数（非负整数）",
        ),
    ) -> dict:
        ex, profile_id = _exec_profile(model_profile)
        mode = _request_tool_mode(ex, tool_mode, parallel_tools)
        use_exp = _parse_optional_bool(experience_path)
        use_knowledge = _parse_optional_bool(knowledge, "X-Agent-Knowledge")
        pure = _parse_optional_bool(pure_llm, "X-Agent-Pure-LLM")
        max_corrections = _parse_optional_int(
            max_corrections_header, "X-Agent-Max-Corrections"
        )
        extra: dict = {}
        if use_knowledge is not None:
            extra["use_knowledge"] = use_knowledge
        if pure is not None:
            extra["use_tools"] = not pure
            if pure:
                use_exp = False
        if max_corrections is not None:
            extra["max_corrections"] = max_corrections
        result = ex.run(
            body.id,
            body.query,
            tool_mode=mode,
            session_id=body.session_id,
            use_experience=use_exp,
            **extra,
        )
        data = result.to_dict()
        data.setdefault("meta", {})["model_profile"] = profile_id
        return data

    @app.post("/v1/ask/batch")
    def ask_batch(
        body: BatchAskRequest,
        model_profile: Optional[str] = Header(
            default=None,
            alias="X-Agent-Model-Profile",
            description="可选：本批所有任务使用的模型 profile id；省略时使用 default_profile",
        ),
        tool_mode: Optional[str] = Header(
            default=None,
            alias="X-Agent-Tool-Mode",
            description="step_serial | batch_serial | batch_parallel；对本批所有任务生效",
        ),
        parallel_tools: Optional[bool] = Header(
            default=None,
            alias="X-Agent-Parallel-Tools",
            description="旧版兼容请求头；false 映射逐步串行，true 映射同轮并行",
        ),
        experience_path: Optional[str] = Header(
            default=None,
            alias="X-Agent-Experience-Path",
            description="可选：对本批强制开/关经验快路径",
        ),
        knowledge: Optional[str] = Header(
            default=None,
            alias="X-Agent-Knowledge",
            description="可选实验开关：对本批关闭/开启知识库上下文",
        ),
        pure_llm: Optional[str] = Header(
            default=None,
            alias="X-Agent-Pure-LLM",
            description="可选实验开关：对本批启用纯 LLM 基线",
        ),
        max_corrections_header: Optional[str] = Header(
            default=None,
            alias="X-Agent-Max-Corrections",
            description="可选实验覆盖：对本批覆盖最大修正次数",
        ),
    ) -> dict:
        if len(body.items) > _MAX_BATCH_SIZE:
            raise HTTPException(
                status_code=400,
                detail=f"batch size {len(body.items)} exceeds max {_MAX_BATCH_SIZE}",
            )
        pool: ThreadPoolExecutor = state["pool"]
        ex, profile_id = _exec_profile(model_profile)
        mode = _request_tool_mode(ex, tool_mode, parallel_tools)
        use_exp = _parse_optional_bool(experience_path)
        use_knowledge = _parse_optional_bool(knowledge, "X-Agent-Knowledge")
        pure = _parse_optional_bool(pure_llm, "X-Agent-Pure-LLM")
        max_corrections = _parse_optional_int(
            max_corrections_header, "X-Agent-Max-Corrections"
        )
        extra: dict = {}
        if use_knowledge is not None:
            extra["use_knowledge"] = use_knowledge
        if pure is not None:
            extra["use_tools"] = not pure
            if pure:
                use_exp = False
        if max_corrections is not None:
            extra["max_corrections"] = max_corrections

        # 校验 id 唯一
        ids = [it.id for it in body.items]
        if len(ids) != len(set(ids)):
            raise HTTPException(status_code=400, detail="batch items 中 id 必须唯一")

        futures = {
            pool.submit(
                ex.run,
                it.id,
                it.query,
                tool_mode=mode,
                session_id=it.session_id,
                use_experience=use_exp,
                **extra,
            ): it.id
            for it in body.items
        }
        by_id: dict[str, dict] = {}
        for fut in as_completed(futures):
            rid = futures[fut]
            try:
                item = fut.result().to_dict()
                item.setdefault("meta", {})["model_profile"] = profile_id
                by_id[rid] = item
            except Exception as exc:
                logger.exception("batch item failed id=%s", rid)
                failed = empty_failed_response(
                    rid, f"{type(exc).__name__}: {exc}"
                )
                failed.meta["tool_mode"] = mode
                failed.meta["model_profile"] = profile_id
                by_id[rid] = failed.to_dict()

        # 按请求顺序返回，保证前端可对位渲染
        results = [by_id[it.id] for it in body.items]
        return {
            "schema_version": SCHEMA_VERSION,
            "count": len(results),
            "results": results,
        }

    return app


def main() -> None:
    """uvicorn 启动入口：python -m spatio_temporal_agent.api.server"""
    import uvicorn

    host = os.environ.get("AGENT_HOST", "0.0.0.0")
    port = int(os.environ.get("AGENT_PORT", "8000"))
    workers_env = os.environ.get("AGENT_MAX_WORKERS", str(_DEFAULT_MAX_WORKERS))
    logger.info("starting API host=%s port=%s max_workers=%s", host, port, workers_env)
    uvicorn.run(
        "spatio_temporal_agent.api.server:create_app",
        factory=True,
        host=host,
        port=port,
        reload=False,
    )


if __name__ == "__main__":
    main()
