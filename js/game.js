// 발굴 세션: 입력 → 시뮬레이션 → 렌더·파티클·소리
import { N, buildKit } from './kits.js';
import { Field, DMG_LEVELS, FOUND_FRAC } from './field.js';
import { Renderer } from './render.js';
import { Fx, drawGlow } from './fx.js';
import { TOOLS, toolFor } from './tools.js';
import { REACT_NAME, STEEL, toolKey, matCol, compat, absorbOf } from './compat.js';
import { recommendTools, verifyAdvice, bestUse, REC_MIN } from './advice.js';
import { t, has, applyI18n } from './i18n.js';

const IMPACT = 0.055;          // 누른 뒤 망치가 닿기까지 (초)
const TAP_DELAY = 0.09;        // 이 시간 안에 끌기 시작하면 타격 대신 긁기
const DRAG_CELLS = 5;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
// 안내 문구 안의 이름(도구·물성·유물)은 줄이 바뀌어도 낱말 중간에서 갈라지지 않게 줄바꿈 금지 공백으로 묶는다
const nb = (s) => String(s).replace(/ /g, '\u00A0');
/** 물성 이름 (지금 언어). 자갈 열을 쓰는 돌은 '자갈' */
const matLabel = (mat) => nb(t('mat.' + (mat.effCol === 'gravel' ? 'gravel' : mat.id)));
const STEAM_COL = [0.97, 0.97, 0.96];   // 증기 분사기 김 (가루 구름 그림을 흰색으로)
const SMOKE_COL = [0.62, 0.6, 0.58];    // 레이저가 태운 자리의 가는 연기
const TIP_GAP = 8;              // 같은 도구×물성 안내는 처음 2회 뒤로는 이 간격(초)으로만
// 물성별 허들 안내 (2026-12-03)
const HURDLE_DRY = new Set(['plaster', 'softplaster', 'soil', 'sand']);   // 문구가 '마른 ○○'라서 젖어 있을 때는 쓰지 않는 물성
const SOAK_FIRST = new Set(['plaster', 'softplaster', 'sandstone']);      // 적시기 도구로 분무기를 먼저 권하는 굳은 물성
const WEAK_EFF = 0.4;                                                      // 적셔도 나아지지 않는데 효율이 이보다 낮으면 '잘 안 듭니다'
const DEV_LOG = 'dig.devlog.v1';   // 개발용: 한 판 소요 시간 기록 (localStorage)
// 바닥 그림에서 비어 있는 작업 면의 위치 (그림에 대한 비율). 키트 정의의 matRect 로 덮어쓸 수 있다
const MAT_DEFAULT = { x: 0.2933, y: 0.19, w: 0.4134, h: 0.62 };   // dig_<키트>.webp: 가운데 정사각, 높이의 62%
const MAT_TABLE = { x: 0.2526, y: 0.1191, w: 0.4909, h: 0.7285 };  // dig_table.webp 의 올리브색 매트 (그림에서 잰 값)
const REST_COVER_MAX = 0.10;   // 유물 면적 대비 2D 조각이 덮은 비율이 이보다 크면 아직 떼어낼 수 없음
const PRY_T = { wobble: 0.3, end: 0.95 };   // 떼어내기 연출: 흔들림 → 들려 올라감
// 깨질 때 소리 종류 (CONTRACTS §4 shatter(kind))
const SHATTER_KIND = { joseon: 'ceramic', ammonite: 'fossil', dino: 'fossil', gems: 'gem', goldbar: 'metal', treasure: 'metal', bronze: 'metal', scarab: 'metal' };

export class DigSession {
  static async create(opts) {
    const seed = (Math.random() * 1e6) | 0;
    const built = await buildKit(opts.kit, seed);
    return new DigSession(opts, built, seed);
  }

  constructor(opts, built, seed) {
    this.o = opts; this.kit = opts.kit; this.sprites = opts.sprites; this.audio = opts.audio;
    this.field = new Field(this.kit, built, seed);
    this.built = built;

    const root = this.root = document.createElement('div');
    root.style.cssText = 'position:absolute;inset:0;overflow:hidden;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;cursor:none;background:#222';
    const mk = () => { const c = document.createElement('canvas'); c.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;display:block;pointer-events:none'; root.appendChild(c); return c; };
    this.glc = mk(); this.dc = mk(); this.fc = mk();
    // 안내 말풍선: 모양은 UI 의 .toast / .toast--warn 클래스가 정한다. 엔진은 보임·숨김(opacity)만 인라인으로 바꾼다.
    this.toast = document.createElement('div');
    this.toast.className = 'toast';
    this.toast.setAttribute('role', 'status');
    this.toast.style.opacity = '0';
    root.appendChild(this.toast);
    opts.stage.appendChild(root);
    // 상성 안내 툴팁: 포인터 옆에 뜬다. 기준점 = 아래 가운데 (.toast--tip 은 transform: translate(-50%,-100%))
    this.tipEl = document.createElement('div');
    this.tipEl.className = 'toast toast--warn toast--tip';
    this.tipEl.setAttribute('role', 'status');
    this.tipEl.style.opacity = '0';
    root.appendChild(this.tipEl);
    if (getComputedStyle(this.tipEl).position === 'static') {
      this.tipEl.style.cssText = 'position:absolute;left:50%;top:50%;transform:translate(-50%,-100%);padding:7px 12px;border-radius:14px;background:rgba(64,22,12,.9);color:#ffe9c8;border:1px solid rgba(255,170,90,.55);font:600 13px/1.35 system-ui,sans-serif;pointer-events:none;opacity:0;transition:opacity .2s;text-align:center;width:max-content;max-width:min(270px,86%);box-sizing:border-box;z-index:7;box-shadow:0 4px 14px rgba(0,0,0,.35)';
    }
    // UI 스타일이 아직 없으면(dev.html 등) 임시 모양으로 보이게 한다
    if (getComputedStyle(this.toast).position === 'static') {
      this.toast.style.cssText = 'position:absolute;left:50%;top:66px;transform:translateX(-50%);padding:8px 14px;border-radius:18px;background:rgba(20,16,12,.72);color:#f6efe2;font:500 13px/1.3 system-ui,sans-serif;pointer-events:none;opacity:0;transition:opacity .25s;text-align:center;width:max-content;max-width:92%;box-sizing:border-box;backdrop-filter:blur(6px)';
    }

    this.renderer = new Renderer(this.glc);
    this.renderer.setKit(this.kit, this.field, built.color);
    this.loadTable();
    this.fx = new Fx(this.fc, this.dc);
    this.fx.blockTest = (u, v) => {
      if (u < 0 || v < 0 || u >= 1 || v >= 1) return false;
      return this.field.H0[(Math.floor(v * N)) * N + Math.floor(u * N)] > 0.05;
    };
    // 조각이 블록 표면 경사를 따라 구르고, 가장자리에서 떨어지게: 그 자리의 표면 높이(hN)
    this.fx.heightAt = (u, v) => {
      if (u < 0 || v < 0 || u >= 1 || v >= 1) return 0;
      const i = (Math.floor(v * N)) * N + Math.floor(u * N);
      return Math.max(this.field.S[i * 4], this.field.A[i]);
    };

    // 수집 칸: 유물마다 물음표 칸이 떠 있다가, 찾으면 그 유물 그림으로 바뀐다
    this.slots = [];
    const bar = document.createElement('div');
    bar.className = 'dig-pieces';
    for (let i = 0; i < (built.nPieces || 0); i++) {
      const el = document.createElement('div');
      el.className = 'dig-piece';
      el.dataset.found = 'false'; el.dataset.progress = '0';
      el.setAttribute('role', 'img');
      bar.appendChild(el); this.slots.push({ el, found: false });
    }
    root.appendChild(bar);
    // 모양은 UI 의 .dig-pieces / .dig-piece / .dig-piece[data-found="true"] / .dig-piece--pop 이 정한다 (칸 크기 = CSS 변수 --piece).
    // UI 스타일이 없을 때(dev.html)만 임시 인라인 모양을 쓴다
    this.chipFallback = getComputedStyle(bar).position === 'static';
    if (this.chipFallback) {
      bar.style.cssText = 'position:absolute;left:50%;top:8px;transform:translateX(-50%);display:flex;gap:7px;pointer-events:none';
      for (const sl of this.slots) sl.el.style.cssText = 'width:var(--piece,44px);height:var(--piece,44px);border-radius:12px;background:rgba(24,19,14,.58);border:1.5px solid rgba(255,240,210,.28);display:grid;place-items:center;color:#f3e6c8;font:700 21px/1 system-ui,sans-serif;transition:transform .4s cubic-bezier(.2,1.6,.4,1),background .4s,border-color .4s;overflow:hidden';
    }

    // 아직 못 찾은 칸에는 그 유물의 실루엣(어두운 단색 + 가는 밝은 테)을 그린다. 획득하면 색 그림으로 바뀐다
    for (let i = 0; i < this.slots.length; i++) {
      const sl = this.slots[i];
      try {
        const src = this.pieceThumbMasked(i, 96, built.color);
        const dark = document.createElement('canvas'); dark.width = dark.height = 96;
        const dg = dark.getContext('2d');
        dg.drawImage(src, 0, 0); dg.globalCompositeOperation = 'source-in'; dg.fillStyle = '#241a12'; dg.fillRect(0, 0, 96, 96);
        const cv = document.createElement('canvas'); cv.width = cv.height = 96; cv.className = 'dig-piece__shape';
        const cg = cv.getContext('2d');
        // 실루엣에는 밝은 테 없음 (사용자 지시 2026-12-02 "안에 아이콘 형상에는 아웃라인 흰색 없어도 될 듯")
        cg.drawImage(dark, 0, 0);
        if (this.chipFallback) cv.style.cssText = 'width:84%;height:84%;opacity:.8';
        sl.el.appendChild(cv);
      } catch { /* 그림을 못 만들면 빈 칸 */ }
    }
    this.labelSlots();
    this.tool = TOOLS.chisel;
    this.ptr = { x: 0, y: 0, down: false, inside: false, type: 'mouse', id: -1, seen: false, upT: 9 };
    this.last = { x: 0, y: 0 };
    this.swing = { t: -1, hit: false };
    this.strikeTimer = 0; this.dragDist = 0; this.struck = false;
    this.puffT = 0; this.scrapeAcc = 0; this.dustAcc = 0; this.shake = 0;
    this.time = 0; this.active = 0; this.play = 0; this.progT = 0; this.lastClean = 0; this.revealMark = 0;
    this.hintT = {}; this.finishing = null; this.done = false; this.glow = 0; this.doneT = 0; this.canFinish = false;
    this.vel = { x: 0, y: 0 };
    this.pressT = 0; this.handStill = 0; this.handMode = null; this.rubPh = 0; this.crumbAcc = 0; this.pinchT = 0;
    this.waterTold = {}; this.dryT = {}; this.recBy = {}; this.tipCount = {}; this.zoomTold = false;
    this.sonicT = 0; this.sonicIdle = 0; this.sonicK = 0; this.sonicPushT = 0;
    this.dropT = 0; this.pourT = 0; this.drops = []; this.liftK = 0; this.rippleT = 0; this.clumpMats = new Map();
    const np = built.nPieces || 0;
    this.locked = false; this.failed = false;
    this.phase = 'dig';   // 'pick' = 도구 가방 고르는 중 (판 입력·판 시간 멈춤, main.js 가 setPhase 로 바꾼다)
    this.acquired = new Array(np).fill(false); this.ready = new Array(np).fill(false);
    this.levels = new Array(np).fill(0); this.warn = 0; this.warnedDanger = false; this.lastDmg = null;
    this.pryBtns = []; this.pryAnim = null; this.shatterSt = null; this.blockMarks = [];
    this.recoilT = 0; this.slipT = 0; this.hintShown = {}; this.weakT = {}; this.tipT = {}; this.toolTime = {};
    this.zoom = 1; this.pan = { x: 0, y: 0 }; this.touches = new Map(); this.pinch = null; this.gesture = false; this.panDrag = null;

    this._onDown = (e) => this.onDown(e); this._onMove = (e) => this.onMove(e);
    this._onUp = (e) => this.onUp(e); this._onLeave = () => { this.ptr.inside = false; };
    root.addEventListener('pointerdown', this._onDown);
    root.addEventListener('pointermove', this._onMove);
    root.addEventListener('pointerup', this._onUp);
    root.addEventListener('pointercancel', this._onUp);
    root.addEventListener('pointerleave', this._onLeave);
    root.addEventListener('contextmenu', (e) => e.preventDefault());
    root.addEventListener('wheel', (e) => {
      e.preventDefault();
      const b = this.root.getBoundingClientRect();
      const d = e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY;
      this.zoomAt(e.clientX - b.left, e.clientY - b.top, Math.exp(-d * 0.0016));
    }, { passive: false });

    this.ro = new ResizeObserver(() => this.layout());
    this.ro.observe(opts.stage);
    this.layout();

    this.running = true; this.prevT = performance.now();
    this._frame = (t) => this.frame(t);
    this.raf = requestAnimationFrame(this._frame);
  }

  /** 바닥 그림: 이 키트 것 한 장만 받는다 (dig_<키트ID>.webp → 공용 dig_table.webp → 절차적 바닥) */
  async loadTable() {
    const kit = this.kit;
    const tries = [
      [kit.table && kit.table.src ? kit.table.src : `assets/backgrounds/dig_${kit.id}.webp`, kit.matRect || MAT_DEFAULT],
      ['assets/backgrounds/dig_table.webp', MAT_TABLE],
    ];
    for (const [src, mat] of tries) {
      const img = await new Promise((res) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = src; });

      if (this.disposed) return;
      if (img) { try { this.renderer.setTable(img, mat); } catch (e) { console.warn(e); } return; }
    }
  }

  layout() {
    const st = this.o.stage, w = Math.max(50, st.clientWidth), h = Math.max(50, st.clientHeight);
    const b = this.kit.block;
    let ew = 1.7, eh = 1.4;
    if (b.type === 'slab') { ew = b.w; eh = b.h; }
    else if (b.type === 'tray') { ew = eh = 2.14; }
    else if (b.src && b.src.startsWith('goldbar')) { ew = 1.56; eh = 0.84; }
    else { ew = 1.56; eh = 1.36; }
    const pad = b.type === 'tray' ? 0.1 : 0.36;
    // 안전 영역: 위(유물 칩)·오른쪽(확대 캡슐) 등 UI 가 덮는 자리를 피해 블록을 놓는다.
    // #stage 의 CSS 변수 --stage-safe-top/right/bottom/left (px) 를 읽고, 없으면 위쪽만 칩 띠 아래 끝으로 잡는다.
    const cs = getComputedStyle(st), px = (n) => { const v = parseFloat(cs.getPropertyValue(n)); return Number.isFinite(v) ? Math.max(0, v) : null; };
    let sT = px('--stage-safe-top'); const sR = px('--stage-safe-right') || 0, sB = px('--stage-safe-bottom') || 0, sL = px('--stage-safe-left') || 0;
    if (sT === null) { const bar = this.root.querySelector('.dig-pieces'); sT = bar && bar.childElementCount ? bar.offsetTop + bar.offsetHeight + 4 : 0; }
    const aw = Math.max(50, w - sL - sR), ah = Math.max(50, h - sT - sB);
    this.center = { x: sL + aw / 2, y: sT + ah / 2 };
    // 가로로 넓은 화면(PC)에서는 판을 조금 작게 놓아 배경이 더 보이게 한다 (사용자 지시 2026-12-03 "확대돼 보여" → 줄이기). 세로·좁은 화면은 그대로
    const fill = aw > ah * 1.15 ? 0.72 : 1;
    const size = Math.min(aw / (ew + pad), ah / (eh + pad)) * 2 * fill;
    // fit: 블록(틀 포함)이 판 한 변에서 차지하는 비율 → 바닥 그림의 작업 면 안에 블록이 들어오게 하는 데 쓴다
    this.base = { size, fit: b.type === 'tray' ? 1.14 : Math.max(ew, eh) / 2 };
    this.w = w; this.h = h;
    this.toolScale = clamp(Math.min(w, h) * 0.52, 170, 340) / 730;
    this.applyView(true);
    this.bounds = this.root.getBoundingClientRect();
  }

  // ───────── 확대·이동 ─────────
  applyView(resized) {
    const z = this.zoom, size = this.base.size * z;
    // 100% 에서도 좌우·상하로 조금은 움직일 수 있다
    const maxPan = this.base.size * (z - 1) / 2 + this.base.size * 0.22;
    this.pan.x = clamp(this.pan.x, -maxPan, maxPan); this.pan.y = clamp(this.pan.y, -maxPan, maxPan);
    this.rect = { x: this.center.x - size / 2 + this.pan.x, y: this.center.y - size / 2 + this.pan.y, size };
    this.cell = size / N;
    if (resized) { this.renderer.resize(this.w, this.h, this.rect, this.base.size, this.base.fit, this.center); this.fx.resize(this.w, this.h, this.rect); }
    else { this.renderer.rect = this.rect; this.renderer.needsDraw = true; this.fx.rect = this.rect; this.fx.rebake(); }
    if (this.o.onZoom) this.o.onZoom(z);
  }
  /** 화면의 (px,py) 지점을 고정한 채 배율을 factor 배 한다 */
  zoomAt(px, py, factor) {
    const r = this.rect, u = (px - r.x) / r.size, v = (py - r.y) / r.size;
    const z = clamp(this.zoom * factor, 1, 3);
    if (z === this.zoom) return;
    this.zoom = z;
    const size = this.base.size * z;
    this.pan.x = px - u * size - (this.center.x - size / 2);
    this.pan.y = py - v * size - (this.center.y - size / 2);
    this.applyView(false);
  }
  zoomBy(factor) { this.zoomAt(this.center.x, this.center.y, factor); }
  /** 버튼·키: 20%p 씩 (100 → 120 → … → 300). 사용자 지시 2026-12-02 */
  zoomStep(dir) {
    const t = clamp(Math.round((this.zoom + 0.2 * dir) * 5) / 5, 1, 3);
    if (Math.abs(t - this.zoom) > 1e-6) this.zoomBy(t / this.zoom);
  }
  resetZoom() { this.zoom = 1; this.pan.x = 0; this.pan.y = 0; this.applyView(false); }
  panBy(dx, dy) { this.pan.x += dx; this.pan.y += dy; this.applyView(false); }

  /** end: 양끝 도구의 끝 ('pick' | 'brush') */
  /** 'pick'(도구 고르기: 파기·판 시간 멈춤) | 'dig' */
  setPhase(ph) { this.phase = ph === 'pick' ? 'pick' : 'dig'; if (this.phase === 'pick') this._cancelDig(); }

  setTool(id, end) {
    if (!TOOLS[id]) return;
    this.tool = toolFor(id, end); this.swing.t = -1; this.loop(null);
  }

