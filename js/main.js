// 앱 흐름: 홈(키트 선택) ↔ 발굴 ↔ 결과. DOM은 docs/CONTRACTS.md 5절의 훅만 사용한다.
import { KITS, KIT_ORDER, KIT_SOON, KIT_PLACEHOLDERS, kitThumb } from './kits.js';
import { TOOLS, TOOL_ORDER, TOOL_GROUP, SPRITE_IDS, toolFor } from './tools.js';
import { DigSession } from './game.js';
import { makeShadow, placeholderTool } from './fx.js';
import { t, getLang, setLang, toggleLang, onLangChange, applyI18n } from './i18n.js';
import * as shop from './store.js';
import * as ads from './ads.js';
import { DMG_LEVELS } from './field.js';
import { fillShop, fitShop, slotName } from './shop.js';
import { fillCodex, fitCodex } from './codex.js';
import { MATERIALS } from './materials.js';
import { recommendTools, bestUse, REC_MIN } from './advice.js';
import { initProfileUI, onRunPiece, onRunClear, maybeAskName, handleKey as profileKey, relangProfile, fmtDur } from './profileui.js';

const $ = (s, r = document) => r.querySelector(s);
const SAVE_KEY = 'dig.save.v1';
const CODEX_V = 2;   // 도감 보존 % 기록 판 (2 = H-02 수정 뒤)

// 소리: 사운드부의 js/audio.js 가 없거나 오류가 나도 게임은 돈다
let audio = { setScene() {}, unlock() {}, setMuted() {}, isMuted() { return false; }, setVolume() {}, strike() {}, crumble() {}, reveal() {}, complete() {}, ui() {}, setLoop() {} };
const audioProxy = new Proxy({}, { get: (_, k) => (...a) => { try { return audio[k] && audio[k](...a); } catch { return undefined; } } });
import('./audio.js').then((m) => {
  if (!m || !m.audio) return;
  audio = m.audio; syncSound();
  try { if (audio.music && audio.music.onChange) audio.music.onChange(() => { if (isOpen('#modal-settings')) syncSettings(); }); } catch { /* 무시 */ }
  if (isOpen('#modal-settings')) syncSettings();
  if (wantSamples) loadSamplesOnce();
  musicCall('load');
  if (musicWanted) { musicWanted = false; startMusic(); }
  if (gestureSeen) { unlockAudio(); if (introWanted) audioProxy.intro(); }   // 소리 모듈이 늦게 왔으면, 이미 있었던 입력으로 지금 연다 (시작 버튼을 눌렀으면 진입 소리도)
}).catch(() => {});
// 배경음악 (사운드부 audio.music 이 있을 때만). 첫 사용자 입력에서 재생을 시작하고, 화면에 따라 장면만 바꾼다
function musicCall(fn, ...a) {
  try { const mu = audio.music; if (!mu || typeof mu[fn] !== 'function') return; const r = mu[fn](...a); if (r && r.catch) r.catch(() => {}); } catch { /* 무시 */ }
}
let musicStarted = false, musicWanted = false;
function startMusic() {
  if (musicStarted) return;
  if (!audio.music) { musicWanted = true; return; }
  musicStarted = true;
  musicCall('play', { context: document.body.dataset.screen === 'dig' ? 'dig' : 'home' });
}
function unlockAudio() { audioProxy.unlock(); startMusic(); }
// 소리는 시작 화면의 '발굴 시작하기'에서만 연다 (CONTRACTS 5절 — 시작 화면에서는 메뉴도 막 아래라 누를 수 없다).
// 예비: #start-screen 이 없는 페이지(또는 이미 닫힌 뒤)에서는 어디든 첫 입력에서 연다. 브라우저는 사용자 입력 전에는 소리를 막는다.
let gestureSeen = false, introWanted = false;
{ const first = () => {
    if (gestureSeen) return;
    const sc = document.getElementById('start-screen'); if (sc && !sc.hidden) return;
    gestureSeen = true; unlockAudio();
  };
  ['pointerdown', 'keydown', 'touchstart'].forEach((ev) => document.addEventListener(ev, first, { capture: true, passive: true })); }
// 시작 화면 (CONTRACTS 5절, 2026-12-02): '발굴 시작하기'를 누르는 그 입력(pointerdown — click 보다 먼저) 안에서
// 소리 열기 → 버튼 소리 → 진입 소리(손톱 탭핑 + ASMR 음성, 미리 받아 decode 해 둔 버퍼) + 배경음악, 덮개 닫기. 페이지당 1회.
// 위임 리스너라 #start-screen·#btn-start-dig 가 없어도 오류 없음.
{ let started = false;
  const start = (e) => {
    const btn = e.target && e.target.closest ? e.target.closest('#btn-start-dig') : null;
    if (!btn || started || btn.disabled) return;
    started = true; gestureSeen = true; introWanted = true;
    btn.dataset.sfx = 'none';                 // 클릭 위임 리스너(wireSfx)의 'tap' 이 한 번 더 나지 않게 — 버튼 소리는 여기서 낸다
    unlockAudio(); audioProxy.ui('confirm'); audioProxy.intro();
    const sc = document.getElementById('start-screen'); if (sc) sc.hidden = true;
    setTimeout(maybeAskName, 450);   // 이름 정하기 (CONTRACTS 5절): 덮개가 걷히는 0.4초 뒤, 이름이 없고 건너뛴 적도 없을 때 1회
  };
  document.addEventListener('pointerdown', start, { capture: true, passive: true });
  document.addEventListener('click', start, { capture: true });   // 키보드(Enter·Space)로 누른 경우
}
// 시작 화면 로딩바 (CONTRACTS 5절): 시작 직후 바로 필요한 것만 — 소리 모듈, 진입 소리(탭핑+음성) decode, 첫 곡의 재생 시작분,
// 시작 화면·홈 키트 그림. 받은 '파일 수' 비율을 #start-loading 의 --p 로. 다 되면 data-done="true" + 버튼 활성. 8초가 넘으면 버튼만 먼저 활성.
// 효과음 샘플 전체는 여기서 받지 않는다(첫 키트 진입 때). 요소가 없으면 아무것도 하지 않는다.
{ const bar = document.getElementById('start-loading'), btn = document.getElementById('btn-start-dig');
  if (btn) {
    btn.disabled = true;
    let total = 0, done = 0, over = false;
    const setP = () => { if (bar) bar.style.setProperty('--p', String(total ? Math.min(1, done / total) : 0)); };
    const finish = () => {
      if (over) return; over = true;
      if (bar) { bar.style.setProperty('--p', '1'); bar.dataset.done = 'true'; }
      btn.disabled = false;
      try { performance.mark('start-loading-done'); } catch { /* 무시 */ }
    };
    const track = (p) => { total++; setP(); Promise.resolve(p).catch(() => {}).then(() => { done++; setP(); if (done >= total) finish(); }); };
    const img = (el) => (el.complete ? null : new Promise((res) => { el.addEventListener('load', res, { once: true }); el.addEventListener('error', res, { once: true }); }));
    track(import('./audio.js').then((m) => { const a = m && m.audio && m.audio.introAssets ? m.audio.introAssets() : []; a.forEach(track); }));
    track(new Promise((res) => setTimeout(() => { document.querySelectorAll('#start-screen img, #kit-grid img').forEach((el) => { if (el.loading !== 'lazy') track(img(el)); }); res(); }, 0)));   // 홈 카드가 채워진 뒤에 모은다
    setTimeout(() => { if (!over) btn.disabled = false; }, 8000);
  } }
// 실제 녹음 샘플(약 0.6MB)은 홈에서 받지 않고 첫 키트 진입 때 받는다 (없거나 실패해도 합성음으로 계속 동작)
let wantSamples = false, samplesAsked = false;
function loadSamplesOnce() {
  wantSamples = true;
  if (samplesAsked || !audio.loadSamples) return;
  samplesAsked = true;
  try { const r = audio.loadSamples(); if (r && r.catch) r.catch(() => {}); } catch { /* 무시 */ }
}

function load() { try { return JSON.parse(localStorage.getItem(SAVE_KEY)) || {}; } catch { return {}; } }
// 여러 탭이 같은 저장을 쓴다 (QA D-06): 쓰기 직전에 저장소 값을 다시 읽어 완료 기록(found)을 항목별로 합친다 (더 좋은 기록을 남김).
// 도구·소리 같은 설정은 이 탭의 값으로 쓴다.
const betterRec = (a, b) => !b || (a && (a.stars > b.stars || (a.stars === b.stars && (a.preserve || 0) > (b.preserve || 0))));
function mergeDisk() {
  const d = load();
  let changed = false;
  const f = d && d.found;
  if (f && typeof f === 'object') {
    for (const k of Object.keys(f)) if (betterRec(f[k], save.found[k])) { save.found[k] = f[k]; changed = true; }
  }
  // 도감 기록(유물별): 항목 단위 합집합, 보존도는 더 높은 쪽
  const c = d && d.codex, oldV = !d || d.codexV !== CODEX_V;   // 버그 시기(H-02) 저장의 보존 % 는 믿지 않는다: 획득 사실만 합친다
  if (c && typeof c === 'object') {
    for (const kid of Object.keys(c)) {
      const src = c[kid]; if (!src || typeof src !== 'object') continue;
      const dst = save.codex[kid] || (save.codex[kid] = {});
      for (const i of Object.keys(src)) {
        const a = src[i]; if (!a || typeof a !== 'object') continue;
        if (oldV) { if (!dst[i]) { dst[i] = {}; changed = true; } continue; }
        if (!dst[i] || (+a.keep || 0) > (+dst[i].keep || 0)) { dst[i] = a; changed = true; }
      }
    }
  }
  return changed;
}
function store() { mergeDisk(); try { localStorage.setItem(SAVE_KEY, JSON.stringify(save)); } catch { /* 저장 불가 환경 */ } }
// codex = { 키트ID: { 유물번호: { keep: 0..1 } } } — 2026-12-02 추가. 예전 저장에는 없다(빈 값으로 시작, 완료 기록은 아래 codexRec 이 채워 본다)
// sfxOff = 효과음만 끔(설정). 배경음악 켜짐은 audio.music 이 'relic.music' 에 따로 저장한다
const save = Object.assign({ found: {}, codex: {}, tool: 'chisel', muted: false, sfxOff: false, dualEnd: 'pick' }, load());
if (!save.found || typeof save.found !== 'object') save.found = {};
if (!save.codex || typeof save.codex !== 'object') save.codex = {};
// QA H-02 (2026-12-02): 떼어내기 순간 손상이 0 으로 읽혀 모든 유물이 '보존 100%' 로 저장되던 시기의 기록은 보존 % 만 지운다(획득 사실은 남김).
// codexV 가 CODEX_V 가 아닌 저장 = 그 시기 저장. 한 번만 바꾸고 바로 쓴다 (store() 는 디스크의 옛 값을 다시 합치므로 쓰지 않는다)
if (save.codexV !== CODEX_V) {
  for (const kid of Object.keys(save.codex)) { const b = save.codex[kid]; if (b && typeof b === 'object') for (const i of Object.keys(b)) b[i] = {}; }
  save.codexV = CODEX_V;
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(save)); } catch { /* 저장 불가 환경 */ }
}
// 다른 탭이 저장을 바꾸면 이 탭의 완료 기록에도 반영한다
window.addEventListener('storage', (e) => {
  if (e.key !== SAVE_KEY) return;
  if (mergeDisk() && document.body.dataset.screen === 'home') { try { buildHome(); } catch { /* 무시 */ } }
});

let sprites = {};
let session = null;
let currentKit = null;

function loadImg(src) {
  return new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = src; });
}

