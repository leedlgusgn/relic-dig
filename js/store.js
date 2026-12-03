// 키트 잠금·엽전·시험 결제 (docs/CONTRACTS.md 9절, docs/planning/monetization.md K장).
// 실제 결제는 없다: purchase() 는 가짜 공급자가 0.6초 뒤 성공을 돌려줄 뿐이다. 카드·개인정보를 다루지 않는다.
import { KITS } from './kits.js';
import { TOOLS } from './tools.js';

const KEY = 'relic.store.v1';
const subs = new Set();

// ── 밸런스 숫자 (여기와 kits.js 의 price·coinPrice 만 바꾸면 된다) ──
export const START_COINS = 100;          // 처음 실행(저장 없음) 때 들고 시작하는 엽전 (CONTRACTS 9-2)
export const REWARD = {
  base: 30,          // 완료 기본
  perDifficulty: 10, // 난이도 1 마다
  perStar: 20,       // 별 1 마다
  repeatRate: 0.4,   // 이미 완료한 키트를 다시 끝냈을 때의 비율 (5 단위 반올림, 최소 5)
};

// 키트·도구가 아닌 상품 (monetization.md K.3). price = 표시용 가정값(원). 게임에는 아직 광고가 없다 — 사 두면 나중에 붙는 광고를 건너뛴다
export const EXTRAS = {
  noads: { id: 'noads', sku: 'extra.noads', price: 2200, art: 'assets/ui/icons/noads.webp' },
};
export const EXTRA_ORDER = ['noads'];

// ── 도구 가방 칸 (docs/planning/tool_loadout.md + 사용자 결정 2026-12-02) ──
// 2026-12-02 단순화(사용자 "150엽전은 최초 1회인 건가? 헷갈린다"): 추가 칸은 모두 같은 칸이다. 붓은 칸 밖 기본 도구.
// 기본 3칸 + 추가 최대 14칸 = 17칸(붓 말고 모든 도구). 원화: 남은 칸이 있으면 언제든 1칸 700 / 2칸 1,200 / 3칸 1,600 (12-02 사용자 변경) (남은 칸보다 큰 묶음은 숨김).
// 엽전: 추가 칸 가운데 1번만 엽전(150)으로도 열 수 있다 — 상점 상품이 아니라 구매 창의 보조 버튼.
export const LOADOUT_BASE = 3;
export const LOADOUT_EXTRA_MAX = 14;          // 추가할 수 있는 칸 수: 도구 수만큼 (도구 18 - 붓(고정) 1 - 기본 3 = 14, 최대 17칸). 사용자 지시 2026-12-02 "도구 개수 최대만큼 계속 추가"
export const LOADOUT_COIN = [150];            // 엽전으로는 1번만 연다 (사용자 지시 2026-12-02 "2번까지 굳이 필요 있을까?" — 예전 150·300)
const COIN_SLOTS_SAVED_MAX = 2;               // 예전 규칙으로 엽전 2칸을 이미 연 저장은 그대로 인정 (산 칸을 빼앗지 않는다)
export const LOADOUT_PAID_MAX = LOADOUT_EXTRA_MAX;
export const LOADOUT_FIXED = ['brush'];       // 칸을 차지하지 않고 늘 툴바에 있는 도구
export const RESELECT_COST = 20;              // 판 중 다시 고르기 (막힌 경우는 무료)
// 원화 칸 상품: n = 늘어나는 칸 수. 남은 칸이 n 이상일 때만 보이고, 몇 번이든 살 수 있다
export const SLOT_OFFERS = {
  'slot.1': { sku: 'slot.1', n: 1, price: 700 },
  'slot.2': { sku: 'slot.2', n: 2, price: 1200 },
  'slot.3': { sku: 'slot.3', n: 3, price: 1600 },
};

function read() { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } }
const saved = read();
const data = Object.assign({ owned: {}, tools: {}, extras: {}, coins: START_COINS }, saved && typeof saved === 'object' ? saved : {});
if (!data.owned || typeof data.owned !== 'object') data.owned = {};
if (!data.tools || typeof data.tools !== 'object') data.tools = {};   // 산 프리미엄 도구 (CONTRACTS 9-3)
if (!data.extras || typeof data.extras !== 'object') data.extras = {};   // 산 기타 상품 (광고 제거 등). 예전 저장에는 없다 → 빈 값
data.coins = Math.max(0, Math.floor(Number.isFinite(+data.coins) ? +data.coins : START_COINS));
const clampInt = (v, max) => Math.max(0, Math.min(max, Math.floor(Number.isFinite(+v) ? +v : 0)));
data.slotsCoin = clampInt(data.slotsCoin, COIN_SLOTS_SAVED_MAX);   // 엽전으로 연 횟수 (0~2)
data.slotsPaid = clampInt(data.slotsPaid, LOADOUT_PAID_MAX);       // 원화로 연 칸 수. 예전 저장(엽전 칸 2 + 원화 칸 0~3)도 합이 5 이하라 그대로 해석된다
const fitSlots = () => { if (data.slotsCoin + data.slotsPaid > LOADOUT_EXTRA_MAX) data.slotsPaid = LOADOUT_EXTRA_MAX - data.slotsCoin; };
fitSlots();

