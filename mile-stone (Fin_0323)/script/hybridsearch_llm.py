import os
import sys
import json
import re
from pathlib import Path

import requests
from dotenv import load_dotenv

# 현재 파일 기준 경로 설정 및 .env 로드
BASE_DIR = Path(__file__).resolve().parent
ROOT_DIR = BASE_DIR.parent
load_dotenv(ROOT_DIR / ".env")

# 동일 디렉터리의 hybrid_search 모듈 import 가능하도록 경로 추가
sys.path.append(str(BASE_DIR))

from hybrid_search import hybrid_search  # noqa: E402

API_KEY = os.getenv("OPENROUTER_API_KEY")


def safe_json_extract(text: str):
    match = re.search(r"\[.*?\]", text, re.S)
    if not match:
        return []
    candidate = match.group(0)
    candidate = candidate.replace("“", "\"").replace("”", "\"")
    return json.loads(candidate)


def expand_query(query: str):
    if not API_KEY:
        raise RuntimeError("OPENROUTER_API_KEY 가 설정되지 않았습니다 (.env 확인).")

    url = "https://openrouter.ai/api/v1/chat/completions"
    headers = {"Authorization": f"Bearer {API_KEY}", "Content-Type": "application/json"}

    data = {
        "model": "google/gemma-2-9b-it",
        "messages": [
            {"role": "system",
             "content": """
한국 뉴스 검색을 위한 확장 키워드를 3~5개 JSON 배열로 출력하시오.
설명 금지. JSON만 출력.
"""},
            {"role": "user", "content": query}
        ]
    }

    res = requests.post(url, headers=headers, json=data).json()
    txt = res["choices"][0]["message"]["content"]

    try:
        keywords = safe_json_extract(txt)
    except:
        return [query]

    return keywords[:5]


def classify_stance(text):
    if not API_KEY:
        raise RuntimeError("OPENROUTER_API_KEY 가 설정되지 않았습니다 (.env 확인).")

    url = "https://openrouter.ai/api/v1/chat/completions"
    headers = {"Authorization": f"Bearer {API_KEY}", "Content-Type": "application/json"}

    prompt = f"""
다음 뉴스 텍스트에 대해 스탠스를 하나만 출력하시오.
진보 / 보수 / 중립 중 하나.

{text[:1200]}
"""

    res = requests.post(url, headers=headers,
                        json={"model": "google/gemma-2-9b-it",
                              "messages": [{"role": "user", "content": prompt}]}
                        ).json()

    try:
        stance = res["choices"][0]["message"]["content"].strip()
    except:
        stance = "중립"

    return stance


def summarize(text):
    if not API_KEY:
        raise RuntimeError("OPENROUTER_API_KEY 가 설정되지 않았습니다 (.env 확인).")

    url = "https://openrouter.ai/api/v1/chat/completions"
    headers = {"Authorization": f"Bearer {API_KEY}", "Content-Type": "application/json"}

    prompt = f"""
다음 기사를 3줄로 요약하시오.

{text[:1500]}
"""

    res = requests.post(url, headers=headers,
                        json={"model": "google/gemma-2-9b-it",
                              "messages": [{"role": "user", "content": prompt}]}
                        ).json()

    try:
        summary = res["choices"][0]["message"]["content"].strip()
    except:
        summary = "요약 실패."

    return summary


def hybrid_search_expanded(query):
    print("[INFO] 확장 키워드 생성 중…")
    keywords = expand_query(query)
    print("확장 키워드:", keywords)

    all_results = []

    for kw in keywords:
        try:
            res = hybrid_search(kw, k=5)
            all_results.extend(res)
        except Exception as e:
            print(f"[WARN] 검색 실패: {kw}, {e}")

    ranked = sorted(all_results, key=lambda x: x.get("score", 0), reverse=True)[:5]

    for item in ranked:
        text = (item.get("content") or "")[:1500]
        item["stance"] = classify_stance(text)

    return ranked
