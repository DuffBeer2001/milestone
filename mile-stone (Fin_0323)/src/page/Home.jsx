import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import { Link, useNavigate, useParams } from 'react-router-dom';
import CryptoJS from 'crypto-js';
import ReactMarkdown from 'react-markdown';
import './Home.css';
import logo from '../assets/final_logo.png';

/* =========================================================
   Stance bar helper
========================================================= */
const clamp = (v, min, max) => Math.min(Math.max(v, min), max);

const stanceToBars = (baseStance) => {
  const s = clamp(Number(baseStance) || 0, -1, 1);
  const lean = Math.abs(s);

  const blue = s < 0 ? lean : 0;
  const red = s > 0 ? lean : 0;
  const green = 1 - lean;

  const raw = [
    { key: "blue", val: blue * 100 },
    { key: "green", val: green * 100 },
    { key: "red", val: red * 100 },
  ];

  const floored = raw.map(x => ({
    ...x,
    int: Math.floor(x.val),
    frac: x.val - Math.floor(x.val),
  }));

  let sum = floored.reduce((a, x) => a + x.int, 0);
  let remain = 100 - sum;

  floored.sort((a, b) => b.frac - a.frac);
  for (let i = 0; i < remain; i++) {
    floored[i % floored.length].int += 1;
  }

  const byKey = Object.fromEntries(floored.map(x => [x.key, x.int]));

  return {
    bluePct: `${byKey.blue}%`,
    greenPct: `${byKey.green}%`,
    redPct: `${byKey.red}%`,
    s,
  };
};

/* =========================================================
   Common Close Icon
========================================================= */
const CloseIcon = () => (
  <svg xmlns="http://www.w3.org/2000/svg" width="1.5em" height="1.5em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <line x1="18" y1="6" x2="6" y2="18"></line>
    <line x1="6" y1="6" x2="18" y2="18"></line>
  </svg>
);

/* =========================================================
   Headers
========================================================= */
const HistoryHeader = ({ onClose, userName, navigate }) => (
  <div className="sidebar-header-minimal history-header">
    <button onClick={() => navigate('/mypage')} className="mypage-button">
      {userName} 페이지
    </button>
    <button onClick={onClose} className="sidebar-close-button" aria-label="닫기">
      <CloseIcon />
      <span className="close-label">(닫기)</span>
    </button>
  </div>
);

const ChatHeader = ({ onClose }) => (
  <div className="sidebar-header-minimal chat-header">
    <button onClick={onClose} className="sidebar-close-button" aria-label="닫기">
      <CloseIcon />
      <span className="close-label">(닫기)</span>
    </button>
    <h3 className="sidebar-title-minimal">채팅봇</h3>
  </div>
);

/* =========================================================
   History Sidebar (원본 유지)
========================================================= */
const HistorySidebar = ({ setIsHistoryOpen, userName, onHistorySelect }) => {
  const navigate = useNavigate();
  const [historyList, setHistoryList] = useState([]);

  useEffect(() => {
    const fetchHistory = async () => {
      try {
        const token = localStorage.getItem('token');
        const response = await fetch('http://localhost:4000/api/history/list', {
          headers: { 'Authorization': `Bearer ${token}` }
        });
        if (response.ok) {
          const data = await response.json();
          setHistoryList(data);
        }
      } catch (err) {
        console.error("기록 로딩 실패:", err);
        const dummy = [...Array(5)].map((_, i) => ({
          id: i,
          title: `테스트 뉴스 요약 ${i + 1}`,
          date: new Date().toISOString(),
          summaryData: {
            title: `테스트 기사 ${i + 1}`,
            geminiSummary: `이것은 ${i + 1}번째 기사의 요약입니다.`,
            url: `dummy://${i}`
          },
          chatLogs: [
            { role: 'bot', text: '저장된 채팅 기록입니다.' },
            { role: 'user', text: '정말 저장되었나요?' }
          ]
        }));
        setHistoryList(dummy);
      }
    };
    fetchHistory();
  }, []);

  return (
    <div className="sidebar-container">
      <HistoryHeader
        onClose={() => setIsHistoryOpen(false)}
        userName={userName}
        navigate={navigate}
      />
      <div className="sidebar-content-scrollable">
        {historyList.length > 0 ? (
          historyList.map((item) => (
            <div
              key={item.id}
              className="history-item"
              onClick={() => onHistorySelect(item)}
              style={{ cursor: 'pointer' }}
            >
              <p className="history-item-title">{item.title || item.summaryData?.title}</p>
              <p className="history-item-time">
                {new Date(item.date).toLocaleDateString()} {new Date(item.date).toLocaleTimeString()}
              </p>
            </div>
          ))
        ) : (
          <p className="history-message">저장된 기록이 없습니다.</p>
        )}
      </div>
    </div>
  );
};

