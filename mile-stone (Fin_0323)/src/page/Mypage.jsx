import React, { useState } from 'react';
import './Mypage.css';
import { Link, useNavigate } from 'react-router-dom';

const MyPage = () => {
  const navigate = useNavigate();

  // 관점 필터 버튼 상태 관리 (기본값: 'same')
  const [activeFilter, setActiveFilter] = useState('different');

  // 로그아웃 버튼 핸들러
  const handleLogout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('name');
    window.dispatchEvent(new Event('storage'));
    navigate('/');
  };

  // 1. 성향 비율 설정: 보수(Conservative) 우세
  const liberalRatio = 15;
  const neutralRatio = 25;
  const conservativeRatio = 60;

  // 2. 내 위치 설정: 보수 영역의 중간 지점
  const mySpectrumPosition = liberalRatio + neutralRatio + (conservativeRatio / 2);

  // 3. 달력형 데이터 생성 (보수/빨간색 비중 대폭 증가)
  const weeks = 28;
  const days = 4;
  const totalCells = weeks * days;

  const dotData = Array.from({ length: totalCells }).map((_, i) => {
    const dddd = Math.floor(i / days);
    const day = i % days;
    const rand = Math.random();

    let color = '#ffffffff'; // 기본: 투명/흰색 (데이터 없음, 약 10% 확률)

    // 확률 로직: 빨간색 비중이 가장 높도록 설정
    if (rand < 0.15) {
      color = '#3b82f6'; // 진보 (파랑): 15%
    } else if (rand < 0.35) {
      color = '#22c55e'; // 중립 (초록): 20%
    } else if (rand < 0.90) {
      color = '#ef4444'; // 보수 (빨강): 55% (가장 많음)
    }
    // 나머지 10%는 빈 칸

    return { id: i, dddd, day, color };
  });

  // 4. 다른 관점의 기사 데이터 (요청하신 텍스트 내용)
  const perspectiveArticles = [
    {
      id: 1,
      press: 'chosun.com',
      title: "APEC 정상들 '경주 선언' 채택... 문화창조산업 협력 명문화",
      content: "경북 경주 APEC 정상회의서 '경주선언' 등 3건 채택 '연결·혁신·번영' 바탕으로 무역·디지털 등 핵심 현안 논의 AI 협력 및 인구구조 변화 대응 의지 집약 불확실성 속 포괄적 협력 방향 제시하며 문화창조산업 신성장동력 명문화··",
      type: 'progressive', 
    },
    {
      id: 2,
      press: 'donga.com',
      title: "김건희가 받은 샤넬백- 구두에 사용감 있다",
      content: "김건희 여사 통일교 현안 해결 대가로 받은 샤넬백 등 법정 첫 공개 미사용 반환 주장과 달리 일부 사용감 확인 재판부 실물 검증 위해 특검팀에 제출 요구 샤넬백 3개와 구두·목걸이 등 직접 살피며 심리 속행··",
      type: 'progressive', 
    },
    {
      id: 3,
      press: 'joongang.co.kr',
      title: "트럼프 李 위대한 대통령 기억될 것, 힘들 땐 언제든 콜미",
      content: "이재명 대통령 한·미 정상회담 오찬서 트럼프 향해 '처음' '유일한' 수식어 어울린다며 칭찬으로 시작 2개월 전 황금빛 오벌오피스 언급과 유사한 전략 구사 워싱턴 회담 후 65일 만에 경주서 재회 취임 9개월간 광폭 행보 놀랍다며 치켜세워··",
      type: 'progressive', 
    },
  ];

  return (
    <div className="mypage-container">
      {/* 프로필 섹션 */}
      <div className="profile-header">
        <div className="profile-avatar">👤</div>
        <div className="profile-info">
          <h2>사용자 프로필 요약</h2>
          <p>정치적 성향 진단 결과: <strong>보수 성향</strong></p>
        </div>
      </div>

      {/* 뉴스 스펙트럼 섹션 */}
      <div className="spectrum">
        <h3>내 뉴스 스펙트럼</h3>

        {/* 성향 막대 그래프 + 내 위치 표시 */}
        <div className="spectrum-wrapper">
          <div
            className="spectrum-indicator"
            style={{ left: `${mySpectrumPosition}%` }}
            title="내 위치"
          />
          <div className="spectrum-bar">
            <div style={{ width: `${liberalRatio}%`, backgroundColor: '#3b82f6' }}></div>
            <div style={{ width: `${neutralRatio}%`, backgroundColor: '#22c55e' }}></div>
            <div style={{ width: `${conservativeRatio}%`, backgroundColor: '#ef4444' }}></div>
          </div>

          <div className="spectrum-labels">
            <span>진보 ({liberalRatio}%)</span>
            <span>중립 ({neutralRatio}%)</span>
            <span>보수 ({conservativeRatio}%)</span>
          </div>
        </div>

        {/* 달력형 히트맵 (동그라미 점) */}
        <div className="calendar-heatmap">
          {dotData.map((dot) => (
            <div
              key={dot.id}
              className="calendar-cell"
              style={{
                gridColumn: dot.dddd + 1,
                gridRow: dot.day + 1,
                backgroundColor: dot.color,
                marginTop: `${Math.random() * 4 - 2}px`, // 자연스러운 불규칙 배치
              }}
            />
          ))}
        </div>
      </div>

      {/* 다른 관점의 기사 섹션 */}
      <div className="news-section">
        <h3>다른 관점의 기사</h3>

        {/* 관점 선택 필터 버튼 */}
        <div className="filter-buttons">
          <button
            className={activeFilter === 'same' ? 'active' : 'inactive'}
            onClick={() => setActiveFilter('same')}
          >
            내 성향과 동일한 관점
          </button>
          <button
            className={activeFilter === 'different' ? 'active' : 'inactive'}
            onClick={() => setActiveFilter('different')}
          >
            내 성향과 다른 관점
          </button>
          <button
            className={activeFilter === 'neutral' ? 'active' : 'inactive'}
            onClick={() => setActiveFilter('neutral')}
          >
            중립 관점
          </button>
        </div>

        {/* 기사 카드 리스트 */}
        <div className="perspective-card-list">
          {perspectiveArticles.map((article) => (
            <div
              key={article.id}
              className={`perspective-card ${article.type}`}
            >
              <span className="perspective-press">{article.press}</span>
              <h4 className="perspective-title">{article.title}</h4>
              <p className="perspective-content">{article.content}</p>
            </div>
          ))}
        </div>
      </div>

      {/* 하단 버튼 섹션 (메뉴 복귀 / 로그아웃) */}
      <hr className="mypage-divider" />
      <div className="mypage-footer-buttons">
        <Link to="/" className="mypage-return-button link-button" >
          메뉴로 돌아가기
        </Link>
        <button onClick={handleLogout} className="mypage-return-button logout-button" >
          로그아웃
        </button>
      </div>

    </div>
  );
};

export default MyPage;