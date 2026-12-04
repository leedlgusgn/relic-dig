// 도구 × 물성 상성표 (docs/planning/compat.md 3.1절을 그대로 옮김).
// 칸 = "마른효율→젖은효율 반응→젖은반응". 값·반응이 하나면 마름=젖음.
// 반응: B 튕김 · M 자국 · D 찌그러짐 · C 각진 조각 · F 얇게 벗겨짐 · P 가루로 갈림 · S 뭉개짐 ·
//       R 흘러내림 · W 씻김 · T 적시기만 · U 먼지만 · K 자갈 빠짐
//       Z 긁힘(얕은 홈 + 고운 가루 조금: 단단하고 뾰족한 끝은 어떤 고체에도 흠집은 낸다 — 2026-12-01 사용자 지적)
// 모드: 'tap'(타격, field._strike) | 'drag'(긁기, scrapeStamp) | 'use'(그 밖: 붓·바람·물·갈기)
import { effectiveness as legacyEffectiveness } from './materials.js';

const COLS = ['sand', 'soil', 'clay', 'plaster', 'softplaster', 'paint', 'sandstone', 'stone', 'rust', 'metal', 'gravel'];

// 2026-12-01 사용자 결정("물을 부으면 흙이 잘 파지게"): 흙은 젖을수록 무르다 — 찍기·긁기·파기 도구의 흙 효율이 젖으면 약 1.4~1.5배(상한 1.25 안),
// 젖은 모래는 뭉쳐서 붓·바람에는 덜 날리지만 정·손으로는 덩어리째 잘 떠진다. 망치는 효율 그대로 '철퍽' 뭉개짐(S).
// 정·못의 흙 타격은 젖어도 조각(C)으로 떠낸다: 뭉개짐(S) 경로는 판 흙의 55%가 둘레로 밀려 올라와 실제로는 덜 파이기 때문 (파편만 축축한 덩어리로 — game.js)
// 2026-12-03 물성별 허들 (사용자: "물성마다 아주 약간의 허들을 주고 설명을"): 알맞은 방법이면 그대로, 틀린 방법은 약 3~4배 느리게.
//   석고: 나무 정 탭 0.5→0.4, 조각칼 0.65→0.45 (마른 석고는 겉만, 적시면 그대로 0.95·1.1). 긁기는 field.js 긁기 속도 상한(scrapeVcap)이 함께 막는다
//   무른 석고: 나무 정·양끝 정 0.75~0.85 → 0.5~0.6 (적시면 1.05~1.1 그대로) · 흙: 나무 정·양끝 정 끌기 0.8 → 0.65 → 0.45 (2026-12-04 사용자 승인: 스카라브 허들이 약해서 한 번 더. 적시면 1.15~1.2 그대로)
//   진흙: 긁기 도구는 젖으면 들러붙어 뭉개진다 — 나무 정·양끝 정 0.9→0.55, 금속 정·못 0.65, 조각칼 1.2→0.85 (마른 값 그대로)
const ROWS = {
  'hammer.use':        '0.3→0.35 S | 0.7 C→S | 0.35→0.25 S | 1.0→0.85 C | 1.15→0.85 C→S | 0.85 F | 0.35→0.4 P | 0.05 Z | 0.3 F | 0.25 D | 0.3 K',
  'chisel.tap':        '0.45→0.7 S | 0.85→1.2 C | 0.6→0.45 S | 1.0→0.95 C | 1.15→0.9 C→S | 0.9 F | 0.75→0.85 C | 0.55 C | 0.6→0.65 F | 0.85 F | 0.8 K',
  'chisel.drag':       '1.0→1.15 R→S | 0.8→1.2 C→S | 1.0→0.65 S | 0.6→1.0 P→S | 0.9→1.15 P→S | 0.8 F | 0.35→0.45 P | 0.12 Z | 0.7→0.75 P | 0.5 F | 0.4 K',
  'woodchisel.tap':    '0.4→0.65 S | 0.75→1.15 C | 0.5→0.4 S | 0.4→0.95 C | 0.6→1.1 C→S | 0.5 F | 0.08→0.12 Z | 0 B | 0.06 Z | 0 B | 0.35 K',
  'woodchisel.drag':   '1.0→1.15 R→S | 0.45→1.2 C→S | 0.9→0.55 S | 0.3→0.9 P→S | 0.5→1.1 P→S | 0.08 Z | 0.06→0.1 Z | 0 B | 0.08→0.12 Z | 0 B | 0.3 K',
  'nail.tap':          '0.25→0.4 S | 0.75→1.1 C | 0.5→0.4 S | 0.95→0.9 C | 1.1→0.9 C→S | 0.85 F | 0.65→0.75 C | 0.4 C | 0.6→0.65 F | 0.75 F | 0.6 K',
  'nail.drag':         '0.6→0.7 R→S | 0.7→1.05 C→S | 1.0→0.65 S | 0.6→0.95 P→S | 0.9→1.1 P→S | 0.7 F | 0.35→0.45 P | 0.1 Z | 0.65→0.7 P | 0.4 F | 0.4 K',
  'dualpick.tap':      '0.35→0.55 S | 0.65→1.0 C | 0.45→0.35 S | 0.35→0.8 C | 0.55→1.05 C→S | 0.5 F | 0.2 Z | 0.08 Z | 0.1 Z | 0.06 Z | 0.3 K',
  'dualpick.drag':     '1.0→1.1 R→S | 0.45→1.15 C→S | 0.9→0.55 S | 0.3→0.85 P→S | 0.5→1.05 P→S | 0.15 F | 0.15 Z | 0.06 Z | 0.1→0.12 Z | 0.05 Z | 0.3 K',
  'dualpick_brush.use':'1.2→0.55 R | 0.55→0.3 R→S | 0→0.1 U→S | 0 U | 0 U | 0 U | 0 U | 0 U | 0 U | 0 U | 0.15→0.1 K',
  'knife.use':         '0.9→1.05 R→S | 0.8→1.2 C→S | 1.1→0.85 S | 0.45→1.1 F→S | 0.95→1.15 P→S | 1.1 F | 0.2→0.3 P | 0.08 Z | 0.45→0.5 F | 0.55 F | 0.25 K',
  'wirebrush.use':     '0.9→0.6 R | 0.8→0.6 P→S | 0.3→0.2 S | 0.35→0.6 P | 0.6→0.8 P→S | 0.9 F | 0.25→0.3 P | 0.06 Z | 1.25 P | 0.15 Z | 0.1 K',
  'drill.use':         '0.5 R | 0.8→0.4 P→S | 0.3→0.2 S | 1.0→0.8 P→S | 1.15→0.8 P→S | 0.95 P | 0.85 P | 0.7 P | 0.85 P | 0.8 P | 0.6 P',
  'brush.use':         '1.25→0.6 R | 0.45→0.25 R→S | 0→0.1 U→S | 0 U | 0 U | 0 U | 0 U | 0 U | 0 U | 0 U | 0.1→0.05 K',
  // 칫솔(2026-12-01 추가, 젖은 붓 자리): 얇은 흙·먼지 닦기. 굳은 물성은 얇게 남은 층만(tools.js sweep.thin)
  'toothbrush.use':    '0.9→0.6 R→S | 0.6→0.5 R→S | 0.35→0.6 S | 0.15 Z | 0.3 P | 0 U | 0.05 U | 0.05 U | 0.3 P | 0 U | 0.1 K',
  'wetbrush.use':      '0.6 S | 0.55 S | 0.35→0.4 W | 0.03 T | 0.06 T | 0 T | 0 T | 0 T | 0.02 T | 0 T | 0 T',
  'blower.use':        '0.85→0.05 R | 0.05→0 U | 0 U | 0 U | 0 U | 0 U | 0 U | 0 U | 0 U | 0 U | 0 U',
  'water.use':         '0.9 W | 0.55→0.7 W | 0.8→1.0 W | 0 T | 0.04 T | 0 T | 0 T | 0 T | 0.05 T | 0 T | 0.2 W',
  // 분무기(2026-12-03): 고운 안개로 적시기만 한다. 깎지도 씻어 내리지도 않는다 (field.sprayAt)
  'sprayer.use':       '0 T | 0 T | 0 T | 0 T | 0 T | 0 T | 0 T | 0 T | 0 T | 0 T | 0 T',
  'dropper.use':       '0 T | 0 T | 0 T | 0 T | 0 T | 0 T | 0 T | 0 T | 0 T | 0 T | 0 T',
  'sponge.use':        '0.05 S | 0.1→0.15 S | 0.25→0.35 W | 0 T | 0 T | 0 T | 0 T | 0 T | 0 T | 0 T | 0 T',
  // 프리미엄(초음파 세척기): 닦기 계열. 모든 열이 무료 도구 최고값 이하이고, 같은 역할의 무료 도구(붓 1.25·젖은 붓 0.6/0.55·물컵 0.8·와이어 브러시 1.25)보다도 낮다.
  // 얇게 남은 층(tools.js sonic.thin)에만 듣는다. 석고·돌·금속·도색·자갈은 먼지만 턴다(U).
  'ultrasonic.use':    '0.5 R | 0.4 R→S | 0.2→0.3 W | 0 U | 0 U | 0 U | 0 U | 0 U | 0.5 P | 0 U | 0 U',
  // 프리미엄 3종 (2026-12-02). 모든 열이 무료 도구 열 최고값 이하 (K.2 밸런스 선 2). 편함은 효율이 아니라 작동 방식(좁고 정밀·넓게 적시기·손상 없는 선)에서 온다.
  // 에어 스크라이브: 떨리는 침으로 쪼아 냄. 단단한 석고·사암·암석에 듣고(C 잔조각), 모래·진흙·젖은 물성에는 약하다 (침이 박혀 들어갈 뿐)
  'airscribe.use':     '0.15→0.1 R | 0.4→0.25 C→S | 0.2→0.1 S | 0.95→0.55 C→S | 0.8→0.45 C→S | 0.55 F | 0.85→0.75 C | 0.7 C | 0.6 F | 0.12 Z | 0.6 K',
  // 증기 분사기: 적시기(T)·씻기(W) 계열. 효율은 얇게 남은 층(steam.thin)을 걷는 데만 쓴다. 물컵(0.9·0.7·1.0) 이하
  'steamer.use':       '0.3 W | 0.6 W | 0.8 W | 0.3 T | 0.4 T | 0 T | 0 T | 0 T | 0.05 T | 0 T | 0.1 T',
  // 레이저 클리너: 녹·도색 껍질만 벗긴다(F). 와이어 브러시(1.25·0.9) 이하. 다른 물성은 laser.thin 보다 얇은 막만(효율 0.2, 추천 기준 0.3 미만)
  'laser.use':         '0.2 P | 0.2 P | 0.2 P | 0.2 P | 0.2 P | 0.9 F | 0.2 P | 0.2 P | 1.2 F | 0 U | 0 U',
  'hand.use':          '1.0→1.1 R→S | 0.7→1.05 C→S | 0.6→0.8 S | 0.12→0.15 C | 0.3→0.4 C | 0.15 F | 0 B | 0 B | 0.05 M | 0 B | 0.4 K',
};

