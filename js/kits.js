// 키트 정의와 블록 생성.
// mats[0] 이 본체 물성. layers 로 껍질(skin)·부식층(crust)·깊은 층(deep)·자갈(pebble)을 지정한다.
import { fbm, valueNoise } from './noise.js';
import { t, has } from './i18n.js';

export const N = 384; // 격자 한 변

export const KITS = {
  ammonite: {
    id: 'ammonite', theme: 'fossil', difficulty: 1,
    block: { type: 'mold', src: 'ammonite_block_height' },
    // 판 길이 조정(2026-12-01, balance.md 7.4 수단 1): 덮개를 얇게 + 유물마다 따로 띄워 깊이 묻힌 조각이 없게
    art: 'ammonite_fossil', cover: 0.08, float: 'piece',
    // 청회색 셰일 바닥보다 조금 밝고 따뜻한 회갈색 석고
    mats: [{ id: 'plaster', colorA: [0.56, 0.50, 0.43], colorB: [0.44, 0.38, 0.33] }],
    layers: {},
    dust: [0.76, 0.71, 0.63], table: { type: 0, a: [0.93, 0.93, 0.92], b: [0.87, 0.87, 0.86], src: 'assets/backgrounds/dig_ammonite_v2.webp' },
  },
  joseon: {
    id: 'joseon', theme: 'east', difficulty: 2,
    // 상점(CONTRACTS 9절): price = 표시용 가정값(원, 2026-12-01 사용자 결정: 500·1,000·1,500 단계). coinPrice = 엽전으로도 해금
    sku: 'kit.joseon', price: 500, coinPrice: 400,
    block: { type: 'slab', w: 1.72, h: 1.28, r: 0.09, top: 0.84, bump: 0.035 },
    art: 'joseon', cover: 0.12, float: 'piece',
    // 쪽빛 삼베 매트 위에서 묻히지 않게 푸르스름한 흰 석고
    mats: [{ id: 'plaster', colorA: [0.78, 0.84, 0.91], colorB: [0.63, 0.73, 0.84] }],
    layers: {},
    dust: [0.84, 0.88, 0.96], table: { type: 0, a: [0.80, 0.80, 0.79], b: [0.72, 0.72, 0.72], src: 'assets/backgrounds/dig_joseon_v2.webp' },
  },
  goldbar: {
    id: 'goldbar', theme: 'gold', difficulty: 1,
    block: { type: 'mold', src: 'goldbar_block_height' },
    art: 'pyrite', cover: 0.09,
    mats: [
      { id: 'softplaster', colorA: [0.95, 0.90, 0.78], colorB: [0.86, 0.79, 0.66] },   // 금색 껍질과 어울리는 따뜻한 아이보리 석고
      { id: 'metal', colorA: [0.90, 0.72, 0.22], colorB: [0.76, 0.56, 0.13] },   // 금속 껍질 (compat D1)
    ],
    layers: { skin: { mat: 1, t: 0.035 } },
    dust: [0.96, 0.92, 0.82], table: { type: 0, a: [0.88, 0.83, 0.74], b: [0.80, 0.75, 0.66] },
  },
  scarab: {
    id: 'scarab', theme: 'egypt', difficulty: 2,
    // 상점(CONTRACTS 9절): price = 표시용 가정값(원, 2026-12-01 사용자 결정: 500·1,000·1,500 단계). coinPrice = 엽전으로도 해금
    sku: 'kit.scarab', price: 500, coinPrice: 300,
    block: { type: 'tray', top: 0.66, bump: 0.09 },
    art: 'scarab', cover: 0.1,
    mats: [
      { id: 'soil', colorA: [0.50, 0.40, 0.27], colorB: [0.39, 0.30, 0.20] },
      { id: 'sand', colorA: [0.72, 0.60, 0.42], colorB: [0.60, 0.49, 0.33] },
      { id: 'stone', colorA: [0.60, 0.54, 0.45], colorB: [0.44, 0.39, 0.32], hard: 0.5, flow: 0.5, talus: 0.02, effCol: 'gravel' },   // 무른 자갈: 주변이 파이면 따라 내려앉는다
    ],
    layers: { skin: { mat: 1, t: 0.12 }, pebble: { mat: 2, thr: 0.8 } },
    dust: [0.74, 0.64, 0.47], table: { type: 3, a: [0.45, 0.32, 0.20], b: [0.33, 0.23, 0.14], src: 'assets/backgrounds/dig_scarab_v2.webp' },
  },
  dino: {
    id: 'dino', theme: 'fossil', difficulty: 3,
    // 상점(CONTRACTS 9절): price = 표시용 가정값(원, 2026-12-01 사용자 결정: 500·1,000·1,500 단계). coinPrice = 엽전으로도 해금
    sku: 'kit.dino', price: 1000,
    block: { type: 'slab', w: 1.78, h: 1.32, r: 0.07, top: 0.72, bump: 0.05 },
    art: 'dino', cover: 0.14,
    mats: [
      { id: 'plaster', colorA: [0.83, 0.74, 0.60], colorB: [0.75, 0.65, 0.51] },
      { id: 'sandstone', colorA: [0.74, 0.50, 0.36], colorB: [0.62, 0.40, 0.28] },   // 붉은 사암
    ],
    layers: { deep: { mat: 1, below: 0.62 } },
    dust: [0.93, 0.87, 0.76], table: { type: 1, a: [0.60, 0.44, 0.27], b: [0.48, 0.34, 0.20] },
  },
  gems: {
    id: 'gems', theme: 'gold', difficulty: 3,
    // 상점(CONTRACTS 9절): price = 표시용 가정값(원, 2026-12-01 사용자 결정: 500·1,000·1,500 단계). coinPrice = 엽전으로도 해금
    sku: 'kit.gems', price: 1500,
    block: { type: 'slab', w: 1.62, h: 1.62, r: 0.2, top: 0.82, bump: 0.09, wobble: 0.09 },
    art: 'gems', cover: 0.14, float: 'piece',
    mats: [
      { id: 'stone', colorA: [0.40, 0.36, 0.36], colorB: [0.28, 0.25, 0.27] },
      { id: 'sandstone', colorA: [0.52, 0.47, 0.42], colorB: [0.42, 0.38, 0.34] },
    ],
    layers: { skin: { mat: 1, t: 0.2 } },
    dust: [0.66, 0.65, 0.66], table: { type: 2, a: [0.20, 0.21, 0.23], b: [0.14, 0.15, 0.17] },
  },
  bronze: {
    id: 'bronze', theme: 'east', difficulty: 3,
    // 상점(CONTRACTS 9절): price = 표시용 가정값(원, 2026-12-01 사용자 결정: 500·1,000·1,500 단계). coinPrice = 엽전으로도 해금
    sku: 'kit.bronze', price: 1500,
    block: { type: 'slab', w: 1.78, h: 1.32, r: 0.12, top: 0.6, bump: 0.07, wobble: 0.04 },
    art: 'bronze', cover: 0.13,
    mats: [
      { id: 'clay', colorA: [0.40, 0.32, 0.25], colorB: [0.31, 0.25, 0.20] },
      { id: 'rust', colorA: [0.25, 0.55, 0.47], colorB: [0.38, 0.36, 0.22] },
    ],
    layers: { crust: { mat: 1, t: 0.05 } },
    dust: [0.55, 0.50, 0.42], table: { type: 2, a: [0.27, 0.27, 0.27], b: [0.20, 0.20, 0.21], src: 'assets/backgrounds/dig_bronze_v2.webp' },
  },
  treasure: {
    id: 'treasure', theme: 'gold', difficulty: 2,
    // 상점(CONTRACTS 9절): price = 표시용 가정값(원, 2026-12-01 사용자 결정: 500·1,000·1,500 단계). coinPrice = 엽전으로도 해금
    sku: 'kit.treasure', price: 1000,
    block: { type: 'slab', w: 1.64, h: 1.64, r: 0.16, top: 0.84, bump: 0.08, wobble: 0.07 },
    art: 'treasure', cover: 0.16, float: 'piece',
    mats: [
      { id: 'sandstone', colorA: [0.50, 0.44, 0.37], colorB: [0.40, 0.35, 0.29] },
      { id: 'soil', colorA: [0.42, 0.32, 0.22], colorB: [0.33, 0.25, 0.17] },
      { id: 'stone', colorA: [0.40, 0.40, 0.41], colorB: [0.30, 0.30, 0.31], flow: 0.4, talus: 0.03, effCol: 'gravel' },
    ],
    // crust: 유물 둘레 흙 완충층 (사암 본체를 금속 도구로만 파야 해서 금 유물이 다치는 것을 막는다, compat 10절 위험 1)
    layers: { skin: { mat: 1, t: 0.22 }, pebble: { mat: 2, thr: 0.8 }, crust: { mat: 1, t: 0.07, side: 4 } },
    dust: [0.70, 0.63, 0.53], table: { type: 1, a: [0.42, 0.31, 0.21], b: [0.32, 0.23, 0.15] },
  },
  // ── 준비 중 키트 3종 (2026-12-03 엔진부 등록). KIT_ORDER 에 넣지 않았으므로 홈·도감·상점·엽전 목록에 나타나지 않는다.
  //    확인: dev.html?kit=<id>&unlock=all (sku 가 있어 잠긴 키트 — unlock=all 없이 열면 구매 창이 뜬다).
  //    블록 틀 높이맵이 없어(assets/kits 에 <id>_block_height.png 없음) 셋 다 엔진이 만드는 slab 블록이다.
  //    유물 순서·높이는 height.png 를 384 격자로 재서 확인(값 = 높이맵 0..1 단위, 엔진의 A·H0 와 같은 단위).
  //    난이도·물성·층 두께·cover·가격은 기획 docs/planning/themes_20kits.md 2.7~2.9 제안값에서 출발한 가정값 — 실측 플레이 후 조정.
  //    fragile 은 넣지 않았다: 2026-12-03 결정으로 난이도는 깨짐 기준(BREAK_AT) 하나로 가른다 (기획 표의 1.2~1.3 은 그 결정 이전 값).
  egypt_treasure: {
    id: 'egypt_treasure', theme: 'egypt', soon: true, difficulty: 4,   // 사용자 결정 2026-12-03: 5 → 4 (금속 도구 실수 여유가 거의 없어서)
    sku: 'kit.egypt_treasure', price: 1500,   // 가정값 (기획 5.2 안)
    // 유물 4개(높이맵 덩어리 순서, licenses/art3d.md 와 실측 일치): 0 자칼 청동상(최고 0.38) · 1 매 머리 카노푸스 단지(0.45) · 2 황금 스카라브(0.26) · 3 오시리스 청동상(0.50)
    // 유물이 x −0.74~0.71 · y −0.59~0.61 을 차지하고 키가 커서 블록을 크고 높게 (사용자 지시): 가장자리 경사(0.07)+일렁임 밖으로 0.1 이상 여유
    block: { type: 'slab', w: 1.9, h: 1.68, r: 0.1, top: 0.86, bump: 0.03, wobble: 0.025 },
    art: 'egypt_treasure', cover: 0.13, float: 'piece',
    shatter: 'metal',   // 사용자 결정
    mats: [
      // 본체: 석고 물성을 크림색 석회암 빛깔로 (발굴 키트의 굳은 석고 블록). 망치·정에 각지게 깨지고, 손상 없는 나무 정으로도 파진다.
      // 옛 안(기획 2.9: 사암 본체 + 돌 껍질)은 금속 정으로만 파져서 자동 발굴 봇이 난이도 4·5 깨짐 기준 안에서 끝내지 못했다(2026-12-03 실측) → 석고로 바꿈
      { id: 'plaster', colorA: [0.84, 0.78, 0.64], colorB: [0.74, 0.67, 0.53] },
      // 무덤 안 고운 모래: 유물 둘레 완충층 (금속 도구를 내려놓고 붓·블로워로 걷는다)
      { id: 'sand', colorA: [0.88, 0.79, 0.60], colorB: [0.78, 0.68, 0.50] },
    ],
    layers: { crust: { mat: 1, t: 0.07, side: 5 } },
    dust: [0.92, 0.88, 0.78], table: { type: 1, a: [0.55, 0.43, 0.29], b: [0.44, 0.33, 0.21] },   // 전용 바닥 그림 dig_<id>.webp (2026-12-03 3D 아트부)
  },
  maitreya: {
    id: 'maitreya', theme: 'sacred', soon: true, difficulty: 4,   // 기획 2.8
    sku: 'kit.maitreya', price: 1500,   // 가정값 (기획 5.2 안)
    // 유물 3개(실측 순서, 컬러 그림으로 대조): 0 금동 반가사유상(최고 0.50, 세로로 길다) · 1 청동 정병(0.24, 눕힘) · 2 금동 사리함(0.30)
    block: { type: 'slab', w: 1.84, h: 1.56, r: 0.12, top: 0.84, bump: 0.035, wobble: 0.04 },
    art: 'maitreya', cover: 0.13, float: 'piece',
    shatter: 'metal',
    mats: [
      // 본체: 절터의 짙은 회갈색 진흙
      { id: 'clay', colorA: [0.38, 0.32, 0.27], colorB: [0.29, 0.25, 0.21] },
      // 겉: 마른 절터 흙
      { id: 'soil', colorA: [0.47, 0.38, 0.27], colorB: [0.37, 0.29, 0.20] },
      // 무너진 석탑 돌 부스러기 (자갈 효율 열)
      { id: 'stone', colorA: [0.58, 0.56, 0.52], colorB: [0.44, 0.43, 0.40], flow: 0.4, talus: 0.03, effCol: 'gravel' },
      // 유물에 붙은 청록 녹 (bronze 키트 색)
      { id: 'rust', colorA: [0.25, 0.55, 0.47], colorB: [0.38, 0.36, 0.22] },
    ],
    layers: { skin: { mat: 1, t: 0.08 }, pebble: { mat: 2, thr: 0.82 }, crust: { mat: 3, t: 0.05 } },
    dust: [0.55, 0.50, 0.42], table: { type: 2, a: [0.27, 0.27, 0.27], b: [0.20, 0.20, 0.21] },   // 전용 바닥 그림 dig_<id>.webp (2026-12-03 3D 아트부)
  },
  chalice: {
    id: 'chalice', theme: 'sacred', soon: true, difficulty: 4,   // 기획 2.7
    sku: 'kit.chalice', price: 1500,   // 가정값 (기획 5.2 안)
    // 유물 3개(실측 순서, 컬러 그림으로 대조): 0 금동 행렬 십자가(최고 0.11) · 1 성배(0.33, 눕힘) · 2 성반(0.04, 매우 얇음)
    // 얇은 성반·십자가가 바닥에 깔리지 않게 덩어리마다 띄운다
    block: { type: 'slab', w: 1.8, h: 1.38, r: 0.1, top: 0.7, bump: 0.04, wobble: 0.04 },
    art: 'chalice', cover: 0.12, float: 'piece',
    shatter: 'metal',
    mats: [
      // 본체: 무너진 석회 회반죽 (회백색)
      { id: 'plaster', colorA: [0.80, 0.78, 0.73], colorB: [0.69, 0.67, 0.62] },
      // 겉: 묘실 바닥 흙 (짙은 갈색)
      { id: 'soil', colorA: [0.34, 0.27, 0.20], colorB: [0.26, 0.20, 0.15] },
      // 무너진 석재 조각 (자갈 효율 열)
      { id: 'stone', colorA: [0.56, 0.54, 0.50], colorB: [0.43, 0.42, 0.39], flow: 0.4, talus: 0.03, effCol: 'gravel' },
      // 유물에 붙은 은·구리의 검은 부식 껍질 (녹 물성 색 덮어쓰기)
      { id: 'rust', colorA: [0.20, 0.20, 0.21], colorB: [0.31, 0.29, 0.26] },
    ],
    layers: { skin: { mat: 1, t: 0.10 }, pebble: { mat: 2, thr: 0.82 }, crust: { mat: 3, t: 0.04 } },
    dust: [0.86, 0.84, 0.80], table: { type: 2, a: [0.30, 0.29, 0.28], b: [0.22, 0.21, 0.21] },   // 전용 바닥 그림 dig_<id>.webp (2026-12-03 3D 아트부)
  },
};

