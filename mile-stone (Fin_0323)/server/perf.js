// server/perf.js

import { performance } from 'perf_hooks'; // Node.js 내장 성능 측정 모듈

const perfUtil = {
    // 1. 요청 ID 생성기 (간단한 랜덤 문자열)
    makeReqId: () => {
        return Math.random().toString(36).substring(2, 15) +
            Math.random().toString(36).substring(2, 15);
    },

    // 2. 성능 측정 객체 생성기
    createPerf: (reqId, path) => {
        const start = performance.now(); // 시작 시간 기록
        const marks = {}; // 구간별 시간을 기록할 저장소

        return {
            // (1) 구간 기록 함수 (이게 없어서 에러가 났던 것임)
            mark: (label) => {
                marks[label] = performance.now() - start;
            },

            // (2) 측정 종료 및 로그 출력 함수
            end: (extra = {}) => {
                const totalDuration = performance.now() - start;

                // 보기 좋게 로그 출력
                console.log(`[PERF] ${path} reqId=${reqId} total=${totalDuration.toFixed(2)}ms`);

                // 상세 구간 기록이 있다면 같이 출력
                if (Object.keys(marks).length > 0) {
                    console.log(`       Detailed:`,
                        Object.entries(marks)
                            .map(([k, v]) => `${k}=${v.toFixed(2)}ms`)
                            .join(', ')
                    );
                }

                // 에러나 추가 정보가 있으면 출력
                if (Object.keys(extra).length > 0) {
                    console.log(`       Extra:`, JSON.stringify(extra));
                }
            }
        };
    }
};

export default perfUtil;