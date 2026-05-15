# 시퀀스 다이어그램

VS Code에서 `Ctrl+Shift+V`로 Markdown 미리보기를 열면 Mermaid 다이어그램이 렌더링됩니다.

## 기사 분석/추천
```mermaid
sequenceDiagram
    actor 사용자
    participant FE as React Home.jsx
    participant API as Express server.js
    participant KINDS as BigKinds API
    participant ES as Elasticsearch
    participant Py as embed_single_article.py
    participant Gemini

    사용자->>FE: 홈 진입
    FE->>API: GET /api/today-keywords
    API->>KINDS: 오늘의 키워드 조회
    KINDS-->>API: 키워드 목록
    API-->>FE: 랭킹 전달

    사용자->>FE: 기사 URL 제출
    FE->>API: POST /api/parse(url)
    API->>ES: checkArticleExists(url)
    alt 캐시 HIT
        API->>Gemini: summary(existing.content)
        API->>ES: runHybridSearch2(stance)
        API-->>FE: 기사+요약+추천 {cached:true)
    else 캐시 MISS
        API->>API: parseArticleEnhanced(fetch/clean)
        API->>Gemini: summary(parsed.content)
        API->>Py: 임베딩 생성
        API->>ES: 색인 + refresh
        API->>ES: runHybridSearch2
        API-->>FE: 기사+요약+추천 {cached:false)
    end
    FE->>LocalStorage: article_{hash} 저장
    opt 로그인 상태
        FE->>API: POST /api/history/save (JWT)
        API->>SQL: NewsHistory INSERT
    end

    opt 키워드 카드 클릭
        사용자->>FE: 키워드 선택
        FE->>API: POST /api/select-keyword
        API->>ES: MLT 검색
        API->>Gemini: 요약 생성
        API-->>FE: 기사+요약 반환
    end
```

## 채팅/추천
```mermaid
sequenceDiagram
    actor 사용자
    participant FE as ChatSidebar
    participant API as /api/chat
    participant Gemini
    participant Qwen as OpenRouter Qwen
    participant ES as Elasticsearch
    participant Self as /api/parse

    사용자->>FE: 메시지 입력
    FE->>API: POST /api/chat {message, context}
    API->>Gemini: Intent_Query(T2Q)
    alt QA
        API->>Gemini: 요약/본문 QA
        API-->>FE: 답변
    else SEARCH
        API->>Qwen: expand_query
        API->>ES: multi_match 검색
        API-->>FE: 답변 + 추천목록
    else SIMILAR/ALIKE/OPPOSITE
        API->>API: pickStanceArticles(context)
        API-->>FE: 답변 + 추천목록
    else OPEN_ITEM
        API->>Self: POST /api/parse(targetUrl)
        Self-->>API: 기사 데이터
        API-->>FE: 답변 + article
    else GENERAL/DEFINE
        API->>Gemini: 일반 대화/정의
        API-->>FE: 답변
    end
```

## 인증 및 기록
```mermaid
sequenceDiagram
    actor 사용자
    participant FE as Login/Signup
    participant API as Auth API
    participant SQL as MSSQL
    participant LS as LocalStorage

    사용자->>FE: 회원가입 입력
    FE->>API: POST /api/signup
    API->>SQL: users INSERT
    API-->>FE: 가입 결과

    사용자->>FE: 로그인 입력
    FE->>API: POST /api/login
    API->>SQL: users SELECT/verify
    API-->>FE: JWT + name
    FE->>LS: token/name 저장 (storage 이벤트)

    사용자->>FE: 기록 패널 열기
    FE->>API: GET /api/history/list (JWT)
    API->>SQL: NewsHistory SELECT
    API-->>FE: 기록 + chatLogs
```


