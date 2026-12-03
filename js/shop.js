// 상점 화면 (#modal-shop). 상품 칸은 홈 키트 돌판 템플릿(#tpl-kit-card)을 복제해 쓴다 — 홈과 같은 그림, 같은 잠김 모양.
// 원칙(CONTRACTS 9-3 · 9-5): 필수 도구는 무료, 프리미엄 도구만 유료. 맛보기 없음. "시험 결제" 문구 없음.
// 이 파일은 그리기만 한다. 사고파는 일(store.js)과 구매 창 열기(main.js)는 넘겨받은 함수로 한다.
import { KITS } from './kits.js';
import { TOOLS, TOOL_ORDER } from './tools.js';
import { EXTRAS, EXTRA_ORDER, SLOT_OFFERS } from './store.js';
import { t, applyI18n } from './i18n.js';

const $ = (s, r = document) => r.querySelector(s);

/**
 * 상점 내용을 채운다. 열려 있을 때 다시 불러도 된다(소유·엽전·언어가 바뀔 때).
 * o = { store, won(n), priceText(item), onPick(kind, id) }
 */
export function fillShop(o) {
  const m = $('#modal-shop'), tpl = $('#tpl-kit-card');
  if (!m || !tpl || !tpl.content || !tpl.content.firstElementChild) return;
  const st = o.store;
  const wal = $('[data-slot=shop-coins]', m); if (wal) wal.textContent = o.won(st.coins());

  // 2026-12-02 사용자 결정: 상점에는 키트를 두지 않는다 (키트는 홈의 잠긴 카드에서 산다). 특별 도구 + 광고 제거만
  const items = [];
  for (const id of TOOL_ORDER) if (TOOLS[id] && TOOLS[id].premium) items.push({ kind: 'tool', id, box: '#shop-tools' });
  // 가방 칸: 남은 칸에 맞는 원화 묶음(1·2·3칸)만. 엽전으로 여는 길은 구매 창의 보조 버튼에만 있다. 다 열었으면 '보유' 한 장
  for (const of of st.slotOffers()) items.push({ kind: 'slot', id: of.sku, box: '#shop-slots' });
  if (!items.some((it) => it.kind === 'slot')) items.push({ kind: 'slot', id: 'max', box: '#shop-slots' });
  for (const id of EXTRA_ORDER) if (EXTRAS[id]) items.push({ kind: 'extra', id, box: '#shop-extras' });

  for (const sel of ['#shop-tools', '#shop-slots', '#shop-extras']) {
    const box = $(sel, m); if (!box) continue;
    const want = items.filter((it) => it.box === sel);
    // 이미 같은 상품 칸이 있으면 글자·상태만 바꾼다 (자물쇠가 풀리는 연출이 다시 그려져 끊기지 않게)
    const same = box.children.length === want.length && want.every((it, k) => box.children[k].dataset.itemId === it.kind + ':' + it.id);
    if (!same) {
      box.textContent = '';
      for (const it of want) box.appendChild(makeCard(tpl, it, o));
    }
    for (const card of box.children) labelCard(card, o);
    const sec = box.closest('.shop-sec'); if (sec) sec.hidden = !want.length;
  }
}

function makeCard(tpl, it, o) {
  const node = tpl.content.firstElementChild.cloneNode(true);
  applyI18n(node);
  node.dataset.itemId = it.kind + ':' + it.id;
  node.dataset.itemKind = it.kind;
  if (it.kind === 'kit') node.dataset.kit = it.id;
  node.dataset.stars = '0';
  const th = $('[data-slot=thumb]', node);
  if (th) {
    th.draggable = false;
    if (it.kind === 'kit') {
      const url = new URL(`assets/kits/cards/${it.id}.webp`, document.baseURI).href;
      node.style.setProperty('--card-art', `url("${url}")`);
      node.dataset.art = 'on';
      th.src = url;
    } else if (it.kind === 'tool') {
      // 그림이 아직 없는 새 도구는 main.js 가 정해 둔 대체 그림(tools.js fallbackSprite)을 준다 — 없는 파일을 요청해 404 를 내지 않게
      th.src = o.toolArt ? o.toolArt(it.id) : `assets/tools/${it.id}.webp`;
    } else if (it.kind === 'slot') {
      th.src = o.slotArt || 'assets/ui/icons/bag-slot.webp';
    } else {
      th.src = EXTRAS[it.id].art;
    }
  }
  node.addEventListener('click', () => o.onPick(it.kind, it.id, node));
  return node;
}