  // ───────── 입력 ─────────
  _pos(e) { const b = this.bounds; this.ptr.x = e.clientX - b.left; this.ptr.y = e.clientY - b.top; }
  tip() { const p = this.ptr; return p.type === 'touch' ? { x: p.x - 6, y: p.y - 46 } : { x: p.x, y: p.y }; }
  grid(t) { return { x: (t.x - this.rect.x) / this.cell, y: (t.y - this.rect.y) / this.cell }; }
  /** 분무기: 노즐 끝(tip)에서 분사 방향으로 sprayReach 칸 앞 = 물방울이 떨어져 적시는 원의 중심 (스테이지 px). 도구 그림의 회전(sprayAng)을 따른다 */
  sprayAim(tip) {
    const tl = this.tool, spr = this.sprites && this.sprites[tl.sprite || tl.id];
    const d = (spr && spr.nozzleDir) || tl.sprayDir || [0, 1], R = (tl.sprayReach || 0) * this.cell, a = this.sprayAng || 0;
    const c = Math.cos(a), s = Math.sin(a), dx = d[0] * c - d[1] * s, dy = d[0] * s + d[1] * c, L = Math.hypot(dx, dy) || 1;
    return { x: tip.x + dx / L * R, y: tip.y + dy / L * R };
  }

  _pinchState() {
    const [a, b] = [...this.touches.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
  }
  _cancelDig() { this.ptr.down = false; this.ptr.upT = 9; this.swing.t = -1; this.loop(null); }

  onDown(e) {
    this.bounds = this.root.getBoundingClientRect();
    const bx = e.clientX - this.bounds.left, by = e.clientY - this.bounds.top;
    // 두 손가락: 확대·이동 (발굴은 멈춘다)
    if (e.pointerType === 'touch') {
      this.touches.set(e.pointerId, { x: bx, y: by });
      try { this.root.setPointerCapture(e.pointerId); } catch { /* 무시 */ }
      if (this.touches.size >= 2) {
        e.preventDefault();
        if (this.touches.size === 2) { this._cancelDig(); this.gesture = true; this.pinch = this._pinchState(); }
        return;
      }
    }
    // 마우스 오른쪽·가운데 버튼 끌기: 이동
    if (e.pointerType === 'mouse' && e.button !== 0) {
      e.preventDefault();
      this.panDrag = { id: e.pointerId, x: bx, y: by };
      try { this.root.setPointerCapture(e.pointerId); } catch { /* 무시 */ }
      return;
    }
    if (this.ptr.down || this.done || this.finishing || this.gesture || this.locked) return;
    // 떼어내기 버튼 둘레(마우스 18px · 손가락 24px)를 눌러도 떼어낸다: 도구를 든 채로는 버튼을 살짝 빗나가 유물을 치기 쉬웠다 (사용자 지적 2026-12-03)
    { const pi = this._pryNear(e.clientX, e.clientY, e.pointerType === 'touch' ? 24 : 18); if (pi >= 0) { e.preventDefault(); this._setNearPry(-1); this.startPry(pi); return; } }
    if (this.phase === 'pick') { e.preventDefault(); if (this.o.onPickTap) this.o.onPickTap(); return; }   // 도구를 고르는 중에는 파지 않는다
    e.preventDefault();
    const p = this.ptr;
    p.type = e.pointerType || 'mouse'; p.id = e.pointerId; p.down = true; p.inside = true; p.seen = true;
    try { this.root.setPointerCapture(e.pointerId); } catch { /* 무시 */ }
    this._pos(e);
    this.last = this.grid(this.tip());
    this.dragDist = 0; this.struck = false; this.strikeTimer = TAP_DELAY; this.puffT = 0;
    this.pressT = 0; this.handStill = 0; this.handMode = null; this.dropT = 0; this.pourT = 0;
    this.call('unlock');
  }
  onMove(e) {
    const p = this.ptr;
    if (this.panDrag && e.pointerId === this.panDrag.id) {
      const b = this.bounds, x = e.clientX - b.left, y = e.clientY - b.top;
      this.panBy(x - this.panDrag.x, y - this.panDrag.y);
      this.panDrag.x = x; this.panDrag.y = y; this._pos(e); p.inside = true;
      return;
    }
    if (e.pointerType === 'touch' && this.touches.has(e.pointerId)) {
      const t = this.touches.get(e.pointerId), b = this.bounds;
      t.x = e.clientX - b.left; t.y = e.clientY - b.top;
      if (this.pinch && this.touches.size === 2) {
        const n = this._pinchState(), o = this.pinch;
        this.pan.x += n.mx - o.mx; this.pan.y += n.my - o.my;
        this.applyView(false);
        this.zoomAt(n.mx, n.my, n.d / o.d);
        this.pinch = n;
        return;
      }
      if (this.gesture) return;
    }
    if (p.down && e.pointerId !== p.id) return;
    if (!p.down) { p.type = e.pointerType || 'mouse'; if (p.type === 'touch') return; }
    this._pos(e); p.inside = true; p.seen = true;
    if (!p.down) this._setNearPry(this._pryNear(e.clientX, e.clientY, 18));
  }
  /** 화면 좌표가 보이는 떼어내기 버튼(몸통 + pad px) 안이면 그 유물 번호, 아니면 -1 */
  _pryNear(cx, cy, pad) {
    for (let i = 0; i < this.pryBtns.length; i++) {
      const b = this.pryBtns[i]; if (!b || b.hidden) continue;
      const r = (b.querySelector('.pry-btn__body') || b).getBoundingClientRect();
      if (cx >= r.left - pad && cx <= r.right + pad && cy >= r.top - pad && cy <= r.bottom + pad) return i;
    }
    return -1;
  }
  /** 버튼 가까이에서는 도구 그림을 감추고(drawToolAt) 손가락 커서 + 버튼 강조(.is-near) — '지금 누르면 떼어낸다'가 보이게 */
  _setNearPry(i) {
    if (i === (this.nearPry ?? -1)) return;
    const old = this.pryBtns[this.nearPry]; if (old) old.classList.remove('is-near');
    this.nearPry = i;
    if (i >= 0 && this.pryBtns[i]) this.pryBtns[i].classList.add('is-near');
    this.root.style.cursor = i >= 0 ? 'pointer' : 'none';
  }
  onUp(e) {
    const p = this.ptr;
    if (this.panDrag && e.pointerId === this.panDrag.id) { this.panDrag = null; return; }
    if (e.pointerType === 'touch') {
      this.touches.delete(e.pointerId);
      if (this.touches.size < 2) this.pinch = null;
      if (this.gesture) { if (this.touches.size === 0) this.gesture = false; this._cancelDig(); return; }
    }
    if (!p.down || e.pointerId !== p.id) return;
    p.down = false; p.upT = 0;
    // 짧게 톡 누르고 뗀 경우에도 한 번은 친다
    if (this.tool.tap && !this.struck && this.dragDist < DRAG_CELLS && this.swing.t < 0) this.startStrike();
    // 맨손: 짧게 톡 = 뜯기·부러뜨리기
    if (this.tool.hand && this.dragDist < DRAG_CELLS && this.pressT < this.tool.hand.rubT && !this.done && !this.finishing) this.doPluck();
    this.loop(null);
  }

  relicKind() { return this.kit.shatter || SHATTER_KIND[this.kit.id] || 'stone'; }
  /** 소리 상태 (사운드부 요청 2026-12-03, CONTRACTS §4 제안): 그 칸의 효율 열 물성(col — 자갈)·고인 물(pool 0..1)·파인 깊이(depth 0 겉 ~ 1 바닥). audio.js 가 선택 인자로 받는다 */
  sfxState(gx, gy, mat) {
    const f = this.field, x = clamp(Math.round(gx), 0, N - 1), y = clamp(Math.round(gy), 0, N - 1), i = y * N + x;
    const top = f.H0[i], span = top - f.F[i];
    const o = { pool: +clamp(Math.max(0, f.S[i * 4 + 2] - 1) / 0.6, 0, 1).toFixed(2), depth: span > 1e-4 ? +clamp((top - f.S[i * 4]) / span, 0, 1).toFixed(2) : 0 };
    if (mat && mat.effCol && mat.effCol !== mat.id) o.col = mat.effCol;
    return o;
  }
  call(name, ...a) { try { const f = this.audio && this.audio[name]; if (f) f.apply(this.audio, a); } catch { /* 소리 오류는 게임을 멈추지 않는다 */ } }
  loop(kind, mat, speed, extra) {
    if (kind === this.loopKind && kind === null) return;
    this.loopKind = kind;
    let o;
    if (kind) {
      o = { tool: this.tool.id, mat: mat ? mat.id : this.field.mats[0].id, speed: speed ?? 1, wet: this.field.info(this.last.x, this.last.y).wet };
      Object.assign(o, this.sfxState(this.last.x, this.last.y, mat));   // 소리 상태: col·pool·depth
      if (extra) Object.assign(o, extra);
    }
    this.call('setLoop', kind, o);
  }
  hint(key, text, gap = 5, kind = '') {
    const now = this.time;
    if (this.hintT[key] && now - this.hintT[key] < gap) return;
    this.hintT[key] = now;
    this.toast.dataset.kind = kind;   // 'tip' = 도움말 형식(TIP), 그 밖은 빈 값. 모양은 UI 가 정한다
    // 유물이 다치는 쪽 안내는 경고 모양
    this.toast.classList.toggle('toast--warn', /^(hit|danger|caution|broken)/.test(key));
    this.toast.textContent = text; this.toast.style.opacity = '1';
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { this.toast.style.opacity = '0'; }, 2200);
  }

  startStrike() { this.swing.t = 0; this.swing.hit = false; this.struck = true; }

  doStrike() {
    const tool = this.tool, tip = this.tip(), g = this.grid(tip);
    const wetAt = this.field.info(g.x, g.y).wet;   // 치기 전의 젖음 → 소리가 둔해진다
    // 치기 전, 맞는 자리 둘레에 광택 있는 껍질(금속·도색)이 얼마나 있는지 본다 → 그만큼은 얇은 금속 조각이 튄다
    let shell = null, shellN = 0;
    if (tool.tap) {
      const rr = tool.tap.r * 0.7;
      for (let q = 0; q < 8; q++) {
        const an = q * Math.PI / 4, m = this.field.info(g.x + Math.cos(an) * rr, g.y + Math.sin(an) * rr).mat;
        if (m && m.debris === 'flake' && m.gloss > 0.5) { shell = m; shellN++; }
      }
    }
    const res = this.field.strike(g.x, g.y, tool, 1);
    const mat = res.mat, cell = this.cell;
    const big = tool.id === 'hammer';
    const ss = this.sfxState(g.x, g.y, mat);   // 소리 상태: col·pool·depth
    // 블록 바닥(바닥 두께 F)을 쳤다: 아무 반응이 없으면 고장처럼 보이므로 튕김 + 한 판에 두 번까지 안내 (사용자 지적 2026-12-03)
    if (!res.blocked && !res.hitArt && res.removed < 0.0005 && this.field.atFloor(g.x, g.y)) {
      this.bounceFx(tip, mat);
      this.call('strike', tool.id, mat.id, 0.35, wetAt, { eff: 0, react: 'bounce', floor: true, ...ss });
      this.floorTip();
      return;
    }
    if (res.blocked) {
      // 효과 0: 높이 변화 없음. 도구가 튕겨 오르고 짧게 '헛친' 느낌만
      const kind = res.react === 'M' ? 'mark' : 'bounce';
      this.bounceFx(tip, mat);
      this.call('strike', tool.id, mat.id, 0.35, wetAt, { eff: 0, react: kind, ...ss });
      this.compatFail(mat, 'tap');
      if (res.hitArt) { this.lastDmg = tool; this.lastDmgKind = 'strike'; }
      return;
    }
    const react = res.react, rname = REACT_NAME[react] || 'chunk';
    const vol = res.removed;
    const amt = clamp(vol / (big ? 60 : 26), 0, 1);
    this.fx.push(tip.x, tip.y, tool.tap.r * cell * 1.3, null, null, big ? 220 : 120);
    if (vol > 0.002 || react === 'Z') {
      const wet = this.field.info(g.x, g.y).wet;
      const f0 = this.field.mats[0];   // 껍질 아래 본체 물성
      const chipPx = (mat.chip === 'coarse' ? 11 : mat.chip === 'medium' ? 7.5 : 5) * cell * (big ? 1.15 : 1);
      if (react === 'S') {
        // 뭉개짐: 깨지지 않고 움푹 — 덩어리 몇 개, 가루 없음
        // 젖은 흙·모래는 색이 짙은 축축한 덩어리로 떨어진다
        this.fx.debris(tip.x, tip.y, wet > 0.45 ? this.clumpMat(mat) : { ...mat, debris: 'clump' }, amt * (wet > 0.45 ? 0.2 : 0.4), Math.max(3, chipPx * 0.6), null, { impact: big ? 'hammer' : 'chisel', wet });
      } else if (react === 'D') {
        // 찌그러짐: 파편도 번쩍임도 없다 (사용자 지시 2026-12-02: 타격 반짝임 제거). 판의 눌린 자국으로만 보인다
      } else if (react === 'F' && mat.id === 'metal') {
        // 금속 껍질이 찢김 (사용자 지시 2026-12-02 "금색으로 쪼개져야"): 납작하고 각진 금색 판 조각 + 고운 금박 가루.
        // 껍질 아래 석고까지 깨진 만큼만 석고 조각이 조금 섞인다 (흰 가루 구름은 거의 없이)
        const under = Math.max(0, vol - (res.skinCut || 0)), uAmt = clamp(under / (big ? 60 : 26), 0, 1);
        const pierce = (res.skinCut || 0) > 0.002;
        this.fx.debris(tip.x, tip.y, { ...mat, debris: 'flake' }, pierce ? Math.max(0.45, amt) : Math.max(0.1, amt), Math.max(pierce ? 6 : 3.5, pierce ? 9 * cell * (big ? 1.15 : 1) : chipPx * 0.8), null, { impact: big ? 'hammer' : 'chisel' });
        if (uAmt > 0.01 && f0) this.fx.debris(tip.x, tip.y, f0, uAmt * 0.4, Math.max(3, chipPx * 0.6), null, { impact: 'crumb', wet });
        if (uAmt > 0.01 && f0 && f0.dust > 0.05 && wet < 0.5) this.fx.dust(tip.x, tip.y, this.kit.dust, uAmt * f0.dust * 0.2, tool.tap.r * cell * 0.6);
        this.fx.gild(tip.x, tip.y, mat.colorA, mat.colorB, pierce ? 0.45 + amt * 0.5 : 0.12, tool.tap.r * cell * 0.8);
        this.gildStock = Math.min(1, (this.gildStock || 0) + (pierce ? 0.35 : 0.08));
      } else if (react === 'F') {
        // 얇게 벗겨짐: 말린 얇은 조각 (금속은 가루 없이 반짝이는 띠)
        this.fx.debris(tip.x, tip.y, { ...mat, debris: 'flake' }, amt, Math.max(3.5, chipPx * 0.8));
        if (mat.dust > 0.05 && wet < 0.5) this.fx.dust(tip.x, tip.y, this.kit.dust, amt * mat.dust * 0.6, tool.tap.r * cell * 0.7);
      } else if (react === 'Z') {
        // 긁힘: 알갱이 몇 개와 가루 조금 (물성 색)
        this.fx.debris(tip.x, tip.y, this.grainMat(mat), 0.02, 2);
        if (wet < 0.5) this.fx.dust(tip.x, tip.y, mat.colorA, 0.05, Math.max(5, 4 * cell));
      } else if (react === 'K') {
        // 박힌 자갈이 통째로 빠져 굴러감
        this.fx.debris(tip.x, tip.y, { ...mat, debris: 'chunk' }, amt, Math.max(5, 8 * cell));
      } else {
        // 껍질 가장자리를 쳤으면 속 물성 조각은 그만큼 줄이고, 얇은 금속 조각을 섞는다
        const shellK = shell && shell !== mat ? shellN / 8 : 0;
        // 금속 껍질: 이번 타격에 깎인 부피 가운데 껍질 몫(fm)만큼 금색 판 조각·금박 가루, 나머지만 속 물성(석고) 조각·가루
        const metalShell = shell && shell.id === 'metal' && shell !== mat;
        const fm = metalShell ? clamp((res.skinCut || 0) / Math.max(1e-6, vol), 0, 1) : 0;
        if (metalShell && (shellK > 0 || fm > 0.02)) {
          this.fx.debris(tip.x, tip.y, { ...shell, debris: 'flake' }, clamp(Math.max(0.3, amt) * (0.4 + shellK) + fm * 0.6, 0.15, 1), Math.max(5, 8 * cell * (big ? 1.15 : 1)), null, { impact: big ? 'hammer' : 'chisel' });
          this.fx.gild(tip.x, tip.y, shell.colorA, shell.colorB, 0.2 + 0.5 * Math.max(fm, shellK), tool.tap.r * cell * 0.8);
          this.gildStock = Math.min(1, (this.gildStock || 0) + 0.2);
        } else if (shellK > 0) this.fx.debris(tip.x, tip.y, { ...shell, debris: 'flake' }, Math.max(0.3, amt) * (0.5 + shellK), Math.max(3.5, 5 * cell));
        const keep = metalShell ? (1 - fm) * (1 - 0.5 * shellK) : 1 - 0.6 * shellK;
        // 젖은 흙·모래는 가루 없이 색이 짙은 축축한 덩어리로 떠진다
        this.fx.debris(tip.x, tip.y, wet > 0.45 && mat.flow > 0 ? this.clumpMat(mat) : mat, amt * keep * (wet > 0.45 && mat.flow > 0 ? 0.3 : 1), Math.max(4, react === 'P' ? chipPx * 0.5 : chipPx), null, { impact: big ? 'hammer' : 'chisel', wet });
        if (mat.dust > 0.05 && wet < 0.5) this.fx.dust(tip.x, tip.y, this.kit.dust, amt * mat.dust * (react === 'P' ? 1.6 : 1) * (metalShell ? keep : 1), tool.tap.r * cell * 0.9);
      }
      if (STEEL.has(tool.id) && matCol(mat) === 'stone' && Math.random() < 0.12) this.fx.sparks(tip.x, tip.y);
      if (react !== 'D') this.call('crumble', matCol(mat) === 'gravel' ? 'gravel' : mat.id, amt, wetAt, ss);
    }
    this.call('strike', tool.id, mat.id, clamp(0.55 + amt * 0.45, 0, 1), wetAt, { eff: +res.eff.toFixed(2), react: rname, relic: res.hitArt ? this.relicKind() : undefined, kit: this.kit.id, ...ss });
    this.shake = Math.max(this.shake, (big ? 4.5 : 1.6 + amt) * (react === 'S' || react === 'D' ? 0.6 : react === 'Z' ? 0.35 : 1));
    if (navigator.vibrate && this.ptr.type === 'touch') { try { navigator.vibrate(big ? 18 : 8); } catch { /* 무시 */ } }
    if (res.eff < 0.25) this.compatWeak(mat, 'tap', 1);
    else this.effTip(mat, 'tap', res.eff, 0.6, wetAt);
    if (!res.hitArt) this.wideTip(g);
    if (res.hitArt) { this.lastDmg = tool; this.lastDmgKind = 'strike'; }
    if (res.hitArt) { this.hitHint(); this.shake = Math.max(this.shake, 3); }
  }

  /** 블록 바닥에 닿았을 때의 안내: 한 판에 두 번까지, 4초 간격 */
  floorTip() {
    const n = this.hintShown.floor || 0, last = this.tipT.floor;
    if (n >= 2 || (last !== undefined && this.time - last < 4)) return;
    this.hintShown.floor = n + 1; this.tipT.floor = this.time;
    this.hint('floor', t('msg.floor'), 0, 'tip');
  }