function parseCell(str) {
  const [effs, reacts] = str.trim().split(/\s+/);
  const [a, b] = effs.split('→').map(Number);
  const [r1, r2] = reacts.split('→');
  return [a, b ?? a, r1, r2 || r1];
}

/** COMPAT[도구키][모드][물성열] = [마른 효율, 젖은 효율, 마른 반응, 젖은 반응] */
export const COMPAT = {};
for (const [k, row] of Object.entries(ROWS)) {
  const [tool, mode] = k.split('.');
  const cells = row.split('|');
  const t = COMPAT[tool] || (COMPAT[tool] = {});
  t[mode] = {};
  COLS.forEach((c, i) => { t[mode][c] = parseCell(cells[i]); });
}

/** 반응 코드 → 소리·연출용 이름 (CONTRACTS §4 info.react) */
export const REACT_NAME = { B: 'bounce', M: 'mark', D: 'dent', C: 'chunk', F: 'flake', P: 'powder', S: 'smear', R: 'flow', W: 'wash', T: 'wet', U: 'dust', K: 'dislodge', Z: 'scratch' };

/** 강철 끝 도구 (불꽃·금속 반짝임 판정) */
export const STEEL = new Set(['chisel', 'nail', 'knife', 'wirebrush', 'drill']);

export function toolKey(tool) { return tool.end === 'brush' ? 'dualpick_brush' : tool.id; }
export function matCol(mat) { return mat.effCol || mat.id; }

