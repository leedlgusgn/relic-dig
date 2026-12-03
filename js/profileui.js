// 이름 정하기 · 랭킹 창 · 내 기록 창 · 판 시간 재기 (CONTRACTS 5절 '이름·내 기록', '랭킹 창', 2026-12-02)
// main.js 는 initProfileUI 로 붙이고, 훅 몇 개(onRunPiece·onRunClear·maybeAskName·handleKey·relangProfile)만 부른다.
// 마크업(#modal-name·#modal-ranking·#modal-records·템플릿)은 UI/UX부. 요소가 없으면 조용히 아무것도 하지 않는다.
import { t, applyI18n } from './i18n.js';
import { KITS, KIT_ORDER } from './kits.js';
import * as profile from './profile.js';
import * as ranking from './ranking.js';

const $ = (s, r = document) => r.querySelector(s);
const isOpen = (sel) => { const m = $(sel); return !!m && !m.hidden; };
let deps = { getSession: () => null, ui: () => {} };

// ───────── 시간 표시 ─────────
/** 초 → "3분 12초" / "45초" / "1시간 5분" (영어 "3m 12s") */
/** 랭킹용: 시간 단위 없이 전체 분과 초 ("455분 12초") — 사용자 지시 2026-12-02 "시간은 분과 초 단위로" */
export function fmtMinSec(sec) {
  const s = Math.max(0, Math.round(+sec || 0)), m = Math.floor(s / 60), ss = s % 60;
  return m ? t('msg.time.ms', { m: m.toLocaleString(), s: ss }) : t('msg.time.s', { s: ss });
}
export function fmtDur(sec) {
  const s = Math.max(0, Math.round(+sec || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  if (h) return t('msg.time.hm', { h, m });
  return m ? t('msg.time.ms', { m, s: ss }) : t('msg.time.s', { s: ss });
}

// ───────── 판 시간: 팝업이 떠 있는 동안 흐른 플레이 시간을 뺀다 ─────────
// game.js 의 session.play 는 도구 고르기·떼어내기·광고(locked)·탭 숨김(rAF 멈춤) 동안 이미 멈춘다.
// 그 밖의 팝업(도움말·확인·설정·상점 등)이 떠 있는 동안 흐른 몫을 여기서 4번/초 표본으로 모아 뺀다.
const POPUPS = ['#modal-help', '#modal-confirm', '#modal-settings', '#modal-tool', '#modal-shop', '#modal-kit', '#modal-coins',
  '#modal-codex', '#modal-name', '#modal-ranking', '#modal-records', '#modal-piece', '#modal-fail', '#modal-result'];
const clock = { s: null, last: 0, excl: 0, mark: 0 };
function sample() {
  const s = deps.getSession();
  if (!s) { clock.s = null; return; }
  if (s !== clock.s) { clock.s = s; clock.last = s.play || 0; clock.excl = 0; clock.mark = 0; return; }
  const p = s.play || 0, d = p - clock.last; clock.last = p;
  if (d > 0 && (document.hidden || POPUPS.some(isOpen))) clock.excl += d;
}
const adjPlay = () => { sample(); return clock.s ? Math.max(0, (clock.s.play || 0) - clock.excl) : 0; };

/** 유물 하나를 떼어냈다: 누적 발굴 수 +1, 직전 유물(또는 판 시작)부터 쓴 플레이 시간을 랭킹 누적 시간에 */
export function onRunPiece(kitId, index = null, keep = 1) {
  const now = adjPlay(), sec = Math.max(0, now - clock.mark); clock.mark = now;
  profile.addPieces(1, kitId, sec, index, keep);
  refreshOpen();
}
/** 판을 끝냈다 (결과 창 직전). 팝업 시간을 뺀 플레이 초를 돌려준다 — 결과 창도 이 값을 쓴다 */
export function onRunClear(kitId, r) {
  sample();
  const time = Math.max(0, (+r.time || 0) - clock.excl);
  const s = deps.getSession();
  const pieces = s && s.acquired ? s.acquired.filter(Boolean).length : 0;
  profile.recordClear({ kit: kitId, time, preserve: r.preserve, pieces });
  refreshOpen();
  return time;
}

// ───────── 이름 정하기 ─────────
let nameMode = 'first';
function nameEls() { const m = $('#modal-name'); return { m, input: $('#name-input'), err: m && $('[data-slot=error]', m) }; }
function openName(mode) {
  const { m, input } = nameEls(); if (!m) return false;
  nameMode = mode; m.dataset.mode = mode; m.removeAttribute('data-invalid');
  const p = profile.get();
  if (input) {
    input.value = p.name || ''; input.setCustomValidity('');
  }
  const { err } = nameEls(); if (err) err.textContent = '';
  m.hidden = false;
  deps.ui('open');
  // 모바일은 자판이 화면을 덮으니 자동 포커스는 마우스 환경만
  if (input && matchMedia('(pointer: fine)').matches) { try { input.focus({ preventScroll: true }); input.select(); } catch { /* 무시 */ } }
  return true;
}
function closeName() { const { m, input } = nameEls(); if (m) m.hidden = true; if (input) input.blur(); }
function nameOk() {
  const { m, input, err } = nameEls(); if (!m) return;
  if (profile.setName(input ? input.value : '')) { closeName(); refreshOpen(); return; }
  m.dataset.invalid = 'true';
  if (err) err.textContent = t('msg.name.invalid');
  else if (input && input.reportValidity) { input.setCustomValidity(t('msg.name.invalid')); input.reportValidity(); }
  if (input) { try { input.focus({ preventScroll: true }); } catch { /* 무시 */ } }
}
function nameSkip() {
  if (nameMode === 'first') profile.skipName();   // 고치기에서 건너뛰기 = 그냥 닫기
  closeName();
}
/** '발굴 시작하기' 뒤 시작 화면이 걷히고 나서: 이름이 없고 건너뛴 적도 없으면 1회 */
export function maybeAskName() {
  if (!profile.needsName()) return;
  if (document.body.dataset.screen !== 'home') return;
  const sc = $('#start-screen'); if (sc && !sc.hidden) return;
  openName('first');
}

// ───────── 랭킹 창 ─────────
const PAGE_TOP = 10, PAGE_MORE = 20;
const rk = { gen: 0, next: 0, end: false, loading: false, auto: false, rows: [], io: null };
const MEDAL = ['gold', 'silver', 'bronze'];
function rankRow(r) {
  const tpl = $('#tpl-rank-row'); if (!tpl) return null;
  const frag = tpl.content.cloneNode(true); applyI18n(frag);
  const el = frag.querySelector('.rank-row') || frag.firstElementChild; if (!el) return null;
  fillRankRow(el, r);
  return el;
}
function fillRankRow(el, r) {
  const set = (slot, text) => { const x = $(`[data-slot=${slot}]`, el); if (x) x.textContent = text; };
  el.dataset.rank = r.rank;
  if (r.rank <= 10) el.dataset.top = 'true'; else el.removeAttribute('data-top');
  if (r.rank <= 3) el.dataset.medal = MEDAL[r.rank - 1]; else el.removeAttribute('data-medal');
  if (r.me) el.dataset.me = 'true'; else el.removeAttribute('data-me');
  set('rank', t('msg.rank.n', { n: r.rank }));
  set('name', r.name || t('msg.name.none'));
  set('pieces', t('msg.rank.pieces', { n: r.pieces }));
  set('keep', ((r.keep ?? 1) * 100).toFixed(2) + '%');
  set('time', fmtMinSec(r.time));
}
function sentinel() { return $('#ranking-sentinel'); }
function setEnd(end) {
  rk.end = end;
  const sn = sentinel(); if (sn) { if (end) sn.dataset.end = 'true'; else sn.removeAttribute('data-end'); }
  const more = $('#btn-ranking-more'); if (more) more.hidden = end || rk.auto;
  if (end && rk.io) { rk.io.disconnect(); }
}
async function loadRank(limit) {
  if (rk.loading || rk.end) return;
  const gen = rk.gen, list = $('#ranking-list'); if (!list) return;
  rk.loading = true; list.setAttribute('aria-busy', 'true');
  const sn = sentinel(); if (sn) sn.dataset.loading = 'true';
  try {
    const { rows, end } = await ranking.fetchPage(rk.next, limit);
    if (gen !== rk.gen) return;   // 그 사이 창을 닫았다 다시 열었다
    for (const r of rows) {
      if (rk.rows.some((x) => x.rank === r.rank)) continue;   // 중복 방지
      const el = rankRow(r); if (!el) continue;
      rk.rows.push(r);
      if (sn && sn.parentElement === list) list.insertBefore(el, sn); else list.appendChild(el);
    }
    rk.next += rows.length;
    list.dataset.empty = rk.rows.length ? 'false' : 'true';
    setEnd(end || !rows.length);
  } catch (e) {
    console.warn('[ranking]', e);
    if (gen === rk.gen) list.dataset.error = t('msg.rank.error');
  } finally {
    if (gen === rk.gen) { rk.loading = false; list.removeAttribute('aria-busy'); if (sn) sn.removeAttribute('data-loading'); }
  }
  // 불러온 뒤에도 sentinel 이 여전히 보이면(목록이 짧다) 다시 관찰해 한 번 더 부른다
  if (gen === rk.gen && rk.auto && !rk.end && rk.io && sn) { rk.io.unobserve(sn); rk.io.observe(sn); }
}
function startAuto() {
  rk.auto = true;
  const more = $('#btn-ranking-more'); if (more) more.hidden = true;
  const sn = sentinel(); if (sn) sn.hidden = false;
  if (!sn || typeof IntersectionObserver === 'undefined') return;
  if (!rk.io) rk.io = new IntersectionObserver((ents) => {
    if (ents.some((e) => e.isIntersecting) && isOpen('#modal-ranking')) loadRank(PAGE_MORE);
  }, { root: $('#ranking-scroll') || null, rootMargin: '0px 0px 120px 0px' });
  rk.io.observe(sn);
}
async function fillMine() {
  const m = $('#modal-ranking'); if (!m) return;
  const set = (slot, text) => { const x = $(`[data-slot=${slot}]`, m); if (x) x.textContent = text; };
  const p = profile.get();
  set('name', p.name || t('msg.name.none'));
  m.dataset.named = p.name ? 'true' : 'false';
  try {
    const me = await ranking.myRank();
    // 기록이 없으면 내 칸 안에 '아직 기록이 없습니다.' (사용자 지시 2026-12-02: 문구는 목록이 아니라 내 기록 칸 안으로)
    const none = !(me.pieces > 0);
    m.dataset.mineEmpty = none ? 'true' : 'false';
    const rk2 = $('[data-slot=my-rank]', m); if (rk2) rk2.hidden = none;
    set('my-rank', me.rank ? t('msg.rank.n', { n: me.rank }) : '');
    set('my-score', none ? t('ui.ranking.empty') : '');
    set('my-pieces', none ? '' : t('msg.rank.pieces', { n: me.pieces }));
    set('my-keep', none ? '' : ((me.keep ?? 1) * 100).toFixed(2) + '%');
    set('my-time', none ? '' : fmtMinSec(me.time));
    { const sc = $('[data-slot=my-score]', m); if (sc) sc.hidden = !none; }   // 아이디가 같은 줄에 있으므로 줄은 늘 보인다
  } catch (e) { console.warn('[ranking]', e); set('my-rank', t('msg.rank.none')); }
}
/** 창을 열 때마다 처음부터 (1~10위) */
export function openRanking() {
  const m = $('#modal-ranking'); if (!m) return;
  rk.gen++; rk.next = 0; rk.end = false; rk.loading = false; rk.auto = false; rk.rows = [];
  if (rk.io) rk.io.disconnect();
  const list = $('#ranking-list');
  if (list) { list.querySelectorAll('.rank-row').forEach((el) => el.remove()); list.removeAttribute('data-error'); list.removeAttribute('data-empty'); }
  { const sc = $('#ranking-scroll'); if (sc) sc.scrollTop = 0; }
  const sn = sentinel(); if (sn) { sn.removeAttribute('data-end'); sn.hidden = true; }
  const more = $('#btn-ranking-more'); if (more) more.hidden = true;   // 첫 10개를 받아 끝이 아니면 보인다
  m.hidden = false;
  fillMine();
  loadRank(PAGE_TOP);
}
function closeRanking() { const m = $('#modal-ranking'); if (m) m.hidden = true; rk.gen++; if (rk.io) rk.io.disconnect(); }
function relangRanking() {
  const list = $('#ranking-list');
  if (list) list.querySelectorAll('.rank-row').forEach((el) => { const r = rk.rows.find((x) => String(x.rank) === el.dataset.rank); if (r) fillRankRow(el, r); });
  fillMine();
}

// ───────── 내 기록 창 (키트별) ─────────
export function openRecords() { const m = $('#modal-records'); if (!m) return; fillRecords(); m.hidden = false; }
function closeRecords() { const m = $('#modal-records'); if (m) m.hidden = true; }
function fillRecords() {
  const m = $('#modal-records'); if (!m) return;
  const p = profile.get();
  const set = (slot, text) => { const x = $(`[data-slot=${slot}]`, m); if (x) x.textContent = text; };
  set('name', p.name || t('msg.name.none'));
  set('total', String(p.totalPieces));
  const list = $('#records-list'), tpl = $('#tpl-record-row'); if (!list || !tpl) return;
  list.textContent = '';
  const ids = [...KIT_ORDER.filter((id) => p.records[id]), ...Object.keys(p.records).filter((id) => !KIT_ORDER.includes(id) && KITS[id])];
  for (const id of ids) {
    const r = p.records[id]; if (!r || !(r.clears > 0 || r.pieces > 0)) continue;   // 해 본 키트만
    const frag = tpl.content.cloneNode(true); applyI18n(frag);
    const el = frag.querySelector('.record-row') || frag.firstElementChild; if (!el) continue;
    el.dataset.kit = id;
    const s = (slot, text) => { const x = $(`[data-slot=${slot}]`, el); if (x) x.textContent = text; };
    s('kit', KITS[id] ? KITS[id].name : id);
    s('time', r.bestTime !== null ? fmtDur(r.bestTime) : t('msg.record.none'));
    s('preserve', r.clears > 0 ? Math.round(r.bestPreserve * 100) + '%' : t('msg.record.none'));
    s('clears', String(r.clears));
    list.appendChild(el);
  }
  list.dataset.empty = list.childElementCount ? 'false' : 'true';
}

function refreshOpen() {
  if (isOpen('#modal-ranking')) fillMine();
  if (isOpen('#modal-records')) fillRecords();
}
/** 언어가 바뀌면 열린 창 글자를 다시 */
export function relangProfile() {
  if (isOpen('#modal-ranking')) relangRanking();
  if (isOpen('#modal-records')) fillRecords();
}

/** main.js 의 keydown 맨 앞에서 부른다. true 면 main.js 는 그 키를 무시한다 (입력 중 단축키 막기, 창 Esc) */
export function handleKey(e) {
  const tg = e.target, typing = tg && (tg.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName));
  if (isOpen('#modal-name')) {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); nameOk(); }
    else if (e.key === 'Escape') { e.preventDefault(); if (nameMode !== 'first') nameSkip(); }   // 처음 정할 때는 건너뛸 수 없다 (사용자 지시 2026-12-02: 건너뛰기 버튼 삭제)
    return true;
  }
  if (isOpen('#modal-records')) { if (e.key === 'Escape') closeRecords(); return true; }
  if (isOpen('#modal-ranking')) { if (e.key === 'Escape') closeRanking(); return true; }
  return !!typing;
}