  /** 튕김·미끄러짐 연출 (compat.md 4.1절) */
  bounceFx(tip, mat) {
    const col = matCol(mat);
    this.recoilT = 0.18;
    this.shake = Math.max(this.shake, 0.5);
    if (navigator.vibrate && this.ptr.type === 'touch') { try { navigator.vibrate([6, 30, 6]); } catch { /* 무시 */ } }
    // 불꽃은 강철 × 석영질 돌(암석·사암)일 때만. 금속·도색 면은 접점 반짝임
    if (STEEL.has(this.tool.id) && col === 'stone') { if (Math.random() < 0.12) this.fx.sparks(tip.x, tip.y); }   // 불꽃은 강철 × 단단한 암석만 (사암·금은 없음)
    else if (col === 'metal' || col === 'paint') { if (!STEEL.has(this.tool.id)) this.fx.dust(tip.x, tip.y, this.kit.dust, 0.03, 6); }   // 나무·플라스틱은 자국 없이 '툭', 먼지만 조금
  }

  /** 효과 없음 안내(효율 0·튕김): 포인터 옆 작은 툴팁 + 추천 도구 표시. 같은 도구×물성은 처음 2회, 그 뒤로는 TIP_GAP 초 간격 */
  compatFail(mat, mode) { this.compatTip(mat, mode, 'none'); }
  /** 효율이 아주 낮은 조합(0 < 효율 < 0.25)을 1.5초 넘게 쓰면 한 단계 약한 안내 */
  compatWeak(mat, mode, dt) {
    const key = `${toolKey(this.tool)}|${matCol(mat)}`;
    const held = this.weakT[key] = (this.weakT[key] || 0) + dt;
    if (held < 1.5) return;
    this.weakT[key] = 0;
    this.compatTip(mat, mode, 'weak');
  }
  compatTip(mat, mode, level) {
    const tk = toolKey(this.tool), col = matCol(mat), key = `${level}|${tk}|${col}`;
    const n = this.hintShown[key] || 0, last = this.tipT[key];
    if (n >= 2 && last !== undefined && this.time - last < TIP_GAP) return;
    if (n < 2 && last !== undefined && this.time - last < 1.2) return;   // 연타해도 겹쳐 뜨지 않게
    this.hintShown[key] = n + 1; this.tipT[key] = this.time;
    // 방금 게임이 권한 도구를 그 물성에 썼는데 '효과 없음'이 뜬다면 추천이 틀렸던 것이다 → 개발용 경고
    const lr = this.recBy[col];
    if (level === 'none' && lr && this.time - lr.t < 30 && lr.ids.includes(this.tool.id)) console.warn(`[advice] 모순: ${lr.where} 에서 ${this.tool.id} 를 권했는데 ${col} 에 효과 없음`);
    // 그 자리 물성에 실제로 듣는 도구 (유물이 가까우면 안전한 것, 없으면 손상이 작은 것을 '살살')
    const g = this.grid(this.tip());
    const a = this.advise('compat', { mat, wet: this.field.info(g.x, g.y).wet, nearArt: this.nearArtAt(g.x, g.y), exclude: [this.tool.id] });
    const vars = { tool: nb(t('tool.' + this.tool.id + (this.tool.end === 'brush' ? '.brush' : ''))), mat: matLabel(mat), rec: a.rec };
    this.tipEl.dataset.kind = level;   // 'none'(효과 없음) | 'weak'(약함) — 모양은 UI 가 정한다
    // 물성별 허들 안내 (2026-12-03): 그 물성의 성질 한 줄(왜 안 되는지) + 할 일 한 줄. 적시면 지금 도구가 잘 드는 물성이면 '적셔라'
    const wetHere = this.field.info(g.x, g.y).wet, why = this.hurdleReason(mat, wetHere);
    if (why) {
      const act = this.soakHelps(mat, mode, wetHere) ? this.soakAct(mat)
        : a.ids.length ? t(a.careful ? 'msg.hurdle.useCare' : 'msg.hurdle.use', vars) : a.pack ? t('msg.loadout.pack', { rec: a.pack }) : '';
      this.showTip(act ? why + ' ' + act : why);
      return;
    }
    // 듣는 도구가 가방 밖에만 있으면 '다음 판에는 ○○를 챙겨 보세요' 를 붙인다 (도구 가방)
    this.showTip(t(`msg.compat.${level}${a.ids.length ? (a.careful ? 'Care' : 'Rec') : ''}`, vars) + (a.pack ? ' ' + t('msg.loadout.pack', { rec: a.pack }) : ''));
  }

  /** 그 물성이 왜 지금 방법으로 잘 안 되는지 한 줄 (msg.hurdle.<열>[.wet]). 마른 쪽 문구는 이미 젖어 있으면 쓰지 않는다. 없으면 '' */
  hurdleReason(mat, wet) {
    const col = matCol(mat), wk = `msg.hurdle.${col}.wet`, dk = `msg.hurdle.${col}`;
    if (wet > 0.5) { if (has(wk)) return t(wk); if (HURDLE_DRY.has(col)) return ''; }
    return has(dk) ? t(dk) : '';
  }
  /** 지금 도구가 그 물성을 적시면 훨씬 잘 드는가 (마른 효율의 1.25배 이상, 0.3 이상, 물을 먹는 물성) */
  soakHelps(mat, mode, wet = 0) {
    if (wet > 0.3 || absorbOf(mat) < 0.5) return false;
    const dry = compat(this.tool, mat, 0, mode).eff, soaked = compat(this.tool, mat, 1, mode);
    return soaked.eff >= dry * 1.25 && soaked.eff >= 0.3 && !'BMTU'.includes(soaked.react);
  }
  /** 적시기 도구: 석고·사암처럼 굳은 물성은 분무기 먼저, 흙·모래·진흙은 물컵 먼저. 가방에 있는 것 → 없으면 '다음 판에 챙기세요' */
  soakAct(mat) {
    const order = SOAK_FIRST.has(matCol(mat)) ? ['sprayer', 'water', 'dropper'] : ['water', 'sprayer', 'dropper'];
    const bag = this.o.loadout ? this.o.loadout() : null;
    const id = order.find((x) => TOOLS[x] && (!bag || bag.includes(x)));
    if (id) { if (this.o.onRecommend) this.o.onRecommend([id]); return t('msg.hurdle.soak', { rec: nb(TOOLS[id].name) }); }
    return t('msg.hurdle.soakPack', { rec: nb(TOOLS[order[0]].name) });
  }
  /** 긁기·타격 뒤 안내: 아주 약하면(0.25 미만, 또는 0.4 미만인데 적셔도 나아지지 않음) 약함 안내, 적시면 잘 드는 마른 물성이면 '적셔라' */
  effTip(mat, mode, eff, dt, wet) {
    if (eff < 0.25 || (eff < WEAK_EFF && !this.soakHelps(mat, mode, wet ?? this.field.info(this.last.x, this.last.y).wet))) this.compatWeak(mat, mode, dt);
    else this.waterTip(mat, mode, dt, wet);
  }

  /** 마른 흙·모래·석고처럼 적시면 지금 도구가 훨씬 잘 듣는 물성을 한동안 마른 채 파고 있으면 "물을 부으면 잘 파져요" (물성마다 한 번).
   *  고정 규칙이 아니라 상성표로 판단한다: 젖은 효율이 마른 효율의 1.25배 이상일 때만. */
  /** 물을 먹지 않는 면(금속·도색·암석, 도자기·금속 유물)에 물을 쓰면 상단 TIP 한 번: "{mat}은 물에 젖지 않습니다" (물성마다 1회, 다시는 20초 뒤) */
  noAbsorbTip(gx, gy) {
    const f = this.field, i = Math.round(gy) * N + Math.round(gx);
    if (i < 0 || i >= N * N) return;
    const a = f.absorbAt ? f.absorbAt(i) : 1;
    if (a < 0 || a >= 0.5) return;
    const im = f.info(gx, gy);
    const relic = !im.matter && im.art;
    const name = relic ? (has('kit.' + this.kit.id + '.relicMat') ? t('kit.' + this.kit.id + '.relicMat') : t('msg.relic')) : matLabel(im.mat);
    const key = 'noabsorb|' + (relic ? 'relic' : matCol(im.mat));
    const n = this.hintShown[key] || 0, last = this.tipT[key];
    if (last !== undefined && this.time - last < 20) return;
    if (n >= 1 && last !== undefined && this.time - last < 20) return;
    this.hintShown[key] = n + 1; this.tipT[key] = this.time;
    let text = t('msg.noAbsorb', { mat: nb(name) });
    if (!relic) { const line = this.adviceLine('noabsorb', { mat: im.mat, wet: 0 }, this.nearArtAt(gx, gy)); if (line && line !== t('msg.advice.bare')) text += ' ' + line; }
    this.hint('noabsorb', text, 0, 'tip');
  }

  waterTip(mat, mode, dt, wet) {
    const col = matCol(mat);
    if (wet === undefined) wet = this.field.info(this.last.x, this.last.y).wet;
    if (!this.soakHelps(mat, mode, wet)) return;
    const held = this.dryT[col] = (this.dryT[col] || 0) + dt;
    if (held < 4) return;
    // 물성마다 한 판에 3번까지, 20초 간격 (처음엔 4초 파고 나서). 2026-12-03 전: 물성마다 한 번뿐이라 마른 채 계속 파도 다시 알려 주지 않았다
    const n = this.waterTold[col] || 0, last = this.tipT['water|' + col];
    if (n >= 3 || (last !== undefined && this.time - last < 20)) return;
    this.waterTold[col] = n + 1; this.tipT['water|' + col] = this.time; this.dryT[col] = 0;
    const why = this.hurdleReason(mat, wet);
    this.hint('water', (why ? why + ' ' : '') + this.soakAct(mat), 0);
  }

  // ───────── 도구 추천 (모든 안내가 이 경로만 쓴다: js/advice.js) ─────────
  /** 추천을 구하고(검증 포함) 툴바에 표시한다. 반환 { ids, rec(이름 묶음), careful, mat } */
  advise(where, { mat, wet = 0, nearArt = false, exclude = [] }) {
    const r = recommendTools({ mat, wet, nearArt, exclude, owns: this.o.ownsTool, n: 4 });
    let all = r.list.map((x) => x.id);
    verifyAdvice(all, mat, wet, where);
    // 도구 가방: 가방(+붓)에 있는 도구만 지금 권하고, 가방 밖 도구뿐이면 ids 는 비우고 pack(다음 판에 챙길 도구)으로 돌려준다
    const bag = this.o.loadout ? this.o.loadout() : null;
    let pack = [];
    if (bag) { pack = all.filter((id) => !bag.includes(id)); all = all.filter((id) => bag.includes(id)); }
    const ids = all.slice(0, 2);
    // 찍기·긁기가 다 되는 도구(정·못·양끝 정)는 권하는 방식까지 붙인다: "콕콕 찍는 못" (사용자 지적 2026-12-03: 권한 못으로 긁어 거의 안 파임)
    const modeOf = {}; for (const x of r.list) modeOf[x.id] = x.mode;
    const toolName = (id) => { const tl = TOOLS[id], m = modeOf[id]; return tl.tap && tl.drag && (m === 'tap' || m === 'drag') ? nb(t('msg.rec.' + m, { tool: TOOLS[id].name })) : nb(TOOLS[id].name); };
    const nameList = (list) => { const names = list.slice(0, 2).map(toolName); return names.length > 1 ? t('msg.list.two', { a: names[0], b: names[1] }) : (names[0] || ''); };
    const rec = nameList(ids);
    if (ids.length) this.recBy[matCol(mat)] = { ids, t: this.time, where };
    // 먼저 적시기 (허들 2026-12-03): 권한 첫 도구가 적시면 확 잘 드는 마른 물성. 가방에 있는 적시기 도구만
    let soak = r.soak && ids.length && ids[0] === r.list[0].id ? r.soak : null;
    if (soak && bag && !bag.includes(soak)) soak = ['sprayer', 'water'].find((x) => bag.includes(x) && !exclude.includes(x)) || null;
    if (this.o.onRecommend) this.o.onRecommend(soak ? [soak, ...ids] : ids);
    return { ids, rec, careful: r.careful, mat, soak, soakName: soak ? nb(TOOLS[soak].name) : '', pack: !ids.length && pack.length ? nameList(pack) : '' };
  }
  /** 추천 한 문장: "○○은 △△으로 파세요" / 살살 / (권할 것이 없으면) 드러난 유물 주의. 적시면 잘 드는 마른 물성은 "◇◇으로 적신 뒤 △△으로" */
  adviceLine(where, w, nearArt = true) {
    if (!w) return t('msg.advice.bare');
    const a = this.advise(where, { mat: w.mat, wet: w.wet, nearArt });
    if (!a.ids.length) return a.pack ? t('msg.loadout.packLine', { mat: matLabel(w.mat), rec: a.pack }) : t('msg.advice.bare');
    if (a.soak) return t(a.careful ? 'msg.advice.soakCare' : 'msg.advice.soakRec', { mat: matLabel(w.mat), wet: a.soakName, rec: a.rec });
    return t(a.careful ? 'msg.advice.care' : 'msg.advice.rec', { mat: matLabel(w.mat), rec: a.rec });
  }
  /** 겉 층(top)과 유물 높이의 층(deep)이 다를 때의 추천. 속 층에 권할 도구가 겉 층에는 듣지 않으면
   *  (골드바: 금속 껍질 아래 무른 석고) 겉 층을 무엇으로 벗길지부터 말한다 → "나무 정을 쓰라더니 효과 없음" 모순 방지 */
  adviceLine2(where, top, deep) {
    if (!deep || !top) return this.adviceLine(where, deep || top);
    const a2 = this.advise(where, { mat: deep.mat, wet: deep.wet, nearArt: true });
    if (!a2.ids.length) return a2.pack ? t('msg.loadout.packLine', { mat: matLabel(deep.mat), rec: a2.pack }) : t('msg.advice.bare');
    // 둘레 겉면에 15% 넘게 남아 있고, 속 층에 권한 도구가 하나도 듣지 않는 겉 물성
    top = (top.all || [top]).filter((m) => m.share >= 0.15 && matCol(m.mat) !== matCol(deep.mat) && a2.ids.every((id) => bestUse(TOOLS[id], m.mat, m.wet).eff < REC_MIN)).sort((a, b) => b.share - a.share)[0];
    if (!top) return t(a2.careful ? 'msg.advice.care' : 'msg.advice.rec', { mat: matLabel(deep.mat), rec: a2.rec });
    const a1 = this.advise(where, { mat: top.mat, wet: top.wet, nearArt: true });
    if (this.o.onRecommend) this.o.onRecommend([...a1.ids, ...a2.ids]);
    if (!a1.ids.length) return t('msg.advice.rec', { mat: matLabel(deep.mat), rec: a2.rec });
    return t(a1.careful ? 'msg.advice.twoCare' : 'msg.advice.two', { mat1: matLabel(top.mat), rec1: a1.rec, mat2: matLabel(deep.mat), rec2: a2.rec });
  }
  /** (gx,gy) 둘레 r 칸에 가장 많이 남아 있는 물성과 그 젖음. 남은 것이 없으면 null */
  workMatAt(gx, gy, r = 16, atArt = false) {
    const f = this.field, S = f.S, cnt = new Map();
    const x0 = Math.max(0, Math.round(gx - r)), x1 = Math.min(N - 1, Math.round(gx + r)), y0 = Math.max(0, Math.round(gy - r)), y1 = Math.min(N - 1, Math.round(gy + r));
    // atArt: 겉면이 아니라 '유물 높이'에 남아 있는 물성을 본다 (구멍 속 유물 둘레를 무엇으로 파야 하는지)
    let ref = -1;
    if (atArt) for (let y = y0; y <= y1; y += 2) for (let x = x0; x <= x1; x += 2) { const i = y * N + x; if (f.mask[i] && S[i * 4] - f.A[i] < 0.06 && f.A[i] > ref) ref = f.A[i]; }
    for (let y = y0; y <= y1; y += 2) for (let x = x0; x <= x1; x += 2) {
      const i = y * N + x, h = S[i * 4], fl = f.floorAt(i);
      if (f.H0[i] < 0.05 || h <= fl + 0.012) continue;
      const mi = f.matIdx(i, ref >= 0 ? Math.min(h, Math.max(fl + 0.013, ref + 0.01)) : h), c = cnt.get(mi) || { n: 0, w: 0 };
      c.n++; c.w += Math.min(1, S[i * 4 + 2]); cnt.set(mi, c);
    }
    return this._topMat(cnt);
  }
  /** 칸 목록(떼어내기를 막는 자리 등)에 남아 있는 물성 */
  workMatCells(cells, surface = false) {
    const f = this.field, S = f.S, cnt = new Map();
    for (const i of cells) {
      const h = S[i * 4]; if (h <= f.floorAt(i) + 0.012) continue;
      // 유물 칸은 유물 바로 위에 붙은 층을 본다
      const mi = f.matIdx(i, f.mask[i] && !surface ? Math.min(h, f.A[i] + 0.02) : h), c = cnt.get(mi) || { n: 0, w: 0 };
      c.n++; c.w += Math.min(1, S[i * 4 + 2]); cnt.set(mi, c);
    }
    return this._topMat(cnt);
  }
  _topMat(cnt) {
    let best = -1, bn = 0;
    for (const [mi, c] of cnt) if (c.n > bn) { bn = c.n; best = mi; }
    if (best < 0) return null;
    let tot = 0; for (const c of cnt.values()) tot += c.n;
    // all: 그 둘레에 있는 모든 물성과 비율 (겉 층이 섞여 있을 때 쓴다)
    const all = [...cnt].map(([mi, c]) => ({ mat: this.field.mats[mi], wet: c.w / c.n, share: c.n / tot }));
    return { mat: this.field.mats[best], wet: cnt.get(best).w / bn, all };
  }
  /** 유물 p 위·둘레에 남아 있는 물성 */
  pieceWorkMat(p, surface = false) {
    const f = this.field, b = this.built.pieceBox[p], cells = [];
    for (let y = Math.max(0, b.y0 - 4); y <= Math.min(N - 1, b.y1 + 4); y += 2) for (let x = Math.max(0, b.x0 - 4); x <= Math.min(N - 1, b.x1 + 4); x += 2) {
      const i = y * N + x; if (f.H0[i] >= 0.05 && (f.piece[i] === p || f.piece[i] < 0)) cells.push(i);
    }
    return this.workMatCells(cells, surface);
  }
  /** (gx,gy) 둘레 r 칸 안에 덮개가 얇거나 드러난 유물이 있는가 */
  nearArtAt(gx, gy, r = 14) {
    const f = this.field, S = f.S;
    const x0 = Math.max(0, Math.round(gx - r)), x1 = Math.min(N - 1, Math.round(gx + r)), y0 = Math.max(0, Math.round(gy - r)), y1 = Math.min(N - 1, Math.round(gy + r));
    for (let y = y0; y <= y1; y += 2) for (let x = x0; x <= x1; x += 2) {
      const i = y * N + x;
      if (f.mask[i] && S[i * 4] - f.A[i] < 0.06) return true;
    }
    return false;
  }
  // ───────── 확대·도구 제안 TIP (난이도가 높을수록 유물이 민감하다 → 확대해서 가는 도구로) ─────────
  /** 확대 방법 한 줄 (판당 한 번만 덧붙인다) + 확대 버튼 강조 훅 */
  _zoomHow() {
    if (this.o.onZoomHint) this.o.onZoomHint();
    if (this.zoomTold) return '';
    this.zoomTold = true;
    return ' ' + t(this.ptr.type === 'touch' ? 'msg.tip.zoomTouch' : 'msg.tip.zoomMouse');
  }
  /** 유물이 처음 드러나기 시작했을 때 1회 (난이도 2 이상): 확대해서 그 자리 물성에 듣는 안전·정밀 도구로 */
  revealTip(p) {
    if (this.tipCount.reveal || (this.kit.difficulty || 1) < 2) return;
    const w = this.pieceWorkMat(p); if (!w) return;
    const zoomed = this.zoom > 1.05;
    const r = recommendTools({ mat: w.mat, wet: w.wet, nearArt: true, owns: this.o.ownsTool });
    // 이미 확대해서 권할 도구를 쓰고 있으면 띄우지 않는다
    if (!r.list.length || (zoomed && r.list.some((x) => x.id === this.tool.id))) { this.tipCount.reveal = 1; return; }
    const a = this.advise('tip.reveal', { mat: w.mat, wet: w.wet, nearArt: true });
    this.tipCount.reveal = 1;
    this.hint('tipReveal', t(zoomed ? 'msg.tip.reveal' : 'msg.tip.revealZoom', { rec: a.rec }) + (zoomed ? '' : this._zoomHow()), 0, 'tip');
  }
  /** 유물 가까이에서 넓은 도구(망치)를 쓰고 있을 때 (판당 2회, 20초 간격) */
  wideTip(g) {
    const tap = this.tool.tap;
    if (!tap || tap.r < 18 || (this.tipCount.wide || 0) >= 2 || !this.nearArtAt(g.x, g.y, tap.r + 6)) return;
    if (this.hintT.tipWide && this.time - this.hintT.tipWide < 20) return;
    const w = this.workMatAt(g.x, g.y, tap.r + 6, true); if (!w) return;
    const a = this.advise('tip.wide', { mat: w.mat, wet: w.wet, nearArt: true, exclude: [this.tool.id] });
    if (!a.ids.length) return;
    this.tipCount.wide = (this.tipCount.wide || 0) + 1;
    this.hint('tipWide', t('msg.tip.wide', { rec: nb(TOOLS[a.ids[0]].name) }), 0, 'tip');
  }
  /** 보존도가 처음 주의 단계로 떨어졌을 때: 확대해서 천천히, 추천 도구로 (경고 형식). 두 번째부터는 짧은 경고만 */
  crackTip(p) {
    if (this.tipCount.crack) { this.hint('caution' + p, t('msg.warn.caution'), 0); return; }
    this.tipCount.crack = 1;
    const w = this.pieceWorkMat(p), zoomed = this.zoom > 1.05;
    const a = w ? this.advise('tip.crack', { mat: w.mat, wet: w.wet, nearArt: true }) : { ids: [] };
    if (!a.ids.length) { this.hint('caution' + p, t('msg.warn.caution') + (zoomed ? '' : this._zoomHow()), 0); return; }
    this.hint('caution' + p, t(zoomed ? 'msg.tip.crack' : 'msg.tip.crackZoom', { rec: a.rec }) + (zoomed ? '' : this._zoomHow()), 0);
  }

