// 도구 정의. 반경은 격자 칸(384칸 = 발굴판 한 변), 깊이는 hN.
//
// tap   : 누르는 순간 타격 (useHammer 면 망치가 도구 뒤를 친다). 누르고 있으면 반복.
// drag  : 끌면서 긁기
// sweep : 끌면서 쓸기 (가루·모래를 진행 방향으로 민다)
// blow / wash / grind / wipe : 누르고 있는 동안 계속 작용
// reach : 깎을 수 있는 단단함 한계. special: 물성별 효율 직접 지정
// dmg   : 유물에 닿았을 때 주는 손상 (0 = 안전한 도구)
// pour  : 컵으로 붓기 (누르고 있는 동안) · drop: 물방울 (탭, 누르고 있으면 repeat 초마다)
// hand  : 맨손 (끌기 = 쓸어 밀기, 탭 = 뜯기, 제자리 rubT 초 이상 = 맞비비기)
// jab   : 망치 없이 손으로 찌르는 타격 · lift: 누르는 동안 도구를 들어 올리는 높이(px)
// sonic : 초음파 진동 (누르고 있는 동안 넓게 먼지막·얇은 잔흙·녹을 털어 냄, 두꺼운 층에는 효과 없음)
// scribe: 에어 스크라이브 (누르고 있는 동안 초당 hz 번 미세 타격) · steam: 증기 (넓게 적셔 무르게) · laser: 가는 빛으로 녹·껍질·막만 태움
// premium/sku/price : 유료 도구 (CONTRACTS 9-3). 가격(원, 표시용 가정값)은 여기 한 곳에서만 바꾼다

import { t } from './i18n.js';

