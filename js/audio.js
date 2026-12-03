// js/audio.js — 사운드부
// 유물 발굴 ASMR 게임의 효과음 엔진. docs/CONTRACTS.md 4절의 `audio` 를 그대로 구현한다.
//
// - 의존성 없음. 샘플 파일이 없어도 Web Audio 합성만으로 모든 호출이 소리를 낸다.
// - unlock() 전에는 AudioContext 를 만들지 않고, 모든 메서드는 조용히 아무것도 하지 않는다 (예외 없음).
// - loadSamples() 가 assets/audio/sfx/manifest.json 의 실제 녹음을 불러오면, 녹음이 있는 칸은 녹음을 앞세우고
//   합성은 그 밑을 받치는 층으로만 남는다 ("샘플 교체" 참고). 불러오는 중이거나 실패하면 합성 그대로.
// - 가락·차임·음높이 있는 효과는 쓰지 않는다. 책상에서 조용히 작업하는 소리(마르고, 가깝고, 어둡게)가 목표.
// - 아주 작은 자연 앰비언스를 음악 버스로 깐다 (AMBIENCE 표, setScene).
//
// 신호 흐름
//   단발·지속음 → sfx(효과음 볼륨) → 하이패스 ─┬────────────→ sum → 하이셸프 컷 → 로우패스 → 컴프레서 → post ─┐
//                                              └→ room(짧은 컨볼루션) ─┘                                        ├→ 소프트 클립 → master(음소거) → 출력
//   앰비언스·음악 → music(음악 볼륨) → duck(완료·드러남 때 살짝 낮춤) ─────────────────────────────────────────┘
//   배경음악 재생 목록: <audio> 덱 2개 → musicBus(MUSIC_LEVEL × 장면) → loopDuck → 위의 music 으로 ('배경음악 재생 목록' 절)
//
// 음량·음색 수치는 귀로 맞춘 값이 아니라 계산으로 잡은 출발점이다. 조정은 LEVEL 과 각 표(STRIKE_MAT 등)에서 한다.
//
// 2026-12-01 리서치 측정 반영 (docs/research/audio/summary.md → docs/audio/sfx/tuning_from_research.md 에 전/후 표)
//   · 젖음: 모든 단발·지속음에 '젖음 로우패스'(wetCut)를 건다. 젖을수록 고역이 사라지고(4 kHz 위가 비는 '철퍽'),
//     700→300 Hz 로 내려가는 짧은 음형이 붙는다 (Sf3Ip1dP-8I 400~404초).
//   · 붓은 음량이 아니라 박자(초당 3~5회 '줄')와 고역 질감으로 구분한다.
//   · 스펀지·블로워만 이어지는 소리, 나머지 지속음(긁기·붓·손)은 덩어리로 끊어진다 (게이트 엔벨로프).
//   · 블로워: 0.3~0.5초 부드러운 고역 잡음, 다른 도구보다 약 15 dB 작게 (jO7OWEmfUtk 1326~1338초).
//   · 망치+정 × 석고: 0.3~0.4초 광대역 덩어리 + 타격 뒤 0.1~0.2초에 깨짐·낙하 1~2회 (2cM6d3zZ5GI 1140~1152초).

const AC = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;
const LS_MUTED = 'dig.audio.muted';
const MAX_VOICES = 72;            // 동시에 울리는 단발 소스 상한 (넘으면 새 소리를 버린다)

/** 종류별 전체 음량. 사람이 들어 보고 여기부터 조정한다. */
const LEVEL = { strike: 0.62, crumble: 0.7, loop: 0.8, chime: 0.85, ui: 0.7 };

/** 소리별 음량 다듬기 (배수). 목표 상대 음량(dB, 망치+정×석고 = 0)은 tuning_from_research.md 의 표.
 *  OfflineAudioContext 로 렌더해 잰 p95 음량이 목표에 가깝도록 맞춘 값이다. */
const TRIM = {
  dualpick: 1.9, hand: 1.0, dropper: 0.3,
  brush: 1.2, wetbrush: 1.5, pickbrush: 1.1, toothbrush: 1.0,
  air: 1.0, spray: 0.28, slide: 0.6, water: 0.25, handSweep: 0.4, handRub: 0.45, sponge: 0.55, scrape: 0.6,   // 긁는 소리가 잘 안 들린다는 사용자 지적(2026-12-02): scrape 0.35→0.6(+4.7 dB), slide 0.45→0.6, scratch 0.4→0.55
  sonic: 0.5, scratch: 0.55, scratchHit: 1.0, scribe: 0.6, steam: 0.7, laser: 0.35,
  reveal: 1.0, complete: 1.0,
};

/** 젖음(0..1) → 로우패스 차단 주파수. 마른 면 16 kHz, 흠뻑 젖으면 900 Hz (젖은 진흙 떠내기: 4 kHz 위 완전히 빔). */
const wetCut = (wet) => 16000 * Math.pow(900 / 16000, Math.pow(clamp01(wet), 0.8));

// ───────────────────────── 조율표 (TUNE) ─────────────────────────
// 도구 × 물성의 소리 성격을 정하는 핵심 값은 전부 이 표에 있다. 리서치부의 실측
// (docs/research/audio/summary.md)이 채워지면 여기만 고치면 된다. 아래쪽의 다른 표(STRIKE_MAT 등)는
// 소리의 '모양'(층의 구성·비율)이고, 음색의 위치·밝기·길이·알갱이 빈도는 이 표가 결정한다.
//
//   body        몸통 대역의 중심 주파수(Hz). 블록·책상이 울리는 낮고 둔한 소리. 타격의 '툭', 긁기의 낮은 층.
//   bodyGain    몸통 층의 세기 배수 (1 = 기준)
//   bright      순간음(갈라짐·걸림·거친 잡음)의 중심 주파수(Hz)
//   brightGain  밝은 층의 세기 배수 (1 = 기준). 낮출수록 어둡고 '가까이서 녹음한' 소리.
//   decay       꼬리가 20 dB 줄어드는 시간(초). 부스러기·잔향의 길이.
//   grain       긁을 때 초당 '걸리는' 알갱이 수 (최고 속도 기준)
//
// 근거 (2026-12-01 리서치 표, 유튜브 압축 음원의 상대값. 감쇠는 게이트 처리로 짧게 잘렸을 수 있어 하한값):
//   plaster  망치+정 쪼개기 온셋 중심 2881 Hz·4 kHz 위 23%·감쇠 277 ms (2cM6d3zZ5GI 1140), 금속 긁기 60~300 Hz 몸통 (2cM 560)
//            → bright 2400→2900, decay 0.66→0.30 (예전 0.66 은 jO7OWEmfUtk 바닥 소음에 끌려간 값이었다), body 260→220
//   softplaster  젖은 무른 석고 긁기 중심 666~892 Hz·감쇠 107~235 ms (tlSo38CS1zc) → bright 1600→1300, decay 0.60→0.22
//   clay     점토 긁기·뜯기 250 Hz 아래 78%·중심 345 Hz·감쇠 128 ms (KpWo60rmWhU 286) → brightGain 0.40→0.28, decay 0.12→0.13
//   paint    도색 껍질 뚫기: 온셋 중심 약 6 kHz 의 매우 가는 클릭 연타, 몰릴 땐 0.07~0.13초 (uREY7tBWPhU 22) → bright 4200→5200, grain 14→16
//   sand·soil·sandstone·stone·rust 는 측정이 없다 → 예전 추정값 유지 (표 옆 '추정').
const TUNE = {
  mat: {
    sand:        { body: 150, bodyGain: 0.35, bright: 3400, brightGain: 0.85, decay: 0.34, grain: 0 },    // 추정: 몸통 없이 알갱이만
    soil:        { body: 170, bodyGain: 1.30, bright: 900,  brightGain: 0.60, decay: 0.28, grain: 3 },    // 추정: 먹먹하게
    clay:        { body: 200, bodyGain: 1.30, bright: 520,  brightGain: 0.28, decay: 0.13, grain: 0.5 },  // 측정: 250 Hz 아래 78%
    plaster:     { body: 220, bodyGain: 1.60, bright: 2900, brightGain: 0.45, decay: 0.30, grain: 7 },    // 측정: 2cM6d3zZ5GI
    softplaster: { body: 210, bodyGain: 1.70, bright: 1300, brightGain: 0.38, decay: 0.22, grain: 4 },    // 측정: tlSo38CS1zc
    paint:       { body: 420, bodyGain: 0.35, bright: 5200, brightGain: 0.85, decay: 0.20, grain: 16 },   // 측정: uREY7tBWPhU (신뢰 낮음)
    sandstone:   { body: 300, bodyGain: 1.20, bright: 1500, brightGain: 0.70, decay: 0.48, grain: 9 },    // 추정: 거칠고 모래 같게
    stone:       { body: 380, bodyGain: 0.60, bright: 4000, brightGain: 0.90, decay: 0.22, grain: 3 },    // 추정: 단단하고 짧게
    rust:        { body: 340, bodyGain: 0.55, bright: 2900, brightGain: 0.90, decay: 0.26, grain: 11 },   // 추정: 마르고 얇게
    metal:       { body: 480, bodyGain: 0.45, bright: 2400, brightGain: 0.45, decay: 0.15, grain: 6 },    // 근거 없음: 얇은 금속 껍질 (compat.md D1)
    gravel:      { body: 260, bodyGain: 1.00, bright: 2200, brightGain: 0.60, decay: 0.30, grain: 4 },    // 근거 없음: 자갈
  },
  // 도구가 위 값을 어떻게 바꾸는가 (배수). 나무 도구는 더 낮고 어둡게, 못·칼은 더 가늘고 밝게.
  //   knife    둥근 조각칼 긁기 중심 159~205 Hz, 60~500 Hz 덩어리 (Sf3Ip1dP-8I 5·600) → 아주 낮고 어둡게
  //   woodchisel 나무 막대·조형 도구 긁기 중심 381~892 Hz (tlSo38CS1zc 274, jO7OWEmfUtk 600) → 어둡게
  //   dualpick 금속 촉 도구 긁기: 4~16 kHz 줄, 플라스틱보다 밝은 '칙칙' (UFfFrDoJc5k 644) → 가늘고 밝게, 몸통 작게
  //   hand     맨손: 맞비비기 60~500 Hz 기둥 (jO7OWEmfUtk 1488), 부러뜨리기 100~300 Hz + 전 대역 줄 (UFfFrDoJc5k 624)
  tool: {
    hammer:     { body: 0.80, bodyGain: 1.35, bright: 0.75, brightGain: 0.9 },
    chisel:     { body: 1.00, bodyGain: 1.00, bright: 1.00, brightGain: 1.0 },
    woodchisel: { body: 0.88, bodyGain: 1.20, bright: 0.55, brightGain: 0.55 },
    nail:       { body: 1.30, bodyGain: 0.50, bright: 1.35, brightGain: 1.1 },
    knife:      { body: 1.15, bodyGain: 0.60, bright: 1.20, brightGain: 0.95 },   // 2026-12-03 밤: 게임의 칼은 은색 금속 자루의 얇은 강철 날(스캘펄)이다. 예전 값(0.75·1.30·0.60·0.45)은 둥근 나무 자루 조각칼의 측정값이라 낮고 어두웠다 → 금속 정과 못 사이의 얇은 날 음색으로
    dualpick:   { body: 1.20, bodyGain: 0.55, bright: 1.35, brightGain: 0.95 },
    hand:       { body: 0.80, bodyGain: 1.20, bright: 0.70, brightGain: 0.60 },
    default:    { body: 1.00, bodyGain: 1.00, bright: 1.00, brightGain: 1.0 },
  },
  // 특정 조합만 따로 맞출 때: 'tool:mat' → 덮어쓸 값. 예) 'woodchisel:plaster': { decay: 0.7 }
  pair: {
    // 2026-12-03 밤: 칼을 얇은 강철 날로 바꾸면서 무른 물성(석고·흙·점토·자갈)에 찌르는 '푹'의 몸통이 4~8 dB 작아졌다 → 그 칸만 예전 몸통으로 (얇은 날이 무른 면에 박힐 때는 날이 아니라 면이 소리를 낸다)
    //   scrapeBody·scrapeBodyF = 긁기에서 쓰는 몸통 (긁기는 얇은 날 그대로 — 찌르기만 예전 몸통)
    'knife:soil': { body: 128, bodyGain: 1.69, scrapeBodyF: 196, scrapeBody: 0.78 }, 'knife:clay': { body: 150, bodyGain: 1.69, scrapeBodyF: 230, scrapeBody: 0.78 },
    'knife:softplaster': { body: 158, bodyGain: 2.21, scrapeBodyF: 242, scrapeBody: 1.02 },
    'knife:plaster': { bodyGain: 2.08, scrapeBody: 0.96 }, 'knife:sandstone': { scrapeBody: 1.2 }, 'knife:gravel': { bodyGain: 1.30, scrapeBody: 0.60 },
    // 단단하거나 알갱이 물성은 밝은 층이 예전의 2배가 되어 찌를 때 최고값이 4~9 dB 올랐다 → 밝기(주파수)는 얇은 날 그대로 두고 세기만 중간으로
    'knife:stone': { brightGain: 0.54 }, 'knife:rust': { brightGain: 0.54 }, 'knife:paint': { brightGain: 0.51 }, 'knife:sand': { brightGain: 0.43 },
  },
};

const tuned = {};
/** 도구 × 물성의 최종 조율값 (표 → 도구 배수 → 조합별 덮어쓰기). 한 번 계산해 둔다. */
function tune(tool, mat) {
  const key = tool + ':' + mat;
  let u = tuned[key];
  if (!u) {
    const m = TUNE.mat[mat] || TUNE.mat.plaster, t = TUNE.tool[tool] || TUNE.tool.default;
    u = tuned[key] = Object.assign({
      body: m.body * t.body, bodyGain: m.bodyGain * t.bodyGain,
      bright: m.bright * t.bright, brightGain: m.brightGain * t.brightGain,
      decay: m.decay, grain: m.grain,
    }, TUNE.pair[key]);
  }
  return u;
}

// ───────────────────────── 상태 ─────────────────────────
const S = {
  muted: readMuted(),
  vol: { sfx: 1, music: 1 },
  resumeAt: -1e9,                 // 마지막으로 resume 을 요청한 시각 (performance.now)
  last: { strike: -1, crumble: -1, reveal: -1, complete: -1, ui: -1, hover: -1, puff: -1, enginePuff: -1, pry: -1, acquire: -1, crack: -1, shatter: -1 },
};
let ctx = null;                   // AudioContext (unlock 전에는 null)
let G = null;                     // 마스터 그래프 노드
let B = null;                     // 공용 버퍼 (잡음·흔들림·룸 IR)
let voices = 0;                   // 현재 울리는 단발 소스 수
let textures = {};                // 물성별 알갱이 텍스처 버퍼 (필요할 때 만든다)
const OFF = { on: false };        // renderOffline() 이 OfflineAudioContext 로 바꿔 끼운 동안 true (계측 전용)

function readMuted() {
  try { return typeof localStorage !== 'undefined' && localStorage.getItem(LS_MUTED) === '1'; } catch { return false; }
}
function writeMuted(v) {
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(LS_MUTED, v ? '1' : '0'); } catch { /* 사파리 사생활 보호 모드 등 */ }
}

// ───────────────────────── 작은 도구 ─────────────────────────
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const clamp01 = (v) => (v > 0 ? (v < 1 ? v : 1) : 0);          // NaN·undefined → 0
const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
const expRange = (a, b) => a * Math.pow(b / a, Math.random());  // 주파수처럼 로그 눈금으로 고르게
const poisson = (rate) => -Math.log(1 - Math.random() * 0.999) / rate;
const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
const hz = (f) => clamp(f, 20, ctx.sampleRate * 0.45);
const pickRow = (table, id) => table[id] || table.plaster || table.default;

/** 지금 소리를 내도 되는가. resume 직후(아직 suspended)에도 예약은 허용한다. */
function usable() {
  if (!ctx || ctx.state === 'closed') return false;
  return OFF.on || ctx.state === 'running' || nowMs() - S.resumeAt < 1500;
}

// ───────────────────────── 버퍼 만들기 ─────────────────────────
/** 이음매 없이 반복되는 백색·분홍 잡음 */
function makeNoise(seconds, pink) {
  const sr = ctx.sampleRate, n = Math.floor(sr * seconds), X = 2048;
  const x = new Float32Array(n + X);
  if (pink) {                                     // Paul Kellet 의 분홍 잡음 근사
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < x.length; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
      x[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
    }
  } else for (let i = 0; i < x.length; i++) x[i] = Math.random() * 2 - 1;
  const buf = ctx.createBuffer(1, n, sr), d = buf.getChannelData(0);
  for (let j = 0; j < n; j++) d[j] = x[j + X];
  for (let i = 0; i < X; i++) {                   // 끝부분을 앞쪽 여분과 섞어 반복 지점의 '툭' 소리를 없앤다
    const w = i / X;
    d[n - X + i] = d[n - X + i] * Math.sqrt(1 - w) + x[i] * Math.sqrt(w);
  }
  return buf;
}

/** 불규칙하게 출렁이는 제어 신호(−1..1). 게인에 물려 '정적 같은 잡음'이 되지 않게 한다. 주기적이라 이음매가 없다. */
function makeWobble(seconds, rateA, rateB) {
  const sr = ctx.sampleRate, n = Math.floor(sr * seconds);
  const buf = ctx.createBuffer(1, n, sr), d = buf.getChannelData(0);
  const layer = (rate, amp) => {
    const K = Math.max(2, Math.round(seconds * rate)), k = new Float32Array(K);
    for (let i = 0; i < K; i++) k[i] = Math.random() * 2 - 1;
    for (let i = 0; i < n; i++) {
      const p = (i / n) * K, i0 = Math.floor(p), f = p - i0, c = (1 - Math.cos(f * Math.PI)) * 0.5;
      d[i] += (k[i0 % K] * (1 - c) + k[(i0 + 1) % K] * c) * amp;
    }
  };
  layer(rateA, 0.7); layer(rateB, 0.3);
  return buf;
}

/** 작은 방(책상 위) 임펄스 응답. 초기 반사 몇 개 + 빨리 어두워지는 잔향. */
function makeIR(seconds, t60, dark) {
  const sr = ctx.sampleRate, n = Math.floor(sr * seconds);
  const buf = ctx.createBuffer(2, n, sr);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr, e = Math.exp((-6.91 * t) / t60);
      const a = clamp(dark + t * 2.5 * (1 - dark), 0, 0.97);   // 시간이 갈수록 로우패스가 강해진다
      lp = lp * a + (Math.random() * 2 - 1) * (1 - a);
      d[i] = lp * e * (i < 64 ? i / 64 : 1);
    }
    for (let k = 0; k < 6; k++) {                              // 초기 반사 (2~28 ms)
      const i = Math.floor(sr * rand(0.002, 0.028));
      if (i < n) d[i] += rand(0.25, 0.6) * (Math.random() < 0.5 ? -1 : 1) * Math.exp(-k * 0.3);
    }
  }
  return buf;
}

// 알갱이 텍스처: 물성마다 "부스러기가 떨어지는 소리"의 재료. rate = 초당 알갱이 수, f = 공명 주파수 범위,
// q = 공명 선명도(높을수록 딱딱·금속성), decay = 알갱이 하나의 감쇠 시간(ms), skew = 클수록 작은 알갱이 위주.
const TEX = {
  sand:        { dur: 2.7, rate: 260, f: [2600, 7000], q: [1.5, 4], decay: [0.6, 2.2], skew: 2.2 },
  soil:        { dur: 3.1, rate: 75,  f: [700, 2800],  q: [1.2, 3], decay: [2, 6],     skew: 1.8 },
  clay:        { dur: 2.9, rate: 14,  f: [260, 800],   q: [1.2, 2.5], decay: [6, 14],  skew: 1.2 },
  plaster:     { dur: 3.3, rate: 95,  f: [1500, 5200], q: [2, 6],   decay: [0.8, 3.5], skew: 2.4 },
  softplaster: { dur: 3.0, rate: 150, f: [1300, 4200], q: [1.5, 4], decay: [0.7, 2.5], skew: 2.0 },
  paint:       { dur: 2.8, rate: 42,  f: [2800, 6500], q: [3, 8],   decay: [0.5, 1.8], skew: 1.6 },
  sandstone:   { dur: 3.2, rate: 120, f: [1100, 3800], q: [1.5, 4], decay: [1, 4],     skew: 2.0 },
  stone:       { dur: 3.4, rate: 28,  f: [2000, 6000], q: [5, 12],  decay: [1.5, 5],   skew: 1.5 },
  rust:        { dur: 3.0, rate: 85,  f: [1900, 5600], q: [4, 9],   decay: [0.7, 2.6], skew: 2.0 },
  metal:       { dur: 3.0, rate: 30,  f: [1500, 4200], q: [5, 10],  decay: [1.0, 3.0], skew: 1.8 },   // 근거 없음: 얇은 금속 부스러기
  gravel:      { dur: 3.2, rate: 26,  f: [800, 2800],  q: [2, 5],   decay: [2, 6],     skew: 1.5 },   // 근거 없음: 굵은 돌 알갱이
  bubbles:     { dur: 3.1, rate: 110, f: [900, 4200],  q: [2, 6],   decay: [1.5, 6],  skew: 2.2 },   // 가는 물줄기가 닿아 튀는 잔 방울
  // 2차 (AI 청취에서 물컵 소리가 '자갈을 긁는 소리'로 들림): 물의 핵심 단서는 기포의 공명 — 갓 생긴 기포는 감쇠하는 사인이고
  // 음높이가 위로 미끄러진다 (Minnaert 공명, van den Doel 2005 "Physically based models for liquid sounds"). 잡음 알갱이로는 물이 되지 않는다.
  water:       { dur: 3.3, rate: 45,  f: [450, 2200],  q: [2, 6],   decay: [8, 24],   skew: 1.4, chirp: [1.3, 2.0] },    // 물줄기가 닿는 방울 ('퐁·퐁' 하나하나가 들리게 성기게)
  gurgle:      { dur: 3.5, rate: 18,  f: [180, 700],   q: [2, 6],   decay: [12, 30],  skew: 1.3, chirp: [1.15, 1.5] },   // 고인 물의 낮은 꼴깍
};

function makeTexture(P) {
  const sr = ctx.sampleRate, n = Math.floor(sr * P.dur);
  const buf = ctx.createBuffer(2, n, sr), L = buf.getChannelData(0), R = buf.getChannelData(1);
  const tmp = new Float32Array(Math.ceil(sr * 0.14));
  const count = Math.round(P.rate * P.dur);
  for (let g = 0; g < count; g++) {
    const f = Math.min(expRange(P.f[0], P.f[1]), sr * 0.42);
    const tau = rand(P.decay[0], P.decay[1]) * 0.001 * sr;
    const len = Math.min(tmp.length, Math.ceil(tau * 6) + 8);
    let peak = 1e-9;
    if (P.chirp) {                                // 젖은 '뽁' / 물방울: 음높이가 미끄러지는 사인
      const f2 = f * rand(P.chirp[0], P.chirp[1]), att = Math.max(4, len * 0.12);
      let ph = 0;
      for (let i = 0; i < len; i++) {
        const k = i / len, fi = f + (f2 - f) * k;
        ph += (2 * Math.PI * fi) / sr;
        const e = (i < att ? i / att : 1) * Math.exp(-(i - att > 0 ? i - att : 0) / tau);
        tmp[i] = Math.sin(ph) * e;
        if (Math.abs(tmp[i]) > peak) peak = Math.abs(tmp[i]);
      }
    } else {                                      // 마른 알갱이: 잡음을 2극 공명기에 통과
      const q = rand(P.q[0], P.q[1]), r = Math.exp((-Math.PI * (f / q)) / sr), c = 2 * r * Math.cos((2 * Math.PI * f) / sr);
      let y1 = 0, y2 = 0;
      for (let i = 0; i < len; i++) {
        const e = (i < 3 ? (i + 1) / 4 : 1) * Math.exp(-i / tau);
        const y = (Math.random() * 2 - 1) * e + c * y1 - r * r * y2;
        y2 = y1; y1 = y; tmp[i] = y;
        if (Math.abs(y) > peak) peak = Math.abs(y);
      }
      for (let i = len - 8; i < len; i++) tmp[i] *= (len - 1 - i) / 8;   // 공명 꼬리를 부드럽게 끊는다
    }
    const amp = Math.pow(Math.random(), P.skew) / peak;
    const pan = rand(-0.7, 0.7), gl = Math.cos((pan + 1) * Math.PI * 0.25) * amp, gr = Math.sin((pan + 1) * Math.PI * 0.25) * amp;
    let pos = Math.floor(Math.random() * n);
    for (let i = 0; i < len; i++) { L[pos] += tmp[i] * gl; R[pos] += tmp[i] * gr; if (++pos >= n) pos = 0; }
  }
  // 밀도가 달라도 체감 음량이 비슷하도록 RMS 기준으로 맞추되 피크는 넘지 않게
  let pk = 1e-9, sq = 0;
  for (let i = 0; i < n; i++) { const a = Math.abs(L[i]), b = Math.abs(R[i]); if (a > pk) pk = a; if (b > pk) pk = b; sq += L[i] * L[i] + R[i] * R[i]; }
  const scale = Math.min(0.1 / Math.sqrt(sq / (2 * n) + 1e-12), 0.92 / pk);
  for (let i = 0; i < n; i++) { L[i] *= scale; R[i] *= scale; }
  return buf;
}

function texture(id) {
  const key = TEX[id] ? id : 'plaster';
  return textures[key] || (textures[key] = makeTexture(TEX[key]));
}

/** 첫 타격에서 버벅이지 않도록 텍스처를 틈틈이 미리 만든다 */
function prebuildTextures() {
  const ids = Object.keys(TEX);
  const step = () => {
    const id = ids.shift();
    if (!id || !ctx) return;
    try { texture(id); } catch { /* 무시 */ }
    setTimeout(step, 40);
  };
  setTimeout(step, 120);
}

// ───────────────────────── 마스터 그래프 ─────────────────────────
function softClipCurve() {
  // |x| ≤ 0.6 은 그대로, 그 위는 0.98 을 넘지 않게 부드럽게 눌린다 (기울기가 이어져 왜곡이 거칠지 않다)
  const N = 2049, c = new Float32Array(N), T = 0.6, LIM = 0.98;
  for (let i = 0; i < N; i++) {
    const x = (i / (N - 1)) * 2 - 1, a = Math.abs(x);
    const y = a <= T ? a : T + (LIM - T) * Math.tanh((a - T) / (LIM - T));
    c[i] = x < 0 ? -y : y;
  }
  return c;
}

function biquad(type, f, q, gainDb) {
  const b = ctx.createBiquadFilter();
  b.type = type; b.frequency.value = hz(f);
  if (q != null) b.Q.value = q;
  if (gainDb != null) b.gain.value = gainDb;
  return b;
}
function gainNode(v) { const g = ctx.createGain(); g.gain.value = v; return g; }
function panNode(pan) {
  if (!ctx.createStereoPanner) return null;       // 구형 사파리: 패닝 없이 진행
  const p = ctx.createStereoPanner(); p.pan.value = clamp(pan, -1, 1); return p;
}
function chain() { for (let i = 0; i < arguments.length - 1; i++) arguments[i].connect(arguments[i + 1]); return arguments[arguments.length - 1]; }

function buildGraph() {
  G = {};
  G.master = gainNode(S.muted ? 0 : 1);
  G.clip = ctx.createWaveShaper(); G.clip.curve = softClipCurve(); G.clip.oversample = '2x';
  G.post = gainNode(0.75);                        // 컴프레서의 자동 보정 게인(약 +4.5 dB)을 되돌린다
  G.comp = ctx.createDynamicsCompressor();
  G.comp.threshold.value = -10; G.comp.knee.value = 8; G.comp.ratio.value = 4;
  G.comp.attack.value = 0.003; G.comp.release.value = 0.12;
  G.lp = biquad('lowpass', 13000, 0.5);           // 날카로운 최고역 정리
  G.shelf = biquad('highshelf', 6000, null, -5);  // 치찰 대역을 살짝 눌러 귀를 편하게
  G.sum = gainNode(1);
  G.hp = biquad('highpass', 38, 0.7);
  G.sfx = gainNode(S.vol.sfx);
  G.room = ctx.createConvolver(); G.room.buffer = B.room;
  G.roomSend = gainNode(0.05); G.roomRet = gainNode(0.9);
  G.music = gainNode(S.vol.music);
  G.duck = gainNode(1);

  chain(G.sfx, G.hp, G.sum, G.shelf, G.lp, G.comp, G.post, G.clip, G.master, ctx.destination);
  chain(G.hp, G.roomSend, G.room, G.roomRet, G.sum);
  chain(G.music, G.duck, G.clip);
}

/** 차임 전용의 조금 긴 잔향 (처음 쓸 때 만든다) */
function hallInput() {
  if (!G.hallIn) {
    G.hallIn = gainNode(0.32);
    G.hall = ctx.createConvolver(); G.hall.buffer = makeIR(1.5, 1.25, 0.55);
    chain(G.hallIn, G.hall, G.sum);
  }
  return G.hallIn;
}

function init() {
  try { ctx = new AC({ latencyHint: 'interactive' }); } catch { ctx = new AC(); }
  buildBuffers();
  buildGraph();
  installListeners();
  prebuildTextures();
  decodePending();
}

function buildBuffers() {
  B = {
    white: makeNoise(2.0, false),
    pink: makeNoise(2.3, true),
    slow: makeWobble(5.3, 5, 13),                 // 느린 출렁임 (붓질·물)
    fast: makeWobble(2.9, 34, 87),                // 빠른 떨림 (긁기·와이어)
    room: makeIR(0.26, 0.2, 0.35),
  };
}

let listenersOn = false;
function installListeners() {
  if (listenersOn || typeof document === 'undefined') return;
  listenersOn = true;
  const wake = () => {
    if (ctx && ctx.state !== 'running' && ctx.state !== 'closed') resume();
    try { musicPrime(); } catch { /* 무시 */ }
  };
  // iOS: 전화·시리·탭 전환 뒤 'interrupted'/'suspended' 로 남는다. 다음 입력이나 복귀 때 다시 깨운다.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopLoops(); else wake();
    try { musicSync(); } catch { /* 무시 */ }       // 탭이 가려지면 음악 일시정지, 돌아오면 재개
  });
  const opt = { capture: true, passive: true };
  for (const ev of ['pointerdown', 'touchend', 'keydown']) window.addEventListener(ev, wake, opt);
  window.addEventListener('pageshow', wake);
  ctx.onstatechange = () => {
    if (OFF.on) return;
    if (ctx && ctx.state !== 'running') stopLoops();
    try { musicSync(); } catch { /* 무시 */ }
  };
}

function resume() {
  S.resumeAt = nowMs();
  try { const p = ctx.resume(); if (p && p.catch) p.catch(() => {}); } catch { /* 무시 */ }
}

// ───────────────────────── 단발음 재료 ─────────────────────────
/** 감쇠 엔벨로프: 0 → peak(선형, a초) → 0 (시정수 tau 로 지수 감쇠) */
function shape(param, t, peak, a, tau) {
  param.setValueAtTime(0, t);
  param.linearRampToValueAtTime(peak, t + a);
  param.setTargetAtTime(0, t + a, tau);
}

/** 소스를 출력에 붙이고, 끝나면 스스로 떼어 낸다 */
function launch(src, tail, o, t0, t1, offset) {
  let out = tail;
  if (o.pan != null) { const p = panNode(o.pan); if (p) { out.connect(p); out = p; } }
  out.connect(o.dest || G.sfx);
  voices++;
  src.onended = () => { voices--; try { out.disconnect(); } catch { /* 무시 */ } };
  if (offset != null) src.start(t0, offset); else src.start(t0);
  src.stop(t1);
}

/** 걸러낸 잡음 한 방. o: {t, pink, type, f, f2, sweep, q, peak, a, tau, pan, dest} */
function noiseHit(o) {
  if (voices >= MAX_VOICES || !(o.peak > 0)) return;
  const buf = o.pink ? B.pink : B.white, a = o.a != null ? o.a : 0.002;
  const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
  const flt = biquad(o.type || 'bandpass', o.f, o.q != null ? o.q : 1);
  if (o.f2) { flt.frequency.setValueAtTime(hz(o.f), o.t); flt.frequency.exponentialRampToValueAtTime(hz(o.f2), o.t + (o.sweep || o.tau * 3)); }
  const g = ctx.createGain(); shape(g.gain, o.t, o.peak, a, o.tau);
  chain(src, flt, g);
  launch(src, g, o, o.t, o.t + a + o.tau * 7, Math.random() * (buf.duration - 0.05));
}

/** 감쇠하는 사인(또는 다른 파형) 한 음. o: {t, f, f2, glide, type, peak, a, tau, pan, dest} */
function toneHit(o) {
  if (voices >= MAX_VOICES || !(o.peak > 0)) return;
  const a = o.a != null ? o.a : 0.0015;
  const osc = ctx.createOscillator(); osc.type = o.type || 'sine';
  osc.frequency.setValueAtTime(hz(o.f), o.t);
  if (o.f2) osc.frequency.exponentialRampToValueAtTime(hz(o.f2), o.t + (o.glide || o.tau * 3));
  const g = ctx.createGain(); shape(g.gain, o.t, o.peak, a, o.tau);
  osc.connect(g);
  launch(osc, g, o, o.t, o.t + a + o.tau * 7);
}

/** 알갱이 텍스처 한 줌. o: {t, mat | buf, rate, peak, a, tau, hp, lp, pan, dest} */
function texHit(o) {
  if (voices >= MAX_VOICES || !(o.peak > 0)) return;
  const buf = o.buf || texture(o.mat), a = o.a != null ? o.a : 0.006;
  const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
  src.playbackRate.value = o.rate || 1;
  let node = src;
  if (o.hp) node = chain(node, biquad('highpass', o.hp, 0.7));
  if (o.lp) node = chain(node, biquad('lowpass', o.lp, 0.7));
  const g = ctx.createGain(); shape(g.gain, o.t, o.peak, a, o.tau);
  node.connect(g);
  launch(src, g, o, o.t, o.t + a + o.tau * 7, Math.random() * (buf.duration - 0.05));
}

/** 한 사건(타격 한 번 등)의 여러 층을 같은 위치(pan)로 묶는 버스. life 초 뒤에 스스로 정리된다. */
function group(pan, life, hall, wet, cut) {
  const g = ctx.createGain();
  let out = g;
  const base = cut || 20000;
  const f = wet > 0.02 ? Math.min(wetCut(wet), base * Math.pow(0.42, wet)) : base;   // 2026-12-03: 젖으면 그 도구의 기본 차단보다 더 깎는다 (예전엔 3.2 kHz 차단에 가려 젖음 0.5 가 마름과 같았다)
  if (f < 16000) { const lp = biquad('lowpass', f, 0.6); g.connect(lp); out = lp; }   // 젖으면(또는 도구가 부드럽게 다듬으면) 고역을 깎는다
  const p = panNode(pan);
  if (p) { out.connect(p); out = p; }
  out.connect(G.sfx);
  if (hall) out.connect(hallInput());
  if (!OFF.on) setTimeout(() => { try { out.disconnect(); g.disconnect(); } catch { /* 무시 */ } }, life * 1000 + 300);
  return g;
}
/** 음악 버스를 잠깐 낮춘다 (음악부 규격 제안의 덕킹). 음악이 없으면 아무 영향도 없다. */
function duck(db, attack, hold, release) {
  if (!G) return;
  const t = ctx.currentTime, v = Math.pow(10, db / 20);
  G.duck.gain.setTargetAtTime(v, t, attack / 3);
  G.duck.gain.setTargetAtTime(1, t + attack + hold, release / 3);
}

// ───────────────────────── 타격 (strike) ─────────────────────────
// 도구 머리: 나무 망치가 도구 뒤를 치는 소리. 도구마다 성격이 뚜렷이 달라야 한다.
//   modes = [주파수, 감쇠 시정수, 세기] 의 나무 울림, click = [주파수, 세기, 감쇠] 맞닿는 순간의 짧은 잡음,
//   ring = 금속 도구의 높은 울림, plate = 판이 울리는 고정 음높이(1.8 kHz) 세기,
//   follow = 타격 뒤 0.1~0.2초에 따라오는 깨짐·낙하의 세기, poke = 손으로 찌르는 작은 타격(물성 반응 배수)
//   hammer     망치만: 낮고 굵은 '툭' + 판의 1.8 kHz 울림. 측정: 폭 0.15~0.25초, 60 Hz~1.5 kHz 몸통,
//              모든 타격의 1.7~1.9 kHz 에 밝은 점, 1~4 kHz 42% (2cM6d3zZ5GI 254~266)
//   chisel     쇠 정: 나무 '톡' 위에 쇠가 '팅'. 측정: 폭 0.3~0.4초 광대역, 4 kHz 위 23%, 덩어리 하나에 온셋 2~3개
//              (타격 → 깨짐 → 낙하, 간격 중앙 171 ms) (2cM6d3zZ5GI 1140~1152)
//   woodchisel 나무 정: 짧고 둔한 '똑', 울림 없음 (측정 없음 — chisel 의 덩어리 구조만 빌림)
//   nail       못: 몸통이 거의 없는 가늘고 높은 '틱' (측정 없음)
//   dualpick   양끝 도구의 정 끝을 손으로 찌른다 (망치 없음). 가는 송곳 찍기의 측정을 빌림:
//              250 Hz 아래 57%, 1 kHz 위 1%, 또박또박한 저역 '톡', 감쇠 149 ms, 상대 −7 dB (Sf3Ip1dP-8I 82~92)
const HEAD = {
  hammer:     { modes: [[300, 0.055, 0.55], [540, 0.035, 0.20]],                      click: [1300, 0.12, 0.005], ring: null, direct: true, plate: 1, follow: 0.5, shatter: 0.7 },
  chisel:     { modes: [[560, 0.028, 0.28], [1250, 0.016, 0.12]],                     click: [3200, 0.20, 0.0025], ring: [[2850, 0.140, 0.060], [4380, 0.100, 0.035], [6150, 0.060, 0.014]], follow: 1, shatter: 1 },
  woodchisel: { modes: [[410, 0.030, 0.42], [930, 0.018, 0.20], [1650, 0.009, 0.06]], click: [1900, 0.12, 0.004], ring: null, follow: 0.85, shatter: 0.8 },
  nail:       { modes: [[1450, 0.012, 0.16], [2300, 0.008, 0.08]],                    click: [4200, 0.20, 0.002], ring: [[4700, 0.050, 0.040], [6900, 0.030, 0.018]], follow: 0.6, shatter: 0.4 },
  knife:      { modes: [[900, 0.012, 0.10]],                                          click: [3200, 0.12, 0.003], ring: [[3300, 0.040, 0.030], [5100, 0.030, 0.015]], follow: 0.3, shatter: 0.3 },
  dualpick:   { modes: [[620, 0.010, 0.10]],                                          click: [3400, 0.05, 0.0016], ring: null, poke: 0.5, follow: 0.25, shatter: 0.3 },
  default:    { modes: [[380, 0.030, 0.18]],                                          click: [1500, 0.08, 0.004], ring: null, follow: 0.5 },
};

// 물성의 반응 (층의 모양). 주파수·꼬리 길이는 TUNE 에서 온다. 물성마다 '꼬리의 종류'가 다르다.
//   thud  = [세기, 감쇠] 둔탁한 몸통
//   crack = [Q, 세기, 감쇠, 최소 개수, 최대 개수, 퍼짐(초)] 갈라지는 소리
//   tail  = 알갱이(부스러기) 꼬리 세기
//   hiss  = [주파수, Q, 세기, 어택, 감쇠] 모래가 쏟아지는 '사아' 또는 녹이 긁히는 마른 소리
//   head  = 도구 머리 소리가 얼마나 살아남는가 (무른 물성은 충격을 먹는다)
//   ringMul = 금속 도구 울림 배수, ring = 물성 자체의 울림, squish = 젖은 뭉개짐 세기
//   plate = 망치가 판을 칠 때 1.8 kHz 고정 울림의 세기, follow = 깨짐·낙하 꼬리의 세기 (0 = 없음)
//
//   sand        충격이 거의 없고 알갱이만 쏟아진다          soil      먹먹한 '툭' + 부드러운 후두둑
//   clay        젖은 '철퍽', 꼬리 없음                       plaster   '딱' + 바스러지는 알갱이 꼬리 + 0.1~0.2초 뒤 깨짐·낙하
//   softplaster plaster 보다 무르고 가루가 많다              paint     얇고 바삭한 잔금 여러 개
//   sandstone   거친 '퍽' + 모래 같은 '사아'                 stone     단단한 '딱' + 짧은 울림, 꼬리 거의 없음
//   rust        마르고 얇은 금속성 '칙' + 비늘 가루
//   ── 2026-12-02 물성 구분 보강 (matrix.md C절: 정·나무 정·망치 타격에서 석고·무른 석고·사암·자갈이 중심 696~901 Hz 한 무리) ──
//   cutK   = 도구의 부드럽게 다듬기 로우패스(SOFT.cut)에 곱하는 물성 배수. 무른 물성은 더 어둡게, 단단하고 얇은 껍질은 덜 깎는다
//   rattle = [최소 개수, 최대 개수, 낮은 Hz, 높은 Hz, Q, 세기, 퍼짐(초)] 물성 고유의 잔 알갱이 '사그락' (사암·흙·자갈 등)
//   puff   = [세기, 대역 Hz] 무른 석고가 '퍽' 하고 가루로 꺼지는 둔한 숨 (갈라짐 대신)
//   knock  = [개수, 낮은 Hz, 높은 Hz] 자갈 알이 서로 부딪는 짧은 공명 '톡' (Q 5~7, 음높이가 들리지 않을 만큼 짧게)
//   모두 측정 없이 정한 설계값이다.
const STRIKE_MAT = {
  sand:        { thud: [0.30, 0.050], crack: null,                             tail: 0.40, head: 0.25, ringMul: 0.15, hiss: [3500, 0.5, 0.16, 0.025, 0.16], plate: 0,   follow: 0, shatter: 0, cutK: 1.35,
                 rattle: [3, 5, 4500, 8000, 1.2, 0.05, 0.12] },   // 2차: 굵은 '딱딱' 알갱이는 자갈처럼 들렸다 → 고운 '쏴' 위주
  soil:        { thud: [0.50, 0.060], crack: [0.8, 0.08, 0.020, 1, 2, 0.03],   tail: 0.22, head: 0.60, ringMul: 0.30, plate: 0.1, follow: 0.35, shatter: 0.05, cutK: 0.62,
                 rattle: [3, 5, 500, 1300, 1.6, 0.28, 0.12] },
  clay:        { thud: [0.42, 0.070], crack: null, squish: 0.9,                tail: 0,    head: 0.55, ringMul: 0.15, plate: 0,   follow: 0, shatter: 0, cutK: 0.5 },
  plaster:     { thud: [0.26, 0.045], crack: [1.0, 0.30, 0.011, 3, 6, 0.055],  tail: 0.26, head: 1.00, ringMul: 0.6,  plate: 1,   follow: 1, shatter: 0.5, cutK: 1.2 },
  softplaster: { thud: [0.32, 0.055], crack: [0.9, 0.06, 0.014, 0, 1, 0.05],   tail: 0.38, head: 0.80, ringMul: 0.4,  plate: 0.15, follow: 0.5, shatter: 0.06, cutK: 0.55,
                 puff: [0.95, 650] },   // 2차: 석고와 구분되게 갈라짐을 거의 없애고 '퍽' + 가루 꼬리
  paint:       { thud: [0.10, 0.020], crack: [2.4, 0.22, 0.004, 6, 12, 0.13],  tail: 0.10, head: 0.90, ringMul: 0.7,  plate: 0.2, follow: 0.45, shatter: 0.15, cutK: 1.35 },
  sandstone:   { thud: [0.22, 0.032], crack: [0.7, 0.22, 0.018, 2, 3, 0.04],   tail: 0.18, head: 1.05, ringMul: 1.0,  plate: 0.4, follow: 0.7, shatter: 0.25, hiss: [2600, 0.5, 0.13, 0.015, 0.16], cutK: 1.0,
                 rattle: [6, 10, 1400, 3600, 2.0, 0.16, 0.14] },
  stone:       { thud: [0.12, 0.020], crack: [1.6, 0.30, 0.003, 1, 2, 0.02],   tail: 0.06, head: 1.15, ringMul: 1.6,  plate: 0.3, follow: 0.55, shatter: 0.15, cutK: 0.75,
                 ring: [[2150, 0.100, 0.050], [3380, 0.075, 0.032], [5150, 0.045, 0.014]] },
  rust:        { thud: [0.14, 0.022], crack: [1.8, 0.16, 0.008, 2, 4, 0.05],   tail: 0.20, head: 1.05, ringMul: 1.2,  plate: 0.2, follow: 0.3, shatter: 0.1, hiss: [3000, 2.5, 0.08, 0.004, 0.05], cutK: 1.2,
                 ring: [[820, 0.050, 0.070], [1930, 0.040, 0.045], [3120, 0.030, 0.020]], rattle: [3, 6, 3000, 6000, 3, 0.08, 0.06] },
  // 근거 없음 (compat.md 2026-12-01 신규 물성). metal = 얇은 금속 껍질: 깨지지 않고 둔하게 울린다. gravel = 박힌 자갈
  metal:       { thud: [0.20, 0.030], crack: null,                             tail: 0,    head: 1.0,  ringMul: 0.5,  plate: 0,   follow: 0, shatter: 0, cutK: 1.0,
                 tin: [[900, 2400], 12, 0.05, 0.5] },
  gravel:      { thud: [0.40, 0.040], crack: [0.9, 0.12, 0.012, 1, 2, 0.04],   tail: 0.25, head: 1.0,  ringMul: 0.6,  plate: 0.15, follow: 0.6, shatter: 0.15, cutK: 0.85,
                 knock: [2, 800, 1500] },
};

const RING = 0.3;                 // 사인 울림(쇠·돌)의 세기. 맑게 울리면 '게임 효과음' 처럼 들려 크게 줄였다

/** 정 계열 타격을 부드럽게 (사용자 피드백 2026-12-01 "정으로 때리는 소리들이 너무 세고 날카로워").
 *  리서치 측정(4 kHz 위 23%)보다 낮춰도 된다는 지시에 따라 귀를 우선했다.
 *  g = 전체 음량 배수(녹음 머리 포함), cut = 이 사건 전체의 로우패스(Hz), ring = 금속 '팅' 배수,
 *  shat = 깨짐 층 세기 배수, crackF = 갈라짐 대역 주파수 배수, body = 둔탁한 '퍽·툭' 저중역 배수 */
const SOFT = {
  // 2026-12-02: 나무 망치 직접 타격의 피크가 −4.8 dBFS(녹음 머리 ×0.9 + 판 울림 + 고역 깨짐)로 다른 타격보다 10 dB 높았다 → 같은 방식으로 다듬는다
  hammer:     { g: 0.5,  cut: 4600, ring: 1,    shat: 0.55, crackF: 0.85, body: 1.25 },
  chisel:     { g: 0.4,  cut: 3200, ring: 0.25, shat: 0.45, crackF: 0.7, body: 1.6 },
  nail:       { g: 0.42, cut: 3400, ring: 0.25, shat: 0.45, crackF: 0.7, body: 1.6 },
  woodchisel: { g: 0.55, cut: 3000, ring: 1,    shat: 0.5,  crackF: 0.75, body: 1.5, headK: 0.4 },   // 2차: 녹음 머리(망치→나무 정)는 줄이고 물성 반응을 키움
  dualpick:   { g: 0.5,  cut: 3000, ring: 1,    shat: 0.5,  crackF: 0.75, body: 1.3 },
};
const NO_SOFT = { g: 1, cut: 0, ring: 1, shat: 1, crackF: 1, body: 1 };

/** 젖은 '철퍽': 700 Hz~1 kHz 에서 300 Hz 로 미끄러져 내려오는 짧은 꼬리, 감쇠 85 ms (Sf3Ip1dP-8I 400~404) */
function wetSquish(t, peak, dest) {
  if (!(peak > 0.001)) return;
  const f = rand(700, 1000);
  noiseHit({ t, pink: true, f, f2: f * rand(0.3, 0.42), sweep: 0.11, q: 2.2, peak, a: 0.006, tau: rand(0.05, 0.07), dest });
  noiseHit({ t, pink: true, type: 'lowpass', f: 220, q: 0.7, peak: peak * 0.8, a: 0.004, tau: 0.05, dest });   // 60~250 Hz 덩어리
}

// ───────────────────────── 상태 세분화 (2026-12-03, 사용자: "젖었을 때 안 젖었을 때 등 상황별로 … 소리가 다 달라야") ─────────────────────────
// 예전: 젖음 = 모든 물성에 똑같은 로우패스(16 kHz → 900 Hz) + 700→300 Hz '철퍽' 하나.
//   → 흠뻑 젖으면 11물성이 전부 같은 '먹먹한 툭'으로 모이고(암석·금속까지 먹먹해짐), 젖음 0.5 는 타격에서 마름과 구분되지 않았다.
// 지금: 물성마다 물을 먹는 방식이 다르다 (compat.js ABSORB 와 같은 구분).
//   dull = 흠뻑 젖었을 때 고역이 얼마나 죽는가 (1 = 예전처럼 900 Hz 까지, 0 = 그대로)
//   kind = 젖었을 때 새로 생기는 소리의 종류
//     'mud'    흙·진흙: '철퍽' + 도구가 빠질 때 붙었다 떨어지는 '쩍'
//     'pack'   모래: 물 먹은 모래가 꾹 눌리는 '서걱' (알갱이는 남되 굵고 낮게, 쏟아지는 '사아' 는 없다)
//     'paste'  석고·무른 석고: 가루 없이 푸석한 '퍽' + 축축한 덩어리가 떨어지는 '툭툭'
//     'slurry' 사암: 물 먹은 모래알이 갈리는 '사각' (돌 성질은 남는다)
//     'film'   암석·금속·도색·자갈·녹: 물을 먹지 않는다 → 음색은 그대로, 표면 물막이 튀는 작은 '찰'
// 단계: k = 젖은 층의 세기. 흡수 물성은 젖음 0.15 부터 올라가 0.7 에서 다 찬다 (촉촉 → 질척), 물막은 젖음에 비례.
// 모두 측정 없이 정한 설계값이다 (근거: tuning_from_research.md 의 젖은 진흙 떠내기 Sf3Ip1dP-8I 400~404 하나뿐).
const WET = {
  sand:        { absorb: 1,    dull: 0.85, kind: 'pack' },
  soil:        { absorb: 1,    dull: 1.00, kind: 'mud' },
  clay:        { absorb: 1,    dull: 1.00, kind: 'mud' },
  plaster:     { absorb: 1,    dull: 0.90, kind: 'paste' },
  softplaster: { absorb: 1,    dull: 0.95, kind: 'paste' },
  sandstone:   { absorb: 0.8,  dull: 0.65, kind: 'slurry' },
  rust:        { absorb: 0.3,  dull: 0.25, kind: 'film' },
  gravel:      { absorb: 0.15, dull: 0.18, kind: 'film' },
  stone:       { absorb: 0,    dull: 0.06, kind: 'film' },
  paint:       { absorb: 0,    dull: 0.08, kind: 'film' },
  metal:       { absorb: 0,    dull: 0.04, kind: 'film' },
};
/** 유물 재질이 물을 먹는 정도 (화석·뼈는 조금, 도자기·금속·보석은 먹지 않는다) */
const RELIC_DULL = { fossil: 0.4, stone: 0.12, ceramic: 0.06, metal: 0.03, gem: 0.03 };
/** 엔진이 넘긴 젖음(0..1)·고인 물(0..1, 선택) → 소리 상태. w = 고역을 죽이는 데 쓰는 유효 젖음, k = 젖은 층 세기 */
function wetState(mat, wet, pool) {
  const W = WET[mat] || WET.plaster, x = clamp01(num(wet, 0));
  const k = W.kind === 'film' ? x * (1 - W.absorb) : clamp01((x - 0.15) / 0.55);
  return { w: x * W.dull, k, kind: W.kind, raw: x, pool: clamp01(num(pool, 0)) };
}
/** 젖은 층이 지나는 버스의 차단 주파수(Hz). 사건 전체의 젖음 로우패스(최저 900 Hz)를 그대로 지나면 '서걱'·'찰' 이 다 깎여 종류가 구분되지 않는다 */
const WET_CUT = { mud: 1700, pack: 3400, paste: 2300, slurry: 3400, film: 5000 };
function wetBus(kind, pan, life) { return group(pan, life || 1.0, false, 0, (WET_CUT[kind] || 3000) * rand(0.92, 1.08)); }
/** 물막이 튀는 '찰': 좁은 잡음 대역이 짧게 위로 미끄러지는 방울 1~4개 + 옅은 잔 방울. 5 kHz 위는 없다 */
function filmTicks(t, a, k, dest) {
  if (!(k > 0.06) || !(a > 0.0005)) return;
  const n = 2 + Math.round(rand(0.6, 3) * k);
  for (let i = 0; i < n; i++) {
    const f = expRange(1100, 2600), tt = t + rand(0.002, 0.07);
    noiseHit({ t: tt, f, f2: f * rand(1.25, 1.6), sweep: 0.03, q: 9, peak: 0.7 * a * k * rand(0.4, 1), a: 0.002, tau: rand(0.01, 0.02), dest });
  }
  texHit({ t: t + 0.004, mat: 'bubbles', rate: rand(1, 1.3), peak: 1.0 * a * k, a: 0.004, tau: rand(0.04, 0.07), lp: 4500, dest });
  noiseHit({ t, pink: true, f: rand(500, 750), q: 1.2, peak: 0.35 * a * k, a: 0.004, tau: rand(0.02, 0.03), dest });   // 물막이 눌리는 낮은 '찹'
}
/** 젖은 층 (단발). kind 는 WET 표, a = 기준 진폭, k = 세기(0..1) */
function wetHit(kind, t, a, k, dest, power) {
  if (!(k > 0.04) || !(a > 0.0005)) return;
  const pw = 0.6 + 0.4 * power;
  if (kind === 'mud') {
    wetSquish(t, a * k, dest);
    if (k > 0.3) recPlay('squelch:mud', { t: t + rand(0, 0.02), gain: 0.9 * a * k, rate: rand(0.88, 1.12), lp: 5000, a: 0.004, r: 0.1, dest });   // 녹음: 젖은 흙·점토 '철퍽'
    if (k > 0.35) {                                                 // 도구가 빠질 때 진흙이 붙었다 놓는 '쩍' (늦게, 위로 미끄러진다)
      const ts = t + rand(0.07, 0.13), f = rand(320, 460);
      noiseHit({ t: ts, pink: true, f, f2: f * rand(1.9, 2.6), sweep: 0.06, q: 3, peak: 0.5 * a * k * pw, a: 0.025, tau: rand(0.018, 0.03), dest });
      noiseHit({ t: ts + 0.05, f: rand(1100, 1700), q: 2.5, peak: 0.16 * a * k, a: 0.0008, tau: 0.004, dest });
    }
  } else if (kind === 'pack') {                                     // 젖은 모래: 꾹 눌리는 낮은 '푹' + 굵은 알갱이 '서걱'
    noiseHit({ t, pink: true, type: 'lowpass', f: rand(260, 340), q: 0.7, peak: 0.9 * a * k, a: 0.004, tau: rand(0.035, 0.05), dest });
    const n = Math.round(rand(7, 12) * k * pw);
    for (let i = 0; i < n; i++) noiseHit({ t: t + 0.003 + Math.pow(Math.random(), 1.4) * 0.07, f: expRange(900, 2600), q: rand(2, 3.5), peak: 0.3 * a * k * rand(0.35, 1), a: 0.0008, tau: rand(0.003, 0.007), dest });
  } else if (kind === 'paste') {                                    // 젖은 석고: 푸석한 '퍽' + 축축한 덩어리 '툭툭' (가루·바삭함 없음)
    const f = rand(420, 600);
    noiseHit({ t, pink: true, f, f2: f * 0.6, sweep: 0.07, q: 1.1, peak: 0.9 * a * k, a: 0.006, tau: rand(0.04, 0.055), dest });
    let tc = t + rand(0.07, 0.12);
    const n = 1 + Math.round(rand(0.5, 2.2) * k * pw);
    for (let i = 0; i < n; i++) { noiseHit({ t: tc, pink: true, type: 'lowpass', f: rand(300, 520), q: 0.7, peak: 0.45 * a * k * rand(0.4, 1), a: 0.003, tau: rand(0.018, 0.03), dest }); tc += rand(0.04, 0.11); }
  } else if (kind === 'slurry') {                                   // 젖은 사암: 물 먹은 모래알이 갈린다
    const n = Math.round(rand(4, 7) * k * pw);
    for (let i = 0; i < n; i++) noiseHit({ t: t + 0.003 + Math.random() * 0.09, f: expRange(1200, 2600), q: rand(2.5, 4), peak: 0.28 * a * k * rand(0.35, 1), a: 0.0008, tau: rand(0.003, 0.006), dest });
    wetSquish(t + 0.004, 0.35 * a * k, dest);
  } else filmTicks(t, a, k, dest);
}
/** 고인 물(웅덩이) 위를 건드림: 낮은 '찰박' + 기포. 엔진이 pool 을 넘길 때만 난다 */
function poolHit(t, a, k, dest, soft) {
  if (!(k > 0.05) || !(a > 0.0005)) return;
  if (!soft) noiseHit({ t, pink: true, type: 'lowpass', f: rand(230, 300), q: 0.7, peak: 0.8 * a * k, a: 0.005, tau: rand(0.04, 0.06), dest });   // 물이 눌리는 낮은 몸통
  texHit({ t: t + 0.006, mat: 'water', rate: rand(0.95, 1.3), peak: 1.1 * a * k, a: 0.008, tau: rand(0.07, 0.11), lp: 4200, dest });
  if (Math.random() < 0.6) texHit({ t: t + rand(0.05, 0.12), mat: 'gurgle', rate: rand(0.9, 1.2), peak: 0.7 * a * k, a: 0.012, tau: rand(0.06, 0.1), lp: 2500, dest });
}
/** 젖은 층 (끌기·쓸기 중의 사건 하나). 다음 사건까지의 간격(초)을 돌려준다 */
function wetDrag(kind, t, a, k, dest, speed) {
  const pan = rand(-0.15, 0.15), sk = 0.55 + 0.45 * speed;
  if (kind === 'mud') {                                             // '질척': 낮게 끌리다 가끔 '쩍'
    const w = rand(0.12, 0.2), f = rand(300, 450);
    noiseHit({ t, pink: true, f, f2: f * 0.65, sweep: w, q: 1.6, peak: 0.9 * a * k, a: w * 0.35, tau: w * 0.3, pan, dest });
    if (Math.random() < 0.4) { const fs = rand(330, 460); noiseHit({ t: t + w * rand(0.8, 1.3), pink: true, f: fs, f2: fs * rand(1.9, 2.5), sweep: 0.05, q: 3, peak: 0.5 * a * k, a: 0.02, tau: 0.022, pan, dest }); }
    return rand(0.32, 0.55) / sk;
  }
  if (kind === 'pack') {                                            // 젖은 모래 '서걱'
    const n = 4 + Math.round(rand(1, 5) * k);
    for (let i = 0; i < n; i++) noiseHit({ t: t + Math.random() * 0.06, f: expRange(900, 2400), q: rand(2, 3.5), peak: 0.32 * a * k * rand(0.35, 1), a: 0.0008, tau: rand(0.003, 0.007), pan, dest });
    noiseHit({ t, pink: true, type: 'lowpass', f: rand(260, 340), q: 0.7, peak: 0.5 * a * k, a: 0.006, tau: 0.04, pan, dest });
    return rand(0.22, 0.4) / sk;
  }
  if (kind === 'paste') {                                           // 젖은 석고가 밀리는 '스윽' + 덩어리 '툭'
    const w = rand(0.1, 0.18), f = rand(480, 640);
    noiseHit({ t, pink: true, f, f2: f * 0.7, sweep: w, q: 1.0, peak: 0.75 * a * k, a: w * 0.4, tau: w * 0.3, pan, dest });
    if (Math.random() < 0.45) noiseHit({ t: t + w * rand(0.6, 1.4), pink: true, type: 'lowpass', f: rand(300, 480), q: 0.7, peak: 0.5 * a * k, a: 0.003, tau: rand(0.018, 0.028), pan, dest });
    return rand(0.3, 0.5) / sk;
  }
  if (kind === 'slurry') {
    const n = 3 + Math.round(rand(0, 3) * k);
    for (let i = 0; i < n; i++) noiseHit({ t: t + Math.random() * 0.08, f: expRange(1200, 2600), q: rand(2.5, 4), peak: 0.3 * a * k * rand(0.35, 1), a: 0.0008, tau: rand(0.003, 0.006), pan, dest });
    if (Math.random() < 0.4) wetSquish(t, 0.3 * a * k, dest);
    return rand(0.25, 0.45) / sk;
  }
  filmTicks(t, a * 0.9, k, dest);
  return rand(0.2, 0.42) / sk;
}
/** 같은 조합을 이어서 칠 때 '치는 모양'을 돌려 쓴다 (바로 앞과 같은 특수 변형은 피한다).
 *  0 가운데(기본) · 1 빗맞음(가볍고 밝게, 부스러기가 더 흩어짐) · 2 깊게(몸통이 크고 낮게) · 3 두 번 갈라짐(갈라짐이 늦게 한 번 더) */
const STRIKE_VAR = [
  { amp: 1,    body: 1,    bright: 1,   pitch: 1,    tail: 1,    crackN: 1,    spread: 1 },
  { amp: 0.82, body: 0.7,  bright: 1.1, pitch: 1.04, tail: 1.25, crackN: 0.7,  spread: 1 },
  { amp: 0.86, body: 1.18, bright: 0.9, pitch: 0.95, tail: 1.1,  crackN: 1.15, spread: 1.2 },
  { amp: 0.9,  body: 0.9,  bright: 1,   pitch: 1,    tail: 1,    crackN: 1,    spread: 2, second: true },
];
const varLast = {};
function strikeVariant(key) {
  const r = Math.random();
  let i = r < 0.4 ? 0 : r < 0.6 ? 1 : r < 0.8 ? 2 : 3;
  if (i && i === varLast[key]) i = 0;
  varLast[key] = i;
  return STRIKE_VAR[i];
}
/** 블록 바닥에 닿았다 (엔진이 info.floor 를 넘길 때): 더 깎이지 않는 얇은 바닥 너머로 작업대가 울리는 낮고 빈 '통' + 작은 되튐.
 *  튕김(단단한 물성에 헛친 소리)과 달리 표면 공명·불꽃 '깡' 이 없고, 부스러기도 없다. 측정 없는 설계값 */
function synthFloor(tool, mat, power, wet, st) {
  const t = ctx.currentTime + 0.004 + rand(0, 0.004), tip = TIP[tool] || 'wood';
  const amp = (0.35 + 0.65 * power) * LEVEL.strike * 0.5 * rand(0.85, 1.1);
  const dest = group(rand(-0.15, 0.15), 0.9, false, wet, 2600 * rand(0.9, 1.1));
  const H = HEAD[tool];
  if (H && !H.direct && !H.poke && tool !== 'knife') {             // 망치 → 정 머리는 그대로 (입력이 먹혔다는 감각)
    const SF = SOFT[tool] || NO_SOFT;
    if (!playSample('strike', tool, '*', { gain: (0.35 + 0.65 * power) * LEVEL.strike / 0.62 * SF.g * 0.6, lp: SF.cut || 8000, t })) {
      for (const m of H.modes) noiseHit({ t, pink: true, f: m[0], q: 2.5, peak: m[2] * amp * 1.2, a: 0.0012, tau: m[1], dest });
    }
  }
  const tt = t + 0.004, f0 = rand(165, 210);
  for (let i = 0; i < 2; i++) {
    const k = i ? rand(0.2, 0.32) : 1, t2 = i ? tt + rand(0.035, 0.06) : tt;
    noiseHit({ t: t2, pink: true, type: 'lowpass', f: f0, q: 0.7, peak: 1.5 * amp * k, a: 0.003, tau: rand(0.05, 0.065), dest });       // 작업대의 낮은 몸통
    noiseHit({ t: t2, pink: true, f: f0 * rand(1.9, 2.2), q: 4, peak: 0.8 * amp * k, a: 0.0015, tau: rand(0.03, 0.04), dest });          // 판이 비어 울리는 '통'
  }
  noiseHit({ t: tt, f: tip === 'steel' ? rand(1400, 1800) : tip === 'plastic' ? rand(1100, 1400) : rand(700, 950), q: 2, peak: (tip === 'steel' ? 0.28 : 0.4) * amp, a: 0.0008, tau: 0.004, dest });   // 도구 끝이 닿는 짧은 '틱'
  if (st && (st.k > 0.04 || st.pool > 0.05)) { const wd = wetBus(st.kind, rand(-0.15, 0.15)); wetHit(st.kind, tt, 0.5 * amp, st.k * 0.6, wd, power); if (st.pool > 0.05) poolHit(tt, 0.6 * amp, st.pool, wd); }
}

function synthStrike(tool, mat, power, wet, opt) {
  const R = (opt && opt.react) || '';             // 상성 반응 (compat.md). dent·crush·smear 는 갈라지지 않는다
  const mush = R === 'smear' || R === 'dent' || R === 'crush';
  const H = HEAD[tool] || HEAD.default, M = pickRow(STRIKE_MAT, mat), U = tune(tool, mat), SF = SOFT[tool] || NO_SOFT;
  // 2026-12-03 상태: st = 젖음 상태(wetState), soak = 물을 먹는 물성의 젖은 정도, depth = 파인 깊이(0 겉 ~ 1 깊은 구멍 속), V = 치는 모양 변형
  const st = (opt && opt.st) || null, soak = st && st.kind !== 'film' ? st.k : 0, depth = clamp01(num(opt && opt.depth, 0));
  const V = strikeVariant(tool + ':' + mat);
  const t = ctx.currentTime + 0.004 + rand(0, 0.005);
  const amp = (0.3 + 0.7 * Math.pow(power, 1.3)) * LEVEL.strike * rand(0.82, 1.1) * (H.poke ? TRIM.dualpick : 1) * SF.g * V.amp * (1 - 0.12 * depth) * (st && st.kind === 'film' ? 1 - 0.16 * st.k : 1);   // 매번 세기도 조금 다르게 (물막이 덮인 단단한 면은 살짝 눌린다 — 물막 층이 얹혀도 마른 타격보다 커지지 않게)
  const dry = Math.min(1 - 0.5 * wet, 1 - 0.8 * soak);   // 밝은 층에 곱한다 (촉촉한 단계부터 바삭함이 준다)
  const bright = (0.85 + 0.3 * power) * (1 - 0.3 * wet) * SF.crackF * rand(0.9, 1.08) * V.bright;   // 음색도 매번 조금씩
  const pitch = rand(0.94, 1.06) * (1 - 0.12 * wet) * V.pitch * (1 - 0.06 * depth);   // 젖으면 음이 처진다
  const big = H.direct ? 1.35 : H.poke || 1;      // 망치로 직접 치면 물성 반응이 크고, 손으로 찌르면 작다
  const tailTau = (U.decay / 2.3) * (1 - 0.55 * wet) * V.tail * (1 - 0.55 * depth);   // −20 dB 까지의 시간 → 지수 감쇠 시정수 (깊은 구멍 속은 부스러기가 멀리 흩어지지 않는다)
  const dest = group(rand(-0.16, 0.16), 1.4 + U.decay * 2.5, false, wet, (SF.cut ? SF.cut * rand(0.88, 1.12) * (M.cutK || 1) : depth > 0.05 ? 9000 : 0) * (1 - 0.5 * depth));   // 물성마다 밝기가 다르다 (암석은 1~4 kHz 가 몰려 더 깎는다)
  if ((mat === 'soil' || mat === 'clay') && !R.startsWith('bounce')) recPlay('thud:soil', { t: t + 0.002, gain: 0.5 * amp * big * (1 - 0.5 * soak), rate: (mat === 'clay' ? 0.85 : 1) * pitch, lp: (SF.cut || 7000) * (1 - 0.5 * soak) * (1 - 0.4 * depth), a: 0.003, r: 0.08, dest });   // 녹음: 흙에 '푹' 박히는 소리 (합성 위에 겹침)

  // 1) 망치가 도구(또는 물성)를 치는 나무 소리. 손으로 찌르면(poke) 망치 없이 촉이 닿는 작은 소리만
  const hm = H.direct ? 0.3 + 0.7 * M.head : M.head;   // 2차: 망치로 모래·흙을 치면 나무 '톡'이 거의 묻힌다
  if (!(opt && opt.noHead)) {                     // 녹음된 머리 소리가 있으면 합성 머리는 뺀다
    for (const m of H.modes) {
      const f = m[0] * pitch * rand(0.985, 1.015);
      toneHit({ t, f, peak: m[2] * amp * hm * 0.6, a: 0.0015, tau: m[1] * rand(0.7, 1.0), dest });
      noiseHit({ t, pink: true, f, q: 2.5, peak: m[2] * amp * hm * 1.6, a: 0.0012, tau: m[1] * rand(0.7, 1.0), dest });
    }
    noiseHit({ t, f: H.click[0] * bright * rand(0.9, 1.1), q: 0.8, peak: H.click[1] * amp * hm * Math.min(1, U.brightGain + 0.2), a: 0.0008, tau: H.click[2], dest });
    if (H.ring) {
      for (const m of H.ring) toneHit({ t, f: m[0] * pitch * rand(0.97, 1.03), peak: m[2] * amp * M.ringMul * dry * RING * SF.ring, a: 0.001, tau: m[1] * rand(0.8, 1.25) * dry, dest });
    }
  }
  // 1-0) 석고가 깨지며 나는 광대역 성분: 4 kHz 위 23%, 덩어리 폭 0.3~0.4초, 감쇠 277 ms (2cM6d3zZ5GI 1140)
  if (M.shatter && H.shatter && !mush) {
    noiseHit({ t: t + 0.001, type: SF.cut ? 'bandpass' : 'highpass', f: SF.cut ? 1500 * bright : 2200 * bright, q: 0.5, peak: M.shatter * H.shatter * SF.shat * amp * big * dry * (0.4 + 0.6 * power), a: 0.001, tau: rand(0.06, 0.08) * (1 - 0.5 * wet), dest });
  }
  // 1-1) 판의 고정 울림: 망치로 블록을 두드리면 매번 같은 1.7~1.9 kHz 가 짧게 운다 (사인이 아니라 좁은 잡음 대역이라 '삑' 이 아님)
  if (H.plate && M.plate && !mush) {
    noiseHit({ t, f: 1800 * rand(0.94, 1.06), q: 5, peak: 1.0 * amp * H.plate * M.plate * dry, a: 0.0012, tau: rand(0.025, 0.04) * dry, dest });   // 2차: Q 12·세기 4 는 석고를 '얇은 금속'처럼 들리게 했다
  }

  // 1-2) 손으로 찌르기: 250 Hz 아래가 절반을 넘는 또박또박한 저역 '톡' (가는 송곳 찍기)
  if (H.poke) noiseHit({ t, pink: true, type: 'lowpass', f: 240 * pitch, q: 0.7, peak: 0.6 * amp * U.bodyGain * (0.5 + 0.5 * M.head), a: 0.002, tau: rand(0.035, 0.05), dest });
  // 2) 물성의 몸통: 둔탁한 '툭' + 블록·책상이 낮게 울리는 꼬리
  const th = M.thud, bodyAmp = th[0] * amp * big * U.bodyGain * SF.body * V.body * (1 + 0.3 * depth), fb = U.body * pitch * (1 - 0.15 * wet);
  if (depth > 0.2) noiseHit({ t: t + 0.002, pink: true, f: rand(300, 420) * pitch, q: 3, peak: 0.9 * bodyAmp * depth, a: 0.003, tau: rand(0.04, 0.06), dest });   // 구멍 속에서 울리는 좁은 '통'
  noiseHit({ t, pink: true, type: 'lowpass', f: fb * 2.2, q: 0.7, peak: bodyAmp * 1.7, a: 0.003, tau: th[1] * rand(0.8, 1.1), dest });
  noiseHit({ t: t + 0.004, pink: true, type: 'lowpass', f: fb * 1.6, q: 0.7, peak: bodyAmp * 0.3, a: 0.006, tau: tailTau * 0.5, dest });

  // 3) 갈라짐: 짧은 잡음 여러 개가 조금씩 어긋나 터진다 (수십 ms 의 얇은 광대역 줄무늬)
  if (M.crack && !mush) {
    const c = M.crack;
    const n = Math.round(rand(c[3], c[4]) * (0.5 + 0.5 * power) * (H.poke ? 0.5 : 1) * (R === 'powder' ? 0.5 : R === 'peel' || R === 'flake' ? 0.6 : 1) * V.crackN * (1 - 0.6 * soak));
    const k0 = opt && opt.crack != null ? opt.crack : 1;
    for (let i = 0; i < Math.max(1, n); i++) {
      const first = i === 0;
      noiseHit({
        t: t + (first ? 0.0005 : rand(0.004, c[5] * V.spread)), f: U.bright * bright * (first ? 1 : rand(0.75, 1.35)), q: c[0] * rand(0.8, 1.3),
        peak: c[1] * amp * big * U.brightGain * dry * k0 * (first ? 1 : rand(0.25, 0.7)), a: 0.0008, tau: c[2] * rand(0.6, 1.5), dest,
      });
    }
    if (V.second && soak < 0.5) {                                 // 변형 3: 조금 뒤에 한 번 더 갈라진다
      const t2 = t + rand(0.04, 0.075);
      for (let i = 0; i < 2; i++) noiseHit({ t: t2 + i * rand(0.003, 0.012), f: U.bright * bright * rand(0.7, 1.2), q: c[0] * rand(0.8, 1.3), peak: c[1] * amp * big * U.brightGain * dry * k0 * rand(0.3, 0.55), a: 0.0008, tau: c[2] * rand(0.6, 1.5), dest });
    }
  }
  // 3-1) 깨짐·낙하 꼬리: 타격 뒤 0.1~0.2초에 한두 번 (덩어리 하나에 온셋 2~3개, 간격 중앙 171 ms)
  const fol = (H.follow || 0) * (M.follow || 0) * dry * clamp01((power - 0.45) / 0.4) * (mush ? 0 : R === 'powder' ? 0.5 : 1);   // 가볍게 두드리면 깨지지 않는다
  if (fol > 0.04) {
    let tf = t + rand(0.10, 0.20);
    const times = Math.random() < 0.45 ? 2 : 1;
    for (let i = 0; i < times; i++) {
      const k = fol * amp * big * (0.55 + 0.45 * power) * (i ? rand(0.35, 0.6) : rand(0.6, 0.9));
      const cn = 1 + Math.floor(Math.random() * 3);
      for (let j = 0; j < cn; j++) {                                     // 다시 갈라지는 가는 줄
        noiseHit({ t: tf + rand(0, 0.014), f: U.bright * rand(0.8, 1.5), q: rand(0.8, 1.3), peak: 0.7 * k * U.brightGain * (j ? 0.5 : 1), a: 0.0008, tau: rand(0.006, 0.016), dest });
      }
      noiseHit({ t: tf + rand(0.008, 0.03), pink: true, type: 'lowpass', f: U.body * rand(2.5, 4), q: 0.7, peak: 0.8 * k * U.bodyGain * SF.body, a: 0.002, tau: rand(0.03, 0.05), dest });   // 조각이 책상에 닿는 '톡'
      if (M.tail > 0) texHit({ t: tf, mat, rate: rand(0.8, 1.2), peak: M.tail * k * 3 * U.brightGain, a: 0.004, tau: rand(0.06, 0.1), lp: Math.min(9000, U.bright * 1.7), dest });
      tf += rand(0.06, 0.12);
    }
  }
  // 3-2) 젖은 뭉개짐: 점토는 늘, 다른 물성은 젖을수록
  // 2026-12-03: 젖은 층은 물성 종류별로 다르다 (wetHit). 상태 정보가 없으면 예전의 공통 '철퍽'
  const sq = Math.max(M.squish || 0, st ? 0 : clamp01((wet - 0.25) / 0.6), R === 'smear' ? (st && st.kind !== 'mud' ? 0.4 : 0.9) : 0);
  if (sq > 0.02) wetSquish(t + 0.004, sq * amp * big * U.bodyGain * 0.55, dest);
  if (st) {
    const wa = amp * big * clamp(U.bodyGain, 0.9, 1.4) * 0.75, wd = st.k > 0.04 || st.pool > 0.05 ? wetBus(st.kind, rand(-0.16, 0.16), 1.2) : dest;
    wetHit(st.kind, t + 0.004, wa, st.k, wd, power);
    if (st.pool > 0.05) poolHit(t + 0.003, wa, st.pool, wd);
  }
  if (M.tin && !(opt && opt.noTin)) {                             // 얇은 금속판의 짧고 둔한 울림 (좁은 잡음 대역, 사인 아님)
    for (let i = 0; i < 2; i++) noiseHit({ t, f: expRange(M.tin[0][0], M.tin[0][1]), q: M.tin[1], peak: M.tin[3] * amp * dry * (i ? 0.6 : 1) * SF.ring * 2, a: 0.001, tau: M.tin[2] * rand(0.7, 1.2), dest });
    // 2차: 잡음 대역만으로는 AI 청취에서 '솔로 긁는 소리'로 들렸다 → 얇은 판의 비조화 모드(감쇠 사인)를 옅게 더해 '통·텅' 이 되게
    const f0 = rand(430, 560) * pitch, wkk = TIP[tool] === 'wood' ? 0.7 : 1;
    [[1, 0.12, 1], [2.32, 0.08, 0.6], [4.25, 0.05, 0.35], [6.6, 0.03, 0.18]].forEach((m) => toneHit({ t, f: f0 * m[0], peak: 0.22 * amp * m[2] * dry * wkk * big, a: 0.001, tau: m[1] * rand(0.8, 1.2), dest }));
  }
  if (M.ring) {
    const wk = TIP[tool] === 'wood' ? 0.35 : 1;   // 나무 끝으로는 돌이 맑게 울지 않는다
    for (const m of M.ring) toneHit({ t, f: m[0] * rand(0.95, 1.05), peak: m[2] * amp * (0.5 + 0.5 * power) * U.brightGain * dry * RING * big * SF.ring * wk, a: 0.001, tau: m[1] * rand(0.8, 1.2), dest });
  }
  if (M.hiss) {
    const h = M.hiss;
    noiseHit({ t: t + 0.006, f: h[0] * rand(0.85, 1.15), q: h[1], peak: h[2] * amp * big * dry * rand(0.7, 1.2), a: h[3], tau: h[4] * (0.6 + 0.6 * power) * dry, dest });
  }

  // 3-3) 물성 고유 층 (2026-12-02): 잔 알갱이 '사그락', 무른 석고의 '퍽', 자갈 알의 '톡'
  if (M.rattle && !mush) {
    const r = M.rattle, n = Math.round(rand(r[0], r[1]) * (0.5 + 0.5 * power) * dry);
    for (let i = 0; i < n; i++) {
      noiseHit({ t: t + 0.006 + Math.pow(Math.random(), 1.6) * r[6] * (1 + 0.5 * power), f: expRange(r[2], r[3]) * pitch, q: r[4] * rand(0.8, 1.2), peak: r[5] * amp * big * rand(0.35, 1), a: 0.0006, tau: rand(0.002, 0.006), dest });
    }
  }
  if (M.puff && !(R === 'peel' || R === 'flake')) {
    noiseHit({ t: t + 0.004, pink: true, f: M.puff[1] * pitch * rand(0.85, 1.15), f2: M.puff[1] * 0.6, sweep: 0.08, q: 0.9, peak: M.puff[0] * amp * big * (0.5 + 0.5 * power), a: 0.006, tau: rand(0.035, 0.05) * (1 - 0.3 * wet), dest });
  }
  if (M.knock && !mush) {
    let tk = t + rand(0.004, 0.012);
    const n = M.knock[0] + (Math.random() < 0.4 ? 1 : 0);
    for (let i = 0; i < n; i++) {
      const fk = expRange(M.knock[1], M.knock[2]);
      noiseHit({ t: tk, f: fk, q: rand(5, 7), peak: 0.9 * amp * big * (i ? rand(0.35, 0.7) : 1) * dry, a: 0.0008, tau: rand(0.008, 0.014), dest });
      noiseHit({ t: tk, pink: true, type: 'lowpass', f: fk * 0.45, q: 0.7, peak: 0.35 * amp * big * (i ? 0.5 : 1), a: 0.0015, tau: 0.012, dest });
      tk += rand(0.018, 0.05);
    }
  }

  // 4) 알갱이 꼬리
  if (M.tail > 0 && !mush) {
    texHit({
      t: t + 0.012, mat, rate: rand(0.75, 1.15), peak: M.tail * amp * big * 2.4 * U.brightGain * (1 - 0.7 * wet) * (1 - 0.9 * soak) * (1 - 0.7 * depth), a: 0.008,
      tau: tailTau * (0.55 + 0.75 * power) * rand(0.8, 1.25), lp: Math.min(9000, (U.bright * 1.4 + 2500 * power) * dry), dest,
    });
  }
}

// ── 맨손 탭: 손가락으로 튀어나온 조각을 떼어 내거나 부러뜨린다 ──
//   무른 물성: 손톱으로 점토 뜯기 = 250 Hz 아래 78%, 광대역 잡음 거의 없는 둔한 '툭' (KpWo60rmWhU 286~298)
//   단단한 쪽: 석고 블록 부러뜨리기 = 불규칙한 '딱' + 0.3초 구르는 소리, 100~300 Hz + 전 대역 줄 (UFfFrDoJc5k 624~636)
//   '딱' 의 폭은 조립 클릭 20~40 ms (BGZaBqxqeU0 1975) 를 빌렸다.
//   snap = 부러지는 '딱', dull = 100~300 Hz 둔한 몸통, roll = 떨어진 조각이 구르는 소리, squish = 젖은 뭉개짐
const HAND_MAT = {
  sand:        { snap: 0,    dull: 0.35, roll: 0,   grain: 0.6 },
  soil:        { snap: 0.15, dull: 1.0,  roll: 0.3, grain: 0.4 },
  clay:        { snap: 0,    dull: 0.9,  roll: 0,   grain: 0, squish: 0.8 },
  plaster:     { snap: 1.0,  dull: 0.5,  roll: 1.0, grain: 0.3 },
  softplaster: { snap: 0.6,  dull: 0.8,  roll: 0.7, grain: 0.4 },
  paint:       { snap: 0.8,  dull: 0.2,  roll: 0.4, grain: 0.2 },
  sandstone:   { snap: 0.8,  dull: 0.5,  roll: 0.9, grain: 0.4 },
  stone:       { snap: 0.25, dull: 0.3,  roll: 0.2, grain: 0 },
  rust:        { snap: 0.5,  dull: 0.3,  roll: 0.3, grain: 0.3 },
  metal:       { snap: 0,    dull: 0.3,  roll: 0,   grain: 0 },
  gravel:      { snap: 0.2,  dull: 0.6,  roll: 1.0, grain: 0.2 },
};

function synthHand(mat, power, wet, st) {
  const H = pickRow(HAND_MAT, mat), U = tune('hand', mat);
  const t = ctx.currentTime + 0.004 + rand(0, 0.006);
  const amp = (0.35 + 0.65 * power) * LEVEL.strike * TRIM.hand * rand(0.85, 1.1);
  const dry = Math.min(1 - 0.6 * wet, 1 - 0.8 * (st && st.kind !== 'film' ? st.k : 0));
  const dest = group(rand(-0.18, 0.18), 1.2, false, wet);
  noiseHit({ t, pink: true, f: rand(1100, 1700), q: 0.8, peak: 0.05 * amp, a: 0.008, tau: 0.02, dest });   // 손끝이 닿는 살갗 소리
  const ts = t + rand(0.025, 0.07);               // 손가락에 힘이 들어가는 짧은 지연 뒤에 떨어진다
  const snap = H.snap * dry;
  if (snap > 0.05) {
    noiseHit({ t: ts, f: U.bright * rand(1.3, 1.9), q: 0.9, peak: 0.6 * amp * snap, a: 0.0006, tau: rand(0.004, 0.009), dest });
    noiseHit({ t: ts + rand(0.003, 0.012), f: U.bright * rand(0.8, 1.2), q: 1.2, peak: 0.28 * amp * snap, a: 0.0006, tau: rand(0.003, 0.007), dest });
  }
  noiseHit({ t: ts, pink: true, type: 'lowpass', f: rand(260, 380) * (1 - 0.2 * wet), q: 0.7, peak: 1.3 * amp * (H.dull + 0.3 * H.snap), a: 0.003, tau: rand(0.03, 0.05), dest });
  if (H.grain > 0) texHit({ t: ts + 0.005, mat, rate: rand(0.8, 1.1), peak: H.grain * amp * 0.9 * dry, a: 0.006, tau: rand(0.05, 0.09), lp: Math.min(8000, U.bright * 2), dest });
  const roll = H.roll * dry;
  if (roll > 0.05) {                              // 떼어 낸 조각이 굴러간다: 0.3초 동안 간격이 줄며 잦아드는 '톡톡'
    let tr = ts + rand(0.06, 0.11), gap = rand(0.065, 0.09), k = 1;
    const n = 3 + Math.floor(Math.random() * 4);
    for (let i = 0; i < n && tr < ts + 0.42; i++) {
      noiseHit({ t: tr, f: expRange(1800, 4200), q: rand(2, 4), peak: 0.22 * amp * roll * k, a: 0.0008, tau: rand(0.003, 0.008), dest });
      noiseHit({ t: tr, pink: true, type: 'lowpass', f: rand(500, 900), q: 0.7, peak: 0.3 * amp * roll * k, a: 0.0015, tau: 0.012, dest });
      tr += gap * rand(0.7, 1.2); gap *= 0.82; k *= rand(0.65, 0.85);
    }
  }
  const sq = Math.max(H.squish || 0, st ? 0 : clamp01((wet - 0.25) / 0.6));
  if (sq > 0.02) wetSquish(ts, sq * amp * 0.6, dest);
  if (st && (st.k > 0.04 || st.pool > 0.05)) { const wd = wetBus(st.kind, rand(-0.18, 0.18)); wetHit(st.kind, ts, 0.6 * amp, st.k, wd, power); if (st.pool > 0.05) poolHit(ts, 0.5 * amp, st.pool, wd); }
}

// ── 스포이드 물방울 하나 ──
//   측정: 40~100 ms 의 4~16 kHz 클릭 + 800 Hz~1 kHz 의 작은 점, 감쇠 43 ms, 간격 0.9~3.3초 불규칙,
//   그 영상에서 가장 작은 소리 (Sf3Ip1dP-8I 787~799). 유리병 붓기의 '내려가는 점'(352~361)도 같은 모양.
//   마른 면 = '톡' (클릭이 앞서고 점은 작게, 흡수되는 둔한 소리), 젖은 면 = '퐁' (점이 또렷하고 조금 길다).
//   떨어지는 높이를 매번 랜덤으로: 높을수록 크고 클릭이 밝고 점이 조금 낮다.
const p_clay = (mat) => mat === 'clay' || mat === 'soil';
function synthDrop(mat, power, wet) {
  const h = Math.random();
  const t = ctx.currentTime + 0.004 + rand(0, 0.01);
  const W = pickRow(WATER_MAT, mat);
  const pool = Math.max(clamp01((wet - 0.2) / 0.5) * (1 - 0.5 * W.absorb), W.absorb < 0.15 ? 0.45 : 0);   // 물이 고여 있을수록 '퐁', 비흡수면(금속·도색·돌)은 맺히는 '똑' (compat 17)
  const amp = LEVEL.strike * TRIM.dropper * (0.6 + 0.4 * power) * (0.65 + 0.6 * h) * rand(0.9, 1.1);
  const dest = group(rand(-0.25, 0.25), 0.6);
  noiseHit({ t, f: Math.min(9000, W.sf * 1.6) * rand(0.85, 1.15) * (0.9 + 0.2 * h), q: 1.4, peak: amp * 0.2 * (1 - 0.45 * pool), a: 0.0005, tau: rand(0.002, 0.004) * (1 + pool), dest });   // 클릭 (2차: 물성마다 대역이 다르다)
  if (W.ring) noiseHit({ t: t + 0.001, f: rand(2400, 3200), q: 18, peak: amp * 0.35 * W.ring, a: 0.001, tau: rand(0.04, 0.07), dest });   // 금속판 '팅'
  if (W.gur > 1 || p_clay(mat)) noiseHit({ t: t + 0.003, pink: true, f: rand(400, 650), f2: 300, sweep: 0.04, q: 2, peak: amp * 0.3, a: 0.003, tau: 0.03, dest });   // 진흙 '뽁'
  const f = rand(820, 1050) * (1.08 - 0.16 * h);
  // 3차: 순수 사인 점은 AI 청취에서 '전자음 물방울'로 들렸다 → 좁은 잡음 대역 + 아주 옅은 사인
  // 물방울이 물(또는 젖은 면)에 떨어지면 갇힌 기포가 '퐁' 하고 음높이가 올라간다 (Minnaert) — 클릭보다 이것이 주인공
  const fb = f * rand(1.0, 1.4);                                   // 갓 생긴 기포의 공명 (0.8~1.5 kHz) — 높고 짧으면 '전자 클릭'으로 들렸다
  noiseHit({ t: t + 0.003, f: fb, f2: fb * rand(1.3, 1.6), sweep: 0.05, q: 10, peak: amp * (0.08 + 0.15 * pool), a: 0.003, tau: 0.02 + 0.02 * pool, dest });
  toneHit({ t: t + 0.004, f: fb, f2: fb * rand(1.4, 1.8), glide: 0.06, peak: amp * (0.15 + 0.35 * pool), a: 0.003, tau: 0.035 + 0.03 * pool, dest });   // 올라가는 '퐁'
  if (pool > 0.3) texHit({ t: t + 0.02, mat: 'water', rate: rand(1.2, 1.5), peak: amp * 0.6 * pool, a: 0.004, tau: 0.05, lp: 5000, dest });   // 고인 물이 살짝 출렁
  noiseHit({ t: t + 0.001, pink: true, type: 'lowpass', f: W.f * 0.45, q: 0.7, peak: amp * 0.3 * (1 - pool), a: 0.001, tau: 0.012, dest });   // 마른 면: 스며드는 둔한 소리 (물성마다 높이가 다르다)
  if (W.absorb > 0.55 && pool < 0.3) texHit({ t: t + 0.006, mat: 'sand', rate: rand(1.2, 1.5), peak: amp * 0.35 * W.absorb, a: 0.004, tau: 0.04, hp: 3000, lp: 8000, dest });   // 모래·흙·사암: 물이 스며드는 '치'
  if (pool > 0.25) texHit({ t: t + 0.008, mat: 'bubbles', rate: rand(1, 1.3), peak: amp * 0.5 * pool, a: 0.003, tau: 0.03, lp: 6000, dest });   // 고인 물이 살짝 튐
}

// ───────────────────────── 부스러기 (crumble) ─────────────────────────
// g = 음량, chunk = 큰 조각이 바닥에 '톡' 떨어지는 소리의 양
const CRUMBLE_MAT = {
  sand: { g: 0.9, chunk: 0 }, soil: { g: 0.9, chunk: 0.4 }, clay: { g: 0.6, chunk: 0.2 },
  plaster: { g: 1.0, chunk: 1.0 }, softplaster: { g: 0.9, chunk: 0.6 }, paint: { g: 0.7, chunk: 0 },
  sandstone: { g: 1.0, chunk: 0.8 }, stone: { g: 0.9, chunk: 1.0 }, rust: { g: 0.8, chunk: 0.1 },
};

function synthCrumble(mat, amount, wet, opt) {
  const tx = opt && opt.noTex ? 0 : 1;            // 녹음된 부스러기가 있으면 합성 알갱이는 빼고 큰 조각 소리만 낸다
  const C = pickRow(CRUMBLE_MAT, mat), U = tune('default', mat);
  const t = ctx.currentTime + 0.03 + rand(0, 0.02);   // 타격 직후에 떨어지기 시작
  const st = (opt && opt.st) || null, soak = st && st.kind !== 'film' ? st.k : 0;   // 2026-12-03: 젖은 흙·모래·석고는 가루로 흩어지지 않고 덩어리로 '툭' 떨어진다
  const depth = clamp01(num(opt && opt.depth, 0));
  const pan = rand(-0.2, 0.2), dry = Math.min(1 - 0.6 * wet, 1 - 0.85 * soak) * (1 - 0.45 * depth);
  const large = Math.random() < 0.1 ? 1.5 : 1;    // 가끔 유난히 크게 무너진다
  const lvl = C.g * LEVEL.crumble * rand(0.8, 1.15) * large;
  const rp = mat === 'gravel' ? 'crumble:gravel' : mat === 'sand' ? 'crumble:sand' : mat === 'stone' && amount > 0.5 ? 'crumble:stone' : null;
  if (rp) recPlay(rp, { t: t + rand(0, 0.05), gain: (0.25 + 0.9 * amount) * lvl * dry * (mat === 'stone' ? 0.4 : 1.2), rate: rand(0.9, 1.1), lp: Math.min(8000, wetCut(wet)) * (1 - 0.4 * depth), len: 0.35 + 0.9 * amount, offset: mat === 'sand', a: 0.006, r: 0.15, pan });   // 녹음: 자갈 달그락·모래 사르르·돌 우르르
  texHit({
    t, mat, rate: rand(0.75, 1.15), pan,
    peak: tx * (0.25 + 1.9 * Math.pow(amount, 0.8)) * lvl * U.brightGain * dry, a: 0.008,
    tau: (U.decay / 2.3) * (0.3 + 0.9 * amount) * rand(0.8, 1.25) * large * dry, lp: Math.min(9500, (U.bright * 1.3 + 3500 * amount) * dry, wetCut(wet)),
  });
  if (large > 1) texHit({ t: t + rand(0.08, 0.2), mat, rate: rand(0.7, 0.9), pan: -pan, peak: tx * 0.8 * amount * lvl * U.brightGain * dry, a: 0.02, tau: (U.decay / 2.3) * 0.6, lp: U.bright * 1.2 });
  const chunks = Math.round(C.chunk * amount * rand(1.5, 4.5) * large);
  for (let i = 0; i < chunks; i++) {              // 큰 조각이 책상에 닿는 소리 (낮고 둔하게)
    const tc = t + rand(0.03, 0.12 + 0.3 * amount), k = rand(0.4, 1);
    noiseHit({ t: tc, f: expRange(U.body * 1.5, U.body * 4), q: rand(2, 4), peak: 0.2 * k * lvl, a: 0.001, tau: rand(0.012, 0.03), pan: pan + rand(-0.2, 0.2) });
    noiseHit({ t: tc, pink: true, type: 'lowpass', f: U.body * rand(1.5, 2.2), q: 0.7, peak: 0.3 * k * lvl * U.bodyGain, a: 0.002, tau: 0.03, pan });
  }
  // 2026-12-03 양·상태별 층
  if (amount > 0.6 && C.chunk >= 0.4 && soak < 0.5) {              // 큰 덩어리가 떨어져 나감: 굵은 '툭' + 두세 번 구르며 잦아든다
    let tb = t + rand(0.05, 0.12), kb = 1, gap = rand(0.07, 0.1);
    const nb = 2 + Math.floor(Math.random() * 2), fb = U.body * rand(1.6, 2.1);
    for (let i = 0; i < nb; i++) {
      noiseHit({ t: tb, pink: true, type: 'lowpass', f: fb, q: 0.7, peak: 0.34 * lvl * Math.min(1.3, U.bodyGain) * kb, a: 0.002, tau: rand(0.03, 0.045), pan });
      noiseHit({ t: tb, f: expRange(U.body * 2.5, U.body * 5), q: rand(2.5, 4), peak: 0.16 * lvl * kb, a: 0.001, tau: rand(0.01, 0.02), pan });
      tb += gap * rand(0.8, 1.2); gap *= 0.75; kb *= rand(0.4, 0.6);
    }
  }
  if (soak > 0.25) {                                               // 축축한 덩어리: 흩어지는 가루 대신 낮고 짧은 '툭' 몇 개
    const dest = wetBus(st.kind, pan);
    const nc = 1 + Math.round(amount * 3 * rand(0.6, 1.3));
    for (let i = 0; i < nc; i++) {
      const tc = t + rand(0.02, 0.1 + 0.25 * amount), kc = rand(0.45, 1) * soak;
      noiseHit({ t: tc, pink: true, type: 'lowpass', f: rand(200, 340), q: 0.7, peak: 0.42 * lvl * kc, a: 0.003, tau: rand(0.025, 0.04), dest });
      if (st.kind === 'mud') wetSquish(tc, 0.18 * lvl * kc, dest);
      else if (st.kind === 'pack' || st.kind === 'slurry') for (let j = 0; j < 3; j++) noiseHit({ t: tc + rand(0, 0.03), f: expRange(900, 2400), q: 3, peak: 0.1 * lvl * kc, a: 0.0008, tau: 0.004, dest });
    }
  }
  if (st && st.kind === 'film' && st.k > 0.1) filmTicks(t + rand(0.04, 0.12), 0.3 * lvl, st.k, group(pan, 0.8, false, 0, 4500));   // 젖은 돌·금속 조각이 물막 위에 떨어진다
  if (st && st.pool > 0.05) poolHit(t + rand(0.05, 0.14), 0.35 * lvl * (0.5 + 0.5 * amount), st.pool, group(pan, 1.0, false, 0, 4500));   // 고인 물에 '퐁당'
}

// ───────────────────────── 드러남·완료·UI ─────────────────────────
// 차임·반짝임·멜로디는 쓰지 않는다. 책상에서 조용히 작업하는 사람의 소리만.

/** 작은 돌 조각이 구르다 멈추는 소리: 간격이 줄며 잦아드는 마른 '톡톡' (음높이 없음).
 *  맨손 부러뜨리기 측정의 '0.3초 구르는 소리'(UFfFrDoJc5k 624~636)를 빌렸다. */
function rollPebbles(t, peak, dest, n) {
  let tr = t, gap = rand(0.08, 0.11), k = 1;
  for (let i = 0; i < n; i++) {
    noiseHit({ t: tr, f: expRange(1500, 3200), q: rand(2.5, 4), peak: 0.6 * peak * k, a: 0.0008, tau: rand(0.004, 0.009), dest });
    noiseHit({ t: tr, pink: true, type: 'lowpass', f: rand(450, 800), q: 0.7, peak: 0.8 * peak * k, a: 0.0015, tau: 0.014, dest });
    tr += gap * rand(0.75, 1.2); gap *= 0.8; k *= rand(0.7, 0.88);
  }
}

/** 유물 조각이 드러남: 덮고 있던 작은 조각이 굴러 떨어지는 소리 + 부드러운 저음 '툭' + 가루가 가라앉는 소리.
 *  반짝임·차임 같은 장난감 음색은 쓰지 않는다. */
function synthReveal() {
  const t = ctx.currentTime + 0.01, L = LEVEL.chime * TRIM.reveal;
  const dest = group(rand(-0.25, 0.25), 1.0);
  noiseHit({ t, pink: true, type: 'lowpass', f: rand(160, 220), q: 0.7, peak: 0.5 * L, a: 0.006, tau: rand(0.06, 0.09), dest });
  rollPebbles(t + rand(0.03, 0.06), 0.28 * L, dest, 4 + Math.floor(Math.random() * 3));
  texHit({ t: t + 0.02, mat: 'softplaster', rate: rand(0.7, 0.9), peak: 0.2 * L, a: 0.04, tau: rand(0.1, 0.15), lp: 3000, dest });
}

/** 발굴 완료: 다 꺼낸 유물을 천 위에 내려놓는 부드러운 저음 + 작은 조각 몇 개가 구르고,
 *  손바닥으로 남은 가루를 한 번 쓸어낸다 (맨손 쓸기 측정: 0.2~0.3초 '쏴', tlSo38CS1zc 1694). 가락 없음 */
function synthComplete() {
  const t = ctx.currentTime + 0.03, L = LEVEL.chime * TRIM.complete;
  const dest = group(0, 2.5);
  noiseHit({ t, pink: true, type: 'lowpass', f: 140, q: 0.7, peak: 0.9 * L, a: 0.012, tau: 0.12, dest });        // 천 위라 어택이 느린 낮은 몸통
  noiseHit({ t: t + 0.004, pink: true, type: 'lowpass', f: 420, q: 0.7, peak: 0.25 * L, a: 0.006, tau: 0.04, dest });
  rollPebbles(t + 0.12, 0.3 * L, dest, 5 + Math.floor(Math.random() * 3));
  playSample('crumble', '*', 'stone', { gain: 0.3 * L, t: t + 0.15, dur: 0.45, lp: 4500 });   // 녹음된 자갈 소리가 있으면 살짝 겹친다
  noiseHit({ t: t + 0.75, pink: true, f: 1800, f2: 900, sweep: 0.35, q: 0.6, peak: 0.22 * L, a: 0.09, tau: 0.12, dest });
  texHit({ t: t + 0.78, mat: 'softplaster', rate: 0.8, peak: 0.22 * L, a: 0.05, tau: 0.15, lp: 3000, dest });
  duck(-3, 0.1, 1.2, 1.5);
}

// ───────────────────────── 상성 (compat.md, CONTRACTS §4 '상성 정보', 2026-12-01) ─────────────────────────
// 모두 측정 없이 정한 소리다(참고 영상에 이런 '헛침'은 없다). compat.md 5.2 의 설명을 따르고,
// 사용자가 "정 소리가 세고 날카롭다"고 한 것을 반영해 튕김은 보통 타격보다 작게, 사건마다 3.6 kHz 이하로 깎는다.
// 도구 끝 재질: 나무(hammer·woodchisel) · 플라스틱(dualpick) · 강철(chisel·nail·knife·wirebrush·drill)
const TIP = { hammer: 'wood', woodchisel: 'wood', dualpick: 'plastic', chisel: 'steel', nail: 'steel', knife: 'steel', wirebrush: 'steel', drill: 'steel' };
const hardOf = (mat) => (mat === 'metal' ? 'metal' : mat === 'stone' || mat === 'sandstone' || mat === 'rust' ? 'stone' : 'soft');

/** 튕김 (eff 0 · react 'bounce'). 망치가 정 머리를 치는 소리는 그대로 나고(입력이 먹혔다는 감각) 끝 소리만 튕김으로 바뀐다.
 *   나무×금속 '톡' = 마른 노크 + 얇은 판의 아주 약한 울림 꼬리(약 80 ms) · 플라스틱 '틱' = 가벼운 딸깍, 울림 없음
 *   나무×돌 '탁' · 나무 망치×돌 '퉁' = 낮고 둔탁 + 30~60 ms 뒤 −12 dB 두 번째 튐 · 강철×돌 '깡' = 작고 둥근 금속음 */
function synthBounce(tool, mat, power, wet, st) {
  const tip = TIP[tool] || 'wood', hard = hardOf(mat);
  const t = ctx.currentTime + 0.004 + rand(0, 0.004);
  const amp = (0.35 + 0.65 * power) * LEVEL.strike * 0.55 * rand(0.85, 1.1);
  const dest = group(rand(-0.15, 0.15), 0.8, false, wet, 3600 * rand(0.9, 1.1));
  const H = HEAD[tool];
  if (H && !H.direct && !H.poke && tool !== 'knife') {             // 망치 → 정 머리
    const SF = SOFT[tool] || NO_SOFT;
    if (!playSample('strike', tool, '*', { gain: (0.35 + 0.65 * power) * LEVEL.strike / 0.62 * SF.g * 0.8, lp: SF.cut || 8000, t })) {
      for (const m of H.modes) noiseHit({ t, pink: true, f: m[0], q: 2.5, peak: m[2] * amp * 1.2, a: 0.0012, tau: m[1], dest });
    }
  }
  const tt = t + 0.004;
  if (tool === 'hammer' && hard !== 'soft') {                       // '퉁' + 작은 두 번째 튐
    for (let i = 0; i < 2; i++) {
      const k = i ? 0.25 : 1, t2 = i ? tt + rand(0.03, 0.06) : tt;
      noiseHit({ t: t2, pink: true, type: 'lowpass', f: rand(180, 230), q: 0.7, peak: 1.9 * amp * k, a: 0.002, tau: 0.05, dest });
      noiseHit({ t: t2, pink: true, f: rand(380, 460), q: 3, peak: 0.8 * amp * k, a: 0.0012, tau: 0.03, dest });
      if (hard === 'metal') noiseHit({ t: t2, f: rand(1300, 1800), q: 12, peak: 0.6 * amp * k, a: 0.001, tau: 0.05, dest });
    }
  } else if (tip === 'plastic') {                                   // '틱'
    noiseHit({ t: tt, f: rand(2600, 3400), q: 2, peak: 0.6 * amp, a: 0.0005, tau: 0.0025, dest });
    noiseHit({ t: tt, f: rand(1100, 1500), q: 3, peak: 0.2 * amp, a: 0.0006, tau: 0.004, dest });
  } else if (tip === 'wood') {
    noiseHit({ t: tt, pink: true, f: hard === 'metal' ? rand(800, 1100) : rand(1100, 1500), q: hard === 'metal' ? 3 : 2.5, peak: 0.9 * amp, a: 0.0008, tau: hard === 'metal' ? 0.012 : 0.008, dest });
    noiseHit({ t: tt, pink: true, type: 'lowpass', f: hard === 'metal' ? 400 : 500, q: 0.7, peak: 0.55 * amp, a: 0.0015, tau: 0.014, dest });
    if (hard === 'metal') noiseHit({ t: tt, f: rand(2200, 3000), q: 14, peak: 1.0 * amp, a: 0.001, tau: rand(0.06, 0.09), dest });   // 얇은 판의 약한 꼬리
  } else {                                                          // 강철 끝
    if (hard === 'stone') {                                         // '깡' — 작고 둥글게
      noiseHit({ t: tt, f: rand(2100, 2600), q: 10, peak: 1.1 * amp, a: 0.0008, tau: 0.035, dest });
      noiseHit({ t: tt, f: 3000, q: 1.5, peak: 0.25 * amp, a: 0.0005, tau: 0.002, dest });
      noiseHit({ t: tt, pink: true, type: 'lowpass', f: 350, q: 0.7, peak: 0.3 * amp, a: 0.0015, tau: 0.015, dest });
    } else if (hard === 'metal') {
      noiseHit({ t: tt, f: rand(1600, 2200), q: 12, peak: 1.0 * amp, a: 0.0008, tau: 0.045, dest });
      noiseHit({ t: tt, pink: true, type: 'lowpass', f: 450, q: 0.7, peak: 0.4 * amp, a: 0.0015, tau: 0.015, dest });
    } else {
      noiseHit({ t: tt, pink: true, type: 'lowpass', f: 400, q: 0.7, peak: 0.6 * amp, a: 0.002, tau: 0.02, dest });
    }
  }
  if (st && (st.k > 0.04 || st.pool > 0.05)) { const wd = wetBus(st.kind, rand(-0.15, 0.15)); wetHit(st.kind, tt, 0.5 * amp, st.k * 0.7, wd, power); if (st.pool > 0.05) poolHit(tt, 0.5 * amp, st.pool, wd); }   // 젖은 면에 헛침: 물막 '찰' / 진흙 '철퍽'
}

// ── 긁힘 (compat 반응 Z 'scratch', 2026-12-02 신규): 도구 끝이 표면을 파지 못하고 자국만 내며 미끄러진다 ──
// 표면 물성이 정하는 것: f = '끽' 대역 중심(Hz, 단단할수록 높고 가늘다), q = 대역 폭(높을수록 매끈한 표면의 좁은 끽),
// grit = 끽 사이에 걸리는 잔 알갱이 수(입도), tex = 긁혀 나온 가루 양, ring = 얇은 판의 짧은 울림, smear = 무른 면이 밀리는 둔한 소리.
// 도구 끝 재질이 정하는 것(SCRATCH_TIP): fk = 대역 배수, qk = Q 배수, g = 세기. 나무 끝은 낮고 넓게(문지름), 강철 끝은 높고 좁게.
// 측정 없이 정한 설계값이다. 날카로움을 피하려고 사건마다 4.2 kHz 로우패스, 지속음은 마스터 셸프를 함께 받는다.
const SCRATCH_MAT = {
  sand:        { f: 3600, q: 1.0, grit: 7, gf: [3000, 7000], tex: 0.6 },
  soil:        { f: 1300, q: 1.0, grit: 4, gf: [700, 2200],  tex: 0.4 },
  clay:        { f: 520,  q: 1.1, grit: 0, gf: [400, 800],   tex: 0,   smear: 0.6 },
  plaster:     { f: 2500, q: 2.6, grit: 3, gf: [1800, 4200], tex: 0.3 },
  softplaster: { f: 1700, q: 1.6, grit: 2, gf: [1300, 3000], tex: 0.45 },
  paint:       { f: 3900, q: 4.0, grit: 4, gf: [3500, 6500], tex: 0.12 },
  sandstone:   { f: 2200, q: 1.4, grit: 8, gf: [1300, 3800], tex: 0.5 },
  stone:       { f: 3000, q: 7.0, grit: 1, gf: [2500, 5000], tex: 0.05 },
  rust:        { f: 3300, q: 4.0, grit: 6, gf: [2600, 5600], tex: 0.3 },
  metal:       { f: 1900, q: 9.0, grit: 0, gf: [1500, 2500], tex: 0,   ring: 1 },
  gravel:      { f: 2100, q: 3.0, grit: 3, gf: [1000, 2800], tex: 0.2, knock: 1 },
};
const SCRATCH_TIP = { steel: { fk: 1, qk: 1, g: 1 }, plastic: { fk: 0.72, qk: 0.55, g: 0.8 }, wood: { fk: 0.42, qk: 0.35, g: 0.75 } };

/** 긁힘 단발: (망치→정 머리) + 표면의 짧은 '끽' + 잔 알갱이 + 약간의 가루 */
function synthScratchHit(tool, mat, power, wet, st) {
  const S0 = pickRow(SCRATCH_MAT, mat), tip = SCRATCH_TIP[TIP[tool] || 'steel'];
  const t = ctx.currentTime + 0.004 + rand(0, 0.004);
  const amp = (0.35 + 0.65 * power) * LEVEL.strike * TRIM.scratchHit * tip.g * rand(0.85, 1.1);
  const dry = 1 - 0.6 * wet;
  const dest = group(rand(-0.15, 0.15), 0.9, false, wet, 4200 * rand(0.9, 1.1));
  const H = HEAD[tool];
  if (H && !H.direct && !H.poke && tool !== 'knife') {             // 망치 → 정 머리는 그대로 (입력이 먹혔다는 감각)
    const SF = SOFT[tool] || NO_SOFT;
    if (!playSample('strike', tool, '*', { gain: (0.35 + 0.65 * power) * LEVEL.strike / 0.62 * SF.g * 0.4, lp: SF.cut || 8000, t })) {
      for (const m of H.modes) noiseHit({ t, pink: true, f: m[0], q: 2.5, peak: m[2] * amp * 1.2, a: 0.0012, tau: m[1], dest });
    }
  }
  const tt = t + 0.005, f = S0.f * tip.fk * rand(0.9, 1.1), len = rand(0.05, 0.11) * (0.7 + 0.5 * power);
  noiseHit({ t: tt, f, f2: f * rand(0.8, 0.92), sweep: len, q: Math.max(0.6, S0.q * tip.qk), peak: 0.55 * amp * dry, a: 0.004, tau: len * 0.45, dest });   // '끽'
  noiseHit({ t: tt, pink: true, type: 'lowpass', f: Math.min(900, f * 0.4), q: 0.7, peak: 0.25 * amp, a: 0.003, tau: 0.02, dest });                       // 눌리는 몸통
  const n = Math.round(S0.grit * rand(0.6, 1.2) * dry);
  for (let i = 0; i < n; i++) noiseHit({ t: tt + rand(0, len), f: expRange(S0.gf[0], S0.gf[1]), q: rand(2, 3.5), peak: 0.22 * amp * rand(0.4, 1) * dry, a: 0.0006, tau: rand(0.002, 0.005), dest });
  if (S0.tex > 0 && wet < 0.6) texHit({ t: tt + len * 0.5, mat, rate: rand(0.9, 1.2), peak: S0.tex * amp * 0.8 * dry, a: 0.01, tau: rand(0.04, 0.07), lp: 6000, dest });
  if (S0.ring) noiseHit({ t: tt, f: rand(2200, 2800), q: 12, peak: 0.35 * amp * dry, a: 0.001, tau: rand(0.04, 0.06), dest });
  if (S0.smear || wet > 0.5) wetSquish(tt, Math.max(S0.smear || 0, wet) * 0.4 * amp, dest);
  if (S0.knock) noiseHit({ t: tt + rand(0.01, 0.04), f: expRange(900, 1500), q: 6, peak: 0.4 * amp, a: 0.0008, tau: 0.01, dest });
  if (st && st.kind === 'film') filmTicks(tt, 0.45 * amp, st.k, dest);
  if (st && st.pool > 0.05) poolHit(tt, 0.5 * amp, st.pool, dest);
}

// ── 유물 접촉 (2026-12-02 신규): 덮개가 아니라 드러난 유물 표면에 도구가 닿을 때 ──
// 엔진이 strike(…, {relic}) · setLoop(…, {relic}) 로 유물 재질을 넘겨야 난다 (안 넘기면 예전과 같다).
//   relic = 'metal'|'ceramic'|'fossil'|'gem'|'stone' (game.js SHATTER_KIND 와 같은 값), kit = 키트 ID (금속 유물의 종류: goldbar=금, bronze=청동)
// 유물 재질(RELIC): f = 긁힘 '끼익' 중심(Hz), q = 그 폭, part = 비조화 부분음 비율(금속은 서로 배음 관계가 아니라 '음'이 아니라 '쇳소리'),
//   pq = 부분음 대역의 Q(클수록 맑게 운다), ring = 톡 쳤을 때 울림 감쇠 시정수(초), body = 몸통 대역(Hz), grit = 잔 알갱이, ev = 걸림 빈도(초당)
// 금은 무른 금속이라 강철·청동보다 낮고 빨리 둔해진다. 도자기는 맑고 짧은 '챙', 보석은 높고 아주 짧은 '틱', 뼈·화석은 둔한 '톡' + 푸석한 알갱이.
// 모두 측정 없이 정한 설계값이다. 사인 대신 좁은 잡음 대역으로 울려 '삑' 같은 게임음이 되지 않게 했고, 사건마다 5 kHz 로우패스.
const RELIC = {
  metal:   { f: 2300, q: 9,   part: [1, 1.73, 2.61, 3.93], pq: 24, ring: 0.16,  body: 600, grit: 0.15, ev: 6 },
  ceramic: { f: 2800, q: 6,   part: [1, 1.52, 2.27],       pq: 16, ring: 0.07,  body: 700, grit: 0.3,  ev: 4 },
  gem:     { f: 3300, q: 8,   part: [1, 1.41, 2.8],        pq: 18, ring: 0.035, body: 900, grit: 0.1,  ev: 3 },
  fossil:  { f: 1200, q: 2,   part: [1, 2.2],              pq: 5,  ring: 0.022, body: 350, grit: 0.9,  ev: 8 },
  stone:   { f: 1600, q: 3,   part: [1, 2.3],              pq: 6,  ring: 0.03,  body: 420, grit: 0.6,  ev: 6 },
};
const RELIC_METAL = { goldbar: { fk: 0.72, ringK: 0.65, pqK: 0.6 }, bronze: { fk: 1.05, ringK: 1.4, pqK: 1.1 }, treasure: { fk: 0.8, ringK: 0.8, pqK: 0.75 } };
// 도구 끝(RELIC_TOOL): fk = 대역 배수, g = 세기, ring = 유물 울림을 얼마나 깨우는가(나무는 둔하게), own = 강철 도구 자체의 짧은 '칭',
//   dense = 털이 여러 가닥(와이어: 걸림 4배, 끼익 대신 '챠르르'), buzz = 진동 공구(걸림이 아주 촘촘)
const RELIC_TOOL = {
  chisel:     { fk: 1.0,  g: 1.0,  ring: 1.0,  own: 1 },
  nail:       { fk: 1.35, g: 0.7,  ring: 0.8,  own: 0.8 },
  knife:      { fk: 1.2,  g: 0.75, ring: 0.7,  own: 0.6 },
  wirebrush:  { fk: 1.15, g: 0.7,  ring: 0.6,  own: 0.3, dense: 4 },
  drill:      { fk: 1.0,  g: 0.8,  ring: 0.7,  own: 0.4, buzz: 1 },
  ultrasonic: { fk: 1.1,  g: 0.55, ring: 0.5,  own: 0.2, buzz: 1 },
  hammer:     { fk: 0.5,  g: 1.3,  ring: 0.5,  own: 0, wood: 1 },
  woodchisel: { fk: 0.55, g: 0.8,  ring: 0.35, own: 0, wood: 1 },
  dualpick:   { fk: 0.75, g: 0.6,  ring: 0.3,  own: 0 },
  brush:      { fk: 0.9,  g: 0.25, ring: 0.05, own: 0, soft: 1 },
  toothbrush: { fk: 1.0,  g: 0.3,  ring: 0.08, own: 0, soft: 1 },
  sponge:     { fk: 0.6,  g: 0.2,  ring: 0,    own: 0, soft: 1 },
  default:    { fk: 1.0,  g: 0.7,  ring: 0.6,  own: 0.3 },
};
function relicRow(relic, kit) {
  const R0 = RELIC[relic] || RELIC.stone;
  if (relic !== 'metal' || !RELIC_METAL[kit]) return R0;
  const k = RELIC_METAL[kit];
  return Object.assign({}, R0, { f: R0.f * k.fk, ring: R0.ring * k.ringK, pq: R0.pq * k.pqK });
}

/** 유물을 톡 쳤다: (망치→정 머리) + 닿는 순간의 짧은 접촉음 + 유물 재질의 울림(비조화 부분음) + 강철 도구 자체의 '칭' */
function synthRelicHit(tool, relic, kit, power, wet, st) {
  const R0 = relicRow(relic, kit), T = RELIC_TOOL[tool] || RELIC_TOOL.default;
  const t = ctx.currentTime + 0.004 + rand(0, 0.004);
  const amp = (0.35 + 0.65 * power) * LEVEL.strike * 1.1 * T.g * rand(0.85, 1.1) * (st ? 1 - 0.2 * st.raw : 1), dry = 1 - 0.5 * wet;
  const dest = group(rand(-0.12, 0.12), 1.2, false, wet, 5000 * rand(0.92, 1.08));
  const H = HEAD[tool];
  if (H && !H.direct && !H.poke && tool !== 'knife') {             // 망치 → 정 머리 (유물 울림이 묻히지 않게 보통 타격보다 작게)
    const SF = SOFT[tool] || NO_SOFT;
    if (!playSample('strike', tool, '*', { gain: (0.35 + 0.65 * power) * LEVEL.strike / 0.62 * SF.g * 0.45, lp: SF.cut || 8000, t })) {
      for (const m of H.modes) noiseHit({ t, pink: true, f: m[0], q: 2.5, peak: m[2] * amp * 1.4, a: 0.0012, tau: m[1], dest });
    }
  }
  const tt = t + 0.004, f0 = R0.f * T.fk * 0.62 * rand(0.95, 1.05);
  // 접촉음: 나무 끝은 둔한 '톡'(낮은 넓은 대역), 강철 끝은 짧고 밝은 '틱'
  if (T.wood) {
    noiseHit({ t: tt, pink: true, f: rand(700, 1000), q: 2.5, peak: 0.9 * amp, a: 0.0008, tau: 0.012, dest });
    noiseHit({ t: tt, pink: true, type: 'lowpass', f: R0.body * 0.8, q: 0.7, peak: 0.8 * amp, a: 0.0015, tau: 0.02, dest });
  } else {
    noiseHit({ t: tt, f: rand(3000, 4200) * (T.fk > 1.2 ? 1.15 : 1), q: 1.2, peak: 0.55 * amp, a: 0.0005, tau: 0.0025, dest });
    noiseHit({ t: tt, pink: true, type: 'lowpass', f: R0.body, q: 0.7, peak: 0.45 * amp, a: 0.0015, tau: 0.014, dest });
  }
  // 유물의 울림: 비조화 부분음 (위로 갈수록 빨리 꺼진다)
  const rk = T.ring * (0.6 + 0.4 * power) * dry;
  if (rk > 0.02) R0.part.forEach((r, i) => {
    noiseHit({ t: tt, f: f0 * r * rand(0.985, 1.015), q: R0.pq, peak: 1.6 * amp * rk * Math.pow(0.62, i), a: 0.001, tau: R0.ring * rand(0.8, 1.15) / (1 + 0.6 * i), dest });
  });
  if (relic === 'metal' && rk > 0.02) toneHit({ t: tt, f: f0 * rand(0.99, 1.01), peak: 0.08 * amp * rk, a: 0.001, tau: R0.ring * 0.8, dest });   // 아주 옅은 사인 한 가닥 (금속의 맑은 기운)
  if (T.own && (relic === 'metal' || relic === 'gem' || relic === 'ceramic')) {   // 강철 도구 끝 자체가 짧게 '칭'
    noiseHit({ t: tt, f: rand(3800, 4600), q: 14, peak: 0.35 * amp * T.own * dry, a: 0.0008, tau: rand(0.025, 0.04), dest });
  }
  if (R0.grit > 0.3) {                                              // 뼈·화석·돌: 표면이 살짝 푸석하게 부스러진다
    const n = Math.round(R0.grit * rand(2, 4));
    for (let i = 0; i < n; i++) noiseHit({ t: tt + rand(0.003, 0.04), f: expRange(1500, 4000), q: 2.5, peak: 0.18 * amp * rand(0.4, 1), a: 0.0006, tau: rand(0.002, 0.004), dest });
  }
  if (relic === 'ceramic' || relic === 'gem') recPlay(relic === 'gem' ? 'tap:gem' : 'tap:ceramic', { t: tt, gain: 0.35 * amp * (0.6 + 0.4 * power), rate: rand(0.98, 1.02), lp: 9000, a: 0.002, r: 0.08, dest });   // 녹음: 도자기·보석 '틱'
  if (st) { filmTicks(tt, 0.22 * amp, st.raw * (1 - (RELIC_DULL[relic] || 0.1)), dest); if (st.pool > 0.05) poolHit(tt, 0.5 * amp, st.pool, dest); }   // 젖은 유물: 음색은 거의 그대로, 물막이 튄다
}

/** 반응별로 보통 타격 위에 덧붙이는 층. dent '텅' · crush 찌그러짐 · gravel/dislodge 자갈이 뽑힘 · peel/flake×metal '칭' · chunk×강철×돌 작은 '깡' */
function reactLayer(tool, mat, power, wet, R) {
  const t = ctx.currentTime + 0.006, amp = (0.35 + 0.65 * power) * LEVEL.strike * rand(0.85, 1.1) * ((SOFT[tool] || NO_SOFT).g);
  if (R === 'dent') {                                               // 얇은 판이 눌리는 둔한 금속음, 울림 짧게
    const d = group(rand(-0.12, 0.12), 0.8, false, wet, 2500);
    noiseHit({ t, pink: true, type: 'lowpass', f: 300, q: 0.7, peak: 0.7 * amp, a: 0.002, tau: 0.05, dest: d });
    noiseHit({ t, f: rand(520, 700), q: 6, peak: 0.85 * amp, a: 0.001, tau: 0.06, dest: d });
    noiseHit({ t, f: rand(1200, 1500), q: 10, peak: 0.4 * amp, a: 0.001, tau: 0.04, dest: d });
  } else if (R === 'crush') {                                       // 얇은 판이 접힌다: 둔탁한 몸통 + 구겨지는 잔 소리 3~5개
    const d = group(rand(-0.12, 0.12), 0.9, false, wet, 3000);
    noiseHit({ t, pink: true, type: 'lowpass', f: 260, q: 0.7, peak: 1.0 * amp, a: 0.003, tau: 0.06, dest: d });
    let tc = t + 0.01;
    const n = 3 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n; i++) { noiseHit({ t: tc, f: expRange(500, 1600), q: 2.5, peak: 0.5 * amp * rand(0.5, 1), a: 0.001, tau: rand(0.006, 0.012), dest: d }); tc += rand(0.015, 0.04); }
  } else if (R === 'gravel' || R === 'dislodge') {                  // '툭' 뽑히고 굴러간다 (엔진이 crumble('gravel') 도 부른다)
    const d = group(rand(-0.15, 0.15), 1.0, false, wet, 4000);
    noiseHit({ t, pink: true, type: 'lowpass', f: 300, q: 0.7, peak: 0.9 * amp, a: 0.002, tau: 0.04, dest: d });
    noiseHit({ t, f: 1400, q: 2, peak: 0.25 * amp, a: 0.0008, tau: 0.006, dest: d });
    rollPebbles(t + rand(0.06, 0.1), 0.35 * amp, d, 3 + Math.floor(Math.random() * 3));
  } else if ((R === 'peel' || R === 'flake') && mat === 'metal') {  // '칭' 짧게 + 얇은 판이 찢어지는 '사락'
    const d = group(rand(-0.12, 0.12), 0.8, false, wet, 3600);
    noiseHit({ t, f: rand(2000, 2800), q: 12, peak: 0.9 * amp, a: 0.0008, tau: 0.05, dest: d });
    noiseHit({ t: t + 0.01, pink: true, f: 3000, q: 0.8, peak: 0.15 * amp, a: 0.006, tau: 0.04, dest: d });
  } else if (R === 'chunk' && TIP[tool] === 'steel' && (mat === 'stone' || mat === 'sandstone')) {
    const d = group(rand(-0.12, 0.12), 0.6, false, wet, 3200);     // compat 5 '깡' — 사용자 피드백으로 '맑고 밝게' 대신 작고 둥글게
    noiseHit({ t, f: rand(2100, 2600), q: 10, peak: 0.6 * amp, a: 0.0008, tau: 0.03, dest: d });
  }
}

/** crumble('metal'): 얇은 판 조각이 떨어지는 '찰랑·사락'. 조각마다 서로 배음 관계가 아닌 두 대역(1.37~1.61배)이라 맑은 '띵' 이 되지 않게 했다 */
function synthMetalBits(am, w) {
  const L = LEVEL.crumble * 0.5 * (0.4 + 0.6 * am) * rand(0.85, 1.1), t = ctx.currentTime + 0.03 + rand(0, 0.02);
  const dest = group(rand(-0.2, 0.2), 1.4, false, w, 5000);
  const n = 2 + Math.round(am * 5 * rand(0.7, 1.3));
  let tt = t;
  for (let i = 0; i < n; i++) {
    const f = expRange(1400, 4200), k = rand(0.4, 1) * Math.pow(0.85, i);
    noiseHit({ t: tt, f, q: rand(6, 10), peak: 1.4 * L * k, a: 0.0008, tau: rand(0.015, 0.04), dest });
    noiseHit({ t: tt, f: f * rand(1.37, 1.61), q: rand(6, 10), peak: 0.8 * L * k, a: 0.0008, tau: rand(0.01, 0.03), dest });
    noiseHit({ t: tt, pink: true, f: 3000, q: 0.8, peak: 0.12 * L * k, a: 0.002, tau: 0.02, dest });
    tt += rand(0.03, 0.12);
  }
}
/** crumble('gravel'): 자갈이 굴러 떨어짐 — 녹음된 자갈(crumble_pebbles_01) 재활용 + 굵은 돌의 '툭' + 구르는 소리 */
function synthGravel(am, w) {
  const L = LEVEL.crumble * (0.4 + 0.6 * am) * rand(0.85, 1.1), t = ctx.currentTime + 0.03 + rand(0, 0.02);
  const dest = group(rand(-0.2, 0.2), 1.6, false, w, 6000);
  playSample('crumble', '*', 'stone', { gain: 0.6 * L, t, dur: 0.3 + 0.5 * am, lp: Math.min(6000, wetCut(w)) });
  const n = 1 + Math.round(am * 3);
  for (let i = 0; i < n; i++) {
    const tc = t + rand(0, 0.15 + 0.2 * am);
    noiseHit({ t: tc, pink: true, type: 'lowpass', f: rand(220, 300), q: 0.7, peak: 0.6 * L, a: 0.002, tau: rand(0.03, 0.05), dest });
    noiseHit({ t: tc, f: expRange(900, 2200), q: 3, peak: 0.2 * L, a: 0.0008, tau: 0.006, dest });
  }
  rollPebbles(t + rand(0.05, 0.12), 0.3 * L, dest, 3 + Math.round(am * 4));
}

// ───────────────────────── 떼어내기·실패 (CONTRACTS §4 선택 함수, 2026-12-01) ─────────────────────────
// 모두 측정 없이 정한 소리다. 음 있는 소리·차임은 쓰지 않고, 이미 쓰는 재료(갈라짐·둔탁한 몸통·알갱이·구르는 조각)를 조합했다.
// 날카로움을 줄이려고 사건마다 로우패스(group 의 cut)를 건다.

/** 유물이 틀에서 '뚝' 떨어져 나옴: 버티는 짧은 삐걱임 → '뚝'(갈라짐 + 낮은 몸통) → 가장자리가 살짝 부스러짐 */
function synthPry(mat) {
  const U = tune('hand', mat), M = pickRow(STRIKE_MAT, mat), L = LEVEL.strike * 0.75 * rand(0.9, 1.08);
  const t = ctx.currentTime + 0.005, dest = group(rand(-0.12, 0.12), 1.6, false, 0, 3600);
  const soft = mat === 'clay' || mat === 'soil' || mat === 'sand';
  noiseHit({ t, pink: true, f: rand(500, 800), f2: rand(900, 1300), sweep: 0.09, q: 3, peak: 0.08 * L, a: 0.05, tau: 0.03, dest });   // 버티는 삐걱임 (점점 조여듦)
  const tb = t + rand(0.08, 0.12);
  if (!soft) {
    noiseHit({ t: tb, f: rand(1600, 2400), q: 0.9, peak: 0.35 * L, a: 0.0008, tau: rand(0.006, 0.01), dest });
    noiseHit({ t: tb + rand(0.004, 0.012), f: rand(1100, 1600), q: 1.2, peak: 0.18 * L, a: 0.0008, tau: 0.006, dest });
  } else {
    wetSquish(tb, 0.35 * L, dest);                                  // 무른 틀은 '뽁' 대신 질척하게 떨어진다
  }
  noiseHit({ t: tb, pink: true, type: 'lowpass', f: rand(200, 280), q: 0.7, peak: 1.0 * L, a: 0.003, tau: rand(0.05, 0.07), dest });   // '뚝' 의 몸통
  if (M.tail > 0) texHit({ t: tb + 0.01, mat, rate: rand(0.8, 1.1), peak: M.tail * 1.6 * L, a: 0.006, tau: rand(0.09, 0.14), lp: Math.min(5000, U.bright * 1.6), dest });
  if (!soft) rollPebbles(tb + rand(0.08, 0.14), 0.18 * L, dest, 2 + Math.floor(Math.random() * 3));
}

/** 획득: 손바닥에 올려놓는 부드러운 소리 — 낮고 느린 몸통 + 살갗·천이 스치는 소리. 음높이 없음 */
function synthAcquire() {
  const L = LEVEL.chime * 0.6 * rand(0.92, 1.05), t = ctx.currentTime + 0.01, dest = group(rand(-0.08, 0.08), 1.0, false, 0, 4000);
  noiseHit({ t, pink: true, f: rand(1000, 1400), q: 0.7, peak: 0.07 * L, a: 0.05, tau: 0.07, dest });   // 손바닥이 스치는 소리
  noiseHit({ t: t + 0.06, pink: true, type: 'lowpass', f: rand(150, 190), q: 0.7, peak: 0.7 * L, a: 0.015, tau: 0.09, dest });   // 올려놓는 무게
  noiseHit({ t: t + 0.062, pink: true, type: 'lowpass', f: 450, q: 0.7, peak: 0.15 * L, a: 0.006, tau: 0.03, dest });
}

/** 획득 2차 (2026-12-02, 사용자: "획득 팝업 뜰 때 기분 좋은 종소리. 크리스마스 종처럼 딸랑~"): 작은 방울(징글벨) 3~5개를 한 번 흔든다.
 *  방울 하나 = 비조화 배음(기본 2.2~4.2 kHz, ×1.47~1.6, ×2.2~2.5 — 위로 갈수록 약하고 짧게). 흔들기 = 부딪힘 4~6번이 0.22~0.38초 동안
 *  앞뒤 엇박으로, 마지막 한 번이 가장 세고 길게 + 아주 가까운 짝 음(±0.3~0.6%)의 맥놀이로 '딸랑~' 떨리며 사라진다.
 *  날카롭지 않게: 묶음 버스 6.2 kHz 로우패스, 알맹이 '찰'은 아주 작게, 잔향(hall) 약간. 방울 수·음높이·박자는 매번 무작위. */
function synthJingle() {
  const L = LEVEL.chime * 0.5 * rand(0.92, 1.05), t0 = ctx.currentTime + 0.01;
  const dest = group(rand(-0.1, 0.1), 1.8, true, 0, 6200);
  const nb = 3 + Math.floor(Math.random() * 3), bells = [];
  for (let i = 0; i < nb; i++) {
    bells.push({ f: expRange(2200, 4200), r2: rand(1.47, 1.6), r3: rand(2.2, 2.5), beat: 1 + rand(0.003, 0.006) * (Math.random() < 0.5 ? -1 : 1), g: rand(0.6, 1) });
  }
  const nh = 4 + Math.floor(Math.random() * 3), span = rand(0.22, 0.38), step = span / (nh - 1);
  let t = t0;
  for (let h = 0; h < nh; h++) {
    const last = h === nh - 1, hk = last ? 1 : rand(0.4, 0.8), tau = last ? rand(0.16, 0.24) : rand(0.05, 0.1);
    noiseHit({ t, f: rand(3200, 4600), q: 1.2, peak: 0.04 * L * hk, a: 0.0008, tau: 0.005, dest });   // 알맹이가 부딪히는 '찰'
    for (const b of bells) {
      if (!last && Math.random() < 0.45) continue;            // 흔들 때마다 다 울리지는 않는다
      const tb = t + rand(0, 0.014), pk = 0.15 * L * hk * b.g * Math.sqrt(3 / nb);   // 방울 수가 달라도 전체 크기는 비슷하게
      toneHit({ t: tb, f: b.f, peak: pk, a: 0.0008, tau, dest });
      toneHit({ t: tb, f: b.f * b.r2, peak: pk * 0.32, a: 0.0006, tau: tau * 0.6, dest });
      if (last) {
        toneHit({ t: tb, f: b.f * b.beat, peak: pk * 0.6, a: 0.0008, tau: tau * 1.1, dest });   // 맥놀이로 떨리는 꼬리
        toneHit({ t: tb, f: b.f * b.r3, peak: pk * 0.12, a: 0.0006, tau: tau * 0.35, dest });
      }
    }
    t += step * rand(0.75, 1.25) * (h % 2 ? 0.85 : 1.15);      // 앞뒤로 흔드는 엇박
  }
}

/** 유물에 금이 감 (level 1|2): 아주 가는 잔금 '틱틱'. 2 는 조금 크고 길며 낮은 삐걱임이 붙는다 */
function synthCrack(level) {
  const lv = level >= 2 ? 2 : 1, L = LEVEL.strike * (lv === 2 ? 0.3 : 0.18) * rand(0.9, 1.1);
  const t = ctx.currentTime + 0.004, dest = group(rand(-0.15, 0.15), 0.8, false, 0, 4200);
  const n = lv === 2 ? 3 + Math.floor(Math.random() * 3) : 2 + Math.floor(Math.random() * 2);
  let tt = t;
  for (let i = 0; i < n; i++) {
    noiseHit({ t: tt, f: expRange(1800, 3200), q: rand(2, 3.5), peak: L * (i ? rand(0.4, 0.8) : 1), a: 0.0006, tau: rand(0.002, 0.004), dest });
    tt += rand(0.012, 0.035);
  }
  noiseHit({ t, pink: true, type: 'lowpass', f: 350, q: 0.7, peak: 0.6 * L, a: 0.002, tau: 0.015, dest });
  if (lv === 2) noiseHit({ t: t + 0.01, pink: true, f: rand(700, 900), f2: rand(450, 600), sweep: 0.12, q: 4, peak: 0.12 * L, a: 0.02, tau: 0.05, dest });
}

/** 유물이 깨짐. 놀랄 만큼 크지 않게(망치+정 부드럽게 다듬은 뒤의 음량 안팎). 조각은 음높이 있는 사인 대신 좁은 잡음 대역.
 *  crack = 처음 갈라짐 [주파수, Q], ring = 조각의 울림 [주파수 범위, Q, 감쇠], body = 몸통 주파수, tex = 부스러기 텍스처, roll = 구르는 조각 수 */
const SHATTER = {
  ceramic: { crack: [2400, 1.0], ring: [[1800, 3800], 9, 0.04], rings: 5, body: 260, tex: 'plaster', texG: 0.6, roll: 4, cut: 5000 },   // 자기: 짧고 맑은 조각 소리 몇 개
  stone:   { crack: [1500, 0.8], ring: null, rings: 0, body: 200, tex: 'stone', texG: 0.55, roll: 6, cut: 4000 },                         // 돌: 둔한 '퍽' + 자갈
  metal:   { crack: [1100, 1.2], ring: [[700, 1600], 18, 0.12], rings: 2, body: 230, tex: 'rust', texG: 0.5, roll: 2, cut: 3500 },      // 금속(청동): 둔한 '덩' 울림이 짧게, 녹 가루
  fossil:  { crack: [1300, 0.8], ring: null, rings: 0, body: 210, tex: 'softplaster', texG: 1.1, roll: 5, cut: 3800 },                  // 화석: 마르고 푸석한 부서짐
  gem:     { crack: [2800, 1.4], ring: [[2600, 4500], 10, 0.03], rings: 3, body: 320, tex: 'paint', texG: 0.4, roll: 3, cut: 5500 },    // 보석: 작고 단단한 '딱' + 잔 조각
};
function synthShatter(kind) {
  const K = SHATTER[kind] || SHATTER.stone, L = LEVEL.strike * 0.42 * rand(0.9, 1.08);
  const t = ctx.currentTime + 0.005, dest = group(rand(-0.1, 0.1), 2.2, false, 0, K.cut * rand(0.9, 1.1));
  for (let i = 0; i < 3; i++) noiseHit({ t: t + (i ? rand(0.003, 0.03) : 0), f: K.crack[0] * rand(0.8, 1.25), q: K.crack[1], peak: L * (i ? rand(0.3, 0.6) : 0.7), a: 0.0008, tau: rand(0.006, 0.014), dest });
  noiseHit({ t, pink: true, type: 'lowpass', f: K.body * 1.6, q: 0.7, peak: 1.5 * L, a: 0.003, tau: rand(0.06, 0.08), dest });   // 둔한 몸통
  if (K.ring) {
    let tr = t + rand(0.03, 0.06);
    for (let i = 0; i < K.rings; i++) {                            // 떨어진 조각들이 책상에 닿는 소리
      noiseHit({ t: tr, f: expRange(K.ring[0][0], K.ring[0][1]), q: K.ring[1], peak: 0.9 * L * rand(0.4, 1) * Math.pow(0.8, i), a: 0.001, tau: K.ring[2] * rand(0.7, 1.2), dest });
      tr += rand(0.04, 0.12);
    }
  }
  texHit({ t: t + 0.01, mat: K.tex, rate: rand(0.8, 1.1), peak: K.texG * 1.2 * L, a: 0.01, tau: rand(0.18, 0.26), lp: K.cut, dest });
  rollPebbles(t + rand(0.12, 0.2), 0.25 * L, dest, K.roll);
  duck(-2, 0.05, 0.4, 1.0);
}

// ───────────────────────── UI (버튼) ─────────────────────────
// CONTRACTS 8절. 로고(깎은 사암 간판)·배경(해질녘 발굴지, 흙·바위·나무 상자)에 맞춘 돌·나무 소리.
// 전부 걸러낸 잡음만 쓴다(사인·음높이 없음): 돌 = 낮은 Q 의 넓은 대역 + 저역 '툭', 나무 = 조금 좁은 대역 두 개(짧게),
// 자갈 = 아주 짧은 알갱이 한두 개. 사건마다 로우패스(cut)로 고역을 덮어 작고 가깝게 들리게 한다.
//   len  = 설계 길이(ms, −40 dB 까지 대략)   lvl = 종류별 세기 배수 (LEVEL.ui 에 곱함)
//   cut  = 사건 전체 로우패스(Hz)            조정은 이 표와 LEVEL.ui 에서 한다.
const UI = {
  hover:   { lvl: 0.30, cut: 2600 },   // 약 40 ms. 손끝이 돌판을 스치는 정도, 거의 안 들리게
  tap:     { lvl: 1.25, cut: 3600 },   // 약 80 ms. 돌판을 손끝으로 '톡'
  select:  { lvl: 1.25, cut: 3400 },   // 약 90 ms. 작은 나무 조각 '똑'
  open:    { lvl: 1.25, cut: 3600 },   // 약 170 ms. 돌판 '톡' + 자갈 한두 알
  close:   { lvl: 1.05, cut: 3000 },   // 약 150 ms. 짧게 스친 뒤 낮은 '툭'
  back:    { lvl: 1.10, cut: 2800 },   // 약 110 ms. 낮은 나무 '톡'
  confirm: { lvl: 1.45, cut: 3200 },   // 약 200 ms. 묵직한 돌 '툭' + 자갈 한 알
  toggle:  { lvl: 1.15, cut: 3800 },   // 약 100 ms. 나무 스위치 '딸깍'(두 번, 28~36 ms 간격)
  locked:  { lvl: 1.20, cut: 1300 },   // 약 170 ms. 막힌 둔탁한 '둑-둑', 고역 없음
};
const UI_HOVER_GAP = 0.09;        // hover 최소 간격(초). 엔진의 80 ms 중복 방지와 별개로 한 번 더 막는다
const UI_HOVER_AFTER_CLICK = 0.14; // 누른 직후의 hover 는 버린다 (누른 버튼이 사라지며 밑의 버튼에 들어가는 경우)

/** 돌판 '톡': 넓은 중역 한 방 + 저역 몸통 + 손끝이 닿는 아주 작은 마찰 */
function uiStone(t, k, p, dest, heavy) {
  const w = heavy || 0;                                                   // 0 = 손끝, 1 = 묵직하게
  noiseHit({ t, pink: true, f: (980 - 330 * w) * p * rand(0.94, 1.06), q: 1.3, peak: 0.75 * k, a: 0.0012, tau: rand(0.006, 0.008) * (1 + 0.6 * w), dest });
  noiseHit({ t, pink: true, type: 'lowpass', f: (400 - 190 * w) * p, q: 0.7, peak: (0.16 + 0.3 * w) * k, a: 0.002 + 0.002 * w, tau: rand(0.012, 0.016) * (1 + 1.1 * w), dest });
  noiseHit({ t, f: 2300 * p * rand(0.9, 1.1), q: 0.8, peak: 0.06 * k * (1 - 0.5 * w), a: 0.0008, tau: 0.002, dest });
}
/** 나무 조각 '똑': 좁지 않은 대역 두 개(Q 3~4, 20 ms 안에 꺼져 음으로 들리지 않는다) + 작은 몸통 */
function uiWood(t, k, p, dest, f0) {
  const f = f0 * p;
  noiseHit({ t, pink: true, f: f * rand(0.96, 1.04), q: 3.6, peak: 0.80 * k, a: 0.001, tau: rand(0.010, 0.013), dest });
  noiseHit({ t, pink: true, f: f * rand(2.25, 2.6), q: 3, peak: 0.30 * k, a: 0.0008, tau: rand(0.004, 0.006), dest });
  noiseHit({ t, pink: true, type: 'lowpass', f: f * 0.5, q: 0.7, peak: 0.10 * k, a: 0.002, tau: 0.012, dest });
}
/** 자갈 한두 알이 살짝 구르는 소리 (n 개, 점점 작게) */
function uiPebbles(t, k, dest, n) {
  let tt = t, kk = 1;
  for (let i = 0; i < n; i++) {
    noiseHit({ t: tt, f: expRange(1300, 2400), q: rand(2, 3.2), peak: 0.22 * k * kk, a: 0.0008, tau: rand(0.003, 0.006), dest });
    noiseHit({ t: tt, pink: true, type: 'lowpass', f: rand(420, 700), q: 0.7, peak: 0.10 * k * kk, a: 0.0015, tau: 0.010, dest });
    tt += rand(0.028, 0.05); kk *= rand(0.55, 0.75);
  }
}

/** UI 소리 하나. gain = 연타 억제 배수(0..1). 모르는 이름은 tap. */
function synthUi(name, gain) {
  const U = UI[name] || UI.tap, kind = UI[name] ? name : 'tap';
  const t = ctx.currentTime + 0.003, p = rand(0.9, 1.1);                  // 매번 음색(대역 위치)을 조금씩
  const k = LEVEL.ui * U.lvl * num(gain, 1) * rand(0.84, 1.04);           // 매번 세기도 조금씩
  const dest = group(rand(-0.06, 0.06), 0.6, false, 0, U.cut * rand(0.9, 1.1));
  switch (kind) {
    case 'hover':
      noiseHit({ t, pink: true, f: 1150 * p, q: 0.9, peak: 0.30 * k, a: 0.005, tau: rand(0.006, 0.008), dest });
      break;
    case 'select':
      uiWood(t, k, p, dest, 640);
      break;
    case 'open':
      uiStone(t, k, p, dest, 0.15);
      uiPebbles(t + rand(0.045, 0.06), k, dest, Math.random() < 0.5 ? 2 : 3);
      break;
    case 'close':
      noiseHit({ t, pink: true, f: 1300 * p, q: 0.7, peak: 0.07 * k, a: 0.018, tau: 0.02, dest });   // 돌판이 짧게 스침
      uiStone(t + rand(0.05, 0.06), k, p * 0.85, dest, 0.45);
      break;
    case 'back':
      uiWood(t, k, p, dest, 430);
      noiseHit({ t: t + 0.012, pink: true, f: 900 * p, q: 0.7, peak: 0.05 * k, a: 0.012, tau: 0.016, dest });
      break;
    case 'confirm':
      uiStone(t, k, p * 0.95, dest, 1);
      noiseHit({ t: t + 0.004, pink: true, type: 'lowpass', f: 150 * p, q: 0.7, peak: 0.20 * k, a: 0.006, tau: rand(0.03, 0.038), dest });   // 무게
      uiPebbles(t + rand(0.07, 0.09), k * 0.9, dest, Math.random() < 0.6 ? 1 : 2);
      break;
    case 'toggle': {
      const gap = rand(0.028, 0.036);
      noiseHit({ t, pink: true, f: 1500 * p, q: 3, peak: 0.40 * k, a: 0.0008, tau: rand(0.003, 0.0045), dest });   // 걸쇠가 넘어가는 '딸'
      uiWood(t + gap, k * 0.9, p, dest, 760);                                                                       // 자리에 앉는 '깍'
      break;
    }
    case 'locked': {
      const gap = rand(0.06, 0.075);
      for (let i = 0; i < 2; i++) {                                         // 밀어도 안 움직이는 돌판: 둔하게 두 번
        const tt = t + i * gap, kk = i ? rand(0.45, 0.6) : 1;
        noiseHit({ t: tt, pink: true, type: 'lowpass', f: 240 * p, q: 0.7, peak: 0.40 * k * kk, a: 0.004, tau: rand(0.016, 0.02), dest });
        noiseHit({ t: tt, pink: true, f: 430 * p, q: 1.8, peak: 0.55 * k * kk, a: 0.003, tau: 0.012, dest });
      }
      break;
    }
    default:
      uiStone(t, k, p, dest, 0);
  }
}

// ───────────────────────── 블로워 (고무 벌브 + 황동 노즐) ─────────────────────────
// 블로워는 게임에서 가장 작은 소리다. 측정: 날카로운 온셋 없이 0.3~0.5초짜리 2~16 kHz 의 흐린 기둥,
// 시작과 끝이 흐리다(공격이 느리다), 같은 영상의 맞비비기보다 약 15 dB 작다, 한 번에 2~3회 연달아 (jO7OWEmfUtk 1326~1338).
//
// 2026-12-01 사용자: "진짜 블로어를 눌러서 고무에서 쉬익 부드럽게 나오는 소리가 들려야 하고, 물성별로 날아가는 소리도 변주"
//   예전 구현은 speed 를 따라가는 한 가지 잡음(2~7 kHz)뿐이라 물성 10종의 지문이 사실상 같았다(중심 4199~4245 Hz, p95 −36.9~−37.1 dB).
//   → '쥐었다 놓기' 한 번을 세 구간으로 나눠 사건으로 낸다 (airSqueeze). 구간의 모양·수치는 측정 없이 정한 설계값이다.
//      ① 쥠    고무가 눌리는 짧은 저역 '뿍' (150~400 Hz 몸통, 20~40 ms)
//      ② 분사  노즐의 '쉬익': 중심 2.6~4.4 kHz 대역 잡음이 처음에 세고 빠르게 줄며 조금 어두워진다 + 노즐 공명 1~2개(약한 휘파람 기운) + 6.5 kHz 위 롤오프
//      ③ 놓음  벌브가 부풀며 빨아들이는 '후웁': 더 낮고(500~1000 Hz) 느리게 올라갔다 뚝 끊기는 역방향 엔벨로프
//   연달아 쥐면 벌브가 덜 찬 상태(fill)라 짧고 약하다. 매번 공명 위치·길이·잡음 색이 조금씩 다르다.
//   날리는 입자(airParticles)는 물성마다 다른 사건 층이고, 변형 3~4가지를 직전 것과 겹치지 않게 돌려 쓴다. 날릴 것이 없으면 입자 소리도 없다.
const AIR_LEVEL = 0.16;
/** 바람에 날리는 정도 (0 = 안 날림). 엔진이 eff 를 넘기면 그것을 곱한다 */
const AIR_DUST = { sand: 0.9, soil: 0.5, softplaster: 0.55, plaster: 0.45, sandstone: 0.4, rust: 0.85, paint: 0.45, stone: 0.35, clay: 0, metal: 0, gravel: 0.5 };   // 2차: 단단한 쪽도 입자가 들리게
const AIR_PART = 2.2;            // 입자 층 전체 세기 (바람 대비). 계측: 1.0 일 때 입자 p95 가 바람보다 6~14 dB 아래였다 → 1.4 → 2026-12-02 2.0 (물성별 날림이 더 들리게)
const AIR_REFILL = 0.75;          // 벌브가 다시 다 차는 데 걸리는 시간(초). 엔진의 쥐기 주기(0.42초)에서는 약 0.7 만큼 찬다
const airState = { lastT: -1e9, variant: {} };

/** 변형 번호를 고른다 (같은 물성에서 직전에 쓴 것은 피한다) */
function airVariant(key, n) {
  let i = Math.floor(Math.random() * n);
  if (n > 1 && i === airState.variant[key]) i = (i + 1 + Math.floor(Math.random() * (n - 1))) % n;
  airState.variant[key] = i;
  return i;
}

/** 벌브를 한 번 쥐었다 놓는 소리. s = 쥐는 세기(0..1), fill = 벌브가 찬 정도(0.35..1), dest = 보낼 노드. 분사 길이(초)를 돌려준다. */
// 2차 (청각 모형 식별 23%): 바람이 닿는 면의 반사가 물성마다 다르다 — 단단하고 매끈한 면은 밝게 되튀고(금속은 판이 살짝 운다),
// 무르고 구멍 많은 면(모래·흙·석고)은 바람을 먹어 어둡다. fk = 분사 대역 배수, refl = 되튀는 밝은 대역 세기, ring = 금속판 울림
const AIR_SURF = {
  sand: { fk: 0.85, refl: 0 }, soil: { fk: 0.72, refl: 0 }, clay: { fk: 0.65, refl: 0.15 }, plaster: { fk: 0.92, refl: 0.2 }, softplaster: { fk: 0.8, refl: 0.05 },
  paint: { fk: 1.15, refl: 0.6, rf: 1.9 }, sandstone: { fk: 0.95, refl: 0.3 }, stone: { fk: 1.12, refl: 0.8, rf: 1.4 }, rust: { fk: 1.05, refl: 0.45, rf: 1.15 },
  metal: { fk: 1.2, refl: 0.9, ring: 2.6, rf: 1.25 }, gravel: { fk: 1.0, refl: 0.4, rf: 0.9 },
};
// 2026-12-03 저녁 (사용자: "블로워 바람소리가 너무 획일화 … 조금 더 쉬익 하는 부드러운 바람소리였으면")
//   → 좁은 휘파람 공명·열린 흰 잡음을 없애고 바람 전체를 완만한 로우패스 두 단(airSoft)에 통과, 벌브 '푹'은 아주 작게.
// 2026-12-03 밤 (사용자, 변형 6종을 듣고: "블로워 소리가 기본적으로 다 같잖아"):
//   한 발생 구조의 파라미터만 흔든 것은 귀에 같은 소리였다 → **뼈대(생성 방식)가 서로 다른 여섯 가지**로 다시 만들었다.
//     hook   짧고 마른 '훅'        — 8~14 ms 에 솟아 0.15~0.25초에 끝나는 한 덩어리, 중심이 빠르게 내려간다
//     push   길게 미는 '쉬이익'    — 0.8~1.2초, 천천히 부풀어 버티다 빠지고 중심이 위 → 아래로 흐른다 (지수 감쇠가 아니라 버티는 엔벨로프)
//     double 끊어 부는 '훅-훅'     — 0.12~0.17초 간격의 두세 덩어리, 뒤로 갈수록 작고 음색이 다르다
//     leak   약하게 새는 '스으'    — 아주 작고 1.4 kHz 아래만, 느리게 올라와 떨리며 샌다
//     nozzle 관이 우는 바람        — 중간 길이 바람 끝에 노즐 관 공명(1.3~1.9 kHz 의 좁은 대역 + 3배음)이 살짝 올라왔다 사라진다
//     weak   덜 찬 벌브의 힘없는 바람 — 낮고 어둡게, 중간에 몇 번 꺼지는 '푸스스'
//   무작위로만 고르지 않는다 (airChoose): 직전 쥐기와의 간격·연속 쥐기 횟수·쥐는 세기로 갈린다.
//     한참 쉬었다 한 번 = hook · 누르고 있으면(0.42초 박자가 이어짐) push 가 주가 되고 사이사이 double/nozzle/leak · 빠른 연타(0.36초 안) = weak → leak (점점 힘이 빠짐)
//     · 살살 쥐면 leak. 엔진이 넘기는 값만으로는 '누르고 있는 시간'을 미리 알 수 없어 첫 번은 늘 hook 이다(제안: hold·press 인자).
//   맞는 면 (airSurface): 파인 구멍(depth)은 낮은 통 공명이 붙고 어두워진다 · 평평하고 단단한 면은 좌우로 넓게 퍼지는 되튐 · 고인 물(pool)은 물결이 밀리는 소리.
const AIR_KINDS = ['hook', 'push', 'double', 'leak', 'nozzle', 'weak'];
const AIR_KIND_LEVEL = { hook: 1.0, push: 0.5, double: 1.0, leak: 0.35, nozzle: 0.6, weak: 0.5 };
// 날리는 가루는 바람의 뼈대를 따라간다: 새는 바람·힘없는 바람은 거의 못 날리고, 길게 미는 바람은 구름이 길다
const AIR_KIND_DUST = { hook: 1.0, push: 1.4, double: 0.4, leak: 0.12, nozzle: 0.25, weak: 0.06 };
const airSoftMap = new WeakMap();
/** 바람 전용 부드러운 버스: dest 앞에 완만한 로우패스 두 단 (6 kHz 위 −10 dB 안팎) */
function airSoft(dest) {
  let n = airSoftMap.get(dest);
  if (!n) { n = biquad('lowpass', 5200, 0.5); const m = biquad('lowpass', 7000, 0.5); n.connect(m); m.connect(dest); airSoftMap.set(dest, n); }
  return n;
}
/** 버티는 바람 한 줄기. o: {t, pink, type, f, f2, q, peak, env: [[초, 세기 0..1], …], pan, dest} — 엔벨로프를 점으로 준다(지수 감쇠가 아니다) */
function airStream(o) {
  if (voices >= MAX_VOICES || !(o.peak > 0)) return;
  const buf = o.pink ? B.pink : B.white, end = o.env[o.env.length - 1][0];
  const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
  const flt = biquad(o.type || 'bandpass', o.f, o.q != null ? o.q : 0.5);
  if (o.f2) { flt.frequency.setValueAtTime(hz(o.f), o.t); flt.frequency.exponentialRampToValueAtTime(hz(o.f2), o.t + end); }
  const g = ctx.createGain(); g.gain.setValueAtTime(0, o.t);
  for (const e of o.env) g.gain.linearRampToValueAtTime(Math.max(0, e[1]) * o.peak, o.t + e[0]);
  chain(src, flt, g);
  launch(src, g, o, o.t, o.t + end + 0.03, Math.random() * (buf.duration - 0.05));
}
/** 올라왔다(rise) 굽은 곡선으로 빠지는 엔벨로프 점들. curve 가 클수록 빨리 꺼진다 */
function airEnv(rise, len, curve) {
  const e = [[rise, 1]];
  for (let i = 1; i <= 6; i++) { const x = i / 6; e.push([rise + (len - rise) * x, Math.pow(1 - x, curve)]); }
  return e;
}
/** 쥐기 사이의 간격·연속 횟수·세기로 뼈대를 고른다 (무작위가 아니다) */
function airChoose(gap, s) {
  const A = airState;
  if (gap < 0.36) { A.hold = 0; A.taps = (A.taps || 0) + 1; return A.taps % 3 === 0 ? 'leak' : 'weak'; }                 // 빠른 연타: 벌브가 찰 틈이 없다
  if (gap < 0.52) {                                                                                                     // 누르고 있다 (엔진의 0.42초 박자)
    A.taps = 0; A.hold = (A.hold || 0) + 1;
    if (A.hold % 2 === 1) return 'push';
    A.fillIn = ((A.fillIn || 0) + 1) % 3; return ['double', 'nozzle', 'leak'][A.fillIn];
  }
  A.taps = 0; A.hold = 0;
  if (s < 0.5) return 'leak';                                                                                           // 살살
  if (gap > 2.5) return 'hook';                                                                                         // 한참 쉬었다 한 번
  A.fresh = ((A.fresh || 0) + 1) % 4; return ['hook', 'double', 'hook', 'nozzle'][A.fresh];
}
/** 맞는 면에 따라 바람에 붙는 것. d = 깊이 0..1, pool = 고인 물 0..1 */
function airSurface(t, K, len, fc, SU, d, pool, mat, dest) {
  if (d > 0.2) {                                   // 파인 구멍: 병 주둥이를 부는 것 같은 낮은 통 공명
    const f = (560 - 300 * d) * rand(0.92, 1.08), L = Math.max(0.16, len);
    airStream({ t: t + 0.015, pink: true, f, f2: f * 0.94, q: 5 + 4 * d, peak: 3.4 * K * d, env: airEnv(0.04, L * 1.15, 1.6), dest });
    airStream({ t: t + 0.02, pink: true, type: 'lowpass', f: 380, q: 0.7, peak: 0.9 * K * d, env: airEnv(0.05, L, 2), dest });
  } else if (SU.refl > 0.25) {                     // 평평하고 단단한 면: 좌우로 넓게 퍼지는 되튐
    const fr = Math.min(4800, fc * (SU.rf || 1.5)), L = clamp(len * 0.6, 0.1, 0.4);
    airStream({ t: t + rand(0.02, 0.03), f: fr, f2: fr * 0.8, q: 0.7, peak: 0.32 * K * SU.refl, env: airEnv(0.03, L, 2), pan: -0.75, dest });
    airStream({ t: t + rand(0.035, 0.05), f: fr * rand(0.82, 0.92), f2: fr * 0.7, q: 0.7, peak: 0.28 * K * SU.refl, env: airEnv(0.035, L * 1.15, 2), pan: 0.75, dest });
  } else if (SU.refl > 0) noiseHit({ t: t + 0.04, f: Math.min(5200, fc * 1.5), q: 1.2, peak: 0.4 * K * SU.refl, a: 0.04, tau: len * 0.3, dest });
  if (SU.ring && d <= 0.2) noiseHit({ t: t + 0.04, f: rand(2300, 2700), q: 9, peak: 0.3 * K * SU.ring, a: 0.03, tau: Math.min(0.25, len * 0.6), dest });
  if (pool > 0.15) {                               // 고인 물: 바람에 물결이 밀리고 잔 방울이 튄다
    airStream({ t: t + 0.03, f: rand(2600, 3400), f2: 1800, q: 1.0, peak: 1.3 * K * pool, env: airEnv(0.05, Math.max(0.25, len), 1.5), dest });
    const n = 3 + Math.floor(4 * pool + Math.random() * 2);
    for (let i = 0; i < n; i++) { const f = expRange(520, 1300); noiseHit({ t: t + rand(0.04, 0.1 + len), f, f2: f * rand(1.3, 1.7), sweep: 0.03, q: 7, peak: 1.9 * K * pool * rand(0.5, 1), a: 0.002, tau: rand(0.012, 0.022), dest }); }
  }
}
/** 벌브를 한 번 쥐었다 놓는 소리. s = 쥐는 세기, fill = 벌브가 찬 정도, o = {kind(뼈대 지정), gap(직전 쥐기와의 간격), depth, pool}. 분사 길이(초)를 돌려준다 */
function airSqueeze(t, s, fill, dest0, mat, o) {
  o = o || {};
  const SU = AIR_SURF[mat] || AIR_SURF.plaster, d = clamp01(num(o.depth, 0)), pool = clamp01(num(o.pool, 0));
  const kind = AIR_KIND_LEVEL[o.kind] ? o.kind : airChoose(num(o.gap, 9), s);
  airState.kind = kind;
  const dest = airSoft(dest0);
  const K = s * (0.55 + 0.45 * fill) * AIR_LEVEL * LEVEL.loop * TRIM.air * AIR_KIND_LEVEL[kind] * rand(0.9, 1.05);
  const fk = Math.pow(SU.fk, 2.4) * (1 - 0.45 * d) * (0.9 + 0.2 * s), soft = SU.fk < 0.9;   // 1.8 제곱: 면에 따른 밝기 차이를 벌린다(점토 0.46배 ~ 금속 1.39배)      // 닿는 면·깊이·세기에 따른 밝기
  const t1 = t + rand(0.012, 0.022);
  let len = 0.2, fc = 1800 * fk;
  const thud = (k) => { const fb = rand(170, 330); noiseHit({ t, pink: true, f: fb, q: 1.0, peak: 0.22 * K * k, a: 0.018, tau: rand(0.016, 0.026), dest }); };
  switch (kind) {
    case 'hook': {                                 // 짧고 마른 '훅'
      len = rand(0.12, 0.2) * (0.75 + 0.25 * fill); fc = expRange(2200, 2800) * fk;
      thud(1.2);
      airStream({ t: t1, pink: true, f: fc, f2: fc * rand(0.5, 0.6), q: 0.5, peak: 2.6 * K, env: airEnv(rand(0.008, 0.014), len, 2.2), dest });
      airStream({ t: t1, f: fc * 1.5, f2: fc * 0.9, q: 0.4, peak: (soft ? 0.25 : 0.5) * K, env: airEnv(0.012, len * 0.7, 2.6), dest });
      airStream({ t: t1, pink: true, type: 'lowpass', f: 420, q: 0.6, peak: 0.7 * K, env: airEnv(0.01, len * 0.5, 2), dest });   // 공기 덩어리가 툭 밀리는 낮은 몸통
      break;
    }
    case 'push': {                                 // 길게 미는 '쉬이익': 버티다 빠지고, 중심이 위 → 아래로 흐른다
      len = rand(0.85, 1.2) * (0.75 + 0.25 * fill); fc = expRange(2500, 3100) * fk;
      const rise = rand(0.1, 0.16), e = [[rise, 1]];
      for (let i = 1; i <= 7; i++) { const x = i / 7; e.push([rise + (len - rise) * x, (x < 0.55 ? 1 - 0.35 * x : 0.81 * Math.pow((1 - x) / 0.45, 1.5)) * rand(0.9, 1.08)]); }
      e[e.length - 1][1] = 0;
      thud(0.7);
      airStream({ t: t1, f: fc, f2: fc * rand(0.38, 0.46), q: 0.35, peak: (soft ? 0.7 : 1.1) * K, env: e, dest });
      airStream({ t: t1, pink: true, f: fc * 0.5, f2: fc * 0.24, q: 0.4, peak: (soft ? 2.6 : 1.8) * K, env: e.map((p) => [p[0] * 1.04, p[1]]), dest });
      airStream({ t: t1 + rise, type: 'lowpass', f: 3600, f2: 1800, q: 0.5, peak: 0.14 * K, env: airEnv(0.2, len - rise, 1.2), dest });
      break;
    }
    case 'double': {                               // 끊어 부는 '훅-훅(-훅)'
      const n = fill > 0.5 ? 3 : 2, gapB = rand(0.25, 0.3), part = rand(0.06, 0.085);   // 덩어리 사이가 완전히 끊긴다
      fc = expRange(950, 1250) * fk; len = gapB * (n - 1) + part;
      const tone = [1, 0.78, 1.18], lev = [1, 0.72, 0.5];
      thud(0.8);
      for (let i = 0; i < n; i++) {
        const tt = t1 + i * gapB * rand(0.94, 1.06), f = fc * tone[i];
        airStream({ t: tt, pink: true, f, f2: f * 0.6, q: 0.55, peak: 2.4 * K * lev[i], env: airEnv(0.02, part, 2), dest });
        airStream({ t: tt, pink: true, type: 'lowpass', f: 350, q: 0.6, peak: 0.6 * K * lev[i], env: airEnv(0.02, part * 0.8, 2.4), dest });
      }
      break;
    }
    case 'leak': {                                 // 약하게 새는 '스으': 고역 없이, 떨리며
      len = rand(0.7, 0.95); fc = rand(1150, 1550) * Math.min(1, fk + 0.15);
      const e = [[rand(0.13, 0.18), 0.85]];
      for (let i = 1; i <= 6; i++) e.push([e[0][0] + (len - e[0][0]) * i / 6, (1 - i / 6.5) * rand(0.6, 1)]);
      e[e.length - 1][1] = 0;
      airStream({ t: t1, pink: true, type: 'lowpass', f: fc, f2: fc * 0.75, q: 0.6, peak: 2.4 * K, env: e, dest });
      airStream({ t: t1, pink: true, f: fc * 0.8, q: 0.8, peak: 1.2 * K, env: e, dest });
      break;
    }
    case 'nozzle': {                               // 바람 끝에 노즐 관이 살짝 운다
      len = rand(0.3, 0.4) * (0.75 + 0.25 * fill); fc = expRange(650, 850) * fk;
      const fr = expRange(900, 1300) * (0.8 + 0.2 * Math.min(1.2, fk)), on = len * rand(0.25, 0.35);
      thud(0.8);
      airStream({ t: t1, pink: true, f: fc, f2: fc * 0.7, q: 1.0, peak: 2.4 * K, env: [[0.09, 1], [len * 0.6, 0.8], [len, 0]], dest });   // 느리게 올라와 버티는 어두운 바람
      airStream({ t: t1 + on, f: fr * 0.97, f2: fr * 1.03, q: rand(14, 18), peak: 5.5 * K, env: [[len - on, 1], [len - on + 0.16, 0.8], [len - on + 0.5, 0]], dest });   // 관 공명이 뒤늦게 올라와 남는다
      if (fr * 3 < 5200) airStream({ t: t1 + on, f: fr * 3, q: 16, peak: 0.5 * K, env: [[len - on, 1], [len - on + 0.12, 0]], dest });
      len += 0.2;
      break;
    }
    default: {                                     // weak: 덜 찬 벌브의 힘없는 '푸스스' — 중간에 몇 번 꺼진다
      len = rand(0.22, 0.3); fc = rand(420, 620) * Math.min(1, fk + 0.1);
      thud(2.2);                                   // 덜 찬 벌브는 쭈그러드는 고무 '뿍'이 바람보다 크다
      const n = 4 + Math.floor(Math.random() * 3), e = [[0.07, 1]];
      for (let i = 1; i <= n; i++) { const x = 0.07 + (len - 0.07) * (i - 0.5) / n; e.push([x, rand(0.03, 0.09)]); e.push([0.07 + (len - 0.07) * i / n, i === n ? 0 : rand(0.55, 0.9) * (1 - i / (n + 1))]); }   // 거의 꺼졌다 다시 '푸, 스, 스'
      airStream({ t: t1, pink: true, type: 'lowpass', f: fc, f2: fc * 0.7, q: 0.7, peak: 3.4 * K, env: e, dest });
      airStream({ t: t1, pink: true, type: 'lowpass', f: 380, q: 0.6, peak: 0.9 * K, env: airEnv(0.08, len, 1.5), dest });
    }
  }
  airSurface(t1, K * Math.min(1.3, 1 / Math.sqrt(AIR_KIND_LEVEL[kind])), len, fc, SU, d, pool, mat, dest);   // 되튐은 바람 세기를 따라간다 (약한 바람은 면 소리도 약하다 — 뼈대 차이가 면 소리에 묻히지 않게)
  // 놓음: 빨아들이는 '후웁' — 아주 작게만
  if (kind !== 'leak' && kind !== 'weak') {
    const t2 = t1 + len + rand(0.02, 0.08), up = (0.08 + 0.05 * s) * (0.7 + 0.3 * fill), fi = rand(480, 800);
    noiseHit({ t: t2, pink: true, f: fi, f2: fi * rand(1.2, 1.4), sweep: up, q: 0.7, peak: 0.35 * K, a: up, tau: rand(0.03, 0.045), dest });
  }
  return len;
}

/** 바람에 날리는 입자 소리. amt = 날아간 양(0..1), dest = 젖음 로우패스를 지나는 버스, dry = 바람 자체의 버스(젖음과 무관) */
function airParticles(t, mat, amt, wet, s, dest, dry) {
  const K = AIR_LEVEL * LEVEL.loop * TRIM.air * s;
  if (wet > 0.3) noiseHit({ t: t + 0.01, type: 'highpass', f: rand(4200, 5600), q: 0.6, peak: 0.35 * K * wet, a: 0.03, tau: rand(0.04, 0.07), dest: dry });   // 젖은 면: 물기가 밀리는 '치익'
  if (!(amt > 0.03)) {
    // 날릴 것이 없다(금속·점토·젖은 면): 표면에 부딪혀 퍼지는 약한 반사음만
    if (mat === 'metal' || mat === 'stone') noiseHit({ t: t + rand(0.01, 0.016), f: expRange(1700, 2600), q: 2.2, peak: 0.5 * K, a: 0.006, tau: rand(0.02, 0.035), dest: dry });
    return;
  }
  const a = AIR_PART * K * Math.sqrt(amt) * rand(0.85, 1.1), v = airVariant(mat, 4);
  const tick = (tt, f, q, pk, tau) => noiseHit({ t: tt, f, q, peak: pk, a: 0.0008, tau, dest });
  switch (mat) {
    case 'sand': {                                  // 고운 알갱이가 쓸려 흩어지는 '사르르' + 끝에 낱알 몇 개
      const n = v === 1 ? 2 : 1;
      for (let i = 0; i < n; i++) texHit({ t: t + i * rand(0.05, 0.09), mat: 'sand', rate: rand(1.0, 1.55) * (v === 2 ? 1.25 : 1), peak: 1.8 * a / n * (i ? 0.7 : 1), a: v === 3 ? 0.09 : 0.04, tau: rand(0.08, 0.14), hp: 2400, lp: 9500, dest });
      const g = 2 + Math.floor(Math.random() * 4);
      for (let i = 0; i < g; i++) tick(t + rand(0.16, 0.42), expRange(3200, 6500), rand(2, 4), 0.6 * a * rand(0.4, 1), rand(0.0015, 0.003));
      break;
    }
    case 'soil': {                                  // 굵고 둔한 부스러기 '사락/투둑'
      texHit({ t, mat: 'soil', rate: rand(0.75, 1.0), peak: 2.4 * a, a: 0.03, tau: rand(0.05, 0.09), hp: 450, lp: v === 0 ? 2600 : 3600, dest });
      const g = 2 + (v % 3);
      for (let i = 0; i < g; i++) {
        const tt = t + rand(0.03, 0.22);
        noiseHit({ t: tt, pink: true, f: expRange(280, 720), q: 1.5, peak: 1.2 * a * rand(0.5, 1), a: 0.0015, tau: rand(0.006, 0.011), dest });
        if (v >= 2) tick(tt + 0.002, expRange(1200, 2200), 2.5, 0.5 * a, 0.003);
      }
      break;
    }
    case 'plaster': case 'softplaster': {           // 아주 고운 분말: 입자감 없는 먼지 구름 '후우—', 가끔 조각 '톡'
      const soft = mat === 'softplaster', f = soft ? rand(3000, 4200) : rand(4000, 5400);   // 2026-12-03 저녁: 6 kHz 위가 쏘지 않게 낮춤
      noiseHit({ t: t + 0.02, f, f2: f * rand(0.75, 0.9), sweep: 0.25, q: 0.5, peak: 0.65 * a, a: v === 0 ? 0.11 : 0.07, tau: rand(0.1, 0.16), dest });
      if (v === 1) noiseHit({ t: t + 0.09, f: f * 1.25, q: 0.7, peak: 0.35 * a, a: 0.08, tau: 0.09, dest });   // 두 번째 구름
      if (v >= 2 && Math.random() < 0.75) { const tt = t + rand(0.06, 0.2); tick(tt, expRange(1200, 2100), 3, 1.5 * a, 0.004); if (v === 3) tick(tt + rand(0.05, 0.09), expRange(1400, 2400), 3, 0.8 * a, 0.003); }
      break;
    }
    case 'sandstone': case 'stone': {               // 가루는 조금, 작은 돌 부스러기가 드문드문 '또르르'
      const st = mat === 'stone';
      if (!st) texHit({ t, mat: 'sandstone', rate: rand(0.9, 1.2), peak: 2.2 * a, a: 0.04, tau: rand(0.05, 0.08), hp: 1400, lp: 6000, dest });
      else noiseHit({ t: t + 0.02, f: rand(5200, 6800), q: 0.6, peak: 0.5 * a, a: 0.06, tau: 0.07, dest });
      if (v !== 0 || !st) rollPebbles(t + rand(0.05, 0.14), (st ? 2.6 : 1.9) * a, dest, v === 3 ? 4 : 2 + (v % 2));
      break;
    }
    case 'rust': case 'paint': {                    // 마른 박편이 떨리는 '파사삭' (얇고 건조). 도색 껍질은 더 드물게
      const n = mat === 'paint' ? 2 + (v % 2) : 5 + v + Math.floor(Math.random() * 3), span = rand(0.07, 0.15);
      let k = 1;
      for (let i = 0; i < n; i++) { tick(t + 0.015 + span * (i / n) * rand(0.8, 1.2), expRange(4300, 8200), rand(2, 3.5), 2.0 * a * k * rand(0.6, 1), rand(0.0012, 0.0028)); k *= 0.9; }
      noiseHit({ t: t + 0.02, type: 'highpass', f: 5200, q: 0.6, peak: 0.45 * a, a: 0.03, tau: 0.05, dest });
      if (v === 2) tick(t + span + rand(0.08, 0.16), expRange(3000, 4600), 4, 0.9 * a, 0.004);   // 박편 하나가 늦게 떨어진다
      break;
    }
    case 'gravel': {                                // 자갈은 안 날아간다: 사이의 모래만 조금 + 알갱이 '딱/톡' 가끔
      texHit({ t, mat: 'sand', rate: rand(0.85, 1.1), peak: 1.6 * a, a: 0.04, tau: rand(0.05, 0.08), hp: 2000, lp: 7500, dest });
      const g = v === 0 ? 0 : v === 3 ? 2 : 1;
      for (let i = 0; i < g; i++) { const tt = t + rand(0.05, 0.25); tick(tt, expRange(1500, 2700), rand(3, 5), 1.5 * a, rand(0.003, 0.005)); noiseHit({ t: tt, pink: true, type: 'lowpass', f: 600, q: 0.7, peak: 1.2 * a, a: 0.001, tau: 0.008, dest }); }
      break;
    }
    default:
      texHit({ t, mat, rate: rand(0.9, 1.3), peak: 3 * a, a: 0.05, tau: 0.09, hp: 1500, lp: 6000, dest });
  }
}

/** strike('blower', …) 로 직접 부를 때: 쥐기 한 번 + 입자 */
function puff(t, mat, strength, info) {
  S.last.puff = t;
  if (playSample('air', 'blower', mat, { gain: strength, t })) return;
  const dest = group(rand(-0.1, 0.1), 2.0, false, 0, 0);
  const gap = t - airState.lastT, fill = clamp(gap / AIR_REFILL, 0.35, 1), I = info || {};
  airState.lastT = t;
  airSqueeze(t, strength, fill, dest, mat, { gap, kind: I.airKind, depth: I.depth, pool: I.pool });
  airParticles(t + rand(0.03, 0.05), mat, (AIR_DUST[mat] != null ? AIR_DUST[mat] : 0.3) * strength * fill * (AIR_KIND_DUST[airState.kind] || 1), 0, strength, dest, dest);
}

// ───────────────────────── 지속음 (setLoop) ─────────────────────────
// 스펀지·블로워만 이어지는 소리다. 긁기·붓·손은 '덩어리'로 끊어진다: 게이트를 세웠다(앞머리 수직) 닫는다.
const HOLD_KINDS = { water: 1, spray: 1, drill: 1, sonic: 1, scribe: 1, steam: 1, laser: 1 };   // 움직이지 않아도 소리가 나는 종류
const DEFAULT_TOOL = { scrape: 'chisel', brush: 'brush', air: 'blower', water: 'water', spray: 'sprayer', drill: 'drill', wire: 'wirebrush', sponge: 'sponge', hand: 'hand', slide: 'chisel', sonic: 'ultrasonic', scratch: 'chisel', scribe: 'airscribe', steam: 'steamer', laser: 'laser' };

/** 덩어리 하나: 게이트를 peak 로 세웠다가 L 초쯤에서 floor 로 닫는다 */
function chunkGate(param, t, L, floor, peak) {
  param.cancelScheduledValues(t);
  param.setTargetAtTime(peak, t, 0.005);
  param.setTargetAtTime(floor, t + L * 0.75, Math.max(0.012, L * 0.07));
}

// 긁기 (층의 모양). 주파수·밝기·걸림 빈도는 TUNE 에서 온다.
// q = 거친 잡음의 대역 폭, grit = 거친 잡음 양, crackle = 알갱이 터지는 양, zing = 도구 공명이 드러나는 정도
const SCRAPE_MAT = {
  sand:        { q: 0.6, grit: 0.50, crackle: 0.30, zing: 0.1 },
  soil:        { q: 0.7, grit: 0.55, crackle: 0.50, zing: 0.1, clump: 1 },   // 2차: 흙덩이가 떨어지는 낮은 '툭'
  clay:        { q: 0.9, grit: 0.30, crackle: 0.10, zing: 0.0 },   // 점토는 광대역 잡음이 적고 저역 중심 (KpWo60rmWhU)
  plaster:     { q: 0.9, grit: 0.75, crackle: 0.80, zing: 0.5 },
  softplaster: { q: 0.8, grit: 0.65, crackle: 0.60, zing: 0.3, puff: 1 },
  paint:       { q: 1.4, grit: 0.35, crackle: 0.90, zing: 0.6 },
  sandstone:   { q: 0.6, grit: 0.85, crackle: 0.90, zing: 0.6, rattle: 6 },
  stone:       { q: 1.8, grit: 0.50, crackle: 0.35, zing: 1.0 },
  rust:        { q: 1.2, grit: 0.65, crackle: 0.70, zing: 0.9 },
  metal:       { q: 1.5, grit: 0.40, crackle: 0.50, zing: 0.8 },   // 근거 없음
  gravel:      { q: 0.7, grit: 0.60, crackle: 0.80, zing: 0.3, knock: 1 },   // 근거 없음. 2차: 날에 걸린 자갈 알 '딱·달그락'
};
// 도구: gain = 전체 세기, zing/resF/resQ = 도구 공명, len = 덩어리 길이(초), gap = 덩어리 사이(초, 최고 속도에서 짧아짐)
const SCRAPE_TOOL = {
  chisel:     { gain: 1.00, zing: 0.8, resF: 2700, resQ: 8,   len: [0.3, 1.4],  gap: [0.1, 0.35] },   // 금속 도구 긁기: 0.2~1.5초 가변, 간격 405 ms (2cM6d3zZ5GI 560)
  knife:      { gain: 1.25, zing: 0.9, resF: 3400, resQ: 9,   len: [0.2, 0.5],  gap: [0.15, 0.35] },  // 조각칼: 0.2~0.5초 저역 덩어리, 간격 448~747 ms (Sf3Ip1dP-8I 5)
  woodchisel: { gain: 0.90, zing: 0.6, resF: 760,  resQ: 3.5, len: [0.35, 0.6], gap: [0.25, 0.6] },   // 나무 막대: 1.4초마다 0.5초 덩어리 (tlSo38CS1zc 274) — 게임에선 간격을 줄임
  nail:       { gain: 0.70, zing: 1.2, resF: 4300, resQ: 11,  len: [0.12, 0.35], gap: [0.12, 0.3] },  // 측정 없음 — 금속 촉 '칙칙' 에 준함
  dualpick:   { gain: 1.0, zing: 1.0, resF: 4800, resQ: 10,  len: [0.08, 0.25], gap: [0.18, 0.45] },  // 금속 촉 도구: 4~16 kHz 줄 '칙칙' 연타, 1.3회/초, 간격 320 ms (UFfFrDoJc5k 644)
  default:    { gain: 0.80, zing: 0.4, resF: 3000, resQ: 6,   len: [0.2, 0.6],  gap: [0.12, 0.35] },
};
// 2026-12-03 밤: 칼(얇은 강철 날)을 다시 잡으면서 물성별 음량이 바뀐 만큼 되돌리는 조합별 배수 (긁기 합성·녹음 조각 층에 같이 곱한다. 음색은 그대로, p95 를 전과 ±1.5 dB 안으로)
const SCRAPE_PAIR_GAIN = {
  'knife:stone': 0.92, 'knife:sandstone': 0.62, 'knife:plaster': 1.15, 'knife:softplaster': 1.35, 'knife:gravel': 0.85, 'knife:sand': 0.62, 'knife:clay': 1.25, 'knife:rust': 0.84, 'knife:paint': 0.78,
  'knife:metal': 0.5, 'chisel:metal': 0.6, 'nail:metal': 0.6,   // 쇠 날 × 금속: 둔한 합성 '스윽'은 줄이고 쇠와 쇠 층(steelStroke)이 주인공
};
function scrapePairGain(p) { const k = SCRAPE_PAIR_GAIN[p.tool + ':' + p.mat]; return k != null ? k : 1; }
const SCRAPE_FLOOR = 0.05;        // 덩어리 사이에도 남는 게이트 (끌고 있는데 완전히 무음이 되지는 않게)
// 긁기 세 층(몸통·거친 잡음·알갱이)의 기준 세기
const SCRAPE_BODY = 1.6, SCRAPE_GRIT = 1.8, SCRAPE_TEX = 2.6;

// 붓: 물성별 f = 밝기 배수, g = 음량, grain = 쓸리는 알갱이 양
// 2026-12-02 표면 층 추가 (예전엔 녹음 획 8개가 물성과 무관하게 주가 돼 물성 간 평균 거리 0.97):
//   sf/sq = 털이 표면을 쓰는 '표면 쓸림' 대역(Hz)·Q — 매끈하고 단단할수록 높고 좁다(빳빳한 털이 미끄러지는 '스윽'),
//   grit = 획 하나에 걸리는 잔 알갱이 수, gf = 그 대역, damp = 젖은 진흙의 '치덕', knock = 자갈 알이 털에 밀려 구르는 '톡' 확률
//   (측정 없음 — 설계값)
// 2026-12-02 2차 (AI 블라인드 청취에서 붓 11물성이 전부 '돌을 끄는 소리'로 들림 → 음색만이 아니라 시간 구조로 가른다):
//   rateK = 획 박자 배수 (저항이 작은 모래는 길고 고르게, 단단한 돌·금속은 짧고 가볍게 튕기듯, 끈적한 진흙은 느리게)
//   wK    = 획 길이 배수, lp/pitch = 녹음 붓 획의 로우패스(Hz)·재생 속도 (물성마다 털이 내는 소리의 밝기가 다르다)
//   swish = 한 획의 부드러운 '쉬익' 덩어리 세기 (어택이 획의 40%: 붓 끝이 쓸고 지나가는 부풀었다 사그라지는 모양)
//   dens  = 획 하나에 섞이는 입자 텍스처 양(모래: 촘촘한 미세 알갱이 '사르르', 흙: 성긴 덩어리, 석고: 분말이라 거의 없음)
//   clump = 흙덩이가 털에 밀려 구르는 낮은 '툭'(개수), squeal = 단단한 면에서 털이 걸렸다 튕기는 가는 '칙'(개수), ring = 얇은 금속판이 털에 떠는 소리
//   근거: PhISEM(Cook 1997)식 확률 입자 모델 — 입자 크기·밀도·공명 대역이 재질 지각을 좌우한다. 수치는 설계값(측정 없음).
const BRUSH_MAT = {
  sand:        { f: 1.15, g: 1.0, grain: 0.5,  sf: 5200, sq: 0.5, grit: 2, gf: [5000, 9000], rateK: 1.0,  wK: 1.5,  lp: 12000, pitch: 1.0,  swish: 1.6, dens: 0.8 },
  soil:        { f: 0.9,  g: 0.9, grain: 0.6,  sf: 900,  sq: 0.8, grit: 2, gf: [600, 1800],  rateK: 0.85, wK: 1.2,  lp: 3200,  pitch: 0.75, swish: 0.7, dens: 0.5, clump: 7 },
  clay:        { f: 0.6,  g: 0.6, grain: 0,    sf: 480,  sq: 0.9, grit: 0, gf: [400, 900],   rateK: 0.55, wK: 1.6,  lp: 1500,  pitch: 0.7,  swish: 0.5, dens: 0, damp: 0.9 },
  plaster:     { f: 1.0,  g: 0.9, grain: 0.2,  sf: 3200, sq: 0.6, grit: 0, gf: [2000, 4200], rateK: 0.9,  wK: 1.2,  lp: 6000,  pitch: 0.95, swish: 1.0, dens: 0.1 },
  softplaster: { f: 1.0,  g: 0.9, grain: 0.6,  sf: 1800, sq: 0.6, grit: 1, gf: [1200, 2600], rateK: 0.72, wK: 1.5,  lp: 3000,  pitch: 0.82, swish: 1.0, dens: 1.0 },
  paint:       { f: 1.1,  g: 0.8, grain: 0.2,  sf: 5500, sq: 2.5, grit: 2, gf: [3500, 6500], rateK: 1.3,  wK: 0.7,  lp: 9000,  pitch: 1.15, swish: 0.25, dens: 0, squeal: 2, flake: 16 },
  sandstone:   { f: 1.05, g: 1.0, grain: 0.4,  sf: 2200, sq: 0.8, grit: 8, gf: [1400, 3800], rateK: 1.2,  wK: 0.9,  lp: 7000,  pitch: 1.0,  swish: 0.6, dens: 1.5 },
  stone:       { f: 1.2,  g: 0.9, grain: 0.15, sf: 3000, sq: 2.0, grit: 6, gf: [2000, 4500], rateK: 1.25, wK: 0.6,  lp: 9500,  pitch: 1.2,  swish: 0.6, dens: 0.6, squeal: 1 },
  rust:        { f: 1.1,  g: 0.9, grain: 0.4,  sf: 2600, sq: 1.2, grit: 5, gf: [2600, 5600], rateK: 0.95, wK: 0.85, lp: 7000,  pitch: 0.95, swish: 0.6, dens: 1.0, squeal: 0, flake: 6, ring: 0.8 },
  metal:       { f: 1.2,  g: 0.8, grain: 0.1,  sf: 6000, sq: 3.0, grit: 0, gf: [3000, 5000], rateK: 1.6,  wK: 0.5,  lp: 10000, pitch: 1.3,  swish: 0.4, dens: 0, squeal: 1, ring: 4 },
  gravel:      { f: 1.0,  g: 0.9, grain: 0,    sf: 1400, sq: 1.0, grit: 0, gf: [1000, 2600], rateK: 0.7,  wK: 1.0,  lp: 4500,  pitch: 0.85, swish: 0.35, dens: 0, knock: 2, roll: 1 },
};
// 붓은 음량이 아니라 박자와 고역 질감으로 구분한다. 한 번의 '줄' = 털이 표면을 한 번 지나가는 소리.
//   rate = 초당 줄 수(최고 속도), w = 줄의 폭(초), f = 줄의 대역(Hz), bed = 줄 사이에 깔리는 옅은 쓸림, smp = 녹음 획 사용 비율
//   wetMin = 이 도구는 늘 이만큼 젖은 것으로 친다(고역 차단)
const BRUSH_TOOL = {
  // 작은 붓·솔: 폭 0.05~0.1초 고역 줄, 초당 3.3~4개, 4~16 kHz, 상대 약 −11 dB (BGZaBqxqeU0 474, UFfFrDoJc5k 296),
  // 가는 붓: 약한 광대역 클릭 초당 4~5개, −10~−15 dB (tlSo38CS1zc 425)
  brush:    { rate: 4.0, w: [0.05, 0.10], f: [3000, 7000], q: 0.8, bed: 0.35, smp: 0.3, pitch: 1, tick: 0, squish: 0, wetMin: 0, trim: 'brush', surf: 0.8 },
  // 양끝 도구의 솔 끝(뻣뻣한 짧은 솔): 측정 없음. 작은 솔보다 줄이 짧고(0.03~0.06초) 조금 빠르며(4.5회), 털끝이 튕기는 틱을 섞는다
  dualpick: { rate: 4.5, w: [0.03, 0.06], f: [2500, 6500], q: 1.1, bed: 0.2, smp: 0.55, pitch: 1.15, tick: 0.5, squish: 0, wetMin: 0, trim: 'pickbrush', surf: 0.8 },
  // 젖은 붓: 250 Hz~1 kHz 흐림, 1.8회/초, 간격 235 ms, 고역 없음 (jO7OWEmfUtk 1374~1383). 2 kHz 유리 울림은 접시 소리라 뺐다
  wetbrush: { rate: 1.8, w: [0.15, 0.30], f: [200, 550], q: 0.7, bed: 0.5, smp: 0, pitch: 1, tick: 0, squish: 0.35, wetMin: 0.92, trim: 'wetbrush' },
  // 칫솔 (2026-12-02 신규, 측정 없음): 짧고 빳빳한 솔을 앞뒤로 문지른다. 박자는 왕복 '츠카츠카' — 속도에 비례해 초당 5~12번,
  //   줄은 짧고(0.025~0.05초) 붓보다 촘촘하고 거칠다(Q 1.3). 앞으로 밀 때 조금 밝고 당길 때 어둡다(recip).
  //   녹음 획은 조금만(25%) 높여서 쓰고, 털끝이 튕기는 틱을 붓보다 많이 섞는다. 표면 층(BRUSH_MAT.sf)을 더 세게.
  toothbrush: { rate: 12, rateMin: 5, w: [0.025, 0.05], f: [2200, 6000], q: 1.3, bed: 0.3, smp: 0.25, pitch: 1.35, tick: 0.8, squish: 0, wetMin: 0, trim: 'toothbrush', recip: true, surf: 1.0 },
};
// 물컵 붓기: f = 튀는 방울의 밝기, absorb = 물을 빨아들이는 정도(스며드는 소리↑, 고임↓), pool = 고일 수 있는 정도
// 2차 (청각 모형 식별 41%, 쌍 d′≥2 3/55): 물성마다 '물이 어떻게 되는가'가 다른 시간 구조를 만든다 (설계값, 측정 없음)
//   bub = 물줄기 기포 층 세기, br = 기포 높이 배수, fizz = 스며들며 구멍에서 기포가 터지는 '치이' (모래·사암·흙),
//   splat = 튀는 물방울 '톡' 빈도(초당, 비흡수 면), sf = 그 대역(Hz), ring = 얇은 금속판이 물방울에 '팅' 하고 우는 정도,
//   gur = 고인 물 꼴깍 세기, gr = 꼴깍 높이, poolT = 고이는 데 걸리는 시간(초), trick = 자갈 틈으로 졸졸 흐르는 여러 갈래 기포
const WATER_MAT = {
  sand:        { f: 1200, absorb: 0.9,  pool: 0.15, bub: 0.25, br: 1.3,  fizz: 1.4,  splat: 0,  sf: 3000, ring: 0,   gur: 0,   gr: 1,    poolT: 3 },
  soil:        { f: 900,  absorb: 0.7,  pool: 0.5,  bub: 0.45, br: 0.75, fizz: 0.6,  splat: 0,  sf: 1500, ring: 0,   gur: 1.0, gr: 0.75, poolT: 2.2 },
  clay:        { f: 700,  absorb: 0.15, pool: 1.0,  bub: 0.8,  br: 0.6,  fizz: 0,    splat: 0,  sf: 1000, ring: 0,   gur: 1.8, gr: 0.6,  poolT: 0.8 },
  plaster:     { f: 1400, absorb: 0.6,  pool: 0.3,  bub: 0.3,  br: 0.95, fizz: 1.0,  splat: 1,  sf: 2200, ring: 0,   gur: 0.2, gr: 0.85, poolT: 2.6 },   // 마른 석고는 물을 빨리 먹는다: 구멍에서 공기가 빠지는 '치이'
  softplaster: { f: 1300, absorb: 0.6,  pool: 0.5,  bub: 0.2,  br: 0.85, fizz: 0.9,  splat: 0,  sf: 1800, ring: 0,   gur: 0.5, gr: 0.9,  poolT: 2.2 },
  paint:       { f: 1900, absorb: 0.05, pool: 1.0,  bub: 0.5,  br: 1.35, fizz: 0,    splat: 12, sf: 5000, ring: 0,   gur: 0.5, gr: 1.3,  poolT: 1.0 },
  sandstone:   { f: 1400, absorb: 0.65, pool: 0.45, bub: 0.4,  br: 1.3,  fizz: 1.2,  splat: 1,  sf: 2600, ring: 0,   gur: 0.2, gr: 1.1,  poolT: 2.4 },
  stone:       { f: 2000, absorb: 0.05, pool: 1.0,  bub: 0.9,  br: 1.15, fizz: 0,    splat: 5,  sf: 3000, ring: 0,   gur: 1.2, gr: 1.1,  poolT: 0.9 },
  rust:        { f: 1800, absorb: 0.25, pool: 0.8,  bub: 0.5,  br: 0.9,  fizz: 0.8,  splat: 0,  sf: 2600, ring: 0.6, gur: 0.8, gr: 0.8,  poolT: 1.4 },
  metal:       { f: 2200, absorb: 0,    pool: 1.0,  bub: 0.9,  br: 1.6,  fizz: 0,    splat: 7,  sf: 3800, ring: 2,   gur: 0.4, gr: 1.45, poolT: 0.9 },
  gravel:      { f: 1300, absorb: 0.5,  pool: 0.3,  bub: 1.0,  br: 0.9,  fizz: 0.2,  splat: 2,  sf: 2000, ring: 0,   gur: 0.2, gr: 1,    poolT: 3, trick: 1 },
};
const WATER_FR = { sand: 2.0, sandstone: 1.6, soil: 0.85, softplaster: 1.25, plaster: 1.0, rust: 0.7, gravel: 1.3 };
// 맨손 지속음. len = 버스트 길이(초), every = 버스트 시작 간격(초)
//   sweep 손바닥 쓸기: 마른 석고 부스러기 헤집기 = 0.2~0.3초 '쏴' 버스트, 1~16 kHz, 1.9회/초, −8 dB (tlSo38CS1zc 1694),
//         마른 점토 조각 쓸기 = 6~16 kHz '차르르', 2회/초, −12 dB (KpWo60rmWhU 1170)
//   rub   맞비비기: 폭 0.1~0.2초 저역 기둥(60~500 Hz, 16 kHz 까지 가늘게), 2.5~3회/초, 그 영상에서 가장 큼 (jO7OWEmfUtk 1488),
//         젖은 반죽은 끈적한 고역 잔 클릭 + 250 Hz~1 kHz 바닥 (tlSo38CS1zc 1762)
const HAND_LOOP = {
  sweep: { len: [0.2, 0.3], every: [0.42, 0.62], skin: 1.0, skinF: 4000, low: 0.25, tex: 1.0, trim: 'handSweep' },
  rub:   { len: [0.1, 0.2], every: [0.32, 0.42], skin: 0.25, skinF: 2000, low: 1.0, tex: 0.6, trim: 'handRub' },
};
// lowF = 맞비비기 저역 기둥의 대역(Hz, 단단할수록 조금 높다), grit = 비빌 때 손가락 사이에서 부서지는 알갱이(사건당), gf = 그 대역 (2026-12-02 추가)
const HAND_LOOP_MAT = {
  sand: { tex: 1.2, f: 1.2, lowF: 380, grit: 5, gf: [3500, 7000] }, soil: { tex: 0.9, f: 0.8, lowF: 300, grit: 3, gf: [800, 2200] },
  clay: { tex: 0.2, f: 0.5, sticky: 1, lowF: 220, grit: 0, gf: [400, 800] }, plaster: { tex: 0.8, f: 1, lowF: 340, grit: 2, gf: [1800, 3800] },
  softplaster: { tex: 1.0, f: 0.9, lowF: 300, grit: 2, gf: [1400, 3000] }, paint: { tex: 0.6, f: 1.3, lowF: 420, grit: 3, gf: [3500, 6500] },
  sandstone: { tex: 1.0, f: 1, lowF: 360, grit: 5, gf: [1400, 3800] }, stone: { tex: 0.3, f: 1.1, lowF: 460, grit: 0, gf: [2500, 4500] },
  rust: { tex: 0.7, f: 1.1, lowF: 400, grit: 4, gf: [2600, 5600] }, metal: { tex: 0.1, f: 1.2, lowF: 500, grit: 0, gf: [2500, 4000] },
  gravel: { tex: 0.6, f: 0.9, lowF: 330, grit: 2, gf: [1000, 2600] },
};
const handMode = (p) => (p.mode === 'rub' ? 'rub' : 'sweep');
const handSpeed = (p) => (p.mode === 'rub' ? Math.max(p.speed, 0.7) : p.speed);   // 맞비비기는 제자리에서도 소리가 난다
// 전동 조각기: f/q = 갈리는 소리 대역, g = 갈리는 소리 세기, hard = 모터가 눌리는 정도, debris = 튀는 가루 (측정 없음)
// 2026-12-02 보강: lp = 갈리는 소리의 로우패스(무른 물성은 어둡게), ev = 파고드는 사건 종류
//   ('tick' 가는 줄 · 'spark' 단단한 면의 짧은 '칙' · 'damp' 젖은 덩어리가 뭉개짐 · 'knock' 자갈이 튐), motor = 모터음 배수(닿았을 때)
const DRILL_MAT = {
  sand: { f: 2400, q: 0.7, g: 0.25, hard: 0.05, debris: 0.45, lp: 7000, ev: 'tick', motor: 1 }, soil: { f: 1300, q: 0.8, g: 0.35, hard: 0.15, debris: 0.3, lp: 3200, ev: 'tick', motor: 0.95 },
  clay: { f: 600, q: 1.0, g: 0.35, hard: 0.25, debris: 0.05, lp: 1400, ev: 'damp', motor: 0.9 }, plaster: { f: 2200, q: 1.2, g: 0.60, hard: 0.5, debris: 0.5, lp: 5000, ev: 'tick', motor: 0.9 },
  softplaster: { f: 1700, q: 1.0, g: 0.50, hard: 0.35, debris: 0.55, lp: 3800, ev: 'tick', motor: 0.9 }, paint: { f: 3200, q: 1.6, g: 0.40, hard: 0.5, debris: 0.4, lp: 6500, ev: 'spark', motor: 0.95 },
  sandstone: { f: 2600, q: 1.1, g: 0.75, hard: 0.7, debris: 0.6, lp: 5500, ev: 'tick', motor: 0.85 }, stone: { f: 3600, q: 2.2, g: 0.80, hard: 1.0, debris: 0.2, lp: 7000, ev: 'spark', motor: 0.8 },
  rust: { f: 3000, q: 1.8, g: 0.70, hard: 0.7, debris: 0.4, lp: 6500, ev: 'spark', motor: 0.85 },
  metal: { f: 3200, q: 4.0, g: 0.55, hard: 0.8, debris: 0.1, lp: 7000, ev: 'spark', motor: 0.85 }, gravel: { f: 2000, q: 1.0, g: 0.65, hard: 0.7, debris: 0.4, lp: 4800, ev: 'knock', motor: 0.85 },
};
// 와이어 브러시: g = 음량, tex = 벗겨지는 가루, bright = 밝기 배수 (측정 없음)
// 2026-12-02 물성 구분 보강 (예전엔 녹음 1개가 주 층이라 물성 간 평균 거리 0.66):
//   smp = 녹음 반복의 음량 배수, syn = 합성 층 비율(녹음과 함께 남길 양), rate = 털 튕김 빈도 배수, tf = 튕김 대역,
//   flake = 박편이 벗겨지는 '파사삭' 양(초당 사건), low = 무른 면을 문지르는 둔한 저역, spark = 단단한 면의 가는 '칙'
const WIRE_MAT = {
  rust:        { g: 1.0,  tex: 0.5,  bright: 1.0,  smp: 1.0,  syn: 0.55, rate: 1.2,  tf: [2600, 5200], flake: 14, low: 0 },
  paint:       { g: 0.8,  tex: 0.5,  bright: 1.1,  smp: 0.9,  syn: 0.55, rate: 1.0,  tf: [3000, 5600], flake: 9,  low: 0 },
  stone:       { g: 0.9,  tex: 0.15, bright: 1.15, smp: 0.85, syn: 0.6,  rate: 0.9,  tf: [3000, 6000], flake: 0,  low: 0, spark: 5 },
  metal:       { g: 0.9,  tex: 0.2,  bright: 1.1,  smp: 0.8,  syn: 0.7,  rate: 1.5,  tf: [2000, 3800], flake: 0,  low: 0, ring: 1 },
  gravel:      { g: 0.6,  tex: 0.3,  bright: 0.9,  smp: 0.6,  syn: 0.7,  rate: 0.7,  tf: [2000, 4000], flake: 0,  low: 0.2, knock: 3 },
  sandstone:   { g: 0.9,  tex: 0.4,  bright: 1.0,  smp: 0.75, syn: 0.7,  rate: 1.0,  tf: [2200, 4500], flake: 4,  low: 0.15 },
  plaster:     { g: 0.7,  tex: 0.4,  bright: 0.85, smp: 0.55, syn: 0.8,  rate: 0.6,  tf: [2000, 3800], flake: 2,  low: 0.3 },
  softplaster: { g: 0.65, tex: 0.4,  bright: 0.8,  smp: 0.45, syn: 0.8,  rate: 0.5,  tf: [1800, 3400], flake: 1,  low: 0.4 },
  soil:        { g: 0.5,  tex: 0.3,  bright: 0.7,  smp: 0.35, syn: 0.9,  rate: 0.4,  tf: [1200, 2600], flake: 0,  low: 0.6 },
  sand:        { g: 0.45, tex: 0.3,  bright: 0.8,  smp: 0.4,  syn: 0.9,  rate: 0.5,  tf: [3000, 6500], flake: 0,  low: 0.2 },
  clay:        { g: 0.4,  tex: 0.05, bright: 0.6,  smp: 0.2,  syn: 1.0,  rate: 0.15, tf: [1000, 2000], flake: 0,  low: 0.9 },
};
// 스펀지 (2026-12-02 물성 구분 보강 — 예전엔 음량 배수 하나라 물성 간 평균 거리 0.39, 11물성이 사실상 한 소리):
//   w = '찌걱' 빈도 배수(물기를 머금는 정도), grit = 스펀지 밑에서 구르는 잔 알갱이(초당), gf = 그 대역,
//   squeak = 매끈하고 단단한 면에서 고무처럼 '뽀득' 하는 정도, lp = 문지르는 쉬익의 로우패스(Hz), bodyF = 낮은 문지름 대역(Hz)
//   ※ 엔진(game.js)은 스펀지에 mat 을 넘기지 않아 늘 키트의 첫 물성으로 불린다 — 보고서의 호출 변경 제안 참고.
// 3차 (청각 모형 식별 38% — 이어지는 쉬익이 모든 물성에서 같아 물성 사건이 묻혔다): 문지르는 '획' 단위로 바꾸고 마찰의 종류를 물성마다 다르게.
//   fr = 마찰 종류: 'squeak' 매끈한 면에서 젖은 스펀지가 붙었다 미끄러지는 '끽끽'(점착-미끄럼, 초당 20~35번의 좁은 대역 펄스)
//        'rasp' 거친 면의 '버석'(넓은 대역 + 굵은 알갱이) · 'squelch' 진흙의 '질척'(저역 뭉개짐 + 흡착 '뽁') · 'rub' 석고의 부드러운 '스윽' · 'grit' 모래의 잔 '사각'
//   fF = 마찰 대역(Hz), rateK = 획 박자 배수(끈적할수록 느리게), sq = 물이 짜이는 '츱' 양
const SPONGE_MAT = {
  clay:        { w: 1.5, grit: 0,  gf: [500, 900],   squeak: 0,   lp: 2400, bodyF: 420,  fr: 'squelch', fF: 450,  rateK: 0.6, sq: 1.2 },
  soil:        { w: 1.2, grit: 7,  gf: [800, 2200],  squeak: 0,   lp: 3800, bodyF: 600,  fr: 'squelch', fF: 700,  rateK: 0.8, sq: 0.6, crumb: 1 },
  sand:        { w: 1.0, grit: 16, gf: [3000, 7000], squeak: 0,   lp: 7500, bodyF: 700,  fr: 'grit',    fF: 5000, rateK: 1.0, sq: 0.4 },
  plaster:     { w: 0.9, grit: 2,  gf: [1500, 3000], squeak: 0.1, lp: 5000, bodyF: 800,  fr: 'rub',     fF: 2200, rateK: 1.0, sq: 0.6 },
  softplaster: { w: 0.9, grit: 3,  gf: [1300, 2600], squeak: 0,   lp: 4300, bodyF: 700,  fr: 'rub',     fF: 1500, rateK: 0.85, sq: 0.8 },
  paint:       { w: 0.8, grit: 0,  gf: [3000, 5000], squeak: 1.0, lp: 7000, bodyF: 1100, fr: 'squeak',  fF: 1250, rateK: 1.0, sq: 0.5, flake: 1 },
  sandstone:   { w: 0.9, grit: 12, gf: [1500, 4000], squeak: 0,   lp: 5500, bodyF: 800,  fr: 'rasp',    fF: 2500, rateK: 1.0, sq: 0.4 },
  stone:       { w: 0.8, grit: 2,  gf: [2500, 4500], squeak: 0.5, lp: 5000, bodyF: 1300, fr: 'squeak',  fF: 850,  rateK: 1.1, sq: 0.3 },
  rust:        { w: 0.9, grit: 10, gf: [2500, 5500], squeak: 0,   lp: 4200, bodyF: 700,  fr: 'rasp',    fF: 3400, rateK: 1.0, sq: 0.4, ring: 0.4 },
  metal:       { w: 0.7, grit: 0,  gf: [3000, 5000], squeak: 1.5, lp: 8000, bodyF: 1600, fr: 'squeak',  fF: 1900, rateK: 1.3, sq: 0.2, ring: 1 },
  gravel:      { w: 0.9, grit: 4,  gf: [900, 2400],  squeak: 0.1, lp: 5000, bodyF: 700,  fr: 'rasp',    fF: 1500, rateK: 0.8, sq: 0.4, knock: 1 },
};
// 초음파 세척기 (2026-12-02 신규 kind 'sonic', 측정 없음 — 전동 조각기와 다른 소리):
//   모터가 없다. 손잡이에서 나는 가늘고 높은 '이—' (좁은 잡음 대역, 사인 아님) + 아주 작은 전기 험,
//   팁이 표면에 닿으면 표면이 잘게 떨리는 '지지직'(물성 대역 잡음을 빠르게 떨림) + 털려 나가는 잔 입자.
//   f/q = 떨림 대역, g = 떨림 세기, tick = 털려 나가는 알갱이(초당), tf = 그 대역, ring = 얇은 금속이 같이 우는 정도, damp = 무른 면이 진동을 먹는 정도
const SONIC_MAT = {
  sand:        { f: 4800, q: 0.8, g: 0.5,  tick: 18, tf: [4000, 8000], damp: 0 },
  soil:        { f: 1700, q: 0.9, g: 0.5,  tick: 10, tf: [1200, 2800], damp: 0.3 },
  clay:        { f: 700,  q: 1.2, g: 0.35, tick: 0,  tf: [500, 900],   damp: 0.8 },
  plaster:     { f: 2600, q: 1.0, g: 0.6,  tick: 8,  tf: [2000, 4500], damp: 0.1 },
  softplaster: { f: 2000, q: 0.9, g: 0.6,  tick: 10, tf: [1600, 3600], damp: 0.25 },
  paint:       { f: 4400, q: 2.0, g: 0.5,  tick: 14, tf: [3500, 7000], damp: 0 },
  sandstone:   { f: 2900, q: 1.0, g: 0.6,  tick: 12, tf: [1500, 4000], damp: 0 },
  stone:       { f: 3600, q: 3.0, g: 0.35, tick: 3,  tf: [2500, 5000], damp: 0 },
  rust:        { f: 3800, q: 1.8, g: 0.7,  tick: 22, tf: [3000, 6500], damp: 0 },
  metal:       { f: 2400, q: 6.0, g: 0.4,  tick: 0,  tf: [2000, 3000], damp: 0, ring: 1 },
  gravel:      { f: 2200, q: 1.2, g: 0.5,  tick: 6,  tf: [1200, 3000], damp: 0 },
};

function loopSrc(buf, rate) {
  const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true;
  if (rate) s.playbackRate.value = rate;
  s.start(0, Math.random() * (buf.duration - 0.05));
  return s;
}
function oscNode(type, f) { const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; o.start(); return o; }
/** 흔들림 신호를 depth 만큼 param 에 더한다. 반환값의 playbackRate 로 흔들림 빠르기를 바꾼다. */
function wobbleInto(param, buf, depth) {
  const s = loopSrc(buf, 1), g = gainNode(depth);
  s.connect(g); g.connect(param);
  return s;
}
const to = (param, v, t, tc) => param.setTargetAtTime(v, t, tc);

/** 물성 텍스처를 반복 재생하는 자리. 물성이 바뀌면 새 소스로 부드럽게 갈아탄다. */
function texSlot(dest) { return { dest, mat: null, src: null, g: null }; }
function setTex(slot, mat, t) {
  const key = TEX[mat] ? mat : 'plaster';
  if (slot.mat === key) return;
  slot.mat = key;
  if (slot.src) {
    const os = slot.src, og = slot.g;
    og.gain.setTargetAtTime(0, t, 0.04);
    os.onended = () => { try { og.disconnect(); } catch { /* 무시 */ } };
    os.stop(t + 0.35);
  }
  slot.src = loopSrc(texture(key), 1);
  slot.g = gainNode(0); slot.g.gain.setTargetAtTime(1, t, 0.04);
  chain(slot.src, slot.g, slot.dest);
}

// 각 종류: build(v) 는 노드를 한 번만 만들고, update(v, p, t, fresh) 는 값만 부드럽게 옮긴다.
// event(v, p, t) 는 불규칙한 단발(덩어리·줄·방울)을 하나 내고 다음 사건까지의 간격(초)을 돌려준다.
// 단발은 v.bus 로 보낸다 → 젖음 로우패스와 꺼짐 페이드를 함께 받는다.
const LOOPS = {
  // ── 긁기: 이어지는 잡음이 아니라 덩어리로 끊어진다. 금속 도구 = 0.2~1.5초 가변 덩어리 (2cM6d3zZ5GI 560),
  //    조각칼 = 0.2~0.5초 저역 덩어리 (Sf3Ip1dP-8I 5). 낮은 몸통이 바닥이고, 밝은 층은 얇게, 알갱이는 덩어리 안에서 터진다 ──
  scrape: {
    build(v) {
      v.gate = gainNode(SCRAPE_FLOOR); v.gate.connect(v.synth);
      v.lowBp = biquad('lowpass', 280, 0.7);                        // 몸통: 60~300 Hz 의 낮고 둔한 쓸림
      v.lowSway = gainNode(0.45); v.wobLow = wobbleInto(v.lowSway.gain, B.fast, 0.55);
      v.low = gainNode(0);
      chain(loopSrc(B.pink), v.lowBp, v.lowSway, v.low, v.gate);
      const mix = gainNode(1);
      loopSrc(B.white).connect(mix);
      const pk = gainNode(1.6); loopSrc(B.pink).connect(pk); pk.connect(mix);
      v.bp = biquad('bandpass', 2000, 0.9);                         // 거친 잡음 (1~16 kHz 의 고른 잡음)
      v.flutter = gainNode(0.5);
      v.wob = wobbleInto(v.flutter.gain, B.fast, 0.5);
      v.grit = gainNode(0);
      chain(mix, v.bp, v.flutter, v.grit, v.gate);
      v.res = biquad('bandpass', 3000, 8); v.resG = gainNode(0);    // 도구 자체의 공명
      chain(v.flutter, v.res, v.resG, v.gate);
      v.texG = gainNode(0); v.texHp = biquad('highpass', 500, 0.7); v.texLp = biquad('lowpass', 6000, 0.7);
      v.texSway = gainNode(0.45); v.wobTex = wobbleInto(v.texSway.gain, B.slow, 0.55);
      chain(v.texHp, v.texLp, v.texSway, v.texG, v.gate);
      v.tex = texSlot(v.texHp);
    },
    update(v, p, t) {
      const M = pickRow(SCRAPE_MAT, p.mat), T = SCRAPE_TOOL[p.tool] || SCRAPE_TOOL.default, U = tune(p.tool, p.mat);
      const s = p.speed, sp = Math.pow(s, 0.8), L = LEVEL.loop * TRIM.scrape * (recScrapeOn(p) ? 0.85 : 1) * scrapePairGain(p), SV = SCRAPE_VAR[v.vari || 0];
      // 2026-12-03: 젖은 흙·모래·석고는 마른 '사각'과 가루 터짐이 사라지고(soak), 몸통 대역이 종류별로 옮겨 간다 (진흙 낮게 · 석고 반죽 중역 '스윽' · 젖은 모래 조금 높게)
      const st = p.st, soak = st && st.kind !== 'film' ? st.k : 0, dry = Math.min(1 - 0.5 * p.wet, 1 - 0.65 * soak);
      const bodyK = !soak ? 1 : st.kind === 'mud' ? 1 - 0.2 * soak : st.kind === 'paste' ? 1 + 0.7 * soak : 1 + 0.9 * soak;
      setTex(v.tex, p.mat, t);
      to(v.lowBp.frequency, hz((U.scrapeBodyF || U.body) * (0.9 + 0.35 * s) * (1 - 0.15 * p.wet) * bodyK), t, 0.06);
      to(v.low.gain, (U.scrapeBody || U.bodyGain) * T.gain * sp * SCRAPE_BODY * L * (1 - 0.3 * soak) * SV.body, t, 0.05);
      to(v.bp.frequency, hz(U.bright * (0.7 + 0.7 * s) * dry * SV.bright), t, 0.05);
      to(v.bp.Q, M.q, t, 0.05);
      const slick = st && st.kind === 'film' ? 1 - 0.3 * st.k : 1;   // 물막이 윤활: 젖은 돌·금속은 거친 잡음·도구 공명이 조금 준다
      to(v.grit.gain, M.grit * U.brightGain * T.gain * sp * SCRAPE_GRIT * dry * slick * L, t, 0.045);
      to(v.res.frequency, hz(T.resF * (0.9 + 0.25 * s)), t, 0.06);
      to(v.res.Q, T.resQ, t, 0.06);
      to(v.resG.gain, M.zing * T.zing * U.brightGain * sp * 0.12 * dry * slick * L, t, 0.05);
      to(v.texLp.frequency, hz(Math.min(9000, (U.bright * 1.6 + 1500 * s) * dry)), t, 0.06);
      to(v.texG.gain, M.crackle * U.brightGain * T.gain * Math.pow(s, 0.7) * SCRAPE_TEX * dry * (1 - 0.6 * soak) * L, t, 0.045);
      to(v.tex.src.playbackRate, 0.55 + 0.6 * s, t, 0.08);
      to(v.wob.playbackRate, 0.5 + 1.2 * s, t, 0.1);
      to(v.wobLow.playbackRate, 0.12 + 0.3 * s, t, 0.1);
      to(v.wobTex.playbackRate, 1.5 + 3 * s, t, 0.1);
    },
    event(v, p, t) {                                                // 덩어리 하나 + 그 안에서 도구 끝이 요철에 걸리는 '틱'·'톡'
      if (p.speed < 0.06) { to(v.gate.gain, SCRAPE_FLOOR, t, 0.04); return 0.06; }
      const T = SCRAPE_TOOL[p.tool] || SCRAPE_TOOL.default, U = tune(p.tool, p.mat);
      const soak = p.st && p.st.kind !== 'film' ? p.st.k : 0;         // 젖은 흙·석고는 끈적하게 끌려 덩어리가 길고 느리다
      const SV = scrapeVar(v);                                        // 긁는 모양 변형 (보통·결 따라·걸렸다 풀림·굵은 알갱이)
      const L = expRange(T.len[0], T.len[1]) * (0.8 + 0.4 * p.speed) * (1 + 0.45 * soak) * SV.len;
      const gap = rand(T.gap[0], T.gap[1]) * (1.3 - 0.5 * p.speed) * SV.gap;
      chunkGate(v.gate.gain, t, L, SCRAPE_FLOOR, rand(0.75, 1));
      const dry = Math.min(1 - 0.5 * p.wet, 1 - 0.65 * soak), PG = scrapePairGain(p), LV = LEVEL.loop * TRIM.scrape * PG;
      const n = 1 + Math.round(U.grain * L * p.speed * 0.8 * rand(0.6, 1.4) * SV.grain);
      for (let i = 0; i < n; i++) {
        const tt = i ? t + rand(0.01, L) : t, k = (i ? rand(0.25, 0.8) : 1) * (0.4 + 0.6 * p.speed) * LV, pan = rand(-0.15, 0.15);
        noiseHit({ t: tt, f: U.bright * rand(0.7, 1.4) * dry * SV.bright, q: 0.6, peak: 0.12 * k * (p.tool === 'knife' ? 0.75 : Math.min(1, U.brightGain + 0.3)) * dry,   /* 칼: 밝은 층을 키운 만큼 '틱' 최고값이 오르지 않게 예전 값(0.75)으로 */ a: 0.0008, tau: rand(0.003, 0.012) * SV.tau, pan, dest: v.bus });
        noiseHit({ t: tt, pink: true, type: 'lowpass', f: (U.scrapeBodyF || U.body) * rand(1.6, 2.4), q: 0.7, peak: 0.2 * k * (U.scrapeBody || U.bodyGain), a: 0.002, tau: Math.min(0.12, (U.decay / 2.3) * 0.25), pan, dest: v.bus });
      }
      if (SV.slip) noiseHit({ t: t + L, f: U.bright * rand(1.1, 1.5) * dry, q: 1.2, peak: 0.1 * (0.4 + 0.6 * p.speed) * LV * dry, a: 0.0006, tau: 0.004, pan: rand(-0.15, 0.15), dest: v.bus });   // 걸렸던 끝이 풀리는 '틱'
      const SM = pickRow(SCRAPE_MAT, p.mat), LK = LEVEL.loop * TRIM.scrape * PG * (0.4 + 0.6 * p.speed);
      if (SM.knock && Math.random() < 0.7) { const tk = t + rand(0, L); rollPebbles(tk, 0.5 * LK, v.bus, 2 + Math.floor(Math.random() * 2)); }
      if (SM.puff && Math.random() < 0.7) noiseHit({ t: t + rand(0, L), pink: true, f: rand(1200, 1700), f2: 900, sweep: 0.08, q: 0.8, peak: 0.35 * LK, a: 0.012, tau: rand(0.04, 0.07), pan: rand(-0.15, 0.15), dest: v.bus });   // 무른 석고: 가루로 꺼지는 '퍽'
      if (SM.rattle) for (let i = 0; i < SM.rattle * rand(0.5, 1.2); i++) noiseHit({ t: t + rand(0, L), f: expRange(1800, 4200), q: 2.5, peak: 0.25 * LK * rand(0.4, 1), a: 0.0006, tau: rand(0.002, 0.004), pan: rand(-0.15, 0.15), dest: v.bus });   // 사암: 모래알 '사그락'
      if (SM.clump && Math.random() < 0.6) for (let i = 0; i < 2; i++) noiseHit({ t: t + rand(0, L), pink: true, type: 'lowpass', f: rand(260, 420), q: 0.7, peak: 0.45 * LK, a: 0.002, tau: rand(0.015, 0.025), pan: rand(-0.15, 0.15), dest: v.bus });
      return L + gap;
    },
  },

  // ── 붓: 털이 지나가는 '줄'이 초당 3~5번. 줄 사이에는 옅은 쓸림만 남는다. 도구마다 박자·줄 폭·대역이 다르다 ──
  brush: {
    build(v) {
      v.bp = biquad('bandpass', 2400, 0.7);
      v.sway = gainNode(0.7); v.wob = wobbleInto(v.sway.gain, B.slow, 0.3);
      v.body = gainNode(0);
      chain(loopSrc(B.pink), v.bp, v.sway, v.body, v.synth);
      v.texG = gainNode(0); v.tex = texSlot(v.texG); v.texG.connect(v.synth);
    },
    wetMin(p) { return (BRUSH_TOOL[p.tool] || BRUSH_TOOL.brush).wetMin; },
    update(v, p, t) {
      const M = pickRow(BRUSH_MAT, p.mat), T = BRUSH_TOOL[p.tool] || BRUSH_TOOL.brush, s = p.speed;
      const L = LEVEL.loop * TRIM[T.trim];
      setTex(v.tex, p.mat, t);
      to(v.bp.frequency, hz(Math.sqrt(T.f[0] * T.f[1]) * (0.8 + 0.3 * s) * M.f), t, 0.06);
      to(v.body.gain, Math.pow(s, 0.9) * M.g * T.bed * 0.12 * L, t, 0.05);
      to(v.texG.gain, M.grain * s * T.bed * 0.1 * L, t, 0.05);
      to(v.tex.src.playbackRate, 0.7 + 0.6 * s, t, 0.1);
      to(v.wob.playbackRate, 0.8 + 1.4 * s, t, 0.1);
    },
    event(v, p, t) {
      if (p.speed < 0.08) return 0.05;
      const T = BRUSH_TOOL[p.tool] || BRUSH_TOOL.brush, M = pickRow(BRUSH_MAT, p.mat);
      const k = Math.pow(p.speed, 0.6) * M.g * LEVEL.loop * TRIM[T.trim] * rand(0.7, 1.1);
      const w = rand(T.w[0], T.w[1]) * (M.wK || 1);
      const back = T.recip ? (v.dir = !v.dir) : false;               // 칫솔: 밀기(밝게)·당기기(어둡게)가 번갈아
      const pan = T.recip ? (back ? -0.08 : 0.08) + rand(-0.04, 0.04) : rand(-0.15, 0.15), bk = back ? 0.82 : 1;
      let used = null;
      if (T.smp && Math.random() < T.smp) used = playSample('brushstroke', p.tool, p.mat, { gain: k * (T.recip ? 0.3 : 0.4), t, pitch: T.pitch * bk * (M.pitch || 1), lp: M.lp, dur: T.w[1] * 1.6 * (M.wK || 1), dest: v.bus });
      if (v.ext) { const gg = v.ext.gate.gain; gg.cancelScheduledValues(t); gg.setTargetAtTime(1, t, w * 0.12); gg.setTargetAtTime(0.2, t + w * 0.7, w * 0.3); }   // 녹음 층도 획마다 부풀었다 가라앉게
      // 2차: 한 획의 '쉬익' 덩어리 (부풀었다 사그라짐) + 물성 입자 + 물성 고유 사건
      if (M.swish && T.trim !== 'wetbrush') {
        const sf = M.sf * bk * rand(0.92, 1.08);
        noiseHit({ t, pink: M.sf < 2500, f: sf, f2: sf * 0.85, sweep: w, q: Math.max(0.5, M.sq * 0.6), peak: 0.32 * k * M.swish, a: w * 0.4, tau: w * 0.28, pan, dest: v.bus });
        if (M.dens > 0) texHit({ t: t + w * 0.1, mat: p.mat === 'sand' || p.mat === 'gravel' ? 'sand' : p.mat, rate: rand(0.9, 1.3), peak: 0.35 * k * M.dens, a: w * 0.35, tau: w * 0.35, hp: Math.min(M.gf[0], 3000), lp: Math.min(12000, M.lp), pan, dest: v.bus });
        for (let i = 0; i < (M.clump || 0) * rand(0.3, 1); i++) noiseHit({ t: t + rand(0, w), pink: true, type: 'lowpass', f: rand(280, 520), q: 0.7, peak: 0.25 * k, a: 0.002, tau: rand(0.012, 0.022), pan, dest: v.bus });
        for (let i = 0; i < (M.squeal || 0) * rand(0.3, 1); i++) { const fq = rand(2400, 3400); noiseHit({ t: t + rand(0, w), f: fq, f2: fq * 1.1, sweep: 0.02, q: 6, peak: 0.12 * k, a: 0.002, tau: rand(0.008, 0.016), pan, dest: v.bus }); }
        if (M.ring) noiseHit({ t: t + w * 0.2, f: rand(2300, 2900), q: 18, peak: 0.1 * k * M.ring, a: w * 0.3, tau: Math.max(0.12, w * 0.5), pan, dest: v.bus });
        if (M.roll && Math.random() < 0.8) rollPebbles(t + rand(0, w * 0.5), 0.22 * k, v.bus, 2 + Math.floor(Math.random() * 3));   // 자갈 알이 굴러 '달그락'
        for (let i = 0; i < (M.flake || 0) * rand(0.5, 1.2); i++) noiseHit({ t: t + rand(0, w), f: expRange(5000, 8500), q: 2.5, peak: 0.1 * k, a: 0.0005, tau: rand(0.001, 0.0025), pan, dest: v.bus });   // 얇은 껍질이 파삭
        for (let i = 0; i < Math.floor((M.knock || 0) - 1 + Math.random()); i++) { const fk = expRange(800, 1500); noiseHit({ t: t + rand(0, w), f: fk, q: 5, peak: 0.22 * k, a: 0.0008, tau: 0.01, pan, dest: v.bus }); noiseHit({ t: t + rand(0, w), pink: true, type: 'lowpass', f: 600, q: 0.7, peak: 0.12 * k, a: 0.001, tau: 0.01, pan, dest: v.bus }); }   // 자갈 알이 털에 밀려 '달그락'
      }
      if (!used) {
        const f = expRange(T.f[0], T.f[1]) * M.f * bk;
        noiseHit({ t, f, f2: f * rand(0.75, 0.9), sweep: w, q: T.q, peak: 0.42 * k, a: Math.min(0.02, w * 0.15), tau: w * 0.4, pan, dest: v.bus });
      }
      // 표면 층: 털이 이 물성 위를 지나가는 소리 (물성마다 대역·Q 가 다르다). 젖은 붓은 늘 젖어 있어 표면 고역이 없으므로 약하게
      if (M.sf && T.trim !== 'wetbrush') {
        const sf = M.sf * bk * rand(0.9, 1.1) * (T.recip ? 1.1 : 1);
        noiseHit({ t: t + w * 0.1, f: sf, f2: sf * rand(0.85, 0.95), sweep: w, q: M.sq, peak: 0.3 * k * (T.surf || 1), a: Math.min(0.012, w * 0.2), tau: w * 0.45, pan, dest: v.bus });
        const n = Math.round(M.grit * (T.recip ? 0.6 : 1) * rand(0.5, 1.3) * (0.5 + 0.5 * p.speed));
        for (let i = 0; i < n; i++) noiseHit({ t: t + rand(0, w * 1.2), f: expRange(M.gf[0], M.gf[1]), q: rand(2, 3.5), peak: 0.08 * k * rand(0.4, 1) * (T.surf || 1), a: 0.0006, tau: rand(0.0015, 0.004), pan: pan + rand(-0.1, 0.1), dest: v.bus });
        if (M.damp && Math.random() < 0.55) wetSquish(t + w * 0.4, M.damp * k * 0.35 * (T.surf || 1), v.bus);
        if (M.knock && Math.random() < M.knock) { const fk = expRange(900, 1700); noiseHit({ t: t + rand(0.01, w), f: fk, q: 5, peak: 0.2 * k, a: 0.0008, tau: 0.009, pan, dest: v.bus }); }
      }
      if (T.tick) noiseHit({ t: t + w * 0.6, f: rand(4500, 6500) * bk, q: 1.2, peak: 0.12 * k * T.tick, a: 0.0006, tau: 0.002, pan, dest: v.bus });
      if (T.squish && Math.random() < 0.5) wetSquish(t + w * 0.3, T.squish * k * 0.5, v.bus);
      if (M.grain > 0) texHit({ t, mat: p.mat, rate: rand(0.8, 1.2) * (T.recip ? 1.25 : 1), peak: M.grain * k * 0.45, a: w * 0.3, tau: w * 0.5, lp: 9000, pan, dest: v.bus });
      const rk = M.rateK || 1;
      if (T.rateMin) return (1 / ((T.rateMin + (T.rate - T.rateMin) * p.speed) * rk)) * rand(0.88, 1.12);   // 칫솔: 왕복 박자가 속도에 비례
      return (1 / (T.rate * rk * (0.7 + 0.3 * p.speed))) * rand(0.78, 1.22);
    },
  },

  // ── 블로워: 엔진의 speed 는 쥘 때마다 0.6 으로 뛰었다가 0 으로 줄어드는 펄스다. 뛰는 순간(상승)을 '쥐기'로 보고
  //    airSqueeze(쥠·분사·놓음) + airParticles(물성별 입자)를 사건으로 낸다. speed 를 따라가는 얇은 숨 층은 바닥에만 남긴다
  //    (speed 를 일정하게 주는 호출에서도 소리가 나게). 바람 자체는 젖음 로우패스를 지나지 않는다(v.dry) ──
  air: {
    build(v) {
      v.dry = gainNode(1); v.dry.connect(v.out);                    // 바람: 표면이 젖어도 어두워지지 않는다
      v.hp = biquad('highpass', 900, 0.5); v.lp = biquad('lowpass', 4200, 0.5);
      v.hiss = gainNode(0);
      chain(loopSrc(B.white), v.hp, v.lp, v.hiss, v.dry);
      v.prev = 0; v.armed = true;
    },
    update(v, p, t) {
      const s = p.speed, e = Math.pow(s, 1.2) * AIR_LEVEL * LEVEL.loop * TRIM.air;
      const only = p.mode === 'particles';                          // 계측 전용: 입자 층만 (바람·쥐는 소리 없이)
      to(v.lp.frequency, 3200 + 1600 * s, t, 0.05);
      to(v.hiss.gain, only ? 0 : e * 0.3, t, s > v.prev ? 0.05 : 0.08);
      if (s < 0.12) v.armed = true;
      if (v.armed && s > 0.3 && s > v.prev + 0.08) {                // 쥐는 순간
        v.armed = false;
        const str = clamp01(s / 0.6), gap = t - airState.lastT, fill = clamp(gap / AIR_REFILL, 0.35, 1);
        airState.lastT = t;
        const t0 = t + 0.004;
        if (!only) airSqueeze(t0, str, fill, v.dry, p.mat, { gap, kind: p.airKind, depth: p.depth, pool: p.pool });
        // 날아간 양: 엔진이 eff(0..1.25)를 넘기면 그것으로, 없으면 물성 기본값. 젖으면 거의 안 날린다
        const base = AIR_DUST[p.mat] != null ? AIR_DUST[p.mat] : 0.3;
        const amt = base * (typeof p.eff === 'number' ? clamp(p.eff, 0, 1.25) : 1) * (typeof p.dust === 'number' ? 0.4 + 1.2 * clamp01(p.dust) : 1) * str * fill * Math.max(0, 1 - 1.3 * p.wet);   // dust(제안 인자): 그 자리에 쌓인 가루 양
        airParticles(t0 + rand(0.03, 0.05), p.mat, amt * (only ? 1 : AIR_KIND_DUST[airState.kind] || 1), p.wet, str * (0.6 + 0.4 * fill), v.bus, v.dry);
        if (!only) playSample('puff', 'blower', p.mat, { gain: s * AIR_LEVEL * 0.3 * LEVEL.loop * TRIM.air, t: t + 0.004, lp: 4500, dest: v.dry });   // 녹음된 숨이 있으면 얇게 겹친다
      }
      v.prev = s;
    },
  },

  // ── 분무기 (2026-12-03 밤, 엔진부 신규 도구 'sprayer': 고운 물안개로 넓고 얕게 적신다). 측정·녹음 없음 — 설계값.
  //    방아쇠를 당길 때마다 '칙-': 작은 플라스틱 '딸깍' + 펌프 '츄' + 노즐에서 압축된 물이 터지는 고운 쉭(0.12~0.3초, 2.5~5.5 kHz 넓은 대역, 7 kHz 위는 누름)
  //    + 0.06~0.14초 뒤 안개가 면에 내려앉는 아주 작은 '사르르'. 물을 먹는 면(흙·점토·석고·모래·사암)은 먹먹하고 작게(1.2~2.4 kHz),
  //    물을 먹지 않는 면(암석·금속·도색·자갈·녹)은 또렷한 잔 방울(2.8~5.5 kHz). 흡수 면도 흠뻑 젖으면 물막처럼 또렷해진다. 고인 물(pool)이 있으면 수면 '츠' 가 붙는다.
  //    엔진이 방아쇠 박자를 주지 않으므로(지속 호출) 누르고 있는 동안 0.45~0.75초마다 한 번씩 뿜는다. speed 가 크면 조금 더 자주.
  spray: {
    build(v) { v.sprayLp = biquad('lowpass', 7000, 0.5); v.sprayLp2 = biquad('lowpass', 8500, 0.5); v.sprayLp.connect(v.sprayLp2); v.sprayLp2.connect(v.out); },
    update() {},
    event(v, p, t) {
      if (p.speed < 0.05) return 0.1;
      const L = LEVEL.loop * TRIM.spray * rand(0.85, 1.1), dest = v.sprayLp, W = WET[p.mat] || WET.plaster, st = p.st;
      const soakFace = W.absorb >= 0.8 && !(st && st.raw > 0.75);                   // 먹는 면 (흠뻑 젖은 면은 물막처럼)
      const len = rand(0.12, 0.28) * (0.85 + 0.3 * p.speed), pan = rand(-0.12, 0.12);
      to(v.sprayLp.frequency, soakFace ? 3600 : 7000, t, 0.03);                      // 먹는 면은 분사가 닿는 소리까지 먹먹하다
      noiseHit({ t, f: rand(2200, 2800), q: 2, peak: 0.12 * L, a: 0.0006, tau: 0.003, pan, dest });                       // 방아쇠 '딸깍'
      noiseHit({ t: t + 0.006, pink: true, f: rand(500, 700), q: 1.2, peak: 0.25 * L, a: 0.004, tau: 0.02, pan, dest });  // 펌프 '츄'
      const t1 = t + rand(0.012, 0.02), fc = expRange(3200, 4200);
      const env = [[0.006, 1], [len * 0.5, rand(0.7, 0.85)], [len, 0.25], [len + 0.05, 0]];
      airStream({ t: t1, f: fc, f2: fc * rand(0.82, 0.92), q: 0.6, peak: (soakFace ? 0.45 : 0.55) * L, env, pan, dest });                    // 고운 분사 '칙-'
      airStream({ t: t1, pink: true, f: fc * 0.45, q: 0.7, peak: 0.35 * L, env, pan, dest });                              // 분사의 몸통
      // 안개가 면에 내려앉는다
      const t2 = t1 + rand(0.06, 0.14), n = Math.round(rand(10, 18) * (0.7 + 0.3 * p.speed)), land = len + rand(0.15, 0.3);
      const lo = soakFace ? 900 : 2800, hi = soakFace ? 2000 : 5500, A = (soakFace ? 0.16 : 0.34) * L;
      for (let i = 0; i < n; i++) noiseHit({ t: t2 + Math.pow(Math.random(), 1.3) * land, f: expRange(lo, hi), q: soakFace ? 1.2 : rand(3, 6), peak: A * rand(0.3, 1), a: 0.0008, tau: rand(0.003, 0.008), pan: pan + rand(-0.2, 0.2), dest });
      airStream({ t: t2, pink: soakFace, f: soakFace ? 1100 : 3800, q: 0.8, peak: (soakFace ? 0.4 : 0.28) * L, env: airEnv(0.04, land, 1.4), pan, dest });   // 내려앉는 '사르르'
      if (st && st.pool > 0.1) airStream({ t: t2, f: rand(1800, 2400), q: 1.5, peak: 0.25 * L * st.pool, env: airEnv(0.03, land * 0.8, 1.6), pan, dest });   // 고인 물 수면 '츠'
      return len + rand(0.3, 0.45) / (0.8 + 0.4 * p.speed);
    },
  },

  // ── 물컵 붓기: 가는 물줄기가 표면에 닿는 소리 + 고이는 소리 (분사 '쉭' 이 아니다).
  //    측정(유리병 붓기, Sf3Ip1dP-8I 352~361): 4~16 kHz 79% 의 밝고 가는 줄 + 줄마다 500 Hz~1 kHz 로 내려가는 짧은 점,
  //    온셋 0.8회/초, 상대 −10~−17 dB, 250 Hz 아래 비어 있음. '깨끗한 컵 붓기' 측정은 없어서
  //    물줄기 층(잔 방울)·고임 층의 세기와 고이는 속도(1.6초)는 측정 없이 정했다 ──
  water: {
    build(v) {
      v.streamLp = biquad('lowpass', 6000, 0.7); v.streamHp = biquad('highpass', 700, 0.7);
      v.streamSway = gainNode(0.6); v.wobA = wobbleInto(v.streamSway.gain, B.slow, 0.4);
      v.stream = gainNode(0);                                       // 물줄기가 닿는 잔 방울 (2차: 음높이가 올라가는 기포 공명)
      v.streamSrc = loopSrc(texture('water'), 1);
      chain(v.streamSrc, v.streamHp, v.streamLp, v.streamSway, v.stream, v.synth);
      v.gurgleSrc = loopSrc(texture('gurgle'), 1); v.gurgle = gainNode(0);   // 고인 물의 낮은 꼴깍
      chain(v.gurgleSrc, biquad('lowpass', 1400, 0.7), v.gurgle, v.synth);
      v.trickle = gainNode(0);                                      // 물줄기 자체의 가는 소리 (아주 작게)
      chain(loopSrc(B.white), biquad('bandpass', 3200, 0.8), v.trickle, v.synth);
      v.poolLp = biquad('lowpass', 520, 0.7);
      v.poolSway = gainNode(0.5); v.wobB = wobbleInto(v.poolSway.gain, B.slow, 0.5);
      v.wobB.playbackRate.value = 0.5;
      v.pool = gainNode(0);                                         // 고인 물이 출렁이는 낮은 소리
      chain(loopSrc(B.pink), v.poolLp, v.poolSway, v.pool, v.synth);
      v.soakSrc = loopSrc(texture('sand'), 1.5);                    // 스며드는 잔 거품 '치이' (흡수하는 물성)
      v.soak = gainNode(0);
      chain(v.soakSrc, biquad('highpass', 2500, 0.7), biquad('lowpass', 7000, 0.7), v.soak, v.synth);
      v.startT = null;
    },
    update(v, p, t, fresh) {
      if (fresh) { v.out.gain.cancelScheduledValues(t); v.out.gain.setValueAtTime(0, t); v.out.gain.setTargetAtTime(1, t, 0.12); }   // 컵을 기울이며 물줄기가 서서히 굵어진다 (뚝 시작하지 않게)
      if (fresh || v.startT == null) v.startT = t;
      const W = pickRow(WATER_MAT, p.mat), k = (0.65 + 0.35 * p.speed) * LEVEL.loop * TRIM.water;
      // 2차: 흡수하는 면(모래·흙)은 방울이 적고 '치이' 스며드는 소리가 주, 비흡수 면(돌·금속·도색)은 방울이 많고 밝게 튄다
      to(v.stream.gain, 1.6 * k * W.bub, t, 0.06);
      to(v.streamSrc.playbackRate, W.br, t, 0.1);
      to(v.trickle.gain, 0.012 * k, t, 0.06);
      to(v.soak.gain, 0.9 * W.fizz * k, t, 0.3);
      to(v.soakSrc.playbackRate, WATER_FR[p.mat] || 1.2, t, 0.3);   // 스며드는 '치이'의 밝기: 모래는 밝고 잘게, 석고는 어둡고 부드럽게
      to(v.streamLp.frequency, hz(W.f * 5), t, 0.1);
      if (W.trick && !v.trickSrc) {                                 // 자갈: 틈으로 흐르는 두 번째 기포 갈래 (졸졸)
        v.trickSrc = loopSrc(texture('water'), 0.75); v.trickG = gainNode(0);
        chain(v.trickSrc, biquad('bandpass', 1100, 0.8), v.trickG, v.synth);
      }
      if (v.trickG) to(v.trickG.gain, (W.trick || 0) * 1.2 * k, t, 0.1);
    },
    event(v, p, t) {
      const W = pickRow(WATER_MAT, p.mat), k = (0.65 + 0.35 * p.speed) * LEVEL.loop * TRIM.water;
      const depth = clamp01((t - (v.startT == null ? t : v.startT)) / W.poolT) * W.pool;   // 붓는 동안 점점 고인다 (물성마다 속도가 다르다)
      to(v.pool.gain, depth * 0.3 * k, t, 0.25);
      to(v.gurgle.gain, depth * 1.6 * k * W.gur, t, 0.25);                             // 고일수록 낮은 꼴깍 (진흙은 더 낮고 굵게)
      to(v.gurgleSrc.playbackRate, W.gr, t, 0.3);
      if (W.splat && Math.random() < W.splat / (W.splat + 3) * (1 - 0.6 * depth)) {   // 비흡수 면: 튀는 물방울 '톡' (+ 금속판 '팅'), 고이면 줄어든다
        const pan2 = rand(-0.25, 0.25), rk = v.ext ? 0.5 : 1;
        noiseHit({ t, f: Math.min(4000, W.sf) * rand(0.8, 1.2), q: 2.2, peak: rand(0.08, 0.16) * k * rk, a: 0.0006, tau: rand(0.002, 0.005), pan: pan2, dest: v.bus });
        if (W.ring) noiseHit({ t, f: rand(2400, 3200), q: 18, peak: 0.12 * k * W.ring, a: 0.001, tau: rand(0.03, 0.06), pan: pan2, dest: v.bus });
      }
      to(v.streamLp.frequency, hz(W.f * 5 * (1 - 0.35 * depth)), t, 0.3);            // 고인 물에 떨어지면 조금 어두워진다
      to(v.soak.gain, 0.35 * W.absorb * k * (1 - 0.6 * depth), t, 0.3);
      // 3차: 몸통은 녹음(EXT). 예전의 5~9 kHz 클릭 + 내려가는 사인 방울은 '전자음·지글'의 원인 후보라 뺐다. 고인 물 위 작은 잡음 방울만 옅게
      const pan = rand(-0.15, 0.15), recK = v.ext ? 0.4 : 1;          // 녹음 층이 있으면 합성 사건을 더 줄인다
      noiseHit({ t, f: rand(500, 1400) * (1 - 0.3 * depth) * Math.sqrt(W.f / 1400), q: rand(3, 6), peak: (0.04 + 0.08 * depth) * k * recK, a: 0.002, tau: rand(0.006, 0.016), pan, dest: v.bus });
      extDry(v, p, t, clamp01((t - (v.startT == null ? t : v.startT)) / W.poolT));
      extWaterVary(v, p, t, depth);
      return poisson(2.0 + 4 * depth + W.splat);
    },
    off(v, t) {                                                     // 다 따르고 나면 물줄기가 가늘어지며 '똑, 똑' (출력 페이드와 별개로 sfx 로 직접)
      const p = LP.p, W = pickRow(WATER_MAT, p.mat), k = LEVEL.loop * TRIM.water;
      let tt = t + rand(0.08, 0.15);
      const n = 2 + Math.floor(Math.random() * 3);
      for (let i = 0; i < n; i++) {
        const f = rand(700, 1300) * Math.sqrt(W.f / 1400);
        noiseHit({ t: tt, f, f2: f * 1.25, sweep: 0.02, q: 6, peak: 0.25 * k * Math.pow(0.7, i), a: 0.001, tau: rand(0.01, 0.02) });
        if (W.absorb < 0.3) noiseHit({ t: tt, f: W.sf, q: 2, peak: 0.12 * k * Math.pow(0.7, i), a: 0.0006, tau: 0.003 });
        tt += rand(0.18, 0.4) * (1 + 0.4 * i);
      }
    },
  },

  // ── 맨손: sweep = 손바닥으로 쓸어 밀기, rub = 맞비비기. 둘 다 덩어리로 끊어진다 ──
  hand: {
    build(v) {
      v.gate = gainNode(0.08); v.gate.connect(v.synth);
      v.skinBp = biquad('bandpass', 3000, 0.6); v.skin = gainNode(0);
      chain(loopSrc(B.pink), v.skinBp, v.skin, v.gate);
      v.lowLp = biquad('lowpass', 450, 0.7); v.low = gainNode(0);
      chain(loopSrc(B.pink), v.lowLp, v.low, v.gate);
      v.texG = gainNode(0); v.texHp = biquad('highpass', 1000, 0.7);
      chain(v.texHp, v.texG, v.gate);
      v.tex = texSlot(v.texHp);
    },
    update(v, p, t) {
      const H = HAND_LOOP[handMode(p)], M = pickRow(HAND_LOOP_MAT, p.mat), s = handSpeed(p);
      const L = LEVEL.loop * TRIM[H.trim], sp = Math.pow(s, 0.8);
      setTex(v.tex, p.mat, t);
      to(v.skinBp.frequency, hz(H.skinF * M.f), t, 0.08);
      to(v.skin.gain, H.skin * sp * 0.9 * L, t, 0.05);
      to(v.low.gain, H.low * sp * 1.6 * L, t, 0.05);
      to(v.lowLp.frequency, handMode(p) === 'rub' ? (M.lowF || 450) * (1 - 0.2 * p.wet) : 450, t, 0.08);
      to(v.texHp.frequency, handMode(p) === 'sweep' ? 2500 * M.f : 600 * M.f, t, 0.1);
      to(v.texG.gain, H.tex * M.tex * sp * 1.2 * L, t, 0.05);
      to(v.tex.src.playbackRate, 0.7 + 0.6 * s, t, 0.1);
    },
    event(v, p, t) {
      const s = handSpeed(p);
      if (s < 0.06) { to(v.gate.gain, 0.08, t, 0.04); return 0.06; }
      const mode = handMode(p), H = HAND_LOOP[mode], M = pickRow(HAND_LOOP_MAT, p.mat);
      const L = rand(H.len[0], H.len[1]), every = rand(H.every[0], H.every[1]) * (1.25 - 0.25 * s);
      chunkGate(v.gate.gain, t, L, 0.08, rand(0.75, 1));
      const k = Math.pow(s, 0.8) * LEVEL.loop * TRIM[H.trim];
      if (mode === 'rub') noiseHit({ t, pink: true, type: 'lowpass', f: (M.lowF || 340) * rand(0.8, 1.2), q: 0.7, peak: 0.5 * k, a: 0.004, tau: L * 0.35, pan: rand(-0.1, 0.1), dest: v.bus });
      if (M.grit && p.wet < 0.5) {                                  // 손가락 사이에서 부서지는 알갱이 (물성마다 대역·개수)
        const n = Math.round(M.grit * rand(0.6, 1.3) * (mode === 'rub' ? 1.2 : 0.8));
        for (let i = 0; i < n; i++) noiseHit({ t: t + rand(0, L), f: expRange(M.gf[0], M.gf[1]), q: rand(2, 3.5), peak: 0.09 * k * rand(0.4, 1), a: 0.0006, tau: rand(0.002, 0.005), pan: rand(-0.2, 0.2), dest: v.bus });
      }
      if (M.sticky || p.wet > 0.5) {                                // 젖은 반죽: 끈적한 고역 잔 클릭 (젖음 로우패스가 위를 깎는다)
        for (let i = 0; i < 3; i++) noiseHit({ t: t + rand(0, L), f: rand(3000, 6000), q: 2, peak: 0.05 * k, a: 0.0008, tau: 0.003, pan: rand(-0.2, 0.2), dest: v.bus });
        if (Math.random() < 0.4) wetSquish(t + rand(0, L * 0.5), 0.25 * k, v.bus);
      }
      return Math.max(L + 0.05, every);
    },
  },

  // ── 전동 조각기: 작은 모터의 윙 소리 + 닿으면 갈리는 소리. speed 가 낮으면(허공) 모터만 돈다 ──
  drill: {
    build(v) {
      v.f0 = 305;
      v.o1 = oscNode('sawtooth', v.f0); v.o2 = oscNode('square', v.f0 * 2.01); v.o3 = oscNode('sine', v.f0 * 7.3);
      v.cents = [wobbleInto(v.o1.detune, B.slow, 14), wobbleInto(v.o2.detune, B.slow, 14), wobbleInto(v.o3.detune, B.slow, 14)];
      v.motor = gainNode(0);
      const o2g = gainNode(0.35);
      v.o1.connect(v.motorLp = biquad('lowpass', 1500, 1)); v.o2.connect(o2g); o2g.connect(v.motorLp);
      chain(v.motorLp, v.motor, v.synth);
      v.whine = gainNode(0); chain(v.o3, v.whine, v.synth);         // 기어의 가는 고음 (아주 작게)
      const mix = gainNode(1);
      loopSrc(B.white).connect(mix); loopSrc(B.pink).connect(mix);
      v.bp = biquad('bandpass', 2200, 1.2);
      v.am = gainNode(0.55);                                        // 모터 회전에 맞춰 잘게 끊기는 '브르르'
      const amDepth = gainNode(0.4); v.o1.connect(amDepth); amDepth.connect(v.am.gain);
      v.grind = gainNode(0);
      v.grindLp = biquad('lowpass', 7000, 0.7);
      chain(mix, v.bp, v.am, v.grind, v.grindLp, v.synth);
      v.texG = gainNode(0); v.tex = texSlot(v.texG); v.texG.connect(v.synth);
    },
    update(v, p, t, fresh) {
      const M = pickRow(DRILL_MAT, p.mat);
      const load = clamp01((p.speed - 0.35) / 0.3);                 // 엔진: 허공 0.3, 갈 때 0.6~1.0
      const jam = p.eff < 0.35 ? 0.5 + 0.5 * clamp01((0.35 - p.eff) / 0.35) : 0;   // 막힘(compat 13): 회전 15~25% 낮게, 갈리는 고음 없이 (근거 없음)
      const f = v.f0 * (1 - 0.075 * M.hard * load) * (0.97 + 0.03 * p.speed) * (1 - 0.25 * jam * load);
      setTex(v.tex, p.mat, t);
      if (fresh) for (const o of [v.o1, v.o2, v.o3]) o.frequency.setValueAtTime(o.frequency.value * 0.6, t);   // 켤 때 회전이 올라온다
      const tc = fresh ? 0.07 : 0.05;
      to(v.o1.frequency, f, t, tc); to(v.o2.frequency, f * 2.01, t, tc); to(v.o3.frequency, f * 7.3, t, tc);
      to(v.motor.gain, (0.05 + 0.015 * load + 0.02 * jam * load) * (1 - (1 - (M.motor || 1)) * load) * LEVEL.loop, t, 0.05);
      to(v.motorLp.frequency, 1300 + 500 * (1 - load), t, 0.08);
      to(v.whine.gain, 0.007 * (1 - 0.4 * load) * LEVEL.loop, t, 0.05);
      to(v.bp.frequency, hz(M.f * (0.9 + 0.15 * p.speed)), t, 0.06);
      to(v.bp.Q, M.q, t, 0.06);
      to(v.grindLp.frequency, hz((M.lp || 7000) * (1 - 0.5 * p.wet)), t, 0.08);
      to(v.grind.gain, M.g * load * (0.55 + 0.45 * p.speed) * 0.7 * (1 - jam) * LEVEL.loop, t, 0.045);
      to(v.texG.gain, M.debris * load * 0.8 * LEVEL.loop, t, 0.05);
      to(v.tex.src.playbackRate, 1.0 + 0.3 * p.speed, t, 0.1);
      v.load = load;
      drillRec(v, p, t, load);                                      // 녹음된 모터 세 겹 (물성 따라 넘어간다)
    },
    off(v, t) { for (const o of [v.o1, v.o2, v.o3]) to(o.frequency, o.frequency.value * 0.55, t, 0.12); },   // 끌 때 회전이 내려간다
    event(v, p, t) {                                                // 날이 순간적으로 파고드는 소리
      const M = pickRow(DRILL_MAT, p.mat), ld = v.load || 0, rate = (M.ev === 'tick' || M.ev === 'damp' ? 6 : 8 * M.hard) * ld;
      if (rate < 0.3) return 0.1;
      const pan = rand(-0.1, 0.1), L = LEVEL.loop;
      if (M.ev === 'spark') {                                       // 단단한 면: 짧고 가는 '칙' (3.6 kHz 아래로 둥글게)
        noiseHit({ t, f: M.f * rand(0.85, 1.15), q: M.q * 1.5, peak: rand(0.05, 0.12) * M.g * L, a: 0.0008, tau: rand(0.004, 0.01), pan, dest: v.bus });
      } else if (M.ev === 'damp') {                                 // 진흙: 날이 덩어리를 뭉개는 둔한 '뿍'
        wetSquish(t, rand(0.03, 0.07) * L, v.bus);
      } else if (M.ev === 'knock') {                                // 자갈: 알이 날에 튀는 '톡'
        const fk = expRange(900, 1700);
        noiseHit({ t, f: fk, q: 5, peak: rand(0.06, 0.12) * L, a: 0.0008, tau: rand(0.008, 0.014), pan, dest: v.bus });
        noiseHit({ t, pink: true, type: 'lowpass', f: fk * 0.4, q: 0.7, peak: 0.05 * L, a: 0.0015, tau: 0.012, pan, dest: v.bus });
      } else {                                                      // 무른·가루 물성: 넓은 대역의 '사각'
        noiseHit({ t, f: M.f * rand(0.7, 1.4), q: M.q, peak: rand(0.04, 0.1) * M.g * L, a: 0.002, tau: rand(0.008, 0.02), pan, dest: v.bus });
      }
      return poisson(rate);
    },
  },

  // ── 와이어 브러시: 금속 털 여러 가닥이 긁히는 까슬한 소리 ──
  wire: {
    build(v) {
      const hp = biquad('highpass', 1500, 0.7);
      loopSrc(B.white).connect(hp);
      const sum = gainNode(1);
      v.res = [];
      for (const r of [[2300, 7, 0.5], [3600, 8, 0.4], [5200, 9, 0.25]]) {
        const b = biquad('bandpass', r[0], r[1]), g = gainNode(r[2]);
        chain(hp, b, g, sum); v.res.push({ b, f: r[0] * rand(0.95, 1.05) });
      }
      v.wide = biquad('bandpass', 2800, 0.8);
      chain(hp, v.wide, gainNode(0.35), sum);
      v.chatter = gainNode(0.55); v.wob = wobbleInto(v.chatter.gain, B.fast, 0.45);
      v.body = gainNode(0);
      chain(sum, v.chatter, biquad('lowpass', 8500, 0.7), v.body, v.synth);
      v.texG = gainNode(0); v.tex = texSlot(v.texG); v.texG.connect(v.synth);
      v.lowLp = biquad('lowpass', 500, 0.7); v.low = gainNode(0);   // 무른 면을 문지르는 둔한 저역 (흙·점토·석고)
      chain(loopSrc(B.pink), v.lowLp, v.low, v.synth);
    },
    wetMin(p) { return p.eff < 0.35 ? 0.7 : 0; },                  // 막힘(compat 14): 젖고 둔한 '찌걱' (근거 없음)
    /** 녹음 반복(wire:*:*)의 음량·합성 비율을 물성에 따라 바꾼다 — 녹음 하나가 모든 물성을 덮지 않게 */
    sampleMix(p, e) { const M = pickRow(WIRE_MAT, p.mat); return { gain: e.gain * M.smp, synth: Math.max(num(e.synth, 0), M.syn) }; },
    update(v, p, t) {
      const M = pickRow(WIRE_MAT, p.mat), s = p.speed * (p.eff < 0.35 ? 0.7 : 1), k = M.bright * (0.92 + 0.16 * s);
      setTex(v.tex, p.mat, t);
      for (const r of v.res) to(r.b.frequency, hz(r.f * k), t, 0.06);
      to(v.wide.frequency, hz(2800 * k), t, 0.06);
      to(v.body.gain, Math.pow(s, 0.8) * M.g * 0.5 * LEVEL.loop, t, 0.045);
      to(v.texG.gain, M.tex * s * 1.2 * LEVEL.loop, t, 0.05);
      to(v.low.gain, M.low * Math.pow(s, 0.8) * 0.25 * LEVEL.loop, t, 0.05);
      to(v.tex.src.playbackRate, 0.7 + 0.7 * s, t, 0.1);
      to(v.wob.playbackRate, 0.8 + 1.5 * s, t, 0.1);
    },
    event(v, p, t) {                                                // 털 한 가닥이 튕기는 작은 금속성 '팅' + 물성 사건
      const M = pickRow(WIRE_MAT, p.mat), rate = 12 * p.speed * M.rate;
      if (12 * p.speed < 0.5) return 0.09;
      const L = LEVEL.loop, pan = rand(-0.2, 0.2), dry = p.wet > 0.5 ? 0.4 : 1;
      if (Math.random() * (rate + M.flake * p.speed + (M.spark || 0) * p.speed + (M.knock || 0) * p.speed) < rate) {
        noiseHit({ t, f: expRange(M.tf[0], M.tf[1]), q: M.ring ? rand(7, 10) : rand(3, 5), peak: rand(0.03, 0.09) * M.g * L * dry, a: 0.0008, tau: rand(0.004, 0.012) * (M.ring ? 2.5 : 1), pan, dest: v.bus });
      } else if (M.flake && Math.random() < M.flake / (M.flake + (M.spark || 0) + (M.knock || 0))) {   // 녹·도색 박편 '파사삭'
        const n = 2 + Math.floor(Math.random() * 3);
        for (let i = 0; i < n; i++) noiseHit({ t: t + i * rand(0.006, 0.018), f: expRange(4000, 7500), q: rand(2, 3.5), peak: rand(0.04, 0.08) * L * dry, a: 0.0006, tau: rand(0.0012, 0.003), pan, dest: v.bus });
      } else if (M.spark) {                                         // 단단한 돌: 강철 털 끝의 가는 '칙'
        noiseHit({ t, f: rand(2600, 3400), q: 6, peak: rand(0.04, 0.08) * L, a: 0.0006, tau: rand(0.006, 0.012), pan, dest: v.bus });
      } else if (M.knock) {                                         // 자갈: 털에 걸린 알이 '톡'
        noiseHit({ t, f: expRange(900, 1600), q: 5, peak: rand(0.05, 0.1) * L, a: 0.0008, tau: 0.01, pan, dest: v.bus });
      }
      return poisson(rate + M.flake * p.speed + (M.spark || 0) * p.speed + (M.knock || 0) * p.speed);
    },
  },

  // ── 미끄러짐 (setLoop('scrape', {react:'mark'|'bounce'} 또는 eff≈0) 이 이리로 온다). 측정 없음.
  //    강철×돌 = '끼익/치익' 고음 긁힘 + 가끔 불꽃 '틱'(날카롭지 않게 3.5 kHz 아래로 깎음), 조각칼×돌 = 더 가늘고 높게,
  //    나무·플라스틱 끝 = 울림 없는 마른 문지름만 ──
  slide: {
    build(v) {
      v.sqBp = biquad('bandpass', 2200, 6);
      v.sqSway = gainNode(0.5); v.wob = wobbleInto(v.sqSway.gain, B.fast, 0.6);
      v.sq = gainNode(0);
      chain(loopSrc(B.white), v.sqBp, v.sqSway, v.sq, biquad('lowpass', 3500, -3), v.synth);
      v.rubBp = biquad('bandpass', 900, 0.9); v.rub = gainNode(0);
      chain(loopSrc(B.pink), v.rubBp, v.rub, v.synth);
    },
    update(v, p, t) {
      const tip = TIP[p.tool] || 'steel', hard = hardOf(p.mat), s = Math.pow(p.speed, 0.8), L = LEVEL.loop * TRIM.slide;
      const steel = tip === 'steel' && hard !== 'soft';
      const S0 = pickRow(SCRATCH_MAT, p.mat);                       // 2026-12-02: 표면 물성마다 미끄러지는 높이·폭이 다르다 (돌 3 kHz·사암 2.2 kHz 거칠게·금속 1.9 kHz 좁게)
      const f = Math.min(3200, S0.f * 0.85) * (p.tool === 'knife' ? 1.2 : p.tool === 'nail' ? 1.1 : 1);
      to(v.sqBp.frequency, f * (0.95 + 0.1 * p.speed), t, 0.05);
      to(v.sqBp.Q, clamp(S0.q * (p.tool === 'knife' ? 1.6 : 1), 1.5, 12), t, 0.05);
      to(v.sq.gain, steel ? s * 0.9 * L : 0, t, 0.05);
      to(v.rubBp.frequency, (tip === 'steel' ? 1200 : tip === 'plastic' ? 1000 : 750) * (S0.f / 2500), t, 0.05);
      to(v.rub.gain, s * (steel ? 0.15 : 0.35) * L, t, 0.05);
      to(v.wob.playbackRate, 0.4 + 1.2 * p.speed, t, 0.1);
    },
    event(v, p, t) {
      if (p.speed < 0.06 || TIP[p.tool] !== 'steel' || hardOf(p.mat) !== 'stone') return 0.08;
      noiseHit({ t, f: rand(2600, 3300), q: 1.5, peak: rand(0.04, 0.09) * LEVEL.loop * TRIM.slide, a: 0.0005, tau: 0.002, pan: rand(-0.2, 0.2), dest: v.bus });   // 불꽃 '틱'
      return poisson(3 * p.speed);
    },
  },

  // ── 스펀지: 이어지는 소리. 측정: 시작 클릭 + 4~5초 이어지는 1.5~16 kHz 잡음, 잔 떨림 약 8회/초,
  //    긁기와 비슷한 음량 (BGZaBqxqeU0 526~535). 바탕의 낮은 문지름은 작게 남겼다 ──
  sponge: {
    build(v) {
      v.hp = biquad('highpass', 1500, 0.6); v.lp = biquad('lowpass', 8000, 0.6);
      v.sway = gainNode(0.55); v.wob = wobbleInto(v.sway.gain, B.fast, 0.45);
      v.hiss = gainNode(0);
      chain(loopSrc(B.white), v.hp, v.lp, v.sway, v.hiss, v.synth);
      v.blp = biquad('lowpass', 800, 0.7); v.body = gainNode(0);
      chain(loopSrc(B.pink), v.blp, v.body, v.synth);
    },
    update(v, p, t, fresh) {
      const s = p.speed, L = LEVEL.loop * TRIM.sponge, M = pickRow(SPONGE_MAT, p.mat);
      if (fresh) noiseHit({ t: t + 0.003, f: rand(1800, 2600), q: 0.9, peak: 0.12 * L, a: 0.001, tau: 0.008, pan: rand(-0.1, 0.1), dest: v.bus });   // 시작 클릭
      to(v.lp.frequency, hz(M.lp * (0.7 + 0.3 * s)), t, 0.07);       // 물성마다 문지르는 쉬익의 밝기가 다르다
      to(v.hp.frequency, hz(Math.min(1500, M.lp * 0.3)), t, 0.07);
      to(v.blp.frequency, hz(M.bodyF), t, 0.07);
      to(v.hiss.gain, Math.pow(s, 0.9) * 0.08 * L * (0.6 + 0.6 * M.lp / 7000), t, 0.06);   // 3차: 바탕 쉬익은 작게 (물성 획이 주인공)
      to(v.body.gain, Math.pow(s, 0.9) * 0.15 * L, t, 0.06);
      to(v.wob.playbackRate, 0.45, t, 0.1);                         // 약 8회/초의 잔 떨림
    },
    event(v, p, t) {                                                // 3차: 문지르는 획 하나 = 물성별 마찰 + 물 짜이는 '츱'
      if (p.speed < 0.05) return 0.1;
      const M = pickRow(SPONGE_MAT, p.mat), L = 1.7 * LEVEL.loop * TRIM.sponge * Math.pow(p.speed, 0.6), w = rand(0.14, 0.24) / Math.sqrt(M.rateK);
      const pan = rand(-0.15, 0.15), dry = p.wet > 0.9 ? 0.7 : 1;
      if (M.fr === 'squeak') {                                      // '끽끽': 점착-미끄럼 펄스열 (좁은 잡음 대역이라 '삑' 음이 아니다)
        const n = 3 + Math.floor(rand(0, 5) * p.speed + 1), gap = rand(0.028, 0.045);
        for (let i = 0; i < n; i++) { const f = M.fF * rand(0.92, 1.12) * (1 + 0.04 * i); noiseHit({ t: t + i * gap * rand(0.85, 1.15), f, q: 9, peak: rand(0.12, 0.22) * L, a: 0.002, tau: rand(0.008, 0.016), pan, dest: v.bus }); }
        if (M.ring) noiseHit({ t, f: rand(2300, 2900), q: 16, peak: 0.1 * L * M.ring, a: 0.004, tau: 0.09, pan, dest: v.bus });
        if (M.flake) for (let i = 0; i < 3; i++) noiseHit({ t: t + rand(0, w), f: expRange(4500, 8000), q: 2.5, peak: 0.07 * L, a: 0.0005, tau: 0.002, pan, dest: v.bus });   // 도색 겉면이 살짝 파삭
      } else if (M.fr === 'rasp') {                                 // '버석': 넓은 대역 + 굵은 알갱이
        noiseHit({ t, f: M.fF, f2: M.fF * 0.8, sweep: w, q: 0.9, peak: 0.22 * L * dry, a: w * 0.3, tau: w * 0.35, pan, dest: v.bus });
        for (let i = 0; i < 4 + M.grit * 0.4; i++) noiseHit({ t: t + rand(0, w), f: expRange(M.gf[0], M.gf[1]), q: rand(2, 3.5), peak: rand(0.08, 0.16) * L * dry, a: 0.0006, tau: rand(0.002, 0.005), pan, dest: v.bus });
        if (M.knock && Math.random() < 0.5) rollPebbles(t + rand(0, w), 0.3 * L, v.bus, 2);
        if (M.ring) noiseHit({ t, f: rand(2400, 3000), q: 14, peak: 0.05 * L * M.ring, a: 0.004, tau: 0.04, pan, dest: v.bus });
      } else if (M.fr === 'squelch') {                              // '질척': 저역 뭉개짐 + 흡착이 떨어지는 '뽁'
        wetSquish(t + rand(0, w * 0.3), 0.35 * L * M.w, v.bus);
        noiseHit({ t: t + w * rand(0.5, 0.9), pink: true, f: M.fF * rand(0.9, 1.3), f2: M.fF * 0.6, sweep: 0.03, q: 2.5, peak: 0.2 * L, a: 0.002, tau: 0.02, pan, dest: v.bus });
        if (M.crumb) for (let i = 0; i < 3; i++) noiseHit({ t: t + rand(0, w), f: expRange(M.gf[0], M.gf[1]), q: 2.5, peak: 0.08 * L, a: 0.0006, tau: 0.004, pan, dest: v.bus });
      } else if (M.fr === 'grit') {                                 // '사각': 촘촘한 잔 알갱이 + 옅은 쓸림
        texHit({ t, mat: 'sand', rate: rand(1.1, 1.4), peak: 0.5 * L * dry, a: w * 0.3, tau: w * 0.4, hp: 3000, lp: 9000, pan, dest: v.bus });
        noiseHit({ t, f: M.fF, q: 0.8, peak: 0.1 * L, a: w * 0.3, tau: w * 0.3, pan, dest: v.bus });
      } else {                                                      // 'rub': 석고의 부드러운 '스윽' (분홍 잡음, 알갱이 거의 없음)
        noiseHit({ t, pink: true, f: M.fF, f2: M.fF * 0.75, sweep: w, q: 0.7, peak: 0.28 * L, a: w * 0.4, tau: w * 0.35, pan, dest: v.bus });
        if (M.grit && Math.random() < 0.5) noiseHit({ t: t + rand(0, w), f: expRange(M.gf[0], M.gf[1]), q: 2.5, peak: 0.06 * L, a: 0.0006, tau: 0.004, pan, dest: v.bus });
      }
      if (Math.random() < 0.35 * M.sq + 0.1) texHit({ t: t + w * rand(0.3, 0.8), mat: 'water', rate: rand(1.2, 1.7), peak: 0.2 * L * M.sq, a: 0.01, tau: rand(0.04, 0.07), lp: 6000, pan, dest: v.bus });   // 물 짜이는 '츱'
      return (1 / (2.6 * M.rateK * (0.6 + 0.4 * p.speed))) * rand(0.85, 1.15);
    },
  },
};

// ── 초음파 세척기 (kind 'sonic', 2026-12-02 신규). SONIC_MAT 머리말 참고. 엔진: 허공 speed 0.3, 털 때 0.5 ──
LOOPS.sonic = {
  build(v) {
    v.humBp = biquad('bandpass', 3000, 22); v.humSway = gainNode(0.85); v.wobH = wobbleInto(v.humSway.gain, B.slow, 0.15); v.hum = gainNode(0);
    chain(loopSrc(B.white), v.humBp, v.humSway, v.hum, v.synth);                         // 손잡이의 가는 '이—' (좁은 잡음 대역)
    v.hum2Bp = biquad('bandpass', 5900, 18); v.hum2 = gainNode(0);
    chain(v.humSway, v.hum2Bp, v.hum2, v.synth);
    v.buzzO = oscNode('square', 120); v.buzzLp = biquad('lowpass', 420, 0.7); v.buzz = gainNode(0);
    chain(v.buzzO, v.buzzLp, v.buzz, v.synth);                                           // 아주 작은 전기 험
    v.cBp = biquad('bandpass', 2600, 1); v.am = gainNode(0.5);                            // 표면이 떨리는 '지지직': 대역 잡음을 빠르게 떨림
    v.amO = oscNode('sine', 85); const amD = gainNode(0.5); v.amO.connect(amD); amD.connect(v.am.gain);
    v.cLp = biquad('lowpass', 7000, 0.7); v.contact = gainNode(0);
    chain(loopSrc(B.white), v.cBp, v.am, v.cLp, v.contact, v.synth);
    v.ringBp = biquad('bandpass', 2400, 14); v.ring = gainNode(0);                       // 얇은 금속이 함께 우는 소리
    chain(v.am, v.ringBp, v.ring, v.synth);
    v.texG = gainNode(0); v.texHp = biquad('highpass', 1800, 0.7);
    chain(v.texHp, v.texG, v.synth); v.tex = texSlot(v.texHp);
  },
  update(v, p, t, fresh) {
    const M = pickRow(SONIC_MAT, p.mat), load = clamp01((p.speed - 0.33) / 0.15), L = LEVEL.loop * TRIM.sonic, dry = 1 - 0.5 * p.wet;
    setTex(v.tex, p.mat, t);
    if (fresh) { v.hum.gain.setValueAtTime(0, t); }
    const hf = 3000 * (1 - 0.03 * load * (1 - M.damp));                                   // 닿으면 아주 조금 처진다
    to(v.humBp.frequency, hf, t, 0.08); to(v.hum2Bp.frequency, hf * 1.97, t, 0.08);
    to(v.hum.gain, (0.05 - 0.015 * load) * L, t, fresh ? 0.06 : 0.05);
    to(v.hum2.gain, 0.008 * L, t, 0.05);
    to(v.buzz.gain, 0.006 * L, t, 0.05);
    to(v.cBp.frequency, hz(M.f), t, 0.06); to(v.cBp.Q, M.q, t, 0.06);
    to(v.amO.frequency, 70 + 40 * (1 - M.damp), t, 0.1);
    to(v.cLp.frequency, hz((M.damp > 0.5 ? 1800 : 7000) * dry), t, 0.08);
    to(v.contact.gain, M.g * load * 0.55 * L * (1 - 0.5 * M.damp), t, 0.05);
    to(v.ring.gain, (M.ring || 0) * load * 0.5 * L, t, 0.05);
    to(v.texG.gain, (M.tick ? 0.5 : 0.1) * load * L * dry, t, 0.05);
    to(v.tex.src.playbackRate, 1.4 + 0.3 * load, t, 0.1);
    v.load = load;
  },
  event(v, p, t) {
    const M = pickRow(SONIC_MAT, p.mat), rate = M.tick * (v.load || 0);
    if (rate < 0.3) return 0.1;
    const L = LEVEL.loop * TRIM.sonic, dry = p.wet > 0.5 ? 0.4 : 1;
    noiseHit({ t, f: expRange(M.tf[0], M.tf[1]), q: rand(2.5, 4), peak: rand(0.05, 0.12) * L * dry, a: 0.0006, tau: rand(0.0015, 0.004), pan: rand(-0.2, 0.2), dest: v.bus });
    return poisson(rate);
  },
};

// ── 프리미엄 도구 (2026-12-02, 측정 없음 — 설계값) ──
// 에어 스크라이브 (kind 'scribe'; 엔진이 drill+airscribe 로 불러도 전환): 압축 공기가 배기되는 '쉬—' + 침이 떠는 빠른 '타타타'.
//   닿으면(speed > 0.4) 침 타격마다 물성의 짧은 반응(단단할수록 높고 짧은 '틱', 석고는 분필 '칙', 흙은 둔한 '툭', 금속은 '팅', 진흙은 '뻑')
//   + 이따금 잔조각이 떨어진다. 허공(0.32)이면 공기 + 피스톤의 둔한 떨림만.
const SCRIBE_MAT = {
  sand:        { f: 3500, q: 1.0, body: 0.4, ring: 0,   chip: 0.6, damp: 0 },   soil:   { f: 1200, q: 1.0, body: 1.0, ring: 0,   chip: 0.4, damp: 0.2 },
  clay:        { f: 700,  q: 1.2, body: 1.2, ring: 0,   chip: 0,   damp: 1 },   plaster: { f: 2600, q: 1.6, body: 0.6, ring: 0,   chip: 0.6, damp: 0 },
  softplaster: { f: 1800, q: 1.2, body: 0.8, ring: 0,   chip: 0.7, damp: 0.1 }, paint:  { f: 4500, q: 2.5, body: 0.2, ring: 0,   chip: 0.3, damp: 0 },
  sandstone:   { f: 2300, q: 1.2, body: 0.6, ring: 0,   chip: 0.8, damp: 0 },   stone:  { f: 3800, q: 3.0, body: 0.3, ring: 0.3, chip: 0.4, damp: 0 },
  rust:        { f: 3200, q: 2.5, body: 0.3, ring: 0.4, chip: 0.6, damp: 0 },   metal:  { f: 2500, q: 8.0, body: 0.2, ring: 1,   chip: 0,   damp: 0 },
  gravel:      { f: 1800, q: 2.0, body: 0.7, ring: 0,   chip: 0.5, damp: 0, knock: 1 },
};
LOOPS.scribe = {
  build(v) {
    v.airHp = biquad('highpass', 2500, 0.6); v.airLp = biquad('lowpass', 7000, 0.6); v.air = gainNode(0);
    chain(loopSrc(B.white), v.airHp, v.airLp, v.air, v.synth);                           // 배기 '쉬—'
    v.pist = oscNode('sawtooth', 28); v.pistLp = biquad('lowpass', 380, 0.9); v.pistG = gainNode(0);
    chain(v.pist, v.pistLp, v.pistG, v.synth);                                           // 피스톤의 둔한 떨림
    v.texG = gainNode(0); v.texLp = biquad('lowpass', 6000, 0.7); chain(v.texLp, v.texG, v.synth); v.tex = texSlot(v.texLp);   // 쪼여 나오는 잔조각이 계속 흘러내림
    v.resBp = biquad('bandpass', 2500, 4); v.resG = gainNode(0); chain(v.pist, v.resBp, v.resG, v.synth);
  },
  update(v, p, t) {
    const L = LEVEL.loop * TRIM.scribe, load = clamp01((p.speed - 0.38) / 0.2), S0 = pickRow(SCRIBE_MAT, p.mat);
    setTex(v.tex, p.mat, t);
    to(v.texG.gain, S0.chip * load * 0.9 * L, t, 0.06);
    to(v.texLp.frequency, hz(Math.min(9000, S0.f * 1.8)), t, 0.08);
    to(v.tex.src.playbackRate, 1.3, t, 0.1);
    to(v.air.gain, 0.04 * L, t, 0.05);
    to(v.pist.frequency, 28 - 4 * load * (S0.damp ? 1.5 : 1), t, 0.05);
    to(v.resBp.frequency, hz(S0.f), t, 0.06); to(v.resBp.Q, S0.q, t, 0.06);           // 판이 침의 떨림에 물성 대역으로 운다
    to(v.resG.gain, 0.12 * load * L * (1 - S0.damp), t, 0.05);
    to(v.pistG.gain, (0.02 + 0.01 * load) * L, t, 0.05);
    v.load = load;
  },
  event(v, p, t) {
    const S0 = pickRow(SCRIBE_MAT, p.mat), L = LEVEL.loop * TRIM.scribe, ld = v.load || 0, pan = rand(-0.1, 0.1), dry = 1 - 0.6 * p.wet;
    if (ld < 0.2) { noiseHit({ t, pink: true, type: 'lowpass', f: 500, q: 0.7, peak: 0.03 * L, a: 0.001, tau: 0.004, pan, dest: v.bus }); return 1 / 26; }
    const k = (0.6 + 0.4 * ld) * L * rand(0.7, 1.05);
    if (S0.damp > 0.5) noiseHit({ t, pink: true, f: rand(500, 800), f2: 350, sweep: 0.02, q: 1.5, peak: 0.2 * k, a: 0.002, tau: 0.018, pan, dest: v.bus });   // 진흙 '뻑'
    else noiseHit({ t, f: S0.f * rand(0.85, 1.15) * dry, q: S0.q, peak: 0.2 * k * dry, a: 0.0005, tau: (0.002 + 0.006 * S0.body + 0.02 * S0.ring) * rand(0.8, 1.2), pan, dest: v.bus });
    if (S0.body) noiseHit({ t, pink: true, type: 'lowpass', f: 320, q: 0.7, peak: 0.08 * k * S0.body, a: 0.001, tau: 0.008, pan, dest: v.bus });
    if (S0.ring && Math.random() < 0.3 * S0.ring) noiseHit({ t, f: rand(2300, 2800), q: 14, peak: 0.07 * k, a: 0.001, tau: 0.03, pan, dest: v.bus });
    if (S0.chip && Math.random() < 0.06 * S0.chip) texHit({ t: t + rand(0.02, 0.08), mat: p.mat, rate: rand(0.9, 1.2), peak: 0.35 * k, a: 0.004, tau: rand(0.03, 0.06), lp: 7000, pan, dest: v.bus });
    if (S0.knock && Math.random() < 0.05) noiseHit({ t: t + 0.01, f: expRange(900, 1500), q: 5, peak: 0.12 * k, a: 0.0008, tau: 0.01, pan, dest: v.bus });
    return (1 / rand(24, 30));                                     // 초당 약 22~30번 '타타타'
  },
};

// 증기 분사기 (kind 'steam'; air+steamer 로 불러도 전환): 노즐의 '쉬이익' 김 + 보일러의 낮은 웅 + 닿는 면의 반응.
//   흙·석고·모래 = 김이 스며드는 잔 '치이' (젖을수록 커진다), 진흙 = 보글보글, 돌·금속 = 물방울이 맺혀 튀는 '톡'·금속 '팅'
//   fr = 스며드는 '치이'의 재생 속도(밝기), df = 맺혀 튀는 물방울 대역(Hz)
const STEAM_MAT = {
  sand: { fizz: 1.0, bub: 0, drip: 0, ring: 0, fr: 2.4, df: [3000, 5000] }, soil: { fizz: 0.8, bub: 0.3, drip: 0, ring: 0, fr: 0.9, df: [1500, 2500] },
  clay: { fizz: 0.1, bub: 1, drip: 0, ring: 0, fr: 0.8, df: [800, 1500] }, plaster: { fizz: 0.8, bub: 0, drip: 1, ring: 0, fr: 1.5, df: [2200, 3500] },
  softplaster: { fizz: 1.0, bub: 0.1, drip: 0, ring: 0, fr: 1.0, df: [1800, 3000] }, paint: { fizz: 0, bub: 0, drip: 6, ring: 0, fr: 1, df: [4200, 6500] },
  sandstone: { fizz: 0.8, bub: 0, drip: 1, ring: 0, fr: 2.0, df: [2500, 4000] }, stone: { fizz: 0, bub: 0, drip: 2, ring: 0, fr: 1, df: [1800, 2800] },
  rust: { fizz: 0.4, bub: 0, drip: 2, ring: 0.4, fr: 1.2, df: [2600, 3800] }, metal: { fizz: 0, bub: 0, drip: 3, ring: 1.4, fr: 1, df: [3200, 4500] },
  gravel: { fizz: 0.3, bub: 0, drip: 2, ring: 0, fr: 1.6, df: [1400, 2400], knock: 1 },
};
LOOPS.steam = {
  build(v) {
    v.jetHp = biquad('highpass', 2200, 0.6); v.jetSway = gainNode(0.8); v.wob = wobbleInto(v.jetSway.gain, B.slow, 0.2); v.jet = gainNode(0);
    chain(loopSrc(B.white), v.jetHp, biquad('lowpass', 8500, 0.6), v.jetSway, v.jet, v.out);           // 김 (젖음 로우패스를 지나지 않는다)
    v.boil = gainNode(0); chain(loopSrc(B.pink), biquad('lowpass', 180, 0.7), v.boil, v.out);           // 보일러의 낮은 웅
    v.fizzSrc = loopSrc(texture('sand'), 1.6); v.fizz = gainNode(0);
    chain(v.fizzSrc, biquad('highpass', 3000, 0.7), v.fizz, v.synth);                                   // 스며드는 '치이'
    v.bubSrc = loopSrc(texture('gurgle'), 1.4); v.bubG = gainNode(0); chain(v.bubSrc, v.bubG, v.synth); // 진흙 보글보글
    v.texG = gainNode(0); v.texHp = biquad('highpass', 1200, 0.7); chain(v.texHp, v.texG, v.synth); v.tex = texSlot(v.texHp);   // 김에 불어 무너지는 물성 알갱이
  },
  update(v, p, t, fresh) {
    const M = pickRow(STEAM_MAT, p.mat), L = LEVEL.loop * TRIM.steam, on = p.speed > 0.05 ? 1 : 0, w = clamp01(p.wet);
    if (fresh) noiseHit({ t: t + 0.003, pink: true, f: 900, q: 0.8, peak: 0.08 * L, a: 0.01, tau: 0.04, dest: v.bus });   // 밸브 '칙'
    setTex(v.tex, p.mat, t);
    to(v.texG.gain, M.fizz * 0.12 * L * on, t, 0.2);   // 알갱이 텍스처가 크면 '딸깍'으로 들렸다 (AI 서술 3차)
    to(v.tex.src.playbackRate, 0.8 + 0.4 * M.fizz, t, 0.2);
    to(v.jet.gain, 0.12 * L * on, t, fresh ? 0.08 : 0.05);   // 3차: 김 '쉬이익'이 주인공 (AI 청취에서 '졸졸 물'로 들려 김을 키우고 물 층을 줄임)
    to(v.boil.gain, 0.04 * L * on, t, 0.1);
    to(v.fizz.gain, M.fizz * (0.3 + 0.7 * w) * 0.35 * L * on, t, 0.2);
    to(v.fizzSrc.playbackRate, M.fr, t, 0.2);
    to(v.bubG.gain, M.bub * (0.3 + 0.7 * w) * 0.4 * L * on, t, 0.2);
  },
  event(v, p, t) {
    const M = pickRow(STEAM_MAT, p.mat), L = LEVEL.loop * TRIM.steam;
    if (!M.drip || p.speed < 0.05) return 0.12;
    const pan = rand(-0.2, 0.2);
    noiseHit({ t, f: expRange(M.df[0], M.df[1]), q: 2.5, peak: rand(0.05, 0.12) * L, a: 0.0006, tau: rand(0.002, 0.004), pan, dest: v.bus });
    if (M.ring) noiseHit({ t, f: rand(2400, 3000), q: 16, peak: 0.06 * L * M.ring, a: 0.001, tau: 0.04, pan, dest: v.bus });
    if (M.knock && Math.random() < 0.3) noiseHit({ t, f: expRange(900, 1500), q: 5, peak: 0.08 * L, a: 0.0008, tau: 0.01, pan, dest: v.bus });
    return poisson(M.drip);
  },
};

// 레이저 클리너 (kind 'laser'; sonic+laser 로 불러도 전환): 아주 작게. 장비의 가는 '이—'(좁은 잡음 대역) + 태울 때 '지지직'.
//   녹은 촘촘한 '지직' + 작은 터짐, 도색 껍질은 '파삭' 하고 튀는 박편, 나머지는 먼지막이 타는 옅은 '치'
// 녹·도색 외의 물성은 얇은 먼지막만 탄다(설계상 4무리: 녹 / 도색 / 금속 반사 / 광물 먼지막). 광물 먼지막도 입자 크기에 따라 대역만 조금 다르다
const LASER_MAT = {
  rust: { rate: 45, f: [3000, 6500], pop: 0.15 }, paint: { rate: 28, f: [3500, 7500], pop: 0.3 }, metal: { rate: 3, f: [3000, 5000], pop: 0 },
  sand: { rate: 14, f: [4500, 8000], pop: 0 }, soil: { rate: 8, f: [1500, 3500], pop: 0.05 }, clay: { rate: 3, f: [1200, 2500], pop: 0 },
  plaster: { rate: 10, f: [2500, 5000], pop: 0.02 }, softplaster: { rate: 12, f: [2000, 4000], pop: 0.02 }, sandstone: { rate: 12, f: [2200, 4800], pop: 0.04 },
  stone: { rate: 5, f: [4000, 7000], pop: 0.05 }, gravel: { rate: 7, f: [2500, 6000], pop: 0.06 }, default: { rate: 10, f: [2500, 5500], pop: 0.03 },
};
LOOPS.laser = {
  build(v) {
    v.humBp = biquad('bandpass', 4200, 30); v.hum = gainNode(0); chain(loopSrc(B.white), v.humBp, v.hum, v.out);
    v.fryHp = biquad('highpass', 3000, 0.6); v.fry = gainNode(0); chain(loopSrc(B.white), v.fryHp, biquad('lowpass', 8000, 0.6), v.fry, v.synth);
  },
  update(v, p, t) {
    const L = LEVEL.loop * TRIM.laser, burn = clamp01((p.speed - 0.36) / 0.12);
    to(v.hum.gain, 0.015 * L, t, 0.06);
    to(v.fry.gain, 0.025 * L * burn * (p.mat === 'rust' || p.mat === 'paint' ? 1.5 : p.mat === 'metal' || p.mat === 'clay' ? 0.15 : 0.7), t, 0.05);
    to(v.fryHp.frequency, hz((LASER_MAT[p.mat] || LASER_MAT.default).f[0]), t, 0.06);
    v.burn = burn;
  },
  event(v, p, t) {
    const M = LASER_MAT[p.mat] || LASER_MAT.default, L = LEVEL.loop * TRIM.laser, b = v.burn || 0;
    if (b < 0.2) return 0.1;
    const pan = rand(-0.1, 0.1);
    noiseHit({ t, f: expRange(M.f[0], M.f[1]), q: rand(2, 3), peak: rand(0.08, 0.16) * L, a: 0.0004, tau: rand(0.0008, 0.002), pan, dest: v.bus });
    if (M.pop && Math.random() < M.pop) noiseHit({ t, pink: true, f: rand(1200, 2200), q: 1.5, peak: 0.08 * L, a: 0.0006, tau: 0.004, pan, dest: v.bus });
    return poisson(M.rate * b);
  },
};

// ── 긁힘 지속음 (kind 'scratch' — setLoop('scrape'|'wire', {react:'scratch'}) 가 이리로 온다, 2026-12-02 신규) ──
//   표면 물성(SCRATCH_MAT)의 '끽' 대역을 달라붙었다 미끄러지는 떨림으로 + 잔 알갱이 + 걸릴 때마다 짧은 '끽'. 도구 끝 재질(SCRATCH_TIP)이 높이·폭을 바꾼다.
LOOPS.scratch = {
  build(v) {
    v.bp = biquad('bandpass', 2500, 3); v.sway = gainNode(0.5); v.wob = wobbleInto(v.sway.gain, B.fast, 0.6); v.sq = gainNode(0);
    chain(loopSrc(B.white), v.bp, v.sway, v.sq, biquad('lowpass', 4500, 0.7), v.synth);
    v.texG = gainNode(0); v.texHp = biquad('highpass', 1200, 0.7);
    chain(v.texHp, v.texG, v.synth); v.tex = texSlot(v.texHp);
    v.lowLp = biquad('lowpass', 500, 0.7); v.low = gainNode(0);
    chain(loopSrc(B.pink), v.lowLp, v.low, v.synth);
  },
  update(v, p, t) {
    const S0 = pickRow(SCRATCH_MAT, p.mat), tip = SCRATCH_TIP[TIP[p.tool] || 'steel'], s = Math.pow(p.speed, 0.8), L = LEVEL.loop * TRIM.scratch * tip.g;
    setTex(v.tex, p.mat, t);
    to(v.bp.frequency, hz(S0.f * tip.fk * (0.92 + 0.16 * p.speed)), t, 0.05);
    to(v.bp.Q, Math.max(0.6, S0.q * tip.qk), t, 0.05);
    to(v.sq.gain, s * 0.8 * L * (S0.smear ? 0.4 : 1), t, 0.05);
    to(v.texG.gain, s * S0.tex * 0.9 * L, t, 0.05);
    to(v.lowLp.frequency, hz(Math.min(900, S0.f * 0.35)), t, 0.06);
    to(v.low.gain, s * 0.3 * L * (S0.smear ? 2 : 1), t, 0.05);
    to(v.wob.playbackRate, 0.5 + 1.4 * p.speed, t, 0.1);
  },
  event(v, p, t) {
    if (p.speed < 0.05) return 0.08;
    const S0 = pickRow(SCRATCH_MAT, p.mat), tip = SCRATCH_TIP[TIP[p.tool] || 'steel'], L = LEVEL.loop * TRIM.scratch * tip.g, pan = rand(-0.15, 0.15);
    if (Math.random() < 0.35) {                                     // 걸렸다 풀리는 '끽'
      const f = S0.f * tip.fk * rand(0.9, 1.15);
      noiseHit({ t, f, f2: f * rand(0.85, 0.95), sweep: 0.05, q: Math.max(0.6, S0.q * tip.qk * 1.3), peak: rand(0.08, 0.16) * L, a: 0.003, tau: rand(0.015, 0.03), pan, dest: v.bus });
    } else if (S0.grit) {
      noiseHit({ t, f: expRange(S0.gf[0], S0.gf[1]), q: rand(2, 3.5), peak: rand(0.05, 0.12) * L, a: 0.0006, tau: rand(0.002, 0.005), pan, dest: v.bus });
    }
    if (S0.ring && Math.random() < 0.15) noiseHit({ t, f: rand(2200, 2800), q: 12, peak: 0.08 * L, a: 0.001, tau: 0.04, pan, dest: v.bus });
    if (S0.knock && Math.random() < 0.1) noiseHit({ t, f: expRange(900, 1500), q: 6, peak: 0.1 * L, a: 0.0008, tau: 0.01, pan, dest: v.bus });
    if (S0.smear && Math.random() < 0.1) wetSquish(t, 0.06 * L, v.bus);
    return poisson((4 + S0.grit * 2) * (0.4 + 0.8 * p.speed));
  },
};

// ── 유물 긁힘 층 (2026-12-02): setLoop 에 relic 이 오면 본 지속음과 나란히 도는 두 번째 목소리 ──
//   긁힘 '끼익' = 유물 재질 대역의 좁은 잡음을 빠르게 떨림(달라붙었다 미끄러짐) + 비조화 부분음 대역들(쇳소리)
//   걸림 사건 = 부분음 하나가 짧게 '칭/칙', 강철 끝이면 더 맑게. 와이어는 털 여러 가닥이라 촘촘한 '챠르르', 진동 공구는 '지지직'.
LOOPS.relic = {
  build(v) {
    v.src = loopSrc(B.white);
    v.sqBp = biquad('bandpass', 2300, 9); v.sqSway = gainNode(0.5); v.wob = wobbleInto(v.sqSway.gain, B.fast, 0.6); v.sq = gainNode(0);
    chain(v.src, v.sqBp, v.sqSway, v.sq, v.synth);
    v.parts = [];
    for (let i = 0; i < 4; i++) { const b = biquad('bandpass', 2000 * (i + 1), 20), g = gainNode(0); chain(v.sqSway, b, g, v.synth); v.parts.push({ b, g }); }
    v.gritHp = biquad('highpass', 2500, 0.7); v.grit = gainNode(0);
    chain(loopSrc(B.white), v.gritHp, v.grit, v.synth);
    v.bodyLp = biquad('lowpass', 600, 0.7); v.body = gainNode(0);
    chain(loopSrc(B.pink), v.bodyLp, v.body, v.synth);
  },
  update(v, p, t) {
    const R0 = relicRow(p.relic, p.kit), T = RELIC_TOOL[p.tool] || RELIC_TOOL.default, s = Math.pow(p.speed, 0.8);
    const L = LEVEL.loop * TRIM.scratch * T.g, dry = 1 - 0.5 * p.wet, f = R0.f * T.fk * (0.95 + 0.1 * p.speed);
    to(v.sqBp.frequency, hz(f), t, 0.05); to(v.sqBp.Q, T.dense ? R0.q * 0.4 : R0.q, t, 0.05);
    to(v.sq.gain, s * 0.9 * L * dry * (T.soft ? 0.3 : 1), t, 0.05);
    v.parts.forEach((pp, i) => {
      const r = R0.part[i];
      to(pp.b.frequency, hz(r ? f * 0.62 * r : 1000), t, 0.06); to(pp.b.Q, R0.pq, t, 0.06);
      to(pp.g.gain, r ? s * 1.4 * L * T.ring * dry * Math.pow(0.6, i) : 0, t, 0.06);
    });
    to(v.grit.gain, s * R0.grit * 0.12 * L, t, 0.05);
    to(v.bodyLp.frequency, hz(R0.body), t, 0.06); to(v.body.gain, s * 0.35 * L * (T.wood ? 1.6 : 1), t, 0.05);
    to(v.wob.playbackRate, (T.buzz ? 2.5 : 0.6) + 1.4 * p.speed, t, 0.1);
  },
  event(v, p, t) {
    if (p.speed < 0.05) return 0.08;
    const R0 = relicRow(p.relic, p.kit), T = RELIC_TOOL[p.tool] || RELIC_TOOL.default;
    const L = LEVEL.loop * TRIM.scratch * T.g, f = R0.f * T.fk * 0.62, pan = rand(-0.15, 0.15), dry = 1 - 0.5 * p.wet;
    const r = R0.part[Math.floor(Math.random() * R0.part.length)];
    noiseHit({ t, f: f * r * rand(0.98, 1.02), q: R0.pq * (T.dense ? 0.6 : 1), peak: rand(0.08, 0.18) * L * Math.max(0.15, T.ring) * dry, a: 0.0008, tau: R0.ring * rand(0.15, 0.35) * (T.dense ? 0.5 : 1), pan, dest: v.bus });
    if (T.own && Math.random() < 0.3 && (p.relic === 'metal' || p.relic === 'gem' || p.relic === 'ceramic')) noiseHit({ t, f: rand(3600, 4600), q: 10, peak: 0.06 * L * T.own * dry, a: 0.0008, tau: 0.012, pan, dest: v.bus });
    if (R0.grit > 0.3 && Math.random() < R0.grit) noiseHit({ t: t + rand(0, 0.02), f: expRange(1500, 4000), q: 2.5, peak: 0.08 * L, a: 0.0006, tau: 0.003, pan, dest: v.bus });
    return poisson(R0.ev * (T.dense || 1) * (T.buzz ? 3 : 1) * (0.4 + 0.8 * p.speed));
  },
};
const RL = { on: false, p: { tool: '', mat: '', speed: 0, wet: 0, mode: '', eff: 1, react: '', relic: '', kit: '' }, at: -1 };

/** 유물 긁힘 층을 켜거나(파라미터 갱신) 끈다 */
function relicLayer(o, kindTool, now) {
  if (!o || typeof o.relic !== 'string' || !o.relic) {
    if (RL.on) { RL.on = false; const v = LP.voices.relic; if (v) voiceOff(v, now); }
    return;
  }
  const p = RL.p, prev = p.relic + p.kit + p.tool;
  p.tool = typeof o.tool === 'string' ? o.tool : kindTool; p.relic = o.relic; p.kit = typeof o.kit === 'string' ? o.kit : '';
  p.speed = clamp01(num(o.speed, 0.5)); p.wet = clamp01(num(o.wet, 0)); p.mat = 'plaster';
  const v = getVoice('relic');
  if (!RL.on) { RL.on = true; voiceOn(v, now); RL.at = -1; if (!LP.timer && !OFF.on) LP.timer = setInterval(pump, 30); }
  if (prev !== p.relic + p.kit + p.tool || RL.at < 0 || now - RL.at > 0.025) { RL.at = now; LOOPS.relic.update(v, p, now); }
}

const LP = {
  voices: {}, active: null, timer: null,
  p: { tool: '', mat: '', speed: 0, wet: 0, mode: '', eff: 1, react: '', st: null, floor: false, depth: 0 },   // 요청된 최신 값 (st·floor·depth = 2026-12-03 상태)
  applied: { tool: '', mat: '', mode: '', react: '', eff: -1, wet: -1, speed: -1, at: -1 },
};

function getVoice(kind) {
  let v = LP.voices[kind];
  if (!v) {
    v = LP.voices[kind] = { kind, out: gainNode(0), synth: gainNode(1), bus: gainNode(1), wetLp: biquad('lowpass', 16000, 0.6), connected: false, idle: null, offAt: -1e9, nextT: -1, smp: null };
    v.synth.connect(v.wetLp); v.bus.connect(v.wetLp); v.wetLp.connect(v.out);
    LOOPS[kind].build(v);
  }
  return v;
}

function voiceOn(v, t) {
  if (v.idle) { clearTimeout(v.idle); v.idle = null; }
  if (!v.connected) { v.out.connect(G.sfx); v.connected = true; }
  to(v.out.gain, 1, t, 0.02);
}
function voiceOff(v, t) {
  const def = LOOPS[v.kind];
  to(v.out.gain, 0, t, 0.07);
  if (def.off) def.off(v, t);
  v.offAt = t;
  if (v.idle) clearTimeout(v.idle);
  if (OFF.on) return;
  // 완전히 잦아든 뒤 출력에서 떼어 내 쉬는 동안 연산을 아낀다
  v.idle = setTimeout(() => { v.idle = null; if (LP.active !== v.kind && v.connected) { try { v.out.disconnect(); } catch { /* 무시 */ } v.connected = false; } }, 700);
}

// ── 실제 녹음 층 (2026-12-02, CC0 녹음 6건 — 출처 licenses/sfx.md). 합성 위에 겹친다 ──
// 매니페스트와 따로, 그 도구를 처음 쓸 때 해당 파일만 받는다(지연 로드). 파일이 없거나 실패하면 합성만으로 동작.
// [파일, 재생 속도, 세기, 로우패스 Hz, 합성 층 배수]. 재생 속도는 매 갱신마다 ±3% 안에서 천천히 흔들어 반복 티를 줄인다.
// 물컵 3차 (사용자: "물 따를 때 소리 상당히 이상한데" · "진짜 졸졸졸"): 예전 물 루프 4개는 '마른 바닥에 쏟는' 구간이라 원본부터 평탄도 0.26~0.42 의
// 넓은 대역 잡음('지글·바스락')이었다. 몸통을 고인 물 위로 붓는 녹음(ext_water_pool, 평탄도 0.04~0.15)으로 바꾸고 모든 물성에 깐다.
// 물성 차이는 약한 대역·속도 차이 + 아래 EXT_DRY(마른 흡수면에 처음 닿을 때의 부드러운 스밈, 고이면 사라짐) + 얇은 합성 층만.
const EXT = {
  water: {
    stone: ['ext_water_pool', 1.04, 1.0, 16000, 0.2], gravel: ['ext_water_pool', 0.97, 0.95, 12000, 0.2], sandstone: ['ext_water_pool', 1.0, 0.95, 13000, 0.2],
    paint: ['ext_water_pool', 1.07, 1.0, 16000, 0.2], metal: ['ext_water_pool', 1.1, 1.0, 16000, 0.25], rust: ['ext_water_pool', 0.98, 0.95, 12000, 0.2],
    plaster: ['ext_water_pool', 0.98, 0.9, 12000, 0.2], softplaster: ['ext_water_pool', 0.95, 0.9, 11000, 0.2],
    soil: ['ext_water_pool', 0.93, 0.9, 10000, 0.2], clay: ['ext_water_pool', 0.86, 1.0, 8000, 0.2], sand: ['ext_water_pool', 1.0, 0.85, 13000, 0.2],
  },
  brush: {   // 붓·칫솔·양끝 솔 끝 (젖은 붓 제외). 획마다 게이트를 연다
    gravel: ['ext_brush_gravel', 1.0, 0.9, 12000, 1], soil: ['ext_brush_gravel', 0.82, 0.55, 3500, 1],
    stone:  ['ext_brush_stone', 1.0, 0.8, 12000, 1],
  },
};
// 마른 흡수면(모래·흙·사암·석고)에 물이 처음 닿을 때의 스밈 — [파일, 속도, 세기, 로우패스]. 고일수록(WATER_MAT.poolT) 사라진다. 지글거림을 피하려고 4 kHz 위를 깎고 작게
// 2026-12-02 사용자 지시("마른 모래에 스미는 소리, 마른 흙에 스미는 소리 아예 넣지 마. 진짜 시끄러워"): ext_water_sand·ext_water_soil 층을 뺐다.
// 비워 두면 extDry 는 아무것도 붙이지 않고, preloadExt 도 받지 않는다. 대신하는 스밈 합성음도 넣지 않는다.
const EXT_DRY = {};
const ext = { bufs: {}, loading: {} };
function extBuffer(name) {
  if (ext.bufs[name]) return ext.bufs[name];
  if (ext.loading[name] || typeof fetch !== 'function') return null;
  let url;
  try { url = new URL('../assets/audio/sfx/' + name + '.' + pickFormat(['ogg', 'm4a']), import.meta.url).href; } catch { return null; }
  ext.loading[name] = fetch(url).then((r) => (r.ok ? r.arrayBuffer() : null)).then((d) => (d && ctx ? decode(d) : null))
    .then((b) => { if (b) ext.bufs[name] = b; }).catch(() => {});
  return null;
}
/** 지속음 목소리에 녹음 층을 붙이거나 바꾸거나 끈다 */
function extUpdate(v, kind, p, t) {
  const table = EXT[kind], ent = table && samplesOn && p.tool !== 'wetbrush' ? table[p.mat] : null;   // 시청 페이지에서 샘플을 끄면 녹음 층도 끈다
  const buf = ent ? extBuffer(ent[0]) : null;
  if (!buf) {
    if (v.ext) { const e = v.ext; e.g.gain.setTargetAtTime(0, t, 0.08); try { e.src.stop(t + 0.6); } catch { /* 무시 */ } v.ext = null; to(v.synth.gain, 1, t, 0.1); }
    return;
  }
  if (!v.ext || v.ext.name !== ent[0]) {
    if (v.ext) { const o = v.ext; o.g.gain.setTargetAtTime(0, t, 0.06); try { o.src.stop(t + 0.5); } catch { /* 무시 */ } }
    const src = loopSrc(buf, ent[1]), lp = biquad('lowpass', ent[3], 0.6), g = gainNode(0), gate = gainNode(kind === 'brush' ? 0.2 : 1);
    chain(src, lp, gate, g, v.wetLp);
    src.onended = () => { try { g.disconnect(); } catch { /* 무시 */ } };
    v.ext = { name: ent[0], src, lp, g, gate, drift: 1 };
  }
  const e = v.ext, rateK = p.tool === 'toothbrush' ? 1.15 : p.tool === 'dualpick' ? 1.08 : 1;
  e.drift = clamp(e.drift + rand(-0.006, 0.006), 0.97, 1.03);
  to(e.src.playbackRate, ent[1] * rateK * e.drift * (kind === 'brush' ? 0.9 + 0.2 * p.speed : 1), t, 0.2);
  to(e.lp.frequency, hz(ent[3]), t, 0.1);
  // 물: 엔진의 speed = 0.45 + 0.55 × (컵을 든 높이·기울기) → 물줄기가 굵을수록 크고 밝게
  const drive = kind === 'water' ? 0.5 + 0.5 * p.speed : Math.pow(p.speed, 0.8);
  if (kind === 'water') to(e.lp.frequency, hz(ent[3] * (0.65 + 0.35 * p.speed)), t, 0.15);
  to(e.g.gain, ent[2] * drive * LEVEL.loop * (kind === 'water' ? TRIM.water * 2.0 * (v.wmix ? v.wmix.pool : 1) : TRIM.brush * 0.35), t, 0.08);
  to(v.synth.gain, ent[4], t, 0.1);
}

// 물컵 4차 (2026-12-02, 사용자: "물소리도 다양하면 좋으니까 그전꺼랑 섞어서 써"): 몸통 녹음 두 개를 섞는다.
//   ext_water_pool  — Vrymaa 770039 (단지 안 고인 물 위로 붓기, 4.2초 반복)
//   ext_water_glass — Rudmer_Rotteveel 700353 (유리 그릇에 붓기, 0.35–2.25초를 이음매 없이 1.7초 반복, 120 Hz–7 kHz 로 거름)
//   ext_water_glug  — 같은 녹음 2.22–2.90초 '꼴꼴' 한 번 (단발)
// 붓기를 시작할 때마다, 그리고 길게 부으면 3~6초마다 섞는 방식을 새로 고른다:
//   pool(유리 녹음 0~15%) · glass(유리 90~100%, 단지 30~45%) · mix(둘 다, 유리 40~70%) — 유리 층은 음높이 ±4%, 시작 위치 무작위.
// 고일수록 가끔 '꼴꼴'(1.8~4.5초 간격, 속도 ±10%). 마른 모래·흙 스밈 녹음은 쓰지 않는다(사용자 지시로 제외).
const WATER_GLASS = 'ext_water_glass', WATER_GLUG = 'ext_water_glug';
const WATER_MIX = [
  () => ({ mode: 'pool',  pool: 1,               glass: rand(0, 0.15) }),
  () => ({ mode: 'glass', pool: rand(0.3, 0.45), glass: rand(0.9, 1.0) }),
  () => ({ mode: 'mix',   pool: rand(0.7, 0.9),  glass: rand(0.4, 0.7) }),
];
function extWaterVary(v, p, t, depth) {
  if (!samplesOn || !v.ext || p.tool === 'wetbrush') {                       // 몸통 녹음이 없으면 섞을 것도 없다
    if (v.ext2) { v.ext2.g.gain.setTargetAtTime(0, t, 0.1); try { v.ext2.src.stop(t + 0.8); } catch { /* 무시 */ } v.ext2 = null; }
    return;
  }
  const ent = EXT.water[p.mat] || EXT.water.plaster;
  const fresh = v.wvStart !== v.startT;
  if (fresh || !v.wmix || t >= v.wmix.until) {
    const prev = v.wmix ? v.wmix.mode : '';
    let pick = WATER_MIX[Math.floor(Math.random() * WATER_MIX.length)]();
    if (pick.mode === prev) pick = WATER_MIX[Math.floor(Math.random() * WATER_MIX.length)]();   // 같은 방식이 연달아 덜 나오게
    pick.until = t + rand(3, 6); pick.detune = rand(0.96, 1.04);
    v.wmix = pick; v.wvStart = v.startT;
    if (fresh) v.glugAt = t + rand(0.8, 2.0);
  }
  const buf = extBuffer(WATER_GLASS);
  if (buf && !v.ext2) {
    const src = loopSrc(buf, ent[1] * v.wmix.detune), lp = biquad('lowpass', ent[3], 0.6), g = gainNode(0);
    chain(src, lp, g, v.wetLp);
    src.onended = () => { try { g.disconnect(); } catch { /* 무시 */ } };
    v.ext2 = { src, lp, g };
  }
  const base = ent[2] * (0.5 + 0.5 * p.speed) * LEVEL.loop * TRIM.water * 2.0;
  to(v.ext.g.gain, base * v.wmix.pool, t, 0.35);                                  // 섞는 비율이 바뀔 때 천천히 옮겨 간다
  if (v.ext2) {
    to(v.ext2.g.gain, base * v.wmix.glass, t, 0.35);
    to(v.ext2.src.playbackRate, ent[1] * v.wmix.detune, t, 0.4);
    to(v.ext2.lp.frequency, hz(ent[3] * (0.65 + 0.35 * p.speed)), t, 0.15);
  }
  const gb = extBuffer(WATER_GLUG);
  if (gb && v.glugAt != null && t >= v.glugAt) {
    v.glugAt = t + rand(1.8, 4.5);
    if (Math.random() < 0.35 + 0.65 * depth) {
      const s = ctx.createBufferSource(), g = gainNode(base * rand(0.25, 0.5));
      s.buffer = gb; s.playbackRate.value = rand(0.9, 1.1);
      chain(s, g, v.wetLp);
      s.onended = () => { try { g.disconnect(); } catch { /* 무시 */ } };
      s.start(t);
    }
  }
}

/** 물컵: 마른 흡수면의 스밈 층. depth = 고인 정도(0..1) — 고일수록 줄어 몸통(고인 물 위 졸졸)만 남는다 */
function extDry(v, p, t, depth) {
  const ent = samplesOn ? EXT_DRY[p.mat] : null, buf = ent ? extBuffer(ent[0]) : null;
  if (!buf) { if (v.dry2) { v.dry2.g.gain.setTargetAtTime(0, t, 0.1); try { v.dry2.src.stop(t + 0.8); } catch { /* 무시 */ } v.dry2 = null; } return; }
  if (!v.dry2 || v.dry2.name !== ent[0]) {
    if (v.dry2) { try { v.dry2.src.stop(t + 0.5); } catch { /* 무시 */ } v.dry2.g.gain.setTargetAtTime(0, t, 0.08); }
    const src = loopSrc(buf, ent[1]), lp = biquad('lowpass', ent[3], 0.6), g = gainNode(0);
    chain(src, lp, g, v.wetLp);
    v.dry2 = { name: ent[0], src, g };
  }
  to(v.dry2.g.gain, ent[2] * (1 - depth) * (0.5 + 0.5 * p.speed) * LEVEL.loop * TRIM.water * 2.0, t, 0.25);
}

/** 녹음 반복 샘플이 등록돼 있으면 합성 층 대신 그것을 돌린다 */
function updateLoopSample(v, kind, p, t) {
  const e = findSample(kind, p.tool, p.mat);
  if (e !== v.smpEntry) {
    if (v.smp) {
      const os = v.smp.src, og = v.smp.g;
      og.gain.setTargetAtTime(0, t, 0.05);
      os.onended = () => { try { og.disconnect(); } catch { /* 무시 */ } };
      os.stop(t + 0.4);
      v.smp = null;
    }
    v.smpEntry = e || null;
    if (e) {
      const buf = e.buffers[Math.floor(Math.random() * e.buffers.length)];
      const src = loopSrc(buf, 1), g = gainNode(0);
      chain(src, g, v.wetLp);
      v.smp = { src, g };
    }
    if (!(e && LOOPS[kind].sampleMix)) to(v.synth.gain, e ? num(e.synth, 0) : 1, t, 0.04);
  }
  if (e && v.smp) {
    const mix = LOOPS[kind].sampleMix ? LOOPS[kind].sampleMix(p, e) : null;   // 물성에 따라 녹음·합성 비율을 바꾸는 종류 (wire)
    if (mix) to(v.synth.gain, mix.synth, t, 0.04);
    const drive = HOLD_KINDS[kind] ? 0.6 + 0.4 * p.speed : Math.pow(p.speed, 0.8);
    to(v.smp.g.gain, (mix ? mix.gain : e.gain) * drive * LEVEL.loop, t, 0.05);
    to(v.smp.src.playbackRate, 0.92 + 0.16 * p.speed, t, 0.1);
  }
}

// ───────────────────────── 실제 녹음 조각 층 (2026-12-03 오후) ─────────────────────────
// 사용자 지시: "정으로 긁을 일이 많을 것 같으니 그쪽 소리를 다양화" · "나머지도 기존 소리에 + 해서 종류 여러 개" · "전동 조각기는 작게 해서 여러 개 합성, 그때그때 물성 따라서"
// 합성 소리는 그대로 두고 그 위에 CC0 녹음 조각을 겹친다. 묶음 목록은 manifest.json 의 "lazy" 에 있고, 파일은 그 묶음을 처음 쓸 때만 받는다(지연 로드).
// 받기 전·실패·샘플 끔(setSamplesEnabled(false))일 때는 예전처럼 합성만 난다. 조각은 직전 것을 피해 고르고, 시작점·음높이·길이·밝기·좌우를 매번 바꾼다.
const REC = { pools: {}, last: {} };
function recReady(name) {
  const list = samplesOn ? REC.pools[name] : null;
  if (!list) return null;
  const out = [];
  for (const it of list) { const b = extBuffer(it.file); if (b) out.push({ buf: b, gain: it.gain, file: it.file }); }
  return out.length ? out : null;
}
function recPick(name) {
  const r = recReady(name);
  if (!r) return null;
  let i = Math.floor(Math.random() * r.length);
  if (r.length > 1 && r[i].file === REC.last[name]) i = (i + 1 + Math.floor(Math.random() * (r.length - 1))) % r.length;
  REC.last[name] = r[i].file;
  return r[i];
}
/** 조각 하나를 낸다. 낸 길이(초)를, 못 냈으면 0 을 돌려준다.
 *  o: {t, gain, rate, lp, hp, len(초. 0 = 끝까지), offset(true = 조각 안 아무 데서나 시작), a(페이드 인), r(페이드 아웃), pan, dest} */
function recPlay(name, o) {
  if (voices >= MAX_VOICES - 8) return 0;
  const it = recPick(name);
  if (!it) return 0;
  const buf = it.buf, rate = clamp(num(o.rate, 1), 0.4, 2.5), t = o.t || ctx.currentTime + 0.004;
  const full = buf.duration / rate, len = o.len > 0 ? Math.min(o.len, full) : full;
  const peak = it.gain * num(o.gain, 0);
  if (!(peak > 0.0003) || !(len > 0.02)) return 0;
  const off = o.offset ? Math.random() * Math.max(0, buf.duration - len * rate) : 0;
  const a = Math.min(num(o.a, 0.004), len * 0.4), r = Math.min(num(o.r, 0.05), len * 0.5);
  const src = ctx.createBufferSource(); src.buffer = buf; src.playbackRate.value = rate;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + a);
  g.gain.setValueAtTime(peak, t + len - r); g.gain.linearRampToValueAtTime(0, t + len);
  let node = src;
  if (o.hp) { node = chain(node, biquad('highpass', o.hp, 0.7)); if (o.steep) node = chain(node, biquad('highpass', o.hp, 0.7)); }
  if (o.lp && o.lp < 16000) { node = chain(node, biquad('lowpass', hz(o.lp), 0.6)); if (o.steep) node = chain(node, biquad('lowpass', hz(o.lp), 0.6)); }
  if (o.pk) { const k = biquad('peaking', hz(o.pk[0]), o.pk[2] || 1.2); k.gain.value = o.pk[1]; node = chain(node, k); }
  node.connect(g);
  launch(src, g, { pan: o.pan != null ? o.pan : rand(-0.2, 0.2), dest: o.dest }, t, t + len + 0.02, off);
  return len;
}

// 긁기: 물성 → [[묶음, 재생 속도, 세기, 위 끝 Hz, 아래 끝 Hz, 공명 Hz, 공명 dB, 공명 Q, 조각 길이 배수, 간격 배수], ...]
// 2026-12-03 저녁 (사용자: "이러면 절대 안 돼" — 녹음 층 때문에 물성끼리 차이가 줄면 안 된다):
//  · 빌려 쓰기 금지 — 자기 녹음이 없는 물성(사암·무른 석고·점토·도색 껍질)은 줄이 없다. 그 칸은 합성만 나고 합성 감쇠도 없다.
//  · 녹음은 넓은 대역 그대로 얹지 않고 그 물성의 합성 음색 대역으로 가파르게(24 dB/oct) 잘라 얹는다. 물성 정체성은 합성이 쥐고 녹음은 그 대역 안의 '실제 질감'만 보탠다.
const REC_SCRAPE = {
  stone:   [['scrape:stone',   1.0, 0.22,  9500, 2200, 4200, 5, 1.2, 1.0, 1.0]],    // 밝고 단단하게
  plaster: [['scrape:plaster', 1.0, 1.0,  2600,  350, 1200, 5, 1.2, 1.0, 1.0]],    // 중역 바삭
  gravel:  [['scrape:gravel',  1.0, 0.8,  4500,  500, 1900, 4, 1.0, 0.55, 1.5]],   // 짧게 끊기는 달그락
  sand:    [['scrape:sand',    1.0, 0.45, 13000, 3800, 6000, 3, 0.9, 1.2, 0.9]],    // 고역 알갱이
  soil:    [['scrape:soil',    0.9, 0.65,   800,   70,  280, 5, 1.0, 1.0, 1.0]],    // 낮고 둔하게
  rust:    [['scrape:rust',    1.0, 0.7,  5200, 2600, 3600, 6, 3.0, 1.0, 1.0]],    // 좁은 금속 대역
  metal:   [['scrape:metal',   1.0, 0.12, 2400, 1000, 1500, 6, 4.0, 1.0, 1.0]],
};
const REC_SANDWET = [['scrape:sandwet', 1, 1, 6000, 500, 1800, 3, 1.0, 1.0, 1.0]];
// 도구 → [재생 속도, 세기, 밝기 배수]. 가는 촉일수록 높고 가늘게, 나무는 낮고 둔하게
const REC_TOOL = { chisel: [1, 1, 1], knife: [1.06, 0.5, 0.8], woodchisel: [0.84, 0.45, 0.45], nail: [1.14, 0.42, 1.5], dualpick: [1.1, 0.8, 1.3], drill: [1.5, 0.4, 0.9], default: [1, 0.8, 1] };   // 밝기 배수는 대역 전체(위 끝·아래 끝·공명)를 같이 옮긴다
const REC_GRAIN = { scrape: 1, drill: 1 };   // 조각 층을 얹는 지속음 종류
const REC_LEVEL = 2.3;                        // 긁기 조각 층의 기준 세기 (계측으로 맞춤 — 합성 층은 그만큼 0.85 배로 줄인다. 압축기의 자동 보정 이득을 감안한 값)
function recScrapeRows(p) {
  const st = p.st, soak = st && st.kind !== 'film' ? st.k : 0;
  if (p.mat === 'sand' && soak > 0.5 && REC.pools['scrape:sandwet']) return REC_SANDWET;
  if (steelOn(p) && recReady('steel:metal')) return null;   // 쇠 날 × 금속: 예전 금속 조각(7 kHz 대 쇳소리, 날카로움 의심) 대신 사용자 녹음이 쇠와 쇠 층에서 난다
  return REC_SCRAPE[p.mat] || null;
}
/** 지속음(긁기·전동 조각기) 위에 녹음 조각 하나를 겹친다. 다음 조각까지의 간격(초)을 돌려준다 — 조각끼리 조금씩 겹쳐 이어진다 */
function recGrain(v, p, kind, t) {
  const drill = kind === 'drill', s = drill ? clamp01((p.speed - 0.35) / 0.3) * (0.55 + 0.45 * p.speed) : p.speed;
  if (s < 0.06) return 0.1;
  const rows = recScrapeRows(p);
  if (!rows) return 0.3;
  const row = rows[Math.floor(Math.random() * rows.length)];
  const T = REC_TOOL[drill ? 'drill' : p.tool] || REC_TOOL.default;
  const st = p.st, soak = st && st.kind !== 'film' ? st.k : 0, slick = st && st.kind === 'film' ? 1 - 0.25 * st.k : 1;
  const rate = row[1] * T[0] * (0.86 + 0.28 * s) * rand(0.95, 1.05) * (1 - 0.1 * soak);
  const len = (drill ? rand(0.22, 0.45) : rand(0.45, 1.0) * (1 + 0.3 * soak)) * row[8];
  const dark = (1 - 0.7 * soak) * Math.pow(0.5, p.depth || 0), jit = rand(0.9, 1.1);
  const lp = row[3] * T[2] * (0.75 + 0.3 * s) * dark * jit, hp = Math.max(60, row[4] * T[2] * (0.6 + 0.4 * dark) * jit);
  const eff = 0.5 + 0.5 * clamp01(p.eff);
  const gain = row[2] * T[1] * (0.3 + 0.7 * Math.pow(s, 0.8)) * LEVEL.loop * TRIM.scrape * REC_LEVEL * (1 - 0.55 * soak) * slick * eff * (drill ? 1 : scrapePairGain(p)) * rand(0.7, 1.1);
  if (!v.recBus) {                                // 조각 속의 튀는 순간(딱·틱)만 눌러 주는 압축기 — 고음 결은 그대로 둔다
    const c = ctx.createDynamicsCompressor();
    c.threshold.value = -24; c.knee.value = 6; c.ratio.value = 8; c.attack.value = 0.002; c.release.value = 0.09;
    c.connect(v.out); v.recBus = c;
  }
  const got = recPlay(row[0], { t, gain, rate, lp, hp, steep: 1, pk: [row[5] * T[2] * (0.6 + 0.4 * dark) * jit, row[6], row[7]], len, offset: true, a: rand(0.02, 0.06), r: rand(0.08, 0.16), pan: rand(-0.25, 0.25), dest: v.recBus });
  if (!got) return 0.25;
  return got * (drill ? rand(0.5, 0.9) : rand(0.55, 0.85)) * row[9];
}
/** 그 물성의 긁기 조각이 준비됐는가 (준비됐으면 합성 층을 조금 줄여 합친 음량을 지킨다) */
function recScrapeOn(p) { const rows = recScrapeRows(p); return !!(rows && recReady(rows[0][0])); }

// ───────────────────────── 쇠와 쇠 (금속 날 × 금속 면) — 2026-12-03 밤 ─────────────────────────
// 사용자(골드바 키트의 금속 껍질을 칼로 긁다가): "칼 들었는데 금을 긁었는데 철소리가 안 난다? 철과 철끼리 만나는 건데"
// 원인: 금속 껍질 긁기는 설정이 가장 작고(칼 p95 약 −31.6 dBFS, 다른 물성은 −20 안팎) 칼의 합성 음색이 낮아(중심 약 330 Hz) 둔한 '스윽'만 났다.
// → 날이 금속인 도구가 금속 껍질(mat 'metal') 또는 금속 유물(relic 'metal')에 닿으면 이 층이 붙는다. 나무 정·붓·스펀지·손·양끝 도구(플라스틱)는 해당 없음.
//   긁기 '치이익/끼릭': 3~8 kHz 의 좁은 잡음 공명 세 줄(서로 배음이 아님)이 날 떨림(채터 55~145 Hz)으로 잘게 끊기며 한 획씩 난다. 빠를수록 높고 세고 떨림이 빨라진다. 가끔 걸리는 '틱'.
//   치기 '칭/팅': 서로 배음이 아닌 네 음이 0.08~0.2초에 꺼진다(얇은 껍질이라 길게 울리지 않는다).
//   순음(사인) 삑 소리가 되지 않게 긁기는 잡음을 좁은 대역으로 거른 것만 쓰고, 9 kHz 위는 누르고, 음량은 다른 물성 긁기보다 작게 둔다.
// 도구 → [음높이 배수, 세기, 획 길이 배수, 채터 배수]
const STEEL_EDGE = {
  knife: [1.0, 1.0, 1.0, 1.0],          // 얇은 날: 기준
  chisel: [0.82, 1.1, 1.15, 0.8],       // 넓고 두꺼운 날: 낮고 굵게
  nail: [1.32, 0.7, 0.8, 1.3],          // 뾰족한 끝: 높고 가늘게 긋는다
  wirebrush: [1.45, 1.0, 0.4, 1.6],     // 가는 철사 여럿: 짧고 잘게
  drill: [1.2, 0.8, 1.3, 2.2],          // 도는 날: 빠른 떨림
};
const STEEL_LEVEL = 0.3, STEEL_TING = 0.085;
const STEEL_KINDS = { scrape: 1, wire: 1, drill: 1, scratch: 1, slide: 1 };
function steelOn(p) { return !!STEEL_EDGE[p.tool] && p.mat === 'metal'; }   // 금속 유물 쪽은 유물 층(pump 의 RL)에서 따로 붙인다
// 2026-12-03 밤 (사용자: "금속으로 금속을 긁는 소리 이거 섞어서 사용하면 될 듯" — 사용자 제공 녹음 3개, 0.12~0.25초, 중심 2.1~2.8 kHz)
//   묶음 'steel:metal' (manifest lazy, 처음 쇠와 쇠가 만날 때 받는다). 한 획 안에 낱알 1~4개를 서로 다른 조각·시작점·피치(±)·길이로 겹쳐 잇는다.
//   빠를수록 낱알이 촘촘하고 세고 조금 높다. 도구별로 대역을 옮긴다(얇은 칼·못은 900 Hz 아래 몸통을 덜어 가늘게, 굵은 정은 낮게 남긴다).
//   녹음이 있으면 합성 공명(좁은 잡음 세 줄)은 STEEL_SYN_UNDER 배로 얇게 깐다. 받기 전·실패·샘플 끔이면 합성만 난다.
const STEEL_REC_LEVEL = 0.5, STEEL_SYN_UNDER = 0.4;
const STEEL_RELIC_K = 1.6;   // 금속 유물: 덮개 물성의 긁기 소리 밑에 묻히지 않게 (유물 면에 닿은 날이 내는 소리가 주인공)
// 도구 → [재생 속도 배수, 아래 끝 Hz, 공명 Hz(배수 기준 3.4 kHz), 공명 dB]
const STEEL_REC_TOOL = { knife: [1.06, 900, 1.0, 3], chisel: [0.9, 450, 0.8, 2], nail: [1.2, 1200, 1.25, 2], wirebrush: [1.25, 1400, 1.3, 1], drill: [1.12, 1000, 1.1, 2] };
/** 한 획(len 초) 동안 녹음 낱알을 낸다. 냈으면 true */
function steelRec(v, p, t, len, s, E, pan, dest) {
  if (!recReady('steel:metal')) return false;
  const R = STEEL_REC_TOOL[p.tool] || STEEL_REC_TOOL.knife;
  const film = p.st ? p.st.k : 0;
  let x = 0, n = 0;
  while (x < len && n < 4) {
    const rate = R[0] * (0.9 + 0.22 * s) * rand(0.92, 1.09);
    const gl = Math.min(len - x + 0.03, rand(0.07, 0.2) * (1.1 - 0.3 * s));
    const gain = STEEL_REC_LEVEL * (p.k || 1) * LEVEL.loop * TRIM.scrape * E[1] * (0.3 + 0.7 * Math.pow(s, 0.8)) * (1 - 0.35 * film) * (n ? rand(0.55, 0.95) : 1) * rand(0.8, 1.1);
    const got = recPlay('steel:metal', { t: t + x, gain, rate, len: gl, offset: true, hp: R[1] * rand(0.9, 1.1), lp: 8000 * (1 - 0.3 * film), pk: [3400 * R[2] * rand(0.88, 1.12), R[3], 1.4], a: rand(0.004, 0.012), r: rand(0.02, 0.05), pan: pan + rand(-0.08, 0.08), dest });
    if (!got) break;
    n++; x += got * rand(0.45, 0.85) / (0.7 + 0.6 * s);
  }
  return n > 0;
}
/** 금속 날이 금속 면을 긋는 한 획. 다음 획까지의 간격(초)을 돌려준다 */
function steelStroke(v, p, kind, t) {
  const E = STEEL_EDGE[p.tool], drill = kind === 'drill';
  const s = drill ? clamp01((p.speed - 0.35) / 0.3) * 0.7 : p.speed;
  if (!E || s < 0.05) return 0.1;
  if (!v.steelBus) { const lp = biquad('lowpass', 9000, 0.5); lp.connect(v.out); v.steelBus = lp; }
  const dest = v.steelBus, st = p.st, film = st ? st.k : 0;
  const len = rand(0.12, 0.34) * E[2] * (1.15 - 0.3 * s);
  const g = STEEL_LEVEL * (p.k || 1) * LEVEL.loop * TRIM.scrape * E[1] * (0.25 + 0.75 * Math.pow(s, 0.8)) * (1 - 0.3 * film) * rand(0.7, 1.1);
  const f0 = expRange(3000, 4300) * E[0] * (0.86 + 0.34 * s), rate = (55 + 90 * s) * E[3] * rand(0.85, 1.2);
  const env = [], step = 1 / (2 * rate);
  for (let x = step, i = 0; x < len; x += step, i++) { const bell = Math.pow(Math.sin(Math.PI * Math.min(1, x / len)), 0.6); env.push([x, bell * (i % 2 ? rand(0.25, 0.5) : rand(0.8, 1))]); }
  env.push([len, 0]);
  const pan = rand(-0.2, 0.2), part = [1, rand(1.34, 1.5), rand(1.86, 2.2)], lev = [1, 0.6, 0.34], bend = rand(0.93, 1.08);
  const real = steelRec(v, p, t, len, s, E, pan, dest);                                                               // 사용자 녹음 낱알이 있으면 그것이 주인공, 합성 공명은 얇게
  const syn = real ? STEEL_SYN_UNDER : 1;
  for (let i = 0; i < 3; i++) { const f = Math.min(8200, f0 * part[i]); airStream({ t, f, f2: f * bend, q: rand(10, 16), peak: 3.2 * g * lev[i] * syn, env, pan, dest }); }
  airStream({ t, f: Math.min(6500, f0 * 1.3), q: 0.8, peak: 0.22 * g * syn, env: airEnv(0.02, len, 1.2), pan, dest });      // 긋는 '치이' 바탕
  let gap = len * rand(0.75, 1.25);
  if (Math.random() < 0.18) {                                                                                         // 날이 걸렸다 튀는 '틱'
    const tt = t + len + rand(0.01, 0.04), f = expRange(4200, 6200) * E[0];
    toneHit({ t: tt, f, peak: 0.3 * g, a: 0.0015, tau: rand(0.012, 0.022), pan, dest });   // 걸림 '틱': 최고값이 튀지 않게 작고 조금 무르게
    toneHit({ t: tt, f: f * rand(1.4, 1.55), peak: 0.15 * g, a: 0.0006, tau: 0.01, pan, dest });
    gap += rand(0.06, 0.2);
  } else if (Math.random() < 0.25) gap += rand(0.08, 0.25);
  return gap;
}
/** 금속 날로 금속 면을 치거나 찌를 때의 짧은 '칭/팅' */
function steelTing(tool, power, wet) {
  const E = STEEL_EDGE[tool];
  if (!E) return;
  const t = ctx.currentTime + 0.005, amp = STEEL_TING * (0.4 + 0.6 * power) * LEVEL.strike * E[1] * rand(0.8, 1.1) * (1 - 0.25 * wet);
  const d = group(rand(-0.15, 0.15), 0.9, false, 0, 9000);
  const f0 = expRange(2500, 3500) * E[0], part = [1, rand(1.42, 1.52), rand(2.02, 2.16), rand(2.75, 2.95)], lev = [1, 0.6, 0.38, 0.2], tau = rand(0.03, 0.055);   // 얇은 껍질: 짧게 꺼지는 '칭' (길게 울리면 귀에 남고 음량이 오른다)
  for (let i = 0; i < 4; i++) { const f = f0 * part[i]; if (f < 9000) toneHit({ t, f: f * rand(0.995, 1.005), peak: amp * lev[i], a: 0.0008, tau: tau / (1 + 0.5 * i), dest: d }); }
  noiseHit({ t, f: Math.min(7000, f0 * 1.8), q: 3, peak: 1.2 * amp, a: 0.0005, tau: 0.004, dest: d });                 // 날이 닿는 순간
}

// 합성 긁기의 변형 네 가지 — 덩어리 2~5개마다 직전 것을 피해 바꾼다.
//   0 보통 · 1 결 따라 길게 밀기(밝고 매끈, 덩어리 길게) · 2 걸렸다 풀림(짧게 끊기고 풀릴 때 '틱') · 3 굵은 알갱이(낮고 거칠게, 알갱이 많이)
const SCRAPE_VAR = [
  { len: 1.0, gap: 1.0, bright: 1.0, body: 1.0, grain: 1.0, tau: 1.0, slip: 0 },
  { len: 1.3, gap: 0.8, bright: 1.18, body: 0.85, grain: 0.8, tau: 0.8, slip: 0 },
  { len: 0.55, gap: 0.45, bright: 1.05, body: 1.0, grain: 1.0, tau: 1.0, slip: 1 },
  { len: 1.1, gap: 1.1, bright: 0.78, body: 1.15, grain: 1.6, tau: 1.6, slip: 0 },
];
function scrapeVar(v) {
  if (!(v.varLeft > 0)) {
    let k = Math.floor(Math.random() * SCRAPE_VAR.length);
    if (k === v.vari) k = (k + 1 + Math.floor(Math.random() * (SCRAPE_VAR.length - 1))) % SCRAPE_VAR.length;
    v.vari = k; v.varLeft = 2 + Math.floor(Math.random() * 4);
    LP.applied.speed = -1;                       // 다음 갱신에서 밝기·몸통 배수를 다시 건다
  }
  v.varLeft--;
  return SCRAPE_VAR[v.vari];
}

// 전동 조각기: 녹음된 모터(조각 4개)를 작게 세 겹, 서로 다른 조각·시작점·회전수로 겹친다. 날이 닿은 물성에 따라 겹마다 회전수·세기·밝기가 0.15초에 걸쳐 넘어간다.
// 물성 → [부하에 따른 회전(재생 속도), 세기, 밝기 Hz, 낮은 겹 비중, 높은 겹 비중]. 무른 물성은 낮은 겹이, 단단한 물성은 높은 겹이 앞선다.
const REC_DRILL = {   // [부하 회전, 세기, 위 끝 Hz, 낮은 겹 비중, 높은 겹 비중, 아래 끝 Hz]
  stone: [1.0, 1.1, 6500, 0.3, 1.7, 2400], sandstone: [0.95, 1.0, 3400, 0.9, 1.0, 600], plaster: [0.9, 0.8, 2300, 1.1, 0.6, 300], softplaster: [0.84, 0.75, 1500, 1.3, 0.3, 120],
  soil: [0.78, 0.65, 1000, 1.4, 0.2, 60], clay: [0.72, 0.55, 650, 1.5, 0.1, 40], sand: [0.9, 0.5, 1800, 1.0, 0.4, 200], gravel: [0.92, 0.9, 1900, 1.3, 0.6, 200],
  rust: [1.04, 0.95, 4600, 0.5, 1.3, 2000], paint: [1.1, 0.7, 8000, 0.15, 1.5, 3600], metal: [1.18, 1.0, 6500, 0.2, 1.5, 2400],
};
const DRILL_DET = [1, 0.943, 1.062], DRILL_REC_LEVEL = 3.0;
function drillRec(v, p, t, load) {
  const r = recReady('drill:motor');
  if (!r || r.length < 2) {
    if (v.dr) { for (const d of v.dr) { d.g.gain.setTargetAtTime(0, t, 0.08); try { d.src.stop(t + 0.6); } catch { /* 무시 */ } } v.dr = null; to(v.synth.gain, 1, t, 0.1); }
    return;
  }
  if (!v.dr) {
    v.dr = [];
    const first = Math.floor(Math.random() * r.length);
    for (let i = 0; i < 3; i++) {
      const src = loopSrc(r[(first + i) % r.length].buf, DRILL_DET[i]);
      const dip = biquad('peaking', 3600, 0.9); dip.gain.value = -7;          // 2~6 kHz 의 거슬리는 대역을 눌러 둔다
      const lp = biquad('lowpass', 3000, 0.5), hpf = biquad('highpass', 200, 0.6), g = gainNode(0);
      chain(src, dip, hpf, lp, g, v.wetLp);
      src.onended = () => { try { g.disconnect(); } catch { /* 무시 */ } };
      v.dr.push({ src, lp, hpf, g, drift: 1 });
    }
  }
  const M = REC_DRILL[p.mat] || REC_DRILL.plaster, w = [1, M[3], M[4]];
  const run = 0.35 + 0.65 * load;                                             // 허공에서 돌 때도 조금, 갈 때 더
  const dst = p.st, bog = dst && dst.kind !== 'film' ? dst.k : 0;             // 물을 먹는 물성이 젖으면 날이 더 걸리고(회전 ↓) 더 먹먹해진다
  for (let i = 0; i < 3; i++) {
    const d = v.dr[i];
    d.drift = clamp(d.drift + rand(-0.005, 0.005), 0.975, 1.025);
    to(d.src.playbackRate, DRILL_DET[i] * (1 - (1 - M[0]) * load) * (1 - 0.14 * bog * load) * (0.97 + 0.05 * p.speed) * d.drift, t, 0.15);
    to(d.lp.frequency, hz(M[2] * (1 - 0.45 * bog) * (0.8 + 0.4 * p.speed) * (i === 1 ? 0.7 : 1)), t, 0.15);
    to(d.hpf.frequency, hz(M[5] * (i === 1 ? 0.6 : 1)), t, 0.15);
    to(d.g.gain, M[1] * w[i] * run * 0.33 * LEVEL.loop * DRILL_REC_LEVEL, t, 0.15);
  }
  to(v.synth.gain, 0.85, t, 0.15);
}

/** 2026-12-03 상태 세분화 — 표면을 건드리는 지속음에 공통으로 얹는 층의 세기 (종류별). 물·바람·스펀지·증기·레이저는 젖음을 제 방식으로 쓰므로 빠진다 */
const STATE_KINDS = { scrape: 0.75, scratch: 0.35, slide: 0.35, brush: 0.3, wire: 0.35, hand: 0.4, drill: 0.4, scribe: 0.35, sonic: 0.22 };
/** 젖은 층('질척'·'서걱'·'스윽'·물막 '찰') · 고인 물 '찰박' · 블록 바닥 '통' 사건 하나. 다음 사건까지의 간격(초) */
function stateEvent(v, p, kind, t) {
  const st = p.st;
  if (!st || p.speed < 0.08) return 0.12;
  const A = LEVEL.loop * STATE_KINDS[kind] * (0.45 + 0.55 * p.speed) * rand(0.75, 1.1);
  if (p.floor) {                                                    // 바닥 위를 미끄러진다: 작업대가 낮게 '통, 통'
    const f0 = rand(165, 210);
    noiseHit({ t, pink: true, type: 'lowpass', f: f0, q: 0.7, peak: 1.1 * A, a: 0.003, tau: rand(0.04, 0.055), dest: v.out });
    noiseHit({ t, pink: true, f: f0 * rand(1.9, 2.2), q: 4, peak: 0.6 * A, a: 0.0015, tau: rand(0.025, 0.035), dest: v.out });
    return rand(0.2, 0.38);
  }
  // 젖은 층은 목소리의 젖음 로우패스(wetLp)를 건너 v.out 으로 보낸다 (꺼짐 페이드는 함께 받는다)
  if (st.pool > 0.05 && Math.random() < 0.5) { poolHit(t, 0.9 * A, st.pool, v.out, true); return rand(0.3, 0.6); }
  if (st.k > 0.08) return wetDrag(st.kind, t, A, st.k, v.out, p.speed);
  return 0.15;
}

/** 지속음의 덩어리·알갱이들을 조금 앞서서 예약한다 */
function pump() {
  if (!ctx) return;
  if (RL.on && LP.voices.relic && RL.p.relic === 'metal' && STEEL_EDGE[RL.p.tool]) {   // 쇠 날이 금속 유물을 긋는다
    const rv = LP.voices.relic, n3 = ctx.currentTime, rp = { tool: RL.p.tool, speed: Math.min(1, RL.p.speed * 1.6), st: null, k: STEEL_RELIC_K };
    if (!(rv.nextM >= n3)) rv.nextM = n3 + Math.random() * 0.05;
    for (let guard = 0; rv.nextM < n3 + 0.09 && guard < 3; guard++) rv.nextM += Math.max(0.05, steelStroke(rv, rp, 'scrape', Math.max(rv.nextM, n3 + 0.003)));
  }
  if (RL.on && LP.voices.relic) {                 // 유물 긁힘 층
    const v = LP.voices.relic, now = ctx.currentTime;
    if (v.nextT < now) v.nextT = now + Math.random() * 0.03;
    for (let guard = 0; v.nextT < now + 0.09 && guard < 8; guard++) v.nextT += Math.max(0.012, LOOPS.relic.event(v, RL.p, Math.max(v.nextT, now + 0.003)));
  }
  const kind = LP.active;
  if (!kind) return;
  const def = LOOPS[kind], v = LP.voices[kind];
  if (v && STATE_KINDS[kind]) {                   // 2026-12-03: 젖은 층·고인 물·블록 바닥 사건 (종류와 무관한 공통 층)
    const n0 = ctx.currentTime;
    if (!(v.nextS >= n0)) v.nextS = n0 + Math.random() * 0.12;
    for (let guard = 0; v.nextS < n0 + 0.09 && guard < 4; guard++) v.nextS += Math.max(0.05, stateEvent(v, LP.p, kind, Math.max(v.nextS, n0 + 0.003)));
  }
  if (v && STEEL_KINDS[kind] && steelOn(LP.p)) {   // 2026-12-03 밤: 쇠와 쇠 (금속 날 × 금속 껍질·금속 유물)
    const n2 = ctx.currentTime;
    if (!(v.nextM >= n2)) v.nextM = n2 + Math.random() * 0.05;
    for (let guard = 0; v.nextM < n2 + 0.09 && guard < 3; guard++) v.nextM += Math.max(0.05, steelStroke(v, LP.p, kind, Math.max(v.nextM, n2 + 0.003)));
  }
  if (v && REC_GRAIN[kind]) {                     // 2026-12-03 오후: 실제 녹음 조각 층 (긁기·전동 조각기)
    const n1 = ctx.currentTime;
    if (!(v.nextR >= n1)) v.nextR = n1 + Math.random() * 0.08;
    for (let guard = 0; v.nextR < n1 + 0.09 && guard < 3; guard++) v.nextR += Math.max(0.08, recGrain(v, LP.p, kind, Math.max(v.nextR, n1 + 0.003)));
  }
  if (!def.event || !v || (v.smpEntry && !v.smpEntry.synth)) return;
  const now = ctx.currentTime, horizon = now + 0.09;
  if (v.nextT < now) v.nextT = now + Math.random() * 0.05;
  for (let guard = 0; v.nextT < horizon && guard < 6; guard++) {
    const gap = def.event(v, LP.p, Math.max(v.nextT, now + 0.003));
    v.nextT += Math.max(0.012, gap);
  }
}

function stopLoops() {
  if (!ctx) return;
  if (RL.on) { RL.on = false; const rv = LP.voices.relic; if (rv) voiceOff(rv, ctx.currentTime); }
  if (!LP.active) { if (LP.timer) { clearInterval(LP.timer); LP.timer = null; } return; }
  const v = LP.voices[LP.active];
  LP.active = null;
  if (v) voiceOff(v, ctx.currentTime);
  if (LP.timer) { clearInterval(LP.timer); LP.timer = null; }
}

function setLoopImpl(kind, params) {
  if (!ctx) return;
  const o0 = params || {};
  if (kind === 'drill' && o0.tool === 'ultrasonic') kind = 'sonic';            // 초음파 세척기: 전용 소리 (엔진이 아직 loop:'drill' 로 불러도 된다)
  else if (kind === 'drill' && o0.tool === 'airscribe') kind = 'scribe';       // 프리미엄 도구 전용 소리 (엔진이 빌린 kind 로 불러도 전환)
  else if (kind === 'air' && o0.tool === 'steamer') kind = 'steam';
  else if (kind === 'water' && o0.tool === 'sprayer') kind = 'spray';           // 2026-12-03 밤: 분무기 (엔진이 setLoop('water', {tool:'sprayer'}) 로 부른다)
  else if (kind === 'sonic' && o0.tool === 'laser') kind = 'laser';
  if (kind === 'scrape' && (o0.react === 'mark' || o0.react === 'bounce' || (typeof o0.eff === 'number' && o0.eff <= 0.06))) kind = 'slide';   // 미끄러짐
  else if ((kind === 'scrape' || kind === 'wire') && o0.react === 'scratch') kind = 'scratch';               // 긁힘(Z): 표면 물성별 '끽'
  if (!kind || kind === 'relic' || !Object.prototype.hasOwnProperty.call(LOOPS, kind) || S.muted || !usable()) { stopLoops(); return; }   // 모르는 kind 는 조용히 멈춘다
  const now0 = ctx.currentTime;
  relicLayer(o0, DEFAULT_TOOL[kind], now0);
  // 유물만 긁는 중 (relic 은 있고 덮개 효율·반응 정보가 없다 = game.js 의 res.scratch 단독 호출): 덮개 소리는 내지 않는다
  if (o0.relic && typeof o0.eff !== 'number' && !o0.react) {
    if (LP.active) { const old = LP.voices[LP.active]; LP.active = null; if (old) voiceOff(old, now0); }
    if (OFF.on) pump();   // 계측(오프라인 렌더)에는 타이머가 없어 여기서 한 번 민다
    return;
  }
  const now = now0, p = LP.p, o = params || {};
  p.tool = typeof o.tool === 'string' ? o.tool : DEFAULT_TOOL[kind];
  p.mat = typeof o.mat === 'string' ? o.mat : 'plaster';
  p.speed = clamp01(num(o.speed, HOLD_KINDS[kind] ? 1 : 0.5));
  if (typeof o.col === 'string' && TUNE.mat[o.col]) p.mat = o.col;   // 2026-12-03: 효율 열 물성(자갈). 선택 인자
  p.wet = clamp01(num(o.wet, 0));
  // 2026-12-03 상태 세분화: 도구가 표면을 건드리는 종류는 물성이 물을 먹는 만큼만 둔해지고(암석·금속·도색은 거의 그대로), 젖은 층 사건이 따로 붙는다
  p.st = wetState(p.mat, p.wet, o.pool); p.floor = !!o.floor; p.depth = clamp01(num(o.depth, 0)); p.pool = p.st.pool; p.airKind = o.airKind; p.dust = o.dust; p.relicMat = typeof o.relic === 'string' ? o.relic : '';
  if (STATE_KINDS[kind]) p.wet = p.st.w;
  p.mode = typeof o.mode === 'string' ? o.mode : '';
  p.eff = typeof o.eff === 'number' && isFinite(o.eff) ? o.eff : 1;   // 상성 정보가 없으면 보통(1)
  p.react = typeof o.react === 'string' ? o.react : '';

  let fresh = false;
  if (kind !== LP.active) {
    if (LP.active) { const old = LP.voices[LP.active]; if (old) voiceOff(old, now); }   // 종류가 바뀌면 교차 페이드
    LP.active = kind;
    const v = getVoice(kind);
    fresh = now - v.offAt > 0.25;                 // 잠깐 끊겼다 이어지는 것은 새로 켠 것으로 치지 않는다
    voiceOn(v, now);
    LP.applied.speed = -1;
    if (!LP.timer && !OFF.on) LP.timer = setInterval(pump, 30);
  }
  const v = LP.voices[kind], a = LP.applied;
  const changed = a.tool !== p.tool || a.mat !== p.mat || a.mode !== p.mode || a.react !== p.react || Math.abs(a.eff - p.eff) > 0.03 || Math.abs(a.wet - p.wet) > 0.03;
  // 매 프레임 불려도 싸게: 값이 눈에 띄게 달라졌을 때만, 그것도 25 ms 에 한 번만 오디오 파라미터를 건드린다
  if (changed || a.speed < 0 || (Math.abs(a.speed - p.speed) > 0.012 && now - a.at > 0.025)) {
    a.tool = p.tool; a.mat = p.mat; a.mode = p.mode; a.react = p.react; a.eff = p.eff; a.wet = p.wet; a.speed = p.speed; a.at = now;
    const def = LOOPS[kind];
    to(v.wetLp.frequency, wetCut(Math.max(p.wet, def.wetMin ? def.wetMin(p) : 0)) * Math.pow(0.28, p.depth), now, 0.06);   // 젖으면 고역이 사라진다 (깊은 구멍 속도 조금 어둡다)
    updateLoopSample(v, kind, p, now);
    if (EXT[kind]) extUpdate(v, kind, p, now);                // 실제 녹음 층 (지연 로드)
    def.update(v, p, now, fresh);
  } else if (EXT[kind] && samplesOn && !v.ext && EXT[kind][p.mat] && ext.bufs[EXT[kind][p.mat][0]]) extUpdate(v, kind, p, now);   // 받는 중이던 녹음이 도착하면 바로 붙인다
  pump();
}

// ───────────────────────── 샘플 교체 ─────────────────────────
// 녹음 샘플이 생기면 합성 대신 재생한다. 키는 `${event}:${tool}:${mat}`, 빈칸 대신 `*`.
//   단발   strike:chisel:plaster · strike:*:stone · crumble:*:plaster · reveal:*:* · complete:*:* · ui:tap:* · air:blower:*
//   반복   scrape:knife:plaster · brush:*:sand · water:*:* · drill:*:stone · wire:*:rust · sponge:*:*
// 찾는 순서: 정확한 키 → tool 만 일치 → mat 만 일치 → `event:*:*`. 같은 키에 여러 개를 넣으면 돌려 가며 쓴다.
//
// 매니페스트(assets/audio/sfx/manifest.json) 형식:
//   { "base": "./", "samples": { "strike:chisel:plaster": ["strike_chisel_plaster_01.ogg", { "file": "..._02.ogg", "gain": 0.8 }] } }
//   항목 옵션: gain(기본 1), randomOffset(긴 텍스처를 아무 데서나 시작), rate(기본 피치 흔들림 폭 0.06)
const samples = new Map();        // key → { buffers: AudioBuffer[], gain, randomOffset, rate, last }
const pending = [];               // unlock 전에 받아 둔 파일 (디코딩은 컨텍스트가 생긴 뒤)

let samplesOn = true;            // 시청 페이지의 A/B 비교용 스위치
function findSample(event, tool, mat) {
  if (!samplesOn || samples.size === 0) return null;
  return samples.get(`${event}:${tool}:${mat}`) || samples.get(`${event}:${tool}:*`) || samples.get(`${event}:*:${mat}`) || samples.get(`${event}:*:*`) || null;
}

// 항목 옵션
//   gain          음량 배수 (기본 1)
//   pitch         기본 재생 속도 (기본 1). 같은 녹음을 다른 도구에 낮춰 쓰거나 할 때
//   rate          매번 흔드는 피치 폭 (기본 0.06 = ±6%)
//   randomOffset  긴 텍스처를 아무 데서나 시작
//   layer         합성과 겹치는 방식. 'head' = 녹음은 도구 머리 소리, 물성 반응(몸통·갈라짐·꼬리)은 합성
//                 'mix' = 녹음 + 합성 몸통·꼬리(갈라짐은 줄임) · 'chunks' = 녹음된 부스러기 + 합성 큰 조각. 없으면 녹음만
//   synth         반복 샘플일 때 남길 합성 층의 비율 (0..1, 기본 0)
function addSample(key, buffer, opts) {
  let e = samples.get(key);
  if (!e) { e = { key, buffers: [], gain: 1, pitch: 1, randomOffset: false, rate: 0.06, layer: null, synth: 0, last: -1 }; samples.set(key, e); }
  if (opts) {
    if (typeof opts.gain === 'number') e.gain = opts.gain;
    if (typeof opts.pitch === 'number' && opts.pitch > 0) e.pitch = opts.pitch;
    if (opts.randomOffset) e.randomOffset = true;
    if (typeof opts.rate === 'number') e.rate = clamp(opts.rate, 0, 0.5);
    if (typeof opts.layer === 'string') e.layer = opts.layer;
    if (typeof opts.synth === 'number') e.synth = clamp01(opts.synth);
  }
  e.buffers.push(buffer);
}

/** 단발 샘플을 재생했으면 그 항목을, 없으면 null 을 돌려준다.
 *  매번 다른 변주(직전 것 제외)를 고르고 피치·음량·위치를 조금씩 흔든다.
 *  o: {gain, t, dur(이 길이로 감쇠), lp(로우패스 Hz — 세기·젖음에 따른 밝기), pitch(재생 속도 배수), dest(보낼 노드)} */
function playSample(event, tool, mat, o) {
  const e = findSample(event, tool, mat);
  if (!e || !e.buffers.length || voices >= MAX_VOICES) return null;
  let i = Math.floor(Math.random() * e.buffers.length);
  if (e.buffers.length > 1 && i === e.last) i = (i + 1 + Math.floor(Math.random() * (e.buffers.length - 1))) % e.buffers.length;
  e.last = i;
  const buf = e.buffers[i], t = (o && o.t) || ctx.currentTime + 0.004;
  const src = ctx.createBufferSource(); src.buffer = buf;
  const rate = e.pitch * num(o && o.pitch, 1) * rand(1 - e.rate, 1 + e.rate);
  src.playbackRate.value = rate;
  const g = ctx.createGain(), peak = e.gain * num(o && o.gain, 1) * rand(0.85, 1.1);
  const off = e.randomOffset ? Math.random() * buf.duration * 0.6 : 0;
  const dur = num(o && o.dur, 0);
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + 0.004);
  if (dur > 0) g.gain.setTargetAtTime(0, t + 0.004, dur / 4);
  let node = src;
  if (o && o.lp && o.lp < 16000) node = chain(src, biquad('lowpass', o.lp, 0.7));
  node.connect(g);
  launch(src, g, { pan: rand(-0.15, 0.15), dest: o && o.dest }, t, dur > 0 ? t + dur * 1.8 : t + (buf.duration - off) / rate + 0.05, off);
  return e;
}

/** 매니페스트의 formats 중 이 브라우저가 재생할 수 있는 첫 형식 (사파리는 ogg 를 못 읽는 버전이 있어 m4a 로 간다) */
function pickFormat(formats) {
  const list = Array.isArray(formats) && formats.length ? formats : ['ogg'];
  const mime = { ogg: 'audio/ogg; codecs="vorbis"', opus: 'audio/ogg; codecs="opus"', m4a: 'audio/mp4; codecs="mp4a.40.2"', mp3: 'audio/mpeg', wav: 'audio/wav' };
  try {
    const a = document.createElement('audio');
    for (const f of list) if (mime[f] && a.canPlayType(mime[f])) return f;
  } catch { /* 무시 */ }
  return list[list.length - 1];
}

function decode(data) {
  return new Promise((resolve) => {
    try {
      const p = ctx.decodeAudioData(data, (b) => resolve(b), () => resolve(null));   // 구형 사파리는 콜백만 지원
      if (p && p.then) p.then((b) => resolve(b), () => resolve(null));
    } catch { resolve(null); }
  });
}

const decodedByUrl = new Map();   // 파일 URL → Promise<AudioBuffer>
const fetchedByUrl = new Map();   // 파일 URL → Promise<ArrayBuffer|null> (같은 파일을 두 번 받지 않는다)
function decodePending() {
  if (!ctx) return;
  while (pending.length) {
    const it = pending.shift();
    // 같은 파일(URL)은 한 번만 디코딩해 버퍼를 함께 쓴다 (decodeAudioData 는 ArrayBuffer 를 떼어 가므로 결과를 나눈다)
    let job = it.url ? decodedByUrl.get(it.url) : null;
    if (!job) { job = decode(it.data); if (it.url) decodedByUrl.set(it.url, job); }
    job.then((buf) => {
      if (!buf) return;
      if (it.key.indexOf('amb:') === 0) { amb.buffers[it.key.slice(4)] = buf; try { ambApply(); } catch { /* 무시 */ } }
      else addSample(it.key, buf, it.opts);
    });
  }
}

/** 매니페스트를 읽어 샘플을 등록한다. 파일이 없거나 형식이 틀리면 조용히 0 을 돌려준다. */
async function loadSamples(manifestUrl) {
  try {
    if (typeof fetch !== 'function') return 0;
    const url = manifestUrl
      ? new URL(manifestUrl, typeof document !== 'undefined' ? document.baseURI : undefined).href
      : new URL('../assets/audio/sfx/manifest.json', import.meta.url).href;
    const res = await fetch(url);
    if (!res.ok) return 0;
    const man = await res.json();
    if (!man || typeof man.samples !== 'object') return 0;
    if (man.lazy && typeof man.lazy === 'object') {            // 지연 로드 묶음: 목록만 기억하고 파일은 처음 쓸 때 받는다
      for (const k of Object.keys(man.lazy)) if (Array.isArray(man.lazy[k])) REC.pools[k] = man.lazy[k].map((it) => (typeof it === 'string' ? { file: it, gain: 1 } : { file: it && it.file, gain: it && typeof it.gain === 'number' ? it.gain : 1 })).filter((it) => it.file);
    }
    const base = new URL(man.base || './', url);
    const ext = pickFormat(man.formats);
    const jobs = [];
    for (const key of Object.keys(man.samples)) {
      const list = Array.isArray(man.samples[key]) ? man.samples[key] : [man.samples[key]];
      for (const item of list) {
        let file = typeof item === 'string' ? item : item && item.file;
        if (!file) continue;
        if (!/\.[a-z0-9]+$/i.test(file)) file += '.' + ext;
        const href = new URL(file, base).href;
        if (!fetchedByUrl.has(href)) fetchedByUrl.set(href, fetch(href).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null));
        jobs.push(fetchedByUrl.get(href)
          .then((data) => { if (data) { pending.push({ key, url: href, data, opts: typeof item === 'object' ? item : null }); return 1; } return 0; })
          .catch(() => 0));
      }
    }
    if (AMB_LEVEL > 0 && man.ambience && typeof man.ambience === 'object') {
      for (const name of Object.keys(man.ambience)) {
        let f = man.ambience[name];
        if (typeof f !== 'string') continue;
        if (!/\.[a-z0-9]+$/i.test(f)) f += '.' + ext;
        jobs.push(fetch(new URL(f, base).href).then((r) => (r.ok ? r.arrayBuffer() : null))
          .then((data) => { if (data) { pending.push({ key: 'amb:' + name, data, opts: null }); return 1; } return 0; }).catch(() => 0));
      }
    }
    const got = (await Promise.all(jobs)).reduce((a, b) => a + b, 0);
    decodePending();
    return got;
  } catch { return 0; }
}

// ───────────────────────── 앰비언스 ─────────────────────────
// 거의 들리지 않는 조용한 실내 공기감 하나를 기본으로 깐다. 키트별 변주(동굴·바람)는 그 아래 아주 약하게만 섞는다.
// 가락·패드·종소리·합성음은 없다(녹음 파일만). 음악 버스(music 볼륨, 음소거 공통)를 지난다. 파일이 없으면 아무 일도 없다.
//
// 2026-12-01 사용자 지적 "기본 배경소리 너무 이상해" 로 다시 잼 (tuning_from_research.md '앰비언스' 절):
//   · amb_room(기본): 에너지 65% 가 60 Hz 아래, 51 Hz(+18.7 dB)·59 Hz(+11.4 dB) 봉우리 = 전기·환기 험을 19 dB 올려 깔고 있었다
//     → 재생 단계에서 140 Hz 하이패스 2단으로 험을 지운다 (지운 뒤 봉우리 0개, 중심 495 Hz, 0.5초 음량 흔들림 0.66 dB)
//   · amb_cave: 89% 가 250 Hz 아래 웅웅거림 → 같은 하이패스. amb_wind: 0.5초 음량이 12 dB 넘게 출렁임 → 1.5 kHz 로우패스 + 아주 작게
//   · 18초짜리 파일을 그대로 반복해 이음매에서 2.4 dB 음량 계단이 18초마다 되풀이됐다
//     → 파일 안의 무작위 위치에서 7~11초 조각을 꺼내 2.5초 등전력 교차 페이드로 잇는다 (고정 주기도, 이음매 계단도 없다)
//   · 음량: 예전 약 −40 dBFS RMS 는 붓(p95 −35)·블로워(−38)와 맞먹었다 → 기본 −56 dBFS (망치+정 p95 보다 약 33 dB, 블로워보다 약 18 dB 작게)
// 장면(키트 ID) → 변주. 기본 바탕은 늘 room.
const AMBIENCE = {
  default: null,
  home: null, joseon: null, bronze: null, goldbar: null,
  ammonite: 'cave', gems: 'cave', treasure: 'cave',
  scarab: 'wind', dino: 'wind',
};
// 바탕·변주별 필터와 음량. gain 은 파일 RMS(필터 뒤 측정값) → 목표 RMS 로 계산한 배수.
//   room: 필터 뒤 −42.7 dBFS → 목표 −56 · cave: −45.2 → 변주 −64 · wind: −34.4(1.5 kHz 로우패스 뒤 약 −35) → 변주 −66
const AMB_BED = {
  room: { hp: 180, lp: 6000, gain: 0.216 },
  cave: { hp: 180, lp: 6000, gain: 0.115 },
  wind: { hp: 180, lp: 1500, gain: 0.025 },
};
const AMB_LEVEL = 0;              // 전체 배수. 0 = 배경음 끔 (2026-12-01 사용자: "기본 배경에 깔리는 소리가 귀에 거슬린다. 일단 제거해줘")
                                  // 0 이면 파일도 받지 않고 재생도 하지 않는다. 다시 켜려면 1 (측정·필터는 아래에 남겨 둠)
const AMB_XF = 2.5;               // 조각 사이 교차 페이드(초)
const amb = { buffers: {}, scene: 'home', base: null, vari: null };

let ambCurves = null;
function ambCurve() {
  if (!ambCurves) {
    const N = 256, fin = new Float32Array(N), fout = new Float32Array(N);
    for (let i = 0; i < N; i++) { const a = (i / (N - 1)) * Math.PI / 2; fin[i] = Math.sin(a); fout[i] = Math.cos(a); }   // 등전력: 겹치는 동안 음량이 꺼지지 않는다
    ambCurves = { fin, fout };
  }
  return ambCurves;
}

/** 녹음 베드 하나를 무작위 조각의 교차 페이드로 끝없이 잇는다 */
function ambStart(name) {
  const buf = amb.buffers[name], P = AMB_BED[name];
  if (!buf || !P || !G) return null;
  const v = { name, alive: true, timer: null, out: gainNode(0) };
  // 하이패스 3단(버터워스, Web Audio 의 Q 는 dB 라 −3 dB ≈ 0.707) = 36 dB/옥타브: 50·60 Hz 험과 120 Hz 배음을 지운다
  const hp1 = biquad('highpass', P.hp, -3), hp2 = biquad('highpass', P.hp, -3), hp3 = biquad('highpass', P.hp, -3), lp = biquad('lowpass', P.lp, -3);
  chain(hp1, hp2, hp3, lp, v.out, G.music);
  v.in = hp1;
  if (OFF.on) v.out.gain.value = P.gain * AMB_LEVEL; else v.out.gain.setTargetAtTime(P.gain * AMB_LEVEL, ctx.currentTime, 1.0);
  const C = ambCurve();
  const next = () => {
    if (!v.alive || !ctx || ctx.state === 'closed') return;
    const t = ctx.currentTime + 0.05;
    const L = OFF.on ? buf.duration - 0.2 : Math.min(Math.max(buf.duration - 0.2, AMB_XF * 2 + 0.5), rand(7, 11));   // 계측 때는 한 조각을 길게
    const off = Math.random() * Math.max(0, buf.duration - L);
    const s = ctx.createBufferSource(); s.buffer = buf;
    const g = gainNode(0);
    s.connect(g); g.connect(v.in);
    try {
      g.gain.setValueCurveAtTime(C.fin, t, AMB_XF);
      g.gain.setValueCurveAtTime(C.fout, t + L - AMB_XF, AMB_XF);
    } catch { g.gain.value = 1; }
    s.onended = () => { try { g.disconnect(); } catch { /* 무시 */ } };
    s.start(t, off, L);
    v.timer = setTimeout(next, (L - AMB_XF) * 1000);
  };
  next();
  return v;
}
function ambStop(v) {
  if (!v) return;
  v.alive = false;
  if (v.timer) clearTimeout(v.timer);
  v.out.gain.setTargetAtTime(0, ctx.currentTime, 0.5);
  setTimeout(() => { try { v.out.disconnect(); } catch { /* 무시 */ } }, 3000);
}

function ambApply(force) {
  if (!ctx || !G || (OFF.on && !force)) return;
  if (!(AMB_LEVEL > 0)) { ambStop(amb.base); ambStop(amb.vari); amb.base = amb.vari = null; return; }
  const want = { base: amb.buffers.room ? 'room' : null, vari: AMBIENCE[amb.scene] || null };
  if (want.vari && !amb.buffers[want.vari]) want.vari = null;
  for (const k of ['base', 'vari']) {
    if ((amb[k] ? amb[k].name : null) === want[k]) continue;
    ambStop(amb[k]);
    amb[k] = want[k] ? ambStart(want[k]) : null;
  }
}

// ───────────────────────── 배경음악 재생 목록 ─────────────────────────
// 음악부의 assets/audio/music/manifest.json { tracks:[{id,title:{ko,en},files:[...ogg,...m4a],duration,loop,gain,lufs?,mood}] } 을 읽어
// <audio> 요소 두 개(덱)로 스트리밍 재생한다 (전체 디코드 없음 — 지금 곡과 다음 곡만 불러온다).
//   덱(<audio> → MediaElementSource → 곡별 trim → 페이드 g) → musicBus(MUSIC_LEVEL × 장면) → loopDuck(지속음 중) → G.music(음악 볼륨) → G.duck → 출력
// 사용자 지시(2026-12-01): "아주 은은하게 깔려야 해" — 효과음이 항상 주인공, 음악은 있는 듯 없는 듯.
//
// 음량 (계산값. 귀로 맞춘 값이 아니다 — 조절은 MUSIC_LEVEL 숫자 하나로):
//   · 파일 기준 음량 MUSIC_REF_LUFS = −20 LUFS (음악부 spec.md 3절). 매니페스트에 lufs 가 있으면 그 차이만큼 자동 보정, gain 은 곡별 미세 조정.
//   · 홈:   −20 + 20·log10(MUSIC_LEVEL = 0.2) = −34 LUFS.
//   · 발굴: 홈 − 6 dB = −40 LUFS. 지속음(긁기·붓·물 등)이 나는 동안 −3 dB 더(−43 LUFS),
//           센 타격·획득·완료 순간에는 기존 duck() 이 −2~−3 dB 더 누른다.
//   · 효과음과의 차이 (2026-12-01 오프라인 계측, fingerprint.html — 10 ms 프레임 음량 p95·피크, dBFS):
//       UI tap 피크 −22.7 · 망치×석고 p95 −22(피크 −5) · 금속 정×석고 p95 −32(피크 −14) · 붓×석고 p95 −33 · 블로워 p95 −34
//       시험 클립(−22.9 LUFS → −20 으로 보정)의 음악 버스 실측 RMS: 홈 −41 dBFS (모노 합 기준) → 발굴 −47 → 지속음 중 −50
//       ⇒ 홈에서 UI tap 피크보다 약 18 dB, 발굴에서 붓질 p95 보다 약 14~17 dB, 망치 타격 p95 보다 약 25 dB 아래.
const LS_MUSIC = 'relic.music';
const MUSIC_LEVEL = 0.14;         // ★ 음악 전체 음량 (배수). 이 숫자 하나로 조절한다. 0.2 = 파일 대비 −14 dB   (2026-12-03 사용자 지시: 최대치를 지금의 70%로, 0.2 → 0.14)
const MUSIC_REF_LUFS = -20;       // 파일이 이 음량으로 만들어졌다고 본다
const MUSIC_CTX_DB = { home: 0, dig: -6 };   // 장면별 추가 감쇠 (dB)
const MUSIC_LOOP_DB = -3;         // 지속음이 나는 동안 추가 감쇠 (dB)
const MUSIC_FADE_IN = 0.7;        // 처음 시작할 때 페이드 인 (초). 2026-12-02 3.5 → 0.7 (사용자: 진입 때 배경음이 1초 안에 들려야 한다)
const MUSIC_XF = 3.5;             // 곡 사이 교차 페이드 (초, 등전력)
const MUSIC_SKIP_XF = 1.5;        // next()/prev() 로 넘길 때
const MUSIC_RESUME = 1.2, MUSIC_PAUSE = 0.5;   // 다시 켤 때·끌 때 페이드
const MUSIC_PRELOAD = 30;         // 곡이 끝나기 이만큼(초) 전에 다음 곡을 불러오기 시작한다
const dbGain = (db) => Math.pow(10, db / 20);

function readMusicOn() {
  try { return !(typeof localStorage !== 'undefined' && localStorage.getItem(LS_MUSIC) === '0'); } catch { return true; }
}
const M = {
  tracks: [], loading: null, url: '',
  enabled: readMusicOn(), want: false, userPaused: false,
  context: 'home', shuffle: true,
  order: [], pos: -1, pending: null, queued: null,
  decks: null, cur: null, bus: null, loopDuck: null,
  timer: null, subs: new Set(), key: '', requested: [], silent: null,
};

const MUSIC_MIME = { ogg: 'audio/ogg', opus: 'audio/ogg; codecs="opus"', webm: 'audio/webm', m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', mp3: 'audio/mpeg', wav: 'audio/wav' };
const MUSIC_PREF = ['ogg', 'opus', 'webm', 'm4a', 'mp4', 'aac', 'mp3', 'wav'];
/** 이 브라우저가 재생할 수 있는 형식만, ogg 를 앞세워 정렬한다 (첫 번째만 요청하고, 재생 오류가 나면 그때 다음 형식) */
function musicFiles(files) {
  let probe = null;
  try { probe = document.createElement('audio'); } catch { /* 무시 */ }
  const out = [];
  for (const f of files) {
    if (typeof f !== 'string') continue;
    const m = /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(f), ext = m ? m[1].toLowerCase() : '';
    if (!MUSIC_MIME[ext] || !probe || !probe.canPlayType || !probe.canPlayType(MUSIC_MIME[ext])) continue;
    out.push({ f, rank: MUSIC_PREF.indexOf(ext) });
  }
  return out.sort((a, b) => a.rank - b.rank).map((o) => o.f);
}

/** 매니페스트를 읽는다. 없거나 틀리면 조용히 0. 같은 주소로 다시 부르면 같은 결과를 돌려준다. */
function musicLoad(manifestUrl) {
  let url;
  try {
    url = manifestUrl ? new URL(manifestUrl, document.baseURI).href : new URL('../assets/audio/music/manifest.json', import.meta.url).href;
  } catch { return Promise.resolve(0); }
  if (M.loading && M.url === url) return M.loading;
  M.url = url;
  const job = M.loading = (async () => {
    try {
      if (typeof fetch !== 'function') return 0;
      const res = await fetch(url);
      if (!res.ok) return 0;
      const man = await res.json();
      const list = man && Array.isArray(man.tracks) ? man.tracks : [];
      const base = new URL(man.base || './', url);
      const tracks = [];
      for (const it of list) {
        if (!it) continue;
        const files = musicFiles(Array.isArray(it.files) ? it.files : (it.file ? [it.file] : []));
        if (!files.length) continue;
        const title = it.title && typeof it.title === 'object' ? it.title : { ko: String(it.title || it.id || ''), en: String(it.title || it.id || '') };
        const fix = typeof it.lufs === 'number' && isFinite(it.lufs) ? dbGain(MUSIC_REF_LUFS - it.lufs) : 1;
        tracks.push({
          id: String(it.id != null ? it.id : files[0]), title, mood: it.mood || '',
          urls: files.map((f) => new URL(f, base).href), tryIdx: 0, bad: false,
          duration: num(it.duration, 0), loop: it.loop, gain: clamp(num(it.gain, 1) * fix, 0, 4),
          themes: Array.isArray(it.themes) ? it.themes.map(String) : [], first: Array.isArray(it.first) ? it.first.map(String) : [],
        });
      }
      if (M.loading !== job) return 0;              // 그사이 다른 매니페스트를 불렀다
      musicHalt();
      M.tracks = tracks; M.order = []; M.pos = -1; M.pending = null;
      musicSync();
      musicWarm();                                  // 첫 곡을 입력 전에 미리 버퍼링해 둔다
      return tracks.length;
    } catch { return 0; }
  })();
  return job;
}

/** 한 곡을 몇 번 틀고 넘어갈까: loop 가 숫자면 그 횟수, true 면 짧은 곡(100초 미만)은 2회·200초 미만은 1~2회, 그 밖은 1회 */
function musicPlays(tr) {
  if (typeof tr.loop === 'number') return clamp(Math.round(tr.loop), 1, 3);
  if (tr.loop !== true || !(tr.duration > 0)) return 1;
  return tr.duration < 100 ? 2 : tr.duration < 200 ? (Math.random() < 0.5 ? 2 : 1) : 1;
}

function musicCycle(avoid) {
  const n = M.tracks.length, o = [];
  for (let i = 0; i < n; i++) o.push(i);
  if (M.shuffle) {
    for (let i = n - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)), x = o[i]; o[i] = o[j]; o[j] = x; }
    if (n > 1 && o[0] === avoid) { const j = 1 + Math.floor(Math.random() * (n - 1)); o[0] = o[j]; o[j] = avoid; }   // 바퀴가 바뀔 때 같은 곡이 연달아 나오지 않게
  }
  // 첫 바퀴만: 홈 배경 테마에 맞는 곡을 앞에 (사용자 지시 2026-12-02 "동양풍 배경일 때는 동양 음악부터, 서양풍일 때는 클래식한 느낌부터 — 풀벌레, 기타, 피아노")
  // 배경은 index.html 이 정해 window.__homeBg.theme('joseon' = 동양, 그 밖 = 서양)으로 알려 준다. 섞인 순서는 그대로 두고 앞쪽만 테마 곡으로
  if (!M.themed) {
    M.themed = true;
    let theme = 'base'; try { theme = (window.__homeBg && window.__homeBg.theme) || 'base'; } catch { /* 무시 */ }
    // 2026-12-03 사용자 지시: 배경마다 첫 곡을 정하고(매니페스트 first), 그 배경 곡(themes)을 먼저, 그 뒤는 무작위.
    // 매니페스트에 themes 가 없는 옛 형식이면 예전처럼 mood 로 가른다
    const EAST = /^(east-|bowls)/, WEST = /^(piano|guitar|cello|nature)/, JUNGLE = /^nature/;
    const want = theme === 'joseon' ? EAST : theme === 'jungle' ? JUNGLE : WEST;
    const tagged = M.tracks.some((t) => t && t.themes && t.themes.length);
    const inTheme = (t) => !!t && (tagged ? t.themes.includes(theme) : want.test(t.mood || ''));
    const fit = o.filter((i) => inTheme(M.tracks[i]));
    const fi = fit.findIndex((i) => M.tracks[i].first && M.tracks[i].first.includes(theme));
    if (fi > 0) fit.unshift(fit.splice(fi, 1)[0]);
    if (fit.length) { const rest = o.filter((i) => !fit.includes(i)); o.length = 0; o.push(...fit, ...rest); }
  }
  M.order = o;
}
/** 재생 순서에서 다음(dir=1)·이전(dir=−1) 곡. 셔플은 모든 곡이 한 번씩 나온 뒤에야 다시 섞는다. 틀 수 있는 곡이 없으면 null */
function musicPick(dir) {
  const n = M.tracks.length;
  for (let guard = 0; guard < n; guard++) {
    if (M.order.length !== n) { musicCycle(-1); M.pos = dir > 0 ? -1 : 0; }
    M.pos += dir;
    if (M.pos >= n) { musicCycle(M.order[n - 1]); M.pos = 0; }
    if (M.pos < 0) M.pos = n - 1;
    const tr = M.tracks[M.order[M.pos]];
    if (tr && !tr.bad) return tr;
  }
  return null;
}

/** 페이드: 등전력 곡선(올릴 때 sin, 내릴 때 cos). 진행 중이던 페이드는 지금 값에서 이어받는다. */
function deckLevel(d) {
  const f = d.f; if (!f) return 0;
  const x = f.dur > 0 ? clamp01((ctx.currentTime - f.t0) / f.dur) : 1, a = x * Math.PI / 2;
  return f.to > f.from ? f.from + (f.to - f.from) * Math.sin(a) : f.to + (f.from - f.to) * Math.cos(a);
}
function deckFade(d, to, dur) {
  const t = ctx.currentTime, from = deckLevel(d), p = d.g.gain;
  d.f = { from, to, t0: t, dur };
  try { p.cancelScheduledValues(t); } catch { /* 무시 */ }
  if (!(dur > 0.02) || Math.abs(to - from) < 1e-4) { p.setValueAtTime(to, t); d.f = { from: to, to, t0: t, dur: 0 }; return; }
  const N = 64, c = new Float32Array(N);
  for (let i = 0; i < N; i++) { const a = (i / (N - 1)) * Math.PI / 2; c[i] = to > from ? from + (to - from) * Math.sin(a) : to + (from - to) * Math.cos(a); }
  try { p.setValueCurveAtTime(c, t, dur); }
  catch { try { p.setValueAtTime(from, t); p.linearRampToValueAtTime(to, t + dur); } catch { p.value = to; } }
}

function musicSilentUrl() {
  if (M.silent == null) {
    try {
      const n = 400, b = new DataView(new ArrayBuffer(44 + n)), w = (o, s) => { for (let i = 0; i < s.length; i++) b.setUint8(o + i, s.charCodeAt(i)); };
      w(0, 'RIFF'); b.setUint32(4, 36 + n, true); w(8, 'WAVEfmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
      b.setUint32(24, 8000, true); b.setUint32(28, 8000, true); b.setUint16(32, 1, true); b.setUint16(34, 8, true); w(36, 'data'); b.setUint32(40, n, true);
      for (let i = 0; i < n; i++) b.setUint8(44 + i, 128);
      M.silent = URL.createObjectURL(new Blob([b.buffer], { type: 'audio/wav' }));
    } catch { M.silent = ''; }
  }
  return M.silent;
}
/** iOS: <audio> 는 사용자 입력 안에서 한 번 재생해 봐야 나중에 스크립트로 틀 수 있다 → 쉬는 덱을 무음 파일로 풀어 둔다 (입력 처리 중에 불린다) */
function musicPrime() {
  if (!M.decks) return;
  for (const d of M.decks) {
    if (d.blocked && d.track && d.state === 'playing') { d.blocked = false; deckStartEl(d); continue; }
    if (d.primed || d.priming || d.track || d.pre) continue;   // d.pre: 첫 곡을 미리 받아 둔 덱 — 무음으로 덮어쓰면 다시 받아야 한다
    const s = musicSilentUrl(); if (!s) continue;
    d.priming = true;
    try {
      d.el.src = s;
      const p = d.el.play();
      const done = (ok) => { d.priming = false; if (ok) d.primed = true; if (!d.track) deckUnload(d); };
      if (p && p.then) p.then(() => done(true), () => done(false)); else done(true);
    } catch { d.priming = false; }
  }
}

function deckUnload(d) {
  try { d.el.pause(); d.el.removeAttribute('src'); d.el.load(); } catch { /* 무시 */ }
}
function deckStop(d) {
  d.state = 'idle'; d.track = null; d.blocked = false;
  d.f = null;
  try { d.g.gain.cancelScheduledValues(ctx.currentTime); d.g.gain.setValueAtTime(0, ctx.currentTime); } catch { /* 무시 */ }
  deckUnload(d);
}
function deckLoad(d, tr) {
  d.track = tr; d.state = 'loaded'; d.blocked = false; d.priming = false;
  d.f = null;
  try { d.g.gain.cancelScheduledValues(ctx.currentTime); d.g.gain.setValueAtTime(0, ctx.currentTime); } catch { /* 무시 */ }
  d.trim.gain.value = tr.gain;
  const url = tr.urls[tr.tryIdx], warm = d.pre === tr && d.el.src === url;
  d.pre = null;
  if (warm) return;                                 // 입력 전에 미리 받아 둔 첫 곡 — 다시 load() 하면 버퍼를 버린다
  M.requested.push(url); if (M.requested.length > 40) M.requested.shift();
  try { d.el.preload = 'auto'; d.el.src = url; d.el.load(); } catch { /* 무시 */ }
}
function deckStartEl(d) {
  try {
    const p = d.el.play();
    if (p && p.then) p.then(() => { d.primed = true; }, (e) => { if (e && e.name === 'NotAllowedError') d.blocked = true; });   // 막히면 다음 입력 때 다시 (musicPrime)
  } catch { /* 무시 */ }
}
function deckPlay(d, fade) {
  d.state = 'playing';
  deckStartEl(d);
  deckFade(d, 1, fade);
}
function deckError(d) {
  const tr = d.track;
  if (!tr) return;                                  // 비우는 중·무음 풀기 중의 오류
  if (tr.tryIdx + 1 < tr.urls.length) {             // 다른 형식(m4a)으로 한 번 더
    tr.tryIdx++;
    const was = d.state, lvl = deckLevel(d);
    deckLoad(d, tr);
    if (was === 'playing') { d.state = 'playing'; deckStartEl(d); deckFade(d, 1, lvl > 0.5 ? 0.5 : MUSIC_SKIP_XF); }
    return;
  }
  tr.bad = true;
  if (M.queued && M.queued.deck === d) { deckStop(d); M.queued = null; return; }   // 다음 곡이 고장 → 다음 틱에서 다시 고른다
  if (d === M.cur) {                                // 지금 곡이 고장 → 바로 다음 곡으로
    deckStop(d); M.cur = null;
    if (M.queued) { deckStop(M.queued.deck); M.queued = null; }
    musicSync();
  } else deckStop(d);
}
function deckEnded(d) {
  if (d !== M.cur) { if (d.track && d.state === 'fading') deckStop(d); return; }
  if (d.state === 'playing') musicCross(0.3);       // 길이를 몰라 교차 페이드를 못 한 경우: 바로 다음 곡
}

function musicGraph() {
  if (M.decks) return true;
  if (!ctx || !G || OFF.on || typeof Audio === 'undefined' || !ctx.createMediaElementSource) return false;
  M.bus = gainNode(MUSIC_LEVEL * dbGain(MUSIC_CTX_DB[M.context] || 0));
  M.loopDuck = gainNode(1);
  chain(M.bus, M.loopDuck, G.music);
  const decks = [];
  for (let i = 0; i < 2; i++) {
    const pre = i === 0 && M.pre && !M.pre.track.bad && !M.pre.el.error ? M.pre : null;   // 0번 덱은 미리 받아 둔 첫 곡 요소를 그대로 쓴다
    const el = pre ? pre.el : new Audio();
    if (!pre) el.preload = 'none';
    el.loop = false;
    const d = { i, el, pre: pre ? pre.track : null, src: ctx.createMediaElementSource(el), trim: gainNode(1), g: gainNode(0), track: null, state: 'idle', plays: 0, f: null, fadeEnd: 0, primed: false, priming: false, blocked: false };
    chain(d.src, d.trim, d.g, M.bus);
    el.addEventListener('error', () => { try { deckError(d); } catch { /* 무시 */ } });
    el.addEventListener('ended', () => { try { deckEnded(d); } catch { /* 무시 */ } });
    decks.push(d);
  }
  M.decks = decks;
  return true;
}

/** 첫 곡 미리 받기 (2026-12-02, 진입 지연 수정): 매니페스트를 읽자마자, 입력 전에 첫 곡을 정해(M.pending) <audio preload=auto> 로
 *  버퍼링을 시작해 둔다. 재생(play)은 여전히 첫 입력 뒤에만 — 자동재생 정책은 그대로 지킨다. 음악을 꺼 두었으면 받지 않는다. */
function musicWarm() {
  if (M.pre || M.decks || !M.enabled || !M.tracks.length || OFF.on || typeof Audio === 'undefined') return;
  const tr = (M.pending && !M.pending.bad && M.pending) || musicPick(1);
  if (!tr) return;
  M.pending = tr;
  try {
    const el = new Audio();
    el.preload = 'auto'; el.src = tr.urls[tr.tryIdx];
    M.requested.push(el.src);
    el.load();
    M.pre = { el, track: tr };
  } catch { /* 무시 */ }
}

/** 다음에 틀 것을 정해 쉬는 덱에 미리 불러 둔다 (같은 곡 반복이면 같은 파일 — 브라우저 캐시에서 온다) */
function musicQueue(force) {
  const d = M.cur;
  if (M.queued || !d) return M.queued;
  const other = M.decks[1 - d.i];
  if (other.state === 'fading' && !force) return null;   // 앞 곡이 아직 잦아드는 중이면 기다린다
  let tr, plays, repeat = false;
  if (d.plays > 1 && !d.track.bad) { tr = d.track; plays = d.plays - 1; repeat = true; }
  else { tr = musicPick(1); if (!tr) return null; plays = musicPlays(tr); }
  if (other.state !== 'idle') deckStop(other);
  deckLoad(other, tr);
  M.queued = { deck: other, track: tr, plays, repeat };
  return M.queued;
}
/** 지금 곡을 내리고 예약된 곡을 올린다 */
function musicCross(xf) {
  const q = musicQueue(true), old = M.cur;
  if (!q) { if (old) { deckStop(old); M.cur = null; } musicEmit(); return; }   // 틀 곡이 하나도 없다
  M.queued = null;
  if (old) { old.state = 'fading'; old.fadeEnd = ctx.currentTime + xf + 0.15; deckFade(old, 0, xf); }
  q.deck.plays = q.plays;
  M.cur = q.deck;
  deckPlay(q.deck, xf);
  musicEmit();
}

function musicTick() {
  if (!ctx || OFF.on || !M.decks) return;
  const now = ctx.currentTime;
  M.loopDuck.gain.setTargetAtTime(LP.active ? dbGain(MUSIC_LOOP_DB) : 1, now, LP.active ? 0.25 : 0.7);
  for (const d of M.decks) if (d.state === 'fading' && now >= d.fadeEnd) deckStop(d);
  const d = M.cur;
  if (!d || d.state !== 'playing') return;
  const dur = d.el.duration;
  if (!(dur > 0) || !isFinite(dur)) return;
  const left = dur - d.el.currentTime, xf = Math.min(MUSIC_XF, dur / 4);
  if (left <= MUSIC_PRELOAD + xf) musicQueue();
  if (left <= xf + 0.15) musicCross(xf);
}

function musicShould() {
  return M.want && M.enabled && !M.userPaused && !S.muted && M.tracks.length > 0 && usable() && !OFF.on
    && !(typeof document !== 'undefined' && document.hidden);
}
/** 모든 재생을 즉시 끊는다 (매니페스트 교체용) */
function musicHalt() {
  if (M.decks) for (const d of M.decks) deckStop(d);
  M.cur = null; M.queued = null;
  if (M.timer) { clearInterval(M.timer); M.timer = null; }
}
/** 원하는 상태(켜짐·장면·음소거·탭 가림)와 실제 재생을 맞춘다. 아무 때나 여러 번 불러도 된다. */
function musicSync() {
  if (OFF.on || !ctx || !G || ctx.state === 'closed') { musicEmit(); return; }
  if (!musicGraph()) { musicEmit(); return; }
  const now = ctx.currentTime;
  M.bus.gain.setTargetAtTime(MUSIC_LEVEL * dbGain(MUSIC_CTX_DB[M.context] || 0), now, 0.5);   // 장면 전환은 약 1.5초에 걸쳐
  if (musicShould()) {
    if (!M.cur) {
      const tr = (M.pending && !M.pending.bad && M.pending) || musicPick(1);
      M.pending = null;
      if (tr) {
        const d = M.decks[0].state === 'idle' ? M.decks[0] : M.decks[1];
        if (d.state !== 'idle') deckStop(d);
        deckLoad(d, tr); d.plays = musicPlays(tr);
        M.cur = d;
        deckPlay(d, MUSIC_FADE_IN);
      }
    } else if (M.cur.state === 'paused') {
      M.cur.state = 'playing';
      deckStartEl(M.cur);
      deckFade(M.cur, 1, MUSIC_RESUME);
    }
    if (M.cur && !M.timer) M.timer = setInterval(() => { try { musicTick(); } catch { /* 무시 */ } }, 250);
  } else {
    const quick = typeof document !== 'undefined' && document.hidden;
    for (const d of M.decks) {
      if (d.state === 'fading' || (d.state === 'loaded' && !(M.queued && M.queued.deck === d))) { deckStop(d); continue; }
      if (d.state !== 'playing') continue;
      d.state = 'paused';
      if (quick || S.muted) { deckFade(d, 0, 0); try { d.el.pause(); } catch { /* 무시 */ } }
      else { deckFade(d, 0, MUSIC_PAUSE); setTimeout(() => { if (d.state === 'paused') { try { d.el.pause(); } catch { /* 무시 */ } } }, MUSIC_PAUSE * 1000 + 60); }
    }
    if (M.timer) { clearInterval(M.timer); M.timer = null; }
  }
  musicEmit();
}

function musicCurrent() {
  const tr = (M.cur && M.cur.track) || M.pending;
  if (!tr) return null;
  return { id: tr.id, title: tr.title, mood: tr.mood, index: M.pos + 1, count: M.tracks.length, playing: !!(M.cur && M.cur.state === 'playing'), enabled: M.enabled };
}
function musicEmit() {
  const c = musicCurrent(), key = c ? c.id + '|' + c.playing + '|' + c.enabled : 'none|' + M.enabled;
  if (key === M.key) return;
  M.key = key;
  for (const fn of M.subs) { try { fn(c); } catch { /* 구독자 오류는 무시 */ } }
}
/** next()/prev(): 재생 중이면 짧은 교차 페이드로, 멈춰 있으면 다음에 틀 곡만 바꾼다 */
function musicJump(dir) {
  if (!M.tracks.length) return;
  if (M.queued) {                                   // 미리 불러 둔 다음 곡은 버리고 순서를 되돌린다
    if (!M.queued.repeat) M.pos -= 1;
    deckStop(M.queued.deck); M.queued = null;
  }
  const tr = musicPick(dir);
  if (!tr) return;
  if (M.cur && M.cur.state === 'playing' && ctx && M.decks) {
    const other = M.decks[1 - M.cur.i];
    if (other.state !== 'idle') deckStop(other);
    deckLoad(other, tr);
    M.queued = { deck: other, track: tr, plays: musicPlays(tr), repeat: false };
    musicCross(MUSIC_SKIP_XF);
  } else {
    if (M.cur) { deckStop(M.cur); M.cur = null; }
    M.pending = tr;
    musicSync();
  }
}

const music = {
  /** 매니페스트 읽기 → 곡 수(Promise). 파일이 없거나 틀리면 0. */
  load: (manifestUrl) => { try { return musicLoad(manifestUrl); } catch { return Promise.resolve(0); } },
  /** 재생 요청. unlock() 전이면 기억만 해 두고 unlock 뒤에 시작한다. 이미 재생 중이면 장면(context)만 바꾼다. */
  play: safe((o) => {
    const p = o || {};
    if (typeof p.shuffle === 'boolean' && p.shuffle !== M.shuffle) { M.shuffle = p.shuffle; if (!M.cur) { M.order = []; M.pos = -1; } }
    if (p.context === 'home' || p.context === 'dig') M.context = p.context;
    M.want = true; M.userPaused = false;
    if (!M.loading) musicLoad();
    musicSync();
  }),
  pause: safe(() => { M.userPaused = true; musicSync(); }),
  next: safe(() => musicJump(1)),
  prev: safe(() => musicJump(-1)),
  /** 장면만 바꾼다: 'home' | 'dig' (dig 는 MUSIC_CTX_DB.dig 만큼 더 작게) */
  setContext: safe((c) => { if (c === 'home' || c === 'dig') { M.context = c; musicSync(); } }),
  /** 음악만 켜고 끈다 (효과음과 별개). localStorage 'relic.music' 에 저장. */
  setEnabled: safe((on) => {
    M.enabled = !!on;
    try { if (typeof localStorage !== 'undefined') localStorage.setItem(LS_MUSIC, M.enabled ? '1' : '0'); } catch { /* 무시 */ }
    musicSync();
  }),
  isEnabled: () => M.enabled,
  /** 지금 곡 {id, title:{ko,en}, mood, index, count, playing, enabled} 또는 null */
  current: () => { try { return musicCurrent(); } catch { return null; } },
  /** 곡이 바뀌거나 재생·켜짐 상태가 바뀌면 fn(current()) 을 부른다. 구독 해제 함수를 돌려준다. */
  onChange: (fn) => { if (typeof fn !== 'function') return () => {}; M.subs.add(fn); return () => M.subs.delete(fn); },
  /** 계측·QA용: 덱 상태와 게인 값 */
  debug: () => ({
    level: MUSIC_LEVEL, context: M.context, want: M.want, enabled: M.enabled, userPaused: M.userPaused, shuffle: M.shuffle,
    tracks: M.tracks.map((t) => t.id + (t.bad ? '(bad)' : '')), order: M.order.map((i) => M.tracks[i] && M.tracks[i].id), pos: M.pos,
    queued: M.queued ? M.queued.track.id + (M.queued.repeat ? '(repeat)' : '') : null, requested: M.requested.slice(),
    bus: M.bus ? M.bus.gain.value : null, loopDuck: M.loopDuck ? M.loopDuck.gain.value : null,
    musicVol: G ? G.music.gain.value : null, duck: G ? G.duck.gain.value : null,
    decks: M.decks ? M.decks.map((d) => ({
      state: d.state, id: d.track ? d.track.id : null, plays: d.plays, fade: +deckLevel(d).toFixed(4), gain: +d.g.gain.value.toFixed(4), trim: d.trim.gain.value,
      t: +d.el.currentTime.toFixed(2), dur: isFinite(d.el.duration) ? +d.el.duration.toFixed(2) : null, paused: d.el.paused, ready: d.el.readyState,
      file: (d.el.currentSrc || '').split('/').pop(), primed: d.primed, blocked: d.blocked,
    })) : null,
  }),
};

// ───────────────────────── 계측 (OfflineAudioContext) ─────────────────────────
/** 계측 전용: 같은 합성 코드를 OfflineAudioContext 에서 돌려 AudioBuffer(스테레오, 마스터 출력)를 돌려준다.
 *  steps = [[초, () => audio.strike(...)], ...]. 시각마다 렌더를 잠깐 멈추고(suspend) 호출한 뒤 이어 간다.
 *  녹음 샘플은 이미 디코딩된 것을 그대로 쓴다. 렌더하는 동안 들어오는 실시간 호출도 오프라인 쪽으로 가므로 게임 중에는 쓰지 않는다. */
async function renderOffline(seconds, steps, opts) {
  const OAC = typeof window !== 'undefined' ? (window.OfflineAudioContext || window.webkitOfflineAudioContext) : null;
  if (!OAC || OFF.on) return null;
  const sr = (opts && opts.sampleRate) || 48000;
  const save = {
    ctx, G, B, voices, textures, last: Object.assign({}, S.last), muted: S.muted, vol: Object.assign({}, S.vol),
    lp: { voices: LP.voices, active: LP.active, timer: LP.timer, p: Object.assign({}, LP.p), applied: Object.assign({}, LP.applied) },
    rl: RL.on,
  };
  RL.on = false;
  if (LP.timer) clearInterval(LP.timer);
  OFF.on = true;
  try {
    ctx = new OAC(2, Math.ceil(seconds * sr), sr);
    voices = 0; textures = {};
    LP.voices = {}; LP.active = null; LP.timer = null;
    LP.applied = { tool: '', mat: '', mode: '', react: '', eff: -1, wet: -1, speed: -1, at: -1 };
    for (const k of Object.keys(S.last)) S.last[k] = -1e9;
    S.muted = false; S.vol = { sfx: 1, music: 1 };
    buildBuffers(); buildGraph();
    const ambSave = { base: amb.base, vari: amb.vari, scene: amb.scene };
    if (opts && typeof opts.scene === 'string') { amb.base = null; amb.vari = null; amb.scene = opts.scene; ambApply(true); }
    save.amb = ambSave;
    const q = 128 / sr, at = new Map();
    for (const st of steps || []) {
      const key = Math.round(Math.max(0, num(st[0], 0)) / q);
      if (!at.has(key)) at.set(key, []);
      at.get(key).push(st[1]);
    }
    const runAll = (fns) => { for (const f of fns) { try { f(); } catch { /* 무시 */ } } };
    for (const [key, fns] of at) {
      if (key === 0) continue;
      ctx.suspend(key * q).then(() => { runAll(fns); return ctx.resume(); }).catch(() => {});
    }
    if (at.has(0)) runAll(at.get(0));
    return await ctx.startRendering();
  } finally {
    if (save.amb) {
      for (const v of [amb.base, amb.vari]) if (v && v !== save.amb.base && v !== save.amb.vari) { v.alive = false; if (v.timer) clearTimeout(v.timer); }
      amb.base = save.amb.base; amb.vari = save.amb.vari; amb.scene = save.amb.scene;
    }
    ctx = save.ctx; G = save.G; B = save.B; voices = save.voices; textures = save.textures;
    Object.assign(S.last, save.last); S.muted = save.muted; S.vol = save.vol;
    LP.voices = save.lp.voices; LP.active = save.lp.active; LP.p = save.lp.p; LP.applied = save.lp.applied; LP.timer = null;
    RL.on = save.rl && !!LP.voices.relic;
    OFF.on = false;
    if (save.lp.timer && (LP.active || RL.on)) LP.timer = setInterval(pump, 30);
  }
}

// ───────────────────────── 진입 소리: 손톱 탭핑 + "A… S… M… R~~" (2026-12-02) ─────────────────────────
// 파일: assets/audio/sfx/voice_intro.ogg | .m4a (탭핑이 파일 0.05초부터 바로 시작한다 — 앞 무음 없음).
// 지연 수정(사용자: "처음 진입 시 탭핑이랑 asmr 소리랑 배경음 1초 안에 바로 나오게"): 예전에는 첫 입력 뒤에야 받고 decode 해서
// 느린 연결에서 그만큼 늦었다. 이제 이 모듈이 불리자마자(입력 전) 받아서 OfflineAudioContext 로 decode 해 둔다
// (진짜 AudioContext 는 입력 전에 만들지 않는다 — 크롬 경고·자동재생 정책). 재생은 audio.intro() (시작 화면의 '발굴 시작하기') 에서만, 페이지당 1회.
// 음소거면 재생하지 않고, 버튼을 누른 뒤 받는 데 VOICE_MAX_WAIT 초보다 오래 걸리면 건너뛴다. 음성 동안 배경음악 버스를 조금 낮춘다.
const VOICE_LEVEL = 0.576;        // 0.72 × 0.8 (사용자 지시 2026-12-02 "볼륨 0.8로 줄여"). 은은하게 (파일이 −1 dBFS 안팎으로 정규화돼 있다고 보고, 효과음 버스에서 약 −7 dB)
const VOICE_MAX_WAIT = 4;         // 초
const VOICE_DUCK_DB = -4;         // 음성 동안 배경음악 감쇠. 2026-12-02 −9 → −4: −9 면 음성 7.8초 내내 음악이 거의 안 들려 '배경음이 늦게 나온다'가 됐다
const voiceIntro = { tried: false, buf: null, raw: null, job: null };
function decodeOn(c, data) {
  return new Promise((resolve) => {
    try {
      const p = c.decodeAudioData(data, (b) => resolve(b), () => resolve(null));
      if (p && p.then) p.then((b) => resolve(b), () => resolve(null));
    } catch { resolve(null); }
  });
}
/** 입력 전에 진입 소리를 받아 decode 해 둔다. 여러 번 불러도 한 번만. */
function voicePrefetch() {
  if (voiceIntro.job) return voiceIntro.job;
  if (typeof fetch !== 'function' || typeof document === 'undefined') return null;
  let url;
  try { url = new URL('../assets/audio/sfx/voice_intro.' + pickFormat(['ogg', 'm4a']), import.meta.url).href; } catch { return null; }
  const OAC = typeof window !== 'undefined' ? (window.OfflineAudioContext || window.webkitOfflineAudioContext) : null;
  voiceIntro.job = fetch(url, { priority: 'high' }).then((r) => (r.ok ? r.arrayBuffer() : null)).then((data) => {
    if (!data) return null;
    if (ctx) return decode(data);
    voiceIntro.raw = data.slice(0);                 // decode 가 원본을 떼어 가므로, 실패하면 진짜 컨텍스트로 다시 풀 사본
    if (!OAC) return null;
    let oc;
    try { oc = new OAC(2, 1, 48000); } catch { return null; }   // 대부분 기기의 출력 표본율. 다르면 재생 때 브라우저가 맞춰 준다
    return decodeOn(oc, data);
  }).then((b) => { if (b) { voiceIntro.buf = b; voiceIntro.raw = null; } return b; }).catch(() => null);
  return voiceIntro.job;
}
function playVoiceIntro() {
  if (voiceIntro.tried || OFF.on || !ctx || S.muted) return;
  voiceIntro.tried = true;
  const asked = nowMs();
  const go = (buf) => {
    if (!buf || !ctx || OFF.on || S.muted) return;
    const t = ctx.currentTime + 0.01, src = ctx.createBufferSource(), g = gainNode(0);
    src.buffer = buf;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(VOICE_LEVEL, t + 0.03);
    chain(src, g, G.sfx);
    src.onended = () => { try { g.disconnect(); } catch { /* 무시 */ } };
    src.start(t);
    duck(VOICE_DUCK_DB, 0.25, Math.max(0, buf.duration - 0.6), 1.8);   // 음성이 끝날 무렵부터 음악이 천천히 돌아온다
  };
  if (voiceIntro.buf) { go(voiceIntro.buf); return; }
  const job = voicePrefetch();
  if (!job) return;
  job.then((b) => b || (voiceIntro.raw ? decode(voiceIntro.raw) : null)).then((b) => {
    if (nowMs() - asked > VOICE_MAX_WAIT * 1000) return;   // 너무 늦었으면 이미 놀고 있을 때라 건너뛴다
    go(b);
  }).catch(() => {});
}
if (typeof window !== 'undefined') voicePrefetch();   // 모듈을 부르자마자 (입력 전) 받기 시작

// ───────────────────────── 공개 API ─────────────────────────
/** 어떤 경우에도 예외가 게임으로 새어 나가지 않게 감싼다 */
function safe(fn) {
  return function () { try { return fn.apply(null, arguments); } catch { return undefined; } };
}

export const audio = {
  // ── CONTRACTS 4절 ──
  /** 첫 사용자 입력에서 호출. AudioContext 를 만들고 깨운다. 여러 번 불러도 안전. */
  unlock: safe(() => {
    if (!AC) return;
    if (!ctx) {
      init();
      const s = ctx.createBufferSource();         // 구형 iOS: 입력 처리 중에 무음을 한 번 재생해야 풀린다
      s.buffer = ctx.createBuffer(1, 1, ctx.sampleRate); s.connect(ctx.destination); s.start(0);
    }
    if (ctx.state !== 'running') resume();
    musicSync();                                  // 음악 재생 요청이 먼저 와 있었으면 여기서 시작한다
    musicPrime();
  }),
  /** 진입 소리(손톱 탭핑 + "A… S… M… R~~") 1회. 시작 화면의 '발굴 시작하기' 입력 안에서 unlock() 바로 뒤에 부른다.
   *  페이지당 한 번만 나고, 이미 받아 decode 해 둔 버퍼로 바로 시작한다 (2026-12-02 추가 — CONTRACTS 4절 제안). */
  intro: safe(() => { if (ctx) playVoiceIntro(); }),
  /** 시작 화면 로딩바용 (CONTRACTS 5절): 진입 직후 바로 필요한 소리가 준비되면 끝나는 Promise 두 개 [진입 소리 decode, 첫 곡 재생 시작분].
   *  실패해도 reject 하지 않고 false 로 끝난다. 음악을 꺼 두었거나 곡이 없으면 바로 끝난다. */
  introAssets: () => {
    const voice = Promise.resolve(voicePrefetch()).then((b) => !!b, () => false);
    const music = musicLoad().then(() => new Promise((res) => {
      const pre = M.pre;
      if (!pre) { res(false); return; }
      const el = pre.el;
      if (el.readyState >= 3 || el.error) { res(true); return; }
      // canplay = 재생을 시작할 만큼 받음. suspend = 브라우저가 더 받지 않기로 함(모바일 사파리는 입력 전에는 미리 받지 않는다)
      for (const ev of ['canplay', 'error', 'suspend']) el.addEventListener(ev, () => res(true), { once: true });
    })).catch(() => false);
    return [voice, music];
  },

  setMuted: safe((v) => {
    S.muted = !!v;
    writeMuted(S.muted);
    if (!ctx) return;
    if (S.muted) stopLoops();
    G.master.gain.setTargetAtTime(S.muted ? 0 : 1, ctx.currentTime, 0.015);
    musicSync();                                  // 음소거 중에는 음악 스트림도 멈춘다
  }),
  isMuted: () => S.muted,
  /** 계측용(진입 소리 지연 측정): 음악만 지나는 버스(G.duck 출력)와 효과음 버스. 소리에는 영향 없음 */
  _taps: () => (G ? { music: G.duck, sfx: G.sfx } : null),

  setVolume: safe((v) => {
    if (!v) return;
    if (typeof v.sfx === 'number' && isFinite(v.sfx)) S.vol.sfx = clamp01(v.sfx);
    if (typeof v.music === 'number' && isFinite(v.music)) S.vol.music = clamp01(v.music);
    if (!ctx) return;
    G.sfx.gain.setTargetAtTime(S.vol.sfx, ctx.currentTime, 0.02);
    G.music.gain.setTargetAtTime(S.vol.music, ctx.currentTime, 0.02);
  }),

  /** 타격 1회. toolId 가 'blower' 면 퍼프 한 번 (엔진이 퍼프 박자를 직접 줄 때 쓴다). */
  strike: safe((toolId, matId, power, wet, info) => {
    if (!usable() || S.muted) return;
    const now = ctx.currentTime, pw = clamp01(num(power, 0.6));
    if (toolId === 'blower') {
      if (now - S.last.puff < 0.12) return;
      S.last.enginePuff = now;
      puff(now + 0.004, info && typeof info.col === 'string' && TUNE.mat[info.col] ? info.col : matId, 0.6 + 0.4 * pw, info);
      return;
    }
    if (now - S.last.strike < 0.03) return;       // 같은 순간의 중복 호출 방지
    S.last.strike = now;
    const inf = info && typeof info === 'object' ? info : null;
    // 2026-12-03 상태 세분화: info.col(효율 열 물성 — 자갈), info.pool(고인 물 0..1), info.depth(파인 깊이 0..1), info.floor(블록 바닥) 는 모두 선택 인자
    const wr = clamp01(num(wet, 0));
    if (inf && typeof inf.col === 'string' && TUNE.mat[inf.col]) matId = inf.col;
    if (STEEL_EDGE[toolId] && (matId === 'metal' || (inf && inf.relic === 'metal'))) steelTing(toolId, pw * (matId === 'metal' ? 1 : 0.6), wr);   // 쇠와 쇠: 짧은 '칭'
    if (toolId === 'dropper') { synthDrop(matId, pw, wr); return; }    // 스포이드 물방울 하나 (녹음 없음). 젖음 원래 값(고임 판단)을 쓴다
    const st = wetState(matId, wr, inf ? inf.pool : 0), w = st.w;      // w = 물성이 물을 먹는 만큼만 둔해지는 유효 젖음
    if (toolId === 'hand') { synthHand(matId, pw, w, st); return; }    // 손가락으로 떼어 내기·부러뜨리기 (녹음 없음)
    // 상성 정보 (선택). 없으면 예전과 똑같다
    const R = inf && typeof inf.react === 'string' ? inf.react : '';
    if (inf && typeof inf.relic === 'string' && inf.relic) {                // 드러난 유물을 쳤다: 덮개 물성 대신 유물 재질 소리
      if (pw >= 0.6) duck(-2, 0.03, 0.05, 0.5);
      synthRelicHit(toolId, inf.relic, typeof inf.kit === 'string' ? inf.kit : '', pw, wr * (RELIC_DULL[inf.relic] || 0.1), st);
      return;
    }
    if (inf && inf.floor) { synthFloor(toolId, matId, pw, w, st); return; }   // 블록 바닥 (엔진이 floor 를 넘길 때만. 안 넘기면 아래 튕김)
    if (inf && (R === 'bounce' || R === 'mark' || (typeof inf.eff === 'number' && inf.eff <= 0))) { synthBounce(toolId, matId, pw, w, st); return; }
    if (R === 'scratch') { synthScratchHit(toolId, matId, pw, w, st); return; }   // 긁힘(Z): 파지 못하고 자국만 — 표면 물성별 '끽'
    if (pw >= 0.6) duck(SOFT[toolId] ? -2 : -2.5, 0.03, 0.05, 0.5);   // 센 타격 순간 음악을 살짝 낮춘다 (부드럽게 다듬은 도구는 조금 덜)
    // 녹음이 있으면 재생하되, 세기·젖음에 따라 밝기를 바꾸고 항목의 layer 대로 합성 층을 겹친다
    const SF = SOFT[toolId] || NO_SOFT;
    // 나무 망치는 물성을 직접 친다 → '나무가 나무를 치는' 녹음 머리를 쓰지 않고 물성 반응이 머리가 된다 (2차: AI 청취에서 망치 소리가 물성과 무관하게 같은 '톡'으로 들림)
    const e = toolId === 'hammer' ? null : playSample('strike', toolId, matId, { gain: (0.35 + 0.65 * pw) * LEVEL.strike / 0.62 * SF.g * (SF.headK || 1), lp: Math.min((2500 + 14000 * pw) * (1 - 0.6 * w), wetCut(w), SF.cut ? SF.cut * rand(0.88, 1.12) * (pickRow(STRIKE_MAT, matId).cutK || 1) * Math.pow(0.42, w) : 20000) });
    if (R) reactLayer(toolId, matId, pw, w, R);
    if (e && !e.layer) return;
    synthStrike(toolId, matId, pw, w, Object.assign(e ? { noHead: true, crack: e.layer === 'mix' ? 0.45 : 1 } : {}, { react: R, st, depth: inf ? inf.depth : 0 }));
  }),

  /** 조각·가루가 떨어지는 소리 (amount 0..1) */
  crumble: safe((matId, amount, wet, info) => {
    if (!usable() || S.muted) return;
    const now = ctx.currentTime, am = clamp01(num(amount, 0.4));
    if (am <= 0.005 || now - S.last.crumble < 0.035) return;
    S.last.crumble = now;
    const st = wetState(matId, wet, info && typeof info === 'object' ? info.pool : 0), w = st.w, soak = st.kind !== 'film' ? st.k : 0;   // 2026-12-03: 물성별 젖음 (info.pool 은 선택)
    if (matId === 'metal' || matId === 'gravel') {
      if (matId === 'metal') synthMetalBits(am, w); else synthGravel(am, w);   // 얇은 금속 조각 (근거 없음) · 자갈 (녹음된 자갈 재활용)
      if (st.k > 0.1) filmTicks(now + 0.06 + rand(0, 0.08), 0.3 * LEVEL.crumble * (0.4 + 0.6 * am), st.k, group(rand(-0.2, 0.2), 0.8, false, 0, 4500));
      if (st.pool > 0.05) poolHit(now + 0.08 + rand(0, 0.08), 0.35 * LEVEL.crumble * (0.5 + 0.5 * am), st.pool, group(rand(-0.2, 0.2), 1.0, false, 0, 4500));
      return;
    }
    const dpt = clamp01(num(info && typeof info === 'object' ? info.depth : 0, 0));   // 파인 깊이(선택): 구멍 속 부스러기는 덜 흩어지고 어둡다
    const e = playSample('crumble', '*', matId, { gain: (0.2 + 0.8 * am) * LEVEL.crumble * Math.min(1 - 0.6 * w, 1 - 0.85 * soak) * (1 - 0.4 * dpt), dur: (0.25 + 0.8 * am) * (1 - 0.5 * w), t: now + 0.03 + rand(0, 0.02), lp: Math.min((3500 + 9000 * am) * (1 - 0.5 * w), wetCut(w)) * (1 - 0.5 * dpt) });
    if (e && !e.layer) return;
    synthCrumble(matId, am, w, e ? { noTex: true, st, depth: dpt } : { st, depth: dpt });
  }),

  /** 유물 일부가 처음 드러날 때의 작은 반짝임 */
  reveal: safe(() => {
    if (!usable() || S.muted) return;
    const now = ctx.currentTime;
    if (now - S.last.reveal < 0.3) return;
    S.last.reveal = now;
    if (playSample('reveal', '*', '*', {})) return;
    synthReveal();
  }),

  /** 발굴 완료 */
  complete: safe(() => {
    if (!usable() || S.muted) return;
    const now = ctx.currentTime;
    if (now - S.last.complete < 1.5) return;
    S.last.complete = now;
    if (playSample('complete', '*', '*', {})) { duck(-3, 0.1, 1.2, 1.5); return; }
    synthComplete();
  }),

  /** 떼어내기: 유물이 틀에서 '뚝' 떨어져 나옴 (CONTRACTS §4 선택 함수) */
  pry: safe((matId) => {
    if (!usable() || S.muted) return;
    const now = ctx.currentTime;
    if (now - (S.last.pry || -1) < 0.25) return;
    S.last.pry = now;
    synthPry(typeof matId === 'string' ? matId : 'plaster');
  }),
  /** 획득 (팝업이 열릴 때): 작은 방울 '딸랑~' (2026-12-02). variant = 'palm' 이면 예전 '손바닥에 올려놓는' 소리 (비교 듣기용) */
  acquire: safe((variant) => {
    if (!usable() || S.muted) return;
    const now = ctx.currentTime;
    if (now - (S.last.acquire || -1) < 0.4) return;
    S.last.acquire = now;
    if (variant === 'palm') { duck(-3, 0.12, 0.7, 1.2); synthAcquire(); return; }
    duck(-2.5, 0.08, 0.9, 1.0);                   // 방울이 울리는 동안 음악을 2.5 dB 낮춘다
    synthJingle();
  }),
  /** 금이 가는 경고 (level 1|2) */
  crack: safe((level) => {
    if (!usable() || S.muted) return;
    const now = ctx.currentTime;
    if (now - (S.last.crack || -1) < 0.15) return;
    S.last.crack = now;
    synthCrack(num(level, 1));
  }),
  /** 유물이 깨짐 (kind = 'ceramic'|'stone'|'metal'|'fossil'|'gem', 모르는 값은 stone) */
  shatter: safe((kind) => {
    if (!usable() || S.muted) return;
    const now = ctx.currentTime;
    if (now - (S.last.shatter || -1) < 0.5) return;
    S.last.shatter = now;
    synthShatter(typeof kind === 'string' ? kind : 'stone');
  }),

  /** 버튼 소리 (CONTRACTS 8절): 'hover'|'tap'|'select'|'open'|'close'|'back'|'confirm'|'toggle'|'locked'. 모르는 이름은 tap.
   *  빨리 이어 누르면 조금씩 작아지고(0.35초 안: 최저 0.62배), hover 는 간격 90 ms 미만·누른 직후는 버리고 연달아 스치면 더 작아진다. */
  ui: safe((name) => {
    if (!usable() || S.muted) return;
    const now = ctx.currentTime, key = typeof name === 'string' && UI[name] ? name : 'tap';
    if (key === 'hover') {
      const dh = now - S.last.hover;
      if (dh < UI_HOVER_GAP || now - S.last.ui < UI_HOVER_AFTER_CLICK) return;
      S.last.hover = now;
      const g = clamp(0.4 + 0.6 * (dh / 0.7), 0.4, 1);                    // 버튼 줄을 훑으면 0.4배까지 줄인다
      if (playSample('ui', 'hover', '*', { gain: LEVEL.ui * UI.hover.lvl * g })) return;
      synthUi('hover', g);
      return;
    }
    const dt = now - S.last.ui;
    if (dt < 0.02) return;                                                // 같은 순간의 중복 호출 방지
    S.last.ui = now;
    const g = clamp(0.62 + 0.38 * (dt / 0.35), 0.62, 1);
    if (playSample('ui', key, '*', { gain: LEVEL.ui * g })) return;
    synthUi(key, g);
  }),

  /** 지속음. kind=null 이면 정지. 매 프레임 불러도 된다. */
  setLoop: safe((kind, params) => setLoopImpl(kind, params)),

  /** 배경음악 재생 목록 (위 '배경음악 재생 목록' 절) */
  music,

  // ── 규격 밖의 덧붙임 (제안, docs/audio/sfx/matrix.md 참고) ──
  /** 매니페스트의 녹음 샘플을 불러와 합성 대신 쓰게 한다. 없으면 조용히 0. unlock 전에 불러도 된다. */
  loadSamples,
  /** 이미 디코딩한 AudioBuffer 를 직접 등록한다. */
  registerSample: safe((key, buffer, opts) => { if (key && buffer) addSample(String(key), buffer, opts); }),
  /** 음악부용: 같은 컨텍스트와 음악 볼륨 버스. unlock 전에는 null. */
  getContext: () => ctx,
  getMusicInput: () => (G ? G.music : null),
  /** 계측용: 최종 출력 직전 노드 (시청 페이지의 피크 미터가 쓴다). unlock 전에는 null. */
  getOutputNode: () => (G ? G.master : null),
  /** 장면(키트 ID 또는 'home')에 맞는 앰비언스로 바꾼다. 같은 값으로 다시 불러도 안전. 모르는 값이면 방 소리. */
  setScene: safe((id) => { amb.scene = typeof id === 'string' ? id : 'home'; ambApply(); }),
  /** 지금 깔린 앰비언스 이름 (없으면 null) */
  getAmbience: () => [amb.base && amb.base.name, amb.vari && amb.vari.name].filter(Boolean).join('+') || null,
  /** 시청 페이지용: 녹음 샘플을 끄고 켠다 (끄면 전부 합성) */
  setSamplesEnabled: safe((on) => { samplesOn = !!on; LP.applied.speed = -1; }),
  /** 시청 페이지용: 이 호출이 무엇으로 소리 나는가 — 'recorded' | 'layered' | 'synth' */
  describe: (event, tool, mat) => {
    const e = findSample(event, tool || '*', mat || '*');
    if (!e || !e.buffers.length) return 'synth';
    return e.layer || e.synth ? 'layered' : 'recorded';
  },
  /** 계측용: OfflineAudioContext 렌더 (docs/audio/sfx/measure.html). renderOffline(초, [[시각, 함수], ...]) → AudioBuffer */
  renderOffline,
  /** 계측·시청 페이지용: 실제 녹음 층(EXT) 파일을 미리 다 받는다 (게임은 쓸 때 받으므로 부르지 않아도 된다). 받은 개수(Promise) */
  /** 계측·시청 페이지용: 지연 로드 녹음 묶음을 전부 미리 받는다 (게임은 부르지 않는다) */
  preloadRec: () => { try { if (!ctx) return Promise.resolve(0); const names = [...new Set(Object.values(REC.pools).flat().map((it) => it.file))]; names.forEach(extBuffer); return Promise.all(names.map((n) => ext.loading[n] || null)).then(() => names.filter((n) => ext.bufs[n]).length); } catch { return Promise.resolve(0); } },
  preloadExt: () => { try { if (!ctx) return Promise.resolve(0); const names = [...new Set([...Object.values(EXT), EXT_DRY].flatMap((t) => Object.values(t).map((e) => e[0])).concat([WATER_GLASS, WATER_GLUG]))]; names.forEach(extBuffer); return Promise.all(names.map((n) => ext.loading[n] || null)).then(() => Object.keys(ext.bufs).length); } catch { return Promise.resolve(0); } },
  /** 등록된 샘플 키와 변주 개수 */
  getSampleKeys: () => [...samples.values()].map((e) => ({ key: e.key, count: e.buffers.length, layer: e.layer || (e.synth ? 'synth+' : null) })),
};

export default audio;
