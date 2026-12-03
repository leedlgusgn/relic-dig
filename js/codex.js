// 도감 (#modal-codex): 키트별 유물 목록. 캔 유물은 실제 그림, 못 캔 유물은 그 유물 모양 그대로의 그림자(물음표 없음).
// 유물 그림은 키트 그림(_color)에서 높이맵 덩어리(유물 하나)를 잘라 만든다 — kits.js buildKit 과 같은 규칙(384 격자, 문턱 0.014, 80칸 이상, 위에서부터 만나는 순)
// 이라 유물 번호(kit.<id>.piece.<n>)와 순서가 같다. 처음 열 때 한 번 만들고 메모리에 둔다.
import { KITS, KIT_ORDER, N } from './kits.js';
import { t } from './i18n.js';

const $ = (s, r = document) => r.querySelector(s);
const OUT = 192;                       // 잘라 낸 그림 한 변(px). 칸은 화면에서 최대 약 104px → 2배 이내
const SHADOW = 'rgba(46, 22, 8, 0.92)';
const cache = new Map();               // art 이름 → Promise<[{art, shadow}]>

function loadImage(src) {
  return new Promise((res) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => {
      if (!/\.webp$/.test(src)) { res(null); return; }
      const p = new Image(); p.onload = () => res(p); p.onerror = () => res(null); p.src = src.replace(/\.webp$/, '.png');
    };
    i.src = src;
  });
}

function readGray(img) {
  const c = document.createElement('canvas'); c.width = c.height = N;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, N, N);
  const d = g.getImageData(0, 0, N, N).data, out = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) out[i] = d[i * 4] / 255;
  return out;
}
function blur3(a) {
  const out = new Float32Array(a.length);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let s = 0, w = 0;
    for (let oy = -1; oy <= 1; oy++) {
      const yy = y + oy; if (yy < 0 || yy >= N) continue;
      for (let ox = -1; ox <= 1; ox++) {
        const xx = x + ox; if (xx < 0 || xx >= N) continue;
        const k = (ox === 0 ? 2 : 1) * (oy === 0 ? 2 : 1);
        s += a[yy * N + xx] * k; w += k;
      }
    }
    out[y * N + x] = s / w;
  }
  return out;
}

/** 높이맵 → 유물 번호 격자(-1 = 없음)와 유물별 상자 */
function pieces(heightImg) {
  const A = blur3(readGray(heightImg));
  const mask = new Uint8Array(N * N);
  for (let i = 0; i < N * N; i++) if (A[i] > 0.014) mask[i] = 1;
  const comp = new Int32Array(N * N), stack = [], area = [0];
  let nc = 0;
  for (let s = 0; s < N * N; s++) {
    if (!mask[s] || comp[s]) continue;
    const id = ++nc; let n = 0;
    comp[s] = id; stack.push(s);
    while (stack.length) {
      const i = stack.pop(), x = i % N; n++;
      if (x > 0 && mask[i - 1] && !comp[i - 1]) { comp[i - 1] = id; stack.push(i - 1); }
      if (x < N - 1 && mask[i + 1] && !comp[i + 1]) { comp[i + 1] = id; stack.push(i + 1); }
      if (i >= N && mask[i - N] && !comp[i - N]) { comp[i - N] = id; stack.push(i - N); }
      if (i < N * (N - 1) && mask[i + N] && !comp[i + N]) { comp[i + N] = id; stack.push(i + N); }
    }
    area.push(n);
  }
  const pid = new Int16Array(nc + 1).fill(-1);
  let np = 0;
  for (let c = 1; c <= nc; c++) if (area[c] >= 80) pid[c] = np++;
  const piece = new Int16Array(N * N).fill(-1), box = Array.from({ length: np }, () => ({ x0: N, y0: N, x1: 0, y1: 0 }));
  for (let i = 0; i < N * N; i++) {
    if (!mask[i]) continue;
    const p = pid[comp[i]]; if (p < 0) continue;
    piece[i] = p;
    const x = i % N, y = (i / N) | 0, b = box[p];
    if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x; if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y;
  }
  return { piece, box, n: np };
}