export const TOOLS = {
  hammer: {
    id: 'hammer',
    reach: 1.12, tap: { r: 24, depth: 0.085, vor: 'coarse', dmg: 2.2, repeat: 0.34 },
    loop: null, len: 1.0,
  },
  chisel: {
    id: 'chisel',
    reach: 1.0, useHammer: true,
    tap: { r: 13, depth: 0.1, vor: 'coarse', dmg: 1.2, repeat: 0.27 },
    drag: { r: 5.5, rate: 0.010, dmg: 0.5 }, loop: 'scrape', len: 1.0,
  },
  woodchisel: {
    id: 'woodchisel',
    reach: 0.62, useHammer: true,
    tap: { r: 10, depth: 0.065, vor: 'medium', dmg: 0, repeat: 0.27 },
    drag: { r: 6.5, rate: 0.009, dmg: 0 }, loop: 'scrape', len: 1.0,
  },
  nail: {
    id: 'nail',
    reach: 0.95, useHammer: true,
    tap: { r: 5.5, depth: 0.12, vor: 'fine', dmg: 1.0, repeat: 0.24 },
    drag: { r: 2.6, rate: 0.016, dmg: 0.8 }, loop: 'scrape', len: 0.9,
  },
  knife: {
    id: 'knife',
    reach: 0.72, special: { paint: 1.1, rust: 0.45 },
    drag: { r: 7.5, rate: 0.0065, dmg: 0.25 }, loop: 'scrape', len: 0.95,
  },
  brush: {
    id: 'brush',
    reach: 0.24, sweep: { r: 15, rate: 0.007 }, loop: 'brush', len: 1.0,
  },
  // 칫솔: 짧고 빳빳한 솔로 문질러 닦는다 (끌기). 붓보다 좁고 세다. scrub = 굳은 물성도 thin(hN) 보다 얇게 남은 층은 문질러 뗀다.
  // 두꺼운 굳은 층은 못 판다. 유물 손상 없음. 가루는 날리지 않고 솔 앞으로 조금 밀린다.
  toothbrush: {
    id: 'toothbrush',
    reach: 0.3, sweep: { r: 8, rate: 0.009, wipe: 2.4, carry: 0.6, scrub: true, thin: 0.025 }, loop: 'brush', len: 0.9, fallbackSprite: 'brush',
  },
  blower: {
    id: 'blower',
    reach: 0.1, blow: { r: 30, puff: 0.42 }, loop: 'air', len: 0.95,
  },
  wetbrush: {
    id: 'wetbrush',
    reach: 0.24, special: { sand: 0.85, soil: 0.55, clay: 0.35, softplaster: 0.06, plaster: 0.03, paint: 0, sandstone: 0, stone: 0, rust: 0.04 },
    sweep: { r: 13, rate: 0.006, wet: 0.5, wipe: 2.2, clump: true }, loop: 'brush', len: 1.0,
  },
  water: {
    id: 'water',
    reach: 0, special: { sand: 0.9, soil: 0.55, clay: 0.8, rust: 0.22, plaster: 0, softplaster: 0.04, paint: 0, sandstone: 0, stone: 0 },
    pour: { r: 17, rate: 0.12 }, loop: 'water', len: 1.0, lift: 100,
  },
  // 분무기 (2026-12-03 사용자 지시 "입자가 곱게 물이 나오니까 석고 같은 것에도 잘 스며들도록"): 톡 = 한 번 뿌리기, 누르고 있으면 repeat 초마다.
  //   한 번에 puff 초 분량을 반경 r 에 고르게. 파내거나 씻어 내리지 않고(효율 0, compat 'sprayer.use' 전부 T), 물이 고이지 않는다.
  //   wet = 초당 젖음, soakBoost = 석고·무른 석고·사암에 스미는 배수, soak = 그 칸이 늦게 마르는 정도(초당), bead = 물을 먹지 않는 면의 젖음 상한(맺힘)
  //   그림은 3D 아트부 sprayer.webp 가 매니페스트에 생기면 자동으로 쓰고, 그 전에는 물컵 그림을 빌린다.
  sprayer: {
    id: 'sprayer',
    reach: 0, special: { sand: 0, soil: 0, clay: 0, rust: 0, plaster: 0, softplaster: 0, paint: 0, sandstone: 0, stone: 0 },
    spray: { r: 24, puff: 0.16, repeat: 0.3, wet: 4.2, soakBoost: 1.5, soak: 6, bead: 0.4, dust: 2 },
    //   분사 방향 (2026-12-03 사용자 "더 퍼지는 느낌으로"): 그림의 pivot = 노즐 끝 = 포인터. 노즐이 향하는 화면 방향 (y 아래 +).
    //   새 그림(병 세움, pivot [153,206] = 노즐 끝, 노즐 수평 왼쪽에서 18도 아래) 기준. 그림이 바뀌면 이 한 줄만 고친다.
    //   assets/tools/manifest.json 의 sprayer.nozzleDir 가 있으면 그것이 우선하고, 없을 때만 이 상수를 쓴다.
    //   sprayReach = 노즐에서 물방울이 떨어지는 원(반경 spray.r)의 중심까지 거리(칸). 원뿔 반각 ≈ atan(r / reach) ≈ 34도
    sprayDir: [-0.951, 0.31], sprayReach: 36,
    loop: 'water', len: 1.0, lift: 70, fallbackSprite: 'water',
  },
  dropper: {
    id: 'dropper',
    reach: 0, special: { sand: 0, soil: 0, clay: 0, rust: 0, plaster: 0, softplaster: 0, paint: 0, sandstone: 0, stone: 0 },
    drop: { r: 5, repeat: 0.3 }, loop: null, len: 1.0, lift: 56,
  },
  dualpick: {
    id: 'dualpick',
    reach: 0.7, jab: true,
    tap: { r: 7, depth: 0.07, vor: 'fine', dmg: 0.6, repeat: 0.26 },
    drag: { r: 4, rate: 0.012, dmg: 0.4 }, loop: 'scrape', len: 1.0, end: 'pick',
  },
  hand: {
    id: 'hand',
    reach: 0.75, special: { sand: 1.0, soil: 0.8, clay: 0.6, softplaster: 0.3, plaster: 0.12, paint: 0.15, rust: 0.05, sandstone: 0, stone: 0 },
    hand: { sweepR: 22, sweepRate: 0.008, pickR: 9, rubR: 8, rubT: 0.35, maxHard: 0.75 }, loop: 'hand', len: 1.0, scale: 0.86,
  },
  drill: {
    id: 'drill',
    reach: 1.18, grind: { r: 4.2, rate: 0.55, dmg: 1.6 }, loop: 'drill', len: 0.95,
  },
  wirebrush: {
    id: 'wirebrush',
    reach: 0.42, special: { rust: 1.3, paint: 0.9 },
    drag: { r: 9, rate: 0.0045, dmg: 0.1 }, loop: 'wire', len: 0.95,
  },
  sponge: {
    id: 'sponge',
    reach: 0, special: { clay: 0.25 }, wipe: { r: 20 }, loop: 'sponge', len: 0.6, flat: true,
  },
  // ── 프리미엄 도구 (기획 monetization.md K.2 밸런스 선) ──
  // 초음파 세척기: 닦기 계열. 효율은 물성별 무료 최고값 이하(compat.js 'ultrasonic.use'), 먼지 털기는 물컵(초당 7)보다 느린 초당 4.
  // thin: 이 두께(hN)보다 얇은 덮개만 턴다 → 단단한·두꺼운 층은 못 깬다.
  // dmg: 녹처럼 굳은 껍질을 털 때 강철 팁이 유물을 긁는 정도 = 와이어 브러시(0.1)와 같다 ("돈 내면 덜 긁힌다" 금지).
  ultrasonic: {
    id: 'ultrasonic', premium: true, sku: 'tool.ultrasonic', price: 500,
    reach: 0, sonic: { r: 22, dust: 4, rate: 0.02, thin: 0.06, core: 9, dmg: 0.1 },
    loop: 'drill', len: 1.0, fallbackSprite: 'drill',
  },
  // ── 프리미엄 3종 (2026-12-02 사용자 지시 "프리미엄 도구 종류 3가지 정도 더"). 필수 아님: 무료 도구로 모든 키트를 끝낼 수 있다 ──
  // 그림은 3D 아트부가 만들 때까지 fallbackSprite 를 빌린다 (매니페스트에 그 id 가 생기면 자동으로 진짜 그림).
  // 에어 스크라이브: 누르고 있으면 hz 번/초 미세 타격(peck). 각 타격 = 반경 r 의 작은 보로노이 절단(field.scribeAt) → 돌·사암·석고가 잔조각으로 떨어진다.
  //   끌면 지나간 길을 따라 촘촘히 쫀다. dmg = 타격 한 번의 유물 손상(정 1.2 의 1/20) — 드러난 유물에 닿아도 긁힘이 아주 작다.
  airscribe: {
    id: 'airscribe', premium: true, sku: 'tool.airscribe', price: 700,
    reach: 1.0, scribe: { r: 3.4, depth: 0.03, hz: 22, jitter: 0.9, dmg: 0.06 },
    loop: 'drill', len: 1.0, fallbackSprite: 'drill',
  },
  // 증기 분사기: 누르고 있으면 넓게(r) 뜨거운 김. 젖음을 초당 wet 만큼 올려 흙·점토·석고를 무르게 한다(상한 cap: 물이 고이지 않고 흘러내림 없음).
  //   thin 보다 얇게 남은 무른 층은 바로 걷어 낸다. 먼지는 초당 dust.
  steamer: {
    id: 'steamer', premium: true, sku: 'tool.steamer', price: 900,
    reach: 0, steam: { r: 26, wet: 4.0, cap: 0.92, dust: 5, thin: 0.02, rate: 0.05 },
    loop: 'air', len: 0.95, fallbackSprite: 'blower',
  },
  // 레이저 클리너: 누르고 끌면 가는 빛(r)이 닿는 선을 따라 녹·도색 껍질(두께 thick 이하)과 먼지막, thin 보다 얇은 막만 태운다.
  //   rate = 지나간 거리당, burn = 제자리에서 초당. 유물 손상 0 (빛은 금속 표면에서 반사된다).
  laser: {
    id: 'laser', premium: true, sku: 'tool.laser', price: 1000,
    reach: 0, laser: { r: 2.6, rate: 0.03, burn: 0.12, thick: 0.06, thin: 0.012, dust: 9 },
    loop: 'sonic', len: 1.0, fallbackSprite: 'ultrasonic',
  },
};