/* =========================================================
   Chat Sidebar
========================================================= */
const ChatSidebar = ({
  latestCard,
  setIsChatOpen,
  initialChatHistory,
  selectableArticles,
  onOpenArticle,
}) => {
  const [chatHistory, setChatHistory] = useState([
    { role: 'bot', text: '안녕하세요! 요약된 기사에 대해 궁금한 점을 질문해주세요.' }
  ]);
  const [chatInput, setChatInput] = useState('');
  const [isChatLoading, setIsChatLoading] = useState(false);
  const [lastRecs, setLastRecs] = useState([]);

  const didInitRef = useRef(false);

  useEffect(() => {
    if (initialChatHistory && initialChatHistory.length > 0) {
      setChatHistory(initialChatHistory);
      didInitRef.current = true;
      setChatInput('');
      return;
    }

    if (!didInitRef.current) {
      setChatHistory([
        { role: 'bot', text: '안녕하세요! 요약된 기사에 대해 궁금한 점을 질문해주세요.' }
      ]);
      didInitRef.current = true;
      setChatInput('');
    }
  }, [initialChatHistory]); // latestCard 의존성 제거

  const handleSendMessage = async () => {
    if (!chatInput.trim() || !latestCard) return;

    const userMessage = { role: 'user', text: chatInput };
    setIsChatLoading(true);
    setChatInput('');
    setChatHistory(prev => [...prev, userMessage]);

    try {
      const response = await fetch('http://localhost:4000/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: chatInput,
          context: latestCard,
          articles: selectableArticles || [],
          recommendationList: lastRecs,
        }),
      });

      const data = await response.json();

      if (response.ok && Array.isArray(data.recommendationList)) {
        setLastRecs(data.recommendationList);
      }

      if (response.ok && data.article && typeof onOpenArticle === "function") {
        onOpenArticle(data.article);
      }

      const botMessage = {
        role: 'bot',
        text: response.ok ? data.reply : `오류: ${data.message || '답변을 가져오지 못했습니다.'}`
      };
      setChatHistory(prev => [...prev, botMessage]);

    } catch (err) {
      setChatHistory(prev => [...prev, {
        role: 'bot',
        text: '오류: 서버에 연결할 수 없습니다.'
      }]);
    } finally {
      setIsChatLoading(false);
    }
  };

  const onFormSubmit = (e) => {
    e.preventDefault();
    if (chatInput.trim() && !isChatLoading) {
      handleSendMessage();
    }
  };

  return (
    <div className="sidebar-container">
      <ChatHeader onClose={() => setIsChatOpen(false)} />
      <div className="sidebar-content-scrollable chat-content">
        {chatHistory.map((message, index) => (
          <div
            key={index}
            className={message.role === 'user' ? 'chat-bubble-wrapper-user' : 'chat-bubble-wrapper-bot'}
          >
            <div className={message.role === 'user' ? 'chat-bubble chat-bubble-user' : 'chat-bubble chat-bubble-bot'}>
              {message.role === 'bot'
                ? <ReactMarkdown>{message.text}</ReactMarkdown>
                : message.text}
            </div>
          </div>
        ))}

        {isChatLoading && (
          <div className="chat-bubble-wrapper-bot">
            <div className="chat-bubble chat-bubble-bot">
              답변을 생성 중입니다...
            </div>
          </div>
        )}
      </div>

      <form onSubmit={onFormSubmit} className="sidebar-footer">
        <input
          type="text"
          placeholder="메시지 입력..."
          className="chat-input"
          value={chatInput}
          onChange={(e) => setChatInput(e.target.value)}
          disabled={isChatLoading}
        />
        <button type="submit" disabled={isChatLoading} style={{ display: 'none' }}>
          전송
        </button>
      </form>
    </div>
  );
};

/* =========================================================
   Floating Button
========================================================= */
const FloatingButton = ({ icon, onClick, className, ariaLabel, show }) => (
  <button
    onClick={onClick}
    className={`floating-button ${className}`}
    aria-label={ariaLabel}
    style={{ display: show ? 'flex' : 'none' }}
  >
    {icon}
  </button>
);