/** 유물 하나를 잘라 정사각형 그림 두 장(실제 그림, 그림자)으로 */
function cut(color, pc, p) {
  const b = pc.box[p], pad = 3;
  const x0 = Math.max(0, b.x0 - pad), y0 = Math.max(0, b.y0 - pad), x1 = Math.min(N - 1, b.x1 + pad), y1 = Math.min(N - 1, b.y1 + pad);
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  // 그 유물 칸만 흰색인 작은 마스크 (2칸 넓혀 가장자리 반투명 픽셀을 살린다. 다른 유물과는 13칸 이상 떨어져 있다)
  const mk = document.createElement('canvas'); mk.width = w; mk.height = h;
  const mg = mk.getContext('2d'), md = mg.createImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let on = false;
    for (let dy = -2; dy <= 2 && !on; dy++) for (let dx = -2; dx <= 2 && !on; dx++) {
      const gx = x0 + x + dx, gy = y0 + y + dy;
      if (gx >= 0 && gy >= 0 && gx < N && gy < N && pc.piece[gy * N + gx] === p) on = true;
    }
    if (on) { const k = (y * w + x) * 4; md.data[k] = md.data[k + 1] = md.data[k + 2] = 255; md.data[k + 3] = 255; }
  }
  mg.putImageData(md, 0, 0);
  const W = color.naturalWidth || color.width, sc = W / N;
  const s = Math.max(w, h), fit = OUT * 0.94 / s;
  const dw = w * fit, dh = h * fit, dx = (OUT - dw) / 2, dy = (OUT - dh) / 2;
  const art = document.createElement('canvas'); art.width = art.height = OUT;
  const g = art.getContext('2d');
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  g.drawImage(color, x0 * sc, y0 * sc, w * sc, h * sc, dx, dy, dw, dh);
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(mk, 0, 0, w, h, dx, dy, dw, dh);
  const sh = document.createElement('canvas'); sh.width = sh.height = OUT;
  const sg = sh.getContext('2d');
  sg.drawImage(art, 0, 0);
  sg.globalCompositeOperation = 'source-in';
  sg.fillStyle = SHADOW; sg.fillRect(0, 0, OUT, OUT);
  const url = (c) => { try { return c.toDataURL('image/webp', 0.86); } catch { return ''; } };
  return { art: url(art), shadow: url(sh) };
}

/** 키트의 유물 그림들 (Promise<[{art, shadow}]>). 그림이 없으면 빈 배열 */
export function pieceArts(kit) {
  if (cache.has(kit.art)) return cache.get(kit.art);
  const pr = (async () => {
    const [color, height] = await Promise.all([loadImage(`assets/kits/${kit.art}_color.webp`), loadImage(`assets/kits/${kit.art}_height.png`)]);
    if (!color || !height) return [];
    const pc = pieces(height), out = [];
    for (let p = 0; p < pc.n; p++) out.push(cut(color, pc, p));
    return out;
  })().catch((e) => { console.warn('codex', kit.id, e); return []; });
  cache.set(kit.art, pr);
  return pr;
}

/** 가장 넓은 낱말이 이름 칸보다 넓으면 모든 유물 이름 글자를 함께 줄인다(--codex-fit, 0.72 까지). 창이 보일 때만 잴 수 있다 */
export function fitCodex() {
  const m = $('#modal-codex'); if (!m || m.hidden) return;
  const list = $('#codex-kits', m); if (!list) return;
  list.style.setProperty('--codex-fit', '1');
  let k = 1;
  list.querySelectorAll('.codex-piece__name').forEach((n) => {
    const a = n.clientWidth * 0.9; if (!a) return;   // 이웃 칸 이름과 붙어 보이지 않게 10% 여유
    n.querySelectorAll('.codex-word').forEach((w) => { const ww = w.getBoundingClientRect().width; if (ww > a) k = Math.min(k, a / ww); });
  });
  if (k < 1) list.style.setProperty('--codex-fit', Math.max(0.72, Math.floor(k * 100) / 100).toFixed(2));
}

/**
 * 도감 내용을 채운다.
 * o = { rec(kitId, i) → {keep} | null, stars(kitId) → 0..3, owns(kitId) → bool }
 */