  /** 유물이 긁혔을 때: 그 자리에 남은 물성에 듣는 안전한 도구를 권한다 (물성과 무관한 고정 문구 금지) */
  hitHint() {
    if (this.hintT.hit && this.time - this.hintT.hit < 5) return;
    const g = this.grid(this.tip());
    // 왜 긁혔는지(도구의 이유) + 어떻게 할지
    const whyKey = 'tool.' + this.tool.id + '.why';
    // 덮개 너머로 충격이 들어간 경우(그 자리에 아직 흙·석고가 덮여 유물이 안 보임): "긁혔어요" 대신 바로 아래에 유물이 있다고 알린다 (QA D-20)
    const hidden = this.field.info(g.x, g.y).matter && has('msg.hitHidden');
    const why = hidden ? t('msg.hitHidden') : has(whyKey) && this.tool.end !== 'brush' ? t(whyKey) : t('msg.hit');
    const deep = this.workMatAt(g.x, g.y, 16, true);
    // 그 물성에는 지금 도구가 맞는 도구일 때(녹 × 금속 브러쉬): 도구를 바꾸라 하지 않고 "그 층만 살살"
    const r = deep ? recommendTools({ mat: deep.mat, wet: deep.wet, nearArt: true, owns: this.o.ownsTool }) : null;
    if (r && r.careful && r.list[0] && r.list[0].id === this.tool.id) { this.hint('hit', why + ' ' + t('msg.advice.same', { mat: matLabel(deep.mat) })); return; }
    this.hint('hit', why + ' ' + this.adviceLine2('hit', this.workMatAt(g.x, g.y, 16, false), deep));
  }
  /** 포인터 바로 위에 뜨는 작은 경고 툴팁 (화면 밖으로 나가지 않게 가둔다) */
  showTip(text) {
    const el = this.tipEl;
    el.textContent = text;
    el.style.opacity = '0.93';                          // 살짝 비쳐 아래 판이 보인다
    const w = el.offsetWidth, h = el.offsetHeight;
    // 기준 = 작업 지점(도구 끝). 치고 있는 자리(구멍)를 덮지 않게 타격 반경 + 여유만큼 위로 띄운다
    const tp = this.tip(), reach = this.tool.tap ? this.tool.tap.r * this.cell : 0;
    const gap = Math.max(this.ptr.type === 'touch' ? 96 : 78, reach + 44);
    let x = tp.x, y = tp.y - gap, pos = 'above';
    if (y - h < 6) { y = tp.y + gap * 0.7 + h + 12; pos = 'below'; }   // 위에 자리가 없으면 아래로 (꼬리 방향은 UI 가 data-pos 로)
    el.dataset.pos = pos;
    x = clamp(x, w / 2 + 6, this.w - w / 2 - 6); y = clamp(y, h + 6, this.h - 6);
    el.style.left = x.toFixed(0) + 'px'; el.style.top = y.toFixed(0) + 'px';
    clearTimeout(this.tipTimer);
    this.tipTimer = setTimeout(() => { el.style.opacity = '0'; }, 2400);
  }

  // ───────── 프레임 ─────────
  frame(t) {
    if (!this.running) return;
    const dt = Math.min(0.05, (t - this.prevT) / 1000); this.prevT = t;
    this.step(dt);
    this.raf = requestAnimationFrame(this._frame);
  }

  /** 한 프레임 진행 (테스트에서 직접 호출할 수 있다) */
  step(dt) {
    this.time += dt;
    // 결과 창 '걸린 시간' = 발굴 화면에서 실제로 흐른 시간 (QA D-07). 탭이 가려지면 프레임이 멈춰 안 세고, 떼어내기·모달 중(locked)과 끝난 뒤는 빼다
    if (!this.locked && !this.done && !this.finishing && !this.failed && this.phase !== 'pick') this.play += dt;   // 도구 고르는 시간은 빼다
    this.update(dt);
    const f = this.field;
    if (f.flowRect) f.relax();
    f.dry(dt);
    f.tickDamage(dt);
    this.renderer.upload(f);
    if (this.renderer.needsDraw || this.glow > 0) this.renderer.draw(this.time, this.glow);
    this.fx.update(dt);
    this.fx.draw();
    this.drawBlockMarks();
    this.drawPry();
    this.drawTool(dt);
    if (this.shake > 0.05) {
      const s = this.shake, tr = `translate(${((Math.random() - 0.5) * s).toFixed(2)}px,${((Math.random() - 0.5) * s).toFixed(2)}px)`;
      this.glc.style.transform = tr; this.dc.style.transform = tr;
      this.shake *= Math.pow(0.0005, dt);
    } else if (this.shake !== 0) { this.shake = 0; this.glc.style.transform = ''; this.dc.style.transform = ''; }
  }