// 화면에 보이는 글자(name·desc·artName·artDesc·pieceNames)는 js/lang/*.js 사전에서 읽는다 (언어가 바뀌면 값도 바뀐다).
// pieceNames: 높이맵 덩어리 순서(위에서부터 처음 만나는 순)와 맞춘 유물별 이름 = kit.<id>.piece.<0..>
for (const id of Object.keys(KITS)) {
  Object.defineProperties(KITS[id], {
    name: { enumerable: true, get: () => t(`kit.${id}.name`) },
    desc: { enumerable: true, get: () => t(`kit.${id}.desc`) },
    // 유물 이름은 한 곳(kit.<id>.piece.<n>)에서만 (QA N-08: 결과 창 "사금" / 도감 "사금 덩어리"): 결과·홈 그림 이름은 유물 이름을 겹치지 않게 이어 쓴다
    artName: { enumerable: true, get: () => { const a = []; for (let n = 0; has(`kit.${id}.piece.${n}`); n++) { const s = t(`kit.${id}.piece.${n}`); if (!a.includes(s)) a.push(s); } return a.length ? a.join(' / ') : t(`kit.${id}.art`); } },
    artDesc: { enumerable: true, get: () => t(`kit.${id}.artDesc`) },
    pieceNames: { enumerable: true, get: () => { const a = []; for (let n = 0; has(`kit.${id}.piece.${n}`); n++) a.push(t(`kit.${id}.piece.${n}`)); return a; } },
  });
}

