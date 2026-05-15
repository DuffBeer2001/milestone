import os
import pandas as pd
import numpy as np
from elasticsearch import Elasticsearch
import urllib3

# HTTPS 인증 경고 제거
urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)

# === 경로 설정 ===
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
BASE_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, ".."))

CSV_PATH = os.path.join(BASE_DIR, "data", "articles_with_content.csv")
EMBED_PATH = os.path.join(BASE_DIR, "data", "bge_m3_embeddings.npy")

print("CSV:", CSV_PATH)
print("EMB:", EMBED_PATH)

# === CSV 로드 ===
df = pd.read_csv(CSV_PATH)
print("Loaded rows:", len(df))

# === 임베딩 로드 ===
embeddings = np.load(EMBED_PATH)
print("Embedding shape:", embeddings.shape)

# === Elasticsearch 연결 ===
es = Elasticsearch(
    "https://localhost:9200",
    basic_auth=("elastic", "6xyUEOxdmt*vgGSe1ysc"),
    verify_certs=False
)

# === 인덱스 생성 (이미 존재하면 삭제 후 재생성) ===
index_name = "news_articles"

mapping = {
    "mappings": {
        "properties": {
            "rss_title": {"type": "keyword"},
            "category": {"type": "keyword"},
            "country": {"type": "keyword"},
            "article_title": {"type": "text"},
            "content": {"type": "text"},
            "url": {"type": "keyword"},

            # 날짜를 문자열로 저장 → 파싱 에러 완전 해결!
            "published": {"type": "keyword"},

            # 임베딩(1024차원)
            "embedding": {"type": "dense_vector", "dims": embeddings.shape[1]}
        }
    }
}

# 기존 인덱스 삭제 후 재생성 (매핑 변경하려면 반드시 필요함)
if es.indices.exists(index=index_name):
    print("Index exists → deleting:", index_name)
    es.indices.delete(index=index_name)

print("Creating index:", index_name)
es.indices.create(index=index_name, body=mapping)

# === Elasticsearch에 데이터 삽입 ===
print("\n[INFO] Indexing documents...")

for i, row in df.iterrows():
    doc = {
        "rss_title": row.get("rss_title", ""),
        "category": row.get("category", ""),
        "country": row.get("country", ""),
        "article_title": row.get("article_title", ""),
        "content": row.get("content", ""),
        "url": row.get("url", ""),

        # 문자열로 저장
        "published": str(row.get("published", "")),

        "embedding": embeddings[i].tolist()
    }

    es.index(index=index_name, id=str(i), document=doc)

print("\n[INFO] Inserted all documents successfully.")
