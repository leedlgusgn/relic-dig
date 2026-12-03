// 랭킹 데이터 (CONTRACTS 5절 '랭킹 창', 2026-12-02). 화면(main.js)은 이 두 함수만 쓴다:
//   fetchPage(offset, limit) → Promise<{ rows: [{ rank, name, pieces, time, me }], end }>   (offset 0 = 1위)
//   myRank()                 → Promise<{ rank|null, name|null, pieces, time }>
// 순위 = 누적 발굴 수(떼어낸 유물 수) 많은 순, 같으면 그 유물들에 쓴 누적 플레이 시간(초) 짧은 순. 발굴 수 0 은 순위 없음.
// 백엔드: 'local'(기본, 내 기록 한 줄만) · 'mock'(개발용 ?ranking=mock, 가짜 이름 200개 + 나).
// 온라인 저장소를 붙일 때는 같은 모양의 백엔드 객체 하나를 BACKENDS 에 더하고 고르기만 하면 된다
// (서버에 보낼 것: profile 의 name · totalPieces · totalTime).
import * as profile from './profile.js';

const NO_NAME = null;   // 이름 없음 → 화면이 "이름 없음"으로 채운다
// 순위: 모은 종류 수 → 평균 보존도(1% 단위) → 시간 (사용자 2026-12-03 "랭킹에 보존도도 넣어야")
const pct = (k) => Math.round((k ?? 1) * 10000);   // 0.01% 단위 (2026-12-03 사용자: 소수 둘째 자리까지)
const cmp = (a, b) => (b.pieces - a.pieces) || (pct(b.keep) - pct(a.keep)) || (a.time - b.time);
function me() {
  const p = profile.get();
  const vals = Object.values(p.collected || {});
  const keep = vals.length ? vals.reduce((a, v) => a + (typeof v === 'number' ? v : 1), 0) / vals.length : 1;
  return { name: p.name || NO_NAME, pieces: vals.length, keep, time: Math.round(p.rankTime || 0), me: true };   // 모은 종류 수 · 평균 보존도 · 그 종류를 다 모은 시점의 시간
}
function page(all, offset, limit) {
  const o = Math.max(0, offset | 0), n = Math.max(1, limit | 0);
  const rows = all.slice(o, o + n).map((r, i) => ({ rank: o + i + 1, name: r.name, pieces: r.pieces, keep: r.keep ?? 1, time: r.time, me: !!r.me }));
  return { rows, end: o + n >= all.length };
}

const local = {
  async list() { const m = me(); return m.pieces > 0 ? [m] : []; },
};