// 유물 손상 민감도 (2026-12-01 사용자 지시: "난이도 높은 거는 민감하게 손상"). 난이도별 기본 배율 — 여기 한 곳에서 조정한다.
// 키트 정의의 선택 필드 dmgScale(배율을 직접 지정), fragile(유물 종류별 약함 계수, 기본 1)로 덮어쓸 수 있다.
// 2026-12-01 QA D-01·D-02: 3단계 1.8 에서는 무료 도구로 완주가 안 돼 1.4 로 완화 (민감도 순서는 유지)
/** 드러난 유물 표면의 물 흡수율 (도자기·금속·보석·금은 물을 먹지 않고, 화석·뼈는 약간). field.js 물막 흐름·render.js 젖음 어둡기에 쓴다 */
export const RELIC_ABSORB = { ammonite: 0.3, goldbar: 0, joseon: 0, scarab: 0, treasure: 0, dino: 0.35, gems: 0, bronze: 0.08,
  egypt_treasure: 0.05, maitreya: 0.08, chalice: 0 };   // 준비 중 3종: 기획 themes_20kits.md 9절 제안 가정값 (egypt_treasure 는 옛 tutankhamun 값)
export const relicAbsorbOf = (kit) => (kit && RELIC_ABSORB[kit.id] !== undefined ? RELIC_ABSORB[kit.id] : 0.2);
// 2026-12-03 사용자 결정: 난이도는 '보존 게이지가 몇 % 밑으로 가면 깨지나'로 가른다 (아래 BREAK_AT). 그래서 난이도별 손상 배율(전 1.0/1.2/1.4)은 1 로 통일 — 둘을 겹치면 3단계가 QA D-01 때(1.8)만큼 어려워진다.
export const DMG_SCALE = { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1 };
export function dmgScaleOf(kit) { return (kit.dmgScale ?? DMG_SCALE[kit.difficulty] ?? 1) * (kit.fragile ?? 1); }
/** 난이도별 깨짐 기준: 보존 게이지가 이 값 밑으로 내려가면 유물이 깨진다 (난이도 1~5 = 40·50·60·70·80%). 키트 정의의 breakAt 으로 덮어쓸 수 있다 */
export const BREAK_AT = { 1: 0.40, 2: 0.50, 3: 0.60, 4: 0.70, 5: 0.80 };
export function breakAtOf(kit) { return kit.breakAt ?? BREAK_AT[kit.difficulty] ?? 0.5; }