# 기사 수집
'''
sequenceDiagram
    actor Sched as Scheduler<br/>(System)
    participant Node as Express Server<br/>(Node.js)
    participant Web as External Web<br/>(RSS/News Sites)
    participant FS as File System<br/>(CSV/NPY)
    participant PyEmbed as embed_bge_m3.py<br/>(Python)
    participant PyIndex as index_to_es.py<br/>(Python)
    participant ES as Elasticsearch

    %% === Phase 1: 수집 및 정제 (Cyan Theme) ===
    rect rgb(225, 245, 254)
        Note over Sched, FS: Phase 1: 수집 및 정제 (Collection & ETL)
        Sched->>Node: 1시간마다 트리거 (checkFeeds)
        activate Node
        
        Node->>FS: RSS 목록 로드 (rss_list.csv)
        activate FS
        FS-->>Node: 목록 반환
        deactivate FS
        
        loop 각 언론사 피드 순회
            Node->>Web: RSS Fetch (Timeout 30s)
            activate Web
            Web-->>Node: XML/JSON Data
            deactivate Web
            
            Node->>Node: Encoding 정규화 (EUC-KR → UTF-8)
            
            Node->>FS: 중복 확인 (seen_urls.csv)
            activate FS
            FS-->>Node: 중복 여부 반환
            deactivate FS

            alt 신규 URL인 경우
                Node->>Web: 기사 본문 HTML 요청
                activate Web
                Web-->>Node: Raw HTML
                deactivate Web

                Node->>Node: DOM Parsing (JSDOM/Readability)<br/>cleanHTML(Regex)
                
                Node->>FS: 기사 저장 (articles_with_content.csv)
                activate FS
                FS-->>Node: Append Success
                deactivate FS
                
                Node->>FS: URL 기록 (seen_urls.csv)
            else 중복 URL
                Node->>Node: Skip
            end
        end
        deactivate Node
    end

    %% === Phase 2: 임베딩 (Orange Theme) ===
    rect rgb(255, 243, 224)
        Note over Sched, PyEmbed: Phase 2: 벡터 임베딩 (Vector Embedding)
        Sched->>PyEmbed: 스크립트 실행
        activate PyEmbed
        
        PyEmbed->>FS: 정제된 기사 로드 (CSV)
        activate FS
        FS-->>PyEmbed: Data Frame
        deactivate FS
        
        Note right of PyEmbed: Load Model (BAAI/bge-m3)
        PyEmbed->>PyEmbed: 텍스트 → 벡터 변환 (1024 dim)
        
        PyEmbed->>FS: 벡터 파일 저장 (.npy)
        activate FS
        FS-->>PyEmbed: Save Success
        deactivate FS
        deactivate PyEmbed
    end

    %% === Phase 3: 검색엔진 적재 (Purple Theme) ===
    rect rgb(243, 229, 245)
        Note over Sched, ES: Phase 3: 검색엔진 적재 (Indexing)
        Sched->>PyIndex: 업로드 스크립트 실행
        activate PyIndex
        
        PyIndex->>FS: CSV + NPY 로드 및 병합
        activate FS
        FS-->>PyIndex: Merged Data
        deactivate FS
        
        PyIndex->>ES: 연결 (HTTPS)
        activate ES
        
        opt 인덱스 재설정
            PyIndex->>ES: DELETE /news_articles
            PyIndex->>ES: CREATE Index (Mapping 설정)
        end
        
        PyIndex->>ES: Bulk Insert (문서 + 벡터)
        ES-->>PyIndex: 적재 완료 (200 OK)
        deactivate ES
        deactivate PyIndex
    end

    %% === Phase 4: 유지보수 (Green Theme) ===
    rect rgb(232, 245, 233)
        Note over Sched, FS: Phase 4: 데이터 순환 (Lifecycle)
        Sched->>Node: 자정(00:00) 트리거
        activate Node
        
        Node->>FS: rotateSeenFile()
        activate FS
        FS->>FS: Move seen_urls.csv → /backups/
        FS->>FS: Clear seen_urls.csv
        deactivate FS
        deactivate Node
    end
'''