  update(dt) {
    const p = this.ptr, tool = this.tool, f = this.field, cell = this.cell;
    if (!p.down) p.upT += dt;
    // 컵·스포이드는 들고 있다 (컵은 부을 때 더 들어 올린다)
    const liftTo = tool.lift ? (tool.drop || p.down ? 1 : 0.35) : 0;
    this.liftK += (liftTo - this.liftK) * Math.min(1, dt * 10);
    this.pinchT = Math.max(0, this.pinchT - dt);
    this.recoilT = Math.max(0, this.recoilT - dt); this.slipT = Math.max(0, this.slipT - dt);
    // 떨어지는 중인 물방울
    for (let k = this.drops.length - 1; k >= 0; k--) {
      const d = this.drops[k];
      d.t -= dt;
      if (d.t <= 0) { this.drops.splice(k, 1); this.landDrop(d); }
    }

    // 망치 휘두르기
    if (this.swing.t >= 0) {
      this.swing.t += dt;
      if (!this.swing.hit && this.swing.t >= IMPACT) { this.swing.hit = true; this.doStrike(); }
      if (this.swing.t > 0.3) this.swing.t = -1;
    }

    if (p.down && !this.done && !this.finishing && !this.locked && this.phase !== 'pick') {
      this.active += dt;
      this.toolTime[this.tool.id] = (this.toolTime[this.tool.id] || 0) + dt;   // 개발용 기록
      const tip = this.tip(), g = this.grid(tip);
      const mx = g.x - this.last.x, my = g.y - this.last.y;
      const moved = Math.hypot(mx, my);
      this.dragDist += moved;
      const speed = clamp(moved / Math.max(dt, 1e-3) / 380, 0, 1);
      this.vel.x += (mx / Math.max(dt, 1e-3) - this.vel.x) * 0.3; this.vel.y += (my / Math.max(dt, 1e-3) - this.vel.y) * 0.3;
      const res = { removed: 0, dust: 0, mat: null };

      if (tool.tap) {
        this.strikeTimer -= dt;
        const dragging = tool.drag && this.dragDist > DRAG_CELLS;
        if (dragging) {
          if (moved > 0.05) {
            f.scrapeV = moved / Math.max(dt, 1e-3);   // 긁는 속도 (field 긁기 속도 상한)
            f.scrapeSeg(this.last.x, this.last.y, g.x, g.y, tool.drag.r, tool.drag.rate, tool.drag.dmg, tool, res);
            f.scrapeV = 0;
            this.scrapeFx(res, tip, mx, my, speed);
            this.strikeTimer = 0.22;
          } else this.loop(null);
          if (moved <= 0.05 && this.strikeTimer <= 0 && this.swing.t < 0) { this.startStrike(); this.strikeTimer = tool.tap.repeat; }
        } else if (this.strikeTimer <= 0 && this.swing.t < 0) { this.startStrike(); this.strikeTimer = tool.tap.repeat; }
      } else if (tool.drag) {
        if (moved > 0.05) { f.scrapeV = moved / Math.max(dt, 1e-3); f.scrapeSeg(this.last.x, this.last.y, g.x, g.y, tool.drag.r, tool.drag.rate, tool.drag.dmg, tool, res); f.scrapeV = 0; this.scrapeFx(res, tip, mx, my, speed); }
        else this.loop(null);
      } else if (tool.sweep) {
        if (moved > 0.05) {
          f.sweepSeg(this.last.x, this.last.y, g.x, g.y, tool, res);
          this.fx.push(tip.x, tip.y, tool.sweep.r * cell * 1.1, mx / moved, my / moved, 170);
          this.loop('brush', res.mat, speed);
          if (tool.sweep.clump) {
            // 젖은 붓: 가루가 날리지 않고 털 끝에 뭉쳐 작은 덩어리로 밀려난다
            this.dustAcc += res.dust * 0.5 + res.removed * 8;
            if (this.dustAcc > 1.3) {
              this.dustAcc = 0;
              const src = res.removed > 0.01 && res.mat ? res.mat : null;
              this.fx.debris(tip.x, tip.y, this.clumpMat(src), 0.02, Math.max(2.2, 2.6 * cell), [mx, my]);
            }
          } else if (tool.sweep.scrub) {
            // 칫솔: 가루를 날리지 않는다. 솔 앞으로 부스러기가 조금 떨어진다
            this.dustAcc += res.dust * 0.6 + res.removed * 10;
            if (this.dustAcc > 1.1) {
              this.dustAcc = 0;
              const m = res.removed > 0.005 && res.mat ? res.mat : null;
              this.fx.debris(tip.x, tip.y, m ? this.grainMat(m) : this.clumpMat(null), 0.02, Math.max(2, 2.2 * cell), [mx, my]);
            }
          } else {
            this.dustAcc += res.dust + res.removed * 8;
            if (this.dustAcc > 1.2) { this.dustAcc = 0; this.fx.blown(tip.x, tip.y, mx, my, this.kit.dust, 0.3); if (res.mat && res.mat.flow) this.fx.debris(tip.x, tip.y, res.mat, 0.05, 3, [mx, my]); }
          }
        } else this.loop(null);
      } else if (tool.pour) {
        // 컵으로 붓기: 물줄기가 떨어지는 점을 넓게 적시고 씻어 낸다
        this.pourT += dt;
        f.pourAt(g.x, g.y, tool.pour.r, dt, tool, res, clamp(this.pourT / 2.2, 0, 1));
        if (this.pourT > 0.6) this.noAbsorbTip(g.x, g.y);
        if (Math.random() < 0.6) this.fx.splash(tip.x, tip.y, 1 + (Math.random() * 2 | 0), 0.9);
        this.rippleT -= dt;
        if (this.rippleT <= 0) {
          this.rippleT = 0.16 + Math.random() * 0.14;
          this.fx.ripple(tip.x + (Math.random() - 0.5) * 4, tip.y + (Math.random() - 0.5) * 4, 3, tool.pour.r * cell * (0.8 + Math.random() * 0.5), 0.7, 0.38);
        }
        this.dustAcc += res.removed;
        if (this.dustAcc > 0.25 && res.mat) {
          this.dustAcc = 0;
          const a = Math.random() * Math.PI * 2;
          this.fx.debris(tip.x, tip.y, this.clumpMat(res.mat), 0.01, Math.max(2, 2.2 * cell), [Math.cos(a), Math.sin(a)]);
        }
        this.loop('water', f.info(g.x, g.y).mat, 0.45 + 0.55 * this.liftK);
      } else if (tool.drop) {
        // 스포이드: 누르는 순간 한 방울, 누르고 있으면 repeat 초마다
        this.dropT -= dt;
        if (this.dropT <= 0) { this.dropT = tool.drop.repeat; this.releaseDrop(tip, g); }
      } else if (tool.spray) {
        // 분무기: 누르는 순간 한 번 칙, 누르고 있으면 repeat 초마다. 고운 안개가 넓게 내려앉아 고르게 적신다 (깎지 않음)
        const sp = tool.spray;
        this.dropT -= dt;
        // 노즐 끝 = 포인터. 물방울은 노즐 방향(tool.sprayDir)으로 원뿔로 퍼져 sprayReach 칸 앞의 원(반경 sp.r)에 떨어지고, 그 원을 적신다
        const sc = this.sprayAim(tip), wg = this.grid(sc);
        if (this.dropT <= 0) {
          this.dropT = sp.repeat;
          f.sprayAt(wg.x, wg.y, sp.r, sp.puff, tool, res);
          this.fx.mist(sc.x, sc.y, sp.r * cell, this.liftK, tip);
          this.sprayN = (this.sprayN || 0) + 1;
          if (this.sprayN > 2 && (res.bead || 0) > (res.soak || 0)) this.noAbsorbTip(wg.x, wg.y);
        }
        // 소리: 물 루프를 tool:'sprayer' 로 (사운드부가 분무 소리 분기를 단다 — 없으면 물 소리). 칙 직후 크게, 다음 칙 전까지 줄어든다
        { const k = clamp(this.dropT / sp.repeat, 0, 1); this.loop('water', f.info(wg.x, wg.y).mat, 0.15 + 0.5 * k * k, { spray: true }); }
      } else if (tool.hand) {
        const hd = tool.hand;
        this.pressT += dt;
        if (moved < 0.35) this.handStill += dt; else this.handStill = 0;
        if (this.dragDist > DRAG_CELLS && moved > 0.05) {
          // 손바닥으로 쓸어 밀기: 모래·가루와 굴러다니는 조각을 진행 방향으로 강하게 민다
          this.handMode = 'sweep';
          // 끈적한 진흙은 잘 안 밀린다 (byFlow)
          f.sweepSeg(this.last.x, this.last.y, g.x, g.y, tool, res, { r: hd.sweepR, rate: hd.sweepRate, carry: 0.9, byFlow: true });
          this.fx.push(tip.x, tip.y, hd.sweepR * cell * 1.25, mx / moved, my / moved, 360);
          this.loop('hand', res.mat || f.info(g.x, g.y).mat, speed, { mode: 'sweep' });
          this.dustAcc += res.dust * 0.7 + res.removed * 8;
          if (this.dustAcc > 1.4) {
            this.dustAcc = 0;
            if (f.info(g.x, g.y).wet < 0.5) this.fx.blown(tip.x, tip.y, mx, my, this.kit.dust, 0.18);
            if (res.mat && res.mat.flow) this.fx.debris(tip.x, tip.y, res.mat, 0.08, 3, [mx, my]);
          }
        } else if (this.handStill >= hd.rubT && this.pressT >= hd.rubT) {
          // 제자리에서 맞비비기: 무른 표면이 조금씩 부스러져 알갱이가 떨어진다
          this.handMode = 'rub';
          this.rubPh += dt * 11;
          f.rubAt(g.x + Math.cos(this.rubPh) * 1.5, g.y + Math.sin(this.rubPh) * 1.5, hd.rubR, dt, tool, res);
          const im = f.info(g.x, g.y);
          if (res.removed > 0) {
            this.crumbAcc += res.removed;
            if (this.crumbAcc > 0.05) {
              this.crumbAcc = 0;
              const m = res.mat;
              this.fx.debris(tip.x + (Math.random() - 0.5) * 10, tip.y + (Math.random() - 0.5) * 10, this.grainMat(m), 0.05, 2);
              if (m.dust > 0.2 && im.wet < 0.4 && Math.random() < 0.3) this.fx.dust(tip.x, tip.y, this.kit.dust, 0.06 * m.dust, 8);
            }
            this.loop('hand', res.mat, 0.5, { mode: 'rub' });
          } else {
            this.loop('hand', im.mat, 0.25, { mode: 'rub' });
            if (res.blocked > 3) this.hint('hard', t('msg.hand.rubHard', { mat: matLabel(res.blockMat) }));
          }
        } else if (moved <= 0.05) this.loop(null);
      } else if (tool.blow) {
        const dir = [-0.7071, 0.7071], R = tool.blow.r;
        this.puffT -= dt;
        const strong = this.puffT <= 0;
        if (strong) this.puffT = tool.blow.puff;
        f.blowAt(g.x + dir[0] * R * 0.45, g.y + dir[1] * R * 0.45, R, strong ? 0.75 : dt * 2.2, tool, res);
        if (strong) {
          this.fx.air(tip.x, tip.y, dir[0], dir[1]); this.squeeze = 1;
          this.fx.push(tip.x + dir[0] * R * cell * 0.45, tip.y + dir[1] * R * cell * 0.45, R * cell, dir[0], dir[1], 320);
          if (res.dust > 0.3 || res.removed > 0.02) this.fx.blown(tip.x + dir[0] * R * cell * 0.4, tip.y + dir[1] * R * cell * 0.4, dir[0], dir[1], this.kit.dust, clamp(res.dust / 20, 0.1, 1));
          if (res.mat && res.mat.flow && res.removed > 0.05) this.fx.debris(tip.x + dir[0] * 14, tip.y + dir[1] * 14, res.mat, 0.25, 3, dir);
          // 금속 껍질 위·찢긴 자리 둘레를 불면 내려앉아 있던 금박 가루가 바람결에 날린다 (사용자 지시 2026-12-02)
          {
            const bx = g.x + dir[0] * R * 0.45, by = g.y + dir[1] * R * 0.45;
            let gm = null, gn = 0;
            for (let q = 0; q < 6; q++) { const an = q * Math.PI / 3, m = f.info(bx + Math.cos(an) * R * 0.5, by + Math.sin(an) * R * 0.5).mat; if (m && m.id === 'metal') { gm = m; gn++; } }
            // 쌓인 금박 가루(gildStock: 금속을 깨거나 긁을 때 늘어난다)가 있을 때만, 불 때마다 줄어든다
            const st = this.gildStock || 0;
            if (gm && st > 0.03) { this.fx.gild(tip.x + dir[0] * R * cell * 0.4, tip.y + dir[1] * R * cell * 0.4, gm.colorA, gm.colorB, Math.min(0.6, st) * (0.5 + gn * 0.1), R * cell * 0.6, dir); this.gildStock = st * 0.75; }
          }
        }
        // 벌브를 쥘 때만 짧게 '후' 하고 나는 소리: 쥔 직후 0.6 에서 다음 쥐기 전 0 으로 줄어든다
        { const k = clamp(this.puffT / tool.blow.puff, 0, 1); this.loop('air', f.info(g.x, g.y).mat, k * k * 0.6); }
      } else if (tool.wash) {
        f.washAt(g.x, g.y, tool.wash.r, dt, tool, res);
        this.noAbsorbTip(g.x, g.y);
        if (Math.random() < 0.7) this.fx.water(tip.x, tip.y, -0.5, 0.5);
        if (res.removed > 0.01 && res.mat && Math.random() < 0.3) this.fx.debris(tip.x, tip.y, res.mat, 0.03, 3);
        this.loop('water', f.info(g.x, g.y).mat, 0.7);
      } else if (tool.sonic) {
        // 초음파 세척기: 누르고 있는 동안 팁 둘레의 먼지막·얇은 잔흙·녹을 넓게 턴다. 두꺼운 층에는 효과가 없다
        const sn = tool.sonic, R = sn.r * cell;
        f.sonicAt(g.x, g.y, sn.r, dt, tool, res);
        const work = res.dust > 0.004 || res.removed > 0.0004;
        // 잔물결처럼 퍼지는 진동 고리
        this.sonicT -= dt;
        if (this.sonicT <= 0) {
          this.sonicT = work ? 0.09 : 0.16;
          this.fx.sonicRing(tip.x, tip.y, 3, R * (0.85 + Math.random() * 0.35), 0.5 + Math.random() * 0.15, work ? 0.75 : 0.4);
        }
        // 털린 가루가 미세하게 떨며 흩어진다
        this.dustAcc += res.dust + res.removed * 40;
        if (this.dustAcc > 0.22) {
          this.dustAcc = 0;
          const col = res.removed > 0.0004 && res.mat ? res.mat.colorA : this.kit.dust;
          this.fx.motes(tip.x, tip.y, col, 6, R * 0.85);
          if (Math.random() < 0.25 && f.info(g.x, g.y).wet < 0.5) this.fx.dust(tip.x, tip.y, this.kit.dust, 0.04, R * 0.35);
        }
        // 얹혀 있는 조각이 진동에 조금씩 튄다
        this.sonicPushT -= dt;
        if (this.sonicPushT <= 0) { this.sonicPushT = 0.35; this.fx.push(tip.x, tip.y, R * 0.8, null, null, 45); }
        const eff = res.effN ? res.effSum / res.effN : 0;
        // 소리: 전용 소리가 없어 전동 조각기 루프를 빌린다 (0.35 이하 = 허공, 그 이상 = 닿음)
        this.loop('drill', res.mat || f.info(g.x, g.y).mat, work ? 0.5 : 0.3, { eff: +eff.toFixed(2), react: res.removed > 0 ? (REACT_NAME[res.react] || null) : 'dust', relic: res.scratch ? this.relicKind() : undefined, kit: this.kit.id });
        // 털 것이 없고 두꺼운·단단한 층 위에서만 떨고 있으면 상성 안내
        // 깎는 것이 없고 팁 둘레 절반쯤이 못 터는 층이면 상성 안내. 먼지만 털리는 중이면 더 오래 기다린다 (QA D-25: 먼지가 있으면 안내가 영영 안 뜨던 문제)
        if (res.removed <= 0.0004 && (res.blocked || 0) > sn.r * sn.r * 1.5) {
          this.sonicIdle += dt * (work ? 0.45 : 1);
          if (this.sonicIdle > 0.9) { this.sonicIdle = 0; this.compatFail(res.blockMat, 'use'); }
        } else this.sonicIdle = 0;
        if (res.scratch) { this.lastDmg = tool; this.lastDmgKind = 'scrape'; this.hitHint(); }
      } else if (tool.scribe) {
        this.premiumScribe(dt, tip, g, mx, my, moved, res);
      } else if (tool.steam) {
        this.premiumSteam(dt, tip, g, res);
      } else if (tool.laser) {
        this.premiumLaser(dt, tip, g, res);
      } else if (tool.grind) {
        const gr = tool.grind, steps = Math.max(1, Math.ceil(moved / (gr.r * 0.5)));
        for (let k = 1; k <= steps; k++) f.scrapeStamp(this.last.x + mx * k / steps, this.last.y + my * k / steps, gr.r, gr.rate * dt / steps, gr.dmg, tool, res);
        this.scrapeFx(res, tip, mx || 0.01, my, 0.6 + speed * 0.4, 'drill', true);
      } else if (tool.wipe) {
        f.wipeSeg(this.last.x, this.last.y, g.x, g.y, tool, res);
        if (moved > 0.05) { this.fx.push(tip.x, tip.y, tool.wipe.r * cell, mx / moved, my / moved, 130); this.loop('sponge', f.info(g.x, g.y).mat, speed); }
        else this.loop(null);
      }
      // 긁기·갈기·조각 도구가 블록 바닥(F)만 문지르고 있으면: 도구 끝이 떨리는 튕김 + 안내 (사용자 지적 2026-12-03 "조각기로 해도 효과가 없네")
      if ((tool.drag && !tool.tap) || tool.grind || tool.scribe) {
        if (res.removed < 1e-4 && !res.scratch && f.atFloor(g.x, g.y)) {
          this.floorIdle = (this.floorIdle || 0) + dt;
          if (this.floorIdle > 0.35) { this.floorIdle = 0; this.bounceFx(tip, f.info(g.x, g.y).mat); this.loop(tool.grind ? 'drill' : tool.loop, f.info(g.x, g.y).mat, 0.3, { eff: 0, react: 'bounce', floor: true }); this.floorTip(); }
        } else this.floorIdle = 0;
      }
      // 쓸기·불기·닦기 도구가 듣지 않는 물성(석고·돌·금속 등) 위에서 헛돌면 상성 안내 (QA D-12: 탭·긁기에만 안내가 있었다)
      if (tool.sweep || tool.blow || tool.wipe) {
        const im = f.info(g.x, g.y);
        const idle = im.matter && res.removed < 0.0005 && (res.dust || 0) < 0.05 && (tool.blow || moved > 0.05);
        const c = idle ? compat(tool, im.mat, im.wet, 'use') : null;
        if (c && (c.eff <= 0.02 || 'BMTU'.includes(c.react))) {
          this.sweepIdle = (this.sweepIdle || 0) + dt;
          if (this.sweepIdle > 1.2) { this.sweepIdle = 0; this.compatFail(im.mat, 'use'); }
        } else if (!idle) this.sweepIdle = 0;
      }
      this.last = g;
    }

    // 진행도
    this.progT += dt;
    if (this.progT > 0.35 && !this.done) {
      this.progT = 0;
      const pr = f.progress();
      this.updateDamage(pr);
      // 떼어내기 버튼: 몸통·먼지·둘레 조건(field)에 더해, 굴러다니는 조각이 유물 위를 덮고 있지 않아야 한다
      const cover = this.restCover();
      let got = 0;
      for (let i = 0; i < pr.foundMask.length; i++) {
        if (this.acquired[i]) { got++; this.blockMarks[i] = null; continue; }
        let ok = pr.foundMask[i] && !this.failed;
        // 거의 다 왔는데 아직 못 미치면 무엇이 막는지 알려 준다: 안내 말풍선 + 막고 있는 자리에 맥동 점 + 추천 도구
        let why = null;
        if (ok && cover[i] > REST_COVER_MAX) { ok = false; why = 'rest'; }
        else if (!ok && !this.failed && pr.pieceFrac[i] >= 0.35) why =   // 0.6 → 0.35: 많이 덮여 있어도 무엇이 막는지 알려 준다 (QA D-18)
           pr.pieceFrac[i] < FOUND_FRAC ? 'body' : 'rim';
        this.blockMarks[i] = why && why !== 'rest' ? { kind: why, cells: f.blockers(i, why) } : null;
        if (why && !this.ptr.down) {
          const key = why + i;
          if (!(this.hintT[key] && this.time - this.hintT[key] < 9)) {
            if (why === 'rest') {
              // 얹힌 조각은 물성과 상관없이 붓·바람에 밀린다 (fx.push)
              this.hint(key, t('msg.pry.rest', { rec: t('msg.list.two', { a: nb(TOOLS.brush.name), b: nb(TOOLS.blower.name) }) }), 9);
              if (this.o.onRecommend) this.o.onRecommend(['brush', 'blower']);
            } else {
              // 막고 있는 자리에 실제로 남은 물성에 듣는 도구를 권한다. 남은 것이 먼지뿐이면 붓
              const w = this.workMatCells(this.blockMarks[i] ? this.blockMarks[i].cells : []) || (why === 'rim' ? this.pieceWorkMat(i) : null);
              if (w) this.hint(key, t('msg.pry.' + why) + ' ' + this.adviceLine('pry.' + why, w), 9, 'tip');
              else { this.hint(key, t('msg.pry.dust', { rec: nb(TOOLS.brush.name) }), 9); if (this.o.onRecommend) this.o.onRecommend(['brush']); }
            }
          }
        }
        this.setReady(i, ok);
      }
      pr.found = got; pr.warn = this.warn;
      this.o.onProgress && this.o.onProgress(pr);
      this.slotProgress(pr);
      if (pr.clean - this.revealMark > 0.03) { this.revealMark = pr.clean; this.sparkleOnArt(2); }
      if (!this.tipCount.reveal && !this.ptr.down) { const pi = pr.pieceFrac.findIndex((q, i) => q >= 0.04 && !this.acquired[i]); if (pi >= 0) this.revealTip(pi); }
      // 유물이 있는 키트는 모두 떼어낸 뒤에만 '발굴 완료' (QA D-09: 2/3 상태로 별 3·엽전 전액이 나오던 문제)
      const can = !this.failed && (f.nPieces ? this.acquired.length > 0 && this.acquired.every(Boolean) : pr.clean >= 0.88);
      if (can !== this.canFinish) { this.canFinish = can; this.o.onCanFinish && this.o.onCanFinish(can); }
      // 유물이 없는 키트만 자동 마무리. 유물이 있으면 하나씩 떼어내야 끝난다
      if (!f.nPieces && pr.clean >= 0.985 && !this.finishing) this.finish();
      this.lastProgress = pr;
    }

    if (this.pryAnim) this.updatePry(dt);
    if (this.shatterSt) this.updateShatter(dt);
    this.placeButtons();

    if (this.finishing) {
      this.finishing.t += dt;
      const k = clamp(this.finishing.t / 0.9, 0, 1);
      f.finishStep(k);
      if (Math.random() < 0.5) this.sparkleOnArt(1);
      if (k >= 1) { this.finishing = null; this.done = true; this.doneT = 0; this.loop(null); this.call('complete'); }
    }
    if (this.done) {
      this.doneT += dt;
      this.glow = Math.sin(clamp(this.doneT / 2.2, 0, 1) * Math.PI) * 0.9;
      if (Math.random() < 0.25) this.sparkleOnArt(1, true);
      if (this.doneT > 2.2 && !this.reported) {
        this.reported = true; this.glow = 0; this.renderer.needsDraw = true;
        const pr = f.progress();
        const stars = pr.preserve >= 0.9 ? 3 : pr.preserve >= 0.7 ? 2 : 1;
        this.devLog('finish', pr.preserve);
        this.o.onComplete && this.o.onComplete({ time: this.play, preserve: pr.preserve, stars });
      }
    }
  }

  scrapeFx(res, tip, mx, my, speed, kind, idle) {
    const loopKind = kind || this.tool.loop;
    const ml = Math.hypot(mx, my) || 1;
    this.fx.push(tip.x, tip.y, 16, mx / ml, my / ml, 90);
    const eff = res.effN ? res.effSum / res.effN : 0;
    if (res.removed > 0) {
      this.loop(loopKind, res.mat, speed, { eff: +eff.toFixed(2), react: REACT_NAME[res.react] || null, relic: res.scratch ? this.relicKind() : undefined, kit: this.kit.id });
      if (this.tool.drag && !this.tool.grind) this.effTip(res.mat, 'drag', eff, 1 / 60);
      else if (eff < 0.25) this.compatWeak(res.mat, 'use', 1 / 60);
      this.scrapeAcc += res.removed;
      // 젖어 뭉개지는 흙·모래(반응 S)는 조각이 훨씬 드물게 떨어진다 (젖으면 효율이 올라 긁은 양이 많아져도 돌무더기처럼 쌓이지 않게)
      if (this.scrapeAcc > (res.react === 'S' ? 6 : 1.1)) {
        this.scrapeAcc = 0;
        const m = res.mat, damp = res.react === 'S' && this.field.info(this.last.x, this.last.y).wet > 0.45;   // 젖어 뭉개지는 흙·모래: 가루 없이 짙은 덩어리
        this.fx.debris(tip.x, tip.y, damp ? this.clumpMat(m) : m, 0.06, Math.max(2.5, (m.chip === 'coarse' ? 5 : 3.5) * this.cell), [-mx, -my], { impact: 'scrape', wet: this.field.info(this.last.x, this.last.y).wet });
        if (!damp && m.dust > 0.2 && Math.random() < 0.5) this.fx.dust(tip.x, tip.y, this.kit.dust, 0.12 * m.dust, 9);
        if (m.id === 'metal') { this.fx.gild(tip.x, tip.y, m.colorA, m.colorB, 0.06, Math.max(5, 3 * this.cell)); this.gildStock = Math.min(1, (this.gildStock || 0) + 0.05); }   // 금속 껍질을 긁으면 고운 금박 가루가 조금 인다
        if (STEEL.has(this.tool.id) && matCol(m) === 'stone' && Math.random() < 0.12) this.fx.sparks(tip.x, tip.y);
      }
    } else if (res.blocked > 3) {
      // 미끄러짐(자국만)·튕김: 높이 변화 없이 도구 끝이 떨리고, 강철 × 돌이면 불꽃
      const bm = res.blockMat, mark = (res.mark || 0) > res.blocked / 2;
      this.loop(loopKind, bm, speed * 0.4, { eff: 0, react: mark ? 'mark' : 'bounce' });
      this.slipT = 0.12;
      if (STEEL.has(this.tool.id) && matCol(bm) === 'stone' && Math.random() < 0.12) this.fx.sparks(tip.x, tip.y);
      this.slipAcc = (this.slipAcc || 0) + 1;
      if (this.slipAcc > 20) { this.slipAcc = 0; this.compatFail(bm, this.tool.grind || !this.tool.drag ? 'use' : 'drag'); }
    } else if (res.scratch) this.loop(loopKind, null, speed * 0.5, { relic: this.relicKind(), kit: this.kit.id });
    else if (idle) this.loop(loopKind, null, 0.3);   // 전동 공구는 허공에서도 돈다
    else this.loop(null);
    if (res.scratch) { this.lastDmg = this.tool; this.lastDmgKind = this.tool.grind ? 'grind' : 'scrape'; this.hitHint(); }
  }

  /** 젖어서 뭉친 덩어리용 물성 (mat 이 없으면 먼지 색) */
  clumpMat(mat) {
    const key = mat ? mat.id : '_dust';
    let m = this.clumpMats.get(key);
    if (m) return m;
    const base = mat ? [mat.colorA, mat.colorB] : [this.kit.dust, this.kit.dust.map((v) => v * 0.85)];
    m = { id: key, debris: 'clump', colorA: base[0].map((v) => v * 0.62), colorB: base[1].map((v) => v * 0.55), gloss: 0.6 };
    this.clumpMats.set(key, m);
    return m;
  }
  /** 문질러 떨어지는 알갱이 */
  grainMat(mat) {
    const key = 'g_' + mat.id;
    let m = this.clumpMats.get(key);
    if (!m) { m = { ...mat, debris: 'grain' }; this.clumpMats.set(key, m); }
    return m;
  }

  /** 맨손 탭: 튀어나온 얇은 조각을 뜯거나 부러뜨리고, 근처에 굴러다니는 조각 하나를 집어 치운다 */
  doPluck() {
    const tool = this.tool, hd = tool.hand, tip = this.tip(), g = this.grid(tip), f = this.field, cell = this.cell;
    const wet = f.info(g.x, g.y).wet;
    const res = { removed: 0, dust: 0, mat: null };
    f.pluck(g.x, g.y, hd.pickR, hd.maxHard, tool, res);
    const lifted = this.fx.liftRest(tip.x, tip.y, hd.pickR * cell * 2.4);
    this.pinchT = 0.2;
    const mat = res.mat || f.info(g.x, g.y).mat;
    if (res.removed > 0.02) {
      const amt = clamp(res.removed / 14, 0, 1);
      const chipPx = (mat.chip === 'coarse' ? 9 : mat.chip === 'medium' ? 6.5 : 4.5) * cell;
      // 손으로 떼어 낸 조각은 튀지 않고 손가락 옆으로 툭 떨어진다
      this.fx.debris(tip.x, tip.y, res.pinch ? this.clumpMat(mat) : mat, amt * 0.6, Math.max(3.5, chipPx), [0.7, 0.7]);
      if (mat.dust > 0.3 && wet < 0.5) this.fx.dust(tip.x, tip.y, this.kit.dust, amt * mat.dust * 0.5, hd.pickR * cell * 0.7);
      this.call('strike', 'hand', mat.id, clamp(0.35 + amt * 0.6, 0, 1), wet);
      this.call('crumble', mat.id, amt * 0.7, wet);
    } else if (lifted) {
      this.call('strike', 'hand', mat.id, 0.25, wet);
    } else if (res.blocked) {
      this.call('strike', 'hand', mat.id, 0.15, wet);
      { const a = this.advise('hand', { mat: res.blockMat, wet, nearArt: this.nearArtAt(g.x, g.y), exclude: ['hand'] }); this.hint('hard', t(a.ids.length ? 'msg.hand.pickHardRec' : 'msg.hand.pickHard', { mat: matLabel(res.blockMat), rec: a.rec })); }
    } else {
      this.hint('hand', t('msg.hand.tip'), 8);
    }
  }