/* =========================================================
   NewsResultView
========================================================= */
const NewsResultView = ({
  isLoggedIn,
  isHistoryOpen,
  setIsHistoryOpen,
  userName,
  articleCards,
  isChatOpen,
  setIsChatOpen,
  onHistorySelect,
  savedChatHistory,
  onOpenArticle,
  onCardClick,
  loadingUrl
}) => {
  const isAnyPanelOpen = isChatOpen || isHistoryOpen;
  const mainContentClasses = `result-content-box${isAnyPanelOpen ? ' result-content-box-open' : ''}`;

  // ✅ 단일 카드 렌더
  const renderSingleViewCard = (item, colorClass, emptyText) => {
    if (!item) {
      return (
        <div className={`view-card ${colorClass} empty`}>
          {emptyText}
        </div>
      );
    }

    const title = item.article_title || item.title || "제목 없음";
    const url = item.url;
    const domain = item.rss_title || item.domain || item.source || "";
    const excerpt =
      item.excerpt ||
      item.content?.slice(0, 120) ||
      "";
    
    const isThisCardLoading = loadingUrl && url === loadingUrl;

    return (
      <div
        onClick={() => {
          if (url && !isThisCardLoading) onCardClick(url); // 로딩 중엔 클릭 방지
        }}
        className={`view-card ${colorClass}`}
        style={{
          textDecoration: "none",
          color: "inherit",
          cursor: isThisCardLoading ? "default" : "pointer", // 로딩 중엔 커서 변경
          position: "relative" // ★ 오버레이를 위해 relative 설정 필수
        }}
      >
        {/* ▼▼▼ 로딩 오버레이 추가 ▼▼▼ */}
        {isThisCardLoading && (
          <div className="card-loading-overlay">
            <div className="card-spinner"></div>
          </div>
        )}

        <div className="view-card-header">
          <div className="view-card-domain">{domain}</div>
          <div className="view-card-title">{title}</div>
        </div>
        {excerpt && (
          <div className="view-card-excerpt">
            {excerpt}...
          </div>
        )}
      </div>
    );
  };

  const latestCard = articleCards?.at(-1);

  return (
    <>
      {isLoggedIn && (
        <FloatingButton
          icon={<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 512 512" fill="white"><path d="M512 256A256 256 0 1 0 0 256a256 256 0 1 0 512 0zM232 120V256c0 8 4 15.5 10.7 20l96 64c11 7.4 25.9 4.4 33.3-6.7s4.4-25.9-6.7-33.3L280 243.2V120c0-13.3-10.7-24-24-24s-24 10.7-24 24z" /></svg>}
          onClick={() => setIsHistoryOpen(true)}
          className="history-button"
          ariaLabel="기록 열기"
          show={!isHistoryOpen}
        />
      )}

      <FloatingButton
        icon={<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 512 512" fill="white"><path d="M512 240c0 114.9-93.1 208-208 208c-37.1 0-72.3-9.7-103.4-26.5c-31.9 19.3-70.1 31.1-111.4 36.5c-9.2 .8-17.9-7.4-17.3-16.7c.8-10.9 4.9-21.3 10.8-30.9c-23.3-25-40.3-54.7-48.2-87.8C10.7 319.4 0 281.6 0 240C0 125.1 93.1 32 208 32s208 93.1 208 208zM208 384c106 0 192-86 192-192S314 0 208 0S16 86 16 192c0 33.4 8.7 64.9 24.1 92.2c-4.4 7.2-9.4 13.7-14.8 19.5c-8.5 9-16.2 17.5-23 25.1c16.8-2.6 33-6.6 48.7-11.7c31.1 14.8 65.2 23 100.9 24.1c.2 0 .4 0 .6 0z" /></svg>}
        onClick={() => setIsChatOpen(true)}
        className="chat-button"
        ariaLabel="채팅 열기"
        show={!isChatOpen}
      />

      <PanelGroup direction="horizontal" className="panel-group">
        {isHistoryOpen && isLoggedIn && (
          <>
            <Panel defaultSize={25} minSize={20} order={1}>
              <div className="panel-content-wrapper">
                <HistorySidebar
                  setIsHistoryOpen={setIsHistoryOpen}
                  userName={userName}
                  onHistorySelect={onHistorySelect}
                />
              </div>
            </Panel>
            <PanelResizeHandle className="panel-resize-handle" />
          </>
        )}

        <Panel defaultSize={50} minSize={30} order={2}>
          <main className="result-view-main">
            <div className="result-logo-container">
              <span className="result-logo">
                <img id="logo" src={logo} alt="logo" />
              </span>
            </div>

            <div className={mainContentClasses}>
              <div className="thread-container">
                {articleCards.map((card, idx) => {
                  console.log('card 데이터', card);

                  const usedUrls = new Set();
                  const getList = (main, rest) => {
                    const list = [];
                    if (Array.isArray(main)) list.push(...main);
                    else if (main) list.push(main);
                    if (Array.isArray(rest)) list.push(...rest);
                    return list;
                  };

                  const sameList = getList(card?.same_view, card?.same_view_rest);
                  const neutralList = getList(card?.neutral_view, card?.neutral_view_rest);
                  const oppositeList = getList(card?.opposite_view, card?.opposite_view_rest);

                  const pickUnique = (list) => {
                    for (const item of list) {
                      if (item && item.url && !usedUrls.has(item.url)) {
                        usedUrls.add(item.url);
                        return item;
                      }
                    }
                    return null;
                  };

                  const sameView = pickUnique(sameList);
                  const neutralView = pickUnique(neutralList);
                  const oppositeView = pickUnique(oppositeList);

                  const { bluePct, greenPct, redPct, s } = stanceToBars(
                    card?.base_stance ?? card?.["base-stance"]
                  );

                  const stanceTone = card?.base_stance_tone || card?.base_tone || "";
                  const stanceReason = card?.base_stance_reason || card?.base_reason || "";

                  const getStanceLabel = (score) => {
                    const s = Number(score) || 0;
                    if (s <= -0.7) return "진보";
                    if (s <= -0.2) return "약한 진보";
                    if (s < 0.2) return "중립";
                    if (s < 0.7) return "약한 보수";
                    return "보수";
                  };

                  const getStanceColor = (score) => {
                    const s = Number(score) || 0;
                    if (s <= -0.2) return "#3b82f6";
                    if (s >= 0.2) return "#ef4444";
                    return "#10b981";
                  };

                  return (
                    <React.Fragment key={card._clientId || idx}>
                      <div className="thread-item">
                        <div className="news-header">
                          <h2>{card?.title || '기사 제목을 불러오는 중...'}</h2>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginTop: '0.5rem' }}>
                            <p className="news-meta" style={{ margin: 0 }}>
                              {card?.domain || '출처 미상'}
                              {card?.date_published &&
                                ` · ${card.date_published.split('T')[0].replace(
                                  /^(\d{4})-(\d{2})-(\d{2})$/,
                                  '$1. $2. $3.'
                                )}`}
                            </p>
                            {card?.url && (
                              <a
                                href={card.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="header-link-button"
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  fontSize: '0.9rem',
                                  color: '#2563eb',
                                  textDecoration: 'none',
                                  fontWeight: 600,
                                  border: '1px solid #bfdbfe',
                                  padding: '4px 10px',
                                  borderRadius: '20px',
                                  backgroundColor: '#eff6ff',
                                  transition: 'all 0.2s ease'
                                }}
                              >
                                원문 보기
                                <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ marginLeft: '6px' }}>
                                  <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
                                  <polyline points="15 3 21 3 21 9"></polyline>
                                  <line x1="10" y1="14" x2="21" y2="3"></line>
                                </svg>
                              </a>
                            )}
                          </div>
                        </div>

                        <div className="stance-wrapper">
                          <div className="bar-graph">
                            <div className="bar bar-blue" style={{ width: bluePct }} />
                            <div className="bar bar-green" style={{ width: greenPct }} />
                            <div className="bar bar-red" style={{ width: redPct }} />
                          </div>

                          <div className="stance-score" style={{ display: 'flex', alignItems: 'center', gap: '4px', minWidth: '80px', justifyContent: 'flex-end' }}>
                            <span style={{
                              color: getStanceColor(s),
                              fontWeight: 700,
                              fontSize: '0.9rem'
                            }}>
                              {getStanceLabel(s)}
                            </span>
                            <span style={{
                              color: '#9ca3af',
                              fontSize: '0.8rem',
                              fontWeight: 400
                            }}>
                              ({(s ?? 0).toFixed(2)})
                            </span>
                          </div>
                        </div>
                        {stanceTone && (
                          <div className="stance-meta">톤: {stanceTone}</div>
                        )}

                        {stanceReason && (
                          <div className="stance-reason">
                            {stanceReason}
                          </div>
                        )}

                        <div className="news-summary-text">
                          {card?.geminiSummary ? (
                            <ReactMarkdown>{card.geminiSummary}</ReactMarkdown>
                          ) : (
                            'AI 요약본을 불러오는 중...'
                          )}
                        </div>

                        <h3 className="other-views-title">다른 관점의 기사</h3>
                        <div className="other-views-grid">
                          <div className="view-col">
                            {renderSingleViewCard(sameView, "view-card-blue", "같은 관점의 기사가 없어요")}
                          </div>
                          <div className="view-col">
                            {renderSingleViewCard(neutralView, "view-card-green", "중립/다른 시각의 기사가 없어요")}
                          </div>
                          <div className="view-col">
                            {renderSingleViewCard(oppositeView, "view-card-red", "반대 관점의 기사가 없어요")}
                          </div>
                        </div>
                        {card?.global_article && (
                          <>
                            <div style={{ marginTop: '2.5rem', marginBottom: '1rem' }}>
                              <h3 className="other-views-title" style={{ color: '#7c3aed' }}>
                                해외에서는 어떻게 볼까? (Global View)
                              </h3>
                            </div>
                            <div className="global-view-container">
                              {renderSingleViewCard(
                                
                                card.global_article,
                                "view-card-global",
                                "관련된 해외 기사를 찾을 수 없어요"
                              )}
                            </div>
                          </>
                        )}
                      </div>

                      {idx !== articleCards.length - 1 && (
                        <div className="divider-line" />
                      )}
                    </React.Fragment>
                  );
                })}
              </div>
            </div>
          </main>
        </Panel>

        {isChatOpen && (
          <>
            <PanelResizeHandle className="panel-resize-handle" />
            <Panel defaultSize={25} minSize={20} order={3}>
              <div className="panel-content-wrapper">
                <ChatSidebar
                  latestCard={latestCard}
                  setIsChatOpen={setIsChatOpen}
                  initialChatHistory={savedChatHistory}
                  onOpenArticle={onOpenArticle}
                  selectableArticles={
                    articleCards.map((c, i) => ({
                      idx: i + 1,
                      id: c._clientId,
                      title: c.title,
                      url: c.url
                    }))
                  }
                />
              </div>
            </Panel>
          </>
        )}
      </PanelGroup>
    </>
  );
};

