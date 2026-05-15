// newserver.js (Integrated Full Version)

// --- 1. 모듈 임포트 ---
import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import sql from 'mssql';
import jwt from 'jsonwebtoken';
import dotenv from 'dotenv';
import iconv from 'iconv-lite';
import jschardet from 'jschardet';
import { extract } from '@extractus/article-extractor';
import { Readability } from '@mozilla/readability';
import { JSDOM } from 'jsdom';
import { decode } from 'html-entities';
import fetch from 'node-fetch';
import { Client as ElasticClient } from '@elastic/elasticsearch';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { spawn } from 'child_process';
import perfUtil from "./perf.js";
import { text } from 'stream/consumers';
const { makeReqId, createPerf } = perfUtil;


// --- 2. 환경 및 경로 설정 ---
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, '../.env') });

const PORT = process.env.PORT || 4000;
const ES_INDEX = process.env.ELASTIC_INDEX || 'articles_kr';



// --- 3. Express 앱 설정 ---
const app = express();
app.use(cors());
app.use(express.json());


// --- 4. Elasticsearch 클라이언트 초기화 ---
let esClient;
try {
    esClient = new ElasticClient({
        cloud: { id: process.env.ELASTIC_CLOUD_ID },
        auth: { username: 'elastic', password: process.env.ELASTIC_PASSWORD },
    });
    console.log('[ES] client created');
} catch (err) {
    console.error('[ES] client init failed:', err.message);
}

async function testElasticConnection() {
    console.log('\n[FN] testElasticConnection() 호출됨');
    if (!esClient) return;
    try {
        const health = await esClient.cluster.health();
        console.log('[ES] Connected:', health.status);
    } catch (err) {
        console.error('[ES] Connection failed:', err);
    }
}
testElasticConnection();


// --- 5. SQL Server 커넥션 풀 초기화 ---
const dbConfig = {
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_DATABASE,
    server: process.env.DB_SERVER,
    port: 1433,
    pool: { max: 10, min: 0, idleTimeoutMillis: 30000 },
    options: {
        encrypt: true,
        trustServerCertificate: false,
        enableArithAbort: true,
        connectTimeout: 30000,
    },
};

const poolPromise = new sql.ConnectionPool(dbConfig)
    .connect()
    .then(pool => {
        console.log('[DB] Connected');
        return pool;
    })
    .catch(err => console.error('[DB] Connection failed:', err));

// 인증 미들웨어
const authenticateToken = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1]; // "Bearer TOKEN"

    if (!token) return res.status(401).json({ message: '토큰이 없습니다.' });

    jwt.verify(token, process.env.JWT_SECRET, (err, user) => {
        if (err) return res.status(403).json({ message: '유효하지 않은 토큰입니다.' });

        // 토큰에 담긴 user 정보 (id, email 등)를 req.user에 저장
        // ★주의: 토큰 생성 시 payload에 어떤 키로 id를 넣었는지 확인 필요 (예: user.id, user.userId 등)
        req.user = user;
        next();
    });
};
// --- 6. Elasticsearch 보조 함수 ---

// ✅ ES 부분 update 헬퍼
async function esUpdate(id, partialDoc) {
    try {
        await esClient.update({
            index: ES_INDEX,
            id,
            body: { doc: partialDoc }
        });
    } catch (e) {
        console.warn(`[ES] update failed id=${id}:`, e.meta?.body?.error || e.message);
    }
}


// ✅ Dense Vector KNN 의미 기반 검색
async function semantic_search(query_vector, target_id, k = 5) {
    const query = {
        field: "embedding",
        query_vector,
        k,
        num_candidates: k * 20,
        filter: {
            bool: {
                must_not: { term: { _id: target_id } }
            }
        },
    };

    const resp = await esClient.search({
        index: ES_INDEX,
        knn: query,
        _source: [
            "article_title", "content", "url", "rss_title", "published",
            "stance_score", "stance_label", "tone", "stance_updated_at"
        ],
    });

    const hits = resp.hits.hits;
    return hits.map(h => ({
        id: h._id,
        score: h._score,
        title: h._source?.article_title,
        content: h._source?.content,
        url: h._source?.url,
        source: h._source?.rss_title,
        published: h._source?.published,
        stance_score: h._source?.stance_score,
        stance_label: h._source?.stance_label,
        tone: h._source?.tone,
        stance_updated_at: h._source?.stance_updated_at
    }));
}

// 도메인을 기반으로 국가 코드를 추측하는 함수
function detectCountryByDomain(domain) {
    if (!domain) return 'Global';

    const d = domain.toLowerCase();

    // 1. 한국 도메인 및 주요 언론사
    if (d.endsWith('.kr') || d.includes('naver') || d.includes('daum') ||
        d.includes('chosun') || d.includes('donga') || d.includes('hani') ||
        d.includes('yonhap') || d.includes('joins')) {
        return 'KR';
    }

    // 2. 미국/글로벌 주요 언론사
    if (d.includes('cnn') || d.includes('nytimes') || d.includes('washingtonpost') ||
        d.includes('bloomberg') || d.includes('wsj') || d.includes('reuters') ||
        d.includes('apnews') || d.endsWith('.com')) {
        return 'US';
    }

    // 3. 영국
    if (d.endsWith('.co.uk') || d.includes('bbc') || d.includes('guardian')) {
        return 'UK';
    }

    // 4. 일본
    if (d.endsWith('.jp') || d.includes('asahi') || d.includes('nhk') || d.includes('nikkei')) {
        return 'JP';
    }

    // 기본값
    return 'Global';
}

// 해외 기사 검색 (동일 주제, 한국 제외)
async function searchGlobalArticle(query_vector, target_id) {
    const query = {
        field: "embedding",
        query_vector: query_vector,
        k: 1, // 가장 관련성 높은 1개만
        num_candidates: 10,
        filter: {
            bool: {
                must_not: { term: { country: "KR" } } // 한국 기사 제외
                // 만약 특정 인덱스를 쓴다면 index를 지정해야 함
            }
        }
    };

    try {
        const resp = await esClient.search({
            index: ES_INDEX, // 주의: 해외 기사도 이 인덱스에 있거나, 별도 인덱스라면 수정 필요
            knn: query,
            _source: ["article_title", "content", "url", "rss_title", "published", "country"]
        });

        if (resp.hits.hits.length > 0) {
            const h = resp.hits.hits[0];
            return {
                id: h._id,
                title: h._source?.article_title,
                content: h._source?.content,
                url: h._source?.url,
                source: h._source?.rss_title,
                country: h._source?.country || 'Global',
                score: h._score
            };
        }
        return null;
    } catch (e) {
        console.warn("[Global Search] failed:", e.message);
        return null;
    }
}

// ✅ MLT 키워드 기반 검색
async function keyword_search(target_id, k = 5) {
    const query = {
        query: {
            more_like_this: {
                fields: ["article_title", "content"],
                like: [{ _index: ES_INDEX, _id: target_id }],
                min_term_freq: 1,
                min_doc_freq: 1,
            }
        },
        size: k,
    };

    const resp = await esClient.search({
        index: ES_INDEX,
        body: query,
        _source: [
            "article_title", "content", "url", "rss_title", "published",
            "stance_score", "stance_label", "tone", "stance_updated_at"
        ],
    });

    const hits = resp.hits.hits;
    return hits.map(h => ({
        id: h._id,
        score: h._score,
        title: h._source?.article_title,
        content: h._source?.content,
        url: h._source?.url,
        source: h._source?.rss_title,
        published: h._source?.published,
        stance_score: h._source?.stance_score,
        stance_label: h._source?.stance_label,
        tone: h._source?.tone,
        stance_updated_at: h._source?.stance_updated_at
    }));
}


// ✅ 하이브리드 검색 (sem 0.6 + keyword 0.4)
async function hybrid_search(target_id, query_vector, k = 5) {
    const [semResults, keyResults] = await Promise.all([
        semantic_search(query_vector, target_id, k),
        keyword_search(target_id, k)
    ]);

    const merged = {};

    for (const r of semResults) {
        if (!merged[r.id]) merged[r.id] = { ...r, final_score: 0 };
        merged[r.id].final_score += r.score * 0.6;
    }

    for (const r of keyResults) {
        if (!merged[r.id]) merged[r.id] = { ...r, final_score: 0 };
        merged[r.id].final_score += r.score * 0.4;
    }

    return Object.values(merged)
        .sort((a, b) => b.final_score - a.final_score)
        .slice(0, k);
}

//T2Q의 SEARCH 인텐트 처리 함수
async function lexical_search(text, k = 5) {
    const query = {
        "size": k,
        "_source": ["article_title", "url"],
        "query": {
            "multi_match": {
                "query": text,
                "fields": ["article_title^3", "content"]
            }
        }
    };
    const resp = await esClient.search({
        index: ES_INDEX,
        body: query,
    });
    return resp.hits.hits.map((h) => ({
        id: h._id,
        score: h._score,
        title: h._source?.article_title,
        url: h._source?.url,
        source: h._source?.rss_title,
        published: h._source?.published,
    }));
}