export const KIT_ORDER = ['ammonite', 'goldbar', 'joseon', 'scarab', 'treasure', 'dino', 'gems', 'bronze'];
// 준비 중 키트: 홈 화면 끝에 회색 '준비 중' 카드로만 보인다 (사용자 지시 2026-12-03 "설명만 준비중으로 적어두고 회색으로, 이미지는 넣어서 기대감을"). 누를 수 없고 도감·상점·랭킹에는 없다
export const KIT_SOON = ['egypt_treasure', 'maitreya', 'chalice'];
// 자리 카드: 아직 내용이 없는 예정 키트. 홈 난이도 탭마다 5장을 채우려고 넣는다 (사용자 지시 2026-12-03: 보통에 정글 유물·맘모스 뼈, 어려움에 고대 해양생물·고대 빙하. 그림은 노끈으로 묶은 천, 제목만, 아래에 '준비 중').
// KITS 에 없으므로 발굴·도감·상점·랭킹 어디에도 나오지 않는다. level = easy|normal|hard
export const KIT_PLACEHOLDERS = [
  { id: 'jungle_relic', level: 'normal' },
  { id: 'mammoth', level: 'normal' },
  { id: 'sea_ancient', level: 'hard' },
  { id: 'glacier', level: 'hard' },
];
// 홈 테마 메뉴 (docs/planning/themes_20kits.md 1.1 · STATUS 4-2): 탭 순서. 키트의 theme 필드가 이 중 하나. 홈 카드에 data-theme 로 실린다
export const KIT_THEMES = ['fossil', 'gold', 'east', 'egypt', 'sacred'];

