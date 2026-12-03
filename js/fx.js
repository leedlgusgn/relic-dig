// 2D 오버레이: 파편·가루·물방울·바람 파티클과 도구 스프라이트.
//
// 좌표계: 모든 파티클(날아가는 조각, 얹힌 조각, 바닥에 멈춘 조각, 먼지 자국, 물방울, 고리)은
// **판 좌표(판px)** 로 저장한다. 판 한 변 = V(512) 판px, 원점 = 발굴판 왼쪽 위.
// 그릴 때마다 지금의 보기 변환(rect = 확대·이동)을 캔버스 변환으로 건다 → 확대·축소·이동·창 크기 변경에도 판에 붙어 있다.
// 바깥(game.js)에서 주고받는 좌표·크기는 스테이지 CSS px 이고, 들어오는 자리에서 판px 로 바꾼다.
// 도구 스프라이트·물줄기는 포인터에 붙은 것이라 스테이지 px 그대로 그린다.

const TAU = Math.PI * 2;
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const c255 = (v) => Math.round(clamp(v, 0, 1) * 255);
const css = (c, k = 1) => `rgb(${c255(c[0] * k)},${c255(c[1] * k)},${c255(c[2] * k)})`;
const mixc = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const mul = (c, k) => [c[0] * k, c[1] * k, c[2] * k];
const mul3 = (c, m) => [c[0] * m[0], c[1] * m[1], c[2] * m[2]];
const sat = (c, k) => { const l = (c[0] + c[1] + c[2]) / 3; return [l + (c[0] - l) * k, l + (c[1] - l) * k, l + (c[2] - l) * k]; };

export const V = 512;            // 판 한 변의 길이 (판px)
const GRID = 384;                // 굴착 격자 (kits.js N)
const HN_CELLS = 115.2;          // 높이 1 hN = 격자 115.2칸 (materials.js 머리말)
const SKIRT = 0.055;             // render.js SKIRT: 높이 1 hN 당 화면 아래로 보이는 블록 옆면 길이 (판 비율)
const GRAV = 1500;               // 판px/s²
const LX = -0.6757, LY = -0.7372;   // 빛이 오는 수평 방향 (render.js LD)

const MAX_PARTICLES = 420;
const MAX_ONBLOCK = 110;         // 블록 위에 얹혀 있는 조각 (rest)
const CAP = { big: 40, small: 110, grain: 120, stain: 40 };   // 바닥에 멈춘 것의 종류별 상한
const WHITE = [1, 0.99, 0.96];

// ── 조각 그림 (2026-12-02 2차): 납작한 다각형 칠하기를 버리고, 조각마다 작은 높이장을 만들어
//    판 셰이더(render.js)와 같은 빛·색 공식으로 픽셀 단위 음영을 굽는다 → 면이 꺾이는 곳은 법선으로 꺾여 보이고,
//    외곽은 1px 안티앨리어싱 + 물성별 거친 가장자리, 그림자는 따로 흐린 흙색 접촉 그림자.
const SPR_RES = 3.2;             // 조각 그림 해상도: 판px 1 당 그림 px (확대 300% 안팎까지 또렷)
const SPR_MAXPX = 76;            // 조각 그림 한 변 상한
const L3 = [-0.5345, -0.5831, 0.6122];               // render.js L
const HV = (() => { const v = [L3[0], L3[1], L3[2] + 1], l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; })();
const KEYC = [1.09, 0.97, 0.80], AMBC = [0.95, 0.95, 1.04], FILLC = [1.0, 0.84, 0.64];
const SHADOW_RGB = [46, 31, 22];  // 접촉 그림자: 보라가 아니라 짙은 흙색
/** render.js lamp() 근사: 왼쪽 위 등불 쪽은 따뜻하고 밝고, 멀수록 차고 어둡다 (조각 색이 그 자리의 판 색과 어울리게). u,v = 판 비율 */
function lampAt(u, v) {
  const tu = 0.5 + (u - 0.5) * 0.72, tv = 0.5 + (v - 0.5) * 0.72;   // 판 → 바닥 그림 좌표 (대략)
  const d = Math.hypot((tu - 0.04) * 1.4, tv - 0.03);
  const t = clamp((d - 0.1) / 1.05, 0, 1), k = t * t * (3 - 2 * t);
  return [1.15 + (0.80 - 1.15) * k, 1.04 + (0.79 - 1.04) * k, 0.88 + (0.93 - 0.88) * k];
}

/**
 * 물성별 조각 규칙.
 * kind: chip(각진 파편: 석고·암석) · grit(사암: 모서리가 닳은 거친 알 덩이) · clod(마른 흙덩이) · pebble(둥근 자갈) · flake(얇은 박편: 녹·도색·금속) · mud(젖은 진흙 덩이)
 * n 조각 수, g 알갱이 수 (amount 1 기준) · a 크기 분포 지수(작을수록 큰 조각이 많다) · fmin..fmax 크기(기준 크기 대비) · sz 기준 크기 배수
 * nv 꼭짓점 수 · asp 납작한 정도 · rad 반지름 흔들림 · notch 오목 꼭짓점 확률 · spike 뾰족한 끝
 * th 두께(반지름 대비) · bev 모서리 경사 폭 · nf 깨진 면 수 · tilt 깨진 면 기울기 · rough/rq 표면 요철 세기/주파수 · edge/eq 가장자리 거칠기/주파수
 * speck 알갱이 얼룩 · lump 덩이 굴곡 · curl 말림 · gloss 광택(금속) · sheen 젖은 윤기
 * v/vz 튀는 속도 · gv 알갱이 속도 · rest 되튐 · keep 닿을 때 남는 수평 속도 · fr 마찰 · mu 얹혀 있을 수 있는 경사 · spin 회전
 * skin 겉면(원래 표면) 쪽 면이 위를 보는 확률 · inner 깨진 속면 색 · back 뒤집힌 면 색 · crumble 떨어지며 부서질 확률 · sticky 튀지 않고 붙는다 · dust 먼지
 */
const PLASTER = { kind: 'chip', n: 14, g: 10, a: 1.5, fmin: 0.12, fmax: 0.5, sz: 0.85, nv: [5, 7], asp: [0.55, 1], rad: [0.66, 1], notch: 0.3, th: [0.2, 0.36], bev: 0.2, nf: [2, 3], tilt: 0.5, rough: 0.025, rq: 7, edge: 0.06, eq: 5, speck: 0.05, v: 62, vz: 165, gv: 60, rest: 0.28, keep: 0.4, fr: 1400, mu: 0.6, spin: 5, skin: 0.25, dust: 1, inner: (c) => mixc(c, WHITE, 0.4) };
const RUST = { kind: 'flake', n: 7, g: 8, a: 2.0, fmin: 0.2, fmax: 0.6, sz: 0.72, nv: [5, 7], asp: [0.5, 0.9], rad: [0.6, 1], notch: 0.35, th: [0.05, 0.09], bev: 0.12, curl: 0.18, rough: 0.05, rq: 9, edge: 0.12, eq: 6, speck: 0.1, flip: 1, v: 48, vz: 140, gv: 60, rest: 0.1, keep: 0.35, fr: 1600, mu: 0.9, spin: 4, skin: 1, dust: 0.5, back: (c) => mixc(c, [0.36, 0.25, 0.17], 0.7) };
const MUD = { kind: 'mud', n: 4, g: 0, a: 1.4, fmin: 0.22, fmax: 0.55, sz: 0.42, nv: [9, 9], asp: [0.55, 0.9], rad: [0.8, 1], th: [0.08, 0.15], lump: 0.55, edge: 0.3, eq: 3.2, rough: 0.03, rq: 11, speck: 0.08, sheen: 0.22, v: 30, vz: 75, rest: 0, keep: 0, fr: 9000, mu: 3, spin: 1, skin: 1, sticky: 1, tone: (c) => sat(mul(c, 1.08), 1.35) };
const PROFILES = {
  plaster: PLASTER,
  softplaster: { ...PLASTER, n: 8, g: 13, a: 1.8, fmax: 0.52, bev: 0.26, rest: 0.2, v: 55, edge: 0.09, inner: (c) => mixc(c, WHITE, 0.45) },
  // 덜 젖은(축축한) 석고: 모서리가 무르게 뭉개진 조각, 가루가 거의 없다
  dampplaster: { ...PLASTER, n: 7, g: 3, a: 1.6, fmax: 0.45, sz: 0.62, bev: 0.42, nf: [1, 2], tilt: 0.3, edge: 0.13, eq: 4, rough: 0.03, rest: 0.08, keep: 0.2, v: 42, vz: 110, fr: 2600, spin: 2, dust: 0, sheen: 0.18 },
  // 흠뻑 젖은 석고: 뭉개진 반죽 덩이
  paste: { ...MUD, n: 5, sz: 0.45, th: [0.1, 0.18], lump: 0.5, edge: 0.26, sheen: 0.22, tone: (c) => sat(c, 1.15) },
  sandstone: { kind: 'grit', n: 6, g: 26, a: 1.9, fmin: 0.11, fmax: 0.45, sz: 0.72, nv: [6, 8], asp: [0.7, 1], rad: [0.75, 1], th: [0.4, 0.6], bev: 0.4, nf: [1, 2], tilt: 0.35, rough: 0.07, rq: 11, edge: 0.1, eq: 7, speck: 0.16, v: 70, vz: 150, gv: 75, rest: 0.25, keep: 0.5, fr: 700, mu: 0.4, spin: 6, skin: 0.35, dust: 0.6, inner: (c) => sat(mul(c, 1.04), 0.92), tone: (c) => sat(c, 0.85) },
  stone: { kind: 'chip', n: 8, g: 7, a: 1.4, fmin: 0.12, fmax: 0.7, sz: 0.72, nv: [4, 6], asp: [0.32, 0.6], rad: [0.62, 1], spike: 1, th: [0.16, 0.3], bev: 0.12, nf: [2, 3], tilt: 0.7, rough: 0.012, rq: 6, edge: 0.03, eq: 6, speck: 0.04, gloss: 0.12, v: 90, vz: 190, gv: 90, rest: 0.42, keep: 0.55, fr: 1200, mu: 0.6, spin: 9, skin: 0.25, dust: 0.2, inner: (c) => mul(sat(c, 0.85), 1.25) },
  pebble: { kind: 'pebble', n: 5, g: 4, a: 1.6, fmin: 0.2, fmax: 0.6, sz: 0.75, nv: [9, 9], asp: [0.7, 1], rad: [0.85, 1], th: [0.4, 0.62], lump: 0.3, rough: 0.03, rq: 7, edge: 0.07, eq: 3.5, speck: 0.16, v: 70, vz: 140, gv: 70, rest: 0.38, keep: 0.65, fr: 420, mu: 0.25, spin: 6, skin: 1, dust: 0.1 },
  soil: { kind: 'clod', n: 6, g: 18, a: 1.7, fmin: 0.13, fmax: 0.55, sz: 0.7, nv: [9, 9], asp: [0.7, 1], rad: [0.7, 1], th: [0.4, 0.62], lump: 0.32, rough: 0.07, rq: 10, edge: 0.2, eq: 4.5, speck: 0.14, v: 50, vz: 115, gv: 60, rest: 0.08, keep: 0.3, fr: 1600, mu: 0.8, spin: 4, skin: 0.5, dust: 0.5, crumble: 0.6, inner: (c) => mul(c, 0.88) },
  clay: { ...MUD, n: 5, sz: 0.45, th: [0.12, 0.2], lump: 0.45, edge: 0.22, sheen: 0.2, v: 36, vz: 90, tone: null },
  mud: MUD,
  // 젖은 모래: 뭉친 모래 덩이가 떨어지며 부서진다 (윤기는 거의 없고 알갱이가 보인다)
  wetsand: { ...MUD, kind: 'clod', g: 6, gv: 35, th: [0.3, 0.5], lump: 0.2, rough: 0.06, rq: 12, edge: 0.16, eq: 5, speck: 0.16, sheen: 0.12, crumble: 0.85, rest: 0.02, tone: null },
  rust: RUST,
  paint: { ...RUST, g: 2, rough: 0.01, edge: 0.06, speck: 0.02, curl: 0.25, gloss: 0.55, dust: 0.05, back: () => [0.93, 0.92, 0.88] },
  // 금속 껍질: 찢긴 얇은 판. 각진 윤곽 + 한 줄로 꺾인 두 면(crease) → 한쪽 면은 빛을 받아 밝고 다른 면은 어둡다. 뒷면은 짙은 금색
  metal: { kind: 'flake', n: 9, g: 0, a: 1.9, fmin: 0.16, fmax: 0.7, sz: 0.74, nv: [4, 6], asp: [0.3, 0.75], rad: [0.62, 1], notch: 0.3, th: [0.035, 0.055], bev: 0.06, curl: 0.22, crease: 0.42, rough: 0.003, rq: 5, edge: 0.015, eq: 5, speck: 0, gloss: 1, flip: 1, v: 75, vz: 150, rest: 0.3, keep: 0.45, fr: 1300, mu: 0.7, spin: 8, skin: 1, back: (c) => sat(mul(c, 0.55), 1.1) },
  grain: { n: 0, g: 22, gv: 65, rest: 0.18, keep: 0.45, fr: 1400, mu: 0.7, dust: 0.3 },
  // 긁힘(반응 Z) 전용: 덩어리 없이 고운 가루가 도구 끝에서 조금 일어 바로 옆에 내려앉는다
  scratch: { n: 0, g: 9, gv: 22, gs: [0.4, 0.85], rest: 0.05, keep: 0.25, fr: 2000, mu: 0.8, dust: 0.5, fine: 1 },
};