# 수정 1 회원가입
'''
sequenceDiagram
    actor User as 사용자
    participant FE as Login/Signup<br/>(Frontend)
    participant API as Auth API<br/>(Backend)
    participant SQL as Azure<br/>(Database)
    participant LS as LocalStorage<br/>(Browser)

    %% === Phase 1: 회원가입 ===
    rect rgb(225, 245, 254)
        Note over User, SQL: Phase 1: 회원가입 (Registration)
        User->>FE: 회원가입 정보 입력
        FE->>API: POST /api/signup
        activate API
        
        API->>SQL: INSERT INTO users
        activate SQL
        SQL-->>API: Success (Created)
        deactivate SQL
        
        API-->>FE: 가입 완료 응답
        deactivate API
        FE-->>User: 가입 성공 메시지
    end

    %% === Phase 2: 로그인 및 토큰 발급 ===
    rect rgb(255, 243, 224)
        Note over User, LS: Phase 2: 로그인 및 보안 저장 (Authentication)
        User->>FE: 로그인 정보 입력 (ID/PW)
        FE->>API: POST /api/login
        activate API
        
        API->>SQL: SELECT user / Verify Password
        activate SQL
        SQL-->>API: User Verified
        deactivate SQL
        
        Note right of API: JWT 토큰 생성 (Sign)
        API-->>FE: Response (JWT + User Name)
        deactivate API

        FE->>LS: setItem('token', JWT)<br/>setItem('name', User Name)
        activate LS
        LS-->>FE: 저장 완료 (Storage Event)
        deactivate LS
    end

    %% === Phase 3: 기록 조회 ===
    rect rgb(243, 229, 245)
        Note over User, SQL: Phase 3: 활동 기록 조회 (History Access)
        User->>FE: 기록 패널(History) 클릭
        
        FE->>LS: getItem('token')
        activate LS
        LS-->>FE: JWT 반환
        deactivate LS

        FE->>API: GET /api/history/list
        Note right of FE: Header: Bearer {JWT}
        activate API
        
        API->>SQL: SELECT * FROM NewsHistory
        activate SQL
        SQL-->>API: History Data + ChatLogs
        deactivate SQL
        
        API-->>FE: JSON 데이터 반환
        deactivate API
        FE-->>User: 기록 목록 렌더링
    end
'''

# 수정 2 챗봇
'''
sequenceDiagram
    actor User as 사용자
    participant FE as ChatSidebar<br/>(Frontend)
    participant API as /api/chat<br/>(Backend)
    participant Gemini as Google Gemini<br/>(LLM)
    participant Qwen as OpenRouter Qwen<br/>(LLM)
    participant ES as Elasticsearch<br/>(Vector DB)
    participant Self as /api/parse<br/>(Internal API)

    %% === 1. 사용자 입력 및 의도 파악 ===
    User->>FE: 메시지 입력
    FE->>API: POST /api/chat {message, context}
    activate API

    rect rgb(243, 229, 245)
        Note right of API: 1. 의도 파악 (Text-to-Query)
        API->>Gemini: Intent_Query(T2Q)
        activate Gemini
        Gemini-->>API: Intent Detected
        deactivate Gemini
    end

    %% === 2. 분기 처리 (Intent) ===
    alt Intent: QA (내용 질의)
        rect rgb(255, 243, 224)
            API->>Gemini: 요약/본문 기반 답변 요청
            activate Gemini
            Gemini-->>API: 답변 생성
            deactivate Gemini
            API-->>FE: 답변 반환
        end
        
    else Intent: SEARCH (검색)
        rect rgb(232, 245, 233)
            API->>Qwen: expand_query (검색어 확장)
            activate Qwen
            Qwen-->>API: Expanded Keywords
            deactivate Qwen
            
            API->>ES: multi_match 검색 (Vector + Keyword)
            activate ES
            ES-->>API: 관련 기사 목록
            deactivate ES
            
            API-->>FE: 답변 + 추천 기사 목록(Cards)
        end
        
    else Intent: SIMILAR / ALIKE / OPPOSITE
        rect rgb(225, 245, 254)
            Note right of API: 로컬 로직 수행 (관점 분석)
            API->>API: pickStanceArticles(context)
            API-->>FE: 답변 + 관점별 기사 목록
        end
        
    else Intent: OPEN_ITEM (기사 열기)
        rect rgb(255, 248, 240)
            API->>Self: POST /api/parse(targetUrl)
            activate Self
            Self-->>API: 기사 본문 데이터 (Clean Text)
            deactivate Self
            API-->>FE: 답변 + 기사 본문(Article View)
        end
        
    else Intent: GENERAL / DEFINE
        rect rgb(250, 250, 250)
            API->>Gemini: 일반 대화 또는 용어 정의
            activate Gemini
            Gemini-->>API: 답변 생성
            deactivate Gemini
            API-->>FE: 답변 반환
        end
    end
    
    deactivate API
'''