export function kitThumb(kit) { return `assets/kits/${kit.art}_color.webp`; }

// .webp 를 못 읽으면 같은 이름의 .png 로 다시 시도한다
function loadImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => {
      if (!/\.webp$/.test(src)) { resolve(null); return; }
      const p = new Image(); p.onload = () => resolve(p); p.onerror = () => resolve(null); p.src = src.replace(/\.webp$/, '.png');
    };
    img.src = src;
  });
}

function readGray(img, n) {
  const c = document.createElement('canvas');
  c.width = n; c.height = n;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, n, n);
  const d = ctx.getImageData(0, 0, n, n).data;
  const out = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) out[i] = d[i * 4] / 255;
  return out;
}

function blur3(a, n) {
  const out = new Float32Array(a.length);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let s = 0, w = 0;
      for (let oy = -1; oy <= 1; oy++) {
        const yy = y + oy; if (yy < 0 || yy >= n) continue;
        for (let ox = -1; ox <= 1; ox++) {
          const xx = x + ox; if (xx < 0 || xx >= n) continue;
          const k = (ox === 0 ? 2 : 1) * (oy === 0 ? 2 : 1);
          s += a[yy * n + xx] * k; w += k;
        }
      }
      out[y * n + x] = s / w;
    }
  }
  return out;
}

