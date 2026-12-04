// 도구 추천: 게임이 "이 도구를 써 보세요"라고 말하는 모든 자리는 여기 한 함수만 쓴다.
// 원칙: 그 순간 그 물성에 실제로 듣는(상성 효율 REC_MIN 이상, 튕김·자국·적시기만·먼지만이 아닌) 도구만 추천한다.
// 유물이 가까우면 유물을 긁지 않는 도구(dmg 0)만, 그런 도구가 듣지 않는 물성(금속 껍질·돌)이면
// 듣는 도구 가운데 손상이 가장 작은 것을 '살살(careful)' 쓰라고 한다. 고정 문구로 도구 이름을 적지 않는다.
import { TOOLS, TOOL_ORDER } from './tools.js';
import { compat, matCol, absorbOf } from './compat.js';

export const REC_MIN = 0.3;
const NO_EFFECT = 'BMTU';

/** 그 도구가 유물에 줄 수 있는 가장 큰 손상 값 (0 = 안전한 도구) */
export function toolDmg(tl) {
  return Math.max((tl.tap && tl.tap.dmg) || 0, (tl.drag && tl.drag.dmg) || 0, (tl.grind && tl.grind.dmg) || 0, (tl.scribe && tl.scribe.dmg) || 0, (tl.sonic && tl.sonic.dmg) || 0);
}

// 도구·방식별 처리량 (2026-12-03 실측, Node 시뮬레이터: 효율 1 당 초당 깎이는 부피를 조각칼 = 1 로 맞춘 값. 끌기는 초당 250칸, 찍기는 도구 반경 간격).
// 상성 효율(eff)은 '그 물성에 얼마나 잘 드나'일 뿐, 도구 끝 크기·찍는 간격이 달라 실제 파는 속도는 다르다 → 추천 순서와 방식(찍기/긁기)은 eff × 처리량으로 고른다.
// (못 찍기는 끝이 가늘어 금속 정 찍기의 약 1/4, 전동 조각기는 가는 날로 갈아 내 약 1/9. 사용자 지적 2026-12-03: 권한 못으로 긁었더니 거의 안 파임)
// 표에 없는 도구·방식은 1. '들음' 여부(REC_MIN)는 그대로 효율로 판단한다.
export const THROUGHPUT = {
  'hammer:tap': 2.0, 'chisel:tap': 1.0, 'chisel:drag': 0.82, 'woodchisel:tap': 0.33, 'woodchisel:drag': 1.0,
  'nail:tap': 0.25, 'nail:drag': 0.3, 'dualpick:tap': 0.2, 'dualpick:drag': 0.5, 'drill:use': 0.11, 'blower:use': 0.33,
};
const thru = (tl, mode) => THROUGHPUT[`${tl.id}:${mode}`] ?? 1;

/** 그 도구가 그 물성에 내는 가장 좋은 효율과 그 방식(실제로 더 빨리 파이는 쪽). 듣지 않으면 eff 0. score = eff × 처리량 */
export function bestUse(tl, mat, wet = 0) {
  // 붓·바람은 흘러내리는 물성만 실제로 옮긴다 (field.sweepSeg·blowAt)
  if ((tl.sweep || tl.blow) && !(mat.flow > 0)) return { eff: 0, mode: 'use' };
  const modes = tl.tap ? (tl.drag ? ['tap', 'drag'] : ['tap']) : tl.drag ? ['drag'] : ['use'];
  let best = { eff: 0, mode: modes[0], score: 0 };
  for (const mode of modes) {
    const c = compat(tl, mat, wet, mode);
    if (NO_EFFECT.includes(c.react) || c.eff < REC_MIN) continue;
    const score = c.eff * thru(tl, mode);
    if (score > best.score) best = { eff: c.eff, mode, score };
  }
  // 어느 방식도 REC_MIN 에 못 미치면 효율이 큰 쪽 (들음 판정·안내용)
  if (!best.score) for (const mode of modes) { const c = compat(tl, mat, wet, mode); if (!NO_EFFECT.includes(c.react) && c.eff > best.eff) best = { eff: c.eff, mode, score: c.eff * thru(tl, mode) }; }
  return best;
}

