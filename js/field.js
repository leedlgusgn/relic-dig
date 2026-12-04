// 굴착 격자 시뮬레이션.
// S: 칸마다 [H 물질 높이, D 가루, W 젖음, G 유물 손상] (Float32 x4, 텍스처로 그대로 올린다)
// A: 유물 높이(고정), H0: 처음 블록 높이, P: 자갈 마스크
import { N, dmgScaleOf, breakAtOf } from './kits.js';
import { MATERIALS } from './materials.js';
import { compat, effectiveness, absorbOf, STEEL } from './compat.js';
import { relicAbsorbOf } from './kits.js';
import { buildVoronoi, mulberry32, valueNoise } from './noise.js';

// 금속 껍질 타격 단계 (2026-12-01 총괄 승인, 금속 물성에 한한 수치)
export const METAL_DENTS = 3;            // 뚫리기 전에 찌그러지는 횟수
export const METAL_DENT_DEPTH = 0.011;   // 찌그러짐 한 번의 깊이 (hN, 가운데 기준 약 0.0065 내려감)
export const METAL_PIERCE_R = 1.25;
const METAL_WEAR = [0.012, 0.024];      // 긁기·갈기: 칸별 누적 작업량(hN)이 이만큼 될 때까지 찌그러짐 → 금 → 그 뒤 뚫림      // 뚫릴 때 반경 배수
export const EPS = 0.006;   // 유물 위 덮개가 이보다 얇으면 "드러남"
const UNDER = 0.008;        // 유물 칸의 바닥은 유물 표면보다 살짝 아래
// 블록 바닥 두께 (_buildFloor): 처음 높이의 12% 와 (가장 낮은 유물 높이 - 0.03) 중 낮은 쪽. 8개 키트 유물 최저 높이 0.16~0.44 → 바닥 약 0.06~0.11
export const FLOOR_FRAC = 0.12, FLOOR_GAP = 0.03;
const POCKET_DIP = 0.025, POCKET_KEEP = 0.035;   // 떼어낸 자국: 유물 바닥보다 최대 0.025 눌림, 바닥 두께 위로 최소 0.035 남김 (removePiece)
const WALL = [2, 7], WALL_KEEP = 0.8;   // 블록 바깥 경계에서 2칸까지는 원래 높이의 80% 를 남기고, 7칸에 걸쳐 바닥 두께로 낮아진다
const SCALE_RANK = { coarse: 0, medium: 1, fine: 2 };
const RANK_NAME = ['coarse', 'medium', 'fine'];
// 떼어내기 기준 (2026-12-01 완화: 눈으로 보기에 다 팠으면 뜨게)
export const FOUND_FRAC = 0.84;  // 유물 몸통이 이만큼 드러나야 떼어낼 수 있다 (전 0.9)
export const CLEAN_DUST = 0.45;  // 몸통 칸의 먼지가 이보다 얇으면 '드러남'으로 센다 (전 0.22)
export const DUST_MEAN_MAX = 0.05;   // 유물 위 평균 먼지(D)
export const DUST_SPOT_MAX = 0.03;   // 먼지 얼룩(D>0.12) 칸 비율
export const RIM_FRAC = 0.58;        // 둘레 2~4칸 중 유물 가장자리 높이 이하로 파인 비율 (전 0.85)
export const RIM_FRAC_FLOW = 0.45;   // 흘러내리는 물성(모래·흙)이 있는 키트는 더 느슨하게
export const RIM_SLACK = 0.012;      // 둘레 흙이 유물 가장자리보다 이만큼까지 높아도 '파였다'로 본다
export const DMG_LEVELS = [90, 170, 220];
export const STRIKE_DMG_CAP = 95;   // 타격 1회가 유물 하나에 더하는 ΣG 상한 (망치: 1회 주의 · 2회 위험 · 3회 깨짐)
export const SCRAPE_DMG_CAP = 40;   // 긁기·갈기 0.3초 구간당 상한   // 유물별 손상 합(ΣG, 칸 단위): 주의 · 위험 · 깨짐
export const WMAX = 1.6;     // W 가 1 을 넘으면 고인 물(웅덩이). 물성의 젖음은 1 로 본다
const w1 = (w) => (w > 1 ? 1 : w);
// 얇은 덮개 예외(붓·바람이 효율과 상관없이 아주 얇은 막을 조금 깎음)를 받지 못하는 단단한·매끈한 물성
const NO_THIN = new Set(['metal', 'paint', 'stone', 'sandstone', 'rust', 'gravel']);
const THIN_FILM = 0.03, THIN_FILM_RATE = 0.0035, THIN_HARD = new Set(['sandstone', 'stone']);
// 긁힘(Z) 결과의 물성: 파편 연출(fx.js)이 덩어리 대신 고운 가루만 내도록 표시를 단 사본 (id·effCol 등은 그대로)
const SCRATCH = new WeakMap();
const scratchOf = (m) => { let s = SCRATCH.get(m); if (!s) { s = { ...m, scratch: true }; SCRATCH.set(m, s); } return s; };
// 긁기 속도 상한 (칸/초): 효율이 낮을수록 도구 끝이 표면에서 미끄러져, 그보다 빨리 문질러도 더 깎이지 않는다.
// 효율 SCRAPE_V_E[0] 이하 = SCRAPE_V[0], SCRAPE_V_E[1] 이상 = SCRAPE_V[1], 사이는 부드럽게 (2026-12-03 허들, 조선 백자 마른 석고 × 나무 정 끌기 실측)
export const SCRAPE_V = [320, 1800], SCRAPE_V_E = [0.3, 0.85];
export function scrapeVcap(e) { const t = Math.max(0, Math.min(1, (e - SCRAPE_V_E[0]) / (SCRAPE_V_E[1] - SCRAPE_V_E[0]))); return SCRAPE_V[0] + (SCRAPE_V[1] - SCRAPE_V[0]) * t * t * (3 - 2 * t); }
// 분무기의 고운 물이 깊이 스며 오래 가는 물성 (흡수하는 굳은 물성). 마를 때 soak 만큼 늦게 마른다
const SPRAY_SOAK = new Set(['plaster', 'softplaster', 'sandstone']);
// 긁기 속도 상한의 예외 (2026-12-03 보완): 쇠 끝 도구(정·못·칼·와이어 브러시·조각기)로 단단한 물성(사암·암석·자갈)을 긁는 것은 '맞는 도구'다.
// 허들의 뜻은 '안 맞는 도구로 마른 채 빨리 문지르기'를 늦추는 것이므로 여기에는 상한을 걸지 않는다 (사용자 지적: 보석 키트를 못으로 긁었더니 거의 안 파임)
const HARD_COLS = new Set(['sandstone', 'stone', 'gravel']);
const SOAK_SLOW = 0.65;   // soak 1 일 때 마르는 속도를 이만큼 줄인다 (물컵만 부은 석고보다 오래 젖어 있다)
// 젖어 뭉개지며 긁힌 흙이 홈 양옆 둔덕으로 밀리는 몫 (전 0.45). 2026-12-03 허들: 적신 흙이 마른 흙보다 잘 파이게 (밀려난 흙을 다시 긁느라 젖은 효율이 깎여 먹히던 문제)
const SMEAR_PUSH = 0.28;
const thinOK =(c, m) => c.eff > 0 || (c.react === 'U' && !NO_THIN.has(m.effCol || m.id));

export class Field {
  constructor(kit, built, seed = 1) {
    this.kit = kit;
    // 손상 배율: 유물에 들어가는 모든 손상과 1회·구간 상한에 곱한다 (난이도가 높을수록 민감)
    this.dmgScale = dmgScaleOf(kit);
    // 난이도별 깨짐 기준 (2026-12-03): 게이지 식(1 − 0.5·손상/220)은 그대로 두고, 깨지는 손상 합만 옮긴다 → 게이지가 breakAt 에 닿는 순간 깨진다.
    // 주의·위험 단계도 같은 비율. 1회 타격·긁기 상한도 같이 줄여 어느 난이도든 망치 한 방에 바로 깨지지는 않게 한다(주의 → 위험 → 깨짐 순서 유지).
    { const k = (1 - breakAtOf(kit)) / 0.5; this.dmgLevels = DMG_LEVELS.map((v) => v * k); this.capK = Math.min(1, k); }
    this.A = built.A; this.mask = built.mask; this.H0 = built.H0; this.P = built.P;
    this.piece = built.piece; this.nPieces = built.nPieces || 0;
    this.pTot = new Int32Array(Math.max(1, this.nPieces)); this.pClean = new Int32Array(Math.max(1, this.nPieces));
    for (let i = 0; i < N * N; i++) if (this.piece && this.piece[i] >= 0) this.pTot[this.piece[i]]++;
    // 발견 판정용 '몸통' 칸: 가장자리 얇은 테두리(유물 높이가 그 유물 최고 높이의 15% 미만이거나,
    // 2칸 안에 유물 밖이 있는 칸)는 빼고 센다. 테두리는 흙이 흘러내려 끝까지 깨끗하기 어렵다.
    this.core = new Uint8Array(N * N);
    this.pCore = new Int32Array(Math.max(1, this.nPieces));
    if (this.piece && this.nPieces) {
      const maxA = new Float32Array(this.nPieces);
      for (let i = 0; i < N * N; i++) { const p = this.piece[i]; if (p >= 0 && this.A[i] > maxA[p]) maxA[p] = this.A[i]; }
      for (let y = 2; y < N - 2; y++) for (let x = 2; x < N - 2; x++) {
        const i = y * N + x, p = this.piece[i];
        if (p < 0 || !this.mask[i] || this.A[i] < maxA[p] * 0.15) continue;
        if (!this.mask[i - 2] || !this.mask[i + 2] || !this.mask[i - 2 * N] || !this.mask[i + 2 * N]) continue;
        this.core[i] = 1; this.pCore[p]++;
      }
      // 아주 작은 유물이라 몸통이 거의 없으면 유물 칸 전체로 센다
      for (let p = 0; p < this.nPieces; p++) if (this.pCore[p] < 40) { this.pCore[p] = 0; for (let i = 0; i < N * N; i++) if (this.piece[i] === p && this.mask[i]) { this.core[i] = 1; this.pCore[p]++; } }
    }
    const S = this.S = new Float32Array(N * N * 4);
    for (let i = 0; i < N * N; i++) S[i * 4] = this.H0[i];
    this._buildFloor();
    this.gone = new Uint8Array(Math.max(1, this.nPieces));   // 떼어낸 유물
    this._buildRings();
    this.rng = mulberry32(seed * 977 + 3);
    this.rnd = new Float32Array(N * N);
    for (let i = 0; i < N * N; i++) this.rnd[i] = this.rng();

    this.mats = kit.mats.map((m) => ({ ...MATERIALS[m.id], ...m }));
    const L = kit.layers || {};
    this.skin = L.skin || null; this.crust = L.crust || null;
    this.deep = L.deep || null; this.pebble = L.pebble || null;
    this.hasFlow = this.mats.some((m) => m.flow > 0);
    this._buildPocket();

    this.vor = {
      coarse: buildVoronoi(N, 15, seed + 1),
      medium: buildVoronoi(N, 9, seed + 2),
      fine: buildVoronoi(N, 5, seed + 3),
    };
    // 보로노이 셀 경계를 노이즈로 흔든다: 곧은 마디로 꺾이는 다각형 윤곽 대신 들쭉날쭉한 조개껍질 모양 파단선 (총괄 지적 2026-12-02)
    this._warpVor(this.vor.coarse, 4.2, seed + 11);
    this._warpVor(this.vor.medium, 2.8, seed + 12);
    this._warpVor(this.vor.fine, 1.7, seed + 13);
    const maxCount = this.vor.fine.count;
    this.selStamp = new Int32Array(maxCount);
    this.selH = new Float32Array(maxCount);
    this.selTx = new Float32Array(maxCount);
    this.selTy = new Float32Array(maxCount);
    this.stamp = 0;

    let cnt = 0;
    for (let i = 0; i < N * N; i++) if (this.mask[i]) cnt++;
    this.maskIdx = new Int32Array(cnt);
    for (let i = 0, k = 0; i < N * N; i++) if (this.mask[i]) this.maskIdx[k++] = i;

    this.dirty = { x0: 0, y0: 0, x1: N - 1, y1: N - 1 };
    this.flowRect = null; this.flowIdle = 0;
    this.dryAcc = 0; this.anyWet = false;
  }