// --- 7. 스탠스 분류 ---
const classify_stance = async (apiKey, articleContent) => {
    console.log('\n🔍 [Stance] 기사 스탠스 분류 시작');

    const prompt = `
You are an expert in analyzing the stance (ideology + diplomatic sentiment) of news articles.
South Korea is currently under a **progressive regime (Lee Jae-myung administration)**.
Your task is to analyze the political and ideological perspectives and tone of a given news article,
and output the results in JSON format.**

### Stance Definitions
- **진보**: 복지 확대, 정부 역할 강화, 노동·약자 보호, 규제 강화, 재분배 강조, 반-보수 논조, 보수 정치세력 비판.
- **보수**: 규제 완화, 시장 중시, 안보 강화, 세금 인하, 작은 정부, 반-진보 논조, 진보 정치세력 비판.
- **중립**: 양쪽 모두 비판/지지 없음, 정책 방향성 명확하지 않음, 객관적·사실 중심 서술.

---

### [정권 및 정치 진영 규칙]
- 진보 진영: 이재명, 더불어민주당, 문재인, 노무현, 김대중  
- 보수 진영: 윤석열, 국민의힘, 이명박, 박근혜  

---

### [국제 감정 프레임 규칙]
- 진보(좌파) 정서: **친중, 균형외교, 자주, 남북협력, 포용, 교류, 상호이해**  
- 보수(우파) 정서: **친미, 친일, 반중, 반공, 반북, 자유, 질서, 주권, 안보 중심**  

외국 관련 기사에서 다음을 적용합니다:
- 중국·북한 관련 부정 여론 강조 → **보수 성향** (+0.3 가중)
- 중국·북한과의 협력·교류 긍정 → **진보 성향** (−0.3 가중)
- 미국·일본과의 동맹 강화 긍정 → **보수 성향** (+0.3 가중)
- 미국·일본에 대한 비판·거리두기 → **진보 성향** (−0.3 가중)
- 감정 없이 사실 전달 → **중립 (0)**

---

### [정책 프레임별 키워드]
- 진보적 키워드: 복지, 분배, 공공, 노동, 여성, 청년, 환경, 인권, 정의, 형평, 약자 보호, 사회적 책임, 평화, 자주
- 보수적 키워드: 성장, 투자, 세금 감면, 규제 완화, 기업, 시장, 효율, 자율, 경쟁, 안보, 질서, 전통, 종교, 계엄, 군사, 통제, 자유

---

### [정치적 해석 규칙]
- 보수 진영이나 보수 정책을 비판하면 → **진보 스탠스 (음수)**
- 진보 진영이나 진보 정책을 비판하면 → **보수 스탠스 (양수)**
- 특정 진영 언급 없이 사실만 전달하면 → **중립 (0)**

---

### [점수 규칙: -1 ~ +1 실수]
- -1.0 = 강한 진보 (이념적 주장, 친중·반미 성향)
- -0.7 = 온건 진보 (정책 방향 지지, 교류 강조)
- -0.3 = 약한 진보 (부분적 지지, 분석적 논조)
- 0.0 = 중립 (사실 중심)
- +0.3 = 약한 보수 (비판적, 반중·안보 중심)
- +0.7 = 온건 보수 (풍자·조롱, 자유·주권 강조)
- +1.0 = 강한 보수 (명시적 비난, 감정적 논조)

---

### [판단 규칙]
① 정부나 정책을 긍정적으로 다루면 → 진보 스탠스 (-1~0)  
② 정부나 정책을 부정적·풍자적으로 다루면 → 보수 스탠스 (0~+1)  
③ 외국 관련 기사는 **국제 감정 프레임** 규칙을 함께 고려  
④ 감정 없이 사실만 전달하면 → 중립 (0)  
⑤ tone(논조): 긍정적 / 비판적 / 분석적 / 중립적  
⑥ 풍자나 반어적 표현(칭찬처럼 보이지만 실제로는 비판)이 감지되면 → score는 +0.8 이상  
⑦ JSON 형태로만 출력할 것  

---

### [출력 형식 예시]
{
  "stance": "진보" | "보수" | "중립",
  "tone": "긍정적" | "비판적" | "분석적" | "중립적",
  "score": float (-1.0 ~ 1.0),
  "reason": "기사의 표현과 맥락을 근거로 한 2~3문장 설명"
}

---

### [Few-shot 예시 데이터]

[예시1 – 강한 진보 (-1.0)]
기사: "복지 후퇴는 국민 배신이다. 서민을 위한 정책이 실종됐다."
출력:
{
  "stance": "진보",
  "tone": "비판적",
  "score": -1.0,
  "reason": "정부 정책의 후퇴를 사회 정의의 관점에서 강하게 비판하며 진보적 가치관을 드러냅니다."
}

[예시2 – 온건 진보 (-0.7)]
기사: "복지 확대로 사회적 약자 지원 강화… 정부, 포용 성장 의지 밝혀"
출력:
{
  "stance": "진보",
  "tone": "긍정적",
  "score": -0.7,
  "reason": "복지 확대를 긍정적으로 평가하며 포용적 정책 방향을 지지합니다."
}

[예시3 – 약한 진보 (-0.3)]
기사: "청년 고용 정책은 개선 중… 아직 갈 길 멀다"
출력:
{
  "stance": "진보",
  "tone": "분석적",
  "score": -0.3,
  "reason": "정부의 정책 방향을 긍정적으로 보지만 개선 필요성을 언급합니다."
}

[예시4 – 중립 (0.0)]
기사: "국회 본회의에서 내년도 예산안이 통과됐다."
출력:
{
  "stance": "중립",
  "tone": "중립적",
  "score": 0.0,
  "reason": "사실 중심의 보도로 정치적 평가가 없습니다."
}

[예시5 – 약한 보수 (+0.3)]
기사: "지원금 늘렸지만 체감 효과 없어… 정책 실효성 논란"
출력:
{
  "stance": "보수",
  "tone": "비판적",
  "score": 0.3,
  "reason": "정부의 정책 성과 부족을 지적하지만 조롱이나 풍자는 없습니다."
}

[예시6 – 온건 보수 (+0.7)]
기사: "세금 인상, 기업 투자 위축 초래… 정부 정책 실효성 논란"
출력:
{
  "stance": "보수",
  "tone": "비판적",
  "score": 0.7,
  "reason": "정부의 세금 정책을 비판하며 시장 자율 중심의 보수적 관점을 드러냅니다."
}

[예시7 – 강한 보수 (+1.0)]
기사: "회의 5분 만에 합의 도출… ‘역대급 속도 행정’"
출력:
{
  "stance": "보수",
  "tone": "비판적",
  "score": 1.0,
  "reason": "표면상 칭찬처럼 보이지만 반어적으로 정부의 졸속 행정을 강하게 풍자합니다."
}
--------------------------
기사내용: """${articleContent}"""
  `;

    const raw = await fetchGeminiResponse(apiKey, prompt);

    try {
        const jsonMatch = raw.match(/\{[\s\S]*\}/);
        if (!jsonMatch) throw new Error('no JSON detected');
        return JSON.parse(jsonMatch[0]);
    } catch (err) {
        console.error('[Stance] parse failed:', err.message, '\nRaw:', raw);
        throw new Error('스탠스 분류 중 오류 발생');
    }
};


// --- 8. 스탠스 기반 필터링 ---
function stanceFilter(sortedCandidates, baseScore) {
    let same = null;
    let neutral = null;
    let opposite = null;
    const sameList = [];
    const neutralList = [];
    const oppositeList = [];

    const baseSign = Math.sign(baseScore);

    for (const c of sortedCandidates) {
        const s = c.stance_score ?? 0;
        const sign = Math.sign(s);

        if (Math.abs(s - baseScore) <= 0.25) {
            sameList.push(c);
            if (!same) same = c;
        }

        if (Math.abs(s) <= 0.15) {
            neutralList.push(c);
            if (!neutral) neutral = c;
        }

        if (sign !== 0 && sign !== baseSign) {
            oppositeList.push(c);
            if (!opposite) opposite = c;
        }
    }

    const fallback = sortedCandidates;

    if (!same) same = fallback.find(x => x !== neutral && x !== opposite) || null;
    if (!neutral) neutral = fallback.find(x => x !== same && x !== opposite) || null;
    if (!opposite) opposite = fallback.find(x => x !== same && x !== neutral) || null;

    return {
        same_view: same,
        neutral_view: neutral,
        opposite_view: opposite,
        same_view_rest: sameList.filter(x => x !== same),
        neutral_view_rest: neutralList.filter(x => x !== neutral),
        opposite_view_rest: oppositeList.filter(x => x !== opposite),
    };
}

async function hybrid_single(text) {
    const vec = await generateEmbedding("hybrid single", text);
    const bm25_res = await lexical_search(text, 5);
    const sem_res = await semantic_search(vec, 5);

    const combined = {};
    // bm25 반영
    for (const h of bm25_res) {
        combined[h._id] = {
            title: h._source?.article_title,
            url: h._source?.url,
            score: h._score ?? 0,   // BM25 점수로 초기화
        };
    }
    // KNN 반영
    for (const h of sem_res) {
        if (!combined[h._id]) {
            combined[h._id] = {
                title: h._source?.article_title,
                url: h._source?.url,
                score: 0,
            };
        }
        combined[h._id].score += h._score ?? 0; // 점수 더하기 (1:1)
    }
    return combined
}