/**
 * 추천 도구.
 * @param {object} o  mat(필드 물성 객체), wet 0..1, nearArt(유물이 가까움), owns(id)=>bool(프리미엄 도구 소유 확인), exclude[], n
 * @returns {{list: {id, mode, eff, dmg}[], careful: boolean}}  careful = 안전한 도구가 없어 손상이 있는 도구를 조심해서 써야 함
 */
export function recommendTools({ mat, wet = 0, nearArt = false, owns = null, exclude = [], n = 2 }) {
  const all = [];
  if (!mat) return { list: all, careful: false };
  for (const id of TOOL_ORDER) {
    const tl = TOOLS[id];
    if (exclude.includes(id)) continue;
    if (tl.premium && !(owns && owns(id))) continue;   // 갖지 않은 유료 도구는 권하지 않는다
    if (tl.sonic || tl.steam) continue;                 // 얇은 막 전용·적시기 전용이라 '파는 도구'로는 권하지 않는다
    const u = bestUse(tl, mat, wet);
    if (u.eff < REC_MIN) continue;
    all.push({ id, mode: u.mode, eff: u.eff, score: u.score, dmg: toolDmg(tl), paid: !!tl.premium });
  }
  // 가진 유료 도구는 '있으면 더 편한' 정도로만: 같은 조건의 무료 도구가 있으면 무료 도구를 앞에 둔다
  const byEff = (a, b) => (a.paid - b.paid) || (b.score - a.score);   // 실제로 빨리 파이는 순 (eff × 처리량)
  if (!nearArt) { const list = all.sort(byEff).slice(0, n); return { list, careful: false, soak: soakFor(list, mat, wet, exclude) }; }
  const safe = all.filter((x) => x.dmg === 0).sort(byEff);
  if (safe.length) { const list = safe.slice(0, n); return { list, careful: false, soak: soakFor(list, mat, wet, exclude) }; }
  // 안전한 도구가 듣지 않는 물성: 제대로 듣는(0.5 이상) 도구 가운데 손상이 가장 작은 하나만 '살살'
  // 0.4 이상: 돌(stone)에서 못(0.4, 가는 끝이라 손상이 가장 작다)이 정(0.55)보다 먼저 오게 (QA D-10)
  const strong = all.filter((x) => x.eff >= 0.4), pool = strong.length ? strong : all;
  return { list: pool.sort((a, b) => (a.paid - b.paid) || a.dmg - b.dmg || b.score - a.score).slice(0, 1), careful: all.length > 0 };
}

// 물성별 허들 (2026-12-03): 마른 석고·흙처럼 적시면 권한 도구가 확 잘 드는 물성은 '먼저 적시기'를 함께 권한다.
// 석고·무른 석고·사암은 고운 물이 깊이 스미는 분무기 먼저, 흙·모래는 물컵 먼저
const SOAK_ORDER = { plaster: ['sprayer', 'water'], softplaster: ['sprayer', 'water'], sandstone: ['sprayer', 'water'] };
/** 권한 첫 도구가 적시면 1.25배 이상(0.3 이상) 잘 드는 마른 물성이면 적시기 도구 id, 아니면 null */
function soakFor(list, mat, wet, exclude = []) {
  if (!list.length || wet > 0.3 || absorbOf(mat) < 0.5) return null;
  const tl = TOOLS[list[0].id], d = bestUse(tl, mat, 0).eff, w = bestUse(tl, mat, 1).eff;
  if (!(w >= Math.max(REC_MIN, d * 1.25))) return null;
  return (SOAK_ORDER[matCol(mat)] || ['water', 'sprayer']).find((id) => TOOLS[id] && !exclude.includes(id)) || null;
}

/** 단언(개발용): 추천한 도구가 그 물성에 정말 듣는지 추천 시점에 확인한다. 어긋나면 콘솔 경고를 내고 false */
export function verifyAdvice(ids, mat, wet = 0, where = '') {
  let ok = true;
  for (const id of ids) {
    const tl = TOOLS[id];
    const eff = tl ? bestUse(tl, mat, wet).eff : 0;
    if (eff < REC_MIN) { ok = false; console.warn(`[advice] ${where}: ${id} 는 ${matCol(mat)}(젖음 ${(+wet).toFixed(2)})에 듣지 않는데 추천됨 (효율 ${eff.toFixed(2)})`); }
  }
  return ok;
}