for (const [k, v] of Object.entries(PROFILES)) if (!v.name) v.name = k;

function profileOf(mat, wet) {
  const k = mat.debris, id = mat.id;
  if (mat.scratch) return PROFILES.scratch;
  if (k === 'grain') return PROFILES.grain;
  if (k === 'clump') {
    if (mat.gloss >= 0.5) return id === 'sand' ? PROFILES.wetsand : PROFILES.mud;   // game.clumpMat: 젖어 뭉친 덩이
    if (id === 'clay') return PROFILES.clay;
    return wet > 0.45 ? PROFILES.mud : PROFILES.soil;
  }
  if (k === 'flake') return id === 'metal' ? PROFILES.metal : mat.gloss > 0.5 ? PROFILES.paint : PROFILES.rust;
  if (mat.effCol === 'gravel') return PROFILES.pebble;
  if (id === 'plaster' || id === 'softplaster') return wet > 0.45 ? PROFILES.paste : wet > 0.15 ? PROFILES.dampplaster : PROFILES[id];
  if (id === 'sandstone') return PROFILES.sandstone;
  if (k === 'chunk') return id === 'stone' ? PROFILES.pebble : PROFILES.plaster;
  if (id === 'stone') return PROFILES.stone;
  return PROFILES[id] || PROFILES.plaster;
}

// 타격 세기·도구별 분포: n 조각 수, g 알갱이 수, a 분포 지수 배수, f 최대 크기 배수, v 수평 속도, vz 튀는 높이
const IMPACTS = {
  hammer: { n: 1.2, g: 1.2, a: 0.8, f: 1.2, v: 1.1, vz: 1.05 },
  chisel: { n: 1, g: 1, a: 1, f: 1, v: 1, vz: 1 },
  pluck: { n: 0.8, g: 0.5, a: 1, f: 1, v: 0.5, vz: 0.6 },
  scrape: { n: 0.5, g: 0.7, a: 1.9, f: 0.45, v: 0.4, vz: 0.45 },
  crumb: { n: 0.5, g: 0.8, a: 1.9, f: 0.5, v: 0.45, vz: 0.55 },
};