// 여러 탭 (QA D-06): 쓰기 직전에 저장소를 다시 읽어 합친다. 소유는 합집합, 엽전은 이 탭이 마지막으로 맞춘 값(base) 이후의 증감만 더한다.
let base = data.coins;
function mergeDisk() {
  const d = read();
  if (!d || typeof d !== 'object') return false;
  let changed = false;
  for (const [k, o] of [['owned', d.owned], ['tools', d.tools], ['extras', d.extras]]) {
    if (!o || typeof o !== 'object') continue;
    for (const id of Object.keys(o)) if (o[id] && !data[k][id]) { data[k][id] = true; changed = true; }
  }
  // 가방 칸: 다른 탭과는 큰 쪽 (합집합이 아니라 최댓값)
  for (const [k, max] of [['slotsCoin', COIN_SLOTS_SAVED_MAX], ['slotsPaid', LOADOUT_PAID_MAX]]) { const v = clampInt(d[k], max); if (v > data[k]) { data[k] = v; changed = true; } }
  fitSlots();
  const dc = Number.isFinite(+d.coins) ? Math.max(0, Math.floor(+d.coins)) : null;
  if (dc !== null && dc !== base) { data.coins = Math.max(0, dc + (data.coins - base)); base = dc; changed = true; }
  return changed;
}
function write() { mergeDisk(); base = data.coins; try { localStorage.setItem(KEY, JSON.stringify(data)); } catch { /* 저장 불가 환경 */ } }
function emit(why) { for (const fn of [...subs]) { try { fn(why); } catch (e) { console.error(e); } } }
// 다른 탭이 바꾸면 이 탭에도 반영
try {
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY) return;
    if (e.newValue === null) { data.owned = {}; data.tools = {}; data.extras = {}; data.slotsCoin = 0; data.slotsPaid = 0; data.coins = START_COINS; base = data.coins; emit('reset'); return; }
    if (mergeDisk()) emit('owned');
  });
} catch { /* 무시 */ }

// 개발용: ?unlock=all 이면 이 탭에서만 전부 열린 것으로 본다 (저장하지 않는다)
let unlockAll = false;
try { unlockAll = new URLSearchParams(location.search).get('unlock') === 'all'; } catch { /* 무시 */ }

/** 그 키트를 가졌는가 (sku 가 없는 키트는 무료) */
export function owns(kitId) {
  const kit = KITS[kitId];
  if (!kit) return false;
  return unlockAll || !kit.sku || !!data.owned[kitId];
}
/** 'owned' | 'locked' (첫 층 맛보기는 2026-12-01 사용자 결정으로 없앴다) */
export function state(kitId) { return owns(kitId) ? 'owned' : 'locked'; }
export function coins() { return data.coins; }
export function addCoins(n) {
  n = Math.max(0, Math.floor(n)); if (!n) return data.coins;
  data.coins += n; write(); emit('coins'); return data.coins;
}
/** 엽전을 쓴다. 모자라면 false (아무것도 바뀌지 않는다) */
export function spend(n) {
  n = Math.max(0, Math.floor(n));
  if (data.coins < n) return false;
  data.coins -= n; write(); emit('coins'); return true;
}
function grant(kitId) { data.owned[kitId] = true; write(); emit('owned'); }
/** 그 도구를 쓸 수 있는가 (premium 이 아닌 도구는 늘 무료) */
export function ownsTool(id) {
  const tl = TOOLS[id];
  if (!tl) return false;
  return unlockAll || !tl.premium || !!data.tools[id];
}
function grantTool(id) { data.tools[id] = true; write(); emit('owned'); }
/** 기타 상품(광고 제거 등)을 가졌는가 */
export function ownsExtra(id) { return !!EXTRAS[id] && (unlockAll || !!data.extras[id]); }
function grantExtra(id) { data.extras[id] = true; write(); emit('owned'); }
/** 광고를 보여도 되는가 (광고 제거를 샀으면 false). 광고 연동이 생기면 이것만 본다 */
export function adsAllowed() { return !ownsExtra('noads'); }

/** 지금 쓸 수 있는 가방 칸 수 (붓 제외). 개발용 ?unlock=all 이면 최대 */
export function loadoutSlots() { return unlockAll ? LOADOUT_BASE + LOADOUT_EXTRA_MAX : LOADOUT_BASE + data.slotsCoin + data.slotsPaid; }
/** 더 열 수 있는 칸 수 */
export function slotsLeft() { return unlockAll ? 0 : Math.max(0, LOADOUT_EXTRA_MAX - data.slotsCoin - data.slotsPaid); }   // ?unlock=all 은 이미 8칸 (QA D-5)
export function slotsCoin() { return data.slotsCoin; }
export function slotsPaid() { return data.slotsPaid; }
/** 엽전으로 칸을 하나 열 때의 가격 (엽전 기회 2번을 다 썼거나 남은 칸이 없으면 0) */
export function nextCoinSlotPrice() { return data.slotsCoin < LOADOUT_COIN.length && slotsLeft() > 0 ? LOADOUT_COIN[data.slotsCoin] : 0; }
/** 다음 엽전 칸을 연다. 모자라면 false */
export function unlockSlotWithCoins() {
  const p = nextCoinSlotPrice(); if (!p) return false;
  if (!spend(p)) return false;
  data.slotsCoin++; write(); emit('owned'); return true;
}
/** 지금 살 수 있는 원화 칸 상품 (남은 칸에 맞는 묶음만, 다 열었으면 빈 배열) */
export function slotOffers() { const left = slotsLeft(); return Object.values(SLOT_OFFERS).filter((o) => o.n <= left); }

