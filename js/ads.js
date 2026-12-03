// 광고 (Google AdSense H5 Games Ads — Ad Placement API). 조사·준비물: docs/planning/ads_integration.md
// 사용자 결정 2026-12-02: 한 판에서 1번째·2번째로 얻은 유물의 획득 창을 닫고 다음 유물로 넘어갈 때(= 2·3번째 유물을 캐기 직전) 전면 광고(adBreak type 'next'). 마지막 유물 뒤에는 없다.
// 광고 제거 상품(store extra.noads)을 사면 adsAllowed() 가 false 가 되어 전부 꺼진다.
//
// 게시자 ID(ADS.client)가 비어 있으면 스크립트를 아예 불러오지 않고 showInterstitial() 은 바로 끝난다.
// 개발용: ?ads=mock 이면 실제 광고 대신 2초짜리 자리표시 화면 (기본은 꺼짐).
// 광고 요청에 사용자 정보(이름·이메일·저장 기록 등)를 넣지 않는다. 넘기는 것은 자리 이름(name) 뿐이다.
import * as store from './store.js';
import { t } from './i18n.js';

export const ADS = {
  client: '',            // 'ca-pub-0000000000000000' — 사용자가 AdSense 승인 뒤 채운다. 비어 있으면 광고 없음
  test: true,            // data-adbreak-test="on": 가짜 광고로 시험 (출시 전 false)
  frequencyHint: '120s', // data-ad-frequency-hint: 광고 사이 평균 최소 간격(구글 기본값 120s, 최소 30s). 첫 광고에는 적용되지 않는다
};
export const AD_AFTER_PIECES = [1, 2];    // 그 판에서 n번째로 얻은 유물의 획득 창을 닫을 때 (남은 유물이 있을 때만). 숫자만 바꾸면 [1] 이나 [2] 로 줄일 수 있다
export const AD_SKIP_FIRST_RUN = true;    // 생애 첫 발굴(완료한 키트가 하나도 없을 때)에는 띄우지 않는다 (초반 이탈 방지)
export const AD_WAIT_MS = 3000;           // 광고가 이 안에 시작하지 않으면 그냥 이어 간다
export const AD_UPSELL_EVERY = 1;         // 광고가 실제로 끝날 때마다(1) '광고 제거하기' 창. 2 = 두 번째 광고마다 (사용자 지시 2026-12-02)

const MOCK = (() => { try { return new URLSearchParams(location.search).get('ads') === 'mock'; } catch { return false; } })();
const REAL = () => /^ca-pub-\d{10,}$/.test(ADS.client);
let hooks = { pause() {}, resume() {} };
let loadP = null, shownCount = 0;

/** 게임 쪽 멈춤·복구 (main.js): pause = 소리 전체 끔, resume = 원래 소리 설정. 입력 잠금·판 시간 정지는 획득 창 뒤 판이 잠긴 채 기다리는 것으로 된다 */
export function setHooks(h) { hooks = Object.assign({ pause() {}, resume() {} }, h || {}); }
/** 광고를 띄울 수 있는 상태인가 (광고 제거를 샀거나 ID 가 없으면 false) */
export function enabled() { return store.adsAllowed() && (MOCK || REAL()); }
/** n번째로 얻은 유물의 획득 창을 닫을 때 광고를 띄울 자리인가 */
export function wantsAfter(nth, firstRun, last) { return !last && enabled() && AD_AFTER_PIECES.includes(nth) && !(AD_SKIP_FIRST_RUN && firstRun); }

/** 첫 발굴 시작 뒤에 부른다: 광고 스크립트를 그때 처음 불러온다 (홈 로딩에 영향 없게). 여러 번 불러도 한 번만 */
export function warm() {
  if (loadP || MOCK || !enabled()) return loadP;
  loadP = new Promise((resolve) => {
    try {
      window.adsbygoogle = window.adsbygoogle || [];
      window.adBreak = window.adConfig = function (o) { window.adsbygoogle.push(o); };
      const s = document.createElement('script');
      s.async = true;
      s.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=' + encodeURIComponent(ADS.client);
      s.crossOrigin = 'anonymous';
      s.dataset.adClient = ADS.client;
      s.dataset.adFrequencyHint = ADS.frequencyHint;
      if (ADS.test) s.dataset.adbreakTest = 'on';
      s.onload = () => { try { window.adConfig({ preloadAdBreaks: 'on', sound: 'on' }); } catch { /* 무시 */ } resolve(true); };
      s.onerror = () => resolve(false);   // 광고 차단기·오프라인: 광고 없이 계속
      document.head.appendChild(s);
    } catch { resolve(false); }
  });
  return loadP;
}