// ── 값 노이즈 (조각 그림용, 정수 해시) ──
function h2(x, y, s) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(s | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function vnz(x, y, s) {
  const xi = Math.floor(x), yi = Math.floor(y);
  let fx = x - xi, fy = y - yi; fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
  const a = h2(xi, yi, s), b = h2(xi + 1, yi, s), c = h2(xi, yi + 1, s), d = h2(xi + 1, yi + 1, s);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

/** 조각 하나의 윤곽·면 정보 (단위 반지름). 각진 것은 다각형, 둥근 것은 반지름 고조파 */
function makeShape(P) {
  const seed = (Math.random() * 1e9) | 0;
  const asp = rand(P.asp[0], P.asp[1]);
  const sh = { seed, asp, poly: null, harm: null, planes: null, axis: rand(0, TAU), cOff: rand(-0.35, 0.35) };
  const angular = P.kind === 'chip' || P.kind === 'grit' || P.kind === 'flake';
  if (angular) {
    const nv = P.nv[0] + (Math.random() * (P.nv[1] - P.nv[0] + 1) | 0);
    const off = rand(0, TAU), jit = 0.38;
    const notch = Math.random() < (P.notch || 0) ? 1 + (Math.random() * (nv - 1) | 0) : -1;
    const pts = new Float32Array(nv * 2);
    for (let k = 0; k < nv; k++) {
      const an = off + (k + (k === 0 && P.spike ? 0 : rand(-jit, jit))) / nv * TAU;
      let rr = rand(P.rad[0], P.rad[1]);
      if (P.spike && k === 0) rr = rand(1.15, 1.4);
      if (k === notch) rr *= 0.6;
      pts[k * 2] = Math.cos(an) * rr; pts[k * 2 + 1] = Math.sin(an) * rr * asp;
    }
    sh.poly = pts;
  } else {
    // 둥근 덩이: 1 + Σ a_k cos(kθ + φ) — 낮은 고조파가 덩이의 울퉁불퉁함
    const hm = [];
    const lump = (P.lump || 0.1);
    for (let k = 2; k <= 5; k++) hm.push(k, rand(0, lump) / (k * 0.6), rand(0, TAU));
    sh.harm = hm;
  }
  if (P.nf) {
    // 깨진 면: 기울어진 평면 몇 장의 최솟값 → 면이 만나는 곳에 날이 선 모서리
    const nf = P.nf[0] + (Math.random() * (P.nf[1] - P.nf[0] + 1) | 0), pl = [];
    for (let j = 0; j < nf; j++) { const an = rand(0, TAU), t = (P.tilt || 0.4) * rand(0.4, 1); pl.push(Math.cos(an) * t, Math.sin(an) * t, rand(0, 0.22)); }
    sh.planes = pl;
  }
  return sh;
}

/** 단위 좌표 (x, y) 에서 윤곽까지의 부호 거리 (안쪽 음수) */
function shapeSD(sh, x, y) {
  const pts = sh.poly;
  if (pts) {
    let d = 1e9, inside = false;
    const n = pts.length;
    for (let k = 0, j = n - 2; k < n; j = k, k += 2) {
      const ax = pts[j], ay = pts[j + 1], bx = pts[k], by = pts[k + 1];
      const ex = bx - ax, ey = by - ay, wx = x - ax, wy = y - ay;
      const t = clamp((wx * ex + wy * ey) / (ex * ex + ey * ey || 1), 0, 1);
      const qx = wx - ex * t, qy = wy - ey * t, dd = qx * qx + qy * qy;
      if (dd < d) d = dd;
      if ((ay > y) !== (by > y) && x < ax + (y - ay) / (by - ay) * ex) inside = !inside;
    }
    d = Math.sqrt(d);
    return inside ? -d : d;
  }
  const yy = y / sh.asp, th = Math.atan2(yy, x), hm = sh.harm;
  let r = 0.86;
  for (let k = 0; k < hm.length; k += 3) r += hm[k + 1] * Math.cos(hm[k] * th + hm[k + 2]);
  return (Math.hypot(x, yy) - r) * Math.min(1, sh.asp + 0.25);
}

/**
 * 조각 그림을 굽는다. s = 반지름(판px), rot = 그림에 구워 넣을 회전, col = {skin, inner} 기본색, wet 0..1
 * 반환 {c 몸통 캔버스, b 뒷면(박편), sc 그림자, w, h, cx, cy, ppu(그림px/판px), sx, sy 그림자 어긋남(판px), sa 그림자 진하기}
 */
function bakePiece(P, sh, s, rot, col, wet, back, LAMPW) {
  const ext = 1.32;
  let res = SPR_RES;
  const rb0 = Math.max(1, Math.round(s * res * 0.16));
  if ((s * ext * res + rb0 * 2 + 2) * 2 > SPR_MAXPX) res = Math.max(1.2, (SPR_MAXPX / 2 - rb0 * 2 - 2) / (s * ext));
  const ppu = res;                      // 그림 px / 판 px
  const pr = s * res;                   // 단위 반지름 = 그림 px
  const rb = Math.max(1, Math.round(pr * 0.16));
  const half = Math.ceil(s * ext * res) + rb * 2 + 2;
  const W = half * 2, H = W;
  const hgt = new Float32Array(W * H), al = new Float32Array(W * H), sd = new Float32Array(W * H), face = new Uint8Array(W * H);
  const cr = Math.cos(-rot), sr = Math.sin(-rot);
  const kind = P.kind, th = rand(P.th[0], P.th[1]);
  const seed = sh.seed, eq = P.eq || 4, edge = P.edge || 0, rq = P.rq || 6, rough = P.rough || 0;
  const ax = Math.cos(sh.axis), ay = Math.sin(sh.axis), pl = sh.planes;
  for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
    const X = (px + 0.5 - half) / pr, Y = (py + 0.5 - half) / pr;
    const x = X * cr - Y * sr, y = X * sr + Y * cr;     // 조각 자기 좌표
    let d = shapeSD(sh, x, y);
    if (edge) d += (vnz(x * eq + 7.1, y * eq + 3.3, seed) - 0.5) * edge + (vnz(x * eq * 2.7, y * eq * 2.7, seed + 9) - 0.5) * edge * 0.45;
    const i = py * W + px;
    sd[i] = d;
    al[i] = clamp(0.5 - d * pr, 0, 1);
    if (d >= 0.02) continue;
    const q = Math.max(0, -d);
    let h;
    if (kind === 'chip' || kind === 'grit') {
      const bev = P.bev || 0.2;
      let top = 1e9, fi = 0;
      if (pl) for (let j = 0; j < pl.length; j += 3) { const v = pl[j] * x + pl[j + 1] * y + pl[j + 2]; if (v < top) { top = v; fi = j / 3; } }
      else top = 0;
      const eb = kind === 'grit' ? Math.sin(Math.min(1, q / bev) * Math.PI * 0.5) : Math.min(1, q / bev);
      h = Math.min(th * eb, th * (1 + top));
      face[i] = q < bev * 0.7 ? 7 : fi;
    } else if (kind === 'flake') {
      const u = x * ax + y * ay;
      h = th * Math.min(1, q / (P.bev || 0.1)) + (P.curl || 0) * u * u * 0.35;
      if (P.crease) { const v = -x * ay + y * ax + sh.cOff; h += P.crease * (v > 0 ? v : -v * 0.45); }   // 접혀 꺾인 금속판: 두 면의 기울기가 달라 명암이 갈린다
    } else if (kind === 'mud') {
      const t = Math.min(1, q / 0.55);
      h = th * t * t * (3 - 2 * t) * (1 + (vnz(x * 2.2, y * 2.2, seed + 3) - 0.5) * (P.lump || 0.3) * 1.6);
    } else {
      // clod / pebble: 둥근 덩이
      const t = Math.min(1, q / (kind === 'pebble' ? 0.75 : 0.5));
      h = th * Math.sqrt(t * (2 - t)) * (1 + (vnz(x * 2.6, y * 2.6, seed + 3) - 0.5) * (P.lump || 0.2) * 1.4);
    }
    if (rough) h += (vnz(x * rq, y * rq, seed + 5) - 0.5) * rough + (vnz(x * rq * 2.3, y * rq * 2.3, seed + 6) - 0.5) * rough * 0.5;
    hgt[i] = Math.max(0, h);
  }
  // 몸통
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'), img = g.createImageData(W, H), D = img.data;
  const bimg = back ? g.createImageData(W, H) : null;
  const gloss = P.gloss || 0, sheen = (P.sheen || 0) + (P.sheen ? 0 : 0.4) * wet;
  const speck = P.speck || 0, skinTop = col.skinTop;
  const du = 1 / pr;
  for (let py = 1; py < H - 1; py++) for (let px = 1; px < W - 1; px++) {
    const i = py * W + px, a = al[i];
    if (a <= 0) continue;
    const hx = (hgt[i + 1] - hgt[i - 1]) / (2 * du), hy = (hgt[i + W] - hgt[i - W]) / (2 * du);
    let nx = -hx, ny = -hy, nz = 1; const nl = Math.hypot(nx, ny, nz); nx /= nl; ny /= nl; nz /= nl;
    const diff = Math.max(0, nx * L3[0] + ny * L3[1] + nz * L3[2]);
    const away = clamp(-(nx * LX + ny * LY), 0, 1) * 0.26;
    const q = Math.max(0, -sd[i]);
    const ao = 0.78 + 0.22 * Math.min(1, q / 0.22);         // 바닥에 닿는 가장자리는 조금 어둡다
    const fc = face[i];
    const base = (kind === 'chip' || kind === 'grit') ? (fc === 0 && skinTop ? col.skin : fc === 7 ? col.edge : col.inner) : col.skin;
    const n0 = speck ? 1 + (h2(px, py, seed) - 0.5) * speck * 2 + (vnz(px * 0.35, py * 0.35, seed + 2) - 0.5) * speck : 1;
    const ndh = Math.max(0, nx * HV[0] + ny * HV[1] + nz * HV[2]);
    let sp = 0;
    if (gloss > 0.2) sp = Math.pow(ndh, 40) * gloss * 0.9;
    if (sheen > 0.01) sp += Math.pow(ndh, 24) * sheen * 0.35 * (0.55 + 0.9 * vnz(px * 0.5, py * 0.5, seed + 4));   // 젖은 윤기: 굴곡을 따라 은은하게, 점이 아니라 결
    const o = i * 4;
    for (let ch = 0; ch < 3; ch++) {
      const sh2 = 0.46 * AMBC[ch] + 0.78 * diff * KEYC[ch] + FILLC[ch] * away;
      const tint = gloss > 0.5 ? base[ch] * 1.1 + 0.15 : 1;   // 금속 반사는 제 색
      D[o + ch] = c255((base[ch] * n0 * sh2 * ao + sp * KEYC[ch] * tint) * LAMPW[ch]);
      if (bimg) bimg.data[o + ch] = c255(back[ch] * n0 * sh2 * ao * LAMPW[ch]);
    }
    D[o + 3] = Math.round(a * 255);
    if (bimg) bimg.data[o + 3] = D[o + 3];
  }
  g.putImageData(img, 0, 0);
  let b = null;
  if (bimg) { b = document.createElement('canvas'); b.width = W; b.height = H; b.getContext('2d').putImageData(bimg, 0, 0); }
  // 그림자: 실루엣을 상자 흐림 두 번
  const tmp = new Float32Array(W * H), A2 = new Float32Array(W * H);
  boxBlur(al, tmp, A2, W, H, rb); boxBlur(A2, tmp, A2, W, H, rb);
  const sc = document.createElement('canvas'); sc.width = W; sc.height = H;
  const sg = sc.getContext('2d'), simg = sg.createImageData(W, H), SD = simg.data;
  for (let i = 0; i < W * H; i++) { const o = i * 4; SD[o] = SHADOW_RGB[0]; SD[o + 1] = SHADOW_RGB[1]; SD[o + 2] = SHADOW_RGB[2]; SD[o + 3] = Math.round(Math.min(1, A2[i] * 1.15) * 255); }
  sg.putImageData(simg, 0, 0);
  const thb = th * s;
  return { c, b, sc, w: W, h: H, cx: half, cy: half, ppu, sx: 0.3 + thb * 0.55, sy: 0.4 + thb * 0.5, sa: P.sticky ? 0.32 : 0.5 };
}

function boxBlur(src, tmp, dst, W, H, r) {
  const k = 1 / (2 * r + 1);
  for (let y = 0; y < H; y++) { let acc = 0; const row = y * W;
    for (let x = -r; x < W + r; x++) { const xa = x + r, xr = x - r - 1; if (xa >= 0 && xa < W) acc += src[row + xa]; if (xr >= 0 && xr < W) acc -= src[row + xr]; if (x >= 0 && x < W) tmp[row + x] = acc * k; } }
  for (let x = 0; x < W; x++) { let acc = 0;
    for (let y = -r; y < H + r; y++) { const ya = y + r, yr = y - r - 1; if (ya >= 0 && ya < H) acc += tmp[ya * W + x]; if (yr >= 0 && yr < H) acc -= tmp[yr * W + x]; if (y >= 0 && y < H) dst[y * W + x] = acc * k; } }
}

/** 알갱이 그림 (반지름 1 판px 기준, 그림자 포함). 색별로 몇 장씩 돌려 쓴다 */
const GRAIN_POOL = new Map();
function grainSprite(c, fine) {
  const key = (fine ? 'f' : 'g') + c.map((v) => Math.round(clamp(v, 0, 1) * 20)).join(',');
  let arr = GRAIN_POOL.get(key);
  if (!arr) { if (GRAIN_POOL.size > 160) GRAIN_POOL.clear(); arr = []; GRAIN_POOL.set(key, arr); }
  if (arr.length >= 4) return arr[(Math.random() * arr.length) | 0];
  const R = 5, W = 16, cxy = 7, seed = (Math.random() * 1e9) | 0;
  const cv = document.createElement('canvas'); cv.width = cv.height = W;
  const g = cv.getContext('2d'), img = g.createImageData(W, W), D = img.data;
  const hm = [rand(0.08, 0.26), rand(0, TAU), rand(0.04, 0.16), rand(0, TAU)];   // 구슬처럼 둥글지 않게 들쭉날쭉한 알갱이
  const sdf = (x, y) => { const th = Math.atan2(y, x); return Math.hypot(x, y) - R * (0.9 + hm[0] * Math.cos(2 * th + hm[1]) + hm[2] * Math.cos(3 * th + hm[3])); };
  for (let py = 0; py < W; py++) for (let px = 0; px < W; px++) {
    const o = (py * W + px) * 4;
    const x = px + 0.5 - cxy, y = py + 0.5 - cxy;
    // 그림자 (오른쪽 아래로 1.3px, 흐림)
    const ds = sdf(x - 0.8, y - 0.9);
    const sa = clamp(0.5 - ds / 2.0, 0, 1) * (fine ? 0.12 : 0.2);
    const d = sdf(x, y), a = clamp(0.5 - d, 0, 1);
    let r = SHADOW_RGB[0], gg = SHADOW_RGB[1], b = SHADOW_RGB[2];
    let A = sa;
    if (a > 0) {
      const q = clamp(-d / R, 0, 1), hz = Math.sqrt(q * (2 - q));
      const nx = x / R * 0.5 + (h2(px, py, seed + 1) - 0.5) * 0.5, ny = y / R * 0.5 + (h2(py, px, seed + 2) - 0.5) * 0.5, nz = Math.max(0.6, hz);   // 납작하고 거친 면 (반짝이는 구슬 금지)
      const nl = Math.hypot(nx, ny, nz);
      const diff = Math.max(0, (nx * L3[0] + ny * L3[1] + nz * L3[2]) / nl);
      const n0 = 1 + (h2(px, py, seed) - 0.5) * 0.26;
      const sh = (ch) => c[ch] * n0 * (0.46 * AMBC[ch] + 0.78 * diff * KEYC[ch]) * (0.86 + 0.14 * q);
      const cr = c255(sh(0)), cg = c255(sh(1)), cb = c255(sh(2));
      // 몸통을 그림자 위에 얹는다
      A = a + sa * (1 - a);
      r = (cr * a + r * sa * (1 - a)) / A; gg = (cg * a + gg * sa * (1 - a)) / A; b = (cb * a + b * sa * (1 - a)) / A;
    }
    D[o] = r; D[o + 1] = gg; D[o + 2] = b; D[o + 3] = Math.round(A * 255);
  }
  g.putImageData(img, 0, 0);
  const spr = { c: cv, b: null, sc: null, w: W, h: W, cx: cxy, cy: cxy, ppu: R, sx: 0, sy: 0, sa: 0 };
  arr.push(spr);
  return spr;
}

/** 조각 한 개의 색: 깬 칸의 물성 색에서 명도·채도를 조금씩 흩는다. skin 원래 겉면, inner 깨진 속면, edge 모서리 */
function pieceColors(P, base, wet) {
  let c = sat(mul(base, rand(0.92, 1.06)), rand(0.85, 1.05));
  if (P.tone) c = P.tone(c);
  if (wet) c = sat(mul(c, 1 - 0.36 * wet), 1.12);     // 젖으면 짙어진다 (회색으로 죽지 않게 채도는 지킨다)
  const inner = P.inner ? P.inner(c) : c;
  return { skin: c, inner, edge: mixc(inner, c, 0.5), skinTop: Math.random() < (P.skin ?? 0.5), back: P.back ? P.back(c) : null };
}

export class Fx {
  constructor(fxCanvas, debrisCanvas) {
    this.cv = fxCanvas; this.ctx = fxCanvas.getContext('2d');
    this.dcv = debrisCanvas; this.dctx = debrisCanvas.getContext('2d');
    this.p = [];
    this.resting = [];   // 바닥에 내려앉은 조각·알갱이·먼지 자국 (판px)
    this.blobs = new Map();
    this.w = 1; this.h = 1; this.dpr = 1;
    this.rect = { x: 0, y: 0, size: V };
    this.t = 0; this.ageT = 0; this.restCount = 0;
    this._T = new Float32Array(48);
    this.stats = { bakeMs: 0, drawMs: 0, updMs: 0 };
  }

  /** 판px × k = 스테이지 px */
  get k() { return this.rect.size / V; }
  bx(x) { return (x - this.rect.x) / this.k; }
  by(y) { return (y - this.rect.y) / this.k; }
  /** 판 좌표의 조각 → 지금 보기에서의 스테이지 px {x, y, s} */
  toStage(o) { const k = this.k; return { x: this.rect.x + o.x * k, y: this.rect.y + o.y * k, s: (o.s || 0) * k }; }
  /** 블록 위에 얹힌 조각들의 스테이지 px 목록 (game.restCover 용) */
  restStage() { const out = []; for (const o of this.p) if (o.t === 'rest') out.push(this.toStage(o)); return out; }

  resize(w, h, rect) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = w; this.h = h; this.dpr = dpr; this.rect = rect;
    for (const c of [this.cv, this.dcv]) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    this.rebake();
  }

  clear() { this.p.length = 0; this.resting.length = 0; this.rebake(); }
  get busy() { return this.p.length > 0; }

  _push(o) {
    const p = this.p;
    if (p.length >= MAX_PARTICLES) {
      // 가득 차면 가장 오래된 '사라지는 중' 부스러기 자리를 내준다 (새 타격의 조각이 빠지지 않게)
      let k = -1;
      for (let i = 0; i < p.length; i++) if (p[i].t === 'fade') { k = i; break; }
      if (k < 0) return;
      p.splice(k, 1);
    }
    p.push(o);
  }
  _board(g) { const k = this.k * this.dpr; g.setTransform(k, 0, 0, k, this.rect.x * this.dpr, this.rect.y * this.dpr); }

  _glow() {
    if (this.glowC) return this.glowC;
    const c = this.glowC = document.createElement('canvas'); c.width = c.height = 32;
    const g = c.getContext('2d'), gr = g.createRadialGradient(16, 16, 0, 16, 16, 16);
    gr.addColorStop(0, 'rgba(255,248,225,1)'); gr.addColorStop(0.18, 'rgba(255,238,200,0.55)'); gr.addColorStop(0.5, 'rgba(255,225,170,0.12)'); gr.addColorStop(1, 'rgba(255,220,160,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 32, 32);
    return c;
  }

  /** 투명 물방울 그림 (32px): 바깥 테는 밝고 안은 거의 비치며, 왼쪽 위에 작은 맺힌 빛, 오른쪽 아래 가장자리는 살짝 어둡다 */
  _dropSpr() {
    if (this.dropC) return this.dropC;
    const c = this.dropC = document.createElement('canvas'); c.width = c.height = 32;
    const g = c.getContext('2d'), img = g.createImageData(32, 32), D = img.data;
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
      const u = (x + 0.5 - 16) / 13, v = (y + 0.5 - 16) / 13, r = Math.hypot(u, v), o = (y * 32 + x) * 4;
      if (r > 1.08) continue;
      const a = clamp((1.08 - r) * 6, 0, 1);
      const nz = Math.sqrt(Math.max(0, 1 - Math.min(1, r) ** 2));
      const rimL = Math.pow(Math.min(1, r), 6);                           // 테두리
      const lit = Math.max(0, -(u * 0.6 + v * 0.7)) * rimL;               // 빛 쪽 테가 밝다
      const shade = Math.max(0, u * 0.6 + v * 0.7) * rimL;                // 반대쪽 테는 어둡다
      const hl = Math.pow(Math.max(0, 1 - Math.hypot(u + 0.38, v + 0.42) / 0.22), 2);
      const lum = 0.75 + 0.25 * nz;
      D[o] = c255(0.80 * lum + lit * 0.3 + hl); D[o + 1] = c255(0.86 * lum + lit * 0.3 + hl); D[o + 2] = c255(0.92 * lum + lit * 0.3 + hl);
      D[o + 3] = Math.round(255 * a * clamp(0.12 + rimL * 0.45 + lit * 0.4 + shade * 0.35 + hl, 0, 1));
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  _blob(color) {
    const key = color.map((v) => Math.round(v * 32)).join(',');
    let c = this.blobs.get(key);
    if (c) return c;
    c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d');
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    const rgb = `${c255(color[0])},${c255(color[1])},${c255(color[2])}`;
    gr.addColorStop(0, `rgba(${rgb},0.9)`); gr.addColorStop(0.5, `rgba(${rgb},0.35)`); gr.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    this.blobs.set(key, c);
    return c;
  }

  // ───────── 생성 ─────────
  /**
   * 물성에 맞는 파편. amount 0..1, size: 기준 크기(스테이지 px), dir: 튀는 방향(없으면 타격).
   * opt.impact: 'hammer' | 'chisel' | 'pluck' | 'scrape' | 'crumb' (크기 분포·속도), opt.wet: 그 칸의 젖음 0..1
   * 개수는 amount 에 비례한다 (최소 개수 없음: 양이 아주 적으면 0개일 수 있다).
   */
  debris(x, y, mat, amount, size, dir = null, opt = null) {
    if (!(this.bakeBudget > 0)) this.bakeBudget = 0;
    x = this.bx(x); y = this.by(y); size /= this.k;
    const wetRaw = opt && opt.wet > 0 ? Math.min(1, opt.wet) : 0;
    const P = profileOf(mat, wetRaw);
    // 색을 짙게 할 젖음: game.clumpMat 은 이미 짙은 색이라 더 어둡게 하지 않는다
    const wet = mat.debris === 'clump' && mat.gloss >= 0.5 ? 0 : wetRaw > 0.15 ? wetRaw : 0;
    const impact = (opt && opt.impact) || (dir ? (amount > 0.12 ? 'pluck' : 'scrape') : (amount < 0.045 ? 'crumb' : 'chisel'));
    const I = IMPACTS[impact] || IMPACTS.chisel;
    const base = P.sticky ? 0.05 : 0.2;   // 젖은 덩이는 긁은 양만큼만
    const want = P.n * (base + amount) * I.n;
    let n = Math.floor(want) + (Math.random() < want % 1 ? 1 : 0);
    let ng = P.fine ? Math.round(P.g * (0.35 + amount * 6) * rand(0.7, 1.3)) : Math.round(P.g * (base + amount) * I.g);
    if (wetRaw > 0.45) ng = Math.round(ng * 0.25);   // 젖은 것은 마른 알갱이를 거의 흘리지 않는다
    if (this.p.length > MAX_PARTICLES - 90) { ng >>= 1; n = Math.ceil(n * 0.6); }
    // 방향: 긁기 = 받은 방향의 부채꼴, 정 = 도구 몸통(오른쪽 위) 반대쪽 부채꼴 + 일부는 사방, 망치 = 사방
    let a0 = 0, fan = 0;
    if (dir) { a0 = Math.atan2(dir[1], dir[0]); fan = 1.0; if (P.sticky && impact === 'scrape') a0 += Math.PI; }   // 젖은 덩이는 도구 앞으로 밀려 쌓인다
    else if (impact === 'chisel') { a0 = 2.356; fan = 1.5; }
    const angle = () => (fan && (dir || Math.random() < 0.75) ? a0 + (Math.random() + Math.random() - 1) * fan : rand(0, TAU));
    const a = (P.a || 1.5) * I.a, fmax = Math.min(1, (P.fmax || 0.5) * I.f);
    const A = mat.colorA, B = mat.colorB || mat.colorA;
    const sz = size * (P.sz || 0.75);
    for (let i = 0; i < n; i++) {
      const f = Math.min(fmax, P.fmin * Math.pow(1 - Math.random() * 0.999, -1 / a));
      let s = sz * f;
      if (s < 1.1) { if (P.g) { ng++; continue; } s = 1.1; }
      const heavy = f / fmax, an = angle(), cs = Math.cos(an), sn = Math.sin(an);
      // 무거운 조각일수록 덜 튀고 가까이 떨어진다 (지수 분포 꼬리를 짧게: 판 위 가까이 쌓이게)
      const sp = P.v * I.v * (0.15 + Math.min(1.6, -Math.log(1 - Math.random() * 0.999) * 0.45)) * (1.15 - 0.75 * heavy);
      const r0 = sz * rand(0.1, 0.5);
      const o = {
        t: 'solid', P, x: x + cs * r0, y: y + sn * r0, z: rand(0.5, 3), vx: cs * sp, vy: sn * sp, vz: P.vz * I.vz * rand(0.45, 1) * (1.1 - 0.45 * heavy),
        rot: 0, vr: 0, s, ct: Math.random(), A, B, wet,
        b: 0, gnd: false, gt: 0, life: 1,
      };
      this._sprFor(o);
      if (P.flip) { o.flip = rand(0, TAU); o.vf = rand(-14, 14); }
      this._push(o);
    }
    const trail = impact === 'scrape';
    for (let i = 0; i < ng; i++) {
      const an = angle(), cs = Math.cos(an), sn = Math.sin(an);
      const sp = (P.gv || 70) * I.v * (0.25 + Math.min(1.8, -Math.log(1 - Math.random() * 0.999) * 0.5));
      const r0 = sz * rand(0, P.fine ? 0.3 : 0.6);
      this._grain(P, x + cs * r0, y + sn * r0, mixc(B, A, Math.random()), wet, cs * sp, sn * sp, rand(40, 150) * I.vz * (P.fine ? 0.4 : 1), trail || !!P.fine);
    }
    // 타격 순간 물성 색의 작은 먼지 구름
    if (wetRaw < 0.3 && !P.sticky && P.dust && (impact === 'hammer' || impact === 'chisel') && amount > 0.06 && mat.dust !== 0) {
      const m = Math.min(4, 1 + Math.round(amount * P.dust * 3)), col = mixc(A, WHITE, 0.35);
      for (let i = 0; i < m; i++) {
        const an = rand(0, TAU), sp = rand(25, 90);
        this._push({ t: 'puff', x: x + rand(-size, size) * 0.3, y: y + rand(-size, size) * 0.3, vx: Math.cos(an) * sp, vy: Math.sin(an) * sp - 8, r: size * rand(0.3, 0.5), gr: size * rand(2.2, 3.6), life: 1, dur: rand(0.45, 0.9), a: 0.12 + amount * P.dust * 0.16, col });
      }
    }
  }

  /**
   * 조각 그림 고르기: (물성 규칙 · 색 · 젖음 · 크기 단계 · 등불 밝기) 묶음마다 그림 몇 장을 구워 두고 돌려 쓴다.
   * 그림에 빛이 구워져 있으므로 그릴 때 돌리지 않는다 (모양이 제각각이라 돌리지 않아도 같은 조각으로 보이지 않는다).
   * 한 번에 새로 굽는 수를 묶어 타격 순간의 끊김을 막는다 (모바일).
   */
  _sprFor(o) {
    const P = o.P, Lc = lampAt(o.x / V, o.y / V), lb = Math.round((Lc[0] - 0.8) / 0.35 * 3);
    const sb = Math.round(Math.log(Math.max(1, o.s)) / Math.log(1.3)), ss = Math.pow(1.3, sb);
    const ct = Math.round(o.ct * 2) / 2, wb = Math.round(o.wet * 3);
    const key0 = P.name + '|' + o.A.join() + '|' + o.B.join() + '|' + ct + '|' + wb + '|' + lb + '|';
    const pool = this.sprPool || (this.sprPool = new Map());
    let arr = pool.get(key0 + sb);
    const budget = this.bakeBudget > 0;
    if (!arr || (arr.length < 3 && budget)) {
      if (!budget) {
        // 굽기 예산을 다 썼으면 이웃 크기 단계의 그림을 빌린다
        for (const d of [1, -1, 2, -2]) { const a2 = pool.get(key0 + (sb + d)); if (a2 && a2.length) { o.spr = a2[(Math.random() * a2.length) | 0]; o.ks = o.s / (Math.pow(1.3, sb + d)); return; } }
      }
      if (!arr) { if (pool.size > 500) pool.clear(); arr = []; pool.set(key0 + sb, arr); }
      const t0 = performance.now();
      const col = pieceColors(P, mixc(o.B, o.A, ct), o.wet);
      arr.push(bakePiece(P, makeShape(P), ss, rand(0, TAU), col, o.wet, P.flip ? col.back || mul(col.skin, 0.7) : null, Lc));
      this.bakeBudget--;
      this.stats.sprMs = (this.stats.sprMs || 0) * 0.9 + (performance.now() - t0) * 0.1;
      this.stats.sprN = (this.stats.sprN || 0) + 1;
    }
    o.spr = arr[(Math.random() * arr.length) | 0];
    o.ks = o.s / ss;
  }

  _grain(P, x, y, col, wet, vx, vy, vz, trail) {
    if (P.inner && P.kind === 'chip') col = P.inner(col);   // 석고·암석 부스러기는 갓 깨진 속면 색 (흰 가루)
    let c = sat(mul(col, rand(0.88, 1.12)), rand(0.88, 1.15));
    if (wet) c = mul(c, 1 - 0.36 * wet);
    c = mul3(c, lampAt(x / V, y / V));   // 그 자리의 등불 색 (알갱이 그림은 색별로 돌려 쓰므로 미리 곱한다)
    const gs = P.gs || null;
    const s = gs ? rand(gs[0], gs[1]) : Math.random() < 0.12 ? rand(1.6, 2.2) : rand(0.75, 1.45);
    this._push({
      t: 'solid', gr: 1, P, x, y, z: rand(0.5, 3), vx, vy, vz, rot: 0, vr: 0, s, ks: s / 2,
      spr: grainSprite(c, !!P.fine), raw: c, b: 0, gnd: false, gt: 0, life: 1, trail,
    });
  }

  /** 가루 구름: 빠르게 퍼지고 곧 옅어진다 */
  dust(x, y, color, amount, radius) {
    x = this.bx(x); y = this.by(y); radius /= this.k;
    const n = Math.round(2 + amount * 5);
    for (let i = 0; i < n; i++) {
      const a = rand(0, TAU), sp = rand(14, 70);
      this._push({ t: 'puff', x: x + rand(-radius, radius) * 0.4, y: y + rand(-radius, radius) * 0.4, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 6, r: radius * rand(0.35, 0.6), gr: radius * rand(1.8, 3.2), life: 1, dur: rand(0.5, 1.1), a: 0.16 + amount * 0.2, col: color });
    }
  }

  /** 바람에 날리는 가루 */
  blown(x, y, dx, dy, color, amount) {
    x = this.bx(x); y = this.by(y);
    const n = Math.round(1 + amount * 4);
    for (let i = 0; i < n; i++) {
      const a = Math.atan2(dy, dx) + rand(-0.6, 0.6), sp = rand(120, 330);
      this._push({ t: 'puff', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, r: rand(6, 12), gr: rand(52, 96), life: 1, dur: rand(0.45, 0.9), a: 0.12 + amount * 0.18, col: color });
    }
  }

  air(x, y, dx, dy) {
    x = this.bx(x); y = this.by(y);
    for (let i = 0; i < 5; i++) {
      const a = Math.atan2(dy, dx) + rand(-0.5, 0.5), sp = rand(380, 720);
      this._push({ t: 'streak', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 1, dur: rand(0.14, 0.26), len: rand(10, 26), col: 'rgba(255,255,255,', a: 0.35, w: 1.2 });
    }
  }

  water(x, y, dx, dy) {
    x = this.bx(x); y = this.by(y);
    for (let i = 0; i < 3; i++) {
      const a = rand(0, TAU), sp = rand(30, 150);
      this._push({ t: 'drop', x: x + rand(-3, 3), y: y + rand(-3, 3), z: rand(2, 8), vx: Math.cos(a) * sp + dx * 40, vy: Math.sin(a) * sp + dy * 40, vz: rand(60, 170), life: 1, dur: rand(0.3, 0.55), r: rand(1.2, 2.6) });
    }
  }

  /** 분무기 안개 (2026-12-03): 노즐에서 고운 물방울이 원뿔로 퍼져 반경 radius 안에 고르게 내려앉는다 + 아주 옅은 흰 안개.
   *  입자 수는 한 번에 18 안팎으로 묶고, 파티클이 많으면 줄인다 (모바일). lift = 도구를 든 정도 0..1 (높을수록 넓게 퍼지며 내려옴) */
  mist(x, y, radius, lift = 1, nozzle = null) {
    if (nozzle) { this.sprayCone(nozzle.x, nozzle.y, x, y, radius); return; }
    x = this.bx(x); y = this.by(y); radius /= this.k;
    let n = 18;
    if (this.p.length > MAX_PARTICLES - 80) n = 6;
    const z0 = 10 + 10 * lift;
    for (let i = 0; i < n; i++) {
      const a = rand(0, TAU), d = radius * Math.sqrt(Math.random()), dur = rand(0.28, 0.5);
      this._push({ t: 'drop', x: x + rand(-1.5, 1.5), y: y + rand(-1.5, 1.5), z: z0 * rand(0.7, 1.1), vx: Math.cos(a) * d / dur, vy: Math.sin(a) * d / dur, vz: rand(-10, 25), life: 1, dur, r: rand(0.35, 0.8) });
    }
    if (this.p.length < MAX_PARTICLES - 40) for (let i = 0; i < 2; i++) this._push({ t: 'puff', x: x + rand(-radius, radius) * 0.3, y: y + rand(-radius, radius) * 0.3, vx: rand(-12, 12), vy: rand(-12, 12) - 4, r: radius * rand(0.25, 0.4), gr: radius * rand(0.9, 1.3), life: 1, dur: rand(0.5, 0.8), a: 0.07, col: [0.93, 0.96, 1.0] });
  }

  /** 분무 원뿔 (2026-12-03 사용자 "더 퍼지는 느낌으로"): 노즐 끝(nx,ny)에서 뿜은 고운 물방울이 원뿔로 퍼지며 날아가
   *  (cx,cy) 중심 반경 radius 의 원 안에 떨어진다 (스테이지 px). 떨어지는 원 = field.sprayAt 이 적시는 원.
   *  방울마다 떨어질 자리와 비행 시간을 먼저 정하고 거꾸로 속도를 풀어서, 날아가는 길과 젖는 자리가 반드시 맞는다.
   *  - 가장자리로 갈수록 성기다 (중심 쪽이 촘촘), 진행 방향으로 조금 길쭉하게 흩어진다
   *  - 칙 한 번은 0.07초에 걸쳐 나온다 (wait), 큰 방울은 빠르고 곧게, 고운 방울은 느리고 처진다
   *  - 닿으면 사라지며 일부는 아주 작은 맺힘(bead)을 잠깐 남긴다 */
  sprayCone(nx, ny, cx, cy, radius) {
    const k = this.k;
    nx = this.bx(nx); ny = this.by(ny); cx = this.bx(cx); cy = this.by(cy); radius /= k;
    const room = MAX_PARTICLES - this.p.length;
    let n = 26;
    if (room < 140) n = 14;
    if (room < 70) n = 6;
    const dxs = cx - nx, dys = cy - ny, D = Math.hypot(dxs, dys) || 1, ux = dxs / D, uy = dys / D;
    const rk = Math.max(1, 1.3 / k);   // 판이 작게 보이는 화면(모바일 세로)에서도 방울이 1px 아래로 뭉개지지 않게
    // 노즐 높이: 화면에서 노즐이 착지점보다 위에 있는 만큼 (방울은 y - z*0.5 에 그려진다). 노즐 아래 바닥 자리에서 출발
    const z0 = Math.max(8, D * 0.9), gx = nx, gy = ny + z0 * 0.5;
    for (let i = 0; i < n; i++) {
      const big = Math.random();
      const a = rand(0, TAU), d = radius * Math.pow(Math.random(), 0.8);          // 중심이 조금 더 촘촘하고 가장자리는 성기다
      const along = Math.cos(a) * d * 1.18, side = Math.sin(a) * d;              // 진행 방향으로 조금 길게
      const lx = cx + ux * along - uy * side, ly = cy + uy * along + ux * side;
      const T = big > 0.75 ? rand(0.2, 0.3) : rand(0.26, 0.5);                    // 큰 방울은 빨리 곧게
      const kg = big > 0.75 ? 0.3 : rand(0.4, 0.6);                               // 낙하 중 중력 몫 (처짐)
      const g = 2 * z0 * kg / (T * T), vz = -(1 - kg) * z0 / T;
      this._push({
        t: 'drop', sm: 1, x: gx + rand(-0.6, 0.6), y: gy + rand(-0.6, 0.6), z: z0, vx: (lx - gx) / T, vy: (ly - gy) / T, vz, g,
        life: 1, dur: T * 1.6, wait: rand(0, 0.07) * (1 - big * 0.5), r: rk * (big > 0.75 ? rand(0.85, 1.3) : rand(0.4, 0.85)),
      });
    }
    // 보조: 아주 옅은 흰 안개 (노즐 앞과 떨어지는 자리)
    if (room > 60) {
      this._push({ t: 'puff', x: nx + ux * D * 0.3, y: ny + uy * D * 0.3 + z0 * 0.2, vx: ux * 30, vy: uy * 30, r: radius * 0.15, gr: radius * 0.7, life: 1, dur: rand(0.35, 0.5), a: 0.06, col: [0.93, 0.96, 1.0] });
      this._push({ t: 'puff', x: cx + rand(-radius, radius) * 0.25, y: cy + rand(-radius, radius) * 0.25, vx: ux * 10, vy: uy * 10 - 3, r: radius * rand(0.3, 0.45), gr: radius * rand(0.8, 1.1), life: 1, dur: rand(0.5, 0.8), a: 0.06, col: [0.93, 0.96, 1.0] });
    }
  }

  /** 물이 표면에 떨어질 때 튀는 작은 방울 (위로 튀어 올랐다 떨어진다) */
  splash(x, y, n = 3, spread = 1) {
    x = this.bx(x); y = this.by(y);
    for (let i = 0; i < n; i++) {
      const a = rand(0, TAU), sp = rand(20, 110) * spread;
      this._push({ t: 'drop', x: x + rand(-2, 2), y: y + rand(-2, 2), z: rand(0, 3), vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.8, vz: rand(90, 220), life: 1, dur: rand(0.35, 0.6), r: rand(0.8, 1.9) });
    }
  }

  /** 물 위에 퍼지는 고리 */
  ripple(x, y, r0, r1, dur = 0.55, a = 0.5) {
    const k = this.k;
    this._push({ t: 'ring', x: this.bx(x), y: this.by(y), r0: r0 / k, r1: r1 / k, life: 1, dur, a });
  }

  /** 초음파 진동 고리: 가늘고 푸르스름한 고리가 잔물결처럼 빠르게 퍼진다 (고리 가장자리가 미세하게 떤다) */
  sonicRing(x, y, r0, r1, dur = 0.5, a = 0.5) {
    const k = this.k;
    this._push({ t: 'ring', x: this.bx(x), y: this.by(y), r0: r0 / k, r1: r1 / k, life: 1, dur, a, sonic: true, ph: rand(0, TAU) });
  }

  /** 진동에 떠는 가루 알갱이: 제자리에서 잘게 떨다가 바깥으로 천천히 흩어지며 사라진다 */
  motes(x, y, color, n, radius) {
    x = this.bx(x); y = this.by(y); radius /= this.k;
    for (let i = 0; i < n; i++) {
      const a = rand(0, TAU), d = radius * Math.sqrt(Math.random()), sp = rand(6, 26);
      this._push({ t: 'mote', x: x + Math.cos(a) * d, y: y + Math.sin(a) * d, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 4, life: 1, dur: rand(0.5, 1.0), r: rand(1.1, 2.3), ph: rand(0, TAU), fq: rand(55, 85), col: color, k: Math.random() < 0.5 ? 0.62 : 1.3 });
    }
  }

  /**
   * 금박 가루 (사용자 지시 2026-12-02 "금색 가루가 날리게"): 아주 고운 금색 입자가 공중으로 살짝 떠올랐다가
   * 공기에 걸려 천천히 흔들리며 가라앉는다. 입자마다 크기·색이 다르고, 얇은 박이 돌며 빛을 받을 때만 잠깐 밝아진다.
   * 장난감 반짝이처럼 보이지 않게 십자 광채·큰 번쩍임 없이 점 하나의 밝기만 바뀐다.
   * x,y 스테이지 px · A,B 금속 색 두 가지 · amount 0..1 · radius 스테이지 px · dir 바람 방향(없으면 사방)
   */
  gild(x, y, A, B, amount, radius, dir = null) {
    x = this.bx(x); y = this.by(y); radius /= this.k;
    let n = Math.round(4 + amount * 22);
    if (this.p.length > MAX_PARTICLES - 60) n = Math.ceil(n * 0.35);
    const a0 = dir ? Math.atan2(dir[1], dir[0]) : 0;
    for (let i = 0; i < n; i++) {
      const an = dir ? a0 + rand(-0.5, 0.5) : rand(0, TAU), d = radius * Math.sqrt(Math.random()) * 0.6;
      const sp = dir ? rand(60, 170) : rand(8, 46);
      const big = Math.random() < 0.18;
      const c = mul(mixc(B, A, Math.random()), rand(0.78, 1.12));
      this._push({
        t: 'gild', x: x + Math.cos(an) * d, y: y + Math.sin(an) * d, z: rand(1, 4),
        vx: Math.cos(an) * sp, vy: Math.sin(an) * sp, vz: dir ? rand(10, 40) : rand(25, 85),
        s: big ? rand(0.75, 1.2) : rand(0.35, 0.7), col: c, ph: rand(0, TAU), fq: rand(5, 13), sw: rand(0, TAU),
        life: 1, dur: rand(1.4, 3.0), tw: Math.random() < 0.45,
      });
    }
  }

  /** 스포이드 끝에서 떨어지는 물방울. 높이 h(px)에서 dur 초 동안 떨어진다 */
  fallDrop(x, y, h, dur) {
    this._push({ t: 'fall', x: this.bx(x), y: this.by(y), h: h / this.k, life: 1, dur });
  }

  /** 컵에서 떨어지는 물줄기. 붓는 동안 매 프레임 부른다 (x0,y0 주둥이 → x1,y1 떨어지는 점). 포인터에 붙은 것이라 스테이지 px */
  setStream(x0, y0, x1, y1, flow = 1) {
    const s = this.stream || (this.stream = { a: 0, ph: 0 });
    s.x0 = x0; s.y0 = y0; s.x1 = x1; s.y1 = y1; s.flow = flow; s.on = true;
  }

  /** 블록 위에 놓인 조각 하나를 손으로 집어 치운다. 집었으면 true */
  liftRest(x, y, r) {
    x = this.bx(x); y = this.by(y); r /= this.k;
    let best = null, bd = r * r;
    for (const o of this.p) {
      if (o.t !== 'rest') continue;
      const d = (o.x - x) * (o.x - x) + (o.y - y) * (o.y - y);
      if (d < bd) { bd = d; best = o; }
    }
    if (!best) return false;
    best.t = 'lift'; best.life = 1; best.dur = 0.45; best.vz = 260; best.vx = rand(30, 90); best.vy = rand(-90, -40);
    return true;
  }

  /** 강철 × 암석 불꽃: 별·광채 없이, 아주 작은 주황 점 몇 개가 짧게 튀고 바로 꺼진다 (game.js 가 강철 도구 × 암석·사암에만, 낮은 확률로 부른다) */
  sparks(x, y) {
    x = this.bx(x); y = this.by(y);
    const n = 2 + (Math.random() * 2 | 0), a0 = rand(0, TAU);
    for (let i = 0; i < n; i++) {
      const a = a0 + rand(-0.9, 0.9), sp = rand(110, 240);
      this._push({ t: 'streak', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 1, dur: rand(0.05, 0.11), len: rand(1.6, 3.2), col: 'rgba(255,168,72,', a: 0.85, w: 0.55, spark: 1 });
    }
  }

  /**
   * 반짝임: 만화식 별·십자 광채 대신 작고 흐린 빛 맺힘 한 점이 잠깐 떴다 사라진다.
   * (드러난 유물 표면의 빛 맺힘, 금속 껍질이 찌그러질 때 접점에 비친 빛)
   */
  sparkle(x, y, big = false) {
    this._push({ t: 'star', x: this.bx(x), y: this.by(y), life: 1, dur: big ? 0.8 : 0.35, r: big ? rand(2.4, 3.6) : rand(1.4, 2.2), rot: 0 });
  }

  /**
   * 조각을 밀어낸다 (붓·바람·손·타격의 충격). dx,dy 가 없으면 중심에서 바깥으로.
   * 블록 위에 얹힌 조각은 모두, 바닥에 멈춘 조각은 가벼운 것부터 움직인다 (무거운 것은 센 힘에만).
   */
  push(x, y, r, dx, dy, power) {
    x = this.bx(x); y = this.by(y); r /= this.k;
    const r2 = r * r;
    const kick = (o, ex, ey, d2) => {
      let ux = dx, uy = dy;
      if (ux == null) { const d = Math.sqrt(d2) || 1; ux = ex / d; uy = ey / d; }
      const lt = clamp(2.8 / o.s, 0.4, 1.5) * (o.P && o.P.sticky ? 0.45 : 1);   // 가벼울수록 멀리
      o.t = 'solid'; o.b = 1; o.z = 0.5; o.gnd = false; o.gt = 0; o.life = 1; o.wasOn = false;
      o.vx = (ux * power * rand(0.6, 1.3) + rand(-40, 40)) * lt; o.vy = (uy * power * rand(0.6, 1.3) + rand(-40, 40)) * lt;
      o.vz = rand(40, 120) * lt; o.vr = rand(-10, 10);
      if (o.flip !== undefined) o.vf = rand(-12, 12);
    };
    for (const o of this.p) {
      if (o.t !== 'rest') continue;
      const ex = o.x - x, ey = o.y - y, d2 = ex * ex + ey * ey;
      if (d2 <= r2) kick(o, ex, ey, d2);
    }
    const R = this.resting;
    let moved = 0, box = null;
    for (let i = R.length - 1; i >= 0; i--) {
      const o = R[i], ex = o.x - x, ey = o.y - y, d2 = ex * ex + ey * ey;
      if (d2 > r2) continue;
      if (o.stain) { if (Math.random() > 0.35) continue; }
      else if (Math.random() > clamp(power / (70 * o.s), 0.1, 1) || this.p.length >= MAX_PARTICLES) continue;
      R.splice(i, 1); moved++;
      const b = this._bound(o);
      box = box ? [Math.min(box[0], b[0]), Math.min(box[1], b[1]), Math.max(box[2], b[2]), Math.max(box[3], b[3])] : b;
      if (!o.stain) { o.q = 1; kick(o, ex, ey, d2); this.p.push(o); }
    }
    if (moved) this._redraw(box);
  }

  // ───────── 갱신 ─────────
  update(dt) {
    const t0 = performance.now();
    const p = this.p;
    this.t += dt;
    this.bakeBudget = 5;   // 한 프레임에 새로 굽는 조각 그림 수 상한
    let rc0 = 0;
    for (const o of p) if (o.t === 'rest') rc0++;
    this.restCount = rc0;
    for (let i = p.length - 1; i >= 0; i--) {
      const o = p[i];
      if (o.t === 'solid') this._solidStep(o, i, dt);
      else if (o.t === 'rest' || o.t === 'fade') {
        o.life -= dt / o.dur; if (o.life <= 0) p.splice(i, 1);
      } else if (o.t === 'puff') {
        const dr = Math.min(1, 3.2 * dt);
        o.x += o.vx * dt; o.y += o.vy * dt; o.vx *= 1 - dr; o.vy *= 1 - dr; o.r += o.gr * dt; o.gr *= 1 - Math.min(1, 2.6 * dt);
        o.life -= dt / o.dur; if (o.life <= 0) p.splice(i, 1);
      } else if (o.t === 'streak') {
        o.x += o.vx * dt; o.y += o.vy * dt; o.life -= dt / o.dur; if (o.life <= 0) p.splice(i, 1);
      } else if (o.t === 'drop') {
        if (o.wait > 0) { o.wait -= dt; continue; }   // 분무: 칙 한 번이 조금씩 나뉘어 나온다
        o.x += o.vx * dt; o.y += o.vy * dt; o.z += o.vz * dt; o.vz -= (o.g || 800) * dt;
        o.life -= dt / o.dur;
        if (o.life <= 0 || o.z < 0) {
          p.splice(i, 1);
          // 분무 방울이 닿은 자리: 일부는 아주 작은 맺힘이 잠깐 반짝이다 스민다
          if (o.sm && o.z < 0 && Math.random() < 0.45 && p.length < MAX_PARTICLES - 60) p.push({ t: 'bead', x: o.x, y: o.y, r: o.r * rand(0.7, 1.0), life: 1, dur: rand(0.25, 0.6) });
        }
      } else if (o.t === 'bead') {
        o.life -= dt / o.dur; if (o.life <= 0) p.splice(i, 1);
      } else if (o.t === 'star' || o.t === 'ring' || o.t === 'fall') {
        o.life -= dt / o.dur; if (o.life <= 0) p.splice(i, 1);
      } else if (o.t === 'mote') {
        o.x += o.vx * dt; o.y += o.vy * dt; o.ph += o.fq * dt;
        o.life -= dt / o.dur; if (o.life <= 0) p.splice(i, 1);
      } else if (o.t === 'lift') {
        o.x += o.vx * dt; o.y += o.vy * dt; o.z += o.vz * dt; o.vz *= 1 - 3 * dt;
        o.life -= dt / o.dur; if (o.life <= 0) p.splice(i, 1);
      } else if (o.t === 'gild') {
        // 금박 가루: 공기 저항이 커서 금방 느려지고, 아주 느린 종단 속도로 좌우로 흔들리며 내려앉는다
        const dr = Math.min(1, 3.4 * dt);
        o.vx *= 1 - dr; o.vy *= 1 - dr;
        o.vz -= 160 * dt; if (o.vz < -9) o.vz += (-9 - o.vz) * Math.min(1, 6 * dt);
        o.sw += dt * 2.3;
        o.x += (o.vx + Math.sin(o.sw) * 3.5) * dt; o.y += o.vy * dt; o.z = Math.max(0, o.z + o.vz * dt);
        o.ph += o.fq * dt;
        o.life -= dt / (o.z > 0 ? o.dur : o.dur * 0.35); if (o.life <= 0) p.splice(i, 1);
      }
    }
    const s = this.stream;
    if (s) {
      s.a += ((s.on ? 1 : 0) - s.a) * Math.min(1, dt * (s.on ? 14 : 9));
      s.ph += dt; s.on = false;
      if (s.a < 0.01) this.stream = null;
    }
    this.ageT += dt;
    if (this.ageT > 0.4) { this.ageT = 0; this._age(); }
    this.stats.updMs = performance.now() - t0;
  }

  _onBlock(o) {
    const u = o.x / V, v = o.y / V;
    return this.blockTest ? this.blockTest(u, v) : (u > 0.04 && u < 0.96 && v > 0.04 && v < 0.96);
  }

  /** 날아가는·구르는 조각 한 걸음: 포물선 → 한두 번 튐 → 구르다 마찰로 멈춤. 블록 위에서는 경사를 따라 구른다 */
  _solidStep(o, i, dt) {
    const P = o.P;
    if (!o.gnd) {
      if (o.flip !== undefined) {
        // 얇은 박편: 공기에 걸려 팔랑거리며 천천히 떨어진다
        const dr = Math.min(1, 2.4 * dt);
        o.vx *= 1 - dr; o.vy *= 1 - dr; o.vz -= GRAV * 0.5 * dt; if (o.vz < -120) o.vz = -120; o.flip += o.vf * dt;
      } else o.vz -= GRAV * dt;
      o.x += o.vx * dt; o.y += o.vy * dt; o.z += o.vz * dt; o.rot += o.vr * dt;
      if (o.z > 0) return;
      o.z = 0; o.b++;
      // 흙·젖은 모래 덩어리는 떨어지며 부서져 더 작은 알로 흩어진다
      if (P.crumble && !o.gr && !o.cr && o.s > 2.4 && Math.random() < P.crumble) {
        o.cr = 1;
        const m = 2 + (o.s > 4 ? 2 : 0);
        for (let q = 0; q < m; q++) { const an = rand(0, TAU), sp = rand(15, 60); this._grain(P, o.x, o.y, mixc(o.B, o.A, o.ct), 0, o.vx * 0.4 + Math.cos(an) * sp, o.vy * 0.4 + Math.sin(an) * sp, rand(30, 90), false); }
        o.s *= 0.74; o.ks = (o.ks || 1) * 0.74;
      }
      if (P.sticky && !o.squashed) { o.squashed = 1; o.ks = (o.ks || 1) * 1.18; }   // 젖은 덩이는 닿는 순간 눌려 퍼진다
      o.vz = -o.vz * P.rest; o.vx *= P.keep; o.vy *= P.keep; o.vr *= 0.5;
      if (o.vz < 60 || o.b >= 3) {
        o.gnd = true; o.vz = 0; o.gt = 0;
        if (o.flip !== undefined) { o.flip = Math.cos(o.flip) < 0 ? Math.PI : 0; o.vf = 0; }
        o.wasOn = this._onBlock(o);
      }
      return;
    }
    // 바닥에 닿아 구르는 중
    o.gt += dt;
    const onB = this._onBlock(o);
    let sliding = false;
    if (onB && this.heightAt) {
      const u = o.x / V, v = o.y / V, e = 2 / GRID;
      const h = this.heightAt(u, v);
      const gx = (this.heightAt(u + e, v) - this.heightAt(u - e, v)) * HN_CELLS / 4, gy = (this.heightAt(u, v + e) - this.heightAt(u, v - e)) * HN_CELLS / 4;
      const sl = Math.hypot(gx, gy);
      o.hh = h;
      if (sl > P.mu) { const acc = 900 * Math.min(1.5, sl - P.mu * 0.5) * dt / sl; o.vx -= gx * acc; o.vy -= gy * acc; sliding = true; }
    } else if (o.wasOn && !onB && (o.hh || 0) > 0.02) {
      // 블록 가장자리를 넘었다: 블록 높이만큼 떨어진다
      const hp = o.hh * SKIRT * V, sp = Math.hypot(o.vx, o.vy) || 1, k = Math.max(1, 45 / sp);
      o.gnd = false; o.z = hp; o.y += hp * 0.55; o.vz = 0; o.vx *= k; o.vy *= k; o.wasOn = false; o.hh = 0; o.b = 1;
      return;
    }
    o.wasOn = onB;
    const sp = Math.hypot(o.vx, o.vy), dec = P.fr * dt;
    if ((sp <= dec + 6 && !sliding) || o.gt > 2.2) { this._settle(o, i, onB); return; }
    const k = Math.max(0, sp - dec) / (sp || 1);
    o.vx *= k; o.vy *= k;
    o.x += o.vx * dt; o.y += o.vy * dt;
    o.rot += (o.round ? Math.sign(o.vr || 1) * sp / Math.max(1.5, o.s) : o.vr * Math.min(1, sp / 80)) * dt;
  }

  /** 멈춘 조각의 처리: 판 밖 = 바닥에 남는다(나이 들면 옅어져 사라짐), 판 위 = 잠시 얹혀 있거나 사라진다 */
  _settle(o, i, onB) {
    const p = this.p;
    // 구르며 돈 조각은 멈춘 자리의 회전으로 그림을 다시 굽는다 (빛은 늘 왼쪽 위에서)
    if (!onB) {
      const st = this.toStage(o);
      if (st.x < -20 || st.y < -20 || st.x > this.w + 20 || st.y > this.h + 20) { p.splice(i, 1); return; }
      // 블록 옆면(아래쪽으로 보이는 두께) 위에 걸치지 않게 그 아래로 내린다
      if (this.heightAt) for (let d = 1; d <= 22; d += 3) {
        const h = this.heightAt(o.x / V, (o.y - d) / V);
        if (h > 0.03) { const band = h * SKIRT * V; if (band > d - 1) o.y += band - d + 1.5 + Math.random() * 2.5; break; }
      }
      // 잔알갱이는 2~3초 뒤 옅어지며 사라지고, 큰 조각일수록 오래 남는다
      const T = o.gr ? [rand(6, 10), 3] : o.s < 3.2 ? [rand(20, 32), 5] : [rand(70, 120), 8];
      o.born = this.t; o.lifeT = T[0]; o.fd = T[1]; o.q = 1; o.cls = o.gr ? 'grain' : o.s < 3.2 ? 'small' : 'big';
      p.splice(i, 1);
      this.resting.push(o); this._bake(o);
      // 젖은 덩이가 떨어진 자리의 작은 젖은 자국 / 마른 가루의 옅은 먼지 자국
      if (o.P.sticky && !o.gr) this._stain(o.x + 0.4, o.y + 0.6, o.s * 1.5, mul(mixc(o.B, o.A, o.ct), 0.5), 0.16, 12);
      else if (o.gr && o.P.dust && Math.random() < 0.3) this._stain(o.x, o.y, rand(4, 7), o.raw, 0.12, 6);
      return;
    }
    if (!o.gr && o.s >= 1.3 && this.restCount < MAX_ONBLOCK) {
      // 블록 위에 잠시 쌓여 있다가 사라진다. 붓·바람으로 치울 수 있다 (젖은 덩이는 눌어붙어 더 오래 남는다)
      o.t = 'rest'; o.life = 1; o.dur = o.P.sticky ? rand(14, 22) : rand(10, 16); o.z = 0; this.restCount++;
    } else { o.t = 'fade'; o.life = 1; o.z = 0; o.dur = o.P.fine ? rand(1.2, 2) : o.gr ? rand(1.6, 2.6) : rand(3, 5); }   // 흰 부스러기는 타격점 둘레에 몇 초 남는다
  }

  _stain(x, y, r, col, a, life) {
    const o = { stain: 1, x, y, r, s: r, col, a, born: this.t, lifeT: life, fd: 4, q: 1, cls: 'stain' };
    this.resting.push(o); this._bake(o);
  }

  /** 바닥에 멈춘 것들의 나이: 종류별 상한을 넘으면 오래된 것부터, 수명이 지나면 4단계로 옅어지다 사라진다 */
  _age() {
    const R = this.resting, t = this.t;
    if (!R.length) return;
    const cnt = { big: 0, small: 0, grain: 0, stain: 0 };
    for (const o of R) cnt[o.cls]++;
    let changed = 0, box = null;
    for (let i = 0; i < R.length; i++) {
      const o = R[i], age = t - o.born;
      if (cnt[o.cls] > CAP[o.cls] && age < o.lifeT) { o.lifeT = age; cnt[o.cls]--; }
      if (age <= o.lifeT) continue;
      const q = Math.max(0, Math.ceil((1 - (age - o.lifeT) / o.fd) * 4) / 4);
      if (q === o.q) continue;
      o.q = q; changed++;
      const b = this._bound(o);
      box = box ? [Math.min(box[0], b[0]), Math.min(box[1], b[1]), Math.max(box[2], b[2]), Math.max(box[3], b[3])] : b;
    }
    if (!changed) return;
    for (let i = R.length - 1; i >= 0; i--) if (R[i].q <= 0) R.splice(i, 1);
    this._redraw(box);
  }

  _drawStream(g) {
    const s = this.stream;
    if (!s || s.a < 0.01) return;
    const len = s.y1 - s.y0, k = s.a, t = s.ph;
    // 위는 굵고 아래로 갈수록 가늘어지며 살짝 흔들리는 물줄기
    const w0 = 4.2 * (0.6 + 0.4 * s.flow), w1 = 2.4 * (0.6 + 0.4 * s.flow);
    const seg = 10, left = [], right = [];
    for (let i = 0; i <= seg; i++) {
      const q = i / seg, y = s.y0 + len * q * k;
      const x = s.x0 + (s.x1 - s.x0) * q + Math.sin(t * 23 + q * 9) * 0.7 * q + Math.sin(t * 41 + q * 17) * 0.35;
      const w = (w0 + (w1 - w0) * q) * (0.85 + 0.15 * Math.sin(t * 30 + q * 13));
      left.push([x - w, y]); right.push([x + w, y]);
    }
    g.globalAlpha = 0.5 * k; g.fillStyle = 'rgba(200,225,240,1)';
    g.beginPath(); g.moveTo(left[0][0], left[0][1]);
    for (const pt of left) g.lineTo(pt[0], pt[1]);
    for (let i = right.length - 1; i >= 0; i--) g.lineTo(right[i][0], right[i][1]);
    g.closePath(); g.fill();
    // 빛 받는 가장자리
    g.globalAlpha = 0.75 * k; g.strokeStyle = 'rgba(255,255,255,1)'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(left[0][0] + 1, left[0][1]);
    for (const pt of left) g.lineTo(pt[0] + 1, pt[1]);
    g.stroke();
    // 떨어지는 점: 하얗게 부서지는 거품
    if (k > 0.6) {
      g.globalAlpha = 0.35 * k; g.fillStyle = '#eef8ff';
      g.beginPath(); g.ellipse(s.x1, s.y1, 6 + Math.sin(t * 37) * 1.5, 3.6, 0, 0, TAU); g.fill();
    }
  }

  // ───────── 그리기 ─────────
  /**
   * 조각 하나. (x, y) = 바닥에 닿는 자리, z = 떠 있는 높이 (판px).
   * 흐린 흙색 접촉 그림자(뜰수록 옅고 멀어짐) → 미리 구운 몸통 그림. 날아가는 중 돈 만큼만 그림을 돌린다
   */
  _piece(g, x, y, o, alpha, z = 0) {
    const S = o.spr;
    if (!S) return;
    const k = o.ks || 1, ip = k / S.ppu;
    const W = S.w * ip, H = S.h * ip, cx = S.cx * ip, cy = S.cy * ip;
    if (S.sc) {
      g.globalAlpha = alpha * S.sa * (z > 0.5 ? clamp(1 - z / 50, 0.3, 1) : 1);
      g.drawImage(S.sc, x - cx + S.sx * k + z * 0.35, y - cy + S.sy * k + z * 0.4, W, H);
    }
    g.globalAlpha = alpha;
    const yb = y - z * 0.55;
    const dr = 0;
    let fy = 1, img = S.c;
    if (o.flip !== undefined) { const cf = Math.cos(o.flip); fy = Math.max(0.14, Math.abs(cf)); if (cf < 0 && S.b) img = S.b; }
    if (Math.abs(dr) > 0.03 || fy < 0.97) {
      g.save(); g.translate(x, yb); g.rotate(dr); if (fy < 0.97) g.scale(1, fy);
      g.drawImage(img, -cx, -cy, W, H); g.restore();
    } else g.drawImage(img, x - cx, yb - cy, W, H);
  }

  _bound(o) {
    if (o.stain) { const r = o.r + 1; return [o.x - r, o.y - r, o.x + r, o.y + r]; }
    const S = o.spr, r = S ? Math.max(S.w, S.h) * 0.5 * (o.ks || 1) / S.ppu + 2.5 : o.s * 2 + 3;
    return [o.x - r, o.y - r, o.x + r, o.y + r];
  }

  _bakeOne(g, o) {
    if (o.stain) { g.globalAlpha = o.a * o.q; g.drawImage(this._blob(o.col), o.x - o.r, o.y - o.r, o.r * 2, o.r * 2); }
    else this._piece(g, o.x, o.y, o, o.q, 0);
  }
  _bake(o) {
    const g = this.dctx;
    this._board(g);
    this._bakeOne(g, o);
    g.globalAlpha = 1;
  }

  /** 바닥 조각 그림의 한 구역(판px [x0,y0,x1,y1])만 지우고 다시 그린다 */
  _redraw(b) {
    const t0 = performance.now();
    const g = this.dctx, R = this.resting;
    const x0 = Math.floor(b[0]) - 1, y0 = Math.floor(b[1]) - 1, w = Math.ceil(b[2] - b[0]) + 3, h = Math.ceil(b[3] - b[1]) + 3;
    g.save();
    this._board(g);
    g.beginPath(); g.rect(x0, y0, w, h); g.clip();
    g.clearRect(x0, y0, w, h);
    for (const o of R) {
      const q = this._bound(o);
      if (q[2] < x0 || q[0] > x0 + w || q[3] < y0 || q[1] > y0 + h) continue;
      this._bakeOne(g, o);
    }
    g.restore(); g.globalAlpha = 1;
    this.stats.bakeMs = performance.now() - t0;
  }

  rebake() {
    const t0 = performance.now();
    const g = this.dctx;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.dcv.width, this.dcv.height);
    this._board(g);
    for (const o of this.resting) this._bakeOne(g, o);
    g.globalAlpha = 1;
    this.stats.bakeMs = performance.now() - t0;
  }

  draw() {
    const t0 = performance.now();
    const g = this.ctx;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.cv.width, this.cv.height);
    this._board(g);
    for (const o of this.p) {
      if (o.t === 'solid' || o.t === 'fade' || o.t === 'rest' || o.t === 'lift') {
        const a = o.t === 'fade' || o.t === 'lift' ? Math.max(0, Math.min(1, o.life * 2)) : o.t === 'rest' ? Math.min(1, o.life * o.dur) : 1;
        this._piece(g, o.x, o.y, o, a, o.z);
      } else if (o.t === 'puff') {
        // 피어올랐다 가라앉으며 옅어진다
        g.globalAlpha = Math.max(0, o.a * o.life * Math.min(1, (1 - o.life) * 8 + 0.25));
        g.drawImage(this._blob(o.col), o.x - o.r, o.y - o.r, o.r * 2, o.r * 2);
      } else if (o.t === 'streak') {
        const sp = Math.hypot(o.vx, o.vy) || 1;
        g.globalAlpha = 1; g.strokeStyle = o.col + (o.a * o.life).toFixed(3) + ')'; g.lineWidth = o.w; g.lineCap = 'round';
        g.beginPath(); g.moveTo(o.x, o.y); g.lineTo(o.x - o.vx / sp * o.len, o.y - o.vy / sp * o.len); g.stroke();
      } else if (o.t === 'drop') {
        // 작은 투명 물방울: 단색 하늘빛 점 대신 가장자리가 밝고 속이 비치는 렌즈 (그림자는 오른쪽 아래)
        const dr = o.r * 1.15, sp = this._dropSpr();
        if (o.wait > 0) continue;
        const al = 0.85 * Math.max(0, Math.min(1, o.life * 1.6)), yy = o.y - o.z * 0.5;
        if (o.sm) {
          // 분무 방울: 화면 속도 방향으로 살짝 길쭉 (최대 1.45배). 밝은 바탕(금·흰 석고)에서도 보이게
          // 오른쪽 아래로 아주 옅은 굴절 그림자를 먼저 깐다
          const svx = o.vx, svy = o.vy - o.vz * 0.5, ssp = Math.hypot(svx, svy);
          const st = Math.min(1.45, 1 + ssp / 900);
          g.globalAlpha = al * 0.22; g.fillStyle = 'rgb(28,36,44)';
          g.beginPath(); g.arc(o.x + dr * 0.35, yy + dr * 0.45, dr * 0.95, 0, TAU); g.fill();
          g.save(); g.translate(o.x, yy);
          if (st > 1.06) { g.rotate(Math.atan2(svy, svx)); g.scale(st, 1 / Math.sqrt(st)); }
          // 굴절 테: 밝은 바탕(흰 석고)에서 방울 가장자리가 어둡게 보인다
          g.globalAlpha = al * 0.5; g.strokeStyle = 'rgb(46,60,74)'; g.lineWidth = Math.max(0.3, dr * 0.32);
          g.beginPath(); g.arc(0, 0, dr * 0.82, 0, TAU); g.stroke();
          g.globalAlpha = al;
          g.drawImage(sp, -dr, -dr, dr * 2, dr * 2); g.restore();
          // 빛 맺힘: 왼쪽 위의 아주 작은 흰 점 (어두운 흙 위에서도 알알이 보인다)
          g.globalAlpha = al * 0.9; g.fillStyle = '#fff';
          const hs = Math.max(0.35, dr * 0.42); g.fillRect(o.x - dr * 0.35 - hs * 0.5, yy - dr * 0.4 - hs * 0.5, hs, hs);
          continue;
        }
        g.globalAlpha = al;
        g.drawImage(sp, o.x - dr, yy - dr, dr * 2, dr * 2);
      } else if (o.t === 'bead') {
        // 닿은 자리의 작은 맺힘: 어두운 테 + 밝은 점, 곧 옅어지며 스민다
        const q = Math.min(1, o.life * 2), dr = o.r * 1.1;
        g.globalAlpha = 0.22 * q; g.fillStyle = 'rgb(28,36,44)';
        g.beginPath(); g.arc(o.x + dr * 0.3, o.y + dr * 0.35, dr, 0, TAU); g.fill();
        g.globalAlpha = 0.8 * q;
        g.drawImage(this._dropSpr(), o.x - dr, o.y - dr, dr * 2, dr * 2);
      } else if (o.t === 'ring') {
        const q = 1 - o.life, r = o.r0 + (o.r1 - o.r0) * (1 - (1 - q) * (1 - q));
        if (o.sonic) {
          // 진동 고리: 푸른빛, 가장자리가 잘게 떨린다
          g.globalAlpha = o.a * o.life; g.strokeStyle = '#c9ebff'; g.lineWidth = 1.4;
          const n = 72, amp = 1.3 * o.life, ph = o.ph + q * 40;
          g.beginPath();
          for (let k = 0; k <= n; k++) {
            const an = k / n * TAU, rr = r + Math.sin(an * 9 + ph) * amp;
            const px = o.x + Math.cos(an) * rr, py = o.y + Math.sin(an) * rr * 0.82;
            if (k === 0) g.moveTo(px, py); else g.lineTo(px, py);
          }
          g.closePath(); g.stroke();
        } else {
          g.globalAlpha = o.a * o.life; g.strokeStyle = '#f2fbff'; g.lineWidth = 1.2;
          g.beginPath(); g.ellipse(o.x, o.y, r, r * 0.82, 0, 0, TAU); g.stroke();
        }
      } else if (o.t === 'mote') {
        // 떠는 가루: 위치를 고주파로 흔든다
        const k = 1.6 * o.life;
        g.globalAlpha = Math.min(1, o.life * 1.6) * 0.85; g.fillStyle = css(o.col, o.k);
        g.fillRect(o.x + Math.sin(o.ph) * k - o.r * 0.5, o.y + Math.cos(o.ph * 1.31) * k - o.r * 0.5, o.r, o.r);
      } else if (o.t === 'gild') {
        // 얇은 박이 돌며 빛을 받는 순간만 밝다 (|cos| 의 높은 거듭제곱 → 짧고 드문 빛 맺힘)
        const tw = Math.abs(Math.cos(o.ph)), glint = o.tw ? Math.pow(tw, 14) : 0;
        const k = 0.62 + 0.38 * tw + glint * 0.55;
        const fade = Math.min(1, o.life * 3) * Math.min(1, (1 - o.life) * 10 + 0.3);
        const yy = o.y - o.z * 0.55, s = o.s, sy = s * (0.35 + 0.65 * Math.abs(Math.sin(o.ph * 0.73 + o.sw)));   // 도는 박: 납작해졌다 펴졌다
        g.globalAlpha = fade * 0.9; g.fillStyle = css(o.col, k);
        g.fillRect(o.x - s * 0.5, yy - sy * 0.5, s, sy);
        if (glint > 0.25) {   // 빛 맺힘: 같은 자리에 아주 작은 따뜻한 흰 점 하나
          g.globalAlpha = fade * glint * 0.7; g.fillStyle = 'rgb(255,244,214)';
          const q = s * 0.55; g.fillRect(o.x - q * 0.5, yy - q * 0.5, q, q);
        }
      } else if (o.t === 'fall') {
        // 떨어지면서 조금 길쭉해지는 물방울과 그 아래 작아지는 그림자
        const q = 1 - o.life, y = o.y - o.h * 0.55 * (1 - q * q);
        g.globalAlpha = 0.25 * q; g.fillStyle = SHADOW;
        g.beginPath(); g.ellipse(o.x + 2, o.y + 2, 2.2, 1.6, 0, 0, TAU); g.fill();
        g.globalAlpha = 0.85; g.fillStyle = '#d6eeff';
        g.beginPath(); g.ellipse(o.x, y, 2.4, 2.4 + q * 1.6, 0, 0, TAU); g.fill();
        g.fillStyle = '#ffffff'; g.globalAlpha = 0.9;
        g.beginPath(); g.arc(o.x - 0.8, y - 0.8, 0.8, 0, TAU); g.fill();
      } else if (o.t === 'star') {
        // 흐린 빛 맺힘: 부드러운 원 하나 (밝기만 잠깐 올랐다 내린다)
        const k = Math.sin(Math.PI * (1 - o.life));
        g.globalAlpha = 0.55 * k;
        const r = o.r * (0.7 + 0.3 * k);
        g.drawImage(this._glow(), o.x - r * 2, o.y - r * 2, r * 4, r * 4);
      }
    }
    // 여기부터는 스테이지 px (물줄기, 그리고 game.js 가 이어서 그리는 도구·표식)
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this._drawStream(g);
    g.globalAlpha = 1;
    this.stats.drawMs = performance.now() - t0;
  }

  /** 도구 스프라이트. sprite: {img, shadow, pivot:[x,y]} */
  drawSprite(sprite, x, y, angle, scale, lift = 0, alpha = 1, flip = false) {
    const g = this.ctx;
    if (!sprite || !sprite.img) return;
    const [pvx, pvy] = sprite.pivot, size = sprite.size;
    if (sprite.shadow) {
      g.save();
      g.globalAlpha = 0.3 * alpha * Math.max(0.35, 1 - lift / 90);
      g.translate(x + 5 + lift * 0.45, y + 7 + lift * 0.6); g.rotate(angle); g.scale(flip ? -scale : scale, scale);
      g.drawImage(sprite.shadow, -pvx, -pvy, size, size);
      g.restore();
    }
    g.save();
    g.globalAlpha = alpha;
    g.translate(x, y - lift * 0.25); g.rotate(angle); g.scale(flip ? -scale : scale, scale);
    g.drawImage(sprite.img, -pvx, -pvy, size, size);
    g.restore();
    g.globalAlpha = 1;
  }
}

