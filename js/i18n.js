// 다국어 (docs/CONTRACTS.md 7절). 게임 문구는 js/lang/*.js, UI 고정 문구는 assets/ui/i18n/<lang>.json.
// UI 사전 파일이 없거나 불러오지 못해도 조용히 넘어간다 (HTML 의 한국어 기본 글자가 그대로 남는다).
// 용량: 게임 사전도 UI 사전도 지금 쓰는 언어 것만 불러온다. 다른 언어는 바꿀 때(또는 빠진 키가 있어 한국어가 필요할 때) 받는다.
const LANGS = ['ko', 'en'];
const LANG_KEY = 'relic.lang';
const UI_CACHE = 'relic.i18n.ui.';        // 지난번에 받은 UI 사전 (첫 그리기 깜빡임을 줄이려고 저장해 둔다)
const LANG_NAMES = { ko: '한국어', en: 'English' };

const game = {};                          // lang → 게임 사전 (js/lang/<lang>.js)
const ui = {};                            // lang → UI 사전 (assets/ui/i18n/<lang>.json)
const gameLoaded = {}, uiLoaded = {};     // lang → Promise
const subs = new Set();

function lsGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch { /* 저장 불가 환경 */ } }

function initialLang() {
  // 개발 편의: ?lang=en|ko (저장까지)
  let q = null;
  try { q = new URLSearchParams(location.search).get('lang'); } catch { /* 무시 */ }
  if (LANGS.includes(q)) { lsSet(LANG_KEY, q); return q; }
  const saved = lsGet(LANG_KEY);
  if (LANGS.includes(saved)) return saved;
  const nav = (typeof navigator !== 'undefined' && navigator.language) || 'en';
  return /^ko\b/i.test(nav) ? 'ko' : 'en';
}

let lang = initialLang();

export function getLang() { return lang; }
/** 그 키가 지금 언어나 한국어 사전에 있는가 */
export function has(key) { return lookup(lang, key) !== undefined || lookup('ko', key) !== undefined; }

// ui.* 키는 UI 사전이 우선, 나머지는 게임 사전이 우선
function lookup(l, key) {
  const g = game[l], u = ui[l];
  const a = key.startsWith('ui.') ? u : g, b = key.startsWith('ui.') ? g : u;
  return (a && a[key]) ?? (b ? b[key] : undefined);
}
/** 지금 언어 → 한국어 순으로 찾는다. 없으면 undefined (한국어 사전을 아직 안 받았으면 받아 둔다) */
function translated(key) {
  const v = lookup(lang, key);
  if (v !== undefined || lang === 'ko') return v;
  if (!gameLoaded.ko) loadGame('ko');
  return lookup('ko', key);
}
function loadGame(l) {
  if (!gameLoaded[l]) gameLoaded[l] = import(`./lang/${l}.js`).then((m) => { game[l] = m.default || {}; }).catch((e) => { console.warn('i18n: ' + l, e); game[l] = game[l] || {}; });
  return gameLoaded[l];
}

// 받침에 따라 조사를 고른다: {name|이/가} {name|을/를} {name|으로/로}
function particle(w, a, b) {
  const c = w.charCodeAt(w.length - 1);
  const jong = c >= 0xac00 && c <= 0xd7a3 ? (c - 0xac00) % 28 : 0;
  if (a.startsWith('으로')) return jong && jong !== 8 ? a : b;   // 으로/로 · 으로는/로는 (ㄹ 받침은 '로')
  return jong ? a : b;
}
function fill(s, vars) {
  if (!vars) return s;
  return s.replace(/\{(\w+)(?:\|([^}/]+)\/([^}]+))?\}/g, (m, k, a, b) => {
    if (!(k in vars)) return m;
    const v = String(vars[k]);
    return a ? v + particle(v, a, b) : v;
  });
}

/** 문구. 지금 언어에 없으면 한국어, 그것도 없으면 키 문자열 */
export function t(key, vars) {
  const s = translated(key);
  return s === undefined ? key : fill(s, vars);
}

// ── HTML 표시: data-i18n="키" → textContent, data-i18n-attr="title:키;aria-label:키" → 속성 ──
const origText = new WeakMap();   // 요소 → 처음 HTML 에 있던 글자
const origAttr = new WeakMap();   // 요소 → { 속성: 처음 값 }