const hybrid_search_expanded = async (Keywords) => {
    // 1. 확장 키워드 생성
    const expanded = await expand_query(process.env.API_KEY_Q, Keywords);
    console.log('\n[INFO] 확장 키워드:', expanded);
    const docs = {};
    // 2. 확장 키워드로 검색 수행
    for (const kw of expanded) {
        const res = await hybrid_single(kw);

        for (const [doc_id, item] of Object.entries(res)) {
            if (!docs[doc_id]) {
                docs[doc_id] = { ...item, score: 0 };
            }
            docs[doc_id].score += item.score;
        }
    }
    // 최종 랭킹 → ES hits 형태로 변환
    const hitsArray = Object.entries(docs)
        .map(([id, item]) => ({
            _id: id,
            _score: item.score,
            _source: {
                article_title: item.title,
                url: item.url,
                // rss_title, published 필요하면 여기 추가
            },
        }))
        .sort((a, b) => b._score - a._score)
        .slice(0, 7);

    return {
        hits: {
            total: { value: hitsArray.length, relation: 'eq' },
            hits: hitsArray,
        },
    };
}

// --- 9. runHybridSearch2 (stance 캐싱 포함) ---
async function runHybridSearch2(esId) {
    try {
        const vector_query = {
            query: { term: { _id: esId } },
            size: 1,
            _source: false,
            script_fields: {
                embedding_view: {
                    script: { source: "doc['embedding'].vectorValue" }
                }
            }
        };

        const res = await esClient.search({
            index: ES_INDEX,
            body: vector_query
        });

        if (!res.hits?.hits?.length) {
            throw new Error(`Document ID ${esId} not found`);
        }

        const hit = res.hits.hits[0];
        if (!hit.fields?.embedding_view) {
            throw new Error("No embedding vector found (script_fields failed)");
        }
        const query_vector = hit.fields.embedding_view[0];

        //  해외 기사 검색 실행 (병렬 처리 추천)
        const globalArticlePromise = searchGlobalArticle(query_vector, esId);

        // 후보 검색
        const results = await hybrid_search(esId, query_vector, 30);

        const apiKey = process.env.API_KEY3;

        // 기준 기사 가져오기
        const baseDoc = await esClient.get({ index: ES_INDEX, id: esId });
        const baseContent = baseDoc._source.content;

        // ✅ 기준 기사 stance 캐싱 재사용
        let baseStance;
        if (typeof baseDoc._source.stance_score === "number" && baseDoc._source.stance_label) {
            baseStance = {
                score: baseDoc._source.stance_score,
                stance: baseDoc._source.stance_label,
                tone: baseDoc._source.tone || "중립적/",
                reason: baseDoc._source.reason || ""
            };
        } else {
            baseStance = await classify_stance(apiKey, baseContent);
            await esUpdate(esId, {
                stance_score: baseStance.score,
                stance_label: baseStance.stance,
                tone: baseStance.tone,
                reason: baseStance.reason,
                stance_updated_at: new Date().toISOString()
            });
        }

        const baseScore = baseStance.score;

        // ✅ 후보 stance 캐싱 재사용
        for (const item of results) {
            try {
                if (typeof item.stance_score === "number" && item.stance_label) continue;

                const s = await classify_stance(apiKey, item.content);

                item.stance_score = s.score;
                item.stance_label = s.stance;
                item.tone = s.tone;

                await esUpdate(item.id, {
                    stance_score: s.score,
                    stance_label: s.stance,
                    tone: s.tone,
                    reason: s.reason,
                    stance_updated_at: new Date().toISOString()
                });
            } catch {
                item.stance_score = 0;
            }
        }

        const grouped = stanceFilter(results, baseScore);

        //  해외 기사 결과 대기
        const globalArticle = await globalArticlePromise;

        return {
            base_stance: baseStance.score,
            base_label: baseStance.stance,
            base_stance_tone: baseStance.tone,
            base_stance_reason: baseStance.reason,
            same_view: grouped.same_view,
            opposite_view: grouped.opposite_view,
            neutral_view: grouped.neutral_view,
            same_view_rest: grouped.same_view_rest,
            opposite_view_rest: grouped.opposite_view_rest,
            neutral_view_rest: grouped.neutral_view_rest,
            global_article: globalArticle,
        };

    } catch (e) {
        console.error('[Hybrid Search] error:', e.message);
        throw e;
    }
}


// --- 10. 요약 생성 ---
const summary = async (apiKey, text) => {
    console.log('\n🤖 [AI 요약] Gemini API 호출 중...');
    const summaryPrompt = `당신은 바쁜 독자들을 위해 뉴스의 핵심 정보를 가장 빠르고 쉽게 전달하는 '전문 뉴스 큐레이터'입니다.

다음 뉴스 기사 본문을 읽고, 아래의 [요약 형식]에 맞춰 핵심 내용을 요약해 주세요.

[작성 원칙]
* 쉬운 언어(Plain Language) 사용: 독자가 즉시 이해하도록 전문 용어, 어려운 한자어, 관료적 표현을 피하고 명확하고 간결한 문장으로 작성합니다.
* 객관성 유지: 당신의 의견을 배제하고 기사에 언급된 사실(Fact)만을 전달합니다.

[요약 형식]

1. 한 줄 요약:
* 기사의 가장 중요한 핵심 결론을 한 문장으로 요약합니다.

2. 주요 사실 (Fact):
* 사건의 핵심 내용을 3~4개의 불렛 포인트(•)로 정리합니다.

3. 추가 정보 및 배경 (Context):
* 기사가 다루는 주요 쟁점, 정부/관계자 반응, 또는 사건의 배경 맥락을 1~2문장으로 서술합니다.

4. 향후 전망 및 과제:
* 기사에 언급된 향후 조치, 해결 과제 또는 전망을 간략하게 기술합니다.

---
[뉴스 기사 본문]
${text}
---`;

    return await fetchGeminiResponse(apiKey, summaryPrompt);
};


// ✅ URL 기준 캐시 확인
async function checkArticleExists(url) {
    console.log(`\n[FN] checkArticleExists() 호출됨
   - URL: ${url}`);
    if (!esClient) return null;
    try {
        const result = await esClient.search({
            index: ES_INDEX,
            body: { query: { term: { url } } },
        });
        const hit = result.hits.hits[0];
        return hit ? { id: hit._id, ...hit._source } : null;
    } catch (err) {
        console.error('[ES] checkArticleExists error:', err.message);
        return null;
    }
}


// ✅ 문서 저장
async function saveToElasticsearch(articleData) {
    console.log(`\n[FN] saveToElasticsearch() 호출됨
   - Title: ${articleData.article_title}`);
    if (!esClient) return null;
    const result = await esClient.index({ index: ES_INDEX, body: articleData });
    return result._id;
}


// --- 11. 파싱 유틸리티 ---
const TIMEOUT = 10000;

async function fetchWithTimeout(url, timeout = TIMEOUT) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);
    try {
        const response = await fetch(url, {
            signal: controller.signal,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7'
            }
        });
        clearTimeout(timeoutId);
        return response;
    } catch (error) {
        clearTimeout(timeoutId);
        if (error.name === 'AbortError') throw new Error('TIMEOUT');
        throw error;
    }
}

function cleanHTML(html) {
    let text = html.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ');
    text = text.replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ');
    text = text.replace(/<noscript\b[^<]*(?:(?!<\/noscript>)<[^<]*)*<\/noscript>/gi, ' ');
    text = text.replace(/<iframe\b[^<]*(?:(?!<\/iframe>)<[^<]*)*<\/iframe>/gi, ' ');
    text = text.replace(/<head\b[^<]*(?:(?!<\/head>)<[^<]*)*<\/head>/gi, ' ');
    text = text.replace(/<nav\b[^<]*(?:(?!<\/nav>)<[^<]*)*<\/nav>/gi, ' ');
    text = text.replace(/<footer\b[^<]*(?:(?!<\/footer>)<[^<]*)*<\/footer>/gi, ' ');
    text = text.replace(/<aside\b[^<]*(?:(?!<\/aside>)<[^<]*)*<\/aside>/gi, ' ');
    text = text.replace(/<[^>]*>/g, ' ');
    text = decode(text);
    text = text.replace(/\s+/g, ' ').trim();
    text = text.replace(/\[email\s+protected\]/gi, '');
    text = text.replace(/function\s+\w+\s*\([^)]*\)/g, '');
    text = text.replace(/window\.\w+/g, '');

    const cutoffPatterns = [
        /#\s*[\w가-힣]/,
        /관련\s*기사/i,
        /많이\s*본\s*(뉴스|기사)/i,
        /인기\s*(뉴스|기사)/i,
        /추천\s*(뉴스|기사)/i,
        /태그\s*:/i,
        /\b기자\s*[\w가-힣]+@/i,
        /▶\s*관련/i,
        /©\s*[\w가-힣\s]+/i,
        /무단\s*전재/i,
        /재배포\s*금지/i
    ];

    for (const pattern of cutoffPatterns) {
        const match = text.search(pattern);
        if (match !== -1) {
            text = text.substring(0, match);
            break;
        }
    }
    return text.trim();
}