/** 도구의 표시등 빛 (초음파 세척기의 푸른 링). k 0..1 = 밝기 */
export function drawGlow(g, x, y, radius, k, rgb = '110,190,255') {
  if (k <= 0.01) return;
  g.save();
  g.globalCompositeOperation = 'lighter';
  const gr = g.createRadialGradient(x, y, 0, x, y, radius);
  gr.addColorStop(0, `rgba(${rgb},${(0.85 * k).toFixed(3)})`); gr.addColorStop(0.35, `rgba(${rgb},${(0.3 * k).toFixed(3)})`); gr.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = gr; g.beginPath(); g.arc(x, y, radius, 0, TAU); g.fill();
  g.restore();
}

/** 스프라이트 이미지에서 흐릿한 그림자용 실루엣을 만든다 */
// 그림자 색: 검정이 아니라 셰이더의 그늘색과 같은 남보라 (도구·파편·물방울 공통)
const SHADOW = '#1d1233';

export function makeShadow(img) {
  const c = document.createElement('canvas'); c.width = c.height = 96;
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, 96, 96);
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = SHADOW; g.fillRect(0, 0, 96, 96);
  // 한 번 더 줄였다 늘려 번지게
  const c2 = document.createElement('canvas'); c2.width = c2.height = 48;
  const g2 = c2.getContext('2d'); g2.imageSmoothingQuality = 'high'; g2.drawImage(c, 0, 0, 48, 48);
  return c2;
}