// 양끝 도구를 뒤집은 '솔 끝'. id 는 같고(소리·저장), 그림만 dualpick_brush.
export const DUALPICK_BRUSH = {
  id: 'dualpick',
  reach: 0.26, sweep: { r: 11, rate: 0.0075 }, loop: 'brush', len: 1.0, end: 'brush', sprite: 'dualpick_brush',
};

// 이름·사용법·효과는 js/lang/*.js 사전에서 읽는다: tool.<id> / tool.<id>.hint / tool.<id>.effect (솔 끝은 tool.dualpick.brush)
for (const tl of [...Object.values(TOOLS), DUALPICK_BRUSH]) {
  const key = 'tool.' + tl.id + (tl === DUALPICK_BRUSH ? '.brush' : '');
  Object.defineProperties(tl, {
    name: { enumerable: true, get: () => t(key) },
    hint: { enumerable: true, get: () => t(key + '.hint') },
    effect: { enumerable: true, get: () => t(key + '.effect') },   // 효과 한 줄 (말풍선·도움말·구매 팝업)
  });
}

/** 양끝 도구는 end('pick'|'brush')에 따라 다른 정의를 쓴다 */
export function toolFor(id, end) {
  if (id === 'dualpick' && end === 'brush') return DUALPICK_BRUSH;
  return TOOLS[id];
}

// 묶음 순서: 깨기 → 긁기 → 털기·씻기
// 맨손(hand)·젖은 붓(wetbrush)은 사용자 판단으로 툴바에서 뺐다 (정의·동작 코드는 남겨 둠, 2026-12-01)
export const TOOL_ORDER = ['hammer', 'chisel', 'woodchisel', 'nail', 'dualpick', 'knife', 'wirebrush', 'drill', 'brush', 'toothbrush', 'blower', 'water', 'sprayer', 'dropper', 'sponge', 'ultrasonic', 'airscribe', 'steamer', 'laser'];
// 프리미엄 도구는 늘 맨 오른쪽 (data-group="premium")
export const TOOL_GROUP = {
  hammer: 'break', chisel: 'break', woodchisel: 'break', nail: 'break', dualpick: 'break',
  knife: 'scrape', wirebrush: 'scrape', drill: 'scrape',
  brush: 'clean', toothbrush: 'clean', wetbrush: 'clean', blower: 'clean', water: 'clean', sprayer: 'clean', dropper: 'clean', sponge: 'clean',
  ultrasonic: 'premium', airscribe: 'premium', steamer: 'premium', laser: 'premium',
};
/** 무료 도구만 (상성 안내의 추천 도구는 여기서만 고른다: 발굴 중에 유료 도구를 권하지 않는다) */
export const FREE_TOOLS = TOOL_ORDER.filter((id) => !TOOLS[id].premium);
/** 스프라이트 ID (도구 ID + 뒤집은 그림) */
export const SPRITE_IDS = [...TOOL_ORDER, 'dualpick_brush'];
