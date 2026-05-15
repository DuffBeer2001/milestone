import os
import sys
import json
import io
from pathlib import Path
from dotenv import load_dotenv
from elasticsearch import Elasticsearch
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")


# .env 파일 로드 (현재 스크립트 위치의 상위 폴더 기준)
ENV_PATH = Path(__file__).parent.parent / ".env"
load_dotenv(ENV_PATH)

ELASTIC_PASSWORD = os.getenv("ELASTIC_PASSWORD")
ELASTIC_CLOUD_ID = os.getenv("ELASTIC_CLOUD_ID")
INDEX = "articles_kr"  # 사용 중인 인덱스 이름

# 자격 증명 확인
if not ELASTIC_CLOUD_ID or not ELASTIC_PASSWORD:
    # 에러를 JSON으로 출력하여 Node.js가 파싱할 수 있게 함
    print(json.dumps({"error": "Missing Elasticsearch credentials in .env"}))
    sys.exit(1)


# 클라이언트 생성
es = Elasticsearch(cloud_id=ELASTIC_CLOUD_ID, basic_auth=("elastic", ELASTIC_PASSWORD))


def semantic_search(query_vector, target_id, k=5):
    """
    벡터(Dense Vector)를 이용한 의미 기반 검색 (KNN)
    - target_id: 검색 기준이 되는 기사 ID (결과에서 제외하기 위함)
    """
    query = {
        "field": "embedding",
        "query_vector": query_vector,
        "k": k,
        "num_candidates": k * 20,
        "filter": {
            "bool": {
                "must_not": {"term": {"_id": target_id}}  # 자기 자신은 결과에서 제외
            }
        },
    }

    resp = es.search(
        index=INDEX,
        knn=query,
        source=["article_title", "content", "url", "rss_title", "published"],
    )

    hits = resp.body["hits"]["hits"]
    return [
        {
            "id": h["_id"],
            "score": float(h["_score"]),
            "title": h["_source"].get("article_title"),
            "content": h["_source"].get("content"),
            "url": h["_source"].get("url"),
            "source": h["_source"].get("rss_title"),
            "published": h["_source"].get("published"),
        }
        for h in hits
    ]


def keyword_search(target_id, k=5):
    """
    MLT(More Like This)를 이용한 키워드/문맥 기반 검색
    - 텍스트를 직접 넣지 않고, Elasticsearch의 ID 참조 기능을 사용
    """
    query = {
        "query": {
            "more_like_this": {
                "fields": ["article_title", "content"],
                "like": [
                    {
                        "_index": INDEX,
                        "_id": target_id,  # 이 ID를 가진 문서와 비슷한 문서를 찾아라
                    }
                ],
                "min_term_freq": 1,
                "min_doc_freq": 1,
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
            "content": h["_source"].get("content"),
            "url": h["_source"].get("url"),
            "source": h["_source"].get("rss_title"),
            "published": h["_source"].get("published"),
        }
        for h in hits
    ]


def hybrid_search(target_id, query_vector, k=5):
    """
    벡터 검색 + 키워드 검색 결과 병합 (Weighted Sum)
    """
    sem = semantic_search(query_vector, target_id, k)
    key = keyword_search(target_id, k)

    merged = {}

    # 2. 점수 병합 (가중치: 의미 0.6 / 키워드 0.4)
    # target_id(자기 자신)는 이미 각 함수에서 필터링되었거나 여기서 체크
    for r in sem:
        merged.setdefault(r["id"], r)
        # 기존 점수 초기화 후 가중치 적용
        if "final_score" not in merged[r["id"]]:
            merged[r["id"]]["final_score"] = 0
        merged[r["id"]]["final_score"] += r["score"] * 0.6

    for r in key:
        merged.setdefault(r["id"], r)
        if "final_score" not in merged[r["id"]]:
            merged[r["id"]]["final_score"] = 0
        merged[r["id"]]["final_score"] += r["score"] * 0.4

    # 3. 최종 점수 기준 내림차순 정렬
    return sorted(merged.values(), key=lambda x: x["final_score"], reverse=True)[:k]


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "No Document ID provided"}))
        sys.exit(1)

    target_id = sys.argv[1]

    try:
        # ▼▼▼ [수정] vectorValue 사용 (중요!) ▼▼▼
        vector_query = {
            "query": {"term": {"_id": target_id}},
            "size": 1,
            "_source": False,
            "script_fields": {
                "embedding_view": {
                    "script": {
                        # 에러 해결: dense_vector 필드는 반드시 .vectorValue로 접근해야 함
                        "source": "doc['embedding'].vectorValue"
                    }
                }
            },
        }

        res = es.search(index=INDEX, body=vector_query)

        if not res["hits"]["hits"]:
            print(json.dumps({"error": f"Document ID {target_id} not found"}))
            sys.exit(1)

        hit = res["hits"]["hits"][0]

        # script_fields로 가져온 값 추출
        if "fields" in hit and "embedding_view" in hit["fields"]:
            query_vector = hit["fields"]["embedding_view"][0]
        else:
            print(
                json.dumps(
                    {"error": "No embedding vector found (script_fields failed)"}
                )
            )
            sys.exit(1)

        # 3. 하이브리드 검색 실행
        results = hybrid_search(target_id, query_vector, k=5)

        # 4. 결과 출력
        print(json.dumps(results, ensure_ascii=False))

    except Exception as e:
        # 에러 내용을 JSON으로 출력하여 Node.js에서 확인 가능하게 함
        print(json.dumps({"error": str(e)}))
        sys.exit(1)


if __name__ == "__main__":
    main()



