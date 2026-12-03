// 이름 · 내 기록 (CONTRACTS 5절 '이름·내 기록', 2026-12-02 — 서버 없음, 온라인 랭킹은 나중)
// localStorage['relic.profile.v1'] = {
//   name: string|null,             // 1~12자, 정리 규칙은 cleanName
//   asked: boolean,                // 이름 정하기 창을 한 번 보였다 (확인이든 건너뛰기든) — 다시 묻지 않는다
//   records: { <kitId>: { bestTime, bestTimePreserve, bestPreserve, clears, pieces } },
//   totalPieces: number,           // 지금까지 떼어낸 유물 수 (실패한 판 포함)
//   totalTime: number,             // 유물을 떼어내는 데 쓴 플레이 초 합 (판 시작·직전 유물부터 이 유물까지, 멈춤·팝업 제외)
//   collected: { '<kit>:<유물번호>': 최고 보존도 0..1 },  // 한 번이라도 모은 유물 종류 (랭킹 = 이 개수, 사용자 결정 2026-12-02 "모은 종류로 하자")
//   rankTime: number,              // 랭킹 시간: 마지막으로 '새 종류'를 모은 순간의 totalTime (같은 개수면 더 빨리 모은 사람이 위)
// }
// bestTime(초, 정수)은 보존 80% 이상으로 끝낸 판만. 아직 없으면 null. bestTimePreserve 는 그 판의 보존도.
// 쓸 때마다 저장소를 다시 읽어 고친다(다른 탭에서 먼저 쓴 기록을 덮지 않게). 저장할 수 없는 환경이면 메모리에만 둔다.
// 온라인 랭킹을 붙일 때: 판 하나 = { kit, time, preserve, pieces } 를 그대로 보내면 된다 (recordClear 의 입력과 같은 모양).

export const PROFILE_KEY = 'relic.profile.v1';
export const NAME_MAX = 12;
export const BEST_TIME_MIN_PRESERVE = 0.8;

const listeners = new Set();
let mem = null;   // 저장 불가 환경용

const num = (v, d = 0) => (typeof v === 'number' && isFinite(v) ? v : d);
const int0 = (v) => Math.max(0, Math.floor(num(v, 0)));
const frac = (v) => Math.max(0, Math.min(1, num(v, 0)));

/** 이름 정리: 제어·서식 문자(ZWJ 등)·이모지·변형 선택자 제거, 공백 하나로, 앞뒤 공백 제거, 최대 12자(코드 포인트). 비면 '' */
export function cleanName(raw) {
  let s = String(raw == null ? '' : raw).normalize('NFC');
  s = s.replace(/\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u{FE00}-\u{FE0F}\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}⃣]/gu, '');
  s = s.replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/gu, '');
  s = s.replace(/\s+/gu, ' ').trim();
  const cps = Array.from(s);
  if (cps.length > NAME_MAX) s = cps.slice(0, NAME_MAX).join('').trim();
  return s;
}

function cleanRecord(r) {
  if (!r || typeof r !== 'object') return null;
  const bt = num(r.bestTime, NaN);
  const out = {
    bestTime: isFinite(bt) && bt >= 0 ? Math.round(bt) : null,
    bestTimePreserve: null,
    bestPreserve: frac(r.bestPreserve),
    clears: int0(r.clears),
    pieces: int0(r.pieces),
  };
  if (out.bestTime !== null) out.bestTimePreserve = frac(r.bestTimePreserve);
  return out;
}

/** 손상된 값 복구: 모양이 틀린 필드는 기본값으로, 알 수 없는 키트 이름·기록은 버린다 */
function sanitize(p) {
  const o = p && typeof p === 'object' && !Array.isArray(p) ? p : {};
  const name = cleanName(o.name);
  const records = {};
  if (o.records && typeof o.records === 'object' && !Array.isArray(o.records)) {
    for (const k of Object.keys(o.records)) {
      if (!/^[a-z0-9_-]{1,40}$/i.test(k)) continue;
      const r = cleanRecord(o.records[k]); if (r) records[k] = r;
    }
  }
  const collected = {};
  if (o.collected && typeof o.collected === 'object' && !Array.isArray(o.collected)) for (const k of Object.keys(o.collected)) if (/^[a-z0-9_-]{1,40}:\d{1,2}$/i.test(k)) collected[k] = Math.max(0, Math.min(1, num(o.collected[k], 1)));   // 값 = 그 유물의 최고 보존도 0..1
  return { name: name || null, asked: !!o.asked || !!name, records, totalPieces: int0(o.totalPieces), totalTime: Math.round(Math.max(0, num(o.totalTime, 0)) * 10) / 10,
    collected, rankTime: Math.round(Math.max(0, num(o.rankTime, 0)) * 10) / 10 };
}

