#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
단일 기사 임베딩 생성 스크립트
사용법: python embed_single_article.py "기사 제목" "기사 본문"
출력: JSON 형식 {"embedding": [0.1, 0.2, ...]}
"""

import sys
import json
from sentence_transformers import SentenceTransformer

def generate_embedding(title, content):
    """
    제목과 본문을 결합하여 BGE-M3 임베딩 생성
    """
    try:
        # BGE-M3 모델 로드
        print("[임베딩] BGE-M3 모델 로딩 중...", file=sys.stderr)
        model = SentenceTransformer("BAAI/bge-m3")
        
        # 제목 + 본문 결합 (제목을 2번 반복하여 가중치 부여)
        text = f"{title} {title} {content}"
        
        print(f"[임베딩] 텍스트 길이: {len(text)} 글자", file=sys.stderr)
        print("[임베딩] 벡터 생성 중...", file=sys.stderr)
        
        # 임베딩 생성
        embedding = model.encode(text, show_progress_bar=False)
        
        print(f"[임베딩] ✅ 완료! 벡터 차원: {len(embedding)}", file=sys.stderr)
        
        # JSON으로 출력 (stdout)
        result = {
            "embedding": embedding.tolist(),
            "dimension": len(embedding)
        }
        print(json.dumps(result, ensure_ascii=False))
        
    except Exception as e:
        error_result = {
            "error": str(e),
            "embedding": None
        }
        print(json.dumps(error_result, ensure_ascii=False))
        sys.exit(1)

if __name__ == "__main__":
    if len(sys.argv) != 3:
        print("사용법: python embed_single_article.py \"기사 제목\" \"기사 본문\"", file=sys.stderr)
        sys.exit(1)
    
    title = sys.argv[1]
    content = sys.argv[2]
    
    generate_embedding(title, content)