// 에셋이 아직 없을 때 쓰는 임시 유물 (금색 타원 돔)
function placeholderArt() {
  const c = document.createElement('canvas'); c.width = c.height = 512;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(215, 215, 20, 256, 256, 170);
  grad.addColorStop(0, '#fff3b0'); grad.addColorStop(0.5, '#d9a520'); grad.addColorStop(1, '#7a5208');
  g.fillStyle = grad; g.beginPath(); g.ellipse(256, 256, 150, 110, 0, 0, Math.PI * 2); g.fill();
  const h = document.createElement('canvas'); h.width = h.height = 512;
  const hg = h.getContext('2d');
  hg.fillStyle = '#000'; hg.fillRect(0, 0, 512, 512);
  const g2 = hg.createRadialGradient(256, 256, 0, 256, 256, 150);
  g2.addColorStop(0, '#707070'); g2.addColorStop(1, '#202020');
  hg.fillStyle = g2; hg.beginPath(); hg.ellipse(256, 256, 150, 110, 0, 0, Math.PI * 2); hg.fill();
  return { color: c, height: h };
}

function sdRoundRect(x, y, hw, hh, r) {
  const qx = Math.abs(x) - hw + r, qy = Math.abs(y) - hh + r;
  const ox = Math.max(qx, 0), oy = Math.max(qy, 0);
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(ox, oy) - r;
}