// 예시·개발용 가짜 기록 (씨앗 고정). 실제 플레이와 같은 규칙으로 만든다 (사용자 지시 2026-12-02 "발굴 개수랑 시간 로직 제대로"):
//   - 키트 하나에 유물 3~4개. 사람마다 끝낸 판 수가 다르다(긴 꼬리: 소수가 아주 많이 함).
//   - 실패한 판도 그때까지 떼어낸 유물은 센다(0~2개).
//   - 유물 하나에 드는 시간 = 실력에 따라 75~260초(한 판 4~15분), 판마다 ±25% 흔들림.
//   - 그래서 발굴 수가 같아도 시간은 사람마다 다르고, 순위는 발굴 수 → 시간 짧은 순.
// 키트별 유물 수 (kits.js 의 8종: ammonite 3, goldbar 3, joseon 4, scarab 3, treasure 4, dino 3, gems 4, bronze 4 = 28)
const KIT_PIECES = [3, 3, 4, 3, 4, 3, 4, 4];
let mockCache = null;
function mockPlayers() {
  if (mockCache) return mockCache;
  let s = 20261202;
  const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
  const A = ['돌', '모래', '호박', '금', '뼈', '화석', '조개', '청동', '은', '옥', '흙', '붓'];
  const B = ['캐기', '줍기', '다듬이', '탐사대', '수집가', '연구소', '발굴단', '손', '삽', '망치'];
  const E = ['Dig', 'Fossil', 'Amber', 'Rex', 'Trilo', 'Quarry', 'Chisel', 'Dusty', 'Relic', 'Ammo'];
  const out = [];
  for (let i = 0; i < 200; i++) {
    const kind = rnd();
    const name = kind < 0.55 ? A[(rnd() * A.length) | 0] + B[(rnd() * B.length) | 0] + (rnd() < 0.4 ? ((rnd() * 99) | 0) : '')
      : kind < 0.95 ? E[(rnd() * E.length) | 0] + (rnd() < 0.5 ? E[(rnd() * E.length) | 0] : '') + ((rnd() * 999) | 0)
      : '아주긴이름의발굴가입니다'.slice(0, 12);
    // 모은 종류 수 규칙 (사용자 결정 2026-12-02): 판마다 키트 하나를 골라 끝내면 그 키트의 유물 종류를 모은다(같은 종류는 다시 세지 않음).
    // 아직 안 해 본 키트를 고를 확률이 높다. 랭킹 시간 = 마지막으로 새 종류를 모은 순간까지의 플레이 시간
    const skill = rnd();
    const perRelic = 75 + (1 - skill) * 185;                     // 유물 하나 평균 초
    const runs = 1 + Math.floor(13 * Math.pow(rnd(), 1.4));      // 해 본 판 수 (출시 초기: 대부분 몇 판, 소수만 키트 8종을 다 해 봄)
    const got = new Set(); let time = 0, rankTime = 0;
    for (let k = 0; k < runs; k++) {
      const fresh = KIT_PIECES.map((_, i) => i).filter((i) => !got.has(i));
      const kit = fresh.length && rnd() < 0.8 ? fresh[(rnd() * fresh.length) | 0] : (rnd() * KIT_PIECES.length) | 0;
      const n = KIT_PIECES[kit], fail = rnd() < 0.12;
      const done = fail ? (rnd() * n) | 0 : n;
      time += Math.max(1, done) * perRelic * (0.75 + rnd() * 0.5);
      if (!fail && !got.has(kit)) { got.add(kit); rankTime = time; }
    }
    const pieces = [...got].reduce((a, i) => a + KIT_PIECES[i], 0);
    if (!pieces) continue;
    const keep = Math.min(1, 0.62 + 0.3 * skill + rnd() * 0.1);   // 잘하는 사람일수록 유물을 덜 다친다 (62~100%)
    out.push({ name, pieces, keep: +keep.toFixed(4), time: Math.round(rankTime) });
  }
  return (mockCache = out);
}
/** 목업 페이지용: 순위대로 정렬한 가짜 기록 n 개 */
export function samplePlayers(n = 50) { return mockPlayers().slice().sort(cmp).slice(0, n); }
const mock = {
  async list() {
    await new Promise((r) => setTimeout(r, 220));   // 네트워크처럼 조금 늦게
    const all = mockPlayers().slice();
    const m = me(); if (m.pieces > 0) all.push(m);
    return all.sort(cmp);
  },
};

// 예시(사용자 지시 2026-12-02 "나머지는 예시로 50위까지 있게 해서 목업으로"): 온라인 저장소가 생기기 전까지 기본으로 가짜 50명 + 나
const sample = {
  async list() {
    const all = mockPlayers().slice().sort(cmp).slice(0, 50);
    const m = me(); if (m.pieces > 0) all.push(m);
    return all.sort(cmp);
  },
};
const BACKENDS = { local, mock, sample };
function pick() {
  try { const q = new URLSearchParams(location.search).get('ranking'); if (q && BACKENDS[q]) return q; } catch { /* 무시 */ }
  return 'sample';   // 온라인 저장소를 붙이면 그 백엔드로 바꾼다
}
export const backend = pick();
const be = BACKENDS[backend];

export async function fetchPage(offset = 0, limit = 10) {
  const all = (await be.list()).slice().sort(cmp);
  return page(all, offset, limit);
}
export async function myRank() {
  const m = me();
  if (!(m.pieces > 0)) return { rank: null, name: m.name, pieces: 0, time: m.time };
  const all = (await be.list()).slice().sort(cmp);
  const i = all.findIndex((r) => r.me);
  return { rank: i >= 0 ? i + 1 : null, name: m.name, pieces: m.pieces, keep: m.keep, time: m.time };
}