export function initProfileUI(o) {
  deps = { ...deps, ...o };
  setInterval(sample, 250);
  document.addEventListener('visibilitychange', sample);
  // 위임 리스너: UI 마크업이 나중에 생겨도 동작
  document.addEventListener('click', (e) => {
    const c = (sel) => (e.target && e.target.closest ? e.target.closest(sel) : null);
    if (c('#btn-name-ok')) return nameOk();
    if (c('#btn-name-skip')) return nameSkip();
    if (c('#btn-name-edit, [data-action="name-edit"]')) return void openName('edit');
    if (c('#btn-nav-ranking')) return openRanking();
    if (c('#btn-nav-records')) return openRecords();
    if (c('#btn-ranking-more')) { startAuto(); return void loadRank(PAGE_MORE); }
    if (c('[data-action="ranking-close"], #btn-ranking-close')) return closeRanking();
    if (c('[data-action="records-close"], #btn-records-close')) return closeRecords();
    if (c('[data-action="name-close"]')) return nameSkip();
    if (c('#modal-ranking .rank-row[data-me="true"]')) return openRecords();   // 내 줄 → 키트별 기록 (창이 있으면)
  });
  document.addEventListener('input', (e) => {
    if (!e.target || e.target.id !== 'name-input') return;
    e.target.setCustomValidity('');
    const m = $('#modal-name'); if (m) m.removeAttribute('data-invalid');
    const err = m && $('[data-slot=error]', m); if (err) err.textContent = '';
  });
  profile.onChange(refreshOpen);
}