const DEFAULT_PIVOT = { hammer: [230, 560], sponge: [384, 384] };
// 스프라이트 가장자리에서 잘려 나가는 부분(맨손의 팔뚝)을 부드럽게 사라지게 한다: 위·오른쪽 가장자리에서 비율만큼
const FADE_EDGE = { hand: { top: 0.17, right: 0.17 } };
function fadeEdges(img, f) {
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0);
  g.globalCompositeOperation = 'destination-in';
  if (f.top) { const gr = g.createLinearGradient(0, 0, 0, h * f.top); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(0,0,0,1)'); g.fillStyle = gr; g.fillRect(0, 0, w, h); }
  if (f.right) { const gr = g.createLinearGradient(w, 0, w * (1 - f.right), 0); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(0,0,0,1)'); g.fillStyle = gr; g.fillRect(0, 0, w, h); }
  return c;
}

// 도구 그림(약 3.7MB)·효과음 샘플은 발굴 화면에서만 쓴다 → 홈 첫 화면에서는 받지 않는다.
// 키트 카드에 손이 닿는 순간(누르기 시작·마우스 올림) 미리 받기 시작하고, 진입할 때 끝나기를 기다린다.
let assetsReady = null;
function ensureDigAssets() {
  if (!assetsReady) assetsReady = loadSprites().then(() => { buildToolbar(); });
  loadSamplesOnce();
  return assetsReady;
}

// 도구 스프라이트 매니페스트(약 2KB): 상점·구매 창도 '그림이 있는 도구인지' 알아야 해서 한 번만 받아 같이 쓴다
let toolMf, toolMfP = null;
function getToolManifest() {
  if (!toolMfP) toolMfP = fetch('assets/tools/manifest.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null).then((m) => { toolMf = m; return m; });
  return toolMfP;
}
/** 그림이 바뀌면(=pivot·bbox 가 바뀌면) 브라우저가 예전 그림을 붙잡지 않게 주소에 붙이는 표시 */
const toolVer = (m) => (m && (m.pivot || m.bbox) ? `?v=${[...(m.pivot || []), ...(m.bbox || [])].join('-')}` : '');
/** 도구 그림 주소 (상점 칸·구매 창): 불러온 스프라이트 → 매니페스트 파일 → 그림이 아직 없으면 tools.js fallbackSprite */
function toolArt(id) {
  const sp = sprites[id];
  if (sp && sp.real) return sp.src || sp.img.src;
  const mt = toolMf && toolMf.tools, tl = TOOLS[id];
  if (mt && mt[id]) return `assets/tools/${mt[id].file}${toolVer(mt[id])}`;
  if (tl && tl.fallbackSprite && (!mt || !mt[id])) return toolArt(tl.fallbackSprite);
  return `assets/tools/${id}.webp`;
}

async function loadSprites() {
  const manifest = await getToolManifest();
  const mt = (manifest && manifest.tools) || {};
  // 도구 ID + 뒤집은 그림(dualpick_brush) + 매니페스트에 새로 생긴 ID 를 모두 불러온다
  // 툴바에 있는 도구(+ 뒤집은 그림, 대체 그림)만 받는다. 툴바에서 뺀 도구(hand·wetbrush) 그림은 요청하지 않는다
  const ids = [...new Set([...SPRITE_IDS, ...SPRITE_IDS.map((id) => TOOLS[id] && TOOLS[id].fallbackSprite).filter(Boolean)])];
  await Promise.all(ids.map(async (id) => {
    const m = mt[id];
    // 매니페스트가 있는데 그 도구가 없으면 아직 렌더 전 → 404 를 내지 않게 바로 대체 그림
    const img = m ? await loadImg(`assets/tools/${m.file}${toolVer(m)}`) : manifest ? null : await loadImg(`assets/tools/${id}.png`);
    let sp;
    if (img) sp = { img: FADE_EDGE[id] ? fadeEdges(img, FADE_EDGE[id]) : img, src: img.src, pivot: (m && m.pivot) || DEFAULT_PIVOT[id] || [154, 614], size: (manifest && manifest.size) || img.naturalWidth, far: m && (m.far || (m.bbox ? [m.bbox[2] - 18, m.bbox[1] + 18] : undefined)), led: m && m.led, nozzleDir: m && m.nozzleDir, real: true };   // nozzleDir: 분무기 노즐이 향하는 화면 방향 (3D 아트부 매니페스트)
    else sp = placeholderTool(id);
    sp.shadow = makeShadow(sp.img);
    sprites[id] = sp;
  }));
  // 그림이 아직 없는 도구는 정해 둔 다른 도구 그림을 임시로 쓴다 (tools.js fallbackSprite)
  for (const tl of Object.values(TOOLS)) {
    if (tl.fallbackSprite && sprites[tl.id] && !sprites[tl.id].real && sprites[tl.fallbackSprite]) sprites[tl.id] = sprites[tl.fallbackSprite];
  }
}

// 유물만 꽉 차게 잘라낸 썸네일(<name>_thumb.png)이 있으면 그것을, 없으면 전체 프레임 렌더를 쓴다
function setThumb(img, kit) {
  // 차례대로: _thumb.webp → _thumb.png → _color.webp → _color.png (못 읽으면 다음 것)
  const full = kitThumb(kit), list = [full.replace(/_color\.webp$/, '_thumb.webp'), full.replace(/_color\.webp$/, '_thumb.png'), full, full.replace(/\.webp$/, '.png')];
  let k = 0;
  img.onerror = () => { k++; if (k < list.length) img.src = list[k]; else img.onerror = null; };
  img.src = list[0];
}

// 홈 카드 전용: 가벼운 카드 그림(assets/kits/cards/<키트ID>.webp)을 먼저 쓰고, 없을 때만 기존 썸네일로
function setCardThumb(img, kit) {
  img.onerror = () => { setThumb(img, kit); };
  img.src = `assets/kits/cards/${kit.id}.webp`;
}

function toolIcon(id) {
  const sp = sprites[id] || sprites[id.replace(/_brush$/, '')];
  if (sp && sp.real) return sp.src || sp.img.src;
  return sp ? sp.img.toDataURL() : '';
}

// ───────── 홈 ─────────
function buildHome() {
  const grid = $('#kit-grid'), tpl = $('#tpl-kit-card');
  if (!grid || !tpl) return;
  grid.textContent = '';
  for (const id of [...KIT_ORDER, ...KIT_SOON]) {
    const kit = KITS[id], rec = save.found[id];
    const node = tpl.content.firstElementChild.cloneNode(true);
    applyI18n(node);
    node.dataset.kit = id; node.dataset.theme = kit.theme || ''; node.dataset.level = kit.difficulty <= 2 ? 'easy' : kit.difficulty === 3 ? 'normal' : 'hard';   // 홈 난이도 탭(사용자 지시 2026-12-03): 쉬움 = 난이도 점 1~2개, 보통 = 3개, 어려움 = 4개 이상
    node.dataset.stars = rec ? rec.stars : 0;
    const th = $('[data-slot=thumb]', node);
    if (th) { setCardThumb(th, kit); th.draggable = false; }
    if (!node.dataset.sfx) node.dataset.sfx = 'open';   // 누르는 소리는 문서 위임 리스너(wireSfx)가 낸다
    // 가진 키트는 발굴, 잠긴 키트는 상자 뒷면(구매 화면)
    node.addEventListener('click', () => { if (kit.soon) { audioProxy.ui('locked'); return; } if (shop.owns(id)) startKit(id); else openKit(id); });   // 준비 중 카드는 열리지 않는다
    node.addEventListener('pointerdown', ensureDigAssets, { once: true, passive: true });
    node.addEventListener('pointerenter', ensureDigAssets, { once: true, passive: true });
    grid.appendChild(node);
  }
  // 자리 카드(예정 키트): 묶은 천 그림 + 제목 + '준비 중'. 누를 수 없다
  for (const ph of KIT_PLACEHOLDERS) {
    const node = tpl.content.firstElementChild.cloneNode(true);
    applyI18n(node);
    node.dataset.placeholder = ph.id; node.dataset.level = ph.level; node.dataset.theme = '';
    node.dataset.state = 'locked'; node.dataset.soon = 'true'; node.dataset.sfx = 'none'; node.dataset.stars = 0;
    const th = $('[data-slot=thumb]', node);
    if (th) { th.src = 'assets/ui/frames/card-soon.webp'; th.alt = ''; th.draggable = false; }
    node.addEventListener('click', () => { audioProxy.ui('locked'); });
    grid.appendChild(node);
  }
  labelHome();
}
/** 키트 카드의 글자를 지금 언어로 채운다 (언어가 바뀌면 카드를 다시 만들지 않고 글자만 바꾼다) */
function labelHome() {
  document.querySelectorAll('#kit-grid [data-placeholder]').forEach((node) => {
    const set = (slot, text) => { const el = $(`[data-slot=${slot}]`, node); if (el) el.textContent = text; };
    set('name', t(`kit.soon.${node.dataset.placeholder}`)); set('desc', ''); set('difficulty', ''); set('badge', '');
    const pr = $('[data-slot=price]', node);
    if (pr) { pr.hidden = false; pr.textContent = t('ui.price.soon'); pr.removeAttribute('data-currency'); pr.dataset.priceKind = 'soon'; }
  });
  document.querySelectorAll('#kit-grid [data-kit]').forEach((node) => {
    const kit = KITS[node.dataset.kit]; if (!kit) return;
    const rec = save.found[kit.id];
    const set = (slot, text) => { const el = $(`[data-slot=${slot}]`, node); if (el) el.textContent = text; };
    // 상태: 가진 키트는 new|found, 잠긴 키트는 locked (CONTRACTS 9절)
    const st = shop.state(kit.id);
    node.dataset.state = kit.soon ? 'locked' : st === 'owned' ? (rec ? 'found' : 'new') : st;
    if (kit.soon) { node.dataset.soon = 'true'; node.dataset.sfx = 'none'; }
    const pr = $('[data-slot=price]', node);
    if (pr) {
      // 아래 띠 = 가격 자리: 무료 키트 "무료 체험", 잠긴 키트 엽전·원화 가격, 연 키트 "보유". data-price-kind = free|won|coin|owned
      pr.hidden = false; pr.removeAttribute('title');
      if (kit.soon) { pr.textContent = t('ui.price.soon'); pr.removeAttribute('data-currency'); pr.dataset.priceKind = 'soon'; }
      else if (!kit.sku) { pr.textContent = t('ui.price.free'); pr.removeAttribute('data-currency'); pr.dataset.priceKind = 'free'; }
      else if (st === 'owned') { pr.textContent = t('ui.price.owned'); pr.removeAttribute('data-currency'); pr.dataset.priceKind = 'owned'; }
      else if (kit.coinPrice) { pr.textContent = String(kit.coinPrice); pr.dataset.currency = 'coin'; pr.dataset.priceKind = 'coin'; pr.title = priceText(kit); }
      else { pr.textContent = priceText(kit); pr.removeAttribute('data-currency'); pr.dataset.priceKind = 'won'; }
    }
    const th = $('[data-slot=thumb]', node); if (th) th.alt = rec ? kit.artName : t('msg.thumb.unknown');
    set('name', kit.name); set('desc', kit.soon ? t('msg.kit.soon') : kit.desc);
    set('difficulty', t('msg.difficulty', { dots: '●'.repeat(kit.difficulty) }));
    const df = $('[data-slot=difficulty]', node); if (df) df.dataset.level = String(kit.difficulty);
    set('badge', rec ? t('msg.badge.found') : '');
  });
}

// ───────── 도구 가방 (판 시작 전 고르기, 2026-12-02 사용자 결정 · docs/planning/tool_loadout.md) ─────────
// 키트에 들어가면 발굴 화면 그대로 툴바가 '고르기 상태'(#toolbar[data-mode=pick]). 칸 수 = store.loadoutSlots() (붓은 칸 밖, 늘 포함).
// [시작] → 고른 도구(+붓)만 툴바에 남고 발굴 시작. 판 중 '도구 바꾸기' = 엽전 20 (막혔을 때 무료). 재시작은 무료로 고르기 상태.
// phase: 'pick' 고르는 중 | 'dig' 고른 도구로 파는 중 | 'off' 가방 없음(개발용 dev.html·?loadout=all — 모든 도구)
const bag = { phase: 'off', picked: [], prev: null, kit: null, repick: false, rec: [], free: false, msgT: 0, timer: 0 };
const BAG_OFF = (() => { try { const q = new URLSearchParams(location.search).get('loadout'); return q === 'all' || (/dev\.html$/.test(location.pathname) && q !== 'pick'); } catch { return false; } })();
/** 지금 툴바에 놓일 도구 */
function barTools() {
  if (bag.phase !== 'dig') return TOOL_ORDER;
  return TOOL_ORDER.filter((id) => bag.picked.includes(id) || shop.LOADOUT_FIXED.includes(id));
}
/** 가방(+붓) — 엔진의 추천 문구가 가방 밖 도구를 '다음 판에 챙겨 보세요'로 바꾸는 데 쓴다. 가방이 없으면 null */
function bagIds() { return bag.phase === 'off' ? null : [...bag.picked, ...shop.LOADOUT_FIXED]; }
function kitMats(kit) { return kit.mats.map((m) => ({ ...MATERIALS[m.id], ...m })); }
/** 그 키트 첫 판에 미리 골라 둘 조합: 물성마다 유물 근처(안전) → 먼 곳(효율) 추천 도구의 합집합. 붓·프리미엄 제외, 칸 수까지 */
function recommendLoadout(kit) {
  const out = [], mats = kitMats(kit);
  for (const near of [true, false]) for (const m of mats) {
    const r = recommendTools({ mat: m, wet: 0, nearArt: near, owns: () => false, n: 2 });
    // 적시면 확 잘 드는 마른 물성(석고 등, 허들 2026-12-03): 적시기 도구(분무기)를 그 도구 바로 뒤에 — 3칸 안에 들게
    r.list.forEach((x, k) => { if (!out.includes(x.id) && !shop.LOADOUT_FIXED.includes(x.id)) out.push(x.id); if (k === 0 && r.soak && !out.includes(r.soak)) out.push(r.soak); });
  }
  return out.slice(0, shop.loadoutSlots());
}
/** 고른 도구(+붓)로 하나도 '들음'(효율 0.3 이상)이 안 되는 키트 물성. 없으면 null */
function bagMissing(kit, ids) {
  for (const m of kitMats(kit)) if (!ids.some((id) => TOOLS[id] && Math.max(bestUse(TOOLS[id], m, 0).eff, bestUse(TOOLS[id], m, 1).eff) >= REC_MIN)) return m;
  return null;
}
function bagEls() {
  const stage = $('#stage'), wrap = $('.stage-wrap');
  let bar = $('#loadout-bar');
  if (!bar && stage) {
    // 안내 줄: 상단 TIP 자리(#stage .toast, 표준 TIP 모양). 제목 + 고른 수 + (경고) + (잠깐 뜨는 도구 설명·가방 칸 안내)
    bar = document.createElement('div'); bar.id = 'loadout-bar'; bar.className = 'toast loadout-bar'; bar.dataset.kind = 'tip'; bar.setAttribute('role', 'status'); bar.setAttribute('aria-live', 'polite');
    bar.innerHTML = '<span class="loadout-bar__main"><span data-slot="title"></span> <b class="loadout-bar__count" data-slot="count"></b></span><span class="loadout-bar__warn" data-slot="warn" hidden></span><span class="loadout-bar__msg" data-slot="msg" hidden></span>';
    bar.addEventListener('click', () => { if (bar.dataset.link === 'slot') { unlockAudio(); audioProxy.ui('open'); openSlotOffer(); } });
    stage.appendChild(bar);
  }
  let start = $('#btn-loadout-start');
  if (!start && wrap) {
    start = document.createElement('button'); start.type = 'button'; start.id = 'btn-loadout-start'; start.className = 'finish-btn loadout-start'; start.dataset.sfx = 'confirm'; start.hidden = true;
    start.innerHTML = '<span data-slot="label"></span>';
    start.addEventListener('click', startBag);
    wrap.appendChild(start);
  }
  let change = $('#btn-loadout-change');
  if (!change && wrap) {
    change = document.createElement('button'); change.type = 'button'; change.id = 'btn-loadout-change'; change.className = 'loadout-change'; change.dataset.sfx = 'open'; change.hidden = true;
    change.addEventListener('click', changeBag);
    wrap.appendChild(change);
  }
  // 보유 엽전: '도구 바꾸기(엽전 n)' 옆에서 내 엽전 수를 볼 수 있어야 한다 (사용자 지적 2026-12-02)
  let purse = $('#dig-coins');
  if (!purse && wrap) {
    purse = document.createElement('button'); purse.type = 'button'; purse.id = 'dig-coins'; purse.className = 'dig-coins'; purse.hidden = true; purse.dataset.sfx = 'open';
    // 누르면 홈과 같은 엽전 설명 창(#modal-coins) — 홈의 엽전 버튼이 여는 동작을 그대로 쓴다 (사용자 지시 2026-12-02)
    purse.addEventListener('click', () => { if (session) session._cancelDig(); const home = $('#hud-coins'); if (home) home.click(); });
    purse.innerHTML = '<img src="assets/ui/icons/coin.webp" alt="" draggable="false"><span data-slot="n"></span>';
    // 가로 화면: 보존 게이지 오른쪽. 세로 화면: 게이지가 두 줄로 쌓여 자리가 없으니 오른쪽 아이콘 묶음 맨 앞 (물음표 왼쪽)
    const placePurse = () => {
      const portrait = window.matchMedia('(orientation: portrait)').matches;
      const host = portrait ? $('#hud .hud__actions') : $('#hud .hud__meters');
      if (!host) { if (!purse.parentElement) wrap.appendChild(purse); return; }
      if (portrait) { if (host.firstChild !== purse) host.insertBefore(purse, host.firstChild); }
      else if (host.lastElementChild !== purse) host.appendChild(purse);
    };
    placePurse();
    try { window.matchMedia('(orientation: portrait)').addEventListener('change', placePurse); } catch { window.addEventListener('resize', placePurse); }
  }
  return { bar, start, change };
}
/** 툴바 칸 표시·안내 줄·버튼을 지금 상태로 */
function syncBag() {
  const { bar, start, change } = bagEls();
  const pick = bag.phase === 'pick', n = shop.loadoutSlots();
  document.body.dataset.phase = pick ? 'pick' : 'dig';
  const tb = $('#toolbar'); if (tb) tb.dataset.mode = pick ? 'pick' : 'dig';
  document.querySelectorAll('#toolbar [data-tool]').forEach((b) => {
    const id = b.dataset.tool;
    if (!pick) { b.removeAttribute('data-picked'); b.removeAttribute('data-rec'); return; }
    b.dataset.picked = shop.LOADOUT_FIXED.includes(id) ? 'fixed' : bag.picked.includes(id) ? 'true' : 'false';
    if (b.getAttribute('aria-pressed') === 'true') b.setAttribute('aria-pressed', 'false');
    if (bag.rec.includes(id)) b.dataset.rec = 'true'; else b.removeAttribute('data-rec');   // 추천 칸: 은은한 표시만 (data-recommend 의 맥동 테는 고른 칸 테와 겹쳐 따로 둔다)
  });
  if (bar) {
    bar.hidden = !pick;
    bar.style.opacity = pick ? '1' : '0';
    const set = (k, v) => { const el = $(`[data-slot=${k}]`, bar); if (el && el.textContent !== v) el.textContent = v; return el; };
    set('title', t('ui.loadout.title', { n }));
    const cnt = set('count', t('ui.loadout.count', { k: bag.picked.length, n }));
    if (cnt) cnt.dataset.full = String(bag.picked.length >= n);
    const miss = pick && currentKit ? bagMissing(currentKit, bagIds() || []) : null;
    const w = set('warn', miss ? t('msg.loadout.missing', { mat: miss.label || t('mat.' + (miss.effCol === 'gravel' ? 'gravel' : miss.id)) }) : ''); if (w) w.hidden = !miss;
  }
  if (start) {
    start.hidden = !pick;
    const lb = $('[data-slot=label]', start); if (lb) lb.textContent = t(bag.repick ? 'ui.loadout.resume' : 'ui.loadout.start');
    // 칸을 다 채워야 시작할 수 있다 (사용자 지시 2026-12-02). 덜 고른 채 누르면 '도구를 k개 더 고르세요' 안내가 뜨도록
    // disabled 속성 대신 aria-disabled 를 쓴다(disabled 버튼은 클릭이 오지 않는다)
    // 시작 조건 둘: 칸을 다 채웠고, 키트의 모든 물성을 팔 도구가 있다 (사용자 지시 2026-12-02 — 시작한 판은 항상 끝까지 깰 수 있다)
    { const why = bagBlock(); start.disabled = false; start.setAttribute('aria-disabled', String(!!why)); start.dataset.lack = String(bagLack()); if (why) start.dataset.denyText = why; else delete start.dataset.denyText; }
  }
  if (change) {
    change.hidden = bag.phase !== 'dig' || !session || session.done;
    // 글자: "도구 교체" + [엽전 그림] 20 (막혔으면 "무료"). UI/UX부 2026-12-02 — 모양은 css/dig.css .loadout-change
    { const lbl = t('ui.loadout.change'), tail = bag.free ? t('ui.loadout.free') : String(shop.RESELECT_COST), key = lbl + '|' + tail;
      if (change.dataset.k !== key) {
        change.dataset.k = key; change.classList.add('finish-btn');   // [시작]과 같은 판(사용자 지시 2026-12-02)
        change.innerHTML = '<span class="loadout-change__label"></span>' + (bag.free ? '' : '<img class="loadout-change__coin" src="assets/ui/icons/coin.webp" alt="" draggable="false">') + '<span class="loadout-change__cost"></span>';
        change.firstElementChild.textContent = lbl; change.lastElementChild.textContent = tail;
      }
      change.setAttribute('aria-label', bag.free ? t('ui.loadout.changeFree') : t('ui.loadout.changeCost', { n: shop.RESELECT_COST })); }
    change.dataset.free = String(bag.free);
    { const purse = $('#dig-coins'); if (purse) { purse.hidden = document.body.dataset.screen !== 'dig' && !session; const n = $('[data-slot=n]', purse); if (n) n.textContent = String(shop.coins()); purse.setAttribute('aria-label', t('ui.coins.have', { n: shop.coins() })); } }
    const short = bag.free ? 0 : shop.RESELECT_COST - shop.coins();
    if (short > 0) change.dataset.denyText = t('msg.store.need', { n: won(short) }); else delete change.dataset.denyText;
  }
}
/** 안내 줄에 잠깐 다른 글 (도구 설명, 꽉 참, 고르는 중 판을 눌렀을 때). link='slot' 이면 누르면 가방 칸 구매 창 */
function bagMsg(text, link = null, ms = 2400) {
  const { bar } = bagEls(); if (!bar) return;
  const m = $('[data-slot=msg]', bar), main = $('.loadout-bar__main', bar);
  if (!m) return;
  m.textContent = text; m.hidden = false; if (main) main.hidden = true;
  if (link) bar.dataset.link = link; else delete bar.dataset.link;
  clearTimeout(bag.msgT);
  bag.msgT = setTimeout(() => { m.hidden = true; if (main) main.hidden = false; delete bar.dataset.link; }, ms);
}
/** 고르기 상태에서 칸을 눌렀다: 고르기/빼기. 꽉 찼으면 흔들림 + 가방 칸 안내 한 줄 */
function pickTool(id, node) {
  const tl = TOOLS[id];
  if (shop.LOADOUT_FIXED.includes(id)) { bagMsg(t('ui.loadout.fixed')); return; }
  const k = bag.picked.indexOf(id);
  if (k >= 0) bag.picked.splice(k, 1);
  else if (bag.picked.length >= shop.loadoutSlots()) {
    node.removeAttribute('data-deny'); void node.offsetWidth; node.dataset.deny = 'true';
    const cnt = $('#loadout-bar [data-slot=count]'); if (cnt) { cnt.removeAttribute('data-deny'); void cnt.offsetWidth; cnt.dataset.deny = 'true'; }
    setTimeout(() => { node.removeAttribute('data-deny'); if (cnt) cnt.removeAttribute('data-deny'); }, 450);
    bag.want = id;   // 칸을 사면 이 도구를 바로 넣는다
    bagMsg(t(slotNextOffer() ? 'msg.loadout.full' : 'msg.loadout.max'), slotNextOffer() ? 'slot' : null, 3200);   // 가방 칸을 다 열었으면 살 것이 없으니 빼고 고르라고
    if (slotNextOffer()) openSlotOffer();   // 꽉 찬 상태에서 다른 도구를 누르면 가방 칸 구매 창을 바로 연다 (사용자 지시 2026-12-02)
    return;
  } else bag.picked.push(id);
  syncBag();
  bagMsg(t('tool.title', { name: tl.name, hint: tl.effect }));   // 이름과 쓰임새를 TIP 자리에 잠깐
}
/** 키트에 들어갈 때·재시작할 때·판 중 다시 고르기: 고르기 상태로 */
function enterPick(kit, repick = false) {
  if (BAG_OFF) { bag.phase = 'off'; bag.picked = []; buildToolbar(); syncBag(); return; }
  bag.kit = kit.id; bag.repick = repick;
  const n = shop.loadoutSlots(), ok = (id) => TOOLS[id] && TOOL_ORDER.includes(id) && shop.ownsTool(id) && !shop.LOADOUT_FIXED.includes(id);
  bag.rec = recommendLoadout(kit);
  if (!repick) {
    const last = save.loadout && Array.isArray(save.loadout[kit.id]) ? save.loadout[kit.id] : null;
    bag.picked = (last || bag.rec).filter(ok).slice(0, n);   // 첫 판은 추천 조합, 그 뒤는 그 키트의 마지막 선택
  }
  bag.prev = [...bag.picked];
  bag.phase = 'pick';
  if (session) session.setPhase('pick');
  buildToolbar();
  if (!save.loadoutIntro) { save.loadoutIntro = true; store(); bagMsg(t('msg.loadout.first', { n }), null, 4200); }
}
/** [시작]/[계속] */
function bagLack() {
  const n = shop.loadoutSlots();
  const can = TOOL_ORDER.filter((id) => TOOLS[id] && shop.ownsTool(id) && !shop.LOADOUT_FIXED.includes(id)).length;   // 가진 도구가 칸보다 적으면 그만큼만
  return Math.max(0, Math.min(n, can) - bag.picked.length);
}
/** 지금 고른 것으로 시작할 수 없는 이유(문구). 시작할 수 있으면 null */
function bagBlock() {
  const lack = bagLack();
  if (lack > 0) return t('msg.loadout.lack', { k: lack });
  const miss = currentKit ? bagMissing(currentKit, bagIds() || []) : null;
  if (miss) return t('msg.loadout.need', { mat: miss.label || t('mat.' + (miss.effCol === 'gravel' ? 'gravel' : miss.id)) });
  return null;
}
function startBag() {
  if (bag.phase !== 'pick') return;
  { const why = bagBlock(); if (why) { denyAt($('#btn-loadout-start'), why); return; } }
  if (!bag.picked.length) return;
  const wasRepick = bag.repick;
  const changed = wasRepick && (bag.picked.length !== bag.prev.length || bag.picked.some((id) => !bag.prev.includes(id)));
  if (changed && !bag.free) {
    if (!shop.spend(shop.RESELECT_COST)) { denyAt($('#btn-loadout-start'), t('msg.store.need', { n: won(shop.RESELECT_COST - shop.coins()) })); return; }
  }
  save.loadout = save.loadout || {};
  save.loadout[bag.kit] = [...bag.picked];
  bag.phase = 'dig'; bag.repick = false;
  if (session) session.setPhase('dig');
  buildToolbar();
  // 첫 시작은 첫 번째 고른 도구를 쥔다. 판 중 다시 고르기 뒤에는 쥐고 있던 도구가 가방에 남았으면 그대로
  selectTool(wasRepick && bag.picked.includes(save.tool) ? save.tool : bag.picked[0], false);
  bagStuckTick();
}
/** 판 중 '도구 바꾸기': 막혔으면 무료, 아니면 엽전 20 (모자라면 버튼 위에 이유, 열지 않는다). 돈은 고른 것이 바뀐 채 [계속]을 누를 때 낸다 */
function changeBag() {
  if (bag.phase !== 'dig' || !session || !currentKit) return;
  bagStuckTick();
  if (!bag.free && shop.coins() < shop.RESELECT_COST) { denyAt($('#btn-loadout-change'), t('msg.store.need', { n: won(shop.RESELECT_COST - shop.coins()) })); return; }
  enterPick(currentKit, true);
}
/** 막힘 판정 (1초마다): 남은 물성 가운데 가방(+붓)으로 하나도 안 듣는 것이 있으면 다시 고르기 무료 */
function bagStuckTick() {
  if (bag.phase !== 'dig' || !session || session.done) { bag.free = false; syncBag(); return; }
  const was = bag.free;
  try { bag.free = !!session.loadoutStuck(bagIds()); } catch { bag.free = false; }
  if (bag.free && !was) session.hint('stuck', t('msg.loadout.stuck'), 20);
  syncBag();
}
setInterval(() => { if (bag.phase === 'dig' && session && document.body.dataset.screen === 'dig') bagStuckTick(); }, 1000);

// ───────── 발굴 ─────────
// 키보드: 1 = 지금 도구의 왼쪽(이전) 도구, 2 = 오른쪽(다음) 도구. 잠긴 도구는 건너뛰고, 양 끝에서는 멈춘다.
function neighborTool(dir) {
  if (bag.phase === 'pick') return null;
  const list = barTools();   // 도구 가방: 고른 도구(+붓) 안에서만
  for (let k = list.indexOf(save.tool) + dir; k >= 0 && k < list.length; k += dir) if (shop.ownsTool(list[k])) return list[k];
  return null;
}
/** [data-slot=key]: 선택 도구의 왼쪽 칸에 "1", 오른쪽 칸에 "2", 나머지는 비우고 hidden (보일지 말지는 UI CSS 가 정한다) */
function syncToolKeys() {
  const left = neighborTool(-1), right = neighborTool(1);
  document.querySelectorAll('#toolbar [data-tool]').forEach((b) => {
    const ky = $('[data-slot=key]', b); if (!ky) return;
    const ch = b.dataset.tool === left ? '1' : b.dataset.tool === right ? '2' : '';
    if (ky.textContent !== ch) ky.textContent = ch;
    ky.hidden = !ch;
  });
}
function buildToolbar() {
  const bar = $('#toolbar'), tpl = $('#tpl-tool');
  if (!bar || !tpl) return;
  bar.textContent = '';
  bar.dataset.mode = bag.phase === 'pick' ? 'pick' : 'dig';   // 도구 가방: pick = 모든 도구를 눌러 고르는 상태
  for (const id of barTools()) {
    const node = tpl.content.firstElementChild.cloneNode(true);
    applyI18n(node);
    node.dataset.tool = id; node.dataset.group = TOOL_GROUP[id] || '';
    if (!node.dataset.sfx) node.dataset.sfx = 'select';
    const ic = $('[data-slot=icon]', node); if (ic) { ic.src = toolIcon(id); ic.alt = ''; ic.draggable = false; }
    if (id === 'dualpick') node.dataset.end = save.dualEnd === 'brush' ? 'brush' : 'pick';
    node.addEventListener('click', () => {
      // 잠긴 프리미엄 도구: 고르지 않고 바로 구매 팝업 (CONTRACTS 9-3)
      if (!shop.ownsTool(id)) { openTool(id); return; }
      if (bag.phase === 'pick') { pickTool(id, node); return; }   // 도구 가방 고르기
      // 이미 고른 양끝 도구를 한 번 더 누르면 뒤집는다
      if (id === 'dualpick' && save.tool === 'dualpick' && session) { flipDual(false); return; }
      selectTool(id, false);
    });
    bar.appendChild(node);
  }
  labelToolbar();
  syncDualButton();
  syncToolLocks();
  syncBag();
}

/** 미소유 프리미엄 도구 칸에 data-state="locked" (소유하면 속성 없음). 도움말 목록에도 같은 표시 */
function syncToolLocks() {
  document.querySelectorAll('#toolbar [data-tool], #help-tools [data-tool]').forEach((b) => {
    const id = b.dataset.tool, tl = TOOLS[id]; if (!tl) return;
    const locked = !shop.ownsTool(id);
    if (locked) b.dataset.state = 'locked'; else if (b.dataset.state === 'locked') b.removeAttribute('data-state');
    if (tl.premium) { b.dataset.premium = 'true'; if (b.closest('#toolbar')) b.dataset.sfx = locked ? 'open' : 'select'; }
    if (locked && b.getAttribute('aria-pressed') === 'true') b.setAttribute('aria-pressed', 'false');
  });
  // 고른 도구가 잠겨 있으면(저장 초기화 등) 기본 도구로
  if (bag.phase !== 'pick' && !shop.ownsTool(save.tool) && document.querySelector('#toolbar [data-tool]')) selectTool('chisel', false);
  syncToolKeys();
}

// 말풍선(#tool-hint)은 UI 스크립트가 title 을 ' — ' 에서 잘라 "이름 / 한 줄"로 쓴다 → 뒤쪽에 효과 문구를 넣는다
const toolTitle = (tl) => t('tool.title', { name: tl.name, hint: tl.effect });
/** 툴바 버튼의 이름·title·aria-label 을 지금 언어로 채운다 (언어가 바뀌면 다시 부른다) */
function labelToolbar() {
  document.querySelectorAll('#toolbar [data-tool]').forEach((b) => {
    const tl = TOOLS[b.dataset.tool]; if (!tl) return;
    b.title = toolTitle(tl);
    b.dataset.effect = tl.effect;
    b.setAttribute('aria-label', tl.name);
    const nm = $('[data-slot=name]', b); if (nm) nm.textContent = tl.name;
  });
}

/** 양끝 도구 버튼의 data-end·아이콘·이름을 지금 끝에 맞춘다 */
function syncDualButton() {
  const end = save.dualEnd === 'brush' ? 'brush' : 'pick';
  const tl = toolFor('dualpick', end);
  document.querySelectorAll('#toolbar [data-tool="dualpick"]').forEach((b) => {
    b.dataset.end = end;
    b.title = toolTitle(tl); b.dataset.effect = tl.effect;
    const ic = $('[data-slot=icon]', b); if (ic) ic.src = toolIcon(end === 'brush' ? 'dualpick_brush' : 'dualpick');
    // 선택 상태를 다시 알려 UI 쪽이 바뀐 title(이름·사용법)을 다시 읽게 한다
    if (b.getAttribute('aria-pressed') === 'true') { b.setAttribute('aria-pressed', 'false'); b.setAttribute('aria-pressed', 'true'); }
  });
}

function flipDual(sound = true) {
  save.dualEnd = save.dualEnd === 'brush' ? 'pick' : 'brush'; store();
  if (session) session.setTool('dualpick', save.dualEnd);
  syncDualButton();
  if (sound) { unlockAudio(); audioProxy.ui('select'); }
  if (session) session.hint('flip', t(save.dualEnd === 'brush' ? 'msg.flip.brush' : 'msg.flip.pick'), 0);
}

function selectTool(id, sound) {
  if (bag.phase === 'pick') return;   // 도구 가방을 고르는 중에는 쥐지 않는다
  // 잠긴 도구·가방에 없는 도구는 어떤 경로로도 선택되지 않는다 (지금 쥔 것 → 툴바 첫 도구 순으로 대신)
  const avail = barTools().filter((x) => shop.ownsTool(x));
  if (!TOOLS[id] || !avail.includes(id)) id = avail.includes(save.tool) ? save.tool : avail.includes('chisel') ? 'chisel' : avail[0];
  if (!id) return;
  save.tool = id; store();
  document.querySelectorAll('#toolbar [data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === id)));
  syncToolKeys();
  if (session) session.setTool(id, save.dualEnd);
  if (sound) { unlockAudio(); audioProxy.ui('select'); }
  const sel = document.querySelector(`#toolbar [data-tool="${id}"]`);
  if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
}

// 상성 안내가 뜰 때 추천 도구 칸에 잠깐 표시: data-recommend="true" (2.6초). 모양은 UI 가 정한다.
let recTimer = 0;
function markRecommend(ids) {
  if (bag.phase === 'pick') return;   // 고르기 상태의 추천 표시(data-recommend)는 syncBag 이 관리한다
  clearTimeout(recTimer);
  document.querySelectorAll('#toolbar [data-recommend]').forEach((b) => b.removeAttribute('data-recommend'));
  let first = null;
  for (const id of ids || []) { const b = document.querySelector(`#toolbar [data-tool="${id}"]`); if (b) { b.dataset.recommend = 'true'; first = first || b; } }
  if (first && first.scrollIntoView) first.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  recTimer = setTimeout(() => document.querySelectorAll('#toolbar [data-recommend]').forEach((b) => b.removeAttribute('data-recommend')), 2600);
}

function setMeter(sel, v) {
  const el = $(sel); if (!el) return;
  el.style.setProperty('--p', v.toFixed(3));
  const pct = $('[data-slot=pct]', el); if (pct) pct.textContent = Math.round(v * 100) + '%';
}

let starting = false;
async function startKit(id) {
  if (starting) return;
  if (!shop.owns(id)) { openKit(id); return; }   // 잠긴 키트는 발굴 대신 구매 화면
  starting = true;
  closeSoundPop();   // QA D-2: 새 판에 열린 소리 판이 따라오지 않게
  try {
    const kit = KITS[id]; currentKit = kit;
    if (session) { session.dispose(); session = null; }
    document.body.dataset.screen = 'dig';
    const name = $('#hud-kit-name'); if (name) name.textContent = kit.name;
    setMeter('#hud-progress', 0); setMeter('#hud-preserve', 1);
    const fin = $('#btn-finish'); if (fin) fin.hidden = true;
    const modal = $('#modal-result'); if (modal) modal.hidden = true;
    for (const id of ['#modal-piece', '#modal-fail']) { const m = $(id); if (m) m.hidden = true; }
    { const hp = $('#hud-preserve'); if (hp) hp.dataset.warn = '0'; }
    // 레이아웃이 잡힌 뒤 크기를 잰다 (탭이 가려져 rAF가 멈춰 있어도 기다리다 멈추지 않게)
    await new Promise((r) => { requestAnimationFrame(r); setTimeout(r, 80); });
    await ensureDigAssets();
    runDmg = []; runGot = new Set();
    session = await DigSession.create({
      stage: $('#stage'), kit, sprites, audio: audioProxy,
      onProgress: (p) => {
        // 도감용: 떼어내기 전까지 유물별 손상 합을 기억한다 (떼어낸 뒤에는 그 유물 칸이 빠져 0 이 된다)
        if (p.damage) for (let i = 0; i < p.damage.length; i++) if (!runGot.has(i)) runDmg[i] = p.damage[i];
        setMeter('#hud-progress', p.clean); setMeter('#hud-preserve', p.preserve);
        const hp = $('#hud-preserve'); if (hp && hp.dataset.warn !== String(p.warn || 0)) hp.dataset.warn = String(p.warn || 0);
        const pc = $('#hud-pieces'); if (pc) { pc.textContent = `${p.found} / ${p.pieces}`; pc.dataset.found = p.found; pc.dataset.total = p.pieces; }
      },
      onCanFinish: (can) => { if (fin) fin.hidden = !can; },
      onComplete: (r) => showResult(kit, r),
      onPiece: (info) => showPiece(kit, info),
      onFail: (info) => showFail(kit, info),
      onRecommend: (ids) => markRecommend(ids),
      ownsTool: (id) => shop.ownsTool(id),
      loadout: () => bagIds(),
      onPickTap: () => bagMsg(t('msg.loadout.locked')),
      onZoomHint: () => { const b = $('#btn-zoom-in'); if (!b) return; b.dataset.recommend = 'true'; setTimeout(() => b.removeAttribute('data-recommend'), 2600); },
      onZoom: (z) => {
        const el = $('#zoom-level'); if (el) el.textContent = Math.round(z * 100) + '%';
        const rs = $('#btn-zoom-reset'); if (rs) rs.disabled = z <= 1.001;
      },
    });
    enterPick(kit);   // 도구 가방 고르기 상태로 시작 (dev.html·?loadout=all 은 건너뛰고 모든 도구)
    ads.warm();       // 광고 스크립트는 첫 발굴 시작 뒤에 처음 불러온다 (ID 가 없거나 광고 제거를 샀으면 아무 일 없음)
    if (bag.phase === 'off') selectTool(save.tool, false);
    audioProxy.setScene(kit.id); musicCall("setContext", "dig");
  } catch (err) {
    console.error(err);
    document.body.dataset.screen = 'home';
    alert(t('msg.err.open', { error: err.message }));
  } finally { starting = false; }
}

const fmtTime = fmtDur;   // "2분 60초"가 나오지 않게 전체 초를 먼저 반올림한다

function showResult(kit, r) {
  r.time = onRunClear(kit.id, r);   // 팝업이 떠 있던 시간을 뺀 플레이 초 + 내 기록 저장 (js/profileui.js)
  mergeDisk();   // 다른 탭에서 먼저 끝낸 기록도 '이미 완료'로 본다
  const prev = save.found[kit.id];
  // 엽전: 첫 완료는 전액, 이미 완료한 키트를 다시 끝내면 감액 (store.rewardFor)
  r.coins = shop.rewardFor(kit.id, r.stars, !!prev); shop.addCoins(r.coins);
  if (!prev || r.stars > prev.stars || (r.stars === prev.stars && r.preserve > prev.preserve)) {
    save.found[kit.id] = { stars: r.stars, time: Math.round(r.time), preserve: +r.preserve.toFixed(3) };
    store();
  }
  { const fin = $('#btn-finish'); if (fin) fin.hidden = true; }   // QA D-28
  const modal = $('#modal-result');
  if (!modal) { goHome(); return; }
  modal.dataset.stars = r.stars;
  const art = $('[data-slot=art]', modal); if (art) setThumb(art, kit);
  lastResult = { kit, r };
  fillResult(); popCoins();
  modal.hidden = false;
  audioProxy.ui('open');
}
// 팝업 글자는 따로 채운다: 언어가 바뀌면 열려 있는 팝업을 다시 채울 수 있게
let lastResult = null, lastPiece = null, lastFail = null;
function fillResult() {
  const modal = $('#modal-result'); if (!modal || !lastResult) return;
  const { kit, r } = lastResult;
  const set = (slot, text) => { const el = $(`[data-slot=${slot}]`, modal); if (el) el.textContent = text; };
  const art = $('[data-slot=art]', modal); if (art) art.alt = kit.artName;
  set('name', kit.artName); set('desc', kit.artDesc);
  set('time', fmtTime(r.time)); set('preserve', Math.round(r.preserve * 100) + '%');
  set('coins-earned', r.coins ? '+' + won(r.coins) : '');
  resultSlotTip(modal);
}
/** 결과 창: 엽전 보상 아래 한 줄 "엽전 n개로 가방 칸을 열 수 있습니다" — 가진 엽전이 다음 엽전 칸 값 이상이고 기회·남은 칸이 있을 때만.
 *  조건이 안 되면 줄을 없앤다(빈 자리 없음). 누르면 가방 칸 창(엽전 보조 버튼 있음). 모양 css/modal.css .result-slot-tip */
function resultSlotTip(modal) {
  const price = shop.nextCoinSlotPrice(), show = price > 0 && shop.coins() >= price;
  let el = $('.result-slot-tip', modal);
  if (!show) { if (el) el.remove(); return; }
  if (!el) {
    const ce = $('[data-slot=coins-earned]', modal), stats = $('.result-stats', modal) || (ce && ce.parentElement); if (!stats) return;   // dev.html 결과 창에는 .result-stats 가 없다
    el = document.createElement('p'); el.className = 'm-note result-slot-tip'; el.setAttribute('role', 'button'); el.tabIndex = 0; el.dataset.sfx = 'open';
    const go = () => openSlot('next');
    el.addEventListener('click', go);
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    stats.after(el);
  }
  el.textContent = t('msg.slot.coinTip', { n: won(price) });
}
function popCoins() {
  const el = $('#modal-result [data-slot=coins-earned]'); if (!el) return;
  el.classList.remove('coins-pop'); void el.offsetWidth; el.classList.add('coins-pop');
  setTimeout(() => el.classList.remove('coins-pop'), 500);
}

// ───────── 떼어내기 · 실패 팝업 ─────────
let pieceLast = false;
let runDmg = [], runGot = new Set();
/** 도감 기록: 떼어낸 유물 하나. 보존도 = 1 − (그 유물 손상 합 / 깨짐 기준). 더 좋은 기록만 남긴다 */
function recordPiece(kitId, i, dmgAtPry) {
  if (!(i >= 0)) return;
  runGot.add(i);
  // 떼어내는 순간 엔진이 잰 손상(info.damage)을 먼저 쓴다. 떼어내기 연출 중 onProgress 가 0 을 넘겨 runDmg 가 덮이던 문제 (QA H-02)
  const d = typeof dmgAtPry === 'number' ? dmgAtPry : (runDmg[i] || 0);
  const keep = Math.max(0, Math.min(1, 1 - d / DMG_LEVELS[2]));
  const box = save.codex[kitId] || (save.codex[kitId] = {}), old = box[i];
  if (!old || keep > (+old.keep || 0)) box[i] = { keep: +keep.toFixed(3) };
  store();
}
/** 도감에서 본 유물 기록. 이 기능 전에 끝낸 키트(완료 기록만 있음)는 모든 유물을 캔 것으로 보고 키트 보존도를 쓴다 */
function codexRec(kitId, i) {
  const r = save.codex[kitId] && save.codex[kitId][i];
  if (r) return r;
  const f = save.found[kitId];
  return f ? { keep: typeof f.preserve === 'number' ? f.preserve : undefined } : null;
}
function showPiece(kit, info) {
  const m = $('#modal-piece');
  recordPiece(kit.id, info.index, info.damage);
  { const cr = save.codex[kit.id] && save.codex[kit.id][info.index]; onRunPiece(kit.id, info.index, cr && typeof cr.keep === 'number' ? cr.keep : 1); }   // 랭킹: 처음 모은 유물 종류 수·그때까지의 시간
  pieceLast = !!info.last;
  if (!m) { closePiece(); return; }
  const art = $('[data-slot=art]', m); if (art) art.src = info.art;
  lastPiece = info;
  fillPiece();
  m.dataset.last = pieceLast ? 'true' : 'false';
  m.hidden = false;
  const ok = $('#btn-piece-ok'); if (ok) { try { ok.focus({ preventScroll: true }); } catch { /* 무시 */ } }
}
function fillPiece() {
  const m = $('#modal-piece'), info = lastPiece; if (!m || !info) return;
  // 이름은 지금 언어로 다시 읽는다 (세션이 살아 있으면)
  const name = session && info.index !== undefined ? session.pieceName(info.index) : info.name;
  const set = (slot, text) => { const el = $(`[data-slot=${slot}]`, m); if (el) el.textContent = text; };
  const art = $('[data-slot=art]', m); if (art) art.alt = name;
  set('name', name); set('count', info.count);
}
let pieceClosing = false;
function closePiece() {
  const m = $('#modal-piece');
  if (pieceClosing) return;   // 광고를 기다리는 중 두 번 닫히지 않게
  if (m) m.hidden = true;
  if (!session) return;
  const s = session, last = pieceLast;
  const go = () => { pieceClosing = false; if (session !== s) return; if (last) s.completeNow(); else s.unlock(); };
  // 광고 (사용자 결정 2026-12-02 "획득 누르고 다음 거 하려 할 때"): 그 판에서 1·2번째로 얻은 유물의 획득 창을 닫고 다음 유물로 넘어갈 때
  // (js/ads.js AD_AFTER_PIECES). 마지막 유물 뒤에는 없다(바로 결과). 광고가 끝날 때까지 판은 잠긴 채(입력·판 시간 정지). 광고 제거·ID 없음·생애 첫 발굴이면 바로
  const nth = s.acquired.filter(Boolean).length;
  if (ads.wantsAfter(nth, !Object.keys(save.found).length, last)) {
    pieceClosing = true;
    // 광고가 실제로 떴다 끝나면 '광고 제거하기' 창 (AD_UPSELL_EVERY). 그 창이 닫힐 때까지 판은 잠긴 채, 소리도 그 뒤에 복구
    ads.showInterstitial('relic-' + nth, { holdResume: true }).then((r) => {
      const done = () => { if (r && r.resume) r.resume(); go(); };
      if (ads.upsellDue(r)) openExtra('noads', { upsell: true, after: done }); else done();
    }, go);
  }
  else go();
}
function showFail(kit, info) {
  // 실패는 저장된 완료 기록을 건드리지 않는다
  const m = $('#modal-fail');
  if (!m) { alert(info.reason); startKit(kit.id); return; }
  const art = $('[data-slot=art]', m); if (art) art.src = info.art;
  lastFail = info;
  fillFail();
  m.hidden = false;
  audioProxy.ui('open');
  const b = $('#btn-fail-retry'); if (b) { try { b.focus({ preventScroll: true }); } catch { /* 무시 */ } }
}
function fillFail() {
  const m = $('#modal-fail'), info = lastFail; if (!m || !info) return;
  const name = session && info.index !== undefined ? session.pieceName(info.index) : info.name;
  const set = (slot, text) => { const el = $(`[data-slot=${slot}]`, m); if (el) el.textContent = text; };
  const art = $('[data-slot=art]', m); if (art) art.alt = name;
  set('name', name); set('reason', info.getReason ? info.getReason() : info.reason);
}

function goHome() {
  if (session) { session.dispose(); session = null; }
  closeSoundPop();   // QA D-2: 홈에 갔다 와도 소리 판이 열린 채 나타나지 않게
  { const fin = $('#btn-finish'); if (fin) fin.hidden = true; }   // QA D-28: 홈으로 가는 동안 빈 판에 '발굴 완료' 버튼이 남지 않게
  const modal = $('#modal-result'); if (modal) modal.hidden = true;
  for (const id of ['#modal-piece', '#modal-fail']) { const m = $(id); if (m) m.hidden = true; }
  document.body.dataset.screen = 'home';
  bag.phase = 'off'; syncBag();
  musicCall("setContext", "home");
  buildHome();
}

// ───────── 상점: 키트 상자 뒷면(#modal-kit) · 엽전 ─────────
const won = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const priceText = (kit) => t('msg.price.krw', { n: won(kit.price || 0) });
let kitModalId = null;
/** 해시태그용 글자: 한글 이름은 공백·기호를 빼고 붙여 쓰고, 영어는 낱말 첫 글자를 대문자로 이어 붙인다 ('#' 는 넣지 않는다) */
function hashTag(name) {
  const s = String(name);
  if (/[가-힣]/.test(s)) return s.replace(/[^0-9A-Za-z가-힣]+/g, '');
  return s.split(/[^0-9A-Za-z]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('');
}
function syncCoins() {
  const el = $('#hud-coins'); if (!el) return;
  const n = $('[data-slot=coins]', el); if (n) n.textContent = won(shop.coins());
  el.dataset.coins = String(shop.coins());
  fillCoins();
}
/** 엽전 설명 팝업(#modal-coins)의 내용: 잔액과 엽전으로 열 수 있는 키트 목록. 열고 닫기는 UI 표시용 스크립트가 한다.
 *  슬롯·템플릿(#tpl-coin-kit)이 없으면 건너뛴다. 팝업이 열릴 때·소유/엽전이 바뀔 때·언어가 바뀔 때 다시 채운다 */
function fillCoins() {
  const m = $('#modal-coins'); if (!m) return;
  m.querySelectorAll('[data-slot=coins-balance]').forEach((el) => { el.textContent = won(shop.coins()); el.dataset.source = 'engine'; });
  const list = $('[data-slot=coins-kits]', m), tpl = $('#tpl-coin-kit');
  if (!list || !tpl || !tpl.content || !tpl.content.firstElementChild) return;
  list.textContent = ''; list.dataset.source = 'engine';
  for (const id of KIT_ORDER) {
    const kit = KITS[id]; if (!kit.coinPrice) continue;
    const node = tpl.content.firstElementChild.cloneNode(true);
    applyI18n(node);
    const st = shop.owns(id) ? 'owned' : 'locked';
    node.dataset.kit = id; node.dataset.state = st;
    const set = (slot, text) => node.querySelectorAll(`[data-slot=${slot}]`).forEach((el) => { el.textContent = text; });
    set('name', kit.name); set('price', won(kit.coinPrice));
    const se = $('[data-slot=state]', node); if (se) { se.dataset.state = st; se.textContent = st === 'owned' ? t('ui.price.owned') : ''; }
    list.appendChild(node);
  }
}
/** 잠긴 키트의 구매 화면(상자 뒷면)을 연다 */
function openKit(id) {
  const m = $('#modal-kit'), kit = KITS[id];
  if (!m || !kit) return;
  kitModalId = id;
  const art = $('[data-slot=art]', m); if (art) setCardThumb(art, kit);
  m.dataset.kit = id;
  fillKit();
  m.hidden = false;
}
function fillKit() {
  const m = $('#modal-kit'), kit = KITS[kitModalId];
  if (!m || !kit) return;
  const set = (slot, text) => { const el = $(`[data-slot=${slot}]`, m); if (el) el.textContent = text; };
  const art = $('[data-slot=art]', m); if (art) art.alt = kit.name;
  set('name', kit.name); set('desc', kit.desc);
  // 구성 유물은 이름을 가리지 않고 공개한다: 같은 이름은 한 번만, 해시태그 글자(붙여쓰기)로. '#' 는 UI CSS 가 붙인다.
  // 원래 이름은 title·aria-label 로 남긴다 (낭독기용)
  const cont = $('[data-slot=contents]', m);
  if (cont) {
    cont.textContent = '';
    for (const n of new Set(kit.pieceNames)) {
      const sp = document.createElement('span');
      sp.textContent = hashTag(n); sp.title = n; sp.setAttribute('aria-label', n);
      cont.appendChild(sp);
    }
  }
  set('difficulty', '●'.repeat(kit.difficulty));
  { const df = $('[data-slot=difficulty]', m); if (df) df.dataset.level = String(kit.difficulty); }
  set('price', priceText(kit));
  set('coin-price', kit.coinPrice ? won(kit.coinPrice) : '');   // 가격 숫자만 (보유 수는 #hud-coins·엽전 창)
  const coinBtn = $('#btn-kit-coin'), trialBtn = $('#btn-kit-trial'), buyBtn = $('#btn-kit-buy');
  if (coinBtn) {
    coinBtn.hidden = !kit.coinPrice;
    const short = kit.coinPrice ? Math.max(0, kit.coinPrice - shop.coins()) : 0;
    // 모자라면 누를 수 없게: aria-disabled (잠긴 소리가 난다) + 이유를 title 로
    // 누르면 버튼 위에 "엽전이 n개 더 필요해요" 가 잠깐 뜨고 버튼이 흔들린다(wireSfx → denyAt). 상시 문구는 두지 않는다
    if (short > 0) { coinBtn.setAttribute('aria-disabled', 'true'); coinBtn.title = t('msg.store.need', { n: won(short) }); coinBtn.dataset.denyText = coinBtn.title; } else { coinBtn.removeAttribute('aria-disabled'); coinBtn.removeAttribute('title'); delete coinBtn.dataset.denyText; }
  }
  if (trialBtn) trialBtn.hidden = true;   // 첫 층 맛보기는 없앴다
  if (buyBtn) { buyBtn.removeAttribute('aria-busy'); buyBtn.disabled = false; }
}
function closeKit() { const m = $('#modal-kit'); if (m) m.hidden = true; kitModalId = null; }
/** 키트가 열렸다: 카드에 자물쇠가 풀리는 연출 훅(data-unlocking, 1.2초)을 건다 */
function onKitUnlocked(id) {
  const m = $('#modal-kit'); if (m) m.hidden = true; kitModalId = null;
  labelHome();
  const card = document.querySelector(`#kit-grid [data-kit="${id}"]`);
  if (card) { card.dataset.unlocking = 'true'; setTimeout(() => card.removeAttribute('data-unlocking'), 1200); }
  markShopUnlock('kit', id);
}
async function buyKit() {
  const id = kitModalId, kit = KITS[id]; if (!kit) return;
  const b = $('#btn-kit-buy'); if (b) { b.setAttribute('aria-busy', 'true'); b.disabled = true; }
  const r = await shop.purchase(kit.sku);
  if (b) { b.removeAttribute('aria-busy'); b.disabled = false; }
  if (r && r.ok) { audioProxy.ui('confirm'); onKitUnlocked(id); }
}
function coinKit() {
  const id = kitModalId; if (!id) return;
  const kit = KITS[id], short = kit && kit.coinPrice ? kit.coinPrice - shop.coins() : 0;
  if (short > 0) { denyAt($('#btn-kit-coin'), t('msg.store.need', { n: won(short) })); return; }   // QA H-03: 눌렀을 때만 이유를 보인다
  if (shop.unlockWithCoins(id)) onKitUnlocked(id); else fillKit();
}
/** 누를 수 없는 이유를 그 버튼 바로 위에 잠깐 보이고 버튼을 살짝 흔든다 (QA H-03). 상시 문구가 아니라 누른 순간에만.
 *  모양: 표준 툴팁의 '효과 없음' 색(--tip-bg-danger) — css/shop.css .deny-tip, 흔들림 [data-deny="true"]. 터치에서도 같다 */
let denyTimer = 0;
function denyAt(btn, text) {
  if (!btn) return;
  const card = btn.closest('.modal__card') || btn.parentElement;
  if (getComputedStyle(card).position === 'static') card.style.position = 'relative';
  let tip = card.querySelector(':scope > .deny-tip');
  if (!tip) { tip = document.createElement('div'); tip.className = 'deny-tip'; tip.setAttribute('role', 'status'); tip.setAttribute('aria-live', 'polite'); card.appendChild(tip); }
  tip.textContent = text;
  const cb = card.getBoundingClientRect(), bb = btn.getBoundingClientRect();
  // 안내가 화면(카드) 밖으로 잘리지 않게 가운데 위치를 카드 폭 안으로 제한한다. 꼬리 위치는 --tail-x 로 넘긴다
  tip.style.left = '0px'; tip.dataset.show = 'true';
  { const half = tip.offsetWidth / 2 + 8, want = bb.left + bb.width / 2 - cb.left;
    const x = Math.max(half, Math.min(cb.width - half, want));
    tip.style.left = x.toFixed(0) + 'px'; tip.style.setProperty('--tail-x', (want - x).toFixed(0) + 'px'); }
  tip.style.top = (bb.top - cb.top).toFixed(0) + 'px';
  tip.dataset.show = 'true';
  btn.removeAttribute('data-deny'); void btn.offsetWidth; btn.dataset.deny = 'true';
  if (navigator.vibrate && (!navigator.userActivation || navigator.userActivation.hasBeenActive)) { try { navigator.vibrate([8, 40, 8]); } catch { /* 무시 */ } }
  clearTimeout(denyTimer);
  denyTimer = setTimeout(() => { tip.removeAttribute('data-show'); btn.removeAttribute('data-deny'); }, 2200);
}
// ───────── 프리미엄 도구 구매 팝업 (#modal-tool, CONTRACTS 9-3) ─────────
// 잠긴 도구 칸을 사용자가 직접 눌렀을 때만 연다. 요소가 없으면(UI 작업 전) 조용히 건너뛴다.
// 같은 작은 세로 카드를 상점의 기타 상품(광고 제거)에도 쓴다: toolModalKind = 'tool' | 'extra'
let toolModalId = null, toolModalKind = 'tool';
function toolBuyLabel(kind) {
  // 버튼 글자: 도구 = "도구 열기"(ui.tool.buy), 기타 상품 = "구매하기"(ui.extra.buy). 언어가 바뀌어도 맞게 data-i18n 키를 바꾼다
  const lb = document.querySelector('#btn-tool-buy > span:not([data-slot=price])'); if (!lb) return;   // 가방 엽전 칸이 data-i18n 을 뗐을 수 있다
  const key = kind === 'extra' ? 'ui.extra.buy' : 'ui.tool.buy';
  if (lb.getAttribute('data-i18n') !== key) { lb.setAttribute('data-i18n', key); applyI18n(lb); }
}
function openTool(id) {
  const m = $('#modal-tool'), tl = TOOLS[id];
  if (!m || !tl) return;
  toolModalId = id; toolModalKind = 'tool';
  if (session) session._cancelDig();
  const art = $('[data-slot=art]', m);
  if (art) {
    art.src = toolArt(id); art.draggable = false;
    if (!toolMf) getToolManifest().then(() => { if (toolModalId === id && toolModalKind === 'tool') art.src = toolArt(id); });
  }
  m.dataset.tool = id; m.removeAttribute('data-product');
  toolBuyLabel('tool');
  fillTool();
  m.hidden = false;
  const b = $('#btn-tool-buy'); if (b) { try { b.focus({ preventScroll: true }); } catch { /* 무시 */ } }
}
/** opt.upsell: 광고 뒤 '광고 제거하기' 창 (제목·설명·버튼은 사용자 원문). opt.after: 창이 닫힐 때(구매·닫기·Esc·바깥) 한 번 */
let toolUpsell = false, toolAfter = null;
function openExtra(id, opt = {}) {
  const m = $('#modal-tool'), ex = shop.EXTRAS[id];
  if (!m || !ex) { if (opt.after) opt.after(); return; }
  toolModalId = id; toolModalKind = 'extra'; toolUpsell = !!opt.upsell; toolAfter = opt.after || null;
  const art = $('[data-slot=art]', m); if (art) { art.src = ex.art; art.draggable = false; }
  m.removeAttribute('data-tool'); m.dataset.product = id;
  toolBuyLabel('extra');
  fillTool();
  m.hidden = false;
  const b = $('#btn-tool-buy'); if (b) { try { b.focus({ preventScroll: true }); } catch { /* 무시 */ } }
}
// 가방 칸 구매: 같은 작은 세로 카드(#modal-tool)를 쓴다. id = 'next'(고르기 화면에서 '칸 하나 더': 500원 + 엽전 보조 버튼) | SLOT_OFFERS 의 sku(상점 카드: 그 묶음 원화 버튼 하나)
const SLOT_ART = 'assets/ui/icons/bag-slot.webp';
function slotNextOffer() { return shop.slotsLeft() > 0 ? 'next' : null; }
function openSlotOffer() { const id = slotNextOffer(); if (id) openSlot(id); }
function openSlot(id) {
  const m = $('#modal-tool'); if (!m) return;
  if (id !== 'next' && !shop.SLOT_OFFERS[id]) return;
  toolModalId = id; toolModalKind = 'slot';
  if (session) session._cancelDig();
  const art = $('[data-slot=art]', m); if (art) { art.src = SLOT_ART; art.draggable = false; }
  m.removeAttribute('data-tool'); m.dataset.product = 'slot';
  toolBuyLabel('extra');
  fillTool();
  m.hidden = false;
  const b = $('#btn-tool-buy'); if (b) { try { b.focus({ preventScroll: true }); } catch { /* 무시 */ } }
}
function fillTool() {
  const m = $('#modal-tool'); if (!m) return;
  let name, effect, item;
  if (toolModalKind === 'slot') {
    const next = toolModalId === 'next', price = shop.nextCoinSlotPrice(), coin = next && price > 0;
    const set = (slot, text) => m.querySelectorAll(`[data-slot=${slot}]`).forEach((el) => { el.textContent = text; });
    name = slotName(toolModalId);
    const art = $('[data-slot=art]', m); if (art) art.alt = name;
    set('name', name); set('effect', t('slot.effect'));
    // 고르기 화면에서 연 창('next'): [500원으로 칸 열기](주) + 엽전 기회(1번, 150)가 남았으면 [(엽전) 150으로 칸 열기](보조). 상점 카드: 그 묶음 원화 버튼 하나
    set('price', '');
    const b = $('#btn-tool-buy'); if (b) { b.removeAttribute('aria-busy'); b.disabled = false; b.removeAttribute('aria-disabled'); delete b.dataset.denyText; }
    const lb = document.querySelector('#btn-tool-buy > span:not([data-slot=price])');
    if (lb) { lb.removeAttribute('data-i18n'); lb.textContent = next ? t('slot.krw', { price: priceText(shop.SLOT_OFFERS['slot.1']) }) : t('slot.buyKrw', { price: priceText(shop.SLOT_OFFERS[toolModalId]) }); }
    const cb = toolCoinBtn();
    if (cb) {
      cb.hidden = !coin;
      if (coin) {
        const cl = $('[data-slot=coin-label]', cb); if (cl) cl.textContent = t('slot.coinBtn', { n: won(price) });
        // 엽전이 모자라면 비활성 모양(aria-disabled) — 누르면 '엽전이 n개 더 필요합니다' 안내 (사용자 지시 2026-12-02)
        const short = price - shop.coins();
        if (short > 0) { cb.dataset.denyText = t('msg.store.need', { n: won(short) }); cb.setAttribute('aria-disabled', 'true'); } else { delete cb.dataset.denyText; cb.removeAttribute('aria-disabled'); }
      }
    }
    return;
  }
  if (toolModalKind === 'extra') { item = shop.EXTRAS[toolModalId]; if (!item) return; name = t(toolUpsell ? 'ad.upsell.title' : `extra.${item.id}.name`); effect = t(toolUpsell ? 'ad.upsell.desc' : `extra.${item.id}.effect`); }
  else { item = TOOLS[toolModalId]; if (!item) return; name = item.name; effect = item.effect; }
  const set = (slot, text) => m.querySelectorAll(`[data-slot=${slot}]`).forEach((el) => { el.textContent = text; });
  const art = $('[data-slot=art]', m); if (art) art.alt = name;
  { const cb = toolCoinBtn(); if (cb) cb.hidden = true; }   // 도구·광고 제거는 원화 버튼 하나
  set('name', name); set('effect', effect); set('price', priceText(item));
  const b = $('#btn-tool-buy'); if (b) { b.removeAttribute('aria-busy'); b.disabled = false; b.removeAttribute('aria-disabled'); delete b.dataset.denyText; }
  // 버튼 글자: 광고 뒤 창 = "광고 제거"(+ 가격), 그 밖은 키(ui.extra.buy / ui.tool.buy) 그대로
  const lb = document.querySelector('#btn-tool-buy > span:not([data-slot=price])');
  if (lb && toolUpsell) { lb.removeAttribute('data-i18n'); lb.textContent = t('ad.upsell.buy'); }
}
function closeTool() {
  const m = $('#modal-tool'); if (m) m.hidden = true; toolModalId = null;
  toolUpsell = false;
  const after = toolAfter; toolAfter = null; if (after) after();   // 광고 뒤 창이면 여기서 판으로 돌아간다
}
/** #modal-tool 의 두 번째(엽전) 버튼. 마크업에 없으면 키트 구매 창 #btn-kit-coin 과 같은 모양으로 만든다 (가방 엽전 칸에서만 보임) */
function toolCoinBtn() {
  let cb = $('#btn-tool-coin');
  if (cb) return cb;
  const buy = $('#btn-tool-buy'); if (!buy || !buy.parentElement) return null;
  cb = document.createElement('button'); cb.type = 'button'; cb.id = 'btn-tool-coin'; cb.className = 'btn btn--secondary'; cb.dataset.sfx = 'confirm'; cb.hidden = true;
  cb.innerHTML = '<img class="kit-coin" src="assets/ui/icons/coin.webp" alt="" width="128" height="128" draggable="false"><span data-slot="coin-label"></span>';
  cb.addEventListener('click', buySlotWithCoins);
  buy.parentElement.appendChild(cb);
  return cb;
}
/** 가방 엽전 칸을 엽전으로 (모자라면 wireSfx 가 aria-disabled 를 막고 denyAt 으로 이유를 보인다) */
function buySlotWithCoins() {
  if (toolModalKind !== 'slot' || toolModalId !== 'next' || !shop.nextCoinSlotPrice()) return;
  const short = shop.nextCoinSlotPrice() - shop.coins();
  if (short > 0) { denyAt($('#btn-tool-coin'), t('msg.store.need', { n: won(short) })); return; }
  if (!shop.unlockSlotWithCoins()) return;
  slotBought('next');
}
/** 칸을 산 뒤: 창 닫기, 상점·고르기 화면 갱신, 꽉 차서 못 고른 도구가 있으면 바로 넣는다 */
function slotBought(id) {
  closeTool(); audioProxy.ui('confirm');
  markShopUnlock('slot', id);
  if (bag.phase === 'pick' && bag.want && !bag.picked.includes(bag.want) && bag.picked.length < shop.loadoutSlots() && shop.ownsTool(bag.want)) bag.picked.push(bag.want);
  bag.want = null;
  syncBag();
  if (isOpen('#modal-result')) fillResult();   // 결과 창의 '엽전으로 가방 칸' 줄을 다시 맞춘다
}
async function buyTool() {
  const id = toolModalId, kind = toolModalKind;
  if (kind === 'slot') {
    // 주 버튼 = 원화: '칸 하나 더'면 1칸 500원(slot.1), 상점 카드면 그 묶음
    const b = $('#btn-tool-buy');
    if (b) { b.setAttribute('aria-busy', 'true'); b.disabled = true; }
    const r = await shop.purchase(id === 'next' ? 'slot.1' : id);
    if (b) { b.removeAttribute('aria-busy'); b.disabled = false; }
    if (!(r && r.ok)) return;
    slotBought(id);
    return;
  }
  const item = kind === 'extra' ? shop.EXTRAS[id] : TOOLS[id]; if (!item) return;
  const b = $('#btn-tool-buy'); if (b) { b.setAttribute('aria-busy', 'true'); b.disabled = true; }
  const r = await shop.purchase(item.sku);
  if (b) { b.removeAttribute('aria-busy'); b.disabled = false; }
  if (!(r && r.ok)) return;
  closeTool();
  audioProxy.ui('confirm');
  if (kind === 'extra') { markShopUnlock('extra', id); return; }
  syncToolLocks();
  markShopUnlock('tool', id);
  // 고르기 상태에서 샀으면 칸이 남을 때 바로 가방에 넣는다
  if (bag.phase === 'pick' && !bag.picked.includes(id) && bag.picked.length < shop.loadoutSlots()) { bag.picked.push(id); syncBag(); }
  // 발굴 중에 샀으면 풀린 도구를 바로 쥔다 (홈의 상점에서 샀으면 도구 선택은 그대로)
  if (session && document.body.dataset.screen === 'dig') selectTool(id, false);
  const btn = document.querySelector(`#toolbar [data-tool="${id}"]`);
  if (btn) { btn.dataset.unlocking = 'true'; setTimeout(() => btn.removeAttribute('data-unlocking'), 1200); }
}

// ───────── 상점 화면 (#modal-shop) ─────────
const isOpen = (sel) => { const m = $(sel); return !!m && !m.hidden; };
function shopFill() {
  fillShop({
    store: shop, won, priceText, toolArt,
    onPick: (kind, id) => {
      if (kind === 'kit') { if (shop.owns(id)) { closeShop(); startKit(id); } else openKit(id); }
      else if (kind === 'tool') { if (shop.ownsTool(id)) homeToast(t('msg.store.toolOwned')); else openTool(id); }
      else if (kind === 'slot') { if (id === 'max') homeToast(t('slot.max')); else openSlot(id === 'slot.1' ? 'next' : id); }   // '가방 칸 1개' = 고르기 화면의 '칸 하나 더' 창(엽전 보조 버튼 포함)
      else if (shop.ownsExtra(id)) homeToast(t('msg.store.extraOwned'));
      else openExtra(id);
    },
  });
}
function openShop() {
  const m = $('#modal-shop'); if (!m) return;
  if (toolMf === undefined) { getToolManifest().then(() => openShop()); return; }   // 도구 그림 주소를 정하려면 매니페스트가 필요하다 (보통 시작할 때 이미 받아 둠)
  shopFill();
  m.hidden = false;
  const body = $('.modal__body', m); if (body) body.scrollTop = 0;
  requestAnimationFrame(fitShop); setTimeout(fitShop, 120);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitShop);
}
function closeShop() { const m = $('#modal-shop'); if (m) m.hidden = true; }
/** 상점 칸에 자물쇠가 풀리는 연출 훅(data-unlocking, 1.2초) */
function markShopUnlock(kind, id) {
  if (!isOpen('#modal-shop')) return;
  shopFill();
  const card = document.querySelector(`#modal-shop [data-item-id="${kind}:${id}"]`);
  if (card) { card.dataset.unlocking = 'true'; setTimeout(() => card.removeAttribute('data-unlocking'), 1200); }
}

// ───────── 도감 (#modal-codex) ─────────
function codexFill() {
  fillCodex({ rec: codexRec, stars: (id) => (save.found[id] ? save.found[id].stars : 0), owns: (id) => shop.owns(id) });
}
function openCodex() {
  const m = $('#modal-codex'); if (!m) return;
  mergeDisk();
  codexFill();
  m.hidden = false;
  const body = $('.modal__body', m); if (body) body.scrollTop = 0;
  requestAnimationFrame(fitCodex);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitCodex);
}
function closeCodex() { const m = $('#modal-codex'); if (m) m.hidden = true; }

// ───────── 설정 (#modal-settings): 효과음 · 배경음악 ─────────
function musicOn() { const mu = audio.music; return mu && typeof mu.isEnabled === 'function' ? !!mu.isEnabled() : null; }
function syncSettings() {
  const put = (sel, on) => {
    const b = $(sel); if (!b) return;
    b.setAttribute('aria-pressed', String(on));
    b.classList.toggle('btn--primary', on); b.classList.toggle('btn--secondary', !on);
  };
  // 설정 창은 켜짐/꺼짐 버튼 대신 볼륨 슬라이더 (사용자 지시 2026-12-02). 버튼은 숨기고 같은 줄에 슬라이더를 둔다. 0 = 꺼짐
  const slider = (btnSel, id, labelId, get, apply) => {
    const b = $(btnSel); if (!b) return;
    let r = document.getElementById(id);
    if (!r) {
      r = document.createElement('input'); r.type = 'range'; r.min = '0'; r.max = '100'; r.step = '1'; r.id = id; r.className = 'set-range';
      r.setAttribute('aria-labelledby', labelId);
      r.addEventListener('input', () => apply(Number(r.value) / 100));
      r.addEventListener('change', () => { if (id === 'set-sfx-range') audioProxy.ui && audioProxy.ui('tap'); });
      b.hidden = true; b.parentElement.appendChild(r);
    }
    if (document.activeElement !== r) r.value = String(Math.round(get() * 100));
  };
  slider('#btn-set-sfx', 'set-sfx-range', 'set-sfx-name', () => (save.muted || save.sfxOff ? 0 : sfxVol()), applySfxVol);
  slider('#btn-set-music', 'set-music-range', 'set-music-name', () => (save.muted || musicOn() === false ? 0 : musicVol()), applyMusicVol);
  // 소리 상태 하나로 (QA N-05): 발굴 화면 소리 버튼(save.muted = 전체 끔)이 꺼져 있으면 설정의 두 줄도 '꺼짐'으로 보인다
  put('#btn-set-sfx', !save.muted && !save.sfxOff);
  const mo = musicOn();
  const mb = $('#btn-set-music'), row = mb && mb.closest('.set-row');
  if (row) row.hidden = mo === null;          // 사운드부 음악 API 가 없으면 줄을 숨긴다
  if (mo !== null) put('#btn-set-music', mo && !save.muted);
}
function openSettings() { const m = $('#modal-settings'); if (!m) return; syncSettings(); m.hidden = false; }
function closeSettings() { const m = $('#modal-settings'); if (m) m.hidden = true; }
// 전체 끔(save.muted) 상태에서 설정의 한 줄을 켜면: 전체 끔을 풀고, 보이던 대로 다른 줄은 꺼진 채로 둔다 (보이는 것 = 들리는 것)
function unmuteKeeping(which) {
  save.muted = false;
  if (which === 'sfx') { save.sfxOff = false; if (musicOn()) musicCall('setEnabled', false); }
  else save.sfxOff = true;
}
function toggleSfx() {
  if (save.muted) unmuteKeeping('sfx'); else save.sfxOff = !save.sfxOff;
  store(); syncSound(); syncSettings();
}
function toggleMusic() {
  const mo = musicOn(); if (mo === null) return;
  if (save.muted) { unmuteKeeping('music'); musicCall('setEnabled', true); startMusic(); store(); syncSound(); syncSettings(); return; }
  musicCall('setEnabled', !mo);
  if (!mo) startMusic();                      // 켰는데 아직 재생 요청 전이면 지금 (사용자 입력 안)
  syncSound(); syncSettings();
}
/** 발굴 화면 소리 버튼: 지금 무엇이든 들리면 → 전체 끔. 아무것도 안 들리면 → 전체 끔을 풀고, 효과음·음악이 둘 다 꺼져 있었으면 효과음을 켠다 */
// ───────── 소리 판 (발굴 화면의 소리 아이콘 아래) ─────────
// 창을 띄우지 않고 그 자리에서 펼친다. 배경음악 크기 슬라이더 하나 + 소리 전체 끄기. 바깥을 누르거나 Esc 로 닫힌다.
function musicVol() { return typeof save.musicVol === 'number' && isFinite(save.musicVol) ? Math.max(0, Math.min(1, save.musicVol)) : 1; }
// 0 은 save.sfxOff 로 표현한다(설정의 효과음 스위치와 같은 상태). 꺼졌다 다시 켜면 직전 크기, 없으면 100%
function sfxVol() { const v = save.sfxVol; return typeof v === 'number' && isFinite(v) && v > 0 ? Math.min(1, v) : 1; }
function applyMusicVol(v) {
  // 전체 끔 상태였다면 올릴 때 풀린다. 그때 효과음은 보이던 대로(0) 꺼진 채 둔다 (QA D-1: 보이는 것 = 들리는 것)
  save.musicVol = Math.max(0, Math.min(1, v)); if (save.musicVol > 0 && save.muted) unmuteKeeping('music'); store();
  if (save.musicVol > 0 && !musicOn()) musicCall('setEnabled', true);
  syncSound(); syncSettings(); syncSoundPop();
}
function applySfxVol(v) {
  save.sfxVol = Math.max(0, Math.min(1, v));
  if (save.sfxVol > 0 && save.muted) unmuteKeeping('sfx');   // 전체 끔을 풀 때 음악은 보이던 대로(0) 꺼 둔다
  save.sfxOff = save.sfxVol <= 0; store();
  syncSound(); syncSettings(); syncSoundPop();
}
function soundPopEl() {
  let pop = $('#sound-pop');
  if (pop) return pop;
  const btn = $('#btn-sound'); if (!btn) return null;
  pop = document.createElement('div'); pop.id = 'sound-pop'; pop.className = 'sound-pop'; pop.hidden = true; pop.setAttribute('role', 'group');
  pop.innerHTML = '<label class="sound-pop__row"><span data-slot="music-label"></span><input type="range" min="0" max="100" step="1" id="sound-music"></label>'
    + '<label class="sound-pop__row"><span data-slot="sfx-label"></span><input type="range" min="0" max="100" step="1" id="sound-sfx"></label>'
    + '<button type="button" class="sound-pop__mute" id="sound-mute" data-sfx="tap"></button>';
  (btn.closest('.screen-dig') || document.body).appendChild(pop);
  const range = $('#sound-music', pop);
  // 설정 창 슬라이더와 같은 처리 (QA D-1): 전체 끔 상태에서 올리면 그 줄만 켜지고 다른 줄은 보이던 대로 0 으로 남는다
  range.addEventListener('input', () => applyMusicVol(Number(range.value) / 100));
  const rs = $('#sound-sfx', pop);
  rs.addEventListener('input', () => applySfxVol(Number(rs.value) / 100));
  rs.addEventListener('change', () => { audioProxy.ui && audioProxy.ui('tap'); });   // 놓을 때 한 번 들려 준다
  $('#sound-mute', pop).addEventListener('click', closeSoundPop);   // '소리 끄기' 대신 '닫기' (사용자 지시 2026-12-02). 끄려면 슬라이더를 0으로
  document.addEventListener('pointerdown', (e) => { if (!pop.hidden && !pop.contains(e.target) && !e.target.closest('#btn-sound')) closeSoundPop(); }, true);
  // QA D-3: Esc 는 판만 닫고 끝낸다 (window 의 전역 Esc = 나가기까지 가지 않게)
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pop.hidden) { e.stopPropagation(); closeSoundPop(); } });
  // QA D-2: 연 채 회전·리사이즈하면 버튼 아래로 다시 맞춘다
  // (기기 회전·창 크기 에뮬레이션에서 resize 가 안 오는 경우가 있어 화면 요소 크기 변화도 본다)
  const replace = () => { if (!pop.hidden) { placeSoundPop(); requestAnimationFrame(placeSoundPop); } };
  window.addEventListener('resize', replace);
  try { new ResizeObserver(replace).observe(pop.parentElement); } catch { /* 구형 브라우저: resize 만 */ }
  return pop;
}
function syncSoundPop() {
  const pop = $('#sound-pop'); if (!pop) return;
  const lb = $('[data-slot=music-label]', pop); if (lb) lb.textContent = t('ui.set.music');
  // QA D-1: 설정 창처럼 전체 끔(save.muted)·음악 꺼짐을 0 으로 보인다
  const range = $('#sound-music', pop); if (range && document.activeElement !== range) range.value = String(save.muted || musicOn() === false ? 0 : Math.round(musicVol() * 100));
  if (range) range.setAttribute('aria-label', t('ui.set.music'));
  const ls = $('[data-slot=sfx-label]', pop); if (ls) ls.textContent = t('ui.set.sfx');
  const rs = $('#sound-sfx', pop); if (rs && document.activeElement !== rs) rs.value = String(save.muted || save.sfxOff ? 0 : Math.round(sfxVol() * 100));
  if (rs) rs.setAttribute('aria-label', t('ui.set.sfx'));
  const mute = $('#sound-mute', pop); if (mute) { mute.textContent = t('ui.sound.close'); mute.removeAttribute('aria-pressed'); }
}
function closeSoundPop() { const pop = $('#sound-pop'); if (pop) pop.hidden = true; const b = $('#btn-sound'); if (b) b.setAttribute('aria-expanded', 'false'); }
function toggleSoundPop() {
  const pop = soundPopEl(); if (!pop) return;
  if (!pop.hidden) { closeSoundPop(); return; }
  pop.hidden = false; syncSoundPop();
  placeSoundPop();
  const b = $('#btn-sound'); if (b) b.setAttribute('aria-expanded', 'true');
}
/** 소리 판을 소리 버튼 바로 아래에 둔다. 버튼이 안 보이면(다른 화면·숨김) 닫는다 */
function placeSoundPop() {
  const pop = $('#sound-pop'), b = $('#btn-sound'); if (!pop || pop.hidden) return;
  const r = b ? b.getBoundingClientRect() : null;
  if (!r || (r.width === 0 && r.height === 0)) { closeSoundPop(); return; }
  const host = pop.parentElement.getBoundingClientRect();
  const w = pop.offsetWidth, x = Math.max(8, Math.min(host.width - w - 8, r.left + r.width / 2 - host.left - w / 2));
  pop.style.left = x.toFixed(0) + 'px'; pop.style.top = (r.bottom - host.top + 8).toFixed(0) + 'px';
}
function soundAudible() { return !save.muted && (!save.sfxOff || !!musicOn()); }
function toggleSound() {
  if (soundAudible()) save.muted = true;
  else { save.muted = false; if (save.sfxOff && !musicOn()) save.sfxOff = false; }
  store(); syncSound(); syncSettings();
}