  /** 스포이드 끝에서 물방울 하나를 떨어뜨린다 (땅에 닿는 순간 landDrop) */
  releaseDrop(tip, g) {
    const H = (this.tool.lift || 40) * this.liftK, dur = 0.06 + H * 0.0016;
    this.fx.fallDrop(tip.x, tip.y, H, dur);
    this.drops.push({ t: dur, gx: g.x, gy: g.y, x: tip.x, y: tip.y, r: 4 + Math.random() * 2 });
    this.squeeze = 1;
  }
  landDrop(d) {
    const f = this.field, res = { removed: 0, dust: 0, mat: null };
    f.dropAt(d.gx, d.gy, d.r, res);
    this.noAbsorbTip(d.gx, d.gy);
    const cell = this.cell, wetBefore = res.wetBefore || 0;
    this.fx.ripple(d.x, d.y, 1, d.r * cell * 1.5, 0.5, 0.6);
    if (wetBefore > 0.6) this.fx.ripple(d.x, d.y, 1, d.r * cell * 2.4, 0.8, 0.3);
    this.fx.splash(d.x, d.y, wetBefore > 0.6 ? 4 : 2, 0.55);
    if (res.removed > 0.003 && res.mat && res.mat.flow) this.fx.debris(d.x, d.y, this.grainMat(res.mat), 0, 2);
    this.call('strike', 'dropper', res.mat ? res.mat.id : f.mats[0].id, 0.5, wetBefore);
  }

  sparkleOnArt(n, big) {
    const f = this.field, idx = f.maskIdx;
    for (let k = 0; k < n * 6 && n > 0; k++) {
      const i = idx[(Math.random() * idx.length) | 0];
      if (!f.mask[i] || f.S[i * 4] > f.A[i] + 0.006) continue;
      const x = this.rect.x + (i % N + 0.5) * this.cell, y = this.rect.y + (Math.floor(i / N) + 0.5) * this.cell;
      this.fx.sparkle(x, y, big); n--;
    }
  }

  /** 유물별로, 위에 놓인 2D 조각(rest)이 덮은 면적 비율 */
  restCover() {
    const f = this.field, n = f.nPieces, out = new Float32Array(n);
    if (!n || !f.piece) return out;
    const r = this.rect, c2 = this.cell * this.cell;
    for (const o of this.fx.restStage()) {   // 조각은 판 좌표로 저장된다 → 지금 보기의 스테이지 px 로 받아 온다
      const x = Math.floor((o.x - r.x) / this.cell), y = Math.floor((o.y - r.y) / this.cell);
      if (x < 0 || y < 0 || x >= N || y >= N) continue;
      const p = f.piece[y * N + x];
      if (p >= 0) out[p] += Math.PI * o.s * o.s * 0.64 / c2;
    }
    for (let p = 0; p < n; p++) out[p] /= Math.max(1, f.pTot[p]);
    return out;
  }

  /** 아직 못 찾은 유물 칸("?")에 진행률을 아래에서 차오르는 색으로 살짝 보여 준다 */
  slotProgress(pr) {
    if (!pr.pieceFrac) return;
    for (let i = 0; i < this.slots.length; i++) {
      const sl = this.slots[i];
      if (sl.found) continue;
      // 칸 금색 = '떼어낼 수 있을 때까지' 진행률 (사용자 지적 2026-12-02: 반만 팠는데 다 찬 것처럼 보였다).
      // 몸통 드러남 85% + 둘레 파낸 정도 15%, 떼어내기 조건을 다 채우기 전에는 최대 90%까지만
      const body = clamp(pr.pieceFrac[i] / 0.9, 0, 1), rim = pr.rimFrac ? clamp(pr.rimFrac[i] / (pr.rimNeed || 0.85), 0, 1) : body;
      let kk = body * 0.85 + rim * 0.15;
      if (!(pr.foundMask && pr.foundMask[i])) kk = Math.min(kk, 0.9);
      const k = Math.round(kk * 100);
      if (sl.k === k) continue;
      sl.k = k;
      // 진행률은 CSS 변수 --fill(0%..100%)로 넘긴다. 채우는 모양은 UI 가 정한다
      sl.el.style.setProperty('--fill', k + '%'); sl.el.dataset.progress = String(k);
      if (this.chipFallback) sl.el.style.background = k > 0 ? `linear-gradient(to top, rgba(214,170,74,.42) ${k}%, rgba(24,19,14,.58) ${k}%)` : 'rgba(24,19,14,.58)';
    }
  }

  markFound(i) {
    const slot = this.slots[i], b = this.built.pieceBox[i], img = this.built.color;
    slot.found = true;
    const k = (img.naturalWidth || img.width) / N;
    const w = b.x1 - b.x0 + 1, h = b.y1 - b.y0 + 1, side = Math.max(w, h) * 1.12;
    const cx = (b.x0 + b.x1 + 1) / 2, cy = (b.y0 + b.y1 + 1) / 2;
    let cv;
    try { cv = this.pieceThumbMasked(i, 96, img); } catch { cv = document.createElement('canvas'); cv.width = cv.height = 96; }   // 그 유물만 (옆 유물 조각이 섞이지 않게)
    cv.style.cssText = 'width:84%;height:84%';
    cv.className = 'dig-piece__art';
    slot.el.textContent = ''; slot.el.appendChild(cv);
    slot.el.dataset.found = 'true'; slot.el.dataset.progress = '100';
    this.labelSlots();
    slot.el.classList.add('dig-piece--pop');
    setTimeout(() => { slot.el.classList.remove('dig-piece--pop'); }, 450);
    if (this.chipFallback) {
      cv.style.cssText = 'width:100%;height:100%';
      slot.el.style.background = 'rgba(255,246,222,.94)'; slot.el.style.border = '1.5px solid rgba(214,170,74,.95)';
      slot.el.style.transform = 'scale(1.3)';
      setTimeout(() => { slot.el.style.transform = ''; }, 450);
    }
  }

  /**
   * 떼어내기를 막고 있는 잔여 흙 자체가 은은하게 밝아졌다 돌아오는 맥동 (조준점 같은 테·점 없이).
   * 표시 후보 가운데 막는 칸이 가장 많이 모인 1~2곳에만, 가장자리가 부드러운 따뜻한 빛. 주기 1.4초
   */
  drawBlockMarks() {
    if (!this.blockMarks.length || this.locked || this.failed || this.done) return;
    const g = this.fx.ctx, r = this.rect, c = this.cell, f = this.field;
    const k = 0.5 + 0.5 * Math.sin(this.time * Math.PI * 2 / 1.4);
    g.save();
    for (let p = 0; p < this.blockMarks.length; p++) {
      const m = this.blockMarks[p]; if (!m || this.acquired[p]) continue;
      if (!m.top) {
        // 후보 자리마다 둘레 6칸 안의 '막는 칸' 수를 세어 많은 순으로 두 곳
        const score = (i) => {
          const cx = i % N, cy = (i / N) | 0; let n = 0;
          for (let dy = -6; dy <= 6; dy += 2) for (let dx = -6; dx <= 6; dx += 2) {
            const x = cx + dx, y = cy + dy; if (x < 0 || y < 0 || x >= N || y >= N) continue;
            const j = y * N + x, h = f.S[j * 4];
            if (m.kind === 'rim' ? !f.mask[j] && h > 0.02 : f.mask[j] && (h > f.A[j] + 0.006 || f.S[j * 4 + 1] >= 0.45)) n++;
          }
          return n;
        };
        m.top = m.cells.map((i) => [i, score(i)]).sort((a, b) => b[1] - a[1]).slice(0, 2).filter((q, n) => n === 0 || q[1] > 3).map((q) => q[0]);
        // 빛은 그 자리의 '막는 칸' 모양을 따라 번진다 (동그라미 대신 잔여 흙의 윤곽)
        m.blobs = [];
        for (const i of m.top) {
          const cx = i % N, cy = (i / N) | 0;
          for (let dy = -9; dy <= 9; dy += 2) for (let dx = -9; dx <= 9; dx += 2) {
            const x = cx + dx, y = cy + dy; if (x < 0 || y < 0 || x >= N || y >= N || dx * dx + dy * dy > 90) continue;
            const j = y * N + x, h = f.S[j * 4];
            if (m.kind === 'rim' ? !f.mask[j] && h > 0.02 : f.mask[j] && (h > f.A[j] + 0.006 || f.S[j * 4 + 1] >= 0.45)) m.blobs.push(x, y);
          }
        }
      }
      // 따뜻한 금빛이 그 칸들에서 1.4초 주기로 은은하게 피었다 진다. 밝은 석고 위에서도 100% 배율에서 읽히게 채도 있는 호박색 + 아래에 아주 옅은 그늘
      const sp = this._warmSprite || (this._warmSprite = (() => {
        const cv = document.createElement('canvas'); cv.width = cv.height = 32;
        const q = cv.getContext('2d'), gr = q.createRadialGradient(16, 16, 0, 16, 16, 16);
        gr.addColorStop(0, 'rgba(255,186,80,1)'); gr.addColorStop(0.45, 'rgba(255,170,60,0.5)'); gr.addColorStop(1, 'rgba(255,160,50,0)');
        q.fillStyle = gr; q.fillRect(0, 0, 32, 32); return cv;
      })());
      const B = m.blobs || [], rad = Math.max(7, 3.2 * c);
      g.globalAlpha = (0.10 + 0.22 * k) * Math.min(1, 6 / Math.max(1, Math.sqrt(B.length / 2)));
      for (let n = 0; n < B.length; n += 2) {
        const x = r.x + (B[n] + 0.5) * c, y = r.y + (B[n + 1] + 0.5) * c;
        g.drawImage(sp, x - rad, y - rad, rad * 2, rad * 2);
      }
    }
    g.restore();
  }

  /** 유물 칸의 낭독기용 이름 (지금 언어) */
  labelSlots() {
    const n = this.slots.length;
    this.slots.forEach((sl, i) => sl.el.setAttribute('aria-label', sl.found ? t('msg.piece.found', { i: i + 1, n, name: this.pieceName(i) }) : t('msg.piece.pending', { i: i + 1, n })));
  }