function applyEl(el) {
  const key = el.getAttribute('data-i18n');
  if (key) {
    if (!origText.has(el)) origText.set(el, el.textContent);
    const v = translated(key) ?? origText.get(el);
    if (el.textContent !== v) el.textContent = v;
  }
  const spec = el.getAttribute('data-i18n-attr');
  if (spec) {
    let o = origAttr.get(el);
    if (!o) { o = {}; origAttr.set(el, o); }
    for (const part of spec.split(';')) {
      const c = part.indexOf(':');
      if (c < 1) continue;
      const attr = part.slice(0, c).trim(), k = part.slice(c + 1).trim();
      if (!attr || !k) continue;
      if (!(attr in o)) o[attr] = el.getAttribute(attr);
      const v = translated(k) ?? o[attr];
      if (v === null || v === undefined) continue;
      if (el.getAttribute(attr) !== v) el.setAttribute(attr, v);
    }
  }
}

/** root 아래(자신 포함)의 data-i18n · data-i18n-attr 요소를 지금 언어로 채운다.
 *  <template> 안은 건드리지 않는다: 복제한 쪽에서 applyI18n(복제본) 을 부른다. */
export function applyI18n(root = document) {
  if (!root || !root.querySelectorAll) return;
  if (root.nodeType === 1 && (root.hasAttribute('data-i18n') || root.hasAttribute('data-i18n-attr'))) applyEl(root);
  root.querySelectorAll('[data-i18n], [data-i18n-attr]').forEach(applyEl);
  if (root === document) syncLangButton();
}

/** #btn-lang 이 있으면 지금 언어 이름과 aria-label 을 맞춘다 */
function syncLangButton() {
  const b = document.getElementById('btn-lang');
  if (!b) return;
  const slot = b.querySelector('[data-slot=lang]');
  if (slot && slot.textContent !== LANG_NAMES[lang]) slot.textContent = LANG_NAMES[lang];
  b.setAttribute('aria-label', t('ui.lang.switch'));
  b.dataset.lang = lang;
}

function markDoc() {
  const h = document.documentElement;
  h.lang = lang; h.dataset.lang = lang;
  // 게임이 한국어·영어를 직접 고른다. 브라우저 자동 번역 제안(Google 번역 팝업)이 게임 글자를 덮어쓰지 않게 막는다
  h.setAttribute('translate', 'no'); h.classList.add('notranslate');
}

function mergeUi(l, json) {
  if (!json || typeof json !== 'object') return false;
  let changed = false;
  const d = ui[l] || (ui[l] = {});
  for (const k of Object.keys(json)) {
    const v = json[k];
    if (typeof v !== 'string') continue;
    if (d[k] !== v) { d[k] = v; changed = true; }
  }
  return changed;
}

function loadUi(l) {
  if (uiLoaded[l]) return uiLoaded[l];
  // 지난번에 받아 둔 사전을 먼저 쓴다 (네트워크를 기다리는 동안 한국어 기본 글자가 비치는 시간을 줄인다)
  try { mergeUi(l, JSON.parse(lsGet(UI_CACHE + l) || 'null')); } catch { /* 무시 */ }
  uiLoaded[l] = (async () => {
    try {
      const r = await fetch(`assets/ui/i18n/${l}.json`, { cache: 'no-cache' });
      if (!r.ok) return;
      const json = await r.json();
      const changed = mergeUi(l, json);
      lsSet(UI_CACHE + l, JSON.stringify(json));
      if (changed && l === lang) applyI18n();
    } catch { /* 파일 없음·형식 오류: HTML 기본 글자 그대로 */ }
  })();
  return uiLoaded[l];
}

let want = lang;
/** 언어를 바꾼다. 그 언어의 게임 사전을 받은 뒤 화면을 바꾼다 (Promise) */
export async function setLang(next) {
  if (!LANGS.includes(next)) return;
  want = next;
  lsSet(LANG_KEY, next);
  loadUi(next);
  await loadGame(next);
  if (want !== next) return;          // 기다리는 사이 다른 언어로 또 바뀜
  const changed = next !== lang;
  lang = next;
  markDoc();
  applyI18n();
  if (changed) for (const fn of [...subs]) { try { fn(lang); } catch (e) { console.error(e); } }
}

/** 언어가 바뀔 때마다 fn(lang). 돌려주는 함수를 부르면 구독 해제 */
export function onLangChange(fn) { subs.add(fn); return () => subs.delete(fn); }

/** ko ↔ en */
export function toggleLang() { return setLang(want === 'ko' ? 'en' : 'ko'); }

// 시작: 문서 표시 → (저장된) UI 사전으로 한 번 채우고 → 새 사전을 받아 다시 채운다
markDoc();
loadUi(lang);
await loadGame(lang);
applyI18n();
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => applyI18n(), { once: true });