/** 에셋이 없을 때 쓰는 임시 도구 그림 (768 규격) */
export function placeholderTool(id) {
  const c = document.createElement('canvas'); c.width = c.height = 768;
  const g = c.getContext('2d');
  g.lineCap = 'round';
  if (id === 'hammer') {
    g.strokeStyle = '#9a6b3c'; g.lineWidth = 34; g.beginPath(); g.moveTo(250, 470); g.lineTo(700, 470); g.stroke();
    g.fillStyle = '#b98654'; g.fillRect(160, 380, 140, 180);
    return { img: c, pivot: [230, 560], size: 768 };
  }
  if (id === 'sponge') {
    g.fillStyle = '#e6c84a'; g.beginPath(); g.roundRect(174, 234, 420, 300, 40); g.fill();
    return { img: c, pivot: [384, 384], size: 768 };
  }
  const tip = { img: c, pivot: [154, 614], size: 768 };
  const line = (x0, y0, x1, y1, w, col) => { g.strokeStyle = col; g.lineWidth = w; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); };
  if (id === 'dualpick' || id === 'dualpick_brush') {
    // 빨간 플라스틱 막대: 한쪽은 뾰족한 정, 반대쪽은 짧은 솔
    const brushAtTip = id === 'dualpick_brush';
    line(200, 568, 610, 158, 30, '#c23a2e');
    line(214, 552, 600, 166, 8, '#e0675a');
    const pick = brushAtTip ? [[640, 128], [700, 68]] : [[154, 614], [214, 554]];
    const bru = brushAtTip ? [[154, 614], [214, 554]] : [[640, 128], [700, 68]];
    g.fillStyle = '#d9d2c4'; g.beginPath(); g.moveTo(pick[0][0], pick[0][1]); g.lineTo(pick[1][0] + 14, pick[1][1] + 14); g.lineTo(pick[1][0] - 14, pick[1][1] - 14); g.closePath(); g.fill();
    line(bru[0][0], bru[0][1], bru[1][0], bru[1][1], 46, '#3a2f28');
    line(bru[0][0], bru[0][1], bru[1][0], bru[1][1], 20, '#5b4c40');
    return tip;
  }
  if (id === 'hand') {
    // 팔은 우상단, 검지 끝이 작업점
    line(330, 440, 720, 50, 150, '#d7a57f');
    g.fillStyle = '#e2b28c'; g.beginPath(); g.ellipse(330, 440, 110, 90, -Math.PI / 4, 0, Math.PI * 2); g.fill();
    line(166, 602, 300, 468, 40, '#e8bb96');
    line(250, 600, 350, 500, 36, '#dcac88');
    g.fillStyle = '#f4d9c5'; g.beginPath(); g.ellipse(168, 600, 14, 11, -Math.PI / 4, 0, Math.PI * 2); g.fill();
    return tip;
  }
  if (id === 'dropper') {
    line(160, 608, 470, 298, 26, 'rgba(210,235,250,0.75)');
    line(166, 602, 460, 308, 6, 'rgba(255,255,255,0.9)');
    line(480, 288, 640, 128, 74, '#2a2a2c');
    line(486, 282, 630, 138, 22, '#4a4a4e');
    return tip;
  }
  if (id === 'water') {
    // 기울인 유리컵: 주둥이가 작업점
    g.save(); g.translate(330, 440); g.rotate(-Math.PI / 4);
    g.fillStyle = 'rgba(200,226,242,0.55)'; g.beginPath(); g.roundRect(-110, -150, 220, 300, 26); g.fill();
    g.fillStyle = 'rgba(120,175,215,0.6)'; g.beginPath(); g.roundRect(-104, -150, 208, 150, 20); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.85)'; g.lineWidth = 8; g.beginPath(); g.roundRect(-110, -150, 220, 300, 26); g.stroke();
    g.restore();
    line(154, 614, 230, 538, 18, 'rgba(255,255,255,0.8)');
    return tip;
  }
  if (id === 'wetbrush') {
    line(250, 518, 660, 108, 30, '#6b3a20');
    line(220, 548, 260, 508, 44, '#b9a46a');
    line(154, 614, 222, 546, 40, '#3c2e22');
    line(150, 618, 200, 568, 18, '#2a2019');
    return tip;
  }
  const colors = { chisel: '#70757c', woodchisel: '#c9a36b', nail: '#9aa0a8', knife: '#b8bcc4', brush: '#8a4b2a', blower: '#222', drill: '#444a55', wirebrush: '#a67c4a' };
  g.strokeStyle = colors[id] || '#888'; g.lineWidth = id === 'nail' ? 16 : id === 'blower' || id === 'water' ? 90 : 34;
  g.beginPath(); g.moveTo(190, 578); g.lineTo(660, 108); g.stroke();
  g.strokeStyle = id === 'brush' ? '#d8c39a' : id === 'blower' ? '#c9a23a' : '#d9dde2'; g.lineWidth = id === 'brush' ? 40 : 14;
  g.beginPath(); g.moveTo(154, 614); g.lineTo(210, 558); g.stroke();
  return { img: c, pivot: [154, 614], size: 768 };
}