  _warpVor(v, amp, sd) {
    const id = v.id, out = new Int32Array(N * N), f1 = 1 / (v.cell * 0.9), f2 = f1 * 2.7;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const dx = (valueNoise(x * f1, y * f1, sd) - 0.5) * 2 * amp + (valueNoise(x * f2, y * f2, sd + 5) - 0.5) * amp * 0.7;
      const dy = (valueNoise(x * f1, y * f1, sd + 3) - 0.5) * 2 * amp + (valueNoise(x * f2, y * f2, sd + 8) - 0.5) * amp * 0.7;
      const xx = Math.max(0, Math.min(N - 1, Math.round(x + dx))), yy = Math.max(0, Math.min(N - 1, Math.round(y + dy)));
      out[y * N + x] = id[yy * N + xx];
    }
    v.id = out;
  }

  staticData() {
    const d = new Float32Array(N * N * 4);
    for (let i = 0; i < N * N; i++) {
      // 네 번째 채널: 유물 옆 완충층(crust.side)의 윗면 높이 (없으면 0). 셰이더가 matIdx 와 같은 규칙으로 쓴다
      d[i * 4] = this.A[i]; d[i * 4 + 1] = this.H0[i]; d[i * 4 + 2] = this.P[i]; d[i * 4 + 3] = this.pocket ? this.pocket[i] : 0;
    }
    return d;
  }

  mark(x0, y0, x1, y1) {
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(N - 1, Math.ceil(x1)); y1 = Math.min(N - 1, Math.ceil(y1));
    if (x1 < x0 || y1 < y0) return;
    const d = this.dirty;
    if (!d) this.dirty = { x0, y0, x1, y1 };
    else { d.x0 = Math.min(d.x0, x0); d.y0 = Math.min(d.y0, y0); d.x1 = Math.max(d.x1, x1); d.y1 = Math.max(d.y1, y1); }
  }
  takeDirty() { const d = this.dirty; this.dirty = null; return d; }

  markFlow(x0, y0, x1, y1) {
    if (!this.hasFlow) return;
    const f = this.flowRect;
    if (!f) this.flowRect = { x0, y0, x1, y1 };
    else { f.x0 = Math.min(f.x0, x0); f.y0 = Math.min(f.y0, y0); f.x1 = Math.max(f.x1, x1); f.y1 = Math.max(f.y1, y1); }
    this.flowIdle = 0;
  }

  matIdx(i, h) {
    if (this.crust && (this.mask[i] ? h < this.A[i] + this.crust.t : this.pocket !== null && h < this.pocket[i])) return this.crust.mat;
    if (this.pebble && this.P[i] > this.pebble.thr) return this.pebble.mat;
    if (this.skin && this.H0[i] - h < this.skin.t) return this.skin.mat;
    if (this.deep && h < this.deep.below) return this.deep.mat;
    return 0;
  }
  floorAt(i) { return this.mask[i] ? this.A[i] - UNDER : this.F[i]; }
  /** (cx,cy) 가 블록 바닥 두께 F 에 닿은 자리인가 (블록 안, 유물 칸 아님). 도구가 더 깎을 수 없다는 반응을 줄 때 쓴다 */
  atFloor(cx, cy) {
    const x = Math.max(0, Math.min(N - 1, Math.round(cx))), y = Math.max(0, Math.min(N - 1, Math.round(cy))), i = y * N + x;
    return !this.mask[i] && this.H0[i] >= 0.02 && this.S[i * 4] <= this.F[i] + 0.003;
  }
  /** h → nh 로 깎을 때 그중 겉 껍질(skin) 층에 해당하는 두께 (파편 색을 껍질/속 물성으로 나누는 데 쓴다) */
  _skinPart(i, h, nh) {
    if (!this.skin) return 0;
    const top = this.H0[i], bot = top - this.skin.t;
    return Math.max(0, Math.min(h, top) - Math.max(nh, bot));
  }

  /**
   * 블록 바닥 두께 F (사용자 지시 2026-12-02: "이렇게 뚫려 버리는 게 말이 안 되는데"):
   * 어떤 도구·물·흘러내림으로도 이 높이 아래로는 깎이지 않는다 → 블록에 구멍이 나 테이블이 보이는 일이 없다.
   * F = 처음 높이 H0 의 FLOOR_FRAC, 단 그 키트에서 가장 낮은 유물 높이보다 FLOOR_GAP 아래 (떼어내기 둘레 조건을 늘 채울 수 있게).
   * 블록 바깥 경계(H0 → 0) 안쪽 WALL 칸은 원래 높이에 가깝게 남겨 가장자리 벽이 된다.
   */
  _buildFloor() {
    const H0 = this.H0, F = this.F = new Float32Array(N * N);
    let minA = Infinity;
    for (let i = 0; i < N * N; i++) if (this.mask[i] && this.A[i] < minA) minA = this.A[i];
    const cap = Number.isFinite(minA) ? Math.max(0, minA - FLOOR_GAP) : Infinity;
    // 블록 밖(H0 < 0.02)에서 떨어진 거리 (WALL 칸까지)
    const dist = new Uint8Array(N * N).fill(255);
    let front = [];
    for (let i = 0; i < N * N; i++) if (H0[i] < 0.02) { dist[i] = 0; front.push(i); }
    for (let d = 1; d <= WALL[1] && front.length; d++) {
      const nx = [];
      for (const i of front) {
        const x = i % N, y = (i / N) | 0;
        for (const j of [x > 0 ? i - 1 : -1, x < N - 1 ? i + 1 : -1, y > 0 ? i - N : -1, y < N - 1 ? i + N : -1]) if (j >= 0 && dist[j] === 255) { dist[j] = d; nx.push(j); }
      }
      front = nx;
    }
    for (let i = 0; i < N * N; i++) {
      if (H0[i] < 0.02) continue;
      let f = Math.min(H0[i] * FLOOR_FRAC, cap);
      const d = dist[i];
      if (d <= WALL[1] && !this.mask[i]) { const t = Math.max(0, Math.min(1, (d - WALL[0]) / (WALL[1] - WALL[0]))); f = Math.max(f, H0[i] * (WALL_KEEP + (FLOOR_FRAC - WALL_KEEP) * t * t * (3 - 2 * t))); }
      F[i] = Math.min(f, H0[i]);
    }
  }

  /** 그 지점의 표면 정보 */
  info(cx, cy) {
    const x = Math.max(0, Math.min(N - 1, Math.round(cx))), y = Math.max(0, Math.min(N - 1, Math.round(cy)));
    const i = y * N + x, h = this.S[i * 4];
    const matter = h > this.floorAt(i) + UNDER + 0.002;
    return {
      matter, art: !!this.mask[i], exposed: !!this.mask[i] && h <= this.A[i] + EPS,
      mat: this.mats[matter ? this.matIdx(i, h) : 0], wet: w1(this.S[i * 4 + 2]), puddle: Math.max(0, this.S[i * 4 + 2] - 1), dust: this.S[i * 4 + 1],
    };
  }

  // ───────────────────────── 타격 ─────────────────────────
  // ── 손상 상한 ──
  // 타격 한 번이 유물 하나에 더할 수 있는 손상 합(ΣG)은 STRIKE_DMG_CAP 까지 (넘으면 그 타격의 손상을 비례로 줄인다).
  // 긁기·갈기는 0.3초 구간마다 유물 하나에 SCRAPE_DMG_CAP 까지.
  _pendDmg(i, a) { if (a > 0) { this._pend.push(i); this._pendA.push(a); } }
  _flushDmg() {
    const S = this.S, pi = this._pend, pa = this._pendA;
    if (!pi.length) return;
    const n = Math.max(1, this.nPieces), want = new Float32Array(n + 1), CAP = STRIKE_DMG_CAP * this.dmgScale * this.capK;
    for (let k = 0; k < pi.length; k++) { const i = pi[k], p = this.piece[i]; const room = 1 - S[i * 4 + 3]; pa[k] = Math.min(pa[k] * this.dmgScale, room); want[p >= 0 ? p : n] += pa[k]; }
    for (let k = 0; k < pi.length; k++) {
      const i = pi[k], p = this.piece[i], w = want[p >= 0 ? p : n];
      const sc = p >= 0 && w > CAP ? CAP / w : 1;
      S[i * 4 + 3] = Math.min(1, S[i * 4 + 3] + pa[k] * sc);
    }
    pi.length = 0; pa.length = 0;
  }
  _scrDmg(i, a) {
    const p = this.piece[i], S = this.S;
    a *= this.dmgScale;
    if (p >= 0) {
      const b = this._scrBudget || (this._scrBudget = new Float32Array(Math.max(1, this.nPieces)).fill(SCRAPE_DMG_CAP * this.dmgScale * this.capK));
      a = Math.min(a, b[p], 1 - S[i * 4 + 3]); if (a <= 0) return; b[p] -= a;
    }
    S[i * 4 + 3] = Math.min(1, S[i * 4 + 3] + a);
  }
  /** game.js 가 매 프레임 부른다: 긁기·갈기 손상 예산을 0.3초마다 채운다 */
  tickDamage(dt) {
    this._scrT = (this._scrT || 0) + dt;
    if (this._scrT >= 0.3) { this._scrT = 0; if (this._scrBudget) this._scrBudget.fill(SCRAPE_DMG_CAP * this.dmgScale * this.capK); }
  }

  strike(cx, cy, tool, power = 1) {
    this._pend = this._pend || []; this._pendA = this._pendA || [];
    const res = this._strike(cx, cy, tool, power);
    this._flushDmg();
    return res;
  }

  _strike(cx, cy, tool, power = 1) {
    const S = this.S, rng = this.rng, tap = tool.tap;
    const res = { removed: 0, mat: null, blocked: false, hitArt: false, crater: false, r: tap.r, eff: 0, react: null };
    const xi = Math.max(0, Math.min(N - 1, Math.round(cx))), yi = Math.max(0, Math.min(N - 1, Math.round(cy)));
    const ci = yi * N + xi;
    const hC = S[ci * 4], wetC = S[ci * 4 + 2];
    const matterC = hC > this.floorAt(ci) + 0.002;
    const mC = this.mats[matterC ? this.matIdx(ci, hC) : 0];
    res.mat = mC;
    // 상성표: 이 도구로 이 물성을 쳤을 때의 효율과 반응 (js/compat.js)
    const cc = compat(tool, mC, wetC, 'tap');
    res.eff = cc.eff; res.react = cc.react;

    // 드러난 유물을 단단한 도구로 직접 쳤다
    if (!matterC && this.mask[ci] && tap.dmg > 0 && hC <= this.A[ci] + EPS) {
      const r = tap.r <= 8 ? 2.2 : Math.max(3, tap.r * 0.45);   // 가는 끝은 닿는 범위도 좁다
      this._forDisc(cx, cy, r, (i, fall) => {
        if (this.mask[i] && S[i * 4] <= this.A[i] + EPS) this._pendDmg(i, tap.dmg * power * 0.22 * fall);
      });
      res.hitArt = true;
    }
    // 효과 0: 튕김(B) 또는 자국만(M). 높이는 그대로
    if (matterC && (cc.eff <= 0.02 || cc.react === 'B' || cc.react === 'M' || cc.react === 'T' || cc.react === 'U')) {
      res.blocked = true; res.react = cc.react === 'M' ? 'M' : 'B';
      return res;
    }

    // 긁힘(Z): 깨지지 않고 도구 끝만큼 얕게 패이며 고운 가루가 조금 인다
    if (matterC && cc.react === 'Z') {
      const r = Math.max(2.5, tap.r * 0.35);
      this._strikeCrater(cx, cy, r, tap.depth * power, tool, res, true);
      this._forDisc(cx, cy, r * 1.6, (i, fall) => { this._addDust(i, 0.12 * fall * (mC.dust + 0.15) * (1 - w1(S[i * 4 + 2]))); });
      res.react = 'Z'; res.mat = scratchOf(mC);
      return res;
    }
    // 금속 껍질(metal)을 강철 끝으로 칠 때: 한 번에 뚫리지 않는다 (METAL_DENTS 회 찌그러진 뒤 다음 타격에 뚫림).
    //   1~2번째 = 움푹 찌그러짐(D, 파편 없음) → 3번째 = 금이 가며 얇은 조각이 조금 일어남(F) → 4번째 = 뚫림
    let pierce = false;
    // 망치(D: 찌그러짐)도 같은 단계를 밟는다 (QA D-08)
    if (matterC && mC.id === 'metal' && (cc.react === 'F' || cc.react === 'D')) {
      const stage = this._metalStage(cx, cy, tap.r);
      if (stage < METAL_DENTS) {
        this._strikeCrater(cx, cy, tap.r * 0.9, METAL_DENT_DEPTH * power, tool, res, true);
        res.react = stage < METAL_DENTS - 1 ? 'D' : 'F';
        res.metalStage = stage + 1;
        return res;
      }
      pierce = true;
    }
    if (pierce) {
      // 뚫림: 얇은 판이 각지게 갈라져 벗겨진다
      const R = tap.r * (0.85 + 0.3 * rng()) * METAL_PIERCE_R, depth = tap.depth * power * (0.85 + 0.3 * rng());
      res.react = 'F';
      this._strikeVoronoi(cx, cy, R, depth, tool, res, mC, matterC, hC, ci, power, 'F');
      return res;
    }
    // 뚫릴 때는 조금 넓게 벌어진다 (여러 번 쳐야 하는 만큼 한 번에 벗겨지는 넓이로 상쇄)
    const R = tap.r * (0.85 + 0.3 * rng()) * (pierce ? METAL_PIERCE_R : 1);
    const depth = tap.depth * power * (0.85 + 0.3 * rng());
    // 반응으로 경로를 고른다: 뭉개짐·찌그러짐·흘러내림 = 패임, 그 밖 = 보로노이 절단(각진 파단면).
    // 젖음 0.4~0.6 에서는 두 경로를 깊이로 섞어 덜컥거리지 않게 한다
    const crat = (r) => r === 'S' || r === 'D' || r === 'R' || r === 'W';
    let wCr = (crat(cc.dry) ? 1 - cc.wk : 0) + (crat(cc.wetR) ? cc.wk : 0);
    // 젖어 무른 물성(석고·흙·진흙·모래)은 보로노이 셀로 쪼개지지 않고 연속적으로 패인다: 셀 단위 박리가 유물 위에 '종잇조각 섬'을 남기던 문제 (총괄 지적 2026-12-02)
    if (mC.flow > 0 || mC.wetSoft <= 0.6) { const ws = Math.max(0, Math.min(1, (wetC - 0.3) / 0.3)); wCr = Math.max(wCr, ws); }
    if (wCr > 0.001) this._strikeCrater(cx, cy, R, depth * wCr, tool, res, cc.react === 'D');
    if (wCr < 0.999) this._strikeVoronoi(cx, cy, R, depth * (1 - wCr), tool, res, mC, matterC, hC, ci, power, cc.react);
    return res;
  }

  /** 그 자리의 금속 껍질이 지금까지 몇 번 찌그러졌는지 돌려주고, 이번 타격을 기록한다 */
  _metalStage(cx, cy, r) {
    const D = this.dent || (this.dent = new Uint8Array(N * N));
    let n = 0;
    this._forDisc(cx, cy, Math.max(2, r * 0.35), (i) => { if (D[i] > n) n = D[i]; });
    this._forDisc(cx, cy, r * 0.9, (i) => { if (D[i] < 250) D[i]++; });
    return n;
  }

  /** 깨지지 않는 반응(뭉개짐 S·찌그러짐 D): 움푹 패이고, 뭉개짐은 둘레가 밀려 올라온다 */
  _strikeCrater(cx, cy, R, depth, tool, res, dent) {
    const S = this.S;
    res.crater = true;
    const R2 = R * R;
    let removed = 0;
    this._forDisc(cx, cy, R, (i, fall) => {
      const i4 = i * 4, h = S[i4], fl = this.floorAt(i);
      if (h <= fl + 1e-4) return;
      const m = this.mats[this.matIdx(i, h)];
      const c = compat(tool, m, S[i4 + 2], 'tap');
      if (c.eff <= 0.02 || c.react === 'B' || c.react === 'M') return;
      // 찌그러짐은 얕게, 가장자리로 갈수록 완만하게
      const nh = Math.max(fl, h - depth * (dent ? 0.7 : 1.2) * Math.min(1.2, c.eff) * (dent ? fall * fall : fall));
      if (!dent) res.skinCut = (res.skinCut || 0) + this._skinPart(i, h, nh);
      removed += h - nh; S[i4] = nh;
    });
    res.removed += removed;
    if (removed > 0 && !dent) {
      // 둘레로 밀려 올라오는 몫: 흘러내리는 흙·모래·진흙은 55%, 젖은 석고처럼 흐르지 않는 물성은 눅눅한 부스러기로 떨어져 나가 20% 만 (2026-12-03 허들: 적신 석고를 정으로 쳤을 때 오히려 덜 파이던 문제)
      const add = removed * (res.mat && !(res.mat.flow > 0) ? 0.2 : 0.55) / (4.9 * R2 * 0.64);
      const Ro = R * 1.6;
      this._forBox(cx, cy, Ro, (i, x, y) => {
        const d = Math.hypot(x - cx, y - cy);
        if (d <= R || d >= Ro) return;
        if (this.mask[i] && S[i * 4] <= this.A[i] + EPS) return;   // 드러난 유물 위로는 밀어 올리지 않는다 (QA D-03)
        const w = Math.sin(Math.PI * (d - R) / (Ro - R));
        const base = Math.max(S[i * 4], this.mask[i] ? this.A[i] : 0);
        S[i * 4] = base + add * w;
      });
    }
    this.mark(cx - R * 1.7, cy - R * 1.7, cx + R * 1.7, cy + R * 1.7);
    this.markFlow(Math.floor(cx - R * 1.8), Math.floor(cy - R * 1.8), Math.ceil(cx + R * 1.8), Math.ceil(cy + R * 1.8));
  }

  /** 깨지는 반응(조각 C·벗겨짐 F·가루 P·자갈 K): 보로노이 셀 단위 평면 절단 → 각진 파단면 */
  _strikeVoronoi(cx, cy, R, depth, tool, res, mC, matterC, hC, ci, power, react) {
    const S = this.S, rng = this.rng, tap = tool.tap;
    // 벗겨짐은 얕고 잘게, 가루는 잘게 + 가루 많이
    if (react === 'F') depth *= 0.6;
    const fineR = react === 'F' || react === 'P';
    const rank = fineR ? 2 : react === 'K' ? 1 : Math.max(SCALE_RANK[tap.vor] ?? 0, SCALE_RANK[mC.chip] ?? 0);
    const vor = this.vor[RANK_NAME[rank]];
    const cell = vor.cell, gw = vor.gw;
    const stamp = ++this.stamp;
    // 한 번의 타격은 하나의 움푹한 그릇 모양으로 패이고, 셀마다 높이·기울기가 조금씩 달라 면이 각진다
    let maxHs = 0;
    const sel = (s) => {
      const sxi = Math.max(0, Math.min(N - 1, Math.round(vor.sx[s]))), syi = Math.max(0, Math.min(N - 1, Math.round(vor.sy[s])));
      maxHs = Math.max(maxHs, S[(syi * N + sxi) * 4]);
      this.selStamp[s] = stamp; this.selH[s] = (rng() - 0.5) * 0.5 * depth;
      const tilt = depth * 0.75 / cell;
      this.selTx[s] = (rng() - 0.5) * 2 * tilt; this.selTy[s] = (rng() - 0.5) * 2 * tilt;
    };
    let any = false;
    const gx0 = Math.max(0, Math.floor((cx - R) / cell)), gx1 = Math.min(gw - 1, Math.floor((cx + R) / cell) + 2);
    const gy0 = Math.max(0, Math.floor((cy - R) / cell)), gy1 = Math.min(gw - 1, Math.floor((cy + R) / cell) + 2);
    for (let gy = gy0; gy <= gy1; gy++) for (let gx = gx0; gx <= gx1; gx++) {
      const s = gy * gw + gx;
      const d = Math.hypot(vor.sx[s] - cx, vor.sy[s] - cy);
      if (d < R * (0.72 + 0.5 * rng())) { sel(s); any = true; }
      else if (d < R * 1.35 && rng() < 0.38) { sel(s); this.selH[s] = depth * (0.55 + 0.3 * rng()); }   // 가장자리의 얕게 떨어져 나간 면 (조개껍질 모양 파단)
    }
    if (!any) sel(vor.id[ci]);
    const href = matterC ? hC : maxHs;

    const pad = cell * 1.7;
    const x0 = Math.max(0, Math.floor(cx - R - pad)), x1 = Math.min(N - 1, Math.ceil(cx + R + pad));
    const y0 = Math.max(0, Math.floor(cy - R - pad)), y1 = Math.min(N - 1, Math.ceil(cy + R + pad));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = y * N + x, s = vor.id[i];
      if (this.selStamp[s] !== stamp) continue;
      const i4 = i * 4, h = S[i4], fl = this.floorAt(i);
      if (h <= fl + 1e-4) continue;
      const qd = Math.min(1.35, Math.hypot(x - cx, y - cy) / R);
      let target = href - depth * (1 - 0.5 * qd * qd) + this.selH[s]
        + this.selTx[s] * (x - vor.sx[s]) + this.selTy[s] * (y - vor.sy[s]) + (this.rnd[i] - 0.5) * 0.012;
      target = Math.max(target, h - depth * 1.7);
      if (target >= h) continue;
      const m = this.mats[this.matIdx(i, h)];
      const c = compat(tool, m, S[i4 + 2], 'tap');
      if (c.eff <= 0.02 || c.react === 'B' || c.react === 'M') continue;
      const e = c.eff;
      let nh = h - (h - target) * Math.min(1.2, e);
      if (nh < fl) {
        nh = fl;
        // 유물 표면보다 얼마나 깊이 파고들었는지에 비례해 흠집이 난다.
        // 덮개가 얇을 때 세게 치면 다치고, 딱 맞게 벗겨내면 다치지 않는다.
        if (this.mask[i] && tap.dmg > 0) {
          const over = (this.A[i] - target - 0.03) / 0.08;
          if (over > 0) {
            // 덮개를 깎다가 막 뚫은 칸은 크게 줄인다(덮개가 두꺼웠을수록 충격이 덮개에 먹힌다, QA D-01·D-02).
            // 가는 끝(반경 8칸 이하: 못·양끝 도구)은 충격이 좁아 더 줄인다. 드러난 칸을 직접 치는 손상(위 hitArt)은 그대로.
            const coverK = Math.max(0.12, 1 - (h - fl) / 0.035);
            const fineK = tap.r <= 8 ? 0.45 : 1;
            this._pendDmg(i, tap.dmg * power * 0.22 * Math.min(1, over) * (0.4 + this.rnd[i]) * coverK * fineK);   // 한 번의 총량은 STRIKE_DMG_CAP 로 묶인다
            res.hitArt = true;
          }
        }
      }
      res.skinCut = (res.skinCut || 0) + this._skinPart(i, h, nh);
      res.removed += h - nh; S[i4] = nh;
    }
    // 가루가 주변에 내려앉는다
    if (res.removed > 0 && mC.dust > 0) {
      const Rd = R * 1.8, k = mC.dust * 0.55 * (react === 'P' ? 1.8 : 1);
      this._forDisc(cx, cy, Rd, (i, fall) => {
        const i4 = i * 4;
        this._addDust(i, k * fall * (0.25 + this.rnd[i]) * (1 - w1(S[i4 + 2])));
      });
      this.mark(cx - Rd - 1, cy - Rd - 1, cx + Rd + 1, cy + Rd + 1);
    }
    this.mark(x0, y0, x1, y1);
    if (this.hasFlow) this.markFlow(x0 - 2, y0 - 2, x1 + 2, y1 + 2);
  }

  // ───────────────────────── 긁기 / 갈기 ─────────────────────────
  scrapeSeg(xa, ya, xb, yb, r, rate, dmg, tool, res) {
    const dist = Math.hypot(xb - xa, yb - ya);
    const steps = Math.max(1, Math.ceil(dist / Math.max(1, r * 0.4)));
    const stepLen = dist / steps;
    for (let k = 1; k <= steps; k++) {
      const t = k / steps;
      this.scrapeStamp(xa + (xb - xa) * t, ya + (yb - ya) * t, r, rate * Math.max(stepLen, 0.6), dmg, tool, res);
    }
  }

  scrapeStamp(cx, cy, r, amount, dmg, tool, res) {
    const S = this.S;
    let smear = 0;
    this._forDisc(cx, cy, r, (i, fall) => {
      const i4 = i * 4, h = S[i4], fl = this.floorAt(i);
      if (h <= fl + 1e-4) {
        if (this.mask[i] && dmg > 0) { this._scrDmg(i, dmg * fall * amount * (tool.grind ? 3.6 : 0.5)); res.scratch = true; }   // 드러난 칸 긁기: 1.2 → 0.5 (QA D-01, 갈기는 그대로)
        S[i4 + 1] *= 1 - 0.25 * fall;
        return;
      }
      const mi = this.matIdx(i, h), m = this.mats[mi];
      let c = compat(tool, m, S[i4 + 2], tool.grind ? 'use' : 'drag');
      // 나무 정 등 안전한 도구(dmg 0)로 유물 바로 위 얇은 사암·돌 막을 긁으면 조금씩 떼어진다 (QA D-01·D-02)
      let film = false;
      if (!(dmg > 0) && this.mask[i] && h - fl < THIN_FILM && THIN_HARD.has(m.effCol || m.id) && c.eff < 0.3) { c = { eff: 0.3, react: 'P' }; film = true; }
      // 효과 0(튕김·미끄러짐 자국): 높이 그대로
      if (c.eff <= 0.02 || c.react === 'B' || c.react === 'M' || c.react === 'T' || c.react === 'U') {
        res.blocked = (res.blocked || 0) + 1; res.blockMat = m; if (c.react === 'M') res.mark = (res.mark || 0) + 1; return;
      }
      if (c.react === 'Z' && fall < 0.55) return;   // 긁힘은 도구 끝 폭만큼 가늘게
      let e = c.eff;
      res.effSum = (res.effSum || 0) + e; res.effN = (res.effN || 0) + 1; res.react = c.react;
      // 긁는 속도 포화 (2026-12-03 허들): 잘 안 드는 조합(효율 낮음)은 빨리 문질러도 겉만 미끄러진다 → 초당 깎는 양에 상한
      // 상한은 '마른 채' 문지를 때만 온전히: 반쯤 마른(젖음 0.02~0.5) 축축한 칸은 젖음을 두 배로 쳐서 상한을 정한다 (2026-12-03 잔 키트: 적신 석고가 조금 마르자 바로 상한에 걸려 추천대로 해도 느리던 문제)
      if (this.scrapeV > 0 && !film && !(STEEL.has(tool.id) && HARD_COLS.has(m.effCol || m.id))) {
        const w = S[i4 + 2], ce = w > 0.02 && w < 0.5 ? compat(tool, m, Math.min(1, w * 2), tool.grind ? 'use' : 'drag').eff : e;
        e *= Math.min(1, scrapeVcap(Math.max(e, ce)) / this.scrapeV);
      }   // 유물 위 얇은 사암·돌 막을 안전한 도구로 마무리하는 예외(QA D-01·D-02)는 그대로
      // 금속 껍질은 긁기·갈기에도 한 번에 뚫리지 않는다 (QA D-08): 칸마다 누적 작업량으로 찌그러짐 → 금 → 뚫림
      if (m.id === 'metal') {
        const W = this.mwear || (this.mwear = new Float32Array(N * N));
        W[i] += amount * c.eff * fall * (tool.grind ? 0.2 : 1);   // 갈기는 한 번에 많이 깎으므로 단계가 보이게 천천히 센다
        if (W[i] < METAL_WEAR[0]) { e *= 0.12; res.react = 'D'; res.metalStage = 1; }
        else if (W[i] < METAL_WEAR[1]) { e *= 0.45; res.react = 'F'; res.metalStage = 3; }
      }
      // 깎이는 깊이의 흔들림: 칸마다 독립 난수면 확대했을 때 망점처럼 칸 무늬가 보인다 → 몇 칸 크기의 매끈한 노이즈 (rndS)
      const RS = this.rndS || (this.rndS = (() => { const a = new Float32Array(N * N); for (let q = 0; q < N * N; q++) a[q] = valueNoise((q % N) * 0.3, ((q / N) | 0) * 0.3, 77) * 0.75 + this.rnd[q] * 0.25; return a; })());
      let nh = h - amount * e * fall * (c.react === 'S' ? 0.8 + 0.4 * RS[i] : 0.45 + 1.1 * RS[i]);   // 뭉개지는 흙은 칸마다 들쭉날쭉 패지 않고 매끈한 홈
      // 덮개를 다 벗겨 유물 표면에 막 닿은 순간은 파고든 만큼만 흠집 (계속 문지르면 위의 '드러난 칸' 손상이 쌓인다)
      if (nh < fl) { if (this.mask[i] && dmg > 0) { this._scrDmg(i, dmg * (fl - nh) * 2.5); res.scratch = true; } nh = fl; }
      const cut = h - nh;
      res.skinCut = (res.skinCut || 0) + this._skinPart(i, h, nh);
      if (c.react === 'S') smear += cut;
      res.removed += cut; res.mat = c.react === 'Z' && res.react === 'Z' ? scratchOf(m) : m; S[i4] = nh;
      S[i4 + 1] = Math.min(1.5, S[i4 + 1] + cut * m.dust * (1 - w1(S[i4 + 2])) * 22);
    });
    // 젖어 뭉개지는 물성(S)은 깎인 흙의 일부가 홈 양옆으로 밀려 둔덕이 된다 (긁는 길 앞쪽은 다음 도장이 다시 밀어 끝에 덩이가 남는다)
    let Ro = r;
    if (smear > 1e-4) {
      Ro = r * 1.75;
      const ring = [];
      this._forBox(cx, cy, Ro, (i, x, y) => {
        const d = Math.hypot(x - cx, y - cy);
        if (d <= r || d >= Ro) return;
        if (this.mask[i] && S[i * 4] <= this.A[i] + EPS) return;   // 드러난 유물 위로는 밀어 올리지 않는다
        ring.push(i, Math.sin(Math.PI * (d - r) / (Ro - r)));
      });
      let wsum = 0; for (let k = 1; k < ring.length; k += 2) wsum += ring[k];
      if (wsum > 0) { const k0 = smear * SMEAR_PUSH / wsum; for (let k = 0; k < ring.length; k += 2) { const i = ring[k]; S[i * 4] = Math.max(S[i * 4], this.mask[i] ? this.A[i] : 0) + k0 * ring[k + 1]; } }
    }
    this.mark(cx - Ro - 1, cy - Ro - 1, cx + Ro + 1, cy + Ro + 1);
    if (this.hasFlow) this.markFlow(Math.floor(cx - r - 3), Math.floor(cy - r - 3), Math.ceil(cx + r + 3), Math.ceil(cy + r + 3));
  }

  // ───────────────────────── 붓질 ─────────────────────────
  /** sw: {r, rate, wet(젖은 붓: 지나간 자리를 적심), wipe(가루 닦는 배수), clump(가루를 날리지 않고 덩어리로), carry(밀린 흙이 쌓이는 비율)} */
  sweepSeg(xa, ya, xb, yb, tool, res, sw = tool.sweep) {
    const r = sw.r;
    const wetAdd = sw.wet || 0, wipe = sw.wipe || 1, clump = !!sw.clump, carry = sw.carry ?? 0.8, byFlow = !!sw.byFlow, scrub = !!sw.scrub;
    const dist = Math.hypot(xb - xa, yb - ya);
    if (dist < 0.3) return;
    const dx = (xb - xa) / dist, dy = (yb - ya) / dist;
    const steps = Math.max(1, Math.ceil(dist / (r * 0.4)));
    const stepLen = dist / steps;
    const S = this.S, off = r * 0.9;
    for (let k = 1; k <= steps; k++) {
      const cx = xa + (xb - xa) * k / steps, cy = ya + (yb - ya) * k / steps;
      this._forDisc(cx, cy, r, (i, fall, x, y) => {
        const i4 = i * 4;
        // 밀린 흙이 한 줄로 쌓여 도장 자국이 남지 않게 앞쪽 거리를 칸마다 조금씩 흩는다
        const o = off * (0.55 + 0.7 * this.rnd[i]);
        const jx = Math.round(x + dx * o), jy = Math.round(y + dy * o);
        const jOk = jx >= 0 && jy >= 0 && jx < N && jy < N;
        const j = jy * N + jx, j4 = j * 4;
        if (wetAdd > 0) { const w = S[i4 + 2]; if (w < 0.5) S[i4 + 2] = Math.min(0.5, w + wetAdd * fall * stepLen * 0.03); }
        const d = S[i4 + 1];
        if (d > 0.002) {
          // 젖은 붓은 드러난 유물 위의 먼지막을 특히 잘 닦아 낸다
          const onArt = (clump || scrub) && this.mask[i] && S[i4] <= this.A[i] + EPS;
          const take = d * Math.min(0.9, 0.16 * fall * stepLen * wipe * (onArt ? 1.8 : 1));
          S[i4 + 1] = d - take;
          if (jOk) S[j4 + 1] = Math.min(1.5, S[j4 + 1] + take * (clump ? 0.12 : scrub ? 0.3 : 0.55));
          res.dust += take; if (clump) res.clump = (res.clump || 0) + take;
        }
        const h = S[i4], fl = this.floorAt(i), cover = h - fl;
        if (cover <= 1e-4) return;
        const m = this.mats[this.matIdx(i, h)];
        const c = compat(tool, m, S[i4 + 2], 'use'), e = c.eff;
        let cut = 0;
        if (e > 0 && m.flow > 0) cut = sw.rate * e * fall * stepLen * (byFlow ? Math.min(1, m.flow * 2) : 1);
        // 문질러 닦기(칫솔): 굳은 물성도 얇게 남은 층은 상성 효율만큼 떼어 낸다 (먼지만·적시기만 반응은 제외)
        else if (scrub && e > 0.06 && cover < (sw.thin || 0.05) && c.react !== 'U' && c.react !== 'T') cut = sw.rate * e * fall * stepLen;
        else if (cover < 0.03 && thinOK(c, m)) cut = 0.004 * fall * stepLen * (0.5 + this.rnd[i]);
        // 유물 바로 위에 얇게 남은 사암·돌 막(THIN_FILM)은 붓·칫솔로도 조금씩 떨어진다 (마무리를 안전한 도구로, QA D-01·D-02)
        else if (cover < THIN_FILM && this.mask[i] && THIN_HARD.has(m.effCol || m.id)) cut = THIN_FILM_RATE * (scrub ? 1.6 : 1) * fall * stepLen * (0.5 + this.rnd[i]);
        if (cut <= 0) return;
        const nh = Math.max(fl, h - cut), moved = h - nh;
        S[i4] = nh; res.removed += moved; res.mat = m;
        if (!jOk) return;
        // 칫솔로 문질러 뗀 얇은 층은 앞에 다시 쌓이지 않고 가루가 되어 조금 밀린다
        if (scrub && cover < (sw.thin || 0.05)) S[j4 + 1] = Math.min(1.5, S[j4 + 1] + moved * 4 * (m.dust + 0.2));
        else if (m.flow > 0) S[j4] = Math.max(S[j4], this.mask[j] ? this.A[j] : 0) + moved * carry;
        else S[j4 + 1] = Math.min(1.5, S[j4 + 1] + moved * 10 * m.dust);
      });
      this.mark(cx - r - off - 2, cy - r - off - 2, cx + r + off + 2, cy + r + off + 2);
      if (wetAdd > 0) this.markWet(cx, cy, r);
      if (this.hasFlow) this.markFlow(Math.floor(cx - r - off - 3), Math.floor(cy - r - off - 3), Math.ceil(cx + r + off + 3), Math.ceil(cy + r + off + 3));
    }
  }

  // ───────────────────────── 바람 ─────────────────────────
  blowAt(cx, cy, R, strength, tool, res) {
    const S = this.S;
    this._forDisc(cx, cy, R, (i, fall) => {
      const i4 = i * 4, f = fall * fall, dry = 1 - w1(S[i4 + 2]) * 0.85;
      const d = S[i4 + 1];
      if (d > 0.002) { const take = d * Math.min(0.95, strength * f * dry * 1.4); S[i4 + 1] = d - take; res.dust += take; }
      const h = S[i4], fl = this.floorAt(i), cover = h - fl;
      if (cover <= 1e-4) return;
      const m = this.mats[this.matIdx(i, h)];
      const c = compat(tool, m, S[i4 + 2], 'use'), e = c.eff;
      let cut = 0;
      if (e > 0 && m.flow > 0) cut = 0.012 * strength * e * f * dry;
      else if (cover < 0.02 && thinOK(c, m)) cut = 0.003 * strength * f * dry;
      if (cut > 0) { const nh = Math.max(fl, h - cut); res.removed += h - nh; res.mat = m; S[i4] = nh; }
    });
    this.mark(cx - R - 1, cy - R - 1, cx + R + 1, cy + R + 1);
    if (this.hasFlow) this.markFlow(Math.floor(cx - R - 2), Math.floor(cy - R - 2), Math.ceil(cx + R + 2), Math.ceil(cy + R + 2));
  }

  // ───────────────────────── 물 ─────────────────────────
  washAt(cx, cy, r, dt, tool, res) {
    const S = this.S, rate = tool.wash.rate;
    this._forDisc(cx, cy, r * 1.5, (i, fall0, x, y) => {
      const i4 = i * 4;
      S[i4 + 2] = Math.min(1, S[i4 + 2] + dt * 3.2 * fall0);
      const d2 = (x - cx) * (x - cx) + (y - cy) * (y - cy);
      if (d2 >= r * r) return;
      const fall = 1 - d2 / (r * r);
      const d = S[i4 + 1];
      if (d > 0.002) { const take = d * Math.min(0.95, dt * 7 * fall); S[i4 + 1] = d - take; res.dust += take; }
      const h = S[i4], fl = this.floorAt(i), cover = h - fl;
      if (cover <= 1e-4) return;
      const m = this.mats[this.matIdx(i, h)];
      const c = compat(tool, m, S[i4 + 2], 'use'), e = c.eff;
      let cut = rate * dt * e * fall * (0.5 + this.rnd[i]);
      if (cover < 0.025 && e > 0) cut = Math.max(cut, 0.03 * dt * fall);
      if (cut > 0) { const nh = Math.max(fl, h - cut); res.removed += h - nh; res.mat = m; S[i4] = nh; }
    });
    this.markWet(cx, cy, r * 1.5);
    this.mark(cx - r * 1.5 - 1, cy - r * 1.5 - 1, cx + r * 1.5 + 1, cy + r * 1.5 + 1);
    if (this.hasFlow) this.markFlow(Math.floor(cx - r - 3), Math.floor(cy - r - 3), Math.ceil(cx + r + 3), Math.ceil(cy + r + 3));
  }

  _surf(i) { const h = this.S[i * 4]; return this.mask[i] ? Math.max(h, this.A[i]) : h; }
  _hardNow(m, w) { return m.hard * (1 - w1(w) * (1 - m.wetSoft)); }

  // ───────────────────────── 물컵: 붓기 ─────────────────────────
  /** 컵에서 떨어지는 물줄기. 넓게 적시고, 낮은 곳에 물이 고이고, 무른 흙·모래를 비탈 아래로 씻어 내린다 */
  pourAt(cx, cy, r, dt, tool, res, grow = 1) {
    const S = this.S, rate = tool.pour.rate, rng = this.rng;
    // 오래 부을수록 젖은 자리가 넓어지고, 가장자리는 둥글지 않고 울퉁불퉁하게 번진다
    if (!this._pp || grow < 0.02) this._pp = [rng() * 6.283, rng() * 6.283, rng() * 6.283];
    const pp = this._pp, R = r * (1.15 + 0.95 * grow);
    let hMin = Infinity;
    this._forDisc(cx, cy, r, (i) => { const sh = this._surf(i); if (sh < hMin) hMin = sh; });
    this._forDisc(cx, cy, R * 1.25, (i, f_, x, y) => {
      const i4 = i * 4, sh = this._surf(i);
      const dx = x - cx, dy = y - cy, an = Math.atan2(dy, dx);
      // 낮은 곳으로는 더 멀리, 높은 곳으로는 덜 번진다
      const lowK = Math.max(-0.15, Math.min(0.15, (hMin + 0.01 - sh) * 6));
      const mod = 0.84 + 0.11 * Math.sin(3 * an + pp[0]) + 0.07 * Math.sin(5 * an + pp[1]) + 0.04 * Math.sin(9 * an + pp[2]) + lowK + (this.rnd[i] - 0.5) * 0.06;
      const q = Math.hypot(dx, dy) / (R * mod);
      if (q >= 1) return;
      const fall0 = 1 - q * q;
      let w = S[i4 + 2];
      // 물이 퍼지며 스민다 (가장자리일수록 늦게)
      if (w < 1) w = Math.min(1, w + dt * 5 * (0.25 + fall0));
      if (fall0 > 0.4 && this.absorbAt(i) === 0) w = Math.min(WMAX, w + dt * 6 * fall0);   // 물을 먹지 않는 면: 떨어진 물이 그대로 흘러 나갈 만큼 쌓인다
      // 물줄기 근처의 낮은 곳에는 물이 고인다
      if (w >= 1 && fall0 > 0.25) {
        const low = Math.max(0, Math.min(1, 1 - (sh - hMin) / 0.035));
        w = Math.min(WMAX, w + dt * 2.2 * fall0 * (0.3 + 0.7 * low));
      }
      S[i4 + 2] = w;
      const d = S[i4 + 1];
      if (d > 0.002) { const take = d * Math.min(0.95, dt * 6 * (0.3 + fall0)); S[i4 + 1] = d - take; res.dust += take; }
      if (fall0 < 0.3) return;
      const h = S[i4], fl = this.floorAt(i), cover = h - fl;
      if (cover <= 1e-4) return;
      const m = this.mats[this.matIdx(i, h)];
      const e = compat(tool, m, w, 'use').eff;
      let cut = rate * dt * e * fall0 * (0.5 + this.rnd[i]);
      if (cover < 0.025 && e > 0) cut = Math.max(cut, 0.025 * dt * fall0);   // 적시기만(T) 하는 물성(석고 등)은 씻기지 않는다
      if (cut <= 0) return;
      cut = Math.min(cut, cover);
      S[i4] = h - cut; res.removed += cut; res.mat = m;
      // 씻긴 알갱이는 비탈 아래(물줄기 바깥쪽)로 몇 칸 흘러가 가라앉는다. 나머지는 물과 함께 빠진다
      if (m.flow <= 0 || x < 2 || y < 2 || x >= N - 2 || y >= N - 2) return;
      let gx = this._surf(i + 2) - this._surf(i - 2), gy = this._surf(i + 2 * N) - this._surf(i - 2 * N);
      const ox = x - cx, oy = y - cy, ol = Math.hypot(ox, oy) || 1;
      gx = -gx * 40 + ox / ol * 0.6; gy = -gy * 40 + oy / ol * 0.6;
      const gl = Math.hypot(gx, gy) || 1;
      const jx = Math.round(x + gx / gl * 3), jy = Math.round(y + gy / gl * 3);
      if (jx < 0 || jy < 0 || jx >= N || jy >= N) return;
      const j = jy * N + jx, sj = this._surf(j);
      if (sj < h - cut) S[j * 4] = sj + cut * 0.5;
    });
    const Rm = R * 1.25;
    this.markWet(cx, cy, Rm, true);
    this.mark(cx - Rm - 4, cy - Rm - 4, cx + Rm + 4, cy + Rm + 4);
    if (this.hasFlow) this.markFlow(Math.floor(cx - Rm - 4), Math.floor(cy - Rm - 4), Math.ceil(cx + Rm + 4), Math.ceil(cy + Rm + 4));
  }

  // ───────────────────────── 스포이드: 물방울 ─────────────────────────
  /** 물방울 하나. 좁게 적시고 가운데에 작은 물방울이 맺힌다. 먼지는 그 자리에 젖어 가라앉는다 */
  dropAt(cx, cy, r, res) {
    const S = this.S;
    const xi = Math.max(0, Math.min(N - 1, Math.round(cx))), yi = Math.max(0, Math.min(N - 1, Math.round(cy)));
    const ci = yi * N + xi, hc = S[ci * 4];
    res.mat = this.mats[hc > this.floorAt(ci) + 0.002 ? this.matIdx(ci, hc) : 0];
    res.wetBefore = w1(S[ci * 4 + 2]);
    res.onArt = !!this.mask[ci] && hc <= this.A[ci] + EPS;
    this._forDisc(cx, cy, r * 1.3, (i, fall) => {
      const i4 = i * 4, w = S[i4 + 2];
      let nw = w < 1 ? Math.min(1, w + 0.15 + 0.9 * fall) : w;
      if (fall > 0.5) nw = Math.max(nw, Math.min(WMAX, 1 + 0.45 * (fall - 0.5) / 0.5 + (w > 1 ? (w - 1) * 0.5 : 0)));
      // 마른 모래·흙에 떨어지면 작게 패인다
      if (fall > 0.55 && w < 0.4) {
        const h = S[i4], fl = this.floorAt(i);
        if (h > fl + 1e-4) { const m = this.mats[this.matIdx(i, h)]; if (m.flow > 0) { const nh = Math.max(fl, h - 0.004 * (fall - 0.55) / 0.45); res.removed += h - nh; S[i4] = nh; } }
      }
      S[i4 + 2] = nw;
      const d = S[i4 + 1];
      if (d > 0.002) { const take = d * 0.35 * fall; S[i4 + 1] = d - take; res.dust += take; }
    });
    this.markWet(cx, cy, r * 1.3, true);
    this.mark(cx - r * 1.3 - 1, cy - r * 1.3 - 1, cx + r * 1.3 + 1, cy + r * 1.3 + 1);
  }

  // ───────────────────────── 분무기: 고운 물안개 (2026-12-03 사용자 지시) ─────────────────────────
  /** 한 번 뿌리기(puff = 그만큼의 초). 넓고 얕게, 가장자리까지 고르게 적신다. 깎거나 씻어 내리지 않고, 물이 고이지 않는다(W ≤ 1).
   *  흡수하는 굳은 물성(석고·무른 석고·사암, SOAK)에는 물컵보다 깊이 스며 오래 젖어 있다 → soak 가 마르는 속도를 늦춘다.
   *  물을 먹지 않는 면(금속·도색·암석·도자기 유물)에는 고운 물방울로 맺히기만 한다(W ≤ spray.bead, 물러지지 않음: compat 가 흡수율을 곱한다).
   *  먼지는 날리지 않고 젖어 가라앉는다 (조금만 씻긴다). res.soak = 스민 칸, res.bead = 맺히기만 한 칸 */
  sprayAt(cx, cy, r, puff, tool, res) {
    const S = this.S, sp = tool.spray, SK = this.soak || (this.soak = new Float32Array(N * N));
    const ci = Math.max(0, Math.min(N - 1, Math.round(cy))) * N + Math.max(0, Math.min(N - 1, Math.round(cx)));
    const hc = S[ci * 4];
    res.mat = this.mats[hc > this.floorAt(ci) + 0.002 ? this.matIdx(ci, hc) : 0];
    this._forDisc(cx, cy, r, (i, fall) => {
      // 안개는 원뿔 안에서 고르게 내려앉는다: 바깥 1/4 만 옅어지고, 셀 단위로 아주 옅은 얼룩
      const k = Math.min(1, fall * 3) * (0.8 + 0.4 * this.rnd[this.vor.fine.id[i]]);
      const i4 = i * 4, a = this.absorbAt(i);
      let w = S[i4 + 2];
      if (w >= 1) { /* 이미 흠뻑(또는 물컵이 고인 물) — 건드리지 않는다 */ }
      else if (a < 0) w = Math.min(0.35, w + puff * sp.wet * 0.3 * k);   // 블록 밖 천: 살짝
      else if (a < 0.5) { w = Math.min(sp.bead, w + puff * sp.wet * k); res.bead = (res.bead || 0) + 1; }
      else {
        const h = S[i4], m = h > this.floorAt(i) + UNDER + 0.002 ? this.mats[this.matIdx(i, h)] : null;
        // 얇은 겉 껍질(흙) 아래 본체가 석고·사암이면 고운 물이 껍질을 지나 본체까지 스민다 (2026-12-03 잔 키트: 흙 겉을 적시고 파 들어가면 석고가 금방 말라 있던 문제)
        const deep = m && (SPRAY_SOAK.has(m.effCol || m.id) || (this.skin && m === this.mats[this.skin.mat] && SPRAY_SOAK.has(this.mats[0].effCol || this.mats[0].id)));
        w = Math.min(1, w + puff * sp.wet * k * (deep ? sp.soakBoost : 1) * a);
        if (deep) { SK[i] = Math.min(1, SK[i] + puff * sp.soak * k); res.soak = (res.soak || 0) + 1; }
      }
      S[i4 + 2] = w;
      const d = S[i4 + 1];
      if (d > 0.002) { const take = d * Math.min(0.4, puff * sp.dust * k); S[i4 + 1] = d - take; res.dust += take; }
    });
    this.markWet(cx, cy, r);
    this.mark(cx - r - 1, cy - r - 1, cx + r + 1, cy + r + 1);
  }

  // ───────────────────────── 맨손: 뜯기·부러뜨리기 ─────────────────────────
  /** 손가락 밑에서 주변보다 튀어나온 얇은 부분을 떼어 낸다. 무른 물성(maxHard 이하)만. 유물은 다치지 않는다 */
  pluck(cx, cy, r, maxHard, tool, res) {
    const S = this.S, vor = this.vor.medium;
    // 바깥 고리(반경 0.9r ~ 2.2r)의 평균 높이를 기준면으로
    let sum = 0, n = 0;
    const r2a = (r * 0.9) * (r * 0.9);
    this._forDisc(cx, cy, r * 2.2, (i, fall, x, y) => { if ((x - cx) * (x - cx) + (y - cy) * (y - cy) >= r2a) { sum += this._surf(i); n++; } });
    const mean = n ? sum / n : 0;
    // 보로노이 셀(조각)별로 튀어나온 정도를 잰다
    const acc = new Map();
    this._forDisc(cx, cy, r, (i) => {
      const h = S[i * 4]; if (h <= this.floorAt(i) + 1e-4) return;
      const s = vor.id[i], a = acc.get(s) || { p: 0, n: 0 };
      a.p += h - mean; a.n++; acc.set(s, a);
    });
    const pick = new Set();
    for (const [s, a] of acc) if (a.p / a.n > 0.008) pick.add(s);
    const rng = this.rng, R = r * 1.5;
    const tilt = new Map();
    for (const s of pick) tilt.set(s, [(rng() - 0.5) * 0.004, (rng() - 0.5) * 0.004, (rng() - 0.3) * 0.006]);
    if (pick.size) {
      this._forDisc(cx, cy, R, (i, fall, x, y) => {
        const s = vor.id[i]; if (!pick.has(s)) return;
        const i4 = i * 4, h = S[i4], fl = this.floorAt(i);
        if (h <= fl + 1e-4) return;
        const m = this.mats[this.matIdx(i, h)];
        if (this._hardNow(m, S[i4 + 2]) > maxHard) { res.blocked = (res.blocked || 0) + 1; res.blockMat = m; return; }
        const t = tilt.get(s);
        // 부러진 면: 셀마다 기울기가 조금씩 다른 평면 → 각진 단면
        const target = mean - t[2] + t[0] * (x - vor.sx[s]) + t[1] * (y - vor.sy[s]);
        if (target >= h) return;
        const nh = Math.max(fl, target);
        res.removed += h - nh; res.mat = m; S[i4] = nh;
      });
    }
    // 튀어나온 게 없으면: 점토·흙처럼 아주 무른 면은 손끝으로 한 꼬집 뜯어낸다
    let soft = false;
    if (res.removed < 0.02) {
      const fine = this.vor.fine;
      const xi = Math.max(0, Math.min(N - 1, Math.round(cx))), yi = Math.max(0, Math.min(N - 1, Math.round(cy)));
      const s0 = fine.id[yi * N + xi];
      this._forDisc(cx, cy, r, (i) => {
        if (fine.id[i] !== s0) return;
        const i4 = i * 4, h = S[i4], fl = this.floorAt(i);
        if (h <= fl + 1e-4) return;
        const m = this.mats[this.matIdx(i, h)];
        if (this._hardNow(m, S[i4 + 2]) > 0.3) return;
        soft = true;
        const nh = Math.max(fl, h - 0.014 * (0.7 + 0.6 * this.rnd[i]));
        res.removed += h - nh; res.mat = m; S[i4] = nh;
      });
    }
    res.pinch = soft;
    this.mark(cx - R - 2, cy - R - 2, cx + R + 2, cy + R + 2);
    if (this.hasFlow) this.markFlow(Math.floor(cx - R - 3), Math.floor(cy - R - 3), Math.ceil(cx + R + 3), Math.ceil(cy + R + 3));
  }

  // ───────────────────────── 맨손: 맞비비기 ─────────────────────────
  /** 제자리에서 문질러 무른 표면을 조금씩 부스러뜨린다 */
  rubAt(cx, cy, r, dt, tool, res) {
    const S = this.S;
    this._forDisc(cx, cy, r, (i, fall) => {
      const i4 = i * 4, h = S[i4], fl = this.floorAt(i);
      if (h <= fl + 1e-4) return;
      const m = this.mats[this.matIdx(i, h)];
      const hard = this._hardNow(m, S[i4 + 2]);
      if (hard > 0.35) { res.blocked = (res.blocked || 0) + 1; res.blockMat = m; return; }
      const nh = Math.max(fl, h - dt * 0.03 * (1 - hard * 2) * fall * (0.4 + 1.2 * this.rnd[i]));
      const cut = h - nh;
      res.removed += cut; res.mat = m; S[i4] = nh;
      S[i4 + 1] = Math.min(1.5, S[i4 + 1] + cut * m.dust * (1 - w1(S[i4 + 2])) * 12);
    });
    this.mark(cx - r - 1, cy - r - 1, cx + r + 1, cy + r + 1);
    if (this.hasFlow) this.markFlow(Math.floor(cx - r - 3), Math.floor(cy - r - 3), Math.ceil(cx + r + 3), Math.ceil(cy + r + 3));
  }

  // ───────────────────────── 스펀지 ─────────────────────────
  wipeSeg(xa, ya, xb, yb, tool, res) {
    const r = tool.wipe.r, S = this.S;
    const dist = Math.hypot(xb - xa, yb - ya);
    const steps = Math.max(1, Math.ceil(dist / (r * 0.4)));
    const stepLen = Math.max(0.5, dist / steps);
    for (let k = 1; k <= steps; k++) {
      const cx = xa + (xb - xa) * k / steps, cy = ya + (yb - ya) * k / steps;
      this._forDisc(cx, cy, r, (i, fall) => {
        const i4 = i * 4, f = Math.min(0.9, 0.12 * fall * stepLen);
        const d = S[i4 + 1];
        if (d > 0.002) { S[i4 + 1] = d * (1 - f); res.dust += d * f; }
        S[i4 + 2] *= 1 - f * 0.8;
        const h = S[i4], fl = this.floorAt(i), cover = h - fl;
        if (cover > 1e-4 && cover < 0.03) {
          const m = this.mats[this.matIdx(i, h)];
          if (compat(tool, m, S[i4 + 2], 'use').eff > 0) { const nh = Math.max(fl, h - 0.003 * fall * stepLen); res.removed += h - nh; S[i4] = nh; }
        }
      });
      this.mark(cx - r - 1, cy - r - 1, cx + r + 1, cy + r + 1);
    }
  }

  // ───────────────────────── 초음파 세척기 (프리미엄, 닦기 계열) ─────────────────────────
  /** 누르고 있는 동안: 반경 r 안의 먼지를 털고(초당 sonic.dust), sonic.thin 보다 얇게 남은 층만 상성 효율대로 조금씩 턴다.
   *  두꺼운 층·효율 0 물성은 그대로(res.blocked). 굳은 껍질(반응 P = 녹)을 터는 동안에는 강철 팁(core 반경)이
   *  드러난 유물을 와이어 브러시와 같은 세기로 긁는다 (기획 K.2 밸런스 선 3: 유료 도구가 더 안전하면 안 된다). */
  sonicAt(cx, cy, r, dt, tool, res) {
    const S = this.S, sn = tool.sonic, core2 = sn.core * sn.core;
    const hardPrev = this._sonicHard > 0;
    let hard = false;
    this._forDisc(cx, cy, r, (i, fall, x, y) => {
      const i4 = i * 4;
      const d = S[i4 + 1];
      if (d > 0.002) { const take = d * Math.min(0.9, dt * sn.dust * fall); S[i4 + 1] = d - take; res.dust += take; }
      const h = S[i4], fl = this.floorAt(i), cover = h - fl;
      if (cover <= 1e-4) {
        if (hardPrev && this.mask[i] && sn.dmg > 0 && (x - cx) * (x - cx) + (y - cy) * (y - cy) <= core2) { this._scrDmg(i, sn.dmg * fall * dt * 0.9 * 1.2); res.scratch = true; }
        return;
      }
      const m = this.mats[this.matIdx(i, h)];
      const c = compat(tool, m, S[i4 + 2], 'use');
      if (c.eff <= 0.06 || c.react === 'U' || c.react === 'T' || cover > sn.thin) { res.blocked = (res.blocked || 0) + 1; res.blockMat = m; return; }
      let nh = h - sn.rate * dt * c.eff * fall * (0.5 + this.rnd[i]);
      if (c.react === 'P') {
        hard = true;
        if (nh < fl && this.mask[i] && sn.dmg > 0) { this._scrDmg(i, sn.dmg * (fl - nh) * 2.5); res.scratch = true; }
      }
      if (nh < fl) nh = fl;
      res.removed += h - nh; res.mat = m; res.react = c.react;
      res.effSum = (res.effSum || 0) + c.eff; res.effN = (res.effN || 0) + 1;
      S[i4] = nh;
    });
    // 껍질을 턴 직후 0.25초까지는 '긁는 중'으로 본다
    this._sonicHard = hard ? 0.25 : Math.max(0, (this._sonicHard || 0) - dt);
    this.mark(cx - r - 1, cy - r - 1, cx + r + 1, cy + r + 1);
    if (this.hasFlow) this.markFlow(Math.floor(cx - r - 3), Math.floor(cy - r - 3), Math.ceil(cx + r + 3), Math.ceil(cy + r + 3));
  }

  // ───────────────────────── 에어 스크라이브 (프리미엄): 미세 타격 한 번 ─────────────────────────
  /** 떨리는 침이 한 번 쫀다. 타격과 같은 상성(airscribe 행)·같은 파단(보로노이 'fine' 셀 절단)을 아주 작게:
   *  단단한 석고·사암·암석은 잔조각으로 떨어지고(C), 무른·젖은 물성은 조금 패이기만 한다(S·R). 가루는 망치·정의 30%.
   *  드러난 유물을 쪼면 scribe.dmg(정의 1/20) 만큼만 — 긁힘이 아주 작다. game.js 가 누르는 동안 초당 hz 번 부른다 */
  scribeAt(cx, cy, tool, res) {
    const S = this.S, sc = tool.scribe;
    const pt = this._scribeTool || (this._scribeTool = { id: tool.id, tap: { r: sc.r, depth: sc.depth, vor: 'fine', dmg: sc.dmg } });
    let xi = Math.max(0, Math.min(N - 1, Math.round(cx))), yi = Math.max(0, Math.min(N - 1, Math.round(cy)));
    let ci = yi * N + xi, hC = S[ci * 4];
    let matterC = hC > this.floorAt(ci) + 0.002;
    // 침 끝이 드러난 유물 위인데 바로 옆(침 반경 안)에 얇은 덮개가 남아 있으면 그 덮개 쪽을 쫀다 (마무리를 침으로 할 수 있게)
    if (!matterC) {
      let bc = 0.002, bi = -1;
      this._forDisc(cx, cy, sc.r, (i) => { const cv = S[i * 4] - this.floorAt(i); if (cv > bc) { bc = cv; bi = i; } });
      if (bi >= 0) { ci = bi; xi = bi % N; yi = (bi / N) | 0; hC = S[bi * 4]; matterC = true; cx = xi; cy = yi; }
    }
    const mC = this.mats[matterC ? this.matIdx(ci, hC) : 0];
    this._pend = this._pend || []; this._pendA = this._pendA || [];
    res.pecks = (res.pecks || 0) + 1;
    if (!matterC) {
      // 드러난 유물을 직접 쪼았다: 침 끝만큼 아주 작게
      if (this.mask[ci] && hC <= this.A[ci] + EPS && sc.dmg > 0) {
        this._forDisc(cx, cy, 1.6, (i, fall) => { if (this.mask[i] && S[i * 4] <= this.A[i] + EPS) this._pendDmg(i, sc.dmg * 0.22 * fall); });
        this._flushDmg(); res.scratch = true;
      }
      // 떨림에 먼지가 조금 털린다
      this._forDisc(cx, cy, sc.r, (i, fall) => { const d = S[i * 4 + 1]; if (d > 0.002) { const take = d * 0.08 * fall; S[i * 4 + 1] = d - take; res.dust += take; } });
      this.mark(cx - sc.r - 1, cy - sc.r - 1, cx + sc.r + 1, cy + sc.r + 1);
      return;
    }
    const c = compat(pt, mC, S[ci * 4 + 2], 'tap');
    if (c.eff <= 0.02 || 'BMTU'.includes(c.react)) { res.blocked = (res.blocked || 0) + 1; res.blockMat = mC; return; }
    const sub = { removed: 0, hitArt: false, crater: false };
    const power = 0.85 + 0.3 * this.rng();
    const R = sc.r * (0.85 + 0.3 * this.rng()), depth = sc.depth * power;
    if (c.react === 'S' || c.react === 'R' || c.react === 'W' || c.react === 'D') this._strikeCrater(cx, cy, R * 0.8, depth * 0.6, pt, sub, true);   // 무른 물성: 침이 박혀 작게 패일 뿐 (둘레를 밀어 올리지 않는다)
    else if (c.react === 'Z') this._strikeCrater(cx, cy, Math.max(1.5, R * 0.4), depth * 0.5, pt, sub, true);
    else {
      let lm = this._scribeMats && this._scribeMats.get(mC);
      if (!lm) { (this._scribeMats || (this._scribeMats = new Map())).set(mC, lm = { ...mC, dust: mC.dust * 0.3 }); }
      this._strikeVoronoi(cx, cy, R, depth, pt, sub, lm, true, hC, ci, power, c.react);
    }
    this._flushDmg();
    res.removed += sub.removed; res.mat = c.react === 'Z' ? scratchOf(mC) : mC; res.react = c.react;
    res.effSum = (res.effSum || 0) + c.eff; res.effN = (res.effN || 0) + 1;
    if (sub.hitArt) res.scratch = true;
  }

  // ───────────────────────── 증기 분사기 (프리미엄): 넓게 적셔 무르게 ─────────────────────────
  /** 누르고 있는 동안 반경 r 안을 초당 steam.wet 만큼 적신다(가운데가 빠르고 가장자리도 45%). 상한 steam.cap(<1) 이라 물이 고이지 않고
   *  씻어 내리지도 않는다(흘러내림 없음). steam.thin 보다 얇게 남은 무른 층은 상성 효율대로 걷어 낸다. 먼지는 초당 steam.dust.
   *  res.soft = 두꺼운 층을 적시기만 한 칸 수(그 층은 다른 도구로 파기 쉬워진다) */
  steamAt(cx, cy, r, dt, tool, res) {
    const S = this.S, st = tool.steam;
    this._forDisc(cx, cy, r, (i, fall) => {
      if (fall < 0.32 * this.rnd[this.vor.medium.id[i]]) return;   // 김이 닿는 가장자리는 둥글지 않고 들쭉날쭉 (보로노이 셀 단위 얼룩)
      const i4 = i * 4, k = 0.45 + 0.55 * fall;
      let w = S[i4 + 2];
      if (w < st.cap) { w = Math.min(st.cap, w + dt * st.wet * k); S[i4 + 2] = w; }
      const d = S[i4 + 1];
      if (d > 0.002) { const take = d * Math.min(0.9, dt * st.dust * k); S[i4 + 1] = d - take; res.dust += take; }
      const h = S[i4], fl = this.floorAt(i), cover = h - fl;
      if (cover <= 1e-4) return;
      const m = this.mats[this.matIdx(i, h)];
      const c = compat(tool, m, w, 'use');
      if (c.eff <= 0.02) { res.blocked = (res.blocked || 0) + 1; res.blockMat = m; return; }
      if (cover > st.thin) { res.soft = (res.soft || 0) + 1; if (!res.mat) res.mat = m; return; }
      const nh = Math.max(fl, h - st.rate * dt * c.eff * k * (0.5 + this.rnd[i]));
      res.removed += h - nh; res.mat = m; res.react = c.react; S[i4] = nh;
      res.effSum = (res.effSum || 0) + c.eff; res.effN = (res.effN || 0) + 1;
    });
    this.markWet(cx, cy, r);
    this.mark(cx - r - 1, cy - r - 1, cx + r + 1, cy + r + 1);
    if (this.hasFlow) this.markFlow(Math.floor(cx - r - 3), Math.floor(cy - r - 3), Math.ceil(cx + r + 3), Math.ceil(cy + r + 3));
  }

  // ───────────────────────── 레이저 클리너 (프리미엄): 가는 선으로 녹·껍질·막만 ─────────────────────────
  /** 빛이 지나간 선(반경 laser.r)을 따라 먼지를 태우고, 녹·도색 껍질(상성 반응 F)은 두께 laser.thick 이하일 때, 그 밖의 물성은
   *  laser.thin 보다 얇은 막일 때만 상성 효율대로 벗긴다. 두꺼운 층은 그대로(res.blocked). 유물은 다치지 않는다.
   *  깎는 양 = 지나간 거리 × laser.rate + 머문 시간 × laser.burn */
  laserSeg(xa, ya, xb, yb, dt, tool, res) {
    const S = this.S, L = tool.laser, r = L.r;
    const dist = Math.hypot(xb - xa, yb - ya);
    const steps = Math.max(1, Math.ceil(dist / Math.max(0.8, r * 0.5)));
    const stepLen = dist / steps;
    for (let k = 1; k <= steps; k++) {
      const cx = xa + (xb - xa) * k / steps, cy = ya + (yb - ya) * k / steps;
      const amount = L.rate * stepLen + L.burn * dt / steps;
      this._forDisc(cx, cy, r, (i, fall) => {
        const i4 = i * 4, d = S[i4 + 1];
        if (d > 0.002) { const take = d * Math.min(0.95, (L.dust * dt / steps + stepLen * 0.4) * fall); S[i4 + 1] = d - take; res.dust += take; }
        const h = S[i4], fl = this.floorAt(i), cover = h - fl;
        if (cover <= 1e-4) return;
        const m = this.mats[this.matIdx(i, h)];
        const c = compat(tool, m, S[i4 + 2], 'use');
        if (c.eff <= 0.02 || c.react === 'U' || c.react === 'T' || cover > (c.react === 'F' ? L.thick : L.thin)) { res.blocked = (res.blocked || 0) + 1; res.blockMat = m; return; }
        const nh = Math.max(fl, h - amount * c.eff * fall * (0.7 + 0.6 * this.rnd[i]));
        res.removed += h - nh; res.mat = m; res.react = c.react; S[i4] = nh;
        res.effSum = (res.effSum || 0) + c.eff; res.effN = (res.effN || 0) + 1;
      });
    }
    const x0 = Math.min(xa, xb) - r - 1, y0 = Math.min(ya, yb) - r - 1, x1 = Math.max(xa, xb) + r + 1, y1 = Math.max(ya, yb) + r + 1;
    this.mark(x0, y0, x1, y1);
    if (this.hasFlow) this.markFlow(Math.floor(x0 - 2), Math.floor(y0 - 2), Math.ceil(x1 + 2), Math.ceil(y1 + 2));
  }

  // ───────────────────────── 흘러내림 (안식각) ─────────────────────────
  relax() {
    const f = this.flowRect;
    if (!this.hasFlow || !f) return;
    const S = this.S;
    const x0 = Math.max(1, f.x0), x1 = Math.min(N - 2, f.x1), y0 = Math.max(1, f.y0), y1 = Math.min(N - 2, f.y1);
    let moved = 0, ax0 = N, ay0 = N, ax1 = -1, ay1 = -1;   // 실제로 움직인 칸의 범위 (다음 프레임은 그 둘레만 본다: QA D-11)
    const nb = [1, -1, N, -N];
    for (let it = 0; it < 2; it++) {
      for (let yy = y0; yy <= y1; yy++) {
        const y = it ? y1 - (yy - y0) : yy;
        for (let xx = x0; xx <= x1; xx++) {
          const x = it ? x1 - (xx - x0) : xx;
          const i = y * N + x, i4 = i * 4;
          let h = S[i4];
          const base = this.mask[i] ? this.A[i] : this.F[i];   // 바닥 두께 아래로는 흘러 나가지 않는다
          if (h <= base + 1e-4) continue;
          const m = this.mats[this.matIdx(i, h)];
          if (!m.flow) continue;
          // 젖으면 엉겨 붙어 덜 흐르고, 물이 고일 만큼 흠뻑 젖으면(W>1) 오히려 묽게 흘러내린다
          const w = S[i4 + 2];
          const fl = w > 1 ? Math.min(1.2, m.flow * (0.2 + (w - 1) * 2.2)) : m.flow * (1 - 0.8 * w);
          if (fl <= 0.01) continue;
          const talus = w > 1 ? m.talus * 0.35 : m.talus;
          for (let k = 0; k < 4; k++) {
            const j = i + nb[(k + it + x + y) & 3], j4 = j * 4;
            const sj = Math.max(S[j4], this.mask[j] ? this.A[j] : 0);
            const diff = h - sj - talus;
            if (diff > 0) {
              const mv = Math.min(diff * 0.25 * fl, h - base);
              if (mv > 2e-5) {
                h -= mv; S[j4] = sj + mv; moved += mv;
                if (mv > 1.5e-4) { if (x < ax0) ax0 = x; if (x > ax1) ax1 = x; if (y < ay0) ay0 = y; if (y > ay1) ay1 = y; }
              }
            }
          }
          S[i4] = h;
        }
      }
    }
    if (moved > 0) this.mark(x0 - 1, y0 - 1, x1 + 1, y1 + 1);
    if (ax1 < 0) { if (++this.flowIdle > 3) this.flowRect = null; }   // 눈에 띄게 움직인 칸이 없으면 몇 프레임 뒤 멈춘다
    else {
      // 움직인 칸 둘레 3칸만 남긴다 (예전: 사각형이 계속 커져 판 전체를 매 프레임 계산)
      this.flowIdle = 0;
      f.x0 = Math.max(0, ax0 - 3); f.y0 = Math.max(0, ay0 - 3); f.x1 = Math.min(N - 1, ax1 + 3); f.y1 = Math.min(N - 1, ay1 + 3);
    }
    return moved;
  }

  /** 젖은 영역을 기록한다 (마르기 계산을 그 사각형 안에서만 한다) */
  markWet(cx, cy, r, pool = false) {
    const x0 = Math.max(0, Math.floor(cx - r - 1)), y0 = Math.max(0, Math.floor(cy - r - 1));
    const x1 = Math.min(N - 1, Math.ceil(cx + r + 1)), y1 = Math.min(N - 1, Math.ceil(cy + r + 1));
    const add = (key) => {
      const f = this[key];
      if (!f) this[key] = { x0, y0, x1, y1 };
      else { f.x0 = Math.min(f.x0, x0); f.y0 = Math.min(f.y0, y0); f.x1 = Math.max(f.x1, x1); f.y1 = Math.max(f.y1, y1); }
    };
    add('wetRect'); if (pool) add('poolRect');
    this.anyWet = true;
  }

  /** 그 칸 표면의 물 흡수율: 덮개가 있으면 그 물성, 드러난 유물이면 유물 재질, 블록 밖(바닥)은 -1 (물이 떨어져 나간다) */
  absorbAt(i) {
    const h = this.S[i * 4];
    if (this.H0[i] < 0.02 && h < 0.01) return -1;
    if (h > this.floorAt(i) + UNDER + 0.002) return absorbOf(this.mats[this.matIdx(i, h)]);
    if (this.mask[i]) return this.relicAbs ?? (this.relicAbs = relicAbsorbOf(this.kit));
    return absorbOf(this.mats[0]);
  }
  /**
   * 물을 먹지 않는 면(금속·도색·암석·도자기 유물…)에 올라간 물은 스며들지 않고 얇은 물막으로 흐른다 (매 프레임).
   * 물 높이 = 표면 높이 + 물 두께. 이웃보다 물 높이가 높으면 그만큼 흘러간다 → 비탈을 따라 흐르고, 'GOLD' 홈 같은 오목한 곳에는
   * 잠깐 고였다가 넘친다. 흡수하는 칸(석고·흙)에 닿으면 스며 적시고, 블록 밖(천)으로 떨어진 물은 천을 잠깐 적셨다 마른다.
   */
  _drainFilm(dt) {
    const S = this.S, wr = this.wetRect; if (!wr || dt <= 0) return;
    dt = Math.min(dt, 0.05);
    const DEPTH = 0.006, RATE = 40;                      // 물 두께 1 = 0.006 hN, 흐름 속도
    // 아주 완만한 바깥쪽 기울기(가운데가 살짝 높은 면): 평평한 윗면에서도 물이 퍼지다 가장자리로 흘러 떨어지게
    if (!this.blockC) { let sx = 0, sy = 0, n = 0; for (let q = 0; q < N * N; q += 3) if (this.H0[q] > 0.05) { sx += q % N; sy += (q / N) | 0; n++; } this.blockC = n ? [sx / n, sy / n] : [N / 2, N / 2]; }
    const bcx = this.blockC[0], bcy = this.blockC[1], TILT = 0.00016;
    const lev = (j) => this._surf(j) - Math.hypot(j % N - bcx, ((j / N) | 0) - bcy) * TILT;
    const x0 = Math.max(1, wr.x0), x1 = Math.min(N - 2, wr.x1), y0 = Math.max(1, wr.y0), y1 = Math.min(N - 2, wr.y1);
    const flip = (this.filmFlip = !this.filmFlip);
    let gx0 = N, gy0 = N, gx1 = -1, gy1 = -1, any = false;
    const nb = [-1, 1, -N, N];
    for (let yy = y0; yy <= y1; yy++) {
      const y = flip ? y1 - (yy - y0) : yy;
      for (let xx = x0; xx <= x1; xx++) {
        const x = flip ? x1 - (xx - x0) : xx;
        const i = y * N + x, i4 = i * 4;
        let w = S[i4 + 2];
        if (w < 0.012) continue;
        const a = this.absorbAt(i);
        if (a < 0) { w -= dt * (0.35 + w * 0.6); S[i4 + 2] = w > 0.01 ? w : 0; any = true; continue; }   // 천: 잠깐 짙어졌다 마른다
        if (a >= 0.5) continue;                                                                          // 흡수하는 면: 스며들어 천천히 마른다
        const free = w * (1 - a);
        const li = lev(i) + w * DEPTH;
        let out = 0;
        const fl = [0, 0, 0, 0];
        for (let k = 0; k < 4; k++) {
          const j = i + nb[k], lj = lev(j) + S[j * 4 + 2] * DEPTH * (this.absorbAt(j) >= 0.5 ? 0 : 1);
          const d = li - lj;
          if (d > 0) { fl[k] = d / DEPTH; out += fl[k]; }
        }
        if (out > 0) {
          const total = Math.min(free * 0.95, out * 0.3) * Math.min(1, RATE * dt);
          for (let k = 0; k < 4; k++) {
            if (!fl[k]) continue;
            const j = i + nb[k], mv = total * fl[k] / out;
            S[j * 4 + 2] = Math.min(WMAX, S[j * 4 + 2] + mv);
            const jx = j % N, jy = (j / N) | 0;
            if (jx < gx0) gx0 = jx; if (jx > gx1) gx1 = jx; if (jy < gy0) gy0 = jy; if (jy > gy1) gy1 = jy;
          }
          w -= total;
        }
        w -= dt * 0.04 * (1 - a);                                           // 얇은 물막이 조금씩 마른다 (남은 작은 방울은 몇 초)
        S[i4 + 2] = w > 0.012 ? w : 0;
        any = true;
        if (x < gx0) gx0 = x; if (x > gx1) gx1 = x; if (y < gy0) gy0 = y; if (y > gy1) gy1 = y;
      }
    }
    if (any && gx1 >= 0) {
      wr.x0 = Math.max(0, Math.min(wr.x0, gx0 - 1)); wr.y0 = Math.max(0, Math.min(wr.y0, gy0 - 1));
      wr.x1 = Math.min(N - 1, Math.max(wr.x1, gx1 + 1)); wr.y1 = Math.min(N - 1, Math.max(wr.y1, gy1 + 1));
      if (this.poolRect) { const p = this.poolRect; p.x0 = Math.min(p.x0, wr.x0); p.y0 = Math.min(p.y0, wr.y0); p.x1 = Math.max(p.x1, wr.x1); p.y1 = Math.max(p.y1, wr.y1); }
      this.mark(gx0 - 1, gy0 - 1, gx1 + 1, gy1 + 1);
    }
  }

  /** 고인 물은 몇 초 안에 스며들고(W>1 → 1), 젖은 자국은 천천히 마른다 */
  dry(dt) {
    if (!this.anyWet) return;
    this._drainFilm(dt);
    const S = this.S;
    const pr = this.poolRect;
    if (pr) {
      this.poolAcc = (this.poolAcc || 0) + dt;
      if (this.poolAcc >= 0.1) {
        const a = this.poolAcc; this.poolAcc = 0;
        let pool = false;
        for (let y = pr.y0; y <= pr.y1; y++) for (let x = pr.x0; x <= pr.x1; x++) {
          const i4 = (y * N + x) * 4 + 2, w = S[i4];
          if (w > 1) { const nw = w - a * (0.16 + (w - 1) * 0.3); S[i4] = nw > 1 ? nw : 1; if (nw > 1) pool = true; }
        }
        this.mark(pr.x0, pr.y0, pr.x1, pr.y1);
        if (!pool) this.poolRect = null;
      }
    }
    this.dryAcc += dt;
    if (this.dryAcc < 0.6) return;
    const dec = 0.012 * this.dryAcc / 0.6; this.dryAcc = 0;
    const wr = this.wetRect || { x0: 0, y0: 0, x1: N - 1, y1: N - 1 };
    let any = false;
    const SK = this.soak;
    for (let y = wr.y0; y <= wr.y1; y++) for (let x = wr.x0; x <= wr.x1; x++) {
      const i = y * N + x, i4 = i * 4 + 2, w = S[i4];
      if (w > 0) {
        any = true;
        // 분무기로 깊이 스민 칸(soak)은 천천히 마른다. soak 도 같이 줄어든다
        let d = dec;
        if (SK && SK[i] > 0) { d *= 1 - SOAK_SLOW * SK[i]; SK[i] = Math.max(0, SK[i] - dec * 0.6); }
        if (w <= 1) S[i4] = w > d ? w - d : 0;
      }
    }
    this._slumpFilm(wr);
    this.mark(wr.x0, wr.y0, wr.x1, wr.y1);
    if (!any) { this.anyWet = false; this.wetRect = null; this.poolRect = null; }
  }

  /**
   * 유물 위에 얇게 남은 젖은 흙은 시간이 지나며 이웃과 고르게 퍼진다(질척한 막이 흘러 뭉개짐):
   * 몇 칸짜리 작은 섬이 오려 붙인 조각처럼 남지 않고 옅은 얼룩으로 풀린다. 덮개 양은 보존한다
   */
  _slumpFilm(wr) {
    const S = this.S, A = this.A, M = this.mask, FILM = 0.06;
    const x0 = Math.max(1, wr.x0), x1 = Math.min(N - 2, wr.x1), y0 = Math.max(1, wr.y0), y1 = Math.min(N - 2, wr.y1);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = y * N + x;
      if (!M[i] || S[i * 4 + 2] < 0.5) continue;
      const ci = S[i * 4] - A[i];
      if (ci <= 0 || ci > FILM) continue;
      for (const j of [i + 1, i + N]) {
        if (!M[j] || S[j * 4 + 2] < 0.5) continue;
        const cj = S[j * 4] - A[j];
        if (cj > FILM * 1.5) continue;
        const mv = (Math.max(0, ci) - Math.max(0, cj)) * 0.18;
        if (mv > 0 ? ci - mv < 0 : cj + mv < 0) continue;
        S[i * 4] -= mv; S[j * 4] += mv;
      }
    }
  }

  /** 유물마다 바깥 2~4칸 고리(옆이 파였는지 보는 곳)와, 그 칸에서 가장 가까운 유물 칸의 높이 */
  /** crust.side 칸 너비만큼 유물 옆에도 같은 무른 완충층을 둔다: 그 칸의 윗면 = (그 유물 최고 높이 + crust.t) */
  _buildPocket() {
    this.pocket = null;
    const side = this.crust && this.crust.side;
    if (!side || !this.nPieces) return;
    const maxA = new Float32Array(this.nPieces);
    for (let i = 0; i < N * N; i++) { const p = this.piece[i]; if (p >= 0 && this.A[i] > maxA[p]) maxA[p] = this.A[i]; }
    const pk = this.pocket = new Float32Array(N * N);
    // 완충층 윗면은 겉 껍질(skin) 아래까지만: 계단·경사 블록에서 모래 테두리가 처음부터 겉에 드러나 유물 자리를 알려 주지 않게 (2026-12-03 tutankhamun)
    const skinT = (this.skin ? this.skin.t : 0) + 0.01;
    const dist = new Uint8Array(N * N).fill(255), near = new Int32Array(N * N).fill(-1);
    let front = [];
    for (let i = 0; i < N * N; i++) if (this.piece[i] >= 0) { dist[i] = 0; near[i] = this.piece[i]; front.push(i); }
    for (let d = 1; d <= side; d++) {
      const nx = [];
      for (const i of front) {
        const x = i % N, y = (i / N) | 0;
        for (const j of [x > 0 ? i - 1 : -1, x < N - 1 ? i + 1 : -1, y > 0 ? i - N : -1, y < N - 1 ? i + N : -1]) {
          if (j >= 0 && dist[j] === 255) { dist[j] = d; near[j] = near[i]; nx.push(j); if (!this.mask[j]) pk[j] = Math.min(maxA[near[i]] + this.crust.t, this.H0[j] - skinT); }
        }
      }
      front = nx;
    }
  }

  _buildRings() {
    const n = this.nPieces;
    this.rings = []; this.ringRef = [];
    if (!n || !this.piece) return;
    const dist = new Uint8Array(N * N).fill(255), near = new Int32Array(N * N).fill(-1);
    let front = [];
    for (let i = 0; i < N * N; i++) if (this.piece[i] >= 0) { dist[i] = 0; near[i] = i; front.push(i); }
    for (let d = 1; d <= 4; d++) {
      const nx = [];
      for (const i of front) {
        const x = i % N, y = (i / N) | 0;
        const nb = [x > 0 ? i - 1 : -1, x < N - 1 ? i + 1 : -1, y > 0 ? i - N : -1, y < N - 1 ? i + N : -1];
        for (const j of nb) if (j >= 0 && dist[j] === 255) { dist[j] = d; near[j] = near[i]; nx.push(j); }
      }
      front = nx;
    }
    const lists = Array.from({ length: n }, () => []), refs = Array.from({ length: n }, () => []);
    const thinL = Array.from({ length: n }, () => []), thinR = Array.from({ length: n }, () => []);
    // 가는 돌출부(다리·더듬이처럼 폭이 좁은 곳)의 둘레는 판정에서 뺀다: 틈이 좁아 끝까지 파내기 어렵다.
    // 가장 가까운 유물 칸 둘레 9×9 안의 유물 칸이 40% 미만이면 가는 부분으로 본다 (곧은 가장자리는 약 50%)
    const thick = new Int8Array(N * N).fill(-1);
    const isThick = (m) => {
      if (thick[m] >= 0) return thick[m];
      const mx = m % N, my = (m / N) | 0; let c = 0, tot = 0;
      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const x = mx + dx, y = my + dy; if (x < 0 || y < 0 || x >= N || y >= N) continue; tot++; if (this.mask[y * N + x]) c++; }
      return (thick[m] = c >= tot * 0.4 ? 1 : 0);
    };
    for (let i = 0; i < N * N; i++) {
      if (dist[i] < 2 || dist[i] > 4) continue;
      const m = near[i], p = this.piece[m];
      if (p < 0 || this.H0[i] < 0.02) continue;   // 블록 밖(테이블)은 볼 필요 없다
      if (isThick(m)) { lists[p].push(i); refs[p].push(this.A[m]); } else { thinL[p].push(i); thinR[p].push(this.A[m]); }
    }
    // 유물 전체가 가늘어 남는 둘레가 거의 없으면 전부 쓴다
    for (let p = 0; p < n; p++) if (lists[p].length < 30) { lists[p] = lists[p].concat(thinL[p]); refs[p] = refs[p].concat(thinR[p]); }
    this.rings = lists.map((l) => Int32Array.from(l));
    this.ringRef = refs.map((l) => Float32Array.from(l));
  }

  progress() {
    const S = this.S, A = this.A, idx = this.maskIdx, n = this.nPieces;
    let rev = 0, clean = 0, g = 0;
    const pc = this.pClean, pz = this.piece; pc.fill(0);
    const dmg = new Float32Array(Math.max(1, n)), dust = new Float32Array(Math.max(1, n)), dusty = new Int32Array(Math.max(1, n));
    for (let k = 0; k < idx.length; k++) {
      const i = idx[k], i4 = i * 4, p = pz[i];
      g += S[i4 + 3];
      if (p >= 0 && this.gone[p]) { rev++; clean++; if (this.core[i] === 1) pc[p]++; continue; }
      if (p >= 0) { dmg[p] += S[i4 + 3]; dust[p] += S[i4 + 1]; if (S[i4 + 1] > 0.12) dusty[p]++; }
      if (S[i4] <= A[i] + EPS) { rev++; if (S[i4 + 1] < 0.22) clean++; if (S[i4 + 1] < CLEAN_DUST && p >= 0 && this.core[i] === 1) pc[p]++; }
    }
    const c = Math.max(1, idx.length);
    // 유물별 판정. 떼어내기 버튼은 ①몸통 FOUND_FRAC 이상 깨끗 ②먼지 얼룩 거의 없음 ③둘레 흙이 유물보다 낮음 일 때만
    // (2D 조각이 덮였는지는 game.js 가 따로 본다)
    let found = 0;
    const rimNeed = this.mats.some((m) => m.flow >= 0.4) ? RIM_FRAC_FLOW : RIM_FRAC;
    const foundMask = [], pieceFrac = [], dustOk = [], rimFrac = [], damage = [];
    for (let p = 0; p < n; p++) {
      const fr = this.pCore[p] ? pc[p] / this.pCore[p] : 0;
      pieceFrac.push(fr); damage.push(dmg[p]);
      const tot = Math.max(1, this.pTot[p]);
      const dOk = this.gone[p] || (dust[p] / tot < DUST_MEAN_MAX && dusty[p] / tot < DUST_SPOT_MAX);
      dustOk.push(!!dOk);
      let rf = 1;
      const ring = this.rings[p];
      if (!this.gone[p] && ring && ring.length) {
        const ref = this.ringRef[p]; let low = 0;
        for (let k = 0; k < ring.length; k++) if (S[ring[k] * 4] <= ref[k] + RIM_SLACK) low++;
        rf = low / ring.length;
      }
      rimFrac.push(rf);
      // 먼지는 떼어내기를 막지 않는다 (dustOk 는 '깨끗함' 평가용으로만 남긴다)
      const ok = !!this.gone[p] || (fr >= FOUND_FRAC && rf >= rimNeed);
      foundMask.push(ok); if (ok) found++;
    }
    // 보존도: 전체 평균만 보면 한 유물이 깨지기 직전이어도 90%대로 보인다 (QA D-17) → 가장 많이 다친 유물의 손상도 반영
    let worst = 0;
    for (let p = 0; p < n; p++) worst = Math.max(worst, (this.gone[p] && this.goneDmg ? this.goneDmg[p] : dmg[p]) / DMG_LEVELS[2]);
    const preserve = Math.max(0, Math.min(1 - g / c * 4, 1 - 0.5 * Math.min(1.5, worst)));   // 난이도 1 은 손상 264(게이지 40%)까지 가므로 1 에서 자르지 않는다
    return { rimNeed, found, foundMask, pieceFrac, dustOk, rimFrac, damage, pieces: n, revealed: rev / c, clean: clean / c, preserve };
  }

  /** 떼어내기를 막고 있는 칸 몇 개 (화면 표시용). kind: 'body' = 아직 덮인 몸통, 'rim' = 둘레에 남은 흙 */
  blockers(p, kind, max = 5) {
    const S = this.S, out = [];
    if (kind === 'rim') {
      const ring = this.rings[p], ref = this.ringRef[p]; if (!ring) return out;
      const step = Math.max(1, Math.floor(ring.length / 60));
      for (let k = 0; k < ring.length && out.length < max * 6; k += step) if (S[ring[k] * 4] > ref[k] + RIM_SLACK) out.push(ring[k]);
    } else {
      const idx = this.maskIdx, step = Math.max(1, Math.floor(idx.length / 400));
      for (let k = 0; k < idx.length && out.length < max * 6; k += step) { const i = idx[k]; if (this.piece[i] === p && this.core[i] === 1 && (S[i * 4] > this.A[i] + EPS || S[i * 4 + 1] >= CLEAN_DUST)) out.push(i); }
    }
    // 서로 떨어진 것만 max 개
    const pick = [];
    for (const i of out) { const x = i % N, y = (i / N) | 0; if (pick.every((j) => Math.hypot(x - j % N, y - ((j / N) | 0)) > 14)) pick.push(i); if (pick.length >= max) break; }
    return pick;
  }

  /** 떼어낸 유물을 판에서 뺀다. 그 자리에는 유물 모양대로 오목한 자국이 남는다 */
  removePiece(p) {
    if (this.gone[p]) return;
    // 떼어내는 순간의 손상 합을 보관한다: 보존도·별·결과 창에 계속 반영 (QA H-01: 떼어낼수록 보존도가 오르던 문제)
    const gd = this.goneDmg || (this.goneDmg = new Float32Array(Math.max(1, this.nPieces)));
    { let sum = 0; for (let i = 0; i < N * N; i++) if (this.piece[i] === p && this.mask[i]) sum += this.S[i * 4 + 3]; gd[p] = sum; }
    this.gone[p] = 1;
    const S = this.S, A = this.A;
    let base = Infinity, x0 = N, y0 = N, x1 = 0, y1 = 0;
    for (let i = 0; i < N * N; i++) if (this.piece[i] === p && this.mask[i]) base = Math.min(base, A[i]);
    for (let i = 0; i < N * N; i++) {
      if (this.piece[i] !== p || !this.mask[i]) continue;
      const i4 = i * 4, x = i % N, y = (i / N) | 0;
      // 유물 바닥면 높이에서, 유물이 두꺼웠던 곳일수록 조금 더 깊게 눌린 자국
      // 자국은 얕게(최대 POCKET_DIP)만 눌리고, 유물 밑에 깔려 있던 석고가 바닥 두께 위로 POCKET_KEEP 이상 남는다:
      // 예전 식(두꺼운 곳일수록 35% 깊게)은 키 큰 유물(조선 백자)에서 자리 전체가 바닥 두께 F 에 붙어 어떤 도구로도 더 안 파였다 (사용자 지적 2026-12-03)
      const keep = Math.min(base - 0.004, this.F[i] + POCKET_KEEP);
      S[i4] = Math.max(this.F[i], keep, base - Math.min(POCKET_DIP, (A[i] - base) * 0.35) - 0.004 + (this.rnd[i] - 0.5) * 0.002);
      S[i4 + 1] = 0;   // 손상(G)은 남겨 둔다: 보존도·별점 계산에 그대로 들어가야 한다
      A[i] = 0; this.mask[i] = 0;
      if (this.P[i] > 0) this.P[i] = 0;   // 유물이 있던 자리 밑에서 자갈이 솟아 보이지 않게 (사용자 지적 2026-12-02 "이상한 회색 표시")
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    // 자국 가장자리: 격자 칸 그대로의 계단 턱이 진한 윤곽선처럼 보이지 않게 경계 2칸 띠를 두 번 고르게 한다 (남은 유물 칸은 건드리지 않음)
    {
      const bx0 = Math.max(1, x0 - 3), bx1 = Math.min(N - 2, x1 + 3), by0 = Math.max(1, y0 - 3), by1 = Math.min(N - 2, y1 + 3);
      const W = bx1 - bx0 + 1, tmp = new Float32Array(W * (by1 - by0 + 1));
      const band = (i) => { for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const j = i + dy * N + dx; if ((this.piece[j] === p) !== (this.piece[i] === p)) return true; } return false; };
      for (let it = 0; it < 2; it++) {
        for (let y = by0; y <= by1; y++) for (let x = bx0; x <= bx1; x++) {
          const i = y * N + x; let sum = 0;
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sum += S[(i + dy * N + dx) * 4];
          tmp[(y - by0) * W + (x - bx0)] = sum / 9;
        }
        for (let y = by0; y <= by1; y++) for (let x = bx0; x <= bx1; x++) {
          const i = y * N + x;
          if (this.mask[i] || this.H0[i] < 0.02 || !band(i)) continue;
          S[i * 4] = Math.max(this.F[i], tmp[(y - by0) * W + (x - bx0)]);
        }
      }
    }
    this.mark(x0 - 3, y0 - 3, x1 + 3, y1 + 3);
    if (this.hasFlow) this.markFlow(x0 - 3, y0 - 3, x1 + 3, y1 + 3);
  }

  /** 유물별 금(균열) 세기 0..255. level: 유물별 경고 단계(0|1|2), burst: 깨지는 유물 {p, k(0..1), cx, cy} */
  crackMap(level, burst) {
    const out = this._crack || (this._crack = new Uint8Array(N * N));
    out.fill(0);
    const S = this.S, n = this.nPieces;
    const tmp = this._ctmp || (this._ctmp = new Float32Array(N * N));
    for (let p = 0; p < n; p++) {
      if (this.gone[p]) continue;
      const lv = level[p] || 0, br = burst && burst.p === p ? burst : null;
      if (!lv && !br) continue;
      // 손상 칸 주변으로 번진다: 단계가 높을수록 넓게
      const R = br ? 0 : lv === 1 ? 5 : 10, gain = lv === 1 ? 2.2 : 3.2;
      let x0 = N, y0 = N, x1 = 0, y1 = 0;
      for (let i = 0; i < N * N; i++) if (this.piece[i] === p) { const x = i % N, y = (i / N) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (br) {
        const maxD = Math.hypot(x1 - x0, y1 - y0) || 1;
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
          const i = y * N + x; if (this.piece[i] !== p) continue;
          const d = Math.hypot(x - br.cx, y - br.cy) / maxD;
          out[i] = Math.round(255 * Math.max(0, Math.min(1, br.k * 2.2 - d * 1.4 + 0.25 + S[i * 4 + 3])));
        }
        continue;
      }
      // 가로·세로 상자 흐림으로 손상(G)을 번지게
      const bx0 = Math.max(0, x0 - R), bx1 = Math.min(N - 1, x1 + R), by0 = Math.max(0, y0 - R), by1 = Math.min(N - 1, y1 + R);
      for (let y = by0; y <= by1; y++) {
        let acc = 0;
        for (let x = bx0 - R; x <= bx1 + R; x++) {
          const xa = x + R, xr = x - R - 1;
          if (xa >= 0 && xa < N) acc += S[(y * N + xa) * 4 + 3];
          if (xr >= 0 && xr < N) acc -= S[(y * N + xr) * 4 + 3];
          if (x >= bx0 && x <= bx1) tmp[y * N + x] = acc / (2 * R + 1);
        }
      }
      for (let x = bx0; x <= bx1; x++) {
        let acc = 0;
        for (let y = by0 - R; y <= by1 + R; y++) {
          const ya = y + R, yr = y - R - 1;
          if (ya >= by0 && ya <= by1) acc += tmp[ya * N + x];
          if (yr >= by0 && yr <= by1) acc -= tmp[yr * N + x];
          if (y >= by0 && y <= by1) {
            const i = y * N + x;
            if (this.piece[i] === p) out[i] = Math.round(255 * Math.min(1, (acc / (2 * R + 1)) * gain + S[i * 4 + 3] * 0.5));
          }
        }
      }
    }
    return out;
  }

  /** 마무리: 유물 위에 남은 것을 frac(0..1) 만큼 털어낸다 */
  finishStep(frac) {
    const S = this.S, idx = this.maskIdx;
    for (let k = 0; k < idx.length; k++) {
      const i = idx[k];
      if (!this.mask[i]) continue;
      if (this.rnd[i] <= frac) { const i4 = i * 4; S[i4] = Math.min(S[i4], this.A[i] - UNDER); S[i4 + 1] = 0; }
    }
    this.mark(0, 0, N - 1, N - 1);
  }

  /**
   * 가루를 얹는다. 이미 드러난 유물 칸에는 얇게만 내려앉고, 떼어내기 판정 기준(CLEAN_DUST)을 넘겨 쌓지 않는다:
   * 유물 둘레를 칠 때마다 가루가 얹혀 진행도·떼어내기가 도로 내려가던 문제 (QA D-03). 원래 더 먼지가 많던 칸은 그대로 둔다
   */
  _addDust(i, a) {
    if (!(a > 0)) return;
    const S = this.S, i4 = i * 4;
    if (this.mask[i] && S[i4] <= this.A[i] + EPS) {
      const cap = CLEAN_DUST * 0.6;
      if (S[i4 + 1] < cap) S[i4 + 1] = Math.min(cap, S[i4 + 1] + a * 0.35);
      return;
    }
    S[i4 + 1] = Math.min(1.5, S[i4 + 1] + a);
  }

  _forDisc(cx, cy, r, fn) {
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(N - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(N - 1, Math.ceil(cy + r));
    const r2 = r * r;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const d2 = (x - cx) * (x - cx) + (y - cy) * (y - cy);
      if (d2 < r2) fn(y * N + x, 1 - d2 / r2, x, y);
    }
  }
  _forBox(cx, cy, r, fn) {
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(N - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(N - 1, Math.ceil(cy + r));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) fn(y * N + x, x, y);
  }
}