const delay = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));

/** 광고가 실제로 표시되고 끝났을 때 '광고 제거하기' 창을 띄울 차례인가 (안 떴거나·frequencyCapped·timeout 이면 false) */
export function upsellDue(r) {
  if (!r || !r.shown) return false;
  shownCount++;
  return store.adsAllowed() && shownCount % Math.max(1, AD_UPSELL_EVERY) === 0;
}

/**
 * 전면 광고 한 번. Promise<{shown, reason}> — 광고가 안 떴거나 실패·거절(frequencyCapped 등)돼도 반드시 끝난다.
 * 광고가 시작하면(beforeAd) hooks.pause(), 끝나면(afterAd / adBreakDone) hooks.resume().
 */
export function showInterstitial(name = 'relic', opt = {}) {
  if (!enabled()) return Promise.resolve({ shown: false, reason: 'off' });
  if (MOCK) return mockAd(opt);
  return Promise.race([warm() || Promise.resolve(false), delay(AD_WAIT_MS, false)]).then((ok) => new Promise((resolve) => {
    if (!ok || typeof window.adBreak !== 'function') { resolve({ shown: false, reason: 'notLoaded' }); return; }
    let paused = false, done = false, tm = 0;
    const resume = () => { if (paused) { paused = false; try { hooks.resume(); } catch { /* 무시 */ } } };
    // opt.holdResume: 광고가 떴으면 복구를 부른 쪽에 맡긴다(r.resume) — 광고 뒤 '광고 제거하기' 창이 닫힐 때까지 소리를 멈춘 채로
    const finish = (r) => { if (done) return; done = true; clearTimeout(tm); if (opt.holdResume && paused && r.shown) { paused = false; r.resume = once(() => hooks.resume()); } else resume(); resolve(r); };
    tm = setTimeout(() => finish({ shown: false, reason: 'timeout' }), AD_WAIT_MS);   // 광고가 시작하지 않으면 그냥 이어 간다
    try {
      window.adBreak({
        type: 'next', name,
        beforeAd() { paused = true; clearTimeout(tm); try { hooks.pause(); } catch { /* 무시 */ } tm = setTimeout(() => finish({ shown: true, reason: 'stuck' }), 120000); },
        afterAd() { if (!opt.holdResume) resume(); },
        adBreakDone(info) { finish({ shown: !!(info && info.breakStatus === 'viewed'), reason: (info && info.breakStatus) || 'done' }); },
      });
    } catch { finish({ shown: false, reason: 'error' }); }
  }));
}

/** 개발용 가짜 광고: 검정 반투명 + '광고' 글자 2초. 표준 모달이 아니고 닫기 없음 */
const once = (fn) => { let d = false; return () => { if (d) return; d = true; try { fn(); } catch { /* 무시 */ } }; };
function mockAd(opt = {}) {
  return new Promise((resolve) => {
    try { hooks.pause(); } catch { /* 무시 */ }
    const el = document.createElement('div');
    el.id = 'ad-mock'; el.setAttribute('role', 'status');
    el.style.cssText = 'position:fixed;inset:0;z-index:9999;display:grid;place-items:center;background:rgba(0,0,0,.78);color:#fff;font:600 28px/1.2 system-ui,sans-serif;letter-spacing:.08em;touch-action:none';
    el.textContent = t('ui.ad.mock');
    const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
    for (const ev of ['pointerdown', 'pointerup', 'click', 'keydown']) el.addEventListener(ev, stop, true);
    document.body.appendChild(el);
    setTimeout(() => {
      el.remove();
      const r = { shown: true, reason: 'mock' };
      if (opt.holdResume) r.resume = once(() => hooks.resume()); else { try { hooks.resume(); } catch { /* 무시 */ } }
      resolve(r);
    }, 2000);
  });
}