export function fillCodex(o) {
  const m = $('#modal-codex'), list = $('#codex-kits', m || document);
  if (!m || !list) return;
  list.textContent = '';
  let got = 0, total = 0;
  const jobs = [];
  for (const id of KIT_ORDER) {
    const kit = KITS[id], names = kit.pieceNames, n = names.length;
    const sec = document.createElement('section');
    sec.className = 'codex-kit'; sec.dataset.kit = id;
    sec.dataset.state = o.owns(id) ? 'owned' : 'locked';
    sec.dataset.stars = String(o.stars(id) || 0);
    const head = document.createElement('div'); head.className = 'codex-kit__head';
    const nm = document.createElement('h3'); nm.className = 'm-key codex-kit__name'; nm.textContent = kit.name;
    const stars = document.createElement('span'); stars.className = 'stars'; stars.setAttribute('aria-hidden', 'true'); stars.innerHTML = '<i></i><i></i><i></i>';
    const cnt = document.createElement('p'); cnt.className = 'm-tag codex-kit__count';
    const cs = document.createElement('span'); cnt.appendChild(cs);
    head.append(nm, stars);   // 개수 알약은 뺐다 (사용자 지시 2026-12-02)
    const ul = document.createElement('ul'); ul.className = 'codex-pieces';
    let k = 0;
    for (let i = 0; i < n; i++) {
      const r = o.rec(id, i), found = !!r;
      if (found) k++;
      const li = document.createElement('li'); li.className = 'codex-piece'; li.dataset.found = String(found); li.dataset.piece = String(i);
      const slot = document.createElement('span'); slot.className = 'codex-piece__slot';
      const img = document.createElement('img'); img.className = 'codex-piece__art'; img.draggable = false; img.decoding = 'async';
      img.alt = found ? t('msg.codex.art', { name: names[i] }) : t('msg.codex.shadow', { name: names[i] });
      slot.appendChild(img);
      const pn = document.createElement('span'); pn.className = 'm-text codex-piece__name';
      // 낱말 중간(영어의 '-' 포함)에서 줄이 바뀌지 않게 낱말마다 묶는다. 낱말이 칸보다 넓으면 fitCodex 가 글자를 줄인다
      String(names[i]).split(/(\s+)/).forEach((w) => {
        if (!w) return;
        if (/^\s+$/.test(w)) { pn.appendChild(document.createTextNode(' ')); return; }
        const s = document.createElement('span'); s.className = 'codex-word'; s.textContent = w; pn.appendChild(s);
      });
      li.append(slot); li.title = String(names[i]);   // 그림 밑 이름은 뺐다 (사용자 지시 2026-12-02). 이름은 툴팁·alt 로만
      if (false && found && typeof r.keep === 'number') {   // 보존 % 표시는 뺐다 — 획득/미획득만 보여 준다 (사용자 지시 2026-12-02)
        const kp = document.createElement('span'); kp.className = 'm-note codex-piece__keep';
        kp.textContent = t('msg.codex.keep', { p: Math.round(r.keep * 100) });
        li.appendChild(kp);
      }
      ul.appendChild(li);
    }
    cs.textContent = `${k} / ${n}`;
    got += k; total += n;
    sec.append(head, ul);
    list.appendChild(sec);
    jobs.push([kit, ul]);
  }
  requestAnimationFrame(fitCodex);
  const rate = $('[data-slot=codex-rate]', m), count = $('[data-slot=codex-count]', m);
  if (rate) rate.textContent = (total ? Math.round(got / total * 100) : 0) + '%';
  if (count) count.textContent = t('msg.codex.count', { n: got, total });
  // 그림은 키트마다 차례로 만들어 넣는다 (한꺼번에 하면 첫 열림이 끊긴다)
  (async () => {
    for (const [kit, ul] of jobs) {
      const arts = await pieceArts(kit);
      if (!ul.isConnected) return;     // 그새 다시 채워졌다
      ul.querySelectorAll('.codex-piece').forEach((li) => {
        const a = arts[+li.dataset.piece], img = $('.codex-piece__art', li);
        if (!a || !img) return;
        const src = li.dataset.found === 'true' ? a.art : a.shadow;
        if (src) img.src = src;
      });
      await new Promise((r) => setTimeout(r, 0));
    }
  })();
}