  // ───────── 떼어내기 ─────────
  pieceName(i) {
    const names = this.kit.pieceNames;
    return (names && names[i]) || this.kit.artName || t('msg.relic');
  }
  /** 유물 i 를 가운데 두고 정사각형으로 자른 그림 (art: 그림 캔버스, size px) */
  pieceThumb(i, size = 256, src) {
    const b = this.built.pieceBox[i], img = src || this.renderer.artCanvas || this.built.color;
    const k = (img.naturalWidth || img.width) / N;
    const w = b.x1 - b.x0 + 1, h = b.y1 - b.y0 + 1, side = Math.max(w, h) * 1.12;
    const cx = (b.x0 + b.x1 + 1) / 2, cy = (b.y0 + b.y1 + 1) / 2;
    const cv = document.createElement('canvas'); cv.width = cv.height = size;
    try { cv.getContext('2d').drawImage(img, (cx - side / 2) * k, (cy - side / 2) * k, side * k, side * k, 0, 0, size, size); } catch { /* 무시 */ }
    return { cv, cx, cy, side };
  }
  /** pieceThumb 과 같은 구도이되 유물 i 의 칸만 남긴다 (사각 안에 들어온 다른 유물 조각이 실루엣에 섞이지 않게 — 청동검 칸에 방울 끝이 보이던 문제) */
  pieceThumbMasked(i, size = 96, src) {
    const t = this.pieceThumb(i, size, src), pc = this.built.piece;
    if (!pc) return t.cv;
    const s = size / t.side, x0 = t.cx - t.side / 2, y0 = t.cy - t.side / 2;
    const m = document.createElement('canvas'); m.width = m.height = size;
    const mg = m.getContext('2d'); mg.fillStyle = '#000';
    const xa = Math.max(0, Math.floor(x0)), xb = Math.min(N - 1, Math.ceil(x0 + t.side)), ya = Math.max(0, Math.floor(y0)), yb = Math.min(N - 1, Math.ceil(y0 + t.side));
    for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
      const j = y * N + x;
      // 한 칸 넓혀 가장자리가 깎이지 않게
      if (pc[j] === i || (x > 0 && pc[j - 1] === i) || (y > 0 && pc[j - N] === i) || (x < N - 1 && pc[j + 1] === i) || (y < N - 1 && pc[j + N] === i)) mg.fillRect((x - x0) * s - 0.5, (y - y0) * s - 0.5, s + 1, s + 1);
    }
    const g = t.cv.getContext('2d'); g.globalCompositeOperation = 'destination-in'; g.drawImage(m, 0, 0); g.globalCompositeOperation = 'source-over';
    return t.cv;
  }
  /** 유물 i 만 오려 낸 그림 (다른 유물이 섞이지 않게 칸 마스크로 자른다) */
  pieceCutout(i) {
    const b = this.built.pieceBox[i], art = this.renderer.artCanvas, f = this.field;
    const k = art.width / N, pad = 2;
    const x0 = b.x0 - pad, y0 = b.y0 - pad, w = b.x1 - b.x0 + 1 + pad * 2, h = b.y1 - b.y0 + 1 + pad * 2;
    const cv = document.createElement('canvas'); cv.width = Math.ceil(w * k); cv.height = Math.ceil(h * k);
    const g = cv.getContext('2d');
    g.drawImage(art, x0 * k, y0 * k, w * k, h * k, 0, 0, cv.width, cv.height);
    // 칸 마스크 (한 칸 넓혀 가장자리 그림이 잘리지 않게)
    const m = document.createElement('canvas'); m.width = cv.width; m.height = cv.height;
    const mg = m.getContext('2d'); mg.fillStyle = '#000';
    for (let y = b.y0 - 1; y <= b.y1 + 1; y++) for (let x = b.x0 - 1; x <= b.x1 + 1; x++) {
      if (x < 0 || y < 0 || x >= N || y >= N) continue;
      const i2 = y * N + x;
      if (f.piece[i2] === i || (x > 0 && f.piece[i2 - 1] === i) || (y > 0 && f.piece[i2 - N] === i)) mg.fillRect((x - x0 - 0.5) * k, (y - y0 - 0.5) * k, k * 2, k * 2);
    }
    g.globalCompositeOperation = 'destination-in'; g.drawImage(m, 0, 0);
    return { cv, x0, y0, w, h };
  }

  /** 떼어내기 버튼 글자를 지금 언어로 (UI 템플릿은 .pry-btn__label 또는 [data-slot=label], 임시 버튼은 버튼 자체) */
  _labelBtn(b) {
    const el = b.querySelector('[data-slot=label], .pry-btn__label') || (b.childElementCount ? null : b);
    // UI 가 data-i18n 을 붙여 둔 곳은 applyI18n 이 채운다 (같은 글자를 두 군데서 다투지 않게)
    if (el && !el.hasAttribute('data-i18n')) el.textContent = t('msg.pry');
    if (!/aria-label\s*:/.test(b.getAttribute('data-i18n-attr') || '')) b.setAttribute('aria-label', t('msg.pry.aria'));
  }
  /** 언어가 바뀌었을 때: 이미 떠 있는 글자를 다시 채운다 (발굴 상태는 그대로) */
  relang() { for (const b of this.pryBtns) if (b) this._labelBtn(b); this.labelSlots(); }
  _ensureBtn(i) {
    if (this.pryBtns[i]) return this.pryBtns[i];
    const tpl = document.getElementById('tpl-pry-btn');
    let b = tpl && tpl.content && tpl.content.firstElementChild ? tpl.content.firstElementChild.cloneNode(true) : null;
    if (!b) {
      // UI 템플릿이 없을 때의 임시 버튼
      b = document.createElement('button'); b.type = 'button'; b.className = 'pry-btn';
      b.style.cssText = 'transform:translate(-50%,-100%);padding:9px 15px;border-radius:999px;border:0;background:#e6b450;color:#2a1d0c;font:700 14px/1 system-ui,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.4);white-space:nowrap';
    }
    applyI18n(b); this._labelBtn(b);
    b.style.position = 'absolute'; b.style.zIndex = b.style.zIndex || '6';
    b.dataset.piece = String(i); b.hidden = true;
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    b.addEventListener('click', (e) => { e.stopPropagation(); this.startPry(i); });
    this.o.stage.appendChild(b);
    this.pryBtns[i] = b;
    return b;
  }
  setReady(i, on) {
    if (on && !this.ready[i]) {
      // 처음 떼어낼 수 있게 됐을 때 작은 반짝임
      this.call('reveal');
      const b = this.built.pieceBox[i];
      for (let n = 0; n < 4; n++) this.fx.sparkle(this.rect.x + (b.x0 + Math.random() * (b.x1 - b.x0)) * this.cell, this.rect.y + (b.y0 + Math.random() * (b.y1 - b.y0)) * this.cell, true);
    }
    // 한번 뜬 버튼은 조건이 잠깐 흔들려도(모래 흘러내림·가루 얹힘) 바로 사라지지 않는다.
    // 연속 5번(약 1.75초) 미달일 때만 내린다 — 깜빡이며 새로 복제되면 누르는 중에 버튼이 바뀌어 클릭이 씹힌다 (사용자 지적 2026-12-02)
    if (!this.readyOff) this.readyOff = [];
    if (!on && this.ready[i]) { this.readyOff[i] = (this.readyOff[i] || 0) + 1; if (this.readyOff[i] < 5) return; }
    this.readyOff[i] = 0;
    this.ready[i] = on;
    if (on || this.pryBtns[i]) this._ensureBtn(i);
  }
  /** 버튼을 유물 오른쪽 위에 둔다 (확대·이동·리사이즈 따라감, 화면 밖이면 가장자리로) */
  placeButtons() {
    const placed = [];
    for (let i = 0; i < this.pryBtns.length; i++) {
      let b = this.pryBtns[i]; if (!b) continue;
      const show = this.ready[i] && !this.acquired[i] && !this.locked && !this.failed && !this.done && !this.finishing;
      if (show && b.hidden) {
        // 다시 보일 때마다 새로 복제해 UI 의 튀어 오르는 연출이 다시 돈다
        b.remove(); this.pryBtns[i] = null; b = this._ensureBtn(i); b.hidden = false; if (this.nearPry === i) b.classList.add('is-near');
      } else if (!show && !b.hidden) { b.hidden = true; if (this.nearPry === i) this._setNearPry(-1); }
      if (!show) continue;
      // QA N-03: 위·오른쪽·아래·왼쪽 네 후보 가운데 다른 유물·다른 버튼·자기 유물·화면 밖과 겹치는 넓이가 가장 작은 곳.
      // 고른 방향은 유물마다 기억하고, 지금 방향에 겹침이 생길 때만 바꾼다 (확대·이동 중 떨림 방지)
      const p = this._pryPlace(i, b, placed);
      const l = p.x.toFixed(0) + 'px', t = p.y.toFixed(0) + 'px';
      if (b.style.left !== l) b.style.left = l;
      if (b.style.top !== t) b.style.top = t;
      if (p.side === 'below') { if (b.dataset.side !== 'below') b.dataset.side = 'below'; } else if (b.dataset.side) delete b.dataset.side;
      placed.push(p.box);
    }
  }
  /** 떼어내기 버튼 자리 고르기. 반환 {x, y(버튼 기준점), side, box(화면 px 사각형)} */
  _pryPlace(i, b, placed) {
    const c = this.cell, r = this.rect, PAD = 4;
    const scr = (bx) => [r.x + bx.x0 * c, r.y + bx.y0 * c, r.x + (bx.x1 + 1) * c, r.y + (bx.y1 + 1) * c];
    const own = scr(this.built.pieceBox[i]);
    const others = [];
    for (let j = 0; j < this.built.pieceBox.length; j++) if (j !== i && !this.acquired[j] && this.built.pieceBox[j]) others.push(scr(this.built.pieceBox[j]));
    const w = (b.offsetWidth || 140) * 1.06, h = (b.offsetHeight || 62) * 1.06;
    const cx = (own[0] + own[2]) / 2, cy = (own[1] + own[3]) / 2;
    // 판 위에 떠 있는 UI(유물 칸, 확대 버튼 묶음)의 화면 사각형 (스테이지 기준)
    const ui = [], sb = this.o.stage.getBoundingClientRect();
    const addEl = (el) => { if (!el || el.hidden) return; const q = el.getBoundingClientRect(); if (q.width && q.height) ui.push([q.left - sb.left, q.top - sb.top, q.right - sb.left, q.bottom - sb.top]); };
    if (this.slots) for (const sl of this.slots) addEl(sl && sl.el);
    const zb = document.getElementById('btn-zoom-in'); addEl(zb && zb.parentElement);
    addEl(document.getElementById('btn-loadout-change'));   // 툴바 위 '도구 교체' 버튼도 피한다
    const ov = (a, q) => Math.max(0, Math.min(a[2], q[2]) - Math.max(a[0], q[0])) * Math.max(0, Math.min(a[3], q[3]) - Math.max(a[1], q[1]));
    const cand = (side) => {
      // x,y = 버튼 기준점 (위·좌·우 = 버튼 아래 가운데, below = 버튼 위 가운데)
      let x, y;
      if (side === 'above') { x = cx; y = own[1] - PAD; }
      else if (side === 'below') { x = cx; y = own[3] + PAD; }
      else if (side === 'right') { x = own[2] + PAD + w / 2; y = cy + h / 2; }
      else { x = own[0] - PAD - w / 2; y = cy + h / 2; }
      const x2 = clamp(x, 56, this.w - 56), y2 = side === 'below' ? clamp(y, 8, this.h - 8 - h) : clamp(y, 62, this.h - 8);
      const box = side === 'below' ? [x2 - w / 2, y2, x2 + w / 2, y2 + h] : [x2 - w / 2, y2 - h, x2 + w / 2, y2];
      let cost = 0;
      for (const o of others) cost += ov(box, o) * 3;
      for (const q of placed) cost += ov(box, q) * 4;
      for (const q of ui) cost += ov(box, q) * 4;                       // 위쪽 유물 칸·확대 버튼 같은 판 위 UI
      cost += ov(box, own) * 1.5;                                        // 자기 유물도 되도록 가리지 않게
      cost += (Math.abs(x2 - x) + Math.abs(y2 - y)) * (w + h) * 0.02;   // 화면 가장자리에 밀려 유물과 멀어지는 것도 조금 감점
      return { x: x2, y: y2, side, box, cost };
    };
    const sides = ['above', 'right', 'below', 'left'];
    const all = sides.map(cand);
    const keep = this.prySide && this.prySide[i] ? all.find((q) => q.side === this.prySide[i]) : null;
    let best = all.reduce((a, q) => (q.cost < a.cost - 1 ? q : a), all[0]);
    if (keep && keep.cost <= Math.max(1, best.cost)) best = keep;   // 지금 자리에 새 겹침이 없으면 그대로
    (this.prySide || (this.prySide = []))[i] = best.side;
    return best;
  }

  startPry(i) {
    if (this.locked || this.failed || this.acquired[i] || (!this.ready[i] && !this._pryGo)) return;   // 대기(광고) 뒤에는 이미 누른 떼어내기를 그대로 잇는다
    // 떼어내기 직전 대기(광고 등, main.js o.beforePry → Promise 또는 null). 기다리는 동안 locked = 입력·판 시간 정지. 실패해도 이어서 뗀다
    if (this.o.beforePry && !this._pryGo) {
      const w = this.o.beforePry(i, this.acquired.filter(Boolean).length + 1);
      if (w && typeof w.then === 'function') {
        this.locked = true; this.ptr.down = false; this.loop(null); this.swing.t = -1;
        const go = () => { if (this.disposed) return; this.locked = false; this._pryGo = true; try { this.startPry(i); } finally { this._pryGo = false; } };
        w.then(go, go);
        return;
      }
    }
    this.locked = true; this.ptr.down = false; this.loop(null); this.swing.t = -1;
    const f = this.field, ring = f.rings[i];
    const mat = ring && ring.length ? f.info(ring[0] % N, (ring[0] / N) | 0).mat : f.mats[0];
    const cut = this.pieceCutout(i);   // 지우기 전에 오려 둔다
    // 팝업용 썸네일: 유물 하나만 꼭 맞게, 투명 배경, 아래 정렬
    const thumb = document.createElement('canvas'); thumb.width = thumb.height = 320;
    { const sc = Math.min(304 / cut.cv.width, 304 / cut.cv.height), w = cut.cv.width * sc, h = cut.cv.height * sc;
      thumb.getContext('2d').drawImage(cut.cv, (320 - w) / 2, 320 - h - 4, w, h); }
    // 떼어내는 순간의 그 유물 손상 합(ΣG): 떼어낸 뒤에는 그 칸이 빠져 0 이 되므로 지금 재서 획득 정보에 싣는다 (QA H-02)
    let dmg = 0; try { const pd = f.progress().damage; dmg = pd && pd[i] > 0 ? pd[i] : 0; } catch { /* 무시 */ }
    this.pryAnim = { i, t: 0, cut, removed: false, thumb, mat, dmg };
    this.call('pry', mat.id);
    this.shake = Math.max(this.shake, 1.2);
  }
  updatePry(dt) {
    const a = this.pryAnim, f = this.field;
    a.t += dt;
    if (!a.removed && a.t >= PRY_T.wobble) {
      a.removed = true;
      const cells = [];
      for (let k = 0; k < N * N; k++) if (f.piece[k] === a.i && f.mask[k]) cells.push(k);
      f.removePiece(a.i);
      this.renderer.eraseArt(cells);
      // 틀에서 떨어지며 가장자리 부스러기
      const b = this.built.pieceBox[a.i];
      for (let n = 0; n < 3; n++) {
        const x = this.rect.x + (b.x0 + Math.random() * (b.x1 - b.x0)) * this.cell, y = this.rect.y + (b.y0 + Math.random() * (b.y1 - b.y0)) * this.cell;
        this.fx.debris(x, y, a.mat, 0.05, Math.max(2.5, 3 * this.cell));
      }
    }
    if (a.t >= PRY_T.end) {
      this.pryAnim = null;
      this.acquired[a.i] = true;
      this.markFound(a.i);
      const got = this.acquired.filter(Boolean).length, n = this.acquired.length;
      this.call('acquire');
      const info = { index: a.i, name: this.pieceName(a.i), art: a.thumb.toDataURL('image/png'), count: `${got} / ${n}`, last: got >= n, damage: a.dmg || 0 };
      if (this.o.onPiece) this.o.onPiece(info);
      else { this.locked = false; if (info.last) this.completeNow(); }
    }
  }
  drawPry() {
    const a = this.pryAnim; if (!a) return;
    const g = this.fx.ctx, c = a.cut, cell = this.cell;
    const x = this.rect.x + c.x0 * cell, y = this.rect.y + c.y0 * cell, w = c.w * cell, h = c.h * cell;
    let ox = 0, lift = 0, sc = 1, alpha = 1;
    if (a.t < PRY_T.wobble) ox = Math.sin(a.t * 70) * 1.4 * (1 - a.t / PRY_T.wobble * 0.5);
    else {
      const q = clamp((a.t - PRY_T.wobble) / (PRY_T.end - PRY_T.wobble), 0, 1), e = 1 - (1 - q) * (1 - q);
      lift = e * Math.min(60, h * 0.45 + 24); sc = 1 + e * 0.1; alpha = q > 0.8 ? 1 - (q - 0.8) / 0.2 : 1;
    }
    const cx = x + w / 2, cy = y + h / 2;
    g.save();
    g.setTransform(this.fx.dpr, 0, 0, this.fx.dpr, 0, 0);
    // 들려 올라갈수록 그림자는 커지고 흐려지며 오른쪽 아래로 벌어진다
    if (lift > 0) {
      g.globalAlpha = 0.35 * alpha * (1 - lift / 120);
      g.filter = `blur(${(2 + lift * 0.12).toFixed(1)}px) brightness(0)`;
      g.drawImage(c.cv, cx - w * sc / 2 + lift * 0.35, cy - h * sc / 2 + lift * 0.45, w * sc * 1.04, h * sc * 1.04);
      g.filter = 'none';
    }
    g.globalAlpha = alpha;
    g.drawImage(c.cv, cx - w * sc / 2 + ox, cy - h * sc / 2 - lift, w * sc, h * sc);
    g.restore();
  }
  /** 마지막 유물을 떼어낸 뒤: 결과로 */
  completeNow() {
    if (this.done) return;
    this.done = true; this.reported = true; this.loop(null); this.call('complete');
    const res = this.result();
    this.devLog('complete', res.preserve);
    this.o.onComplete && this.o.onComplete(res);
  }
  /** 개발용 로그: 한 판에 걸린 시간(결과 창에 보이는 시간 = sec(play), 도구를 대고 있던 시간 = active, 프레임이 돈 전체 = wall)과 도구별 사용 시간.
   *  콘솔과 localStorage['dig.devlog.v1'](최근 60건)에 남긴다. 게임 동작에는 쓰지 않는다. */
  devLog(result, preserve) {
    const r1 = (v) => Math.round(v * 10) / 10;
    const tools = {};
    for (const k of Object.keys(this.toolTime)) tools[k] = r1(this.toolTime[k]);
    const rec = { kit: this.kit.id, result, sec: r1(this.play), active: r1(this.active), wall: r1(this.time), preserve: Math.round((preserve || 0) * 1000) / 1000,
      pieces: this.acquired.filter(Boolean).length + '/' + this.acquired.length, tools, at: new Date().toISOString() };
    try { console.info('[dig] ' + JSON.stringify(rec)); } catch { /* 무시 */ }
    try {
      const all = JSON.parse(localStorage.getItem(DEV_LOG) || '[]'); all.push(rec);
      localStorage.setItem(DEV_LOG, JSON.stringify(all.slice(-60)));
    } catch { /* 무시 */ }
    return rec;
  }
  result() {
    const pr = this.field.progress();
    const stars = pr.preserve >= 0.9 ? 3 : pr.preserve >= 0.7 ? 2 : 1;
    return { time: this.play, preserve: pr.preserve, stars };
  }
  /** 팝업이 닫힌 뒤 main.js 가 부른다 */
  unlock() { if (!this.failed) this.locked = false; }

  // ───────── 손상 · 깨짐 ─────────
  updateDamage(pr) {
    if (this.failed || !pr.damage) return;
    const L = this.field.dmgLevels || DMG_LEVELS;   // 난이도별 깨짐 기준 (field.js)
    let warn = 0, any = false;
    for (let p = 0; p < pr.damage.length; p++) {
      if (this.acquired[p] || this.field.gone[p]) continue;
      const d = pr.damage[p];
      if (d >= L[2]) { this.startShatter(p); return; }
      const lv = d >= L[1] ? 2 : d >= L[0] ? 1 : 0;
      if (lv > this.levels[p]) {
        this.levels[p] = lv;
        this.call('crack', lv);
        if (lv === 2 && !this.warnedDanger) { this.warnedDanger = true; this.hint('danger', t('msg.warn.danger', { name: nb(this.pieceName(p)) }) + ' ' + this.adviceLine2('danger', this.pieceWorkMat(p, true), this.pieceWorkMat(p)), 0); }
        else if (lv === 1) this.crackTip(p);
      }
      warn = Math.max(warn, this.levels[p]);
      if (this.levels[p] > 0 || d > 1) any = true;
    }
    this.warn = warn;
    if (any || this._crackOn) { this._crackOn = any; this.renderer.uploadCrack(this.field.crackMap(this.levels)); }
  }

  startShatter(p) {
    const f = this.field, S = f.S, b = this.built.pieceBox[p];
    this.failed = true; this.locked = true; this.ptr.down = false; this.loop(null); this.swing.t = -1;
    let sx = 0, sy = 0, sw = 0;
    for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) {
      const i = y * N + x; if (f.piece[i] !== p) continue;
      const g = S[i * 4 + 3]; sx += x * g; sy += y * g; sw += g;
    }
    const cx = sw > 0 ? sx / sw : (b.x0 + b.x1) / 2, cy = sw > 0 ? sy / sw : (b.y0 + b.y1) / 2;
    this.shatterSt = { p, t: 0, cx, cy, sent: false };
    this.levels[p] = 2; this.warn = 2;
    this.call('shatter', this.kit.shatter || SHATTER_KIND[this.kit.id] || 'stone');
    this.shake = Math.max(this.shake, 7);
    if (navigator.vibrate && this.ptr.type === 'touch') { try { navigator.vibrate([20, 40, 30]); } catch { /* 무시 */ } }
    // 유물 색 파편이 튄다
    const art = this.renderer.artCanvas, k = art.width / N, cols = [];
    try {
      const g = art.getContext('2d');
      for (let n = 0; n < 12 && cols.length < 4; n++) {
        const x = b.x0 + Math.random() * (b.x1 - b.x0), y = b.y0 + Math.random() * (b.y1 - b.y0);
        if (f.piece[Math.floor(y) * N + Math.floor(x)] !== p) continue;
        const d = g.getImageData(Math.floor(x * k), Math.floor(y * k), 1, 1).data;
        if (d[3] > 100) cols.push([d[0] / 255, d[1] / 255, d[2] / 255]);
      }
    } catch { /* 무시 */ }
    while (cols.length < 2) cols.push([0.8, 0.78, 0.72]);
    const sxp = this.rect.x + cx * this.cell, syp = this.rect.y + cy * this.cell;
    for (let n = 0; n < 3; n++) {
      const m = { debris: 'shard', colorA: cols[n % cols.length], colorB: cols[(n + 1) % cols.length], gloss: 0.6 };
      this.fx.debris(sxp + (Math.random() - 0.5) * 20, syp + (Math.random() - 0.5) * 20, m, 0.7, Math.max(5, 5 * this.cell));
    }
    this.fx.dust(sxp, syp, this.kit.dust, 0.5, 18 * this.cell);
    this.hint('broken', t('msg.broken', { name: this.pieceName(p) }), 0);
  }
  updateShatter(dt) {
    const st = this.shatterSt;
    st.t += dt;
    if (st.t < 0.6) this.renderer.uploadCrack(this.field.crackMap(this.levels, { p: st.p, k: Math.min(1, st.t / 0.45), cx: st.cx, cy: st.cy }));
    if (st.t >= 1.3 && !st.sent) {
      st.sent = true;
      const tl = this.lastDmg, kind = this.lastDmgKind === 'strike' ? 'strike' : this.lastDmgKind === 'grind' ? 'grind' : 'scrape';
      // getReason: 언어가 바뀌면 열려 있는 실패 팝업이 다시 읽는다
      const getReason = () => (tl ? t('msg.fail.' + kind, { tool: t('tool.' + tl.id) }) : t('msg.fail.generic'));
      const info = { index: st.p, name: this.pieceName(st.p), reason: getReason(), getReason, art: this.crackedThumb(st.p, st.cx, st.cy) };
      this.devLog('fail', this.field.progress().preserve);
      this.o.onFail && this.o.onFail(info);
    }
  }
  /** 금 간 유물 썸네일 (dataURL) */
  crackedThumb(p, gx, gy) {
    // 유물 하나만 꼭 맞게 오린 투명 그림, 아래 정렬 (UI 권장)
    const cut = this.pieceCutout(p), cv = document.createElement('canvas'); cv.width = cv.height = 320;
    const g = cv.getContext('2d');
    const s = Math.min(304 / cut.w, 304 / cut.h), w = cut.w * s, h = cut.h * s, dx = (320 - w) / 2, dy = 320 - h - 4;
    g.drawImage(cut.cv, dx, dy, w, h);
    const ox = dx + (gx - cut.x0) * s, oy = dy + (gy - cut.y0) * s;
    g.globalCompositeOperation = 'source-atop';
    g.fillStyle = 'rgba(40,30,20,0.18)'; g.fillRect(0, 0, 320, 320);
    const crack = (x, y, ang, len, w, depth) => {
      const pts = [[x, y]];
      let a = ang;
      for (let l = 0; l < len; l += 9) { a += (Math.random() - 0.5) * 0.8; x += Math.cos(a) * 9; y += Math.sin(a) * 9; pts.push([x, y]); }
      g.lineCap = 'round'; g.lineJoin = 'round';
      g.strokeStyle = 'rgba(255,250,240,0.55)'; g.lineWidth = w + 1.4; g.beginPath(); pts.forEach((q, n) => (n ? g.lineTo(q[0] + 0.8, q[1] + 0.8) : g.moveTo(q[0] + 0.8, q[1] + 0.8))); g.stroke();
      g.strokeStyle = 'rgba(20,14,10,0.92)'; g.lineWidth = w; g.beginPath(); pts.forEach((q, n) => (n ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]))); g.stroke();
      if (depth > 0) for (let n = 2; n < pts.length; n += 3) if (Math.random() < 0.5) crack(pts[n][0], pts[n][1], a + (Math.random() < 0.5 ? 1 : -1) * (0.6 + Math.random() * 0.7), len * 0.45, w * 0.6, depth - 1);
    };
    const nMain = 5 + (Math.random() * 3 | 0);
    for (let n = 0; n < nMain; n++) crack(ox, oy, n / nMain * Math.PI * 2 + Math.random() * 0.5, 90 + Math.random() * 90, 2.6, 2);
    try { return cv.toDataURL('image/png'); } catch { return ''; }
  }

  finish() {
    if (this.finishing || this.done) return;
    this.finishing = { t: 0 }; this.ptr.down = false; this.loop(null);
    this.o.onCanFinish && this.o.onCanFinish(false);
  }

  /** 도구 가방: 판에 아직 덮개가 남은 물성 가운데 ids(가방+붓)로 하나도 듣지 않는 것이 있으면 그 물성을 돌려준다 (막힘 → 다시 고르기 무료). 없으면 null */
  loadoutStuck(ids) {
    const f = this.field, S = f.S, seen = new Map();
    for (let y = 2; y < N; y += 6) for (let x = 2; x < N; x += 6) {
      const i = y * N + x, h = S[i * 4];
      if (f.H0[i] < 0.05 || h <= f.floorAt(i) + 0.006) continue;
      const mi = f.matIdx(i, h); if (!seen.has(mi)) seen.set(mi, Math.min(1, S[i * 4 + 2]));
    }
    for (const [mi, wet] of seen) {
      const m = f.mats[mi];
      if (!ids.some((id) => TOOLS[id] && Math.max(bestUse(TOOLS[id], m, 0).eff, bestUse(TOOLS[id], m, wet).eff) >= REC_MIN)) return m;
    }
    return null;
  }

  // ───────── 프리미엄 3종 (2026-12-02): 에어 스크라이브 · 증기 분사기 · 레이저 클리너 ─────────
  /** 에어 스크라이브: 누르고 있는 동안 초당 hz 번 쫀다. 끌면 지나온 길을 따라 고르게(한 프레임 최대 6번). 잔조각·가루 조금, 미세한 떨림 */
  premiumScribe(dt, tip, g, mx, my, moved, res) {
    const tool = this.tool, sc = tool.scribe, f = this.field, cell = this.cell;
    this.scribeT = (this.scribeT || 0) - dt;
    let n = 0;
    if (this.scribeT <= 0) { n = 1 + Math.floor(-this.scribeT * sc.hz); this.scribeT += n / sc.hz; }
    if (moved > sc.r * 0.7) n = Math.max(n, Math.ceil(moved / (sc.r * 0.7)));
    n = Math.min(6, n);
    for (let k = 1; k <= n; k++) {
      const q = k / n, a = Math.random() * Math.PI * 2, j = sc.jitter * Math.sqrt(Math.random());
      f.scribeAt(this.last.x + mx * q + Math.cos(a) * j, this.last.y + my * q + Math.sin(a) * j, tool, res);
    }
    const im = f.info(g.x, g.y);
    const eff = res.effN ? res.effSum / res.effN : 0;
    if (res.removed > 0.0005 && res.mat) {
      // 잔조각: 시간 간격으로 조금씩 (초당 약 8번), 단단한 물성은 가루 조금
      this.scribeFxT = (this.scribeFxT || 0) - dt;
      this.scrapeAcc += res.removed;
      if (this.scribeFxT <= 0 && this.scrapeAcc > 0.15) {
        this.scribeFxT = 0.11 + Math.random() * 0.05; this.scrapeAcc = 0;
        const m = res.mat, a = Math.random() * Math.PI * 2, damp = im.wet > 0.45 && m.flow > 0;
        this.fx.debris(tip.x, tip.y, damp ? this.clumpMat(m) : m, 0.035, Math.max(1.8, 2.3 * cell), [Math.cos(a), Math.sin(a)], { impact: 'scrape', wet: im.wet });
        if (!damp && m.dust > 0.2 && im.wet < 0.5 && Math.random() < 0.4) this.fx.dust(tip.x, tip.y, this.kit.dust, 0.05 * m.dust, Math.max(5, 3.5 * cell));
      }
      this.shake = Math.max(this.shake, 0.45);   // 타타타: 판이 아주 잘게 떨린다
      this.vibeT = (this.vibeT || 0) - dt;
      if (navigator.vibrate && this.ptr.type === 'touch' && this.vibeT <= 0 && (!navigator.userActivation || navigator.userActivation.hasBeenActive)) { this.vibeT = 0.14; try { navigator.vibrate(5); } catch { /* 무시 */ } }
      if (eff < 0.25) this.compatWeak(res.mat, 'use', dt);
      else this.waterTip(res.mat, 'tap', dt * 0.6, im.wet);
    }
    if (n) this.fx.push(tip.x, tip.y, sc.r * cell * 2, null, null, 40);
    // 소리: 전용 소리 전까지 전동 조각기 루프(도구 id 는 airscribe 로 넘긴다)
    this.loop('drill', res.mat || im.mat, res.removed > 0 ? 0.62 : 0.32, { eff: +eff.toFixed(2), react: res.removed > 0 ? (REACT_NAME[res.react] || null) : res.blocked ? 'bounce' : null, relic: res.scratch ? this.relicKind() : undefined, kit: this.kit.id });
    // 쪼아도 안 깨지는 물성(튕김)만 계속 쪼면 상성 안내
    if (res.removed <= 0.0002 && (res.blocked || 0) >= n && n > 0) {
      this.scribeIdle = (this.scribeIdle || 0) + dt;
      if (this.scribeIdle > 1.0) { this.scribeIdle = 0; this.compatFail(res.blockMat, 'use'); }
    } else this.scribeIdle = 0;
    if (res.scratch) { this.lastDmg = tool; this.lastDmgKind = 'scrape'; this.hitHint(); }
  }

  /** 증기 분사기: 노즐 앞쪽(블로워와 같은 방향)으로 넓게 김. 적셔 무르게 하고 얇은 잔흙은 걷는다. 흰 김은 기존 가루 구름 그림을 흰색으로 */
  premiumSteam(dt, tip, g, res) {
    const tool = this.tool, st = tool.steam, f = this.field, cell = this.cell, dir = [-0.7071, 0.7071];
    const off = st.r * 0.35;
    f.steamAt(g.x + dir[0] * off, g.y + dir[1] * off, st.r, dt, tool, res);
    const sx = tip.x + dir[0] * off * cell, sy = tip.y + dir[1] * off * cell;
    this.steamT = (this.steamT || 0) - dt;
    if (this.steamT <= 0) {
      this.steamT = 0.07 + Math.random() * 0.05;
      this.fx.blown(tip.x, tip.y, dir[0], dir[1], STEAM_COL, 0.1);
      if (Math.random() < 0.7) this.fx.dust(sx, sy, STEAM_COL, 0.14, st.r * cell * 0.45);
    }
    if (res.removed > 0.0008 && res.mat) {
      this.dustAcc += res.removed * 6;
      if (this.dustAcc > 0.5) { this.dustAcc = 0; this.fx.debris(sx, sy, this.clumpMat(res.mat), 0.01, Math.max(1.8, 2 * cell), dir); }
    }
    this.steamPushT = (this.steamPushT || 0) - dt;
    if (this.steamPushT <= 0) { this.steamPushT = 0.3; this.fx.push(sx, sy, st.r * cell * 0.8, dir[0], dir[1], 60); }
    // 소리: 전용 소리 전까지 바람 루프 (도구 id 는 steamer)
    this.loop('air', res.mat || f.info(g.x, g.y).mat, 0.42, { kit: this.kit.id });
    // 적실 것도 걷을 것도 없는 단단한 층(돌·금속) 위에서만 뿜고 있으면 상성 안내
    if (!res.soft && res.removed <= 0.0002 && (res.blocked || 0) > st.r * st.r * 1.2) {
      this.steamIdle = (this.steamIdle || 0) + dt;
      if (this.steamIdle > 1.2) { this.steamIdle = 0; this.compatFail(res.blockMat, 'use'); }
    } else this.steamIdle = 0;
  }

  /** 레이저 클리너: 지나간 선을 따라 녹·껍질·막만 태운다. 닿는 점의 작은 빛과 가는 연기 (번쩍임 없음) */
  premiumLaser(dt, tip, g, res) {
    const tool = this.tool, L = tool.laser, f = this.field, cell = this.cell;
    f.laserSeg(this.last.x, this.last.y, g.x, g.y, dt, tool, res);
    const burning = res.removed > 0.00005 || res.dust > 0.003;
    this.laserHot = burning ? 1 : Math.max(0, (this.laserHot || 0) - dt * 5);
    (this.laserTrail || (this.laserTrail = [])).push({ x: tip.x, y: tip.y, t: this.time });
    if (burning) {
      this.smokeT = (this.smokeT || 0) - dt;
      if (this.smokeT <= 0) {
        this.smokeT = 0.1 + Math.random() * 0.06;
        this.fx.dust(tip.x, tip.y, SMOKE_COL, 0.01, clamp(1.1 * cell, 2.5, 5));   // 가는 연기: 확대해도 작게
        if (res.removed > 0.0005 && res.mat && Math.random() < 0.6) this.fx.motes(tip.x, tip.y, res.mat.colorA, 2, Math.max(3, 2 * cell));
      }
    }
    const eff = res.effN ? res.effSum / res.effN : 0;
    // 소리: 전용 소리 전까지 초음파 루프 (도구 id 는 laser)
    this.loop('sonic', res.mat || f.info(g.x, g.y).mat, burning ? 0.5 : 0.3, { eff: +eff.toFixed(2), react: res.removed > 0 ? (REACT_NAME[res.react] || null) : 'dust', kit: this.kit.id });
    if (res.removed <= 0.00005 && (res.blocked || 0) > L.r * L.r * 1.5) {
      this.laserIdle = (this.laserIdle || 0) + dt;
      if (this.laserIdle > 1.0) { this.laserIdle = 0; this.compatFail(res.blockMat, 'use'); }
    } else this.laserIdle = 0;
  }

  /** 레이저 빛점·지나간 선의 잔광 (스테이지 px). 작고 차분하게 */
  drawLaser(tip, alpha) {
    const g = this.fx.ctx, tr = this.laserTrail || [];
    while (tr.length && this.time - tr[0].t > 0.16) tr.shift();
    if (this.ptr.down && tr.length > 1) {
      g.save(); g.lineCap = 'round'; g.lineJoin = 'round'; g.globalCompositeOperation = 'lighter';
      for (let k = 1; k < tr.length; k++) {
        const a = (1 - (this.time - tr[k].t) / 0.16) * 0.35 * alpha;
        g.strokeStyle = `rgba(255,196,150,${a.toFixed(3)})`; g.lineWidth = 1.1;
        g.beginPath(); g.moveTo(tr[k - 1].x, tr[k - 1].y); g.lineTo(tr[k].x, tr[k].y); g.stroke();
      }
      g.restore();
    }
    if (!this.ptr.down) return;
    // 빛점: 태울 것이 없을 때도 작게 보이고(조준점), 태우는 중에는 조금 더 밝고 크게. 번쩍임 없이
    const hot = this.laserHot || 0, fl = 0.92 + 0.08 * Math.sin(this.time * 47);
    drawGlow(g, tip.x, tip.y, 6 + 4 * hot, (0.4 + 0.3 * hot) * fl * alpha, '255,200,150');
    g.save(); g.globalAlpha = (0.6 + 0.3 * hot) * alpha; g.fillStyle = '#fff4e6';
    g.beginPath(); g.arc(tip.x, tip.y, 1.2, 0, Math.PI * 2); g.fill(); g.restore();
  }

  /** 도구는 화면 확대와 같은 비율로 커진다(사용자 지시 2026-12-02: "화면 전체가 같은 비율로 확대"). 작업점(tip)을 중심으로 확대 */
  drawTool(dt) {
    const z = this.zoom || 1;
    if (z === 1) { this.drawToolAt(dt); return; }
    const g = this.fx.ctx, tip = this.tip();
    g.save(); g.translate(tip.x, tip.y); g.scale(z, z); g.translate(-tip.x, -tip.y);
    try { this.drawToolAt(dt); } finally { g.restore(); }
  }
  drawToolAt(dt) {
    const p = this.ptr, tool = this.tool;
    if (!p.seen || this.done || this.failed || this.pryAnim || this.phase === 'pick') return;
    let alpha = 1;
    if (p.type === 'touch') { if (!p.down) alpha = clamp(1 - (p.upT - 0.25) / 0.35, 0, 1); }
    else if ((!p.inside || (this.nearPry ?? -1) >= 0) && !p.down) alpha = 0;
    if (alpha <= 0) return;
    const sp = this.sprites[tool.sprite || tool.id] || this.sprites[tool.id], sc = this.toolScale, fx = this.fx;
    const tip = this.tip();
    const s = this.swing.t;
    const q = s < 0 ? 0 : s < IMPACT ? (s / IMPACT) * (s / IMPACT) : Math.max(0, 1 - (s - IMPACT) / 0.2);
    const hover = p.down ? 0 : 14;
    this.squeeze = Math.max(0, (this.squeeze || 0) - dt * 5);

    if (tool.id === 'hammer') {
      fx.drawSprite(sp, tip.x, tip.y, -0.12 * (1 - q), sc * (1 + (1 - q) * 0.06), hover + (1 - q) * 34, alpha);
      return;
    }
    if (tool.flat) { fx.drawSprite(sp, tip.x, tip.y, 0, sc * 0.62, hover * 0.5, alpha); return; }

    if (tool.lift) {
      // 컵·스포이드: 표면 위로 들고 있다. 작업점(물이 떨어질 곳)에 작은 조준 표시
      const H = tool.lift * this.liftK, sy = tip.y - H * 0.55;
      const g = fx.ctx;
      if (tool.spray) {
        // 분무기: 그림의 pivot(노즐 끝)이 포인터에 온다. 조준 표시는 물방울이 떨어지는 원의 중심 (확대 변환 안이라 거리를 줌으로 나눈다)
        const a = this.sprayAim(tip), z = this.zoom || 1, ax = tip.x + (a.x - tip.x) / z, ay = tip.y + (a.y - tip.y) / z;
        g.save(); g.globalAlpha = 0.4 * alpha; g.strokeStyle = '#fff'; g.lineWidth = 1 / z;
        g.beginPath(); g.ellipse(ax, ay, 4 / z, 3.2 / z, 0, 0, Math.PI * 2); g.stroke(); g.restore();
        fx.drawSprite(sp, tip.x, tip.y + H * 0.225, this.sprayAng || 0, sc, H * 0.9 + hover * 0.3, alpha);
        return;
      }
      g.save(); g.globalAlpha = 0.45 * alpha; g.strokeStyle = '#fff'; g.lineWidth = 1;
      g.beginPath(); g.ellipse(tip.x, tip.y, 4, 3.2, 0, 0, Math.PI * 2); g.stroke(); g.restore();
      const tilt = tool.pour ? -0.12 * clamp((this.liftK - 0.35) / 0.65, 0, 1) : 0;
      const scl = tool.drop ? sc * (1 - this.squeeze * 0.035) : sc;
      if (tool.pour && p.down) fx.setStream(tip.x, tip.y + (sy - tip.y) * (this.zoom || 1), tip.x, tip.y, 1);   // 물줄기는 확대 변환 밖에서 그려지므로 직접 맞춘다
      fx.drawSprite(sp, tip.x, sy + H * 0.225, tilt, scl, H * 0.9 + hover * 0.3, alpha);
      return;
    }

    let ang = 0, jx = 0, jy = 0, scl = sc * (tool.scale || 1);
    if (p.down) {
      if (tool.grind) { jx = (Math.random() - 0.5) * 1.6; jy = (Math.random() - 0.5) * 1.6; }
      if (tool.sonic) { jx = (Math.random() - 0.5) * 0.9; jy = (Math.random() - 0.5) * 0.9; }   // 고주파 잔떨림
      if (tool.scribe) { const k = 0.6 + 0.6 * Math.random(); jx = (Math.random() - 0.5) * 1.4 + 0.7071 * k; jy = (Math.random() - 0.5) * 1.4 - 0.7071 * k; }   // 타타타: 침이 축을 따라 잘게 들썩인다
      if (tool.hand && this.handMode === 'rub') { jx = Math.cos(this.rubPh) * 2.6; jy = Math.sin(this.rubPh) * 2.6; }
      if (tool.sweep || tool.drag || tool.wipe || tool.laser || (tool.hand && this.handMode === 'sweep')) {
        const v = Math.hypot(this.vel.x, this.vel.y);
        if (v > 30) ang = clamp((this.vel.x * 0.7071 + this.vel.y * 0.7071) / 2600, -0.16, 0.16);
      }
      if (tool.blow) scl = sc * (1 - this.squeeze * 0.04);
    }
    // 타격 순간 정이 살짝 박힌다
    // 손으로 찌르는 도구는 치기 직전 살짝 들렸다가 내리꽂힌다
    const kick = tool.useHammer ? q * 3.5 : tool.jab ? q * 4 : 0;
    const jabLift = tool.jab && s >= 0 && s < IMPACT ? (1 - q) * 10 : 0;
    if (this.pinchT > 0) scl *= 1 - this.pinchT * 0.25;
    // 튕김 반동: 60ms 동안 끝 반대쪽(우상단)으로 튀고 120ms 동안 돌아온다
    if (this.recoilT > 0) {
      const e = 0.18 - this.recoilT, k = e < 0.06 ? e / 0.06 : 1 - (e - 0.06) / 0.12;
      jx += 0.7071 * 9 * k; jy -= 0.7071 * 9 * k; ang -= 0.07 * k;
    }
    if (this.slipT > 0) { jx += (Math.random() - 0.5) * 6; jy += (Math.random() - 0.5) * 6; }
    fx.drawSprite(sp, tip.x + jx - kick * 0.7, tip.y + jy + kick * 0.7, ang, scl, hover + jabLift, alpha);
    if (tool.sonic) {
      // 푸른 표시등: 평소엔 은은하게, 누르면 밝게 맥동. 위치는 스프라이트의 표시 링(manifest led), 없으면 몸통 앞쪽 추정
      this.sonicK += ((p.down ? 1 : 0.28) - this.sonicK) * Math.min(1, dt * 12);
      const led = sp.led || [sp.pivot[0] + 114, sp.pivot[1] - 143];
      const lx = tip.x + jx + (led[0] - sp.pivot[0]) * scl, ly = tip.y + jy - hover * 0.25 + (led[1] - sp.pivot[1]) * scl;
      const pulse = p.down ? 0.8 + 0.2 * Math.sin(this.time * 38) : 1;
      drawGlow(fx.ctx, lx, ly, 62 * scl * (0.8 + 0.5 * this.sonicK), this.sonicK * pulse * alpha);
      if (p.down) drawGlow(fx.ctx, tip.x, tip.y, 110 * scl, 0.22 * pulse * alpha, '150,205,255');   // 팁 둘레에 비치는 빛
    }
    if (tool.laser) this.drawLaser(tip, alpha);

    if (tool.useHammer) {
      const hs = this.sprites.hammer;
      const far = sp.far || [670, 100];
      const bx = tip.x + (far[0] - sp.pivot[0]) * sc * (tool.len || 1), by = tip.y + (far[1] - sp.pivot[1]) * sc * (tool.len || 1);
      const back = (1 - q) * 58 + 2;
      fx.drawSprite(hs, bx + 0.7071 * back, by - 0.7071 * back - hover * 0.3, Math.PI / 4 - (1 - q) * 0.5, sc * 0.92, hover + (1 - q) * 30, alpha);
    }
  }

  dispose() {
    this.disposed = true; clearTimeout(this.tipTimer);
    this.running = false; cancelAnimationFrame(this.raf);
    for (const b of this.pryBtns) if (b) b.remove();
    clearTimeout(this.toastTimer);
    this.loop(null);
    this.ro.disconnect();
    try { this.renderer.dispose(); } catch { /* 무시 */ }
    this.root.remove();
  }
}
