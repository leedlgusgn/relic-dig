// 물성 정의. 높이 단위 hN: 1.0 = 월드 0.6. 격자 1칸 = 월드 2/384.
//
// hard     : 단단함 (0..1). 도구의 reach 보다 크면 그 도구로는 못 깎는다.
// chip     : 타격 시 떨어져 나가는 조각 크기 ('coarse'|'medium'|'fine'|null). null 이면 깨지지 않고 패인다.
// dust     : 깎일 때 생기는 고운 가루 양
// flow     : 흘러내리는 정도 (0 = 고체)
// talus    : 안식각. 이웃 칸과의 높이 차가 이보다 크면 흘러내린다 (hN/칸)
// wetSoft  : 완전히 젖었을 때 단단함 배수 (1 = 변화 없음)
// debris   : 파편 종류 ('chunk'|'shard'|'flake'|'clump'|'grain')
// colorA/B : 기본색 두 가지 (노이즈로 섞음, 선형 아님 — sRGB 0..1)
// grain    : 표면 무늬 주파수, bump: 미세 요철 세기, gloss: 광택
import { t } from './i18n.js';

export const MATERIALS = {
  sand: {
    id: 'sand', hard: 0.05, chip: null, dust: 0.12, flow: 1.0, talus: 0.0055, wetSoft: 1.6,
    debris: 'grain', colorA: [0.86, 0.75, 0.55], colorB: [0.74, 0.62, 0.43], grain: 260, bump: 0.55, gloss: 0.03,
  },
  soil: {
    id: 'soil', hard: 0.18, chip: 'fine', dust: 0.3, flow: 0.45, talus: 0.013, wetSoft: 0.6,
    debris: 'clump', colorA: [0.47, 0.36, 0.25], colorB: [0.36, 0.27, 0.18], grain: 150, bump: 0.8, gloss: 0.02,
  },
  clay: {
    id: 'clay', hard: 0.26, chip: null, dust: 0.0, flow: 0.12, talus: 0.03, wetSoft: 0.45,
    debris: 'clump', colorA: [0.40, 0.31, 0.25], colorB: [0.31, 0.24, 0.20], grain: 60, bump: 0.35, gloss: 0.22,
  },
  plaster: {
    id: 'plaster', hard: 0.45, chip: 'coarse', dust: 0.85, flow: 0, talus: 1, wetSoft: 0.55,
    debris: 'chunk', colorA: [0.80, 0.78, 0.74], colorB: [0.72, 0.70, 0.66], grain: 90, bump: 0.3, gloss: 0.03,
  },
  softplaster: {
    id: 'softplaster', hard: 0.3, chip: 'medium', dust: 1.0, flow: 0, talus: 1, wetSoft: 0.5,
    debris: 'chunk', colorA: [0.95, 0.94, 0.91], colorB: [0.88, 0.87, 0.84], grain: 110, bump: 0.25, gloss: 0.02,
  },
  paint: {
    id: 'paint', hard: 0.5, chip: 'medium', dust: 0.05, flow: 0, talus: 1, wetSoft: 1,
    debris: 'flake', colorA: [0.90, 0.72, 0.22], colorB: [0.78, 0.58, 0.14], grain: 40, bump: 0.08, gloss: 0.75,
  },
  sandstone: {
    id: 'sandstone', hard: 0.66, chip: 'medium', dust: 0.6, flow: 0, talus: 1, wetSoft: 0.9,
    debris: 'shard', colorA: [0.74, 0.62, 0.46], colorB: [0.63, 0.51, 0.37], grain: 200, bump: 0.6, gloss: 0.02,
  },
  stone: {
    id: 'stone', hard: 0.9, chip: 'fine', dust: 0.2, flow: 0, talus: 1, wetSoft: 1,
    debris: 'shard', colorA: [0.36, 0.36, 0.38], colorB: [0.26, 0.26, 0.28], grain: 70, bump: 0.5, gloss: 0.12,
  },
  metal: {
    // 얇은 금속판·도금 껍질 (goldbar 겉). 깨지지 않고 찌그러지거나 강철 끝에 찢겨 말려 올라간다. 가루 거의 없음
    id: 'metal', hard: 0.7, chip: 'fine', dust: 0.02, flow: 0, talus: 1, wetSoft: 1,
    debris: 'flake', colorA: [0.92, 0.74, 0.24], colorB: [0.78, 0.58, 0.14], grain: 36, bump: 0.06, gloss: 0.85,
  },
  rust: {
    id: 'rust', hard: 0.6, chip: 'fine', dust: 0.5, flow: 0, talus: 1, wetSoft: 0.8,
    debris: 'flake', colorA: [0.24, 0.52, 0.44], colorB: [0.42, 0.30, 0.18], grain: 120, bump: 0.7, gloss: 0.04,
  },
};

/** 예전 공식: 단단함·reach 로 효율을 정한다. 지금은 js/compat.js 상성표에 없는 도구·물성에만 쓰인다 */
export function effectiveness(tool, mat, wet) {
  wet = wet > 1 ? 1 : wet;   // 1 넘는 값은 고인 물(웅덩이) — 무르기는 1 과 같다
  const sp = tool.special && tool.special[mat.id];
  if (sp !== undefined) return sp * (1 + wet * (1 - mat.wetSoft) * 0.6);
  const hard = mat.hard * (1 - wet * (1 - mat.wetSoft));
  const e = (tool.reach - hard) / tool.reach;
  if (e <= 0) return 0;
  return Math.min(1.25, e * 1.5 + 0.1);
}

// 안내 문구에 쓰는 이름은 js/lang/*.js 사전의 mat.<id>
for (const m of Object.values(MATERIALS)) Object.defineProperty(m, 'label', { enumerable: false, get: () => t('mat.' + m.id) });
