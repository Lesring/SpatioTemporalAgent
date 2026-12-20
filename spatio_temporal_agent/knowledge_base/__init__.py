"""领域知识库模块。

当前实现为离线 BM25 检索（RAG 的轻量版本）：
1. 对查询和条目做中文 2-gram、英文/数字分词；
2. 字段权重：标题 3、关键词 2、描述 1；
3. 用 BM25 计算相关度，返回前 top_k 条，供 B 注入 system prompt。

同时保留旧的字段加权检索（search_weighted），只用于离线对照。
知识库内容由 data/knowledge_items.json 加载。

【自主实现】
中文 2-gram + 英文/数字分词、字段权重、BM25 排序和上下文拼装。

【第三方依赖】
无。
"""

import json
import math
import os
import re

# 知识库数据路径（相对于项目根目录）
_KNOWLEDGE_DATA_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "data",
    "knowledge_items.json",
)

# 只保留中文连续片段、英文单词和数字；标点、空格在这里被丢弃
_TOKEN_RE = re.compile(r"[\u4e00-\u9fff]+|[a-zA-Z0-9]+")
_CJK_RE = re.compile(r"[\u4e00-\u9fff]+")

# 高频但区分度低的词；不清除会让“计算/之间/是否”等词把无关条目排上来
_STOPWORDS = {
    "的", "了", "在", "是", "和", "与", "及", "或", "从", "到", "对", "为",
    "把", "被", "请", "帮", "给", "我", "你", "他", "她", "它",
    "一个", "两个", "一下", "可以", "能否", "是否", "什么", "怎么", "如何",
    "多少", "哪里", "哪个", "哪些", "这个", "那个", "之间", "时候", "现在",
    "计算", "查询", "告诉", "结果", "然后", "以及",
    "the", "a", "an", "of", "to", "in", "on", "for", "and", "or", "is",
    "are", "what", "how", "please", "calculate", "compute",
}

# BM25 参数与字段权重；C 端 js/core/kb.js 需要保持同一口径
BM25_K1 = 1.2
BM25_B = 0.75
FIELD_WEIGHTS = {"title": 3, "keywords": 2, "description": 1}


class KnowledgeBase:
    """离线 BM25 领域知识库。"""

    def __init__(self, data_path: str = _KNOWLEDGE_DATA_PATH):
        self._items: list[dict] = []
        self._documents: list[tuple[dict, dict[str, float], int]] = []
        self._df: dict[str, int] = {}
        self._avgdl: float = 1.0
        self._load(data_path)

    def _load(self, path: str) -> None:
        if not os.path.exists(path):
            self._items = []
            self._build_index()
            return
        with open(path, encoding="utf-8") as f:
            self._items = json.load(f)
        self._build_index()

    def _build_index(self) -> None:
        """预计算每条文档的加权词频、长度和语料级 df。"""
        self._documents = []
        self._df = {}
        total_length = 0

        for item in self._items:
            title_tokens = self._tokenize(item.get("title", ""))
            keyword_tokens = self._tokenize(
                " ".join(str(keyword) for keyword in item.get("keywords", []))
            )
            description_tokens = self._tokenize(item.get("description", ""))

            tf: dict[str, float] = {}
            for token in title_tokens:
                tf[token] = tf.get(token, 0.0) + FIELD_WEIGHTS["title"]
            for token in keyword_tokens:
                tf[token] = tf.get(token, 0.0) + FIELD_WEIGHTS["keywords"]
            for token in description_tokens:
                tf[token] = tf.get(token, 0.0) + FIELD_WEIGHTS["description"]

            doc_length = (
                FIELD_WEIGHTS["title"] * len(title_tokens)
                + FIELD_WEIGHTS["keywords"] * len(keyword_tokens)
                + FIELD_WEIGHTS["description"] * len(description_tokens)
            )
            total_length += doc_length
            for token in tf:
                self._df[token] = self._df.get(token, 0) + 1
            self._documents.append((item, tf, doc_length))

        self._avgdl = total_length / len(self._documents) if self._documents else 1.0

    @property
    def all_items(self) -> list[dict]:
        return self._items

    def search(self, query: str, top_k: int = 3) -> list[dict]:
        """返回 BM25 相关度最高的前 top_k 条知识条目。"""
        if not self._documents or top_k <= 0:
            return []

        query_tokens = set(self._tokenize(query))
        if not query_tokens:
            return []

        total_docs = len(self._documents)
        scored: list[tuple[float, dict]] = []
        for item, tf, doc_length in self._documents:
            score = 0.0
            length_norm = (
                1.0 - BM25_B + BM25_B * (doc_length / self._avgdl if self._avgdl else 1.0)
            )
            for token in query_tokens:
                frequency = tf.get(token, 0.0)
                if frequency <= 0:
                    continue
                df = self._df.get(token, 0)
                idf = math.log(1.0 + (total_docs - df + 0.5) / (df + 0.5))
                denominator = frequency + BM25_K1 * length_norm
                score += idf * (frequency * (BM25_K1 + 1.0) / denominator)
            if score > 0:
                scored.append((score, item))

        scored.sort(key=lambda pair: (-pair[0], pair[1].get("title", "")))
        return [item for _, item in scored[:top_k]]

    def search_weighted(self, query: str, top_k: int = 3) -> list[dict]:
        """旧版字段加权检索，只用于与 BM25 做离线对照。"""
        if not self._items or top_k <= 0:
            return []

        query_tokens = set(self._tokenize(query))
        if not query_tokens:
            return []

        scored: list[tuple[int, dict]] = []
        for item in self._items:
            title_tokens = set(self._tokenize(item.get("title", "")))
            keyword_tokens: set[str] = set()
            for keyword in item.get("keywords", []):
                keyword_tokens.update(self._tokenize(keyword))
            description_tokens = set(self._tokenize(item.get("description", "")))
            score = (
                3 * len(query_tokens & title_tokens)
                + 2 * len(query_tokens & keyword_tokens)
                + len(query_tokens & description_tokens)
            )
            if score > 0:
                scored.append((score, item))

        scored.sort(key=lambda pair: (-pair[0], pair[1].get("title", "")))
        return [item for _, item in scored[:top_k]]

    def build_context(self, query: str, top_k: int = 3) -> str:
        """为 LLM 提示词构建检索增强的上下文块。"""
        results = self.search(query, top_k=top_k)
        if not results:
            return "（暂无相关领域知识）"
        lines = []
        for i, item in enumerate(results, 1):
            lines.append(
                f"[{i}] {item['title']}\n"
                f"    描述: {item.get('description', '')}\n"
                f"    关键词: {', '.join(item.get('keywords', []))}"
            )
            if item.get("operator"):
                lines.append(f"    适用算子: {item['operator']}")
        return "\n".join(lines)

    @staticmethod
    def _tokenize(text: str) -> list[str]:
        """中文 2-gram + 英文/数字分词，去掉停用词。"""
        if not isinstance(text, str) or not text.strip():
            return []

        tokens: list[str] = []
        for run in _TOKEN_RE.findall(text.lower()):
            if _CJK_RE.fullmatch(run):
                if len(run) == 1:
                    tokens.append(run)
                else:
                    tokens.extend(run[i : i + 2] for i in range(len(run) - 1))
            else:
                tokens.append(run)

        return [token for token in tokens if token and token not in _STOPWORDS]
