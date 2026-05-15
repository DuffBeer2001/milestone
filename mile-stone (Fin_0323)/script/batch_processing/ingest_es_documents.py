# CSV 파일을 읽어 Elasticsearch news_articles 인덱스에 
# 모든 기사 데이터를 bulk 방식으로 한꺼번에 업로드하는 스크립트
import os
import pandas as pd
from elasticsearch import Elasticsearch, helpers

CSV_PATH = r"C:\Users\3unso\OneDrive\바탕 화면\news_project\news_project\data\articles_with_content.csv"

es = Elasticsearch(
    "https://localhost:9200",
    ca_certs="C:/ES/elasticsearch-9.2.0-windows-x86_64/elasticsearch-9.2.0/config/certs/http_ca.crt",
    basic_auth=("elastic", "6xyUEOxdmt*vgGSe1ysc")

)


print("ES 연결 성공:", es.info())

# ------------------------------
# 1) CSV 읽기
# ------------------------------
df = pd.read_csv(CSV_PATH)
print("CSV 로드 성공. 레코드 개수:", len(df))

# ------------------------------
# 2) Bulk 인서트용 actions 만들기
# ------------------------------
actions = []

for i, row in df.iterrows():

    # published 필드 정제 (문제 있던 두 개 레코드 방지)
    published = row["published"]

    # 케이스 1: published가 'published' 라는 문자열인 경우 → Null 처리
    if published == "published":
        published = None

    # 케이스 2: "20:38:45 +0900" 같이 날짜 없이 시간만 있을 경우 → Null 처리
    if isinstance(published, str) and len(published) <= 20 and ":" in published and "+" in published:
        published = None

    actions.append({
        "_index": "news_articles",
        "_source": {
            "rss_title": row["rss_title"],
            "category": row["category"],
            "country": row["country"],
            "article_title": row["article_title"],
            "content": row["content"],
            "url": row["url"],
            "published": published
        }
    })

# ------------------------------
# 3) Bulk 인덱싱
# ------------------------------
try:
    helpers.bulk(es, actions)
    print("Bulk 인덱싱 완료")
except Exception as e:
    print("Bulk 인덱싱 중 오류 발생:", e)