/** 홈 메뉴의 '준비 중' 버튼을 연다: 잠김 표시를 떼고 말풍선·낭독 글자를 '준비 중' 없는 키로 */
function enableNav(sel, key) {
  const b = $(sel); if (!b) return null;
  b.removeAttribute('aria-disabled'); b.removeAttribute('data-locked');
  b.dataset.sfx = 'open';
  if (key) { b.setAttribute('data-i18n-attr', `data-tip:${key};aria-label:${key}`); applyI18n(b); }
  return b;
}

// 홈 화면 한 줄 안내 (상단). 모양은 UI 의 .home-toast 가 정하고, 스타일이 없으면 임시 인라인 모양
let homeToastEl = null, homeToastT = 0;
function homeToast(text) {
  if (!homeToastEl) {
    homeToastEl = document.createElement('div');
    homeToastEl.className = 'toast home-toast'; homeToastEl.setAttribute('role', 'status');
    document.body.appendChild(homeToastEl);
    if (getComputedStyle(homeToastEl).position === 'static') homeToastEl.style.cssText = 'position:fixed;left:50%;top:max(14px,env(safe-area-inset-top));transform:translateX(-50%);z-index:50;padding:8px 16px;border-radius:14px;background:rgba(40,22,10,.92);color:#ffe9c8;border:1px solid rgba(255,190,110,.6);font:600 14px/1.35 system-ui,sans-serif;pointer-events:none;transition:opacity .25s;max-width:86%;text-align:center';
  }
  homeToastEl.textContent = text; homeToastEl.style.opacity = '1'; homeToastEl.dataset.show = 'true';
  clearTimeout(homeToastT);
  homeToastT = setTimeout(() => { homeToastEl.style.opacity = '0'; homeToastEl.removeAttribute('data-show'); }, 2200);
}