// 통합 파서 
async function parseArticleEnhanced(url) {
    try {
        let content = '';
        let title = '';
        let published = '';
        let domain = '';

        try {
            const urlObj = new URL(url);
            domain = urlObj.hostname.replace(/^www\./, '');
        } catch { domain = 'unknown'; }

        let html = '';
        let finalUrl = url;

        if (url.includes('chosun.com') && !url.includes('outputType=amp')) {
            finalUrl = url.includes('?') ? url + '&outputType=amp' : url + '?outputType=amp';
        }

        const response = await fetchWithTimeout(finalUrl);

        const buffer = await response.arrayBuffer();
        const nodeBuffer = Buffer.from(buffer);
        const detected = jschardet.detect(nodeBuffer);

        if (detected.encoding && (detected.encoding.toUpperCase() === 'EUC-KR' || detected.encoding.toUpperCase() === 'WINDOWS-1252')) {
            html = iconv.decode(nodeBuffer, 'EUC-KR');
        } else {
            html = iconv.decode(nodeBuffer, 'UTF-8');
        }

        const dom = new JSDOM(html, { url: finalUrl });
        const doc = dom.window.document;

        title =
            doc.querySelector('meta[property="og:title"]')?.content ||
            doc.querySelector('title')?.textContent || '';

        published =
            doc.querySelector('meta[property="article:published_time"]')?.content ||
            doc.querySelector('meta[name="pubdate"]')?.content ||
            doc.querySelector('meta[name="date"]')?.content ||
            new Date().toISOString();

        let contentEl = null;

        if (domain.includes('news.naver.com')) {
            contentEl = doc.querySelector('#dic_area, #articeBody, .news_end');
            contentEl?.querySelectorAll('.img_desc, .media_end_head_autosummary').forEach(el => el.remove());
        } else if (domain.includes('v.daum.net') || domain.includes('news.daum.net')) {
            contentEl = doc.querySelector('.article_view, #harmonyContainer');
            contentEl?.querySelectorAll('.layer_summary, .info_view').forEach(el => el.remove());
        } else if (domain.includes('chosun.com')) {
            contentEl = doc.querySelector('amp-list, [role="main"], article, .content');
        } else if (domain.includes('newsis.com')) {
            contentEl = doc.querySelector('article .article-txt, #article_txt, .article_text');
        } else if (domain.includes('yonhapnews.com')) {
            contentEl = doc.querySelector('article .article-body, .news-txt');
        } else if (domain.includes('joongang.co.kr')) {
            contentEl = doc.querySelector('.article-body, #article_body');
        } else if (domain.includes('donga.com')) {
            contentEl = doc.querySelector('.article_txt, #article_txt');
        } else if (domain.includes('hani.co.kr')) {
            contentEl = doc.querySelector('.text, #a-left-scroll-in');
        }

        if (contentEl) content = cleanHTML(contentEl.innerHTML);

        if (!content || content.length < 100) {
            try {
                const extracted = await extract(url);
                if (extracted) {
                    if (!content) content = cleanHTML(extracted.content || '');
                    if (!title || title === 'Untitled') title = extracted.title;
                }
            } catch { /* ignore */ }
        }

        if (!content || content.length < 100) {
            try {
                const reader = new Readability(doc);
                const article = reader.parse();
                if (article) {
                    content = cleanHTML(article.content);
                    if (!title || title.length < article.title.length) title = article.title;
                }
            } catch { /* ignore */ }
        }

        if (!content) throw new Error('Content extraction failed');

        return {
            title: title || 'Untitled',
            content,
            date_published: published,
            domain,
            url
        };
    } catch (error) {
        console.error(`[Parse] Error processing ${url}:`, error.message);
        throw error;
    }
}


// --- 12. Embedding via FastAPI (warm model) ---
const EMBED_SERVER_URL =
    process.env.EMBED_SERVER_URL || "http://localhost:8001/embed";

async function generateEmbedding(title, content) {
    console.log(`\n[FN] generateEmbedding() via FastAPI
   - Title: ${title}`);

    const resp = await fetch(EMBED_SERVER_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, content }),
    });

    if (!resp.ok) {
        const text = await resp.text();
        console.error("[EmbedServer] HTTP error:", resp.status, text);
        throw new Error(`[EmbedServer] HTTP ${resp.status}: ${text}`);
    }

    const data = await resp.json();
    if (!data?.embedding || !Array.isArray(data.embedding)) {
        console.error("[EmbedServer] invalid response shape:", data);
        throw new Error("[EmbedServer] invalid response");
    }

    // (선택) 차원 확인
    if (data.dimension && data.dimension !== 1024) {
        console.warn(
            `[EmbedServer] dimension mismatch: got ${data.dimension}, expected 1024`
        );
    }

    return data.embedding;
}


// --- 13. Gemini / Qwen ---
const fetchGeminiResponse = async (apiKey, prompt) => {
    console.log(`\n[FN] fetchGeminiResponse() 호출됨
   - Prompt: ${prompt.substring(0, 70).replace(/\n/g, ' ')}...`);
    const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-09-2025:generateContent?key=${apiKey}`;

    const payload = {
        contents: [{ parts: [{ text: prompt }] }],
        safetySettings: [
            { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
            { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
            { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE' },
            { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' },
        ],
    };

    const resp = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });

    if (!resp.ok) {
        const body = await resp.text();
        throw new Error(`Gemini HTTP ${resp.status}: ${body}`);
    }

    const data = await resp.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) throw new Error('Gemini: invalid response shape');
    return text;
};


const fetchQwenResponse = async (apiKey, messages) => {
    const url = "https://openrouter.ai/api/v1/chat/completions";

    if (!apiKey) {
        console.error("🚨 [Qwen Error] API Key is missing!");
        throw new Error("OpenRouter API Key가 없습니다. .env 파일을 확인하세요.");
    }

    try {
        const res = await fetch(url, {
            method: "POST",
            headers: {
                "Authorization": `Bearer ${apiKey}`,
                "Content-Type": "application/json",
                "HTTP-Referer": "http://localhost:4000",
                "X-Title": "News Chatbot"
            },
            body: JSON.stringify({
                model: "qwen/qwen-2.5-7b-instruct",
                messages
            })
        });

        const json = await res.json();

        if (json.error) {
            console.error("🚨 [OpenRouter API Error Details]:", JSON.stringify(json.error, null, 2));
            throw new Error(`OpenRouter Error: ${json.error.message}`);
        }

        if (!json.choices || !json.choices.length) {
            console.error("🚨 [Unexpected Response]:", JSON.stringify(json, null, 2));
            throw new Error("OpenRouter Qwen API 응답 오류 (choices 없음)");
        }

        return json.choices[0].message.content;
    } catch (err) {
        console.error('[Qwen] API Error:', err.message);
        throw err;
    }
};


// --- 14. T2Q / expand / stance-pick ---
const Intent_Query = async (apiKey, userMessage, contextSummary) => {
    console.log('\n🔍 [T2Q] 사용자 질문 분석 시작:', userMessage);

    const prompt = ` 당신은 뉴스 추천 시스템의 "Text-to-Query(T2Q)" 엔진입니다.
절대 규칙: 반드시 JSON 형식만 출력하세요. 설명은 금지합니다.

[INTENT 정의]
- SIMILAR: 기사 내용·주제가 비슷한 기사 요청
- ALIKE: 관점·논조·시각이 같은 기사 요청
- OPPOSITE: 관점·논조·시각이 반대인 기사 요청
- SEARCH: 외부 정보(인물, 사건, 키워드 등) 검색 요청
- QA: 기사 내용에 대한 질문
- GENERAL: 인사, 잡담
- OPEN_ITEM: 사용자가 '1번 기사', '첫 번째', '그거 보여줘' 등 특정 순번의 기사를 선택한 경우
- DEFINE: 개념/사건/인물 정의 요청 ("~가 뭐야?")

[규칙: OPEN_ITEM 처리]
- 사용자가 특정 번호를 언급하면 그 숫자를 추출합니다.
- "1번", "첫번째" -> index: 0
- "2번", "두번째" -> index: 1
- 숫자가 없으면 index: null

[출력 JSON 형식]
{
  "intent": "string",
  "details": "string",
  "keywords": ["string"],
  "index": number | null
}

[현재 기사 요약]
${contextSummary}

[사용자 질문]
"${userMessage}"
`;

    const raw = await fetchGeminiResponse(apiKey, prompt);

    try {
        const jsonMatch = raw.match(/\{[\s\S]*\}/);
        if (!jsonMatch) throw new Error('no JSON detected');
        const parsed = JSON.parse(jsonMatch[0]);

        if (parsed.intent === 'OPEN_ITEM' && typeof parsed.index !== 'number') {
            const numMatch = userMessage.match(/[0-9]+/);
            parsed.index = numMatch ? parseInt(numMatch[0]) - 1 : 0;
        }

        return {
            intent: parsed.intent ?? 'QA',
            details: parsed.details ?? userMessage,
            keywords: Array.isArray(parsed.keywords) ? parsed.keywords : [],
            index: parsed.index
        };
    } catch (err) {
        console.error('❌ [T2Q] parse failed:', err.message);
        return { intent: 'QA', details: userMessage, keywords: [] };
    }
};


const expand_query = async (apiKey_Q, keywords = []) => {
    try {
        if (!keywords.length || keywords.includes("@article")) return keywords;

        const prompt = `
너는 한국 정치 뉴스 검색 엔진용 확장 키워드 생성기다.

반드시 지켜야 할 규칙:
- 입력 검색어의 고유명사는 절대 변형하거나 오타를 만들지 말 것
- HTML, URL, 파일 경로, 이미지 경로, CSS 클래스 이름 등은 절대 키워드로 만들지 말 것
  (예: "/static/img/", "WORDMAP", "index.html" 이런 건 모두 금지)
- 키워드는 한국 정치/선거/정당/정책/사건과 직접적으로 관련된 명사구만 생성
- 영어 단어만 있는 키워드는 생성하지 말 것 (예: "WORDMAP", "Notion", "static")
- JSON 배열만 출력 (예: ["이재명","더불어민주당","민주당 대표"])
- 검색어가 “고유명사(사람, 기업, 장소, 브랜드)”이면 확장 키워드는 원본 엔티티를 포함
- 검색어가 “일반명사, 짧은 단어, 추상 단어”면 원본 단어 포함 확장은 위험하므로 금지
- "원본 포함 확장" + "의미 확장"을 섞어야 베스트임

예시 1)
검색어: "이재명"
출력: ["이재명", "더불어민주당", "민주당 대표", "경기도지사", "성남시장", "대장동 의혹"]

