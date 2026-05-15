# 📦 Batch Processing (대량 데이터 처리)

이 폴더는 **RSS 수집기나 크롤러로 모은 대량의 뉴스 기사를 일괄 처리**하는 스크립트들입니다.

## 📁 파일 목록

### 🔧 데이터 준비
- **embed_bge_m3.py** - CSV 파일의 기사를 BGE-M3 벡터로 변환
- **mapping.py** - Elasticsearch 인덱스 매핑 정의

### 🏗️ 인덱스 관리
- **create_es_index.py** - Elasticsearch 인덱스 생성

### 💾 데이터 삽입
- **index_to_elasticsearch.py** - CSV + 임베딩을 ES에 저장
- **ingest_es_documents.py** - 위 3단계를 한 번에 자동화 ⭐

### 🔍 검증
- **view_embeddings.py** - 임베딩 생성 확인 도구

## 🚀 사용 방법

```bash
# 1단계: CSV 파일에서 임베딩 생성
python embed_bge_m3.py

# 2단계: Elasticsearch 인덱스 생성
python create_es_index.py

# 3단계: 데이터 삽입
python index_to_elasticsearch.py

# 또는 한 번에 실행
python ingest_es_documents.py
```

## ⚠️ 주의사항

- 이 스크립트들은 **대량 배치 처리용**입니다
- 실시간 사용자 입력(단일 URL)은 메인 서버에서 처리됩니다
- CSV 파일 경로와 ES 설정을 확인하세요
