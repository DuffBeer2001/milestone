# Elasticsearch 인덱스 생성 (URL·제목·본문 저장), 생성할 인덱스 이름: news_articles
from elasticsearch import Elasticsearch

ES_URL = "https://localhost:9200"
CA_CERT_PATH = "C:/ES/elasticsearch-9.2.0-windows-x86_64/elasticsearch-9.2.0/config/certs/http_ca.crt"
ES_USER = "elastic"
ES_PASS = "6xyUEOxdmt*vgGSe1ysc"

INDEX_NAME = "news_articles"

# ---------------------------------------------------------
# 1) Elasticsearch 연결
# ---------------------------------------------------------
es = Elasticsearch(
    ES_URL,
    ca_certs=CA_CERT_PATH,
    basic_auth=(ES_USER, ES_PASS)
)

# ---------------------------------------------------------
# 2) 인덱스 매핑
# ---------------------------------------------------------
mapping = {
    "mappings": {
        "properties": {
            "article_title": {"type": "text"},
            "content": {"type": "text"},
            "url": {"type": "keyword"},
            "published": {"type": "date"},
            "embedding": {
                "type": "dense_vector",
                "dims": 1024,  # BGE-M3 output
                "index": True,
                "similarity": "cosine"
            }
        }
    }
}


# ---------------------------------------------------------
# 3) 기존 인덱스 있으면 삭제
# ---------------------------------------------------------
if es.indices.exists(index=INDEX_NAME):
    es.indices.delete(index=INDEX_NAME)

# ---------------------------------------------------------
# 4) 인덱스 생성
# ---------------------------------------------------------
es.indices.create(index=INDEX_NAME, body=mapping)
print(f"Index created: {INDEX_NAME}")