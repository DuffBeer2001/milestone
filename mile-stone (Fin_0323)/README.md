# Mile-Stone Feature Chatbot

React + Tailwind 프론트엔드와 Node/Express 백엔드로 구성된 뉴스 요약·추천 서비스입니다. Elasticsearch와 Python 임베딩 스크립트를 활용해 기사 유사도/스탠스 기반 추천을 제공합니다.

## 주요 기능
- 기사 URL 파싱 후 Gemini 요약 생성
- 빅카인즈 오늘의 키워드 조회 + 키워드 기반 기사 검색/요약
- LLM 채팅: QA, 검색, 유사·반대 관점 추천, 추천 기사 열기(OPEN_ITEM)
- 회원가입/로그인(JWT), 요약·채팅 기록 저장/불러오기
- 좌측 기록 사이드바, 우측 채팅 사이드바 UI(react-resizable-panels)

## 폴더 구조
```
src/                   # React 프론트엔드
server/                # Express 백엔드
  script/              # Python 임베딩/검색 스크립트
  scraped_articles/    # 크롤링/요약 백업 데이터
sequence-diagram.md    # Mermaid 시퀀스 다이어그램
```

## 실행 방법
```bash
npm install
npm run server   # 백엔드(API) 실행: server/server.js, 기본 4000
npm run dev      # 프론트엔드 실행: Vite, 기본 http://localhost:5173
```

## 환경 변수(.env 예시)
```
PORT=4000
DB_USER=your_db_user
DB_PASSWORD=your_db_password
DB_SERVER=your_db_server
DB_DATABASE=milestone
JWT_SECRET=your_jwt_secret
ELASTIC_CLOUD_ID=...
ELASTIC_PASSWORD=...
API_KEY2=...
API_KEY3=...
OPENROUTER_API_KEY=...
```

## 핵심 API(server/server.js)
- POST /api/parse : 기사 파싱 + 요약 + 스탠스 기반 관련 기사(ES 캐시)
- POST /api/select-keyword : 키워드 MLT 검색 + 요약
- POST /api/chat : T2Q 인텐트(QA/검색/추천/OPEN_ITEM)
- GET /api/today-keywords : 빅카인즈 키워드
- POST /api/signup / POST /api/login : 인증(JWT)
- POST /api/history/save / GET /api/history/list : 기록 저장/조회(JWT)

## Mermaid 다이어그램 보기
- 파일: sequence-diagram.md
- VS Code: 설정 `markdown.preview.mermaidEnabled` 활성화 후 `Ctrl+Shift+V`로 미리보기

## 참고 스크립트
- server/script/embed_single_article.py : 임베딩 생성
- server/script/hybrid_search_qwen_only.py 등 : 하이브리드 검색/스탠스 보조

## 라이선스
University of Illinois/NCSA Open Source License