// ───────── 확인 창 · 도움말 ─────────
let confirmAction = null;
function askConfirm(kind, action, sound = false) {
  const m = $('#modal-confirm');
  // 아직 아무것도 캐지 않았으면 묻지 않는다
  if (!m || !session || session.active < 2 || session.done) { action(); return; }
  m.dataset.kind = kind;
  fillConfirm();
  confirmAction = action; m.hidden = false;
  if (sound) audioProxy.ui('open');   // 버튼으로 열 때는 위임 리스너가 그 버튼 소리를 낸다
}
function fillConfirm() {
  const m = $('#modal-confirm'); if (!m) return;
  const kind = m.dataset.kind === 'restart' ? 'restart' : 'exit';
  const text = { title: t(`msg.confirm.${kind}.title`), body: t(`msg.confirm.${kind}.body`), ok: t(`msg.confirm.${kind}.ok`), cancel: t('msg.confirm.cancel') };
  for (const k of Object.keys(text)) { const el = $(`[data-slot=${k}]`, m); if (el) el.textContent = text[k]; }
}
function closeConfirm(run) {
  const m = $('#modal-confirm'); if (m) m.hidden = true;
  const a = confirmAction; confirmAction = null;
  if (run && a) a();
}
function openHelp() {
  const m = $('#modal-help'); if (!m) return;
  fillHelp();
  m.hidden = false;
}
function fillHelp() {
  const list = $('#help-tools'), tpl = $('#tpl-help-tool');
  if (!list || !tpl) return;
  if (!list.childElementCount) {
    for (const id of TOOL_ORDER) {
      const node = tpl.content.firstElementChild.cloneNode(true);
      applyI18n(node);
      node.dataset.tool = id;
      const ic = $('[data-slot=icon]', node); if (ic) { ic.src = toolIcon(id); ic.alt = ''; }
      list.appendChild(node);
    }
  }
  list.querySelectorAll('[data-tool]').forEach((node) => {
    const tl = TOOLS[node.dataset.tool]; if (!tl) return;
    const nm = $('[data-slot=name]', node); if (nm) nm.textContent = tl.name;
    const ht = $('[data-slot=hint]', node); if (ht) ht.textContent = tl.effect;   // 한 줄 효과 문구 (9-3)
  });
  syncToolLocks();
}