/** 키트의 초기 상태를 만든다: 블록 높이 H0, 유물 높이 A, 유물 마스크, 자갈 마스크 P, 유물 컬러 이미지 */
export async function buildKit(kit, seed = 1) {
  const base = 'assets/kits/';
  const [artColor, artHeight, moldImg] = await Promise.all([
    loadImage(`${base}${kit.art}_color.webp`),
    loadImage(`${base}${kit.art}_height.png`),
    kit.block.type === 'mold' ? loadImage(`${base}${kit.block.src}.png`) : Promise.resolve(null),
  ]);
  let color = artColor, heightImg = artHeight, placeholder = false;
  if (!color || !heightImg) { const p = placeholderArt(); color = p.color; heightImg = p.height; placeholder = true; }

  // 유물 높이
  let A = blur3(readGray(heightImg, N), N);
  const mask = new Uint8Array(N * N);
  for (let i = 0; i < N * N; i++) {
    if (A[i] > 0.014) mask[i] = 1; else A[i] = 0;
  }

  // 블록
  const H0 = new Float32Array(N * N);
  const b = kit.block;
  const mold = moldImg ? blur3(readGray(moldImg, N), N) : null;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const i = y * N + x;
      const wx = (x + 0.5) / N * 2 - 1, wy = (y + 0.5) / N * 2 - 1;
      const n1 = fbm(wx * 3.1 + 7, wy * 3.1 + 3, 4, seed);
      const n2 = fbm(wx * 14 + 1, wy * 14 + 9, 3, seed + 5);
      let h = 0;
      if (b.type === 'mold') {
        if (mold) { h = mold[i]; if (h > 0.03) h += (n2 - 0.5) * 0.012; else h = 0; }
        else { const d = sdRoundRect(wx, wy, 0.75, 0.55, 0.2); h = d < 0 ? 0.75 * (1 - Math.pow(1 - Math.min(1, -d / 0.08), 3)) : 0; }
      } else if (b.type === 'tray') {
        // 상자 전체를 채운 흙. 가장자리로 갈수록 살짝 낮다.
        const edge = Math.min(1 - Math.abs(wx), 1 - Math.abs(wy));
        h = b.top + (n1 - 0.5) * b.bump * 2 + (n2 - 0.5) * 0.03 - Math.max(0, 0.12 - edge) * 0.5;
      } else {
        const wob = (b.wobble || 0.012) * (fbm(wx * 2.2 + 30, wy * 2.2 + 11, 3, seed + 9) - 0.5) * 2;
        const d = sdRoundRect(wx, wy, b.w / 2, b.h / 2, b.r) + wob;
        if (d < 0) {
          const t = Math.min(1, -d / 0.07);
          h = (b.top + (n1 - 0.5) * b.bump * 2 + (n2 - 0.5) * b.bump * 0.4) * (1 - Math.pow(1 - t, 3));
        }
      }
      H0[i] = Math.max(0, h);
    }
  }
  // 유물을 블록 속에 띄운다: 가장 얕은 곳의 덮개 두께가 cover 가 되도록 들어 올린다.
  // float 'piece' 면 떨어져 있는 조각마다 따로 (납작한 동전도 바닥에 깔리지 않게)
  const cover = kit.cover ?? 0.14;
  const comp = new Int32Array(N * N);
  const stack = [];
  let nc = 0;
  for (let s = 0; s < N * N; s++) {
    if (!mask[s] || comp[s]) continue;
    const id = ++nc;
    if (comp[s] === 0) { comp[s] = id; stack.push(s); }
    while (stack.length) {
      const i = stack.pop(), x = i % N, y = (i / N) | 0;
      if (x > 0 && mask[i - 1] && !comp[i - 1]) { comp[i - 1] = id; stack.push(i - 1); }
      if (x < N - 1 && mask[i + 1] && !comp[i + 1]) { comp[i + 1] = id; stack.push(i + 1); }
      if (y > 0 && mask[i - N] && !comp[i - N]) { comp[i - N] = id; stack.push(i - N); }
      if (y < N - 1 && mask[i + N] && !comp[i + N]) { comp[i + N] = id; stack.push(i + N); }
    }
  }
  const nComp = nc;
  const gap = new Float32Array(nComp + 1).fill(9);
  const area = new Int32Array(nComp + 1);
  for (let i = 0; i < N * N; i++) if (mask[i]) { gap[comp[i]] = Math.min(gap[comp[i]], H0[i] - A[i]); area[comp[i]]++; }
  if (kit.float !== 'piece') { let g = 9; for (let c = 1; c <= nComp; c++) g = Math.min(g, gap[c]); gap.fill(g); }
  // 떨어져 있는 덩어리 하나가 유물 하나. 아주 작은 조각(80칸 미만)은 세지 않는다
  const pieceId = new Int16Array(nComp + 1).fill(-1);
  let nPieces = 0;
  for (let c = 1; c <= nComp; c++) if (area[c] >= 80) pieceId[c] = nPieces++;
  const piece = new Int16Array(N * N).fill(-1);
  for (let i = 0; i < N * N; i++) if (mask[i]) piece[i] = pieceId[comp[i]];
  for (let i = 0; i < N * N; i++) {
    if (!mask[i]) continue;
    A[i] += Math.max(0, gap[comp[i]] - cover);
    H0[i] = Math.max(H0[i], A[i] + 0.05);
  }

  // 자갈 마스크
  const P = new Float32Array(N * N);
  if (kit.layers.pebble) {
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      P[y * N + x] = valueNoise(x / 9.5 + 40, y / 9.5 + 17, seed + 21) * 0.75 + valueNoise(x / 4 + 3, y / 4 + 8, seed + 22) * 0.25;
    }
    // 자갈은 표면 위로 살짝 솟아 있다
    const thr = kit.layers.pebble.thr;
    for (let i = 0; i < N * N; i++) {
      if (H0[i] > 0.05 && P[i] > thr - 0.03) {
        const t = Math.min(1, (P[i] - (thr - 0.03)) / 0.1);
        H0[i] += t * t * (3 - 2 * t) * 0.03;
      }
    }
  }
  const pieceBox = Array.from({ length: nPieces }, () => ({ x0: N, y0: N, x1: 0, y1: 0 }));
  for (let i = 0; i < N * N; i++) {
    const p = piece[i]; if (p < 0) continue;
    const x = i % N, y = (i / N) | 0, b = pieceBox[p];
    if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x; if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y;
  }
  return { H0, A, mask, P, color, placeholder, piece, nPieces, pieceBox };
}