/* =========================================================
   InputView (원본 유지)
========================================================= */
const InputView = ({
  onSubmit, url, setUrl, isLoading, errorMsg,
  rankingData, isRankingLoading, rankingError,
  onKeywordSelect, selectedKeyword, apiMessage
}) => (
  <main className="input-view-main">
    <form onSubmit={onSubmit} className="input-view-form">
      <div className="input-url-logo"><img id="logo" src={logo} alt="로고 이미지" /></div>
      <h1 className="input-view-h1">당신이 놓친 관점을 찾아주는 똑똑한 뉴스 큐레이터, mile stone</h1>

      <div className="input-view-flex-container">
        <input
          type="text"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="뉴스 URL을 입력해주세요"
          className="input-view-input"
          disabled={isLoading}
        />
        <button type="submit" className="input-view-submit" disabled={isLoading}>
          {isLoading ? <span className="loading-spinner"></span> : '요약하기'}
        </button>
      </div>

      {errorMsg && (
        <p style={{ textAlign: 'center', color: '#ef4444', marginTop: '1rem' }}>
          {errorMsg}
        </p>
      )}

      <div className="ranking-container">
        <h2 className="ranking-title">오늘의 뉴스 키워드</h2>
        <h2 className="ranking-subtitle">
          빅카인즈에서 제공하며, 매일 수집된 뉴스를 바탕으로 주요 인물, 기관, 장소의 키워드를 분석하여
          가장 많이 언급된 순서로 횟수와 함께 보여줍니다.
        </h2>

        {apiMessage && (
          <div style={{
            margin: '10px 0',
            padding: '10px',
            backgroundColor: '#f3f4f6',
            borderRadius: '5px',
            textAlign: 'center',
            fontSize: '0.9rem',
            color: '#374151'
          }}>
            {apiMessage}
          </div>
        )}

        {isRankingLoading && <p className="ranking-message">키워드 로딩 중...</p>}
        {rankingError && <p className="ranking-message ranking-error">키워드 오류: {rankingError}</p>}

        {!isRankingLoading && !rankingError && (
          rankingData.length > 0 ? (
            <ol className="ranking-list">
              {rankingData.slice(0, 10).map((item, index) => (
                <li
                  key={item.named_entity || index}
                  onClick={() => onKeywordSelect(item.named_entity)}
                  style={{
                    cursor: 'pointer',
                    backgroundColor: selectedKeyword === item.named_entity ? '#e0e7ff' : 'transparent',
                    transition: 'background-color 0.2s',
                    padding: '5px',
                    borderRadius: '4px'
                  }}
                >
                  <span className="ranking-number">{index + 1}</span>
                  <span
                    className="ranking-keyword"
                    style={{ fontWeight: selectedKeyword === item.named_entity ? 'bold' : 'normal' }}
                  >
                    {item.named_entity} ({item.named_entity_count}회)
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="ranking-message">오늘의 키워드 데이터가 없습니다.</p>
          )
        )}
      </div>
    </form>
  </main>
);

/* =========================================================
   Home (메인)
========================================================= */
const Home = () => {
  const [url, setUrl] = useState('');
  const [showResult, setShowResult] = useState(false);

  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [userName, setUserName] = useState('');

  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [savedChatHistory, setSavedChatHistory] = useState(null);
  const [isChatOpen, setIsChatOpen] = useState(false);

  const [articleCards, setArticleCards] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const [ranking, setRanking] = useState([]);
  const [isRankingLoading, setIsRankingLoading] = useState(true);
  const [rankingError, setRankingError] = useState(null);

  const [selectedKeyword, setSelectedKeyword] = useState(null);
  const [apiMessage, setApiMessage] = useState('');

  const navigate = useNavigate();
  const { articleId } = useParams();

  const attachClientId = (data, id) => ({ ...data, _clientId: id });

  const [loadingUrl, setLoadingUrl] = useState(null);

  /* -------------------------
     [NEW & REFACTORED] 공통 분석 함수
     - 입력폼 Submit과 확장프로그램 자동실행 모두 이 함수를 사용합니다.
  ------------------------- */
  const fetchAndShowResult = async (targetUrl) => {
    if (!targetUrl) return;

    // 입력창 동기화 (딥링크로 진입했을 때 보이게 함)
    setUrl(targetUrl);
    setIsLoading(true);
    setErrorMsg('');

    try {
      const response = await fetch('http://localhost:4000/api/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urlToParse: targetUrl }),
      });

      const data = await response.json();

      if (response.ok) {
        const articleIdEncoded = CryptoJS.SHA256(targetUrl).toString().slice(0, 12);
        const withId = attachClientId(data, articleIdEncoded);

        localStorage.setItem(`article_${articleIdEncoded}`, JSON.stringify(withId));

        setArticleCards(prev => [...prev, withId]);
        setShowResult(true);

        if (isLoggedIn) saveHistoryToBackend(withId, []);

        setSavedChatHistory([
          { role: 'bot', text: '안녕하세요! 요약된 기사에 대해 궁금한 점을 질문해주세요.' }
        ]);
        setIsChatOpen(true);

        navigate(`/${articleIdEncoded}`, { replace: true });
        window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
      } else {
        setErrorMsg(data.message || '기사 요약에 실패했습니다.');
        setShowResult(false);
      }
    } catch (err) {
      setErrorMsg('서버에 연결할 수 없습니다. 백엔드 서버가 실행 중인지 확인하세요.');
      setShowResult(false);
    } finally {
      setIsLoading(false);
    }
  };

  /* -------------------------
     [NEW] 확장 프로그램 Deep Link 감지
     - 페이지 로드 시 ?autoUrl= 파라미터가 있으면 즉시 분석 시작
  ------------------------- */
  useEffect(() => {
    // 1. 현재 URL의 쿼리 스트링 파싱
    const params = new URLSearchParams(window.location.search);
    const autoUrl = params.get('autoUrl');

    // 2. autoUrl이 존재하면 공통 분석 함수 실행
    if (autoUrl) {
      console.log("🔗 확장 프로그램 Deep Link 감지:", autoUrl);
      fetchAndShowResult(autoUrl);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // 마운트 시 1회만 실행

  /* -------------------------
     OPEN_ITEM(채팅에서 기사 열기) → 메인 화면에 카드 추가
  ------------------------- */
  const handleOpenArticleFromChat = (articleData) => {
    if (!articleData) return;

    const sourceForHash =
      articleData.url ||
      articleData.title ||
      `open_${Date.now()}`;

    const articleIdEncoded = CryptoJS.SHA256(sourceForHash)
      .toString()
      .slice(0, 12);

    const withId = attachClientId(articleData, articleIdEncoded);

    localStorage.setItem(`article_${articleIdEncoded}`, JSON.stringify(withId));

    setArticleCards(prev => {
      if (
        prev.some(a =>
          a._clientId === articleIdEncoded ||
          (withId.url && a.url === withId.url)
        )
      ) return prev;
      return [...prev, withId];
    });

    setShowResult(true);
    navigate(`/${articleIdEncoded}`, { replace: true });
    window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
  };

  /* -------------------------
     URL 라우팅 복원
  ------------------------- */
  useEffect(() => {
    if (!articleId) return;

    // 만약 이미 로딩 중이라면(Deep Link 처리 등) 중복 실행 방지
    if (isLoading) return;

    try {
      const cachedData = localStorage.getItem(`article_${articleId}`);
      if (!cachedData) {
        // 캐시 데이터가 없으면 홈으로 (단, autoUrl이 처리 중일 수 있으므로 체크)
        const params = new URLSearchParams(window.location.search);
        if (!params.get('autoUrl')) {
          navigate('/', { replace: true });
        }
        return;
      }

      const parsedRaw = JSON.parse(cachedData);
      const parsed = attachClientId(parsedRaw, articleId);

      setArticleCards(prev => {
        if (prev.some(a => a._clientId === articleId)) return prev;
        return [...prev, parsed];
      });

      setShowResult(true);
    } catch (err) {
      console.error('기사 복원 실패:', err);
      navigate('/', { replace: true });
    }
  }, [articleId, navigate]);

  /* -------------------------
     로그인 상태 확인
  ------------------------- */
  useEffect(() => {
    const checkLoginStatus = () => {
      const token = localStorage.getItem('token');
      const name = localStorage.getItem('name');
      setIsLoggedIn(!!(token && name));
      setUserName(name || '');
    };

    checkLoginStatus();
    window.addEventListener('storage', checkLoginStatus);
    return () => window.removeEventListener('storage', checkLoginStatus);
  }, []);

  /* -------------------------
     오늘의 키워드
  ------------------------- */
  useEffect(() => {
    const fetchRanking = async () => {
      try {
        setIsRankingLoading(true);
        setRankingError(null);

        const response = await fetch('http://localhost:4000/api/today-keywords');
        const data = await response.json();

        if (!response.ok) {
          throw new Error(data.message || '서버에서 키워드를 가져오지 못했습니다.');
        }
        setRanking(data);
      } catch (err) {
        setRankingError(err.message);
        console.error("키워드 로딩 실패:", err);
      } finally {
        setIsRankingLoading(false);
      }
    };

    fetchRanking();
  }, []);

  /* -------------------------
     키워드 선택 → 서버가 parse 스키마 카드 반환
  ------------------------- */
  const handleKeywordSelect = async (keyword) => {
    setSelectedKeyword(keyword);
    setIsLoading(true);
    setApiMessage(`'${keyword}' 관련 기사를 찾는 중...`);

    try {
      const response = await fetch('http://localhost:4000/api/select-keyword', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keyword }),
      });

      const data = await response.json();

      if (response.ok && data.url) {
        setApiMessage('기사를 찾았습니다! 분석을 시작합니다...');
        await handleRelatedArticleClick(data.url);
        setApiMessage('');
        setSelectedKeyword(null);
      } else {
        setApiMessage(`오류: ${data.message || '기사를 찾을 수 없습니다.'}`);
      }
    } catch (error) {
      console.error('키워드 검색 실패:', error);
      setApiMessage('오류: 서버 연결 실패');
    } finally {
      setIsLoading(false);
    }
  };

  /* -------------------------
     히스토리 자동 저장
  ------------------------- */
  const saveHistoryToBackend = async (data, chatLogs = []) => {
    if (!isLoggedIn) return;
    try {
      await fetch('http://localhost:4000/api/history/save', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${localStorage.getItem('token')}`
        },
        body: JSON.stringify({
          title: data.title,
          url: data.url || url,
          summaryData: data,
          chatLogs
        })
      });
    } catch (e) {
      console.error("자동 저장 실패", e);
    }
  };

  /* -------------------------
     히스토리 선택
  ------------------------- */
  const handleHistorySelect = (historyItem) => {
    const raw = historyItem.summaryData;
    const historyId = historyItem.id
      ? `history_${historyItem.id}`
      : CryptoJS.SHA256((raw.url || raw.title || '') + historyItem.date).toString().slice(0, 12);

    const withId = attachClientId(raw, historyId);

    setArticleCards(prev => {
      if (prev.some(a => a._clientId === historyId)) return prev;
      return [...prev, withId];
    });

    if (historyItem.chatLogs) {
      setSavedChatHistory(historyItem.chatLogs);
    } else {
      setSavedChatHistory(null);
    }

    setShowResult(true);
    setIsHistoryOpen(false);
    setIsChatOpen(true);

    window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
  };

  /* -------------------------
     URL 요약하기 (Submit)
  ------------------------- */
  const handleSubmit = (e) => {
    e.preventDefault();
    // [REFACTORED] 로직을 fetchAndShowResult로 이동하고 여기선 호출만 함
    fetchAndShowResult(url);
  };

  /* -------------------------
     연관 기사 클릭 (스레드 추가)
  ------------------------- */
  const handleRelatedArticleClick = async (targetUrl) => {
    if (!targetUrl) return;

    setLoadingUrl(targetUrl);
    setIsLoading(true);

    try {
      const response = await fetch('http://localhost:4000/api/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urlToParse: targetUrl }),
      });

      const data = await response.json();

      if (response.ok) {
        const articleIdEncoded = CryptoJS.SHA256(targetUrl).toString().slice(0, 12);
        const withId = attachClientId(data, articleIdEncoded);

        localStorage.setItem(`article_${articleIdEncoded}`, JSON.stringify(withId));

        setArticleCards(prev => [...prev, withId]);

        if (isLoggedIn) saveHistoryToBackend(withId, []);

        setSavedChatHistory([
          { role: 'bot', text: '새로운 기사가 추가되었습니다! 궁금한 점을 물어보세요.' }
        ]);

        navigate(`/${articleIdEncoded}`, { replace: true });
        setTimeout(() => {
          window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
        }, 100);

      } else {
        alert(data.message || '기사 분석에 실패했습니다.');
      }
    } catch (err) {
      console.error(err);
      alert('서버 요청 중 오류가 발생했습니다.');
    } finally {
      setLoadingUrl(null);
      setIsLoading(false);
    }
  };

  const isAnyPanelOpen = isHistoryOpen || isChatOpen;

  return (
    <div className="home-container">
      <div
        className="login-button-absolute"
        style={{ display: isAnyPanelOpen ? 'none' : 'block' }}
      >
        {!isLoggedIn ? (
          <Link to="/login" className="login-button">로그인</Link>
        ) : (
          <button onClick={() => navigate('/mypage')} className="mypage-button">
            {userName} 페이지
          </button>
        )}
      </div>

      {isLoggedIn && !showResult && (
        <FloatingButton
          icon={<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 512 512" fill="white"><path d="M512 256A256 256 0 1 0 0 256a256 256 0 1 0 512 0zM232 120V256c0 8 4 15.5 10.7 20l96 64c11 7.4 25.9 4.4 33.3-6.7s4.4-25.9-6.7-33.3L280 243.2V120c0-13.3-10.7-24-24-24s-24 10.7-24 24z" /></svg>}
          onClick={() => setIsHistoryOpen(true)}
          className="history-button"
          ariaLabel="기록 열기"
          show={!isAnyPanelOpen}
        />
      )}

      {!showResult ? (
        <PanelGroup direction="horizontal" className="panel-group">
          {isHistoryOpen && isLoggedIn && (
            <>
              <Panel defaultSize={25} minSize={20} order={1}>
                <div className="panel-content-wrapper">
                  <HistorySidebar
                    setIsHistoryOpen={setIsHistoryOpen}
                    userName={userName}
                    onHistorySelect={handleHistorySelect}
                  />
                </div>
              </Panel>
              <PanelResizeHandle className="panel-resize-handle" />
            </>
          )}

          <Panel defaultSize={75} minSize={30} order={2} className="panel-scrollable">
            <InputView
              onSubmit={handleSubmit}
              url={url}
              setUrl={setUrl}
              isLoading={isLoading}
              errorMsg={errorMsg}
              rankingData={ranking}
              isRankingLoading={isRankingLoading}
              rankingError={rankingError}
              onKeywordSelect={handleKeywordSelect}
              selectedKeyword={selectedKeyword}
              apiMessage={apiMessage}
            />
          </Panel>
        </PanelGroup>
      ) : (
        <NewsResultView
          isLoggedIn={isLoggedIn}
          isHistoryOpen={isHistoryOpen}
          setIsHistoryOpen={setIsHistoryOpen}
          userName={userName}
          articleCards={articleCards}
          isChatOpen={isChatOpen}
          setIsChatOpen={setIsChatOpen}
          savedChatHistory={savedChatHistory}
          onHistorySelect={handleHistorySelect}
          onOpenArticle={handleOpenArticleFromChat}
          onCardClick={handleRelatedArticleClick}
          loadingUrl={loadingUrl}
        />
      )}
    </div>
  );
};

export default Home;