// ───────── 언어 ─────────
/** 언어가 바뀌면 엔진이 채운 글자를 모두 다시 채운다. 발굴 진행 상태는 건드리지 않는다. */
function relang() {
  labelHome();
  labelToolbar(); syncDualButton(); syncBag();
  const name = $('#hud-kit-name'); if (name && currentKit && document.body.dataset.screen === 'dig') name.textContent = currentKit.name;
  if (session) session.relang();
  const open = (sel) => { const m = $(sel); return m && !m.hidden; };
  if (open('#modal-result')) fillResult();
  if (open('#modal-piece')) fillPiece();
  if (open('#modal-fail')) fillFail();
  if (open('#modal-confirm')) fillConfirm();
  if (open('#modal-kit')) fillKit();
  if (open('#modal-tool')) fillTool();
  if (open('#modal-shop')) { shopFill(); requestAnimationFrame(fitShop); setTimeout(fitShop, 150); }
  if (open('#modal-codex')) codexFill();
  relangProfile();
  fillCoins();
  const list = $('#help-tools'); if (list && list.childElementCount) fillHelp();
}
function closeHelp() { const m = $('#modal-help'); if (m) m.hidden = true; }

function syncSound() {
  audioProxy.setMuted(!!save.muted);
  audioProxy.setVolume({ sfx: save.sfxOff ? 0 : sfxVol(), music: musicVol() });   // 설정의 '효과음' (배경음악과 별개)
  const b = $('#btn-sound'); if (b) b.setAttribute('aria-pressed', String(soundAudible()));   // 설정과 같은 상태 (QA N-05)
}

