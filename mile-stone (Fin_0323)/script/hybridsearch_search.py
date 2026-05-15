import os
from pathlib import Path

from dotenv import load_dotenv
from elasticsearch import Elasticsearch
from sentence_transformers import SentenceTransformer

# .env 로드
ENV_PATH = Path(__file__).parent.parent / ".env"
load_dotenv(ENV_PATH)

ELASTIC_PASSWORD = os.getenv("ELASTIC_PASSWORD")
ELASTIC_CLOUD_ID = os.getenv("ELASTIC_CLOUD_ID")
INDEX = "articles_kr"

# ES 설정
es = Elasticsearch(cloud_id=ELASTIC_CLOUD_ID, basic_auth=("elastic", ELASTIC_PASSWORD))

embedder = SentenceTransformer("BAAI/bge-m3")


# ======================================================
# 임베딩
# ======================================================
def embed_text(text):
    vec = embedder.encode(text, normalize_embeddings=True)
    return vec.tolist()


# ======================================================
# 벡터 검색
# ======================================================
def semantic_search(text, k=5):
    vec = embed_text(text)

    resp = es.search(
        index=INDEX,
        knn={"field": "embedding", "query_vector": vec, "k": k, "num_candidates": k * 20},
        source=["article_title", "content", "url"],
    )

    hits = resp.body["hits"]["hits"]
    return [
        {
            "id": h["_id"],
            "score": float(h["_score"]),
            "title": h["_source"].get("article_title"),
            "url": h["_source"].get("url"),
        }
        for h in hits
    ]


# ======================================================
# MLT 검색
# ======================================================
def keyword_search(text, k=5):
    query = {
        "query": {
            "more_like_this": {
                "fields": ["article_title", "content"],
                "like": text,
                "min_term_freq": 0,
                "min_doc_freq": 0,
            }
        },
        "size": k,
    }

    resp = es.search(index=INDEX, body=query)
    hits = resp.body["hits"]["hits"]

    return [
        {
            "id": h["_id"],
            "score": float(h["_score"]),
            "title": h["_source"].get("article_title"),
            "url": h["_source"].get("url"),
        }
        for h in hits
    ]


# ======================================================
# 하이브리드 검색
# ======================================================
def hybrid_search(text, k=5):
    sem = semantic_search(text, k)
    key = keyword_search(text, k)

    merged = {}

    for r in sem:
        merged.setdefault(r["id"], r)
        merged[r["id"]]["score"] = merged[r["id"]].get("score", 0) + r["score"] * 0.6

    for r in key:
        merged.setdefault(r["id"], r)
        merged[r["id"]]["score"] = merged[r["id"]].get("score", 0) + r["score"] * 0.4

    return sorted(merged.values(), key=lambda x: x["score"], reverse=True)