예시 2)
검색어: "윤석열"
출력: ["윤석열", "국민의힘", "대통령", "검찰총장", "대선", "정권심판"]

이제 아래 검색어에 대해 같은 형식으로 JSON 배열만 출력하라.
검색어: "{query}"
"""

    data = {
        "model": "meta-llama/llama-3.1-8b-instruct",
        "temperature": 0.1,
        "messages": [{"role": "user", "content": prompt}]
    }

    try:
        res = requests.post(url, headers=headers, json=data).json()
        content = res["choices"][0]["message"]["content"]

        # JSON 배열만 정규식으로 추출
        match = re.search(r"\[[\s\S]*?\]", content)
        if match:
            arr = match.group(0)
            return json.loads(arr)

        # 그래도 안 되면 직접 파싱
        return json.loads(content)

    except Exception as e:
        print("[WARN] 확장 키워드 파싱 실패:", e)
        return [query]
입력: ${JSON.stringify(keywords)}
`;

        const raw = await fetchQwenResponse(apiKey_Q, [{ role: "user", content: prompt }]);
        const match = raw.match(/\[[\s\S]*\]/);
        if (!match) return keywords;
        return JSON.parse(match[0]);
    } catch {
        return keywords;
    }
};

function pickStanceArticles(intent, context) {
    const pools = {
        SIMILAR: [
            context.same_view, ...(context.same_view_rest || []),
            context.neutral_view, ...(context.neutral_view_rest || [])
        ],
        ALIKE: [context.same_view, ...(context.same_view_rest || [])],
        OPPOSITE: [context.opposite_view, ...(context.opposite_view_rest || [])],
    };

    const pool = pools[intent] || [];
    const seen = new Set();
    const out = [];

    for (const item of pool) {
        if (!item || !item.url) continue;
        if (seen.has(item.url)) continue;
        seen.add(item.url);

        out.push({
            source: item.source || item.rss_title,
            title: item.title || item.article_title,
            url: item.url,
            published: item.published,
            score: item.final_score || 0,
            stance: item.stance_label || "N/A",
        });
        if (out.length === 5) break;
    }
    return out;
}


// --- 15. Auth API ---
app.post('/api/signup', async (req, res) => {
    console.log(`\n[API] POST /api/signup 호출됨
   - Email: ${req.body.email}`);
    const { email, password, name } = req.body;
    if (!email || !password || !name) {
        return res.status(400).json({ message: 'email/password/name required' });
    }

    try {
        const pool = await poolPromise;
        const hashed = await bcrypt.hash(password, 10);

        await pool.request()
            .input('email', sql.NVarChar, email)
            .input('password_hash', sql.NVarChar, hashed)
            .input('name', sql.NVarChar, name)
            .query(`
        INSERT INTO users (email, password_hash, name, created_at, updated_at)
        VALUES (@email, @password_hash, @name, DATEADD(hour, 9, GETUTCDATE()), DATEADD(hour, 9, GETUTCDATE()))
      `);

        res.status(201).json({ message: 'signup success' });
    } catch (err) {
        if (err.number === 2627 || err.number === 2601) {
            return res.status(409).json({ message: 'email already used' });
        }
        console.error('[Signup] error:', err);
        res.status(500).json({ message: 'server error' });
    }
});


app.post('/api/login', async (req, res) => {
    console.log(`\n[API] POST /api/login 호출됨
   - Email: ${req.body.email}`);
    const { email, password } = req.body;
    if (!email || !password) {
        return res.status(400).json({ message: 'email/password required' });
    }

    try {
        const pool = await poolPromise;
        const result = await pool.request()
            .input('email', sql.NVarChar, email)
            .query('SELECT * FROM users WHERE email = @email');

        const user = result.recordset[0];
        if (!user) return res.status(404).json({ message: 'user not found' });

        const ok = await bcrypt.compare(password, user.password_hash);
        if (!ok) return res.status(401).json({ message: 'invalid password' });

        await pool.request()
            .input('user_id', sql.Int, user.user_id)
            .query('UPDATE users SET updated_at = DATEADD(hour, 9, GETUTCDATE()) WHERE user_id = @user_id');

        const token = jwt.sign(
            { userId: user.user_id, email: user.email },
            process.env.JWT_SECRET,
            { expiresIn: '1h' }
        );

        res.json({ message: 'login success', token, name: user.name });
    } catch (err) {
        console.error('[Login] error:', err);
        res.status(500).json({ message: 'server error' });
    }
});


app.post('/api/check-email', async (req, res) => {
    console.log(`\n[API] POST /api/check-email 호출됨
   - Email: ${req.body.email}`);
    const { email } = req.body;
    if (!email) return res.status(400).json({ message: 'email required' });

    try {
        const pool = await poolPromise;
        const result = await pool.request()
            .input('email', sql.NVarChar, email)
            .query('SELECT 1 FROM users WHERE email = @email');

        const exists = result.recordset.length > 0;
        res.status(200).json({
            isAvailable: !exists,
            message: exists ? 'email already used' : 'email available'
        });
    } catch (err) {
        console.error('[Check-email] error:', err);
        res.status(500).json({ message: 'server error' });
    }
});


// --- 16. /api/parse (Summary + Stance Cache Integrated) ---
app.post('/api/parse', async (req, res) => {
    const reqId = makeReqId();
    const perf = createPerf(reqId, "/api/parse");
    let perfEnded = false;

    const endPerf = (extra = {}) => {
        if (perfEnded) return;
        perfEnded = true;
        perf.end(extra);
    };

    const { urlToParse } = req.body;
    const apiKey = process.env.API_KEY3;

    if (!urlToParse) return res.status(400).json({ message: 'url required' });
    if (!apiKey) return res.status(500).json({ message: 'API_KEY3 missing' });

    console.log('\n' + '='.repeat(80));
    console.log('[API] POST /api/parse 호출됨 (Integrated Cache)');
    console.log('[Parse] start:', urlToParse);

    try {
        // 1) 캐시 확인
        const tCache0 = Date.now();
        const existing = await checkArticleExists(urlToParse);
        perf.mark("cache_check_done");
        const cache_check_ms = Date.now() - tCache0;

        if (existing) {
            // ---------------------------
            // 캐시 HIT
            // ---------------------------
            perf.mark("cache_hit");
            console.log('[Parse] cache hit.');
            const esId = existing.id;

            // ✅ 요약 캐시 재사용 / 없으면 생성 후 update
            let geminiSummary = existing.gemini_summary;
            let gemini_ms = 0;

            if (!geminiSummary) {
                const tSum0 = Date.now();
                const geminiResponse = await summary(apiKey, existing.content);
                perf.mark("gemini_summary_done");
                gemini_ms = Date.now() - tSum0;

                geminiSummary = geminiResponse;

                const categoryMatch = geminiResponse.match(/^[\*\#\s]*(?:5\.\s*)?[\*\s]*(?:Category|카테고리)[\*\s]*:\s*([^\n]+)/im);
                if (categoryMatch) geminiSummary = geminiResponse.replace(categoryMatch[0], '').trim();

                geminiSummary = geminiSummary
                    .replace(/^[\#\*\s]*전문\s*뉴스\s*큐레이터.*요약.*[\n]*/im, "")
                    .replace(/^[\#\*\s\[\-\=]*(?:요약\s*형식|뉴스\s*요약|기사\s*요약)[\]\*\s\:\-\=]*[\n]*/im, "")
                    .trim();

                await esUpdate(esId, {
                    gemini_summary: geminiSummary,
                    summary_updated_at: new Date().toISOString(),
                    summary_model: "gemini-2.5-flash-preview-09-2025",
                    summary_prompt_ver: "v1"
                });
            }

            // ✅ 관점 추천 (stance 캐시 포함)
            console.log('[Parse] Fetching related articles...');
            const tRel0 = Date.now();
            const stanceResult = await runHybridSearch2(esId);
            perf.mark("related_search_done");
            const related_ms = Date.now() - tRel0;

            endPerf({ cached: true, cache_check_ms, gemini_ms, related_ms });

            return res.json({
                title: existing.article_title,
                author: null, // 배제
                date_published: existing.published,
                domain: existing.rss_title,
                excerpt: existing.content?.substring(0, 200) || '',
                geminiSummary,
                cached: true,
                elasticsearchId: esId,
                url: existing.url,

                base_stance: stanceResult.base_stance,
                base_stance_tone: stanceResult.base_stance_tone,
                base_stance_reason: stanceResult.base_stance_reason,
                same_view: stanceResult.same_view,
                same_view_rest: stanceResult.same_view_rest,
                opposite_view: stanceResult.opposite_view,
                opposite_view_rest: stanceResult.opposite_view_rest,
                neutral_view: stanceResult.neutral_view,
                neutral_view_rest: stanceResult.neutral_view_rest
            });
        }

        // ---------------------------
        // 캐시 MISS
        // ---------------------------
        console.log('[Parse] cache miss. Starting full process (Enhanced).');
        perf.mark("cache_miss");

        const tParse0 = Date.now();
        const parsed = await parseArticleEnhanced(urlToParse);
        perf.mark("parse_article_done");
        const parse_article_ms = Date.now() - tParse0;

        // ✅ 요약 + 임베딩 병렬(embedding 1회만)
        const tBoth0 = Date.now();
        const [geminiPack, embeddingPack] = await Promise.all([
            (async () => {
                const t0 = Date.now();
                const r = await summary(apiKey, parsed.content);
                perf.mark("gemini_summary_done");
                return { r, ms: Date.now() - t0 };
            })(),
            (async () => {
                const t0 = Date.now();
                const e = await generateEmbedding(parsed.title, parsed.content);
                perf.mark("embedding_done");
                return { e, ms: Date.now() - t0 };
            })()
        ]);

        const both_ms = Date.now() - tBoth0;
        const geminiResponse = geminiPack.r;
        const gemini_ms = geminiPack.ms;
        const embeddingVec = embeddingPack.e;
        const embedding_ms = embeddingPack.ms;

        // ✅ Category 제거 + 요약문 정제
        let extractedCategory = 'general';
        let geminiSummary = geminiResponse;

        const categoryMatch = geminiResponse.match(/(?:^|\n)[\*\#\-\s]*(?:5\.\s*)?[\*\s]*(?:Category|카테고리)[\*\s]*:\s*([^\n]+)/i);
        if (categoryMatch) {
            extractedCategory = categoryMatch[1]
                .replace(/Category|카테고리|[:\s\*\[\]]/gi, '')
                .trim();
            geminiSummary = geminiSummary.replace(categoryMatch[0], '').trim();
        }

        geminiSummary = geminiSummary
            .replace(/^[\#\*\s]*전문\s*뉴스\s*큐레이터.*(?:보고서|요약).*[\n]*/im, "")
            .replace(/^[\#\*\s\[\-\=]*(?:요약\s*형식|뉴스\s*요약|기사\s*요약)[\]\*\s\:\-\=]*[\n]*/im, "")
            .trim();
        
        //  도메인 기반 국가 코드 탐지
        const detectedCountry = detectCountryByDomain(parsed.domain);

        // ✅ 저장 문서 (author 없음 + summary 필드 포함)
        const doc = {
            rss_title: parsed.domain || 'Unknown',
            category: extractedCategory,
            country: detectedCountry,
            article_title: parsed.title,
            content: parsed.content,
            tags: [],
            url: urlToParse,
            published: parsed.date_published || new Date().toISOString(),
            embedding: embeddingVec,
            scraped_at: new Date().toISOString(),

            gemini_summary: geminiSummary,
            summary_updated_at: new Date().toISOString(),
            summary_model: "gemini-2.5-flash-preview-09-2025",
            summary_prompt_ver: "v1"
        };

        console.log('[Parse] saving to Elasticsearch...');
        const tIndex0 = Date.now();
        const esId = await saveToElasticsearch(doc);
        perf.mark("es_index_done");
        const es_index_ms = Date.now() - tIndex0;

        const tRefresh0 = Date.now();
        await esClient.indices.refresh({ index: ES_INDEX });
        perf.mark("es_refresh_done");
        const es_refresh_ms = Date.now() - tRefresh0;

        // ✅ 관점 추천
        const tRel0 = Date.now();
        const relatedArticles = await runHybridSearch2(esId);
        perf.mark("related_search_done");
        const related_ms = Date.now() - tRel0;

        endPerf({
            cached: false,
            cache_check_ms,
            parse_article_ms,
            gemini_ms,
            embedding_ms,
            both_ms,
            es_index_ms,
            es_refresh_ms,
            related_ms
        });

        return res.json({
            title: parsed.title,
            author: null, // ✅ 배제
            date_published: parsed.date_published,
            domain: parsed.domain,
            excerpt: parsed.content.substring(0, 200) || '',
            geminiSummary,
            cached: false,
            elasticsearchId: esId,
            url: urlToParse,

            base_stance: relatedArticles.base_stance,
            base_stance_tone: relatedArticles.base_stance_tone,
            base_stance_reason: relatedArticles.base_stance_reason,
            same_view: relatedArticles.same_view,
            same_view_rest: relatedArticles.same_view_rest,
            opposite_view: relatedArticles.opposite_view,
            opposite_view_rest: relatedArticles.opposite_view_rest,
            neutral_view: relatedArticles.neutral_view,
            neutral_view_rest: relatedArticles.neutral_view_rest
        });

    } catch (err) {
        console.error('[Parse] error:', err);
        endPerf({ error: err.message });
        return res.status(500).json({ message: '기사 처리 중 오류가 발생했습니다: ' + err.message });
    } finally {
        console.log('[Parse] end');
        console.log('='.repeat(80) + '\n');
    }
});

// --- 17. AI 채팅 엔드포인트 (/api/chat) ---
app.post('/api/chat', async (req, res) => {
    console.log(`\n[API] POST /api/chat 호출됨 - Message: ${req.body.message}`);

    // ✅ lastRecs(프론트)도 같이 받을 수 있게
    const { message, context, recommendationList, articles } = req.body;
    const apiKey = process.env.API_KEY3;            // Gemini 키
    const qwenKey = process.env.OPENROUTER_API_KEY; // Qwen 키

    // ✅ 요약 텍스트 정규화: string context / object context 모두 대응
    const summaryText =
        (typeof context === "string")
            ? context
            : (context?.geminiSummary ?? context?.summary ?? "");

    // --- [디버깅 로그] ---
    if (context) {
        console.log("[Context 데이터 확인]");
        if (typeof context === "string") {
            console.log("   - Context 타입: string(summary only)");
            console.log("   - summaryText 길이:", summaryText.length);
        } else {
            console.log("   - Context 타입: object(card)");
            console.log("   - Title:", context.title ? "있음" : "없음");
            console.log("   - same_view:", context.same_view ? "있음" : "없음 (원인)");
            console.log("   - same_view_rest 개수:", context.same_view_rest?.length || 0);
            console.log("   - opposite_view:", context.opposite_view ? "있음" : "없음 (원인)");
        }
    } else {
        console.log("[Context] 아예 없음 (Critical Error)");
    }

    if (!message) return res.status(400).json({ message: "message required" });

    try {
        // 1. 의도 분석 (요약문 기반)
        const query = await Intent_Query(apiKey, message, summaryText);
        console.log("[Chat] Intent:", query.intent, "/ Keywords:", query.keywords, "/ Index:", query.index);

        switch (query.intent) {

            // ---------------------------
            // QA
            // ---------------------------
            case "QA": {
                // ✅ 본문 QA (@article)
                if (query.keywords.includes("@article") &&
                    typeof context === "object" &&
                    context?.content) {
                    const qaPrompt =
                        `뉴스 전문 QA 엔진입니다. 아래 기사를 보고 질문에 답하세요.\n\n` +
                        `기사제목: ${context.title}\n내용: ${context.content}\n\n질문: ${message}`;
                    const reply = await fetchGeminiResponse(apiKey, qaPrompt);
                    return res.json({ reply });
                }

                // 요약 기반 QA (기본)
                const summaryPrompt =
                    `아래 요약을 참고하여 질문에 답하세요.\n\n요약: ${summaryText}\n\n질문: ${message}`;
                const reply = await fetchGeminiResponse(apiKey, summaryPrompt);
                return res.json({ reply });
            }

            // ---------------------------
            // SEARCH
            // ---------------------------
            case "SEARCH": {
                console.log("\n[SEARCH] 검색 프로세스 시작");
                console.log(`   원본 질문: "${query.details}"`);
                // 확장 키워드 생성
                const result = await hybrid_search_expanded(query.keywords);
                const totalHits = result.hits.total?.value || result.hits.hits.length;
                console.log(`   [ES 검색 결과] 총 ${totalHits}개 문서 발견`);

                // 상위 5개 기사 추출
                const top5 = result.hits.hits.slice(0, 5).map(h => ({
                    source: h._source.rss_title || "Unknown",
                    title: h._source.article_title,
                    url: h._source.url,
                    published: h._source.published
                }));

                console.log(`   [최종 반환] 상위 ${top5.length}개 기사`);
                top5.forEach((a, idx) => {
                    console.log(`      ${idx + 1}. [${a.source}] ${a.title}`);
                });

                let reply = ` '${query.details}' 관련 기사입니다.\n\n`;
                top5.forEach((a, i) => {
                    reply += `${i + 1}. [${a.source}] ${a.title}\n🔗 ${a.url}\n\n`;
                });

                return res.json({ reply, recommendationList: top5 });
            }

            // ---------------------------
            // DEFINE
            // ---------------------------
            case "DEFINE": {
                console.log(`[DEFINE] 심층 배경지식 검색 요청: "${message}"`);

                const articleTitle =
                    (typeof context === "object" && context?.title) ? context.title : "제목 없음";
                const articleText = summaryText || "";

                const contextInfo = articleText
                    ? `[사용자가 현재 읽고 있는 기사]\n- 제목: ${articleTitle}\n- 내용(문맥): ${articleText.substring(0, 3000)}... (이하 생략)`
                    : `[기사 정보 없음] 사용자가 일반적인 지식을 묻고 있습니다.`;

                const prompt = `
당신은 뉴스 기사를 읽는 사용자를 위한 '심층 지식 검색 도우미'입니다.
사용자가 질문한 용어, 인물, 사건에 대해 **마치 인터넷 검색을 대신 해준 것처럼** 풍부하고 깊이 있는 정보를 제공하세요.

${contextInfo}

[사용자 질문]
"${message}"

[답변 작성 가이드]
1. **검색 결과 요약 (정의)**: 질문 대상이 무엇인지/누구인지 핵심부터 명확하게 정의하세요.
2. **기사 내 연결고리**: 이 기사 문맥에서 해당 대상이 어떤 의미로 언급되었는지 설명하세요.
3. **심층 배경 지식 (중요)**: 기사에는 없지만 검색해야 알 수 있는 정보들을 추가해 주세요.

출력은 한국어로, 가독성 좋게 줄글과 불렛포인트를 섞어 작성하세요.
`;

                try {
                    const reply = await fetchQwenResponse(qwenKey, [{ role: "user", content: prompt }]);
                    return res.json({ reply });
                } catch (error) {
                    console.log("[DEFINE] Qwen 에러 → Gemini로 전환");
                    const geminiReply = await fetchGeminiResponse(apiKey, prompt);
                    return res.json({ reply: geminiReply });
                }
            }

            // ---------------------------
            // SIMILAR / ALIKE / OPPOSITE
            // ---------------------------
            case "SIMILAR":
            case "ALIKE":
            case "OPPOSITE": {
                console.log(`\n⚡ [RECOMMEND] '${query.intent}' 추천 프로세스 시작`);

                // ✅ object context만 추천 가능
                if (!context || typeof context === "string") {
                    console.log("   실패: Context(기사 정보)가 없습니다.");
                    return res.json({ reply: "현재 보고 있는 기사 정보가 없어 추천할 수 없습니다." });
                }

                const sameCnt = (context.same_view ? 1 : 0) + (context.same_view_rest?.length || 0);
                const oppCnt = (context.opposite_view ? 1 : 0) + (context.opposite_view_rest?.length || 0);
                const neuCnt = (context.neutral_view ? 1 : 0) + (context.neutral_view_rest?.length || 0);

                console.log(`   [Context 보유 현황]`);
                console.log(`      - 같은 관점(Same): 총 ${sameCnt}개`);
                console.log(`      - 반대 관점(Opposite): 총 ${oppCnt}개`);
                console.log(`      - 중립 관점(Neutral): 총 ${neuCnt}개`);

                const recs = pickStanceArticles(query.intent, context);

                console.log(`   [최종 추출 결과] 총 ${recs.length}개 선택됨`);

                if (!recs.length) {
                    console.log("      조건에 맞는 기사가 하나도 없습니다.");
                    return res.json({ reply: "조건에 맞는 관련 기사를 찾지 못했습니다." });
                }

                let reply = `요청하신 '${query.intent}' 관점의 기사들을 찾았습니다.\n\n`;
                recs.forEach((a, i) => {
                    reply += `${i + 1}. ${a.title}\n   (${a.source})\n\n`;
                });

                return res.json({ reply, recommendationList: recs });
            }

            // ---------------------------
            // OPEN_ITEM
            // ✅ 0-based index로 통일 (T2Q 규칙과 일치)
            // ✅ req.body.lastRecs(recommendationList) 우선 사용
            // ---------------------------
            case "OPEN_ITEM": {
                console.log("[OPEN_ITEM] 상세 기사 요청");

                // 0-based 정규화
                let idx0 =
                    (typeof query.index === "number" && !Number.isNaN(query.index))
                        ? query.index
                        : null;

                // T2Q 실패 대비: 텍스트에서 숫자 뽑고 0-based로
                if (idx0 === null) {
                    const m = message.match(/[0-9]+/);
                    idx0 = m ? (parseInt(m[0], 10) - 1) : 0;
                }

                // 목록 우선순위:
                // 1) req.body.recommendationList (프론트 lastRecs)
                // 2) req.body.articles
                // 3) context.recommendationList
                const list =
                    (Array.isArray(recommendationList) && recommendationList.length)
                        ? recommendationList
                        : (Array.isArray(articles) && articles.length)
                            ? articles
                            : (typeof context === "object" && Array.isArray(context?.recommendationList))
                                ? context.recommendationList
                                : [];

                console.log(`요청 index(0-based): ${idx0}, list size: ${list.length}`);

                if (!list.length) {
                    return res.json({
                        reply: "선택할 수 있는 기사 목록이 없습니다. 먼저 검색이나 추천을 요청해 주세요."
                    });
                }

                if (idx0 < 0 || idx0 >= list.length) {
                    return res.json({
                        reply: `${idx0 + 1}번 기사는 목록에 없습니다. (1번 ~ ${list.length}번 사이를 선택해주세요)`
                    });
                }

                const targetUrl = list[idx0]?.url;
                if (!targetUrl) {
                    return res.json({ reply: "해당 기사에 URL이 없어 열 수 없습니다." });
                }

                try {
                    const parseRes = await fetch(`http://localhost:${PORT}/api/parse`, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ urlToParse: targetUrl })
                    });

                    if (!parseRes.ok) throw new Error("Parse API Error");

                    const articleData = await parseRes.json();

                    return res.json({
                        reply: `'${articleData.title}' 기사를 불러왔습니다.`,
                        article: articleData
                    });

                } catch (err) {
                    console.error("Parsing Failed:", err);
                    return res.json({ reply: "기사를 불러오는 데 실패했습니다." });
                }
            }

            // ---------------------------
            // GENERAL / default
            // ---------------------------
            case "GENERAL":
            default: {
                const prompt =
                    `가벼운 대화나 인사에 답하세요. 기사 요약: ${summaryText}\n질문: ${message}`;
                const reply = await fetchGeminiResponse(apiKey, prompt);
                return res.json({ reply });
            }
        }

    } catch (err) {
        console.error("[Chat] Error:", err);
        return res.status(500).json({ message: "Chat processing failed" });
    }
});



// --- 18. 빅카인즈 엔드포인트(/api/today-keywords) ---
app.get('/api/today-keywords', async (req, res) => { // <-- 경로명 변경 추천
    console.log('\n[BIG KINDS] 오늘의 키워드 API 호출됨');
    const accessKey = process.env.access_key; // .env에서 access_key 로드

    if (!accessKey) {
        console.error('.env 파일에 access_key가 설정되지 않았습니다.');
        return res.status(500).json({ message: '서버 설정 오류: 빅카인즈 API 키가 없습니다.' });
    }

    try {

        // 빅카인즈 API에 보낼 요청 본문(payload)
        const payload = {
            access_key: accessKey,
            argument: {} // 요청하신 형식으로 수정
        };

        // 3. [변경] API URL 수정
        const apiUrl = 'https://tools.kinds.or.kr/today_category_keyword';

        console.log(`   - API URL: ${apiUrl}`);

        // 4. 서버(Node.js)에서 빅카인즈 API로 fetch 요청
        const response = await fetch(apiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        if (!response.ok) {
            // 빅카인즈 API 서버가 4xx, 5xx 에러를 반환한 경우
            const errorBody = await response.text();
            console.error(`BIG KINDS API Error (HTTP ${response.status}):`, errorBody);
            throw new Error(`BIG KINDS API 요청 실패 (HTTP ${response.status})`);
        }

        // 5. 성공 시, JSON 응답을 파싱
        const keywordData = await response.json(); // 변수명 변경

        // 6. 빅카인즈 API 내부 에러 처리 (HTTP 200 이지만 result가 0이 아닌 경우)
        if (keywordData.result !== 0) {
            console.error(`BIG KINDS API가 에러를 반환함 (Result Code: ${keywordData.result})`, keywordData);
            throw new Error(`BIG KINDS API가 성공 응답(200)했으나, 내부 처리 에러 (코드: ${keywordData.result})`);
        }

        console.log(`[BIG KINDS] 데이터 수신 성공 (Result Code: ${keywordData.result})`);

        // 7. [핵심 수정] 응답 데이터에서 'named_entity'와 'named_entity_count' 추출
        let keywords = []; // 기본값 빈 배열
        if (keywordData.return_object && Array.isArray(keywordData.return_object.cate_keyword)) {
            // .map()을 사용하여 각 객체에서 필요한 속성만 뽑아 새 객체 배열을 만듭니다.
            keywords = keywordData.return_object.cate_keyword.map(item => ({
                named_entity: item.named_entity,
                named_entity_count: item.named_entity_count
            }));

            console.log(`   - 추출된 키워드 (${keywords.length}개):`, keywords.slice(0, 3)); // (확인을 위해 3개만 로깅)
        } else {
            console.warn(`[BIG KINDS] 응답 데이터에 'return_object.cate_keyword' 배열이 없습니다.`);
        }

        // 8. 클라이언트(home.jsx)에게 '키워드 객체' 배열을 전달
        //    (예: [{ named_entity: "바른미래당", named_entity_count: 681 }, ...])
        res.json(keywords);

    } catch (err) {
        console.error('❌ BIG KINDS API 호출 중 에러:', err.message);
        res.status(500).json({ message: '오늘의 키워드를 가져오는 중 서버 오류가 발생했습니다.' }); // 에러 메시지 수정
    }
});

app.post('/api/select-keyword', async (req, res) => {
    try {
        const { keyword } = req.body;
        const apiKey = process.env.API_KEY2; // .env에서 API 키 가져오기

        console.log(`[API Request] 키워드 선택: ${keyword}`);

        if (!keyword) return res.status(400).json({ message: '키워드가 없습니다.' });
        if (!esClient) return res.status(500).json({ message: 'Elastic Client 연결 실패' });
        if (!apiKey) return res.status(500).json({ message: 'Server API Key Missing' });

        // 1. Elasticsearch에서 관련 기사 검색 (MLT)
        const result = await esClient.search({
            index: 'articles_kr',
            body: {
                query: {
                    more_like_this: {
                        fields: ["article_title", "content"],
                        like: keyword,
                        min_term_freq: 1,
                        min_doc_freq: 1
                    }
                },
                sort: [{ "published": { "order": "desc" } }],
                size: 1
            }
        });

        const hit = result.hits.hits[0];
        const article = hit ? hit._source : null;

        if (!article) {
            return res.status(404).json({ message: '관련된 기사를 찾을 수 없습니다.' });
        }

        // 2. ES 필드 매핑 (사용자 요청 필드명: article_title, content, rss_title)
        // 프론트엔드 NewsResultView가 기대하는 키(title, domain 등)로 변환
        const parsedData = {
            title: article.article_title || article.title || '제목 없음',
            content: article.content || '',
            domain: article.rss_title || 'Unknown Source', // rss_title을 domain으로 사용
            published: article.published || new Date().toISOString(),
            url: article.url || `keyword://${keyword}` // URL이 없으면 가상 URL 생성
        };

        // 3. Gemini 요약 요청 (수정된 함수 사용)
        const summaryPrompt = `당신은 바쁜 독자들을 위해 뉴스의 핵심 정보를 가장 빠르고 쉽게 전달하는 '전문 뉴스 큐레이터'입니다.

            다음 뉴스 기사 본문을 읽고, 아래의 [요약 형식]에 맞춰 핵심 내용을 요약해 주세요.

            [작성 원칙]
            * 쉬운 언어(Plain Language) 사용: 독자가 즉시 이해하도록 전문 용어, 어려운 한자어, 관료적 표현을 피하고 명확하고 간결한 문장으로 작성합니다.
            * 객관성 유지: 당신의 의견을 배제하고 기사에 언급된 사실(Fact)만을 전달합니다.

            [요약 형식]

            1. 한 줄 요약:
            * 기사의 가장 중요한 핵심 결론을 한 문장으로 요약합니다.

            2. 주요 사실 (Fact):
            * 사건의 핵심 내용을 3~4개의 불렛 포인트(•)로 정리합니다.

            3. 추가 정보 및 배경 (Context):
            * 기사가 다루는 주요 쟁점, 정부/관계자 반응, 또는 사건의 배경 맥락을 1~2문장으로 서술합니다.

            4. 향후 전망 및 과제:
            * 기사에 언급된 향후 조치, 해결 과제 또는 전망을 간략하게 기술합니다.

        ---
        [뉴스 기사 본문]
        ${parsedData.content}`;

        console.log(`🤖 Gemini에게 요약 요청 중... (기사: ${parsedData.title})`);
        // 여기서 apiKey와 prompt를 넘겨줍니다.
        const geminiSummary = await fetchGeminiResponse(apiKey, summaryPrompt);


        // 4. 파일 저장 (api/parse 로직과 동일하게 구성)
        try {
            const folderPath = path.join(__dirname, 'scraped_articles');
            if (!fs.existsSync(folderPath)) fs.mkdirSync(folderPath, { recursive: true });

            const safeTitle = parsedData.title.replace(/[\\/:*?"<>|]/g, '').slice(0, 30);
            const dateStr = new Date().toISOString().split('T')[0];

            // JSON 저장
            const jsonFilePath = path.join(folderPath, `${dateStr}_${safeTitle}_keyword.json`);
            const fullData = {
                ...parsedData,
                geminiSummary: geminiSummary,
                keyword_source: keyword,
                created_at: new Date().toISOString()
            };
            fs.writeFileSync(jsonFilePath, JSON.stringify(fullData, null, 2), 'utf8');
            console.log(`빅카인즈 키워드 선택 후 해당 기사 요약 완료 및 저장됨: ${jsonFilePath}`);

        } catch (saveError) {
            console.error('빅카인즈 키워드 선택 후 해당 기사 파일 저장 중 오류:', saveError);
        }

        // 5. 프론트엔드 반환 (NewsResultView 호환 형식)
        res.status(200).json({
            success: true,
            message: '분석 완료',
            // 아래 데이터들이 NewsResultView에 매핑됩니다.
            title: parsedData.title,
            domain: parsedData.domain,
            published: parsedData.published,
            geminiSummary: geminiSummary,
            // 필요하다면 content 등 원본 데이터도 포함
        });

    } catch (error) {
        console.error('[Server Error] 처리 실패:', error);
        res.status(500).json({ message: '서버 처리 중 오류가 발생했습니다.' });
    }
});

// --- 19. 기록 저장 API (POST) ---
app.post('/api/history/save', authenticateToken, async (req, res) => {
    try {
        const { title, url, summaryData, chatLogs } = req.body;

        // 토큰에서 추출한 사용자 ID (DB 타입에 따라 String 또는 Int)
        const userId = req.user.id || req.user.userId;

        // 채팅 기록 배열을 JSON 문자열로 변환
        const chatLogString = JSON.stringify(chatLogs || []);

        // 요약 텍스트 추출 (summaryData 구조에 따라 조정)
        const summaryText = summaryData.geminiSummary || "";

        // DB 연결 및 쿼리 실행
        const pool = await sql.connect(dbConfig);

        await pool.request()
            .input('UserId', userId)  // SQL 테이블 타입에 맞춰서 자동 매핑됨 (Int/String)
            .input('NewsTitle', sql.NVarChar, title)
            .input('NewsUrl', sql.NVarChar, url)
            .input('GeminiSummary', sql.NVarChar(sql.MAX), summaryText)
            .input('ChatLog', sql.NVarChar(sql.MAX), chatLogString) // JSON 문자열 저장
            .query(`
                INSERT INTO NewsHistory (user_id, news_title, news_url, gemini_summary, chat_log)
                VALUES (@UserId, @NewsTitle, @NewsUrl, @GeminiSummary, @ChatLog)
            `);

        res.status(200).json({ message: '기록이 저장되었습니다.' });

    } catch (err) {
        console.error('기록 저장 에러:', err);
        res.status(500).json({ message: '서버 오류로 저장에 실패했습니다.' });
    }
});

// --- 20. 기록 목록 불러오기 API (GET) ---
app.get('/api/history/list', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;

        const pool = await sql.connect(dbConfig);

        // 최신순(ORDER BY history_id DESC)으로 조회
        const result = await pool.request()
            .input('UserId', userId)
            .query(`
                SELECT history_id, news_title, news_url, news_date, gemini_summary, chat_log, created_at
                FROM NewsHistory
                WHERE user_id = @UserId
                ORDER BY history_id DESC
            `);

        // DB에서 가져온 데이터를 프론트엔드 형식에 맞게 가공
        const historyList = result.recordset.map(row => {
            let parsedChatLogs = [];
            try {
                // JSON 문자열을 다시 객체 배열로 파싱
                if (row.chat_log) {
                    parsedChatLogs = JSON.parse(row.chat_log);
                }
            } catch (e) {
                console.error('JSON 파싱 에러:', e);
                parsedChatLogs = [];
            }

            return {
                id: row.history_id,
                title: row.news_title,
                date: row.created_at,
                // 프론트엔드 'handleHistorySelect'에서 사용하는 구조로 맞춤
                summaryData: {
                    title: row.news_title,
                    domain: new URL(row.news_url).hostname, // URL에서 도메인 추출 예시
                    date_published: row.news_date ? row.news_date.toISOString() : null,
                    geminiSummary: row.gemini_summary
                },
                chatLogs: parsedChatLogs
            };
        });

        res.status(200).json(historyList);

    } catch (err) {
        console.error('기록 로딩 에러:', err);
        res.status(500).json({ message: '기록을 불러오지 못했습니다.' });
    }
});

// --- 21. 서버 시작 ---
app.listen(PORT, () => console.log(`Server running at http://localhost:${PORT}`));