/** 가방 칸 상품 이름 */
export function slotName(id) {
  if (id === 'max') return t('slot.max');
  const of = SLOT_OFFERS[id];
  if (!of) return t('slot.name');   // 'next' = 고르기 화면에서 여는 '칸 하나 더'
  return t('slot.name.n', { n: of.n });
}
function nameOf(kind, id) {
  if (kind === 'kit') return KITS[id].name;
  if (kind === 'tool') return TOOLS[id].name;
  if (kind === 'slot') return slotName(id);
  return t(`extra.${id}.name`);
}
function ownsItem(st, kind, id) {
  return kind === 'kit' ? st.owns(id) : kind === 'tool' ? st.ownsTool(id) : kind === 'slot' ? id === 'max' : st.ownsExtra(id);
}

function labelCard(node, o) {
  const st = o.store, kind = node.dataset.itemKind, id = node.dataset.itemId.slice(node.dataset.itemId.indexOf(':') + 1);
  const owned = ownsItem(st, kind, id);
  const name = nameOf(kind, id);
  node.dataset.state = owned ? 'owned' : 'locked';
  // 잠긴 상품은 누르면 구매 창, 가진 키트는 누르면 발굴 시작
  node.dataset.sfx = 'open';
  node.setAttribute('aria-label', name);
  const set = (slot, text) => { const el = $(`[data-slot=${slot}]`, node); if (el) el.textContent = text; };
  set('name', name);
  set('desc', kind === 'kit' ? KITS[id].desc : kind === 'tool' ? TOOLS[id].effect : kind === 'slot' ? t('slot.effect') : t(`extra.${id}.effect`));
  set('badge', '');
  const df = $('[data-slot=difficulty]', node);
  if (df) {
    if (kind === 'kit') { const d = KITS[id].difficulty; df.textContent = t('msg.difficulty', { dots: '●'.repeat(d) + '○'.repeat(Math.max(0, 3 - d)) }); df.dataset.level = String(d); }
    else { df.textContent = ''; df.removeAttribute('data-level'); }
  }
  const th = $('[data-slot=thumb]', node); if (th) th.alt = name;
  const pr = $('[data-slot=price]', node);
  if (pr) {
    pr.hidden = false; pr.removeAttribute('title'); pr.removeAttribute('data-currency');
    const item = kind === 'kit' ? KITS[id] : kind === 'tool' ? TOOLS[id] : kind === 'slot' ? (SLOT_OFFERS[id] || {}) : EXTRAS[id];
    if (kind === 'kit' && !item.sku) { pr.textContent = t('ui.price.free'); pr.dataset.priceKind = 'free'; }
    else if (owned) { pr.textContent = t('ui.price.owned'); pr.dataset.priceKind = 'owned'; }
    else if (kind === 'kit' && item.coinPrice) { pr.textContent = o.won(item.coinPrice); pr.dataset.currency = 'coin'; pr.dataset.priceKind = 'coin'; pr.title = o.priceText(item); }
    else { pr.textContent = o.priceText(item); pr.dataset.priceKind = 'won'; }
  }
}

/** 열린 상점에서 이름판 글자 크기를 맞춘다: 한 묶음 안의 모든 이름이 같은 크기, 너무 작아지면 두 줄 (홈과 같은 규칙) */
export function fitShop() {
  const m = $('#modal-shop'); if (!m || m.hidden) return;
  const r = document.createRange();
  for (const grid of m.querySelectorAll('.shop-grid')) {
    const names = grid.querySelectorAll('.kit-card__name');
    if (!names.length || !grid.offsetParent) continue;
    grid.removeAttribute('data-name-lines');
    grid.style.setProperty('--kit-name-fit', '1');
    let s1 = 1;
    for (const n of names) {
      const av = n.clientWidth * 0.92; if (!av || !n.firstChild) continue;
      r.selectNodeContents(n);
      s1 = Math.min(s1, av / (r.getBoundingClientRect().width * 1.04));
    }
    if (s1 >= 0.682) { grid.style.setProperty('--kit-name-fit', s1.toFixed(3)); continue; }
    grid.setAttribute('data-name-lines', '2');
    let s2 = 0.86, ok = false;
    while (!ok && s2 >= 0.5) {
      grid.style.setProperty('--kit-name-fit', s2.toFixed(3));
      ok = true;
      for (const n of names) {
        if (!n.firstChild) continue;
        r.selectNodeContents(n);
        const rc = r.getClientRects(), tops = [], lh = parseFloat(getComputedStyle(n).lineHeight) || 0;
        let wmax = 0;
        for (const q of rc) { if (q.width < 0.5) continue; wmax = Math.max(wmax, q.width); if (tops.every((tp) => Math.abs(tp - q.top) > 2)) tops.push(q.top); }
        if (tops.length > 2 || tops.length * lh > n.clientHeight + 0.5 || wmax > n.clientWidth * 0.92) { ok = false; break; }
      }
      if (!ok) s2 -= 0.03;
    }
    if (!ok) { grid.removeAttribute('data-name-lines'); grid.style.setProperty('--kit-name-fit', Math.max(0.5, s1).toFixed(3)); }
  }
}