// ───────── 버튼 소리 (CONTRACTS 8절) ─────────
// 문서 전체 위임 리스너 하나: click → audio.ui(data-sfx || 'tap'), 잠긴 버튼 pointerdown → 'locked', 마우스가 올라오면 'hover'.
// data-sfx="none" 은 무음. 캡처 단계에서 듣는다(떼어내기 버튼처럼 전파를 막는 버튼도 소리가 나게).
function wireSfx() {
  const SEL = 'button, [role="button"], [data-sfx]';
  const pick = (e) => (e.target && e.target.closest ? e.target.closest(SEL) : null);
  // 잠김 = disabled 또는 aria-disabled 뿐 (data-locked·data-state="locked" 는 겉모습 표시라 누를 수 있다: 상점 버튼, 잠긴 키트 카드)
  const locked = (el) => el.disabled || el.getAttribute('aria-disabled') === 'true';
  const name = (el) => el.dataset.sfx || 'tap';
  let lockT = -1e9, hoverEl = null, hoverT = -1e9;
  document.addEventListener('click', (e) => {
    const el = pick(e); if (!el || name(el) === 'none') return;
    unlockAudio();               // 사용자 입력 안에서 바로 연다
    if (locked(el)) {
      // 잠긴 버튼은 소리만 내고 동작은 막는다 (aria-disabled 는 click 이 그대로 오므로)
      e.preventDefault(); e.stopPropagation();
      if (performance.now() - lockT > 250) audioProxy.ui('locked');
      if (el.dataset.denyText) denyAt(el, el.dataset.denyText);   // 왜 안 되는지 그 자리에 잠깐 (QA H-03)
      return;
    }
    const n = name(el);
    // 버튼 자신의 처리(음소거 전환 등)가 끝난 뒤에 낸다
    setTimeout(() => audioProxy.ui(n), 0);
  }, true);
  document.addEventListener('pointerdown', (e) => {
    const el = pick(e); if (!el || name(el) === 'none' || !locked(el)) return;
    lockT = performance.now();
    unlockAudio(); audioProxy.ui('locked');
  }, true);
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse') return;
    const el = pick(e);
    if (!el) { hoverEl = null; return; }
    if (e.relatedTarget && el.contains(e.relatedTarget)) return;   // 버튼 안에서 옮겨 다니는 것은 들어온 게 아니다
    const now = performance.now();
    if (el === hoverEl || now - hoverT < 80) { hoverEl = el; return; }
    hoverEl = el;
    if (name(el) === 'none' || locked(el)) return;
    hoverT = now;
    audioProxy.ui('hover');            // unlock 전에는 audio 쪽이 무음
  }, true);
}