# 수정 3 웹페이지
'''
sequenceDiagram
    actor User as 사용자
    participant FE as React Home.jsx<br/>(Frontend)
    participant API as Express server.js<br/>(Backend)
    participant KINDS as BigKinds API<br/>(External)
    participant ES as Elasticsearch<br/>(Vector DB)
    participant Py as embed_single_article.py<br/>(Python)
    participant Gemini as Google Gemini<br/>(AI)
    participant SQL as Azure<br/>(Database)
    participant LS as LocalStorage<br/>(Browser)

    %% === Phase 1: 홈 진입 및 키워드 로딩 ===
    rect rgb(225, 245, 254)
        Note over User, KINDS: Phase 1: 트렌드 키워드 로딩
        User->>FE: 홈 진입
        FE->>API: GET /api/today-keywords
        activate API
        
        API->>KINDS: 오늘의 키워드 조회
        activate KINDS
        KINDS-->>API: 키워드 목록
        deactivate KINDS
        
        API-->>FE: 랭킹 전달
        deactivate API
    end

    %% === Phase 2: 기사 분석 (핵심 로직) ===
    rect rgb(255, 243, 224)
        Note over User, Gemini: Phase 2: 기사 파싱 및 임베딩 (Hybrid Cache)
        User->>FE: 기사 URL 제출
        FE->>API: POST /api/parse(url)
        activate API
        
        API->>ES: checkArticleExists(url)
        activate ES
        ES-->>API: Exist Check Result
        deactivate ES

        alt 캐시 HIT (이미 분석된 기사)
            API->>Gemini: summary(existing.content)
            activate Gemini
            Gemini-->>API: 요약본 생성
            deactivate Gemini
            
            API->>ES: runHybridSearch2(stance)
            activate ES
            ES-->>API: 추천 기사
            deactivate ES
            
            API-->>FE: 기사+요약+추천 {cached:true}

        else 캐시 MISS (신규 기사)
            Note right of API: 신규 수집 프로세스
            API->>API: parseArticleEnhanced(fetch/clean)
            
            API->>Gemini: summary(parsed.content)
            activate Gemini
            Gemini-->>API: 요약본 생성
            deactivate Gemini
            
            API->>Py: 임베딩 생성 (Vectorize)
            activate Py
            Py-->>API: Vector Data
            deactivate Py
            
            API->>ES: 색인(Index) + refresh
            
            API->>ES: runHybridSearch2
            activate ES
            ES-->>API: 추천 기사
            deactivate ES
            
            API-->>FE: 기사+요약+추천 {cached:false}
        end
        deactivate API
    end

    %% === Phase 3: 저장 및 이력 관리 ===
    rect rgb(232, 245, 233)
        Note over FE, SQL: Phase 3: 클라이언트 저장 및 이력 동기화
        FE->>LS: article_{hash} 저장
        
        opt 로그인 상태 (Logged In)
            FE->>API: POST /api/history/save (JWT)
            activate API
            API->>SQL: NewsHistory INSERT
            activate SQL
            SQL-->>API: Success
            deactivate SQL
            deactivate API
        end
    end

    %% === Phase 4: 키워드 검색 ===
    rect rgb(243, 229, 245)
        Note over User, Gemini: Phase 4: 키워드 기반 탐색 (MLT)
        opt 키워드 카드 클릭
            User->>FE: 키워드 선택
            FE->>API: POST /api/select-keyword
            activate API
            
            API->>ES: More Like This (MLT) 검색
            activate ES
            ES-->>API: 관련 기사 그룹
            deactivate ES
            
            API->>Gemini: 요약 생성 (Context Summary)
            activate Gemini
            Gemini-->>API: 3줄 요약
            deactivate Gemini
            
            API-->>FE: 기사+요약 반환
            deactivate API
        end
    end
'''