function read() {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (raw == null) return sanitize(mem);
    return sanitize(JSON.parse(raw));
  } catch { return sanitize(mem); }
}
function write(p) {
  mem = p;
  try { localStorage.setItem(PROFILE_KEY, JSON.stringify(p)); } catch { /* 저장 불가 환경: 메모리에만 */ }
  for (const fn of listeners) { try { fn(p); } catch (e) { console.error(e); } }
  return p;
}
function update(fn) { const p = read(); fn(p); return write(p); }
const copy = (p) => JSON.parse(JSON.stringify(p));

/** 지금 프로필(복사본) */
export function get() { return copy(read()); }

/** 이름 정하기. 정리 뒤 비면 false (저장하지 않음) */
export function setName(raw) {
  const n = cleanName(raw); if (!n) return false;
  update((p) => { p.name = n; p.asked = true; });
  return true;
}
/** 건너뛰기: 이름 없이 진행, 다음에 다시 묻지 않는다 */
export function skipName() { update((p) => { p.asked = true; }); }
/** 이름 정하기 창을 띄워야 하나 (이름이 없고 건너뛴 적도 없을 때) */
export function needsName() { const p = read(); return !p.name && !p.asked; }

/** 유물 하나를 떼어냈다 (실패한 판도 센다). kit 을 주면 키트별 pieces 도 올린다. sec = 이 유물에 쓴 플레이 초(랭킹 누적 시간) */
export function addPieces(n = 1, kit = null, sec = 0, index = null, keep = 1) {
  const k = int0(n); if (!k) return get();
  return copy(update((p) => {
    p.totalPieces += k;
    p.totalTime = Math.round((p.totalTime + Math.max(0, num(sec, 0))) * 10) / 10;
    if (kit) { const r = p.records[kit] || (p.records[kit] = cleanRecord({})); r.pieces += k; }
    // 처음 모은 종류면 랭킹 개수 +1, 랭킹 시간 = 지금까지의 플레이 시간
    if (kit && Number.isInteger(index) && index >= 0) { const key = kit + ':' + index; const kp = Math.max(0, Math.min(1, num(keep, 1))); if (!(key in p.collected)) { p.collected[key] = kp; p.rankTime = p.totalTime; } else if (kp > p.collected[key]) p.collected[key] = kp; }   // 다시 캐서 더 잘 보존하면 보존도만 오른다
  }));
}

/** 판을 끝냈다 (결과 창). time = 실제 플레이 초, preserve = 0..1. pieces 는 참고용(떼어낼 때마다 addPieces 로 이미 셌다).
 *  반환: { record, newBestTime, newBestPreserve, first } */
export function recordClear({ kit, time, preserve } = {}) {
  if (!kit) return null;
  const t = Math.max(0, Math.round(num(time, 0))), pr = frac(preserve);
  let res = null;
  update((p) => {
    const old = p.records[kit], r = old || (p.records[kit] = cleanRecord({}));
    const first = !r.clears;
    r.clears += 1;
    const newBestPreserve = pr > r.bestPreserve || first;
    if (pr > r.bestPreserve) r.bestPreserve = +pr.toFixed(3);
    let newBestTime = false;
    if (pr >= BEST_TIME_MIN_PRESERVE && (r.bestTime === null || t < r.bestTime)) {
      r.bestTime = t; r.bestTimePreserve = +pr.toFixed(3); newBestTime = true;
    }
    res = { record: { ...r }, newBestTime, newBestPreserve, first };
  });
  return res;
}

/** 바뀔 때 알림 (이 탭에서 쓴 것 + 다른 탭에서 쓴 것) */
export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
try {
  window.addEventListener('storage', (e) => {
    if (e.key !== PROFILE_KEY) return;
    const p = read();
    for (const fn of listeners) { try { fn(p); } catch (err) { console.error(err); } }
  });
} catch { /* window 없음 */ }