/**
 * 물 흡수율 0..1 (2026-12-02 사용자 지적: "골드는 금속인데 젖는 게 말이 되니"). 0 = 물을 먹지 않는다(젖어 어두워지지도, 물러지지도 않고 물이 표면을 흘러내린다).
 * 흙·모래·진흙·석고 = 흡수, 사암 = 대부분, 녹 = 약간, 금속·도색·암석·자갈 = 비흡수
 */
export const ABSORB = { sand: 1, soil: 1, clay: 1, plaster: 1, softplaster: 1, sandstone: 0.8, rust: 0.3, paint: 0, metal: 0, stone: 0, gravel: 0.15 };
export function absorbOf(mat) { if (!mat) return 1; if (mat.absorb !== undefined) return mat.absorb; const a = ABSORB[matCol(mat)]; return a === undefined ? 1 : a; }

const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * 도구·물성·젖음·모드의 상성.
 * 반환 { eff 0..1.25, react 코드(젖음 0.5 기준), dry 반응, wetR 젖은 반응, wk 젖은 반응 쪽 가중치(0.4~0.6 에서 부드럽게) }
 * 표에 없는 도구·물성은 예전 공식(materials.js)으로 대체한다.
 */
export function compat(tool, mat, wet, mode = 'use') {
  const t = COMPAT[toolKey(tool)];
  const tbl = t && (mode === 'tap' ? (t.tap || t.use) : mode === 'drag' ? (t.drag || t.use) : (t.use || t.drag || t.tap));
  const cell = tbl && tbl[matCol(mat)];
  wet = Math.max(0, Math.min(1, wet)) * absorbOf(mat);   // 물을 먹지 않는 물성은 젖어도 무르지 않다
  if (!cell) { const e = legacyEffectiveness(tool, mat, wet); return { eff: e, react: e > 0 ? 'C' : 'B', dry: e > 0 ? 'C' : 'B', wetR: e > 0 ? 'C' : 'B', wk: 0 }; }
  const w = Math.max(0, Math.min(1, wet));
  const wk = cell[2] === cell[3] ? 0 : smooth(0.4, 0.6, w);
  return { eff: cell[0] + (cell[1] - cell[0]) * w, react: wk >= 0.5 ? cell[3] : cell[2], dry: cell[2], wetR: cell[3], wk };
}

/** 효율만 (기존 호출부 호환) */
export function effectiveness(tool, mat, wet, mode = 'use') { return compat(tool, mat, wet, mode).eff; }

/** 그 물성·모드에서 효율이 높은 도구 (툴바에 있는 것만, 효율 내림차순) */
export function bestTools(matId, mode, ids) {
  const out = [];
  for (const id of ids) {
    const t = COMPAT[id]; if (!t) continue;
    const modes = mode === 'tap' ? ['tap', 'use'] : mode === 'drag' ? ['drag', 'use'] : ['use', 'drag', 'tap'];
    let best = 0;
    for (const m of modes) { const c = t[m] && t[m][matId]; if (c && !'BMTU'.includes(c[2])) best = Math.max(best, c[0]); if (t[m]) break; }
    if (best >= 0.5) out.push([id, best]);
  }
  return out.sort((a, b) => b[1] - a[1]).map((x) => x[0]);
}