/** 엽전으로 해금 (coinPrice 가 있는 키트만) */
export function unlockWithCoins(kitId) {
  const kit = KITS[kitId];
  if (!kit || !kit.coinPrice || owns(kitId)) return false;
  if (!spend(kit.coinPrice)) return false;
  grant(kitId); return true;
}

// 결제 공급자: 지금은 가짜. 실제 결제가 정해지면 같은 모양의 공급자로 바꿔 끼운다
const fakeProvider = { name: 'test', test: true, buy: (sku) => new Promise((res) => setTimeout(() => res({ ok: true, sku, test: true }), 600)) };
let provider = fakeProvider;
export function setProvider(p) { provider = p || fakeProvider; }
export function isTest() { return !!provider.test; }

let busy = false;
/** 결제. sku = 키트 또는 프리미엄 도구의 sku. Promise<{ok, sku, test, kitId? | toolId?}> */
export async function purchase(sku) {
  if (busy) return { ok: false, sku, reason: 'busy' };
  const kitId = Object.keys(KITS).find((id) => KITS[id].sku === sku);
  const extraId = !kitId && Object.keys(EXTRAS).find((id) => EXTRAS[id].sku === sku);
  if (extraId) {
    if (ownsExtra(extraId)) return { ok: true, sku, extraId, already: true };
    busy = true;
    try {
      const r = await provider.buy(sku);
      if (r && r.ok) grantExtra(extraId);
      return Object.assign({ extraId }, r);
    } catch (e) { return { ok: false, sku, extraId, reason: String(e && e.message || e) }; } finally { busy = false; }
  }
  const slot = !kitId && SLOT_OFFERS[sku];
  if (slot) {
    if (slot.n > slotsLeft()) return { ok: false, sku, reason: 'unavailable' };
    busy = true;
    try {
      const r = await provider.buy(sku);
      if (r && r.ok) { data.slotsPaid = Math.min(LOADOUT_PAID_MAX, data.slotsPaid + slot.n); fitSlots(); write(); emit('owned'); }
      return Object.assign({ slot: sku }, r);
    } catch (err) { return { ok: false, sku, reason: String(err && err.message || err) }; } finally { busy = false; }
  }
  if (!kitId) {
    const toolId = Object.keys(TOOLS).find((id) => TOOLS[id].premium && TOOLS[id].sku === sku);
    if (!toolId) return { ok: false, sku, reason: 'unknown' };
    if (ownsTool(toolId)) return { ok: true, sku, toolId, already: true };
    busy = true;
    try {
      const r = await provider.buy(sku);
      if (r && r.ok) grantTool(toolId);
      return Object.assign({ toolId }, r);
    } catch (e) { return { ok: false, sku, toolId, reason: String(e && e.message || e) }; } finally { busy = false; }
  }
  if (owns(kitId)) return { ok: true, sku, kitId, already: true };
  busy = true;
  try {
    const r = await provider.buy(sku);
    if (r && r.ok) grant(kitId);
    return Object.assign({ kitId }, r);
  } catch (e) { return { ok: false, sku, kitId, reason: String(e && e.message || e) }; } finally { busy = false; }
}

/** 소유·엽전이 바뀔 때 fn(why: 'owned'|'coins'|'reset') */
export function onChange(fn) { subs.add(fn); return () => subs.delete(fn); }

/** 개발용: 소유·엽전을 처음 상태로 */
export function reset() { data.owned = {}; data.tools = {}; data.extras = {}; data.slotsCoin = 0; data.slotsPaid = 0; data.coins = START_COINS; base = START_COINS; try { localStorage.removeItem(KEY); } catch { /* 무시 */ } write(); emit('reset'); }

/** 한 판을 끝냈을 때 받는 엽전 (가정값: 기획 문서에는 '판당 약 50~100' 만 있다).
 *  첫 완료 = base + 난이도×perDifficulty + 별×perStar, 이미 완료한 키트는 repeatRate 배 */
export function rewardFor(kitId, stars, repeat) {
  const kit = KITS[kitId], d = kit ? kit.difficulty || 1 : 1;
  const full = REWARD.base + d * REWARD.perDifficulty + REWARD.perStar * Math.max(1, Math.min(3, stars | 0));
  return repeat ? Math.max(5, Math.round(full * REWARD.repeatRate / 5) * 5) : full;
}