function wire() {
  wireSfx();
  const on = (sel, fn) => { const el = $(sel); if (el) el.addEventListener('click', fn); };
  on('#btn-back', () => askConfirm('exit', goHome));
  on('#btn-restart', () => askConfirm('restart', () => { if (currentKit) startKit(currentKit.id); }));
  on('#btn-confirm-ok', () => closeConfirm(true));
  on('#btn-confirm-cancel', () => closeConfirm(false));
  on('#btn-help', openHelp);
  // 상점
  on('#btn-kit-buy', buyKit); on('#btn-kit-coin', coinKit);
  on('#btn-tool-buy', buyTool); on('#btn-tool-close', closeTool);
  { const tb = $('#btn-kit-trial'); if (tb) tb.hidden = true; }
  // 홈 메뉴: 상점 · 도감 · 설정 (CONTRACTS 9-3). HTML 의 '준비 중' 잠김 표시는 여기서 뗀다
  enableNav('#btn-nav-shop', null);
  enableNav('#btn-nav-museum', 'ui.nav.museum');
  enableNav('#btn-nav-settings', 'ui.nav.settings');
  enableNav('#btn-nav-ranking', null);   // 랭킹 (CONTRACTS 5절). 열기·채우기는 js/profileui.js
  initProfileUI({ getSession: () => session, ui: (n) => audioProxy.ui(n) });
  on('#btn-nav-shop', openShop);
  on('#btn-nav-museum', openCodex);
  on('#btn-nav-settings', openSettings);
  on('#btn-set-sfx', toggleSfx);
  on('#btn-set-music', toggleMusic);
  shop.onChange(() => {
    syncCoins(); labelHome(); if (kitModalId) fillKit(); syncToolLocks();
    if (isOpen('#modal-shop')) { shopFill(); fitShop(); }
    if (isOpen('#modal-codex')) codexFill();
  });
  syncCoins();
  on('#hud-coins', fillCoins);   // 열릴 때 한 번 더 (열고 닫기 자체는 UI 표시용 스크립트)
  // 언어 버튼: 있으면 ko ↔ en (UI/UX부가 나중에 넣어도 동작하게 문서에서 받는다)
  // 설정 창 언어 줄 [한국어][English] (UI/UX부 2026-12-02): data-set-lang 버튼 = 그 언어로. 지금 언어 = 주 버튼 + aria-pressed
  const syncLangSeg = () => document.querySelectorAll('[data-set-lang]').forEach((b) => {
    const on = b.dataset.setLang === getLang();
    b.setAttribute('aria-pressed', String(on)); b.classList.toggle('btn--primary', on); b.classList.toggle('btn--secondary', !on);
  });
  document.addEventListener('click', (e) => {
    const seg = e.target.closest && e.target.closest('[data-set-lang]');
    if (seg) { if (seg.dataset.setLang !== getLang()) setLang(seg.dataset.setLang); return; }
    if (!(e.target.closest && e.target.closest('#btn-lang'))) return;
    toggleLang();
  });
  onLangChange(relang);
  onLangChange(syncLangSeg); syncLangSeg();
  on('#btn-help-close', closeHelp);
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('[data-action]');
    if (!a) return;
    if (a.dataset.action === 'confirm-cancel') closeConfirm(false);
    else if (a.dataset.action === 'help-close') closeHelp();
    else if (a.dataset.action === 'kit-close') closeKit();
    else if (a.dataset.action === 'tool-close') closeTool();
    else if (a.dataset.action === 'shop-close') closeShop();
    else if (a.dataset.action === 'codex-close') closeCodex();
    else if (a.dataset.action === 'settings-close') closeSettings();
  });
  window.addEventListener('resize', () => { if (isOpen('#modal-shop')) fitShop(); if (isOpen('#modal-codex')) fitCodex(); });
  on('#btn-finish', () => { if (session) session.finish(); });
  on('#btn-sound', openSettings);   // 발굴 화면의 톱니도 홈과 같은 설정 창을 연다 (사용자 지시 2026-12-03 "밖에 있는 설정 팝업 그대로 띄워라"). 아래 작은 판(toggleSoundPop)은 쓰지 않음
  //   // 누르면 아이콘 아래에 작은 판: 배경음악 크기 + 소리 끄기 (사용자 지시 2026-12-02)
  on('#btn-zoom-in', () => { if (session) session.zoomStep(1); });
  on('#btn-zoom-out', () => { if (session) session.zoomStep(-1); });
  on('#btn-zoom-reset', () => { if (session) session.resetZoom(); });
  on('#btn-result-home', goHome);
  on('#btn-piece-ok', closePiece);
  on('#btn-fail-retry', () => { const m = $('#modal-fail'); if (m) m.hidden = true; if (currentKit) startKit(currentKit.id); });
  on('#btn-fail-home', () => { const m = $('#modal-fail'); if (m) m.hidden = true; goHome(); });
  on('#btn-result-retry', () => { if (currentKit) startKit(currentKit.id); });
  window.addEventListener('keydown', (e) => {
    if (profileKey(e)) return;   // 이름 입력 중이거나 이름·랭킹 창이 떠 있으면 게임 단축키를 받지 않는다
    if (e.key === 'Escape') { const mk = $('#modal-kit'); if (mk && !mk.hidden) { closeKit(); return; } }
    { const mt = $('#modal-tool'); if (mt && !mt.hidden) { if (e.key === 'Escape') closeTool(); return; } }   // 팝업이 떠 있으면 단축키를 받지 않는다
    if (e.key === 'Escape' && isOpen('#modal-coins')) return;   // 엽전 창은 표시용 스크립트가 닫는다
    for (const [sel, close] of [['#modal-settings', closeSettings], ['#modal-codex', closeCodex], ['#modal-shop', closeShop]]) {
      if (isOpen(sel)) { if (e.key === 'Escape') close(); return; }
    }
    if (document.body.dataset.screen !== 'dig') return;
    if (e.key === 'Escape') {
      const mc = $('#modal-confirm'), mh = $('#modal-help'), mp = $('#modal-piece'), mf = $('#modal-fail');
      if (mp && !mp.hidden) closePiece();
      else if (mf && !mf.hidden) { /* 실패 팝업은 버튼으로만 닫는다 */ }
      else if (mc && !mc.hidden) closeConfirm(false);
      else if (mh && !mh.hidden) closeHelp();
      else askConfirm('exit', goHome, true);
      return;
    }
    if (session && (e.key === '+' || e.key === '=')) { session.zoomStep(1); return; }
    if (session && e.key === '_') { session.zoomStep(-1); return; }
    if (session && e.key === 'f') { session.resetZoom(); return; }
    const arrows = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] };
    if (session && arrows[e.key]) { e.preventDefault(); session.panBy(arrows[e.key][0], arrows[e.key][1]); return; }
    if (e.key === 'x' || e.key === 'X') { if (save.tool !== 'dualpick') selectTool('dualpick', true); else flipDual(); return; }
    if (e.key === '1' || e.key === '2') { const id = neighborTool(e.key === '1' ? -1 : 1); if (id) selectTool(id, true); }   // 잠긴 도구는 건너뛴다, 끝에서는 멈춘다
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) audioProxy.setLoop(null); });
}

(async function init() {
  document.body.dataset.screen = 'home';
  musicCall("setContext", "home");
  wire();
  buildHome();
  syncSound();
  ads.setHooks({ pause: () => audioProxy.setMuted(true), resume: () => syncSound() });   // 광고 동안 소리 전체 끔 → 끝나면 원래 설정
  getToolManifest();   // 2KB: 상점·도구 구매 창의 그림 주소용 (도구 그림 자체는 발굴 화면에서만 받는다)
  // 개발용: ?kit=scarab 로 바로 진입
  const q = new URLSearchParams(location.search).get('kit');
  if (q && KITS[q]) startKit(q);
  window.__dig = { get session() { return session; }, startKit, selectTool, flipDual, KITS, TOOLS, t, getLang, setLang, shop, openKit, openTool, hashTag, openShop, loadoutAll: () => { if (bag.phase === 'pick' || bag.phase === 'dig') { bag.phase = 'off'; if (session) session.setPhase('dig'); buildToolbar(); syncBag(); selectTool(save.tool, false); } }, get bag() { return bag; }, openCodex, openSettings, get save() { return save; } };
})();
