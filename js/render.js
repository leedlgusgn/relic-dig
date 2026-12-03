// WebGL2 렌더러: 하이트필드를 조명·그림자와 함께 그린다.
import { N, relicAbsorbOf } from './kits.js';
import { absorbOf } from './compat.js';
import { t } from './i18n.js';

const VS = `#version 300 es
void main(){ vec2 p = vec2((gl_VertexID<<1)&2, gl_VertexID&2); gl_Position = vec4(p*2.0-1.0, 0.0, 1.0); }`;

const FS = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uState;   // H 물질높이, D 가루, W 젖음, G 손상
uniform sampler2D uStatic;  // A 유물높이, H0 초기높이, P 자갈, rnd
uniform sampler2D uArt;     // 유물 컬러 (premultiplied)
uniform sampler2D uCrack;   // 유물 금(균열) 세기 0..1
uniform sampler2D uTable;   // 바닥 그림 (작업대·매트, 탑다운)
uniform sampler2D uBlur;    // 블러한 표면 높이 max(H, A): 그림자·틈새 어둠·음영의 격자 계단을 없앤다
uniform float uTabTex;      // 1 = 바닥 그림 있음, 0 = 절차적 갈색 바닥
uniform vec4 uTabM;         // xy = 작업 면 중심(그림 uv), zw = 판 uv 1 당 그림 uv
uniform vec3 uLightTint;    // 키트별 주광 미세 조정 (기본 1,1,1)
uniform vec3 uBlockTint;    // 키트별 블록 색 미세 조정 (기본 1,1,1)
uniform float uSoft;        // 무른 물성(모래·흙·점토) 키트 정도 0..1: 파인 면을 더 둥글게 보이게 한다
uniform vec2 uRes; uniform vec3 uRect; uniform float uN; uniform float uDpr;
uniform vec3 uMatA[5]; uniform vec3 uMatB[5]; uniform vec3 uMatP[5];
uniform float uMatS[5];
uniform float uMatAbs[5];   // 물성별 물 흡수율 (0 = 금속·도색·암석: 젖어 어두워지지 않고 물막만 비친다)
uniform float uRelicAbs;    // 드러난 유물 표면의 흡수율 (도자기·금속·보석 0, 화석·뼈 약간)     // 물성별 무름 0..1: 파인 면 음영에 블러 높이를 얼마나 섞을지 (단단할수록 날 선 파단면)
uniform vec4 uLayerT; uniform vec4 uLayerM;
uniform vec3 uDust; uniform vec3 uTabA; uniform vec3 uTabB; uniform int uTabType;
uniform float uGlow; uniform float uTime;
uniform float uWaterVis;    // 비흡수 면 물막의 보이는 세기 (render.js WATER_VIS)
out vec4 outColor;

const vec3 L = vec3(-0.5345, -0.5831, 0.6122);   // 좌상단에서 오는 빛 (정규화됨)
const vec2 LD = vec2(-0.6757, -0.7372);          // 수평 방향
const float RISE = 3.5;                           // uv 1 이동당 광선이 올라가는 hN (클수록 그림자가 짧다)
// 2색 조명: 따뜻한 등불 주광 + 남보라 그늘. 그림자는 검정이 아니라 색을 곱한다
const vec3 KEY = vec3(1.09, 0.97, 0.80);
const vec3 AMB = vec3(0.95, 0.95, 1.04);
const vec3 SHADE = vec3(0.52, 0.45, 0.49);       // 바닥에 드리운 그림자 (바닥색에 곱한다)
const vec3 SHADE_B = vec3(0.72, 0.66, 0.62);     // 블록 자신의 그늘 (바닥 그림자보다 밝아야 윤곽이 보인다)
const float SKIRT = 0.055;                        // 블록 옆면 두께: 높이 1 hN 당 화면 아래로 보이는 길이 (uv)

float hash(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
float vn(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y); }
float fbm(vec2 p){ float s=0.0, a=0.5; for(int i=0;i<4;i++){ s+=a*vn(p); p=p*2.03+vec2(17.0,9.0); a*=0.5; } return s/0.9375; }
vec2 hash2(vec2 p){ p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3))); return fract(sin(p)*43758.5453); }
// 보로노이 경계까지의 거리 (F2-F1 근사): 0 에 가까울수록 금이 지나가는 선
float vedge(vec2 p){
  vec2 i = floor(p), f = fract(p); float d1 = 8.0, d2 = 8.0;
  for(int y=-1;y<=1;y++) for(int x=-1;x<=1;x++){
    vec2 g = vec2(float(x), float(y)); vec2 o = hash2(i + g); float d = length(g + o - f);
    if(d < d1){ d2 = d1; d1 = d; } else if(d < d2){ d2 = d; }
  }
  return d2 - d1;
}
float inside(vec2 uv){ vec2 s = step(vec2(0.0), uv)*step(uv, vec2(1.0)); return s.x*s.y; }
float surf(vec2 uv){ return inside(uv)*texture(uBlur, uv).r; }

vec3 wood(vec2 p, vec3 ca, vec3 cb){
  float g = fbm(vec2(p.x*0.005, p.y*0.05));
  float r = fbm(vec2(p.x*0.018 + g*5.0, p.y*0.7));
  vec3 c = mix(cb, ca, smoothstep(0.2, 0.8, g*0.55 + r*0.45));
  float plank = abs(fract(p.y/150.0) - 0.5);
  return c*(1.0 - smoothstep(0.487, 0.5, plank)*0.4);
}
// 왼쪽 위 등불: 바닥 그림 좌표 기준으로 왼쪽 위가 따뜻하고 밝고, 오른쪽 아래로 갈수록 차고 어둡다
vec3 lamp(vec2 tuv){
  float d = length((tuv - vec2(0.04, 0.03))*vec2(1.4, 1.0));
  return mix(vec3(1.15, 1.04, 0.88), vec3(0.80, 0.79, 0.93), smoothstep(0.1, 1.15, d));
}
// 바닥: 그림이 있으면 그림(빛이 이미 그려져 있다), 없으면 따뜻한 갈색 판자
vec3 floorColor(vec2 p, vec2 tuv, vec3 tex){
  if(uTabTex > 0.5){
    float o = max(max(-tuv.x, tuv.x-1.0), max(-tuv.y, tuv.y-1.0));
    return tex*(1.0 - 0.7*smoothstep(0.0, 0.45, o));   // 그림 바깥은 거울처럼 이어지며 어두워진다
  }
  return wood(p, vec3(0.50, 0.32, 0.18), vec3(0.35, 0.21, 0.11))*lamp(tuv);
}
vec3 tableColor(vec2 px, vec2 uv, vec2 tuv, vec3 tex){
  vec2 p = px/uDpr;
  vec3 c;
  if(uTabType == 3){
    float d = max(max(-uv.x, uv.x-1.0), max(-uv.y, uv.y-1.0));
    if(d <= 0.0){ c = wood(p.yx*1.2, uTabA, uTabB)*0.55; }
    else if(d < 0.065){
      float t = d/0.065;
      c = wood(p*1.4, uTabA, uTabB)*1.35*lamp(tuv);
      // 테두리 단면: 안쪽·바깥쪽 모서리가 살짝 어둡고, 빛 받는 쪽이 밝다
      vec2 nrm = vec2(0.0);
      if(-uv.x >= d - 1e-4) nrm = vec2(-1.0, 0.0); else if(uv.x-1.0 >= d - 1e-4) nrm = vec2(1.0, 0.0);
      else if(-uv.y >= d - 1e-4) nrm = vec2(0.0, -1.0); else nrm = vec2(0.0, 1.0);
      float edge = smoothstep(0.0, 0.2, t)*(1.0 - smoothstep(0.8, 1.0, t));
      float lit = dot(nrm, LD);
      c *= mix(0.72 + 0.25*sign(t-0.5)*lit, 1.0, edge);
    } else {
      c = floorColor(p, tuv, tex);
      c *= 1.0 - 0.5*exp(-(d-0.065)*38.0);
    }
  }
  else { c = floorColor(p, tuv, tex); }
  return c;
}

void main(){
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 uv = (px - uRect.xy)/uRect.z;
  vec2 tuv = uTabM.xy + (uv - 0.5)*uTabM.zw;
  vec3 tex = texture(uTable, tuv).rgb;
  vec2 vg = px/uRes - 0.5;
  // 판에서 먼 바닥: 그림자도 블록도 닿지 않으므로 바닥만 그리고 끝낸다 (넓은 화면에서 비용 절약)
  if(uv.x < -0.3 || uv.y < -0.3 || uv.x > 1.3 || uv.y > 1.3){
    outColor = vec4(tableColor(px, uv, tuv, tex)*(1.0 - 0.32*dot(vg, vg)), 1.0);
    return;
  }
  float ins = inside(uv);
  vec4 s = texture(uState, uv)*ins;
  vec4 k = texture(uStatic, uv)*ins;
  float H = s.r, D = s.g, Wr = s.b, G = s.a, A = k.r, H0 = k.g, P = k.b;
  // W 가 1 을 넘는 곳은 물이 고인 웅덩이 (field.js WMAX)
  float e0 = 1.0/uN;
  // 젖은 자국 경계: 칸 단위 계단이 보이지 않게 주변 다섯 점을 섞고, 표본 자리를 살짝 흔들어 물이 스며 번진 듯한 경계로
  {
    vec2 jw = (vec2(vn(uv*uN*0.55 + 3.1), vn(uv*uN*0.55 + 8.7)) - 0.5)*2.2*e0;
    vec2 q = uv + jw;
    // 물이 번진 가장자리가 옅어지게: 가까운 네 점 + 조금 먼 네 점 (가장자리 폭 약 3~4칸)
    float e2 = 2.2*e0;
    float w4 = texture(uState, q + vec2(e0, e0)).b + texture(uState, q + vec2(-e0, e0)).b + texture(uState, q + vec2(e0, -e0)).b + texture(uState, q + vec2(-e0, -e0)).b;
    float w8 = texture(uState, q + vec2(e2, 0.0)).b + texture(uState, q + vec2(-e2, 0.0)).b + texture(uState, q + vec2(0.0, e2)).b + texture(uState, q + vec2(0.0, -e2)).b;
    Wr = (texture(uState, q).b*2.0 + w4 + w8*0.75)/9.0*ins;
    // 가루(D)도 같은 방식: 바닥·블록 위 가루 띠의 칸 계단을 푼다 (QA D-14·D-22)
    float d4 = texture(uState, q + vec2(e0, e0)).g + texture(uState, q + vec2(-e0, e0)).g + texture(uState, q + vec2(e0, -e0)).g + texture(uState, q + vec2(-e0, -e0)).g;
    D = (texture(uState, q).g*2.0 + d4)/6.0*ins;
  }
  float W = min(Wr, 1.0);
  float pool = smoothstep(1.02, 1.3, Wr);
  vec2 wg = vec2(texture(uState, uv+vec2(e0,0)).b - texture(uState, uv-vec2(e0,0)).b,
                 texture(uState, uv+vec2(0,e0)).b - texture(uState, uv-vec2(0,e0)).b)*ins;
  float rim = clamp(length(wg)*3.0, 0.0, 1.0)*smoothstep(0.9, 1.15, Wr);
  float e = 1.0/uN;
  float hR = texture(uState, uv+vec2(e,0)).r, hL = texture(uState, uv-vec2(e,0)).r;
  float hD = texture(uState, uv+vec2(0,e)).r, hU = texture(uState, uv-vec2(0,e)).r;
  vec2 grad = vec2(hR - hL, hD - hU)*ins;
  float S0 = max(H, A);
  // 그림자·차폐는 블러한 높이끼리 비교한다 (받는 쪽만 날카로우면 구멍 바닥이 가짜로 어두워진다)
  float Sb = surf(uv);
  float eb = e*(1.0 + 1.2*uSoft);
  vec2 gradB = vec2(surf(uv+vec2(eb,0.0)) - surf(uv-vec2(eb,0.0)), surf(uv+vec2(0.0,eb)) - surf(uv-vec2(0.0,eb)))*(e/eb);
  float cover = H - A;

  // 물성 선택 (field.js matIdx 와 같은 규칙)
  int mi = 0;
  float nz = vn(uv*uN*0.3);
  if(uLayerT.z > 0.0 && H < uLayerT.z + (nz-0.5)*0.02) mi = int(uLayerM.z);
  if(uLayerT.w > 0.0 && P > uLayerT.w) mi = int(uLayerM.w);
  if(uLayerT.y > 0.0 && ((A > 0.004 && cover < uLayerT.y) || (A <= 0.004 && H < k.a))) mi = int(uLayerM.y);
  vec3 mA = uMatA[mi], mB = uMatB[mi], mP = uMatP[mi];
  float mS = uMatS[mi];
  float mAbs = uMatAbs[mi];
  // 껍질(skin)은 딱 잘라 고르지 않고 두께 경계에서 부드럽게 섞는다: 뚫린 구멍 가장자리의 격자 계단을 줄인다
  float skinF = 0.0, tear = 0.0, crackM = 0.0, lipSh = 0.0, metalSkin = 0.0;
  if(uLayerT.x > 0.0){
    int si = int(uLayerM.x);
    // 이웃 칸과 평균한 높이로 판정한다: 한 칸짜리 절벽의 네모난 윤곽이 둥글게 풀린다
    float Hs = (H*2.0 + hR + hL + hD + hU)/6.0;
    skinF = 1.0 - smoothstep(uLayerT.x*0.5, uLayerT.x*1.8, H0-Hs);
    if(uLayerT.y > 0.0 && mi == int(uLayerM.y)) skinF = 0.0;
    // 광택 있는 껍질(금속·도색)이 찢긴 자리: 깨진 단면이 하얀 석고 테로 보이지 않게, 찢긴 금박이 살짝 말려 올라간 얇은 금색 테 +
    // 그 바로 바깥(구멍 쪽)에 말린 테가 드리운 가는 그늘 (사용자 지시 2026-12-02)
    float glossy = step(0.5, uMatP[si].z);
    tear = smoothstep(0.18, 0.5, skinF)*(1.0 - smoothstep(0.62, 0.97, skinF))*glossy;
    lipSh = smoothstep(0.02, 0.12, skinF)*(1.0 - smoothstep(0.12, 0.26, skinF))*glossy;
    metalSkin = skinF*glossy;
    // 여러 번 찌그러져 얇아진 금속 껍질에는 금이 간다 (뚫리기 직전 단계)
    float thin = clamp((H0-Hs)/uLayerT.x, 0.0, 1.0);
    if(uMatP[si].z > 0.5 && thin > 0.3 && skinF > 0.3){
      float ve = vedge(uv*uN*0.085 + 3.0);
      crackM = (1.0 - smoothstep(0.0, 0.075, ve))*smoothstep(0.34, 0.6, thin)*skinF;
    }
    mA = mix(mA, uMatA[si], skinF); mB = mix(mB, uMatB[si], skinF); mP = mix(mP, uMatP[si], skinF);
    mS = mix(mS, uMatS[si], skinF);
    mAbs = mix(mAbs, uMatAbs[si], skinF);
  }
  // 물을 먹지 않는 면: 젖음은 어둡기·무름에 쓰지 않고, 표면 물막(반사)으로만 보인다
  float Wraw = W;
  float wFilm = Wraw*(1.0 - mAbs);
  // 물을 조금만 먹는 면(자갈 0.15): 흐르는 물막(가장자리 테·물결)으로 그리지 않고 젖은 돌처럼 조금 짙어지고 번들거리게만.
  // 웅덩이 속 자갈마다 물막 가장자리 테가 연회색 얼룩 + 칸 모양 무늬로 뜨던 것 (STATUS 4-3). 금속·도색·암석(0)·녹(0.3)은 그대로
  float partK = smoothstep(0.04, 0.12, mAbs)*(1.0 - smoothstep(0.22, 0.28, mAbs));
  W = Wraw*mix(mAbs, 0.55, partK);
  // 파단면 음영: 단단한 물성(석고·암석·금속)은 원래 높이의 기울기를 많이 써서 날 선 단면, 무른 물성·젖은 면은 블러 높이로 부드럽게
  float softK = clamp(max(mS, uSoft*0.5) + W*0.45, 0.0, 1.0);
  vec2 gradN = mix(grad, gradB, mix(0.28, 0.92, softK)*step(0.004, H - A + 0.004*step(A, 0.004)));
  // 박힌 자갈(pebble): 흙이 걷혀 드러나면 납작한 회색 얼룩이 아니라 둥글게 솟은 돌로 보이게, 자갈 마스크 P 로 작은 돔 모양 기울기를 더하고
  // 둘레 흙에는 돌 밑으로 파고든 가는 접촉 그늘 (사용자 지적 2026-12-02 "이상한 회색 표시")
  float pebRing = 0.0, pebDome = 0.0;
  if(uLayerT.w > 0.0){
    float th = uLayerT.w;
    float pR = texture(uStatic, uv + vec2(e, 0.0)).b, pL = texture(uStatic, uv - vec2(e, 0.0)).b;
    float pD = texture(uStatic, uv + vec2(0.0, e)).b, pU = texture(uStatic, uv - vec2(0.0, e)).b;
    vec4 pb = smoothstep(vec4(th - 0.012), vec4(th + 0.05), vec4(pR, pL, pD, pU))*0.022;
    float vis = 1.0 - skinF;   // 겉 껍질(모래 등)에 덮인 자갈은 그리지 않는다 (field.js matIdx 도 껍질이 자갈보다 먼저)
    pebDome = smoothstep(th - 0.012, th + 0.05, P)*vis;
    gradN += vec2(pb.x - pb.y, pb.z - pb.w)*ins*vis;
    pebRing = smoothstep(th - 0.035, th - 0.004, P)*(1.0 - smoothstep(th - 0.004, th + 0.01, P))*vis;
  }

  vec2 gp = uv*mP.x;
  float g1 = fbm(gp), g2 = vn(gp*3.7 + 11.0);
  // 미세 요철: 고운 알갱이 + 넓은 굴곡 + 작은 기포 구멍
  vec2 fp = uv*uN*1.7;
  float bx = (vn(fp + vec2(0.7, 0.0)) - vn(fp - vec2(0.7, 0.0)))*0.8 + (vn(gp*1.3 + vec2(0.9, 0.0)) - vn(gp*1.3 - vec2(0.9, 0.0)))*0.35;
  float by = (vn(fp + vec2(0.0, 0.7)) - vn(fp - vec2(0.0, 0.7)))*0.8 + (vn(gp*1.3 + vec2(0.0, 0.9)) - vn(gp*1.3 - vec2(0.0, 0.9)))*0.35;
  vec3 n = normalize(vec3(-gradN.x*uN*0.19 - bx*mP.y*0.6, -gradN.y*uN*0.19 - by*mP.y*0.6, 1.0));
  float pit = smoothstep(0.93, 0.99, vn(uv*uN*0.55 + 31.0))*mP.y;
  // 물이 고이면 표면 요철이 묻혀 평평해지고, 물결이 아주 약하게 남는다
  vec3 nWater = normalize(vec3(-grad.x*uN*0.04 + (vn(uv*uN*0.8 + 5.0) - 0.5)*0.06, -grad.y*uN*0.04 + (vn(uv*uN*0.8 + 9.0) - 0.5)*0.06, 1.0));
  n = normalize(mix(n, nWater, pool));

  vec3 base = mix(mB, mA, g1*0.7 + g2*0.3)*uBlockTint;
  base *= 1.0 - pit*0.35;
  base *= 1.0 - 0.32*pebRing;   // 자갈 둘레 접촉 그늘
  // 찢긴 금속 가장자리의 금색 테 (석고 색과 섞이지 않게 금속 색으로 덮고 조금 밝게) + 말린 테 아래 그늘
  base = mix(base, uMatA[int(uLayerM.x)]*1.12, tear*0.9);
  base *= 1.0 - 0.35*lipSh;
  base = mix(base, base*0.32, crackM*0.85);
  base *= 0.96 + 0.08*hash(floor(uv*uN*2.0));   // 알갱이 반짝임 (그림풍 바닥과 어울리게 약하게)
  base *= mix(1.0, 1.07, smoothstep(0.004, 0.05, H0-H)*(1.0 - W));   // 새로 드러난 마른 면은 조금 밝다
  // 깊이 = 어둠: 깊이 파인 곳일수록 어둡고 색이 진하다
  float dig = smoothstep(0.05, 0.5, H0-H);
  base *= 1.0 - 0.20*dig;
  base = mix(vec3(dot(base, vec3(0.3333))), base, 1.0 + 0.28*dig);
  // 젖으면 색이 짙어지고 번들거린다 (흙·진흙은 더 뚜렷하게)
  // 유물 위에 얇게 남은 막은 젖어도 덜 어둡다 (얇은 막은 비쳐 보인다)
  float thinF = smoothstep(0.002, 0.008, A)*(1.0 - smoothstep(0.004, 0.07, cover));   // A>0.004 로 딱 자르면 유물 윤곽에 격자 계단이 생긴다
  float Wv = W*(1.0 - 0.55*thinF*(1.0 - W));   // 마른 얇은 막만 덜 어둡게 (젖은 얇은 막은 반투명으로 처리: 아래 mAlpha)
  // 젖은 갈색: 마른 색보다 명도 약 30% 낮고 채도는 조금 높게 (예전 0.56 배는 먹물처럼 검게 보였다)
  // 모래·흙처럼 알갱이 사이 공기가 빛을 흩던 물성은 젖으면 더 많이 어두워진다
  base *= mix(1.0, mix(0.79, 0.66, smoothstep(0.6, 1.0, mS)), Wv);
  base = mix(vec3(dot(base, vec3(0.3333))), base, 1.0 + 0.18*Wv);
  // 젖은 채 갓 긁어 드러난 속살은 겉면 먼지막이 벗겨져 겉보다 조금 밝다
  base *= 1.0 + 0.05*Wv*smoothstep(0.004, 0.03, H0-H);
  float gloss = mP.z;
  float diff = max(dot(n, L), 0.0);
  vec3 Hh = normalize(L + vec3(0.0, 0.0, 1.0));
  float spec = pow(max(dot(n, Hh), 0.0), mix(18.0, 64.0, clamp(gloss, 0.0, 1.0)))*gloss;
  // 말려 올라간 금박 테는 빛 쪽을 향해 휘어 있어 가늘게 반짝인다 (빛 방향 성분이 있는 테만)
  spec += tear*(0.15 + 0.45*clamp(dot(normalize(vec3(-gradN*uN*0.19, 1.0)).xy, -LD)*2.0, 0.0, 1.0))*0.4;
  // 젖은 윤기: 넓은 덩어리 하이라이트가 아니라 미세 요철을 따라 잘게 끊기는 은은한 결
  float sheenN = 0.45 + 0.9*vn(uv*uN*2.3 + 17.0);
  spec += pow(max(dot(n, Hh), 0.0), 46.0)*Wv*0.13*sheenN;
  // 비흡수 면 위의 얇은 물막: 어두운 얼룩 대신 은은한 반사광 (흐르는 방향으로 움직이며 사라진다)
  spec += (pow(max(dot(n, Hh), 0.0), 60.0)*0.5 + 0.02)*wFilm*0.35*sheenN;
  // 웅덩이: 넓은 반사광 + 위쪽 조명이 비친 은은한 하늘색 + 가장자리(메니스커스) 반짝임
  float wSpec = pow(max(dot(n, Hh), 0.0), 9.0)*0.05 + pow(max(dot(n, Hh), 0.0), 40.0)*0.16*(0.4 + 0.8*vn(uv*uN*1.1 + 3.0));   // 물웅덩이 반사: 흰 번쩍임 대신 은은하게
  vec3 wRefl = vec3(0.80, 0.84, 0.88)*(0.02 + 0.03*fbm(uv*6.0 + 3.0));

  // 그림자: 빛 쪽으로 높이장을 따라가며 가려지는지 본다
  // 시작 거리를 픽셀마다 조금씩 흩어 놓아 샘플 간격이 계단 무늬로 보이지 않게 한다
  float jit = fract(52.9829189*fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float sh = 0.0, d = 0.004*(0.7 + 0.6*jit);
  for(int i=0;i<9;i++){
    float hq = surf(uv + LD*d);
    float ray = Sb + d*RISE;
    // 가까운 그림자는 진하고, 멀리 떨어진 그림자는 옅고 부드럽게 퍼진다
    sh = max(sh, (hq - ray)/(d*RISE*0.9 + 0.02)*(1.0 - 0.6*smoothstep(0.012, 0.11, d)));
    d *= 1.5;
  }
  float shK = clamp(sh, 0.0, 1.0)*(1.0 - 0.3*W);   // 젖은 면은 물막이 빛을 퍼뜨려 그늘이 덜 검다
  float shadow = 1.0 - shK*0.62;
  vec3 shadowC = mix(vec3(1.0), SHADE, shK);   // 색 있는 그림자 (바닥·블록·유물에 곱한다)
  vec3 key = KEY*uLightTint, lampC = lamp(tuv);
  // 틈새 차폐
  float ar = 2.5*e;
  // 오목한 곳만 어둡게 (평평한 비탈은 0, 볼록한 모서리는 살짝 밝게)
  float lap = (surf(uv+vec2(ar,0.0)) + surf(uv-vec2(ar,0.0)) + surf(uv+vec2(0.0,ar)) + surf(uv-vec2(0.0,ar)))*0.25 - Sb;
  float occ = 1.0 - clamp(lap*6.0, -0.10, 0.26);

  // 가루
  float dn = vn(uv*uN*0.9)*0.5 + vn(uv*uN*0.23)*0.5;
  // 고운 분말: 두껍게 쌓여도 불투명 상한을 낮게(솜·뭉게구름처럼 하얗게 뭉치지 않게), 미세 알갱이 디더로 가장자리가 흩어지고,
  // 오목한 바닥(틈·골)에 조금 더 고인다
  float speckD = vn(uv*uN*1.7 + 13.0)*0.6 + vn(uv*uN*4.3 + 5.0)*0.25 + hash(floor(uv*uN*3.1))*0.15;   // 거의 매끈한 노이즈 + 아주 약한 알갱이 (소금·후추 점박이 금지)
  float dustCov = 1.0 - exp(-D*2.6);
  float dustA = smoothstep(0.0, 1.0, dustCov*1.2 + (speckD - 0.5)*0.35) * (0.5 + 0.3*dn) * (0.8 + 0.5*clamp(lap*9.0, 0.0, 1.0));
  dustA = min(dustA, 0.62);
  // 가루도 판과 같은 빛 공식 (예전 식은 그늘 빛 비중이 커서 가루가 푸른 회색으로 떴다)
  vec3 dustC = uDust*(0.5*AMB + 0.74*max(dot(normalize(vec3(n.xy*0.4, 1.0)), L), 0.0)*key);
  // 젖은 먼지는 가라앉아 짙어지고 덜 뿌옇게 보인다
  // 젖은 가루는 물을 먹어 색이 죽고 거의 표면 색에 묻힌다
  dustC = mix(dustC, base*(0.46*AMB + 0.6*key), 0.6*W)*mix(1.0, 0.7, W);
  dustA *= 1.0 - 0.55*W;
  // 매끈한 금속 껍질 위의 석고 가루는 거의 붙지 않는다: 훨씬 옅게, 금빛이 비치게
  dustA *= 1.0 - 0.75*metalSkin;
  dustC = mix(dustC, dustC*mix(vec3(1.0), uMatA[int(uLayerM.x)]*1.25, 0.6), metalSkin);

  // 그늘 면 채움광: 빛을 등진 경사면은 바닥에서 올라오는 따뜻한 반사광을 받는다 (검게 죽지 않게, 광택 있는 금속은 더)
  float away = clamp(dot(n.xy, -LD), 0.0, 1.0);
  vec3 fill = vec3(1.0, 0.84, 0.64)*away*(0.26 + 0.30*clamp(mP.z, 0.0, 1.0));
  vec3 col = base*(0.46*AMB + 0.78*diff*key + fill) + spec*key;
  col = mix(col, dustC, dustA*0.8);
  col *= mix(vec3(1.0), SHADE_B, shK*0.85)*occ*lampC;
  // 어둠 하한: 젖음·깊이·틈새·그림자가 겹쳐도 홈 바닥이 새까맣게(페인트 줄처럼) 되지 않게, 그 물성의 마른 색 기준 일정 밝기는 남긴다
  vec3 flatLit = base*(0.46*AMB + 0.48*key)*lampC;   // 같은 색(젖음 포함)의 평평한 면 밝기
  col = max(col, flatLit*mix(0.55, 0.86, W));
  // ── 비흡수 면(금속·도색·암석) 위를 흐르는 물막: 렌즈처럼 아래 색이 살짝 진해 보이고, 물막 표면의 반사 띠와
  //    가장자리의 밝은 테, 흐르는 방향(내리막)으로 움직이는 잔물결 (판과 같은 빛). 세기는 uWaterVis 하나로
  float fv = smoothstep(0.008, 0.12, wFilm)*uWaterVis*(1.0 - smoothstep(0.3, 0.6, mAbs))*(1.0 - partK);   // 흡수하는 면(사암 등)·자갈에는 물막 테를 그리지 않는다
  if(fv > 0.001){
    vec2 down = -gradN; float dl = length(down); down = dl > 1e-5 ? down/dl : vec2(0.0, 1.0);
    vec2 q = uv*uN*0.85 - down*uTime*2.2;
    vec2 rp = vec2(vn(q + vec2(0.7, 0.0)) - vn(q - vec2(0.7, 0.0)), vn(q + vec2(0.0, 0.7)) - vn(q - vec2(0.0, 0.7)));
    vec3 nF = normalize(vec3(-gradN*uN*0.05 - wg*uN*0.025 + rp*0.35, 1.0));
    float sF = pow(max(dot(nF, Hh), 0.0), 38.0);
    float edgeW = clamp(length(wg)*2.5, 0.0, 1.0);
    col = mix(col, col*vec3(0.82, 0.79, 0.76), 0.75*fv);                    // 렌즈: 물 아래가 살짝 진하게
    col += key*sF*0.7*fv + vec3(0.92, 0.96, 1.0)*edgeW*0.3*fv;            // 반사 띠 + 가장자리 테
  }
  // 윤곽 분리: 오른쪽·아래가 크게 꺼지는 가장자리에 가는 밝은 테 (그림자와 한 덩어리로 보이지 않게)
  float drop = clamp((H - min(hR, hD))*5.0, 0.0, 1.0);
  col += (base*0.05 + vec3(0.01))*drop*lampC;

  // 블록 외곽: 낮은 높이값 하나로 자르면 격자 계단이 보인다 → 이웃 높이의 중간쯤에서도 함께 자른다
  float hmax = max(max(hR, hL), max(hD, hU));
  // 유물 위 덮개 경계: 반 칸 어긋난 네 점 평균(천막 필터)으로 이중선형 보간의 마름모·계단을 풀고, 잔물결 노이즈로 경계를 자연스럽게
  float Hq = (texture(uState, uv + vec2(0.5*e, 0.5*e)).r + texture(uState, uv + vec2(-0.5*e, 0.5*e)).r + texture(uState, uv + vec2(0.5*e, -0.5*e)).r + texture(uState, uv + vec2(-0.5*e, -0.5*e)).r)*0.25*ins;
  // 유물 위에 남은 젖은 흙: 높이 임계로 딱 잘라 방울 섬처럼 그리지 않고, 더 넓게 섞은 두께로 반투명한 얇은 막(스미어)으로 옅어지게
  float e15 = 1.6*e;
  float Hq2 = (texture(uState, uv + vec2(e15, 0.0)).r + texture(uState, uv - vec2(e15, 0.0)).r + texture(uState, uv + vec2(0.0, e15)).r + texture(uState, uv - vec2(0.0, e15)).r)*0.25*ins;
  float A2 = (texture(uStatic, uv + vec2(e15, 0.0)).r + texture(uStatic, uv - vec2(e15, 0.0)).r + texture(uStatic, uv + vec2(0.0, e15)).r + texture(uStatic, uv - vec2(0.0, e15)).r)*0.25*ins;
  float coverS = mix(mix(cover, Hq - A, 0.7), Hq2 - A2, 0.45*W) + (vn(uv*uN*1.9 + 41.0) - 0.5)*0.006;
  float smearN = 0.8 + 0.4*vn(vec2(uv.x*uN*0.35, uv.y*uN*1.4) + 7.0);   // 문질러진 막의 결 (얼룩덜룩하게)
  float aOn = clamp(mix(smoothstep(0.0, 0.03, coverS), smoothstep(0.0, 0.11, coverS)*smearN, W), 0.0, 1.0);
  // 바닥까지 거의 다 판 자리: 칸마다 남은 얇은 두께로 딱 자르면 바닥(천)과 석고가 소금·후추처럼 점박이로 보인다 → 이웃과 섞은 두께로 부드럽게
  float Hsm = mix(H, max(Hq2, 0.0), 0.6);
  float aOff = smoothstep(0.002, 0.022, Hsm)*mix(1.0, smoothstep(0.15, 0.55, Hsm/max(hmax, 1e-4)), smoothstep(0.05, 0.15, hmax));   // 높이 비율 자르기는 블록 외곽(높은 절벽)에서만
  // 블록 안쪽(처음 높이 H0 기준)은 아무리 깊이 파도 블록 물성(바닥 두께, field.js _buildFloor)으로 그린다: 구멍으로 테이블이 비치지 않게.
  // 블록 외곽선은 처음 모양 그대로 H0 로 자른다 (처음 화면은 H = H0 라 예전과 같다)
  {
    float g0R = texture(uStatic, uv + vec2(e, 0.0)).g, g0L = texture(uStatic, uv - vec2(e, 0.0)).g, g0D = texture(uStatic, uv + vec2(0.0, e)).g, g0U = texture(uStatic, uv - vec2(0.0, e)).g;
    float g0q = (texture(uStatic, uv + vec2(e15, 0.0)).g + texture(uStatic, uv - vec2(e15, 0.0)).g + texture(uStatic, uv + vec2(0.0, e15)).g + texture(uStatic, uv - vec2(0.0, e15)).g)*0.25*ins;
    float g0sm = mix(H0, g0q, 0.6), g0max = max(max(g0R, g0L), max(g0D, g0U))*ins;
    aOff = max(aOff, smoothstep(0.002, 0.022, g0sm)*mix(1.0, smoothstep(0.15, 0.55, g0sm/max(g0max, 1e-4)), smoothstep(0.05, 0.15, g0max)));
  }
  // 유물 가장자리(A 가 0 으로 떨어지는 곳)에서 두 판정을 칸 단위로 갈아타면 계단이 보인다 → A 로 부드럽게 섞는다
  // 2026-12-03 (사용자 지적 "동전 그래픽 겁나 깨져 있네"): A 는 384 격자(유물 마스크 밖은 0 으로 잘림)라 확대하면 윤곽이 계단으로 보였다.
  // 유물 둘레에서는 윤곽을 고해상도 컬러 그림의 알파(1024~2048)로 정한다. 덮개 판정은 반 칸 넓힌 유물 높이(Ae)로 해서
  // 그림 윤곽이 격자 마스크보다 반 칸 바깥에 있어도 덮개로 가려지지 않게 한다.
  float Ae = max(A, max(max(texture(uStatic, uv + vec2(0.75*e, 0.0)).r, texture(uStatic, uv - vec2(0.75*e, 0.0)).r), max(texture(uStatic, uv + vec2(0.0, 0.75*e)).r, texture(uStatic, uv - vec2(0.0, 0.75*e)).r)))*ins;
  float coverE = coverS - (Ae - A);
  float aOnE = clamp(mix(smoothstep(0.0, 0.03, coverE), smoothstep(0.0, 0.11, coverE)*smearN, W), 0.0, 1.0);
  float artA = texture(uArt, uv).a*ins;
  float wArtE = mix(smoothstep(0.002, 0.03, A), smoothstep(0.2, 0.62, artA), smoothstep(0.002, 0.012, Ae));
  float mAlpha = mix(aOff, aOnE, wArtE);

  // 바닥(테이블)
  vec3 tab = tableColor(px, uv, tuv, tex);
  float edgeF = smoothstep(0.0, 0.035, min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y)));   // 격자 끝에서 가루 띠가 곧은 선으로 끊기지 않게 (QA D-22)
  tab = mix(tab, uDust*0.95, dustA*0.6*ins*edgeF);
  tab *= mix(1.0, 0.72, W*0.6*edgeF);
  tab *= shadowC;
  // (나무 상자 키트는 상자 바깥에 블록 옆면·접촉 그림자를 그리지 않는다: 흙이 상자 안에 담겨 있다)
  if(mAlpha*ins < 0.98 && (uTabType != 3 || ins > 0.5)){
    // 넓은 접촉 그림자: 둘레에 솟은 것이 있으면 바닥이 흐리게 어두워진다
    float cs = (surf(uv + vec2(-0.022, -0.022)) + surf(uv + vec2(0.022, -0.022)) + surf(uv + vec2(-0.022, 0.022)) + surf(uv + vec2(0.022, 0.022)))*0.25;
    tab *= mix(vec3(1.0), SHADE, smoothstep(0.0, 0.45, cs - Sb)*0.45);
    // 옆면 두께(스커트): 위쪽에 솟은 가장자리가 있으면 그 높이만큼 아래로 옆면이 보인다 (좌표는 그대로, 그림만)
    float wf = -1.0;
    for(int i=1;i<=7;i++){
      float dd = float(i)*0.0064;
      float hq = (surf(uv - vec2(0.0, dd)) - Sb)*SKIRT;
      if(wf < 0.0 && hq >= dd){ wf = dd/hq; }
    }
    if(wf >= 0.0){
      float sn = vn(vec2(uv.x*uN*0.45, wf*4.0 + 3.0));
      vec3 wallC = mix(uMatB[0], uMatA[0], sn)*uBlockTint*(AMB*(0.50 - 0.16*wf) + vec3(1.0, 0.84, 0.64)*0.16)*(0.93 + 0.07*sin(wf*19.0 + sn*4.0));
      wallC *= mix(vec3(1.0), shadowC, 0.5)*lampC;
      tab = mix(tab, wallC, 1.0 - smoothstep(0.82, 1.0, wf));
    }
  }

  // 유물
  vec4 art = texture(uArt, uv)*ins;
  vec3 ac = art.rgb/max(art.a, 0.001);
  float scr = smoothstep(0.5, 0.9, vn(vec2(uv.x*uN*1.1 + uv.y*uN*0.5, uv.y*uN*0.22)));
  ac = mix(ac, ac*0.5 + vec3(0.36), clamp(G*1.5, 0.0, 1.0)*(0.3 + 0.7*scr));
  // 금: 손상이 쌓인 곳부터 가는 균열선이 번진다 (굵은 금 + 잔금)
  float ck = texture(uCrack, uv).r*ins;
  if(ck > 0.01 && art.a > 0.05){
    vec2 wq = vec2(fbm(uv*11.0), fbm(uv*11.0 + 7.3)) - 0.5;
    vec2 q = uv*uN*0.075 + wq*1.3;
    float main = 1.0 - smoothstep(0.0, 0.085, vedge(q));
    float fine = 1.0 - smoothstep(0.0, 0.05, vedge(q*2.6 + 13.0));
    float vis = smoothstep(0.08, 0.45, ck + (vn(uv*uN*0.12) - 0.5)*0.25);
    float cr = max(main*vis, fine*smoothstep(0.45, 0.95, ck)*0.8);
    ac = mix(ac, ac*0.18, cr*0.85);
    // 금 가장자리의 하얗게 일어난 결
    ac += (1.0 - smoothstep(0.0, 0.12, vedge(q)))*vis*0.06*(1.0 - cr);
  }
  // 드러난 유물: 흡수하는 재질(화석·뼈)만 젖어 짙어지고, 도자기·금속·보석은 물막 반사만
  float wArt = Wraw*uRelicAbs, filmArt = Wraw*(1.0 - uRelicAbs);
  float fvA = smoothstep(0.008, 0.12, filmArt)*uWaterVis;
  if(fvA > 0.001){
    vec2 qa = uv*uN*0.85 + vec2(0.0, uTime*1.6);
    vec2 rpa = vec2(vn(qa + vec2(0.7, 0.0)) - vn(qa - vec2(0.7, 0.0)), vn(qa + vec2(0.0, 0.7)) - vn(qa - vec2(0.0, 0.7)));
    float sA = pow(max(dot(normalize(vec3(-wg*uN*0.025 + rpa*0.35, 1.0)), Hh), 0.0), 38.0);
    ac += (key*sA*0.45 + vec3(0.92, 0.96, 1.0)*clamp(length(wg)*2.5, 0.0, 1.0)*0.18)*fvA;
  }
  ac = ac*mix(1.0, 0.86, wArt) + filmArt*(0.03 + 0.18*pow(max(dot(n, Hh), 0.0), 60.0))*sheenN;
  // 림 라이트: 빛 반대편 윤곽에 푸른 테두리(홈의 수정 빛), 빛 쪽 윤곽에 따뜻한 테두리
  float eA = 1.7/uN;
  float rimCool = clamp(art.a - texture(uArt, uv - LD*eA).a, 0.0, 1.0);
  float rimWarm = clamp(art.a - texture(uArt, uv + LD*eA).a, 0.0, 1.0);
  ac += rimWarm*vec3(1.0, 0.74, 0.42)*0.12 - rimCool*ac*0.10;   // 빛 반대편 윤곽은 푸른 테 대신 살짝 어둡게 (QA: 황철석 둘레 푸른 회색 테)
  // 먼지막은 탁하고 어둡게: 닦였을 때 차이가 크게 보인다
  vec3 film = mix(uDust, vec3(dot(uDust, vec3(0.3333))), 0.35)*0.74;
  ac = mix(ac, film, dustA*0.9);
  ac *= mix(vec3(1.0), shadowC, 0.85)*mix(1.0, occ, 0.75)*lampC;
  // 유물 위 잔여 조각 둘레의 접촉 그늘: 얇은 조각이 색종이처럼 떠 보이지 않게 유물 면이 그 가장자리에서 살짝 어두워진다 (그늘은 빛 반대쪽으로 조금 치우침)
  float haloC = (texture(uState, uv - LD*1.2*e).r - texture(uStatic, uv - LD*1.2*e).r);
  float halo = clamp(max(Hq2 - A2, haloC) - max(cover, 0.0), 0.0, 0.05)/0.05*(1.0 - 0.6*W);
  ac *= 1.0 - 0.28*halo;
  float sweep = pow(max(0.0, sin((uv.x + uv.y)*5.0 - uTime*2.6)), 10.0);
  ac += uGlow*(0.10 + 0.5*sweep)*vec3(1.0, 0.93, 0.75);
  vec3 under = mix(tab, ac, art.a);

  // 마른 얇은 잔여 조각: 가장자리로 갈수록 얇아져 조금 어둡고(그늘진 옆면), 가운데는 두께만큼 밝다
  float edgeThin = smoothstep(0.002, 0.008, A)*(1.0 - smoothstep(0.004, 0.04, cover))*(1.0 - W);
  col *= 1.0 - 0.18*edgeThin;
  vec3 c = mix(under, col, mAlpha*ins);
  // 고인 물: 아래 색을 조금 더 짙게 하고 반사를 더한다
  c = mix(c, c*0.95 + wRefl + vec3(wSpec)*shadow, pool*ins);
  c += rim*0.015*vec3(0.95, 0.98, 1.0)*ins;

  c *= 1.0 - 0.32*dot(vg, vg);
  outColor = vec4(c, 1.0);
}`;

/** 비흡수 면을 흐르는 물막의 보이는 세기 (은은함 0.6 ~ 또렷함 1.4) */
export const WATER_VIS = 1.4;

/** 물성별 무름 (파단면 음영 블러 비율): 단단할수록 날이 선다 */
const SOFT = { sand: 1, soil: 0.85, clay: 0.9, plaster: 0.4, softplaster: 0.5, sandstone: 0.4, stone: 0.3, metal: 0.2, paint: 0.2, rust: 0.3 };
function softOf(m) { if (m.effCol === 'gravel') return 0.4; return SOFT[m.id] ?? (m.flow > 0 ? 0.85 : 0.4); }

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src); gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(sh));
  return sh;
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = this.gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error(t('msg.err.webgl'));
    const prog = this.prog = gl.createProgram();
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('link: ' + gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    this.u = {};
    const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(prog, i);
      const name = info.name.replace(/\[0\]$/, '');
      this.u[name] = gl.getUniformLocation(prog, info.name);
    }
    this.vao = gl.createVertexArray();
    this.texState = this._tex(gl.LINEAR);
    this.texStatic = this._tex(gl.LINEAR);
    this.texArt = this._tex(gl.LINEAR);
    this.texCrack = this._tex(gl.LINEAR);
    // 바닥 그림: 아직 없으면 1×1 (셰이더는 uTabTex=0 이라 절차적 바닥을 그린다)
    this.texTable = this._tex(gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([90, 60, 36, 255]));
    this.table = null;
    // 블러한 높이 (R16F, 바뀐 영역만 CPU 에서 다시 계산해 올린다)
    this.texBlur = this._tex(gl.LINEAR);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R16F, N, N);
    this.blur = new Float32Array(N * N); this.blurTmp = new Float32Array(N * N); this.blurMs = 0;
    gl.bindTexture(gl.TEXTURE_2D, this.texCrack);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, N, N, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(N * N));
    for (const t of [this.texState, this.texStatic]) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, N, N);
    }
    gl.uniform1i(this.u.uState, 0); gl.uniform1i(this.u.uStatic, 1); gl.uniform1i(this.u.uArt, 2); gl.uniform1i(this.u.uCrack, 3);
    gl.uniform1i(this.u.uTable, 4); gl.uniform1i(this.u.uBlur, 5); gl.uniform1f(this.u.uTabTex, 0); gl.uniform3f(this.u.uLightTint, 1, 1, 1); gl.uniform3f(this.u.uBlockTint, 1, 1, 1);
    gl.uniform1f(this.u.uN, N);
    this.dpr = 1; this.needsDraw = true;
  }

  _tex(filter) {
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  setKit(kit, field, artImage) {
    const gl = this.gl, u = this.u;
    this.field = field;
    gl.useProgram(this.prog);
    const A = new Float32Array(15), B = new Float32Array(15), P = new Float32Array(15), SF = new Float32Array(5), AB = new Float32Array(5).fill(1);
    field.mats.forEach((m, i) => {
      if (i >= 5) return;
      A.set(m.colorA, i * 3); B.set(m.colorB, i * 3); P.set([m.grain, m.bump, m.gloss], i * 3); SF[i] = softOf(m); AB[i] = absorbOf(m);
    });
    gl.uniform3fv(u.uMatA, A); gl.uniform3fv(u.uMatB, B); gl.uniform3fv(u.uMatP, P); gl.uniform1fv(u.uMatS, SF); gl.uniform1fv(u.uMatAbs, AB); gl.uniform1f(u.uRelicAbs, relicAbsorbOf(kit)); gl.uniform1f(u.uWaterVis, WATER_VIS);
    const L = kit.layers || {};
    gl.uniform4f(u.uLayerT, L.skin ? L.skin.t : -1, L.crust ? L.crust.t : -1, L.deep ? L.deep.below : -1, L.pebble ? L.pebble.thr : -1);
    gl.uniform4f(u.uLayerM, L.skin ? L.skin.mat : 0, L.crust ? L.crust.mat : 0, L.deep ? L.deep.mat : 0, L.pebble ? L.pebble.mat : 0);
    gl.uniform3fv(u.uDust, kit.dust);
    gl.uniform3fv(u.uTabA, kit.table.a); gl.uniform3fv(u.uTabB, kit.table.b);
    gl.uniform1i(u.uTabType, kit.table.type);
    gl.uniform3fv(u.uLightTint, kit.lightTint || [1, 1, 1]);
    gl.uniform3fv(u.uBlockTint, kit.blockTint || [1, 1, 1]);
    gl.uniform1f(u.uSoft, Math.min(1, Math.max(0, ...field.mats.map((m) => (m.flow || 0) + (m.id === 'clay' ? 0.6 : 0)))));

    gl.bindTexture(gl.TEXTURE_2D, this.texStatic);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, N, N, gl.RGBA, gl.FLOAT, field.staticData());
    this._blurRect(0, 0, N - 1, N - 1);

    // 유물 그림은 캔버스에 옮겨 둔다 (떼어낸 유물을 지우고 다시 올리기 위해)
    const ac = this.artCanvas = document.createElement('canvas');
    ac.width = artImage.naturalWidth || artImage.width; ac.height = artImage.naturalHeight || artImage.height;
    ac.getContext('2d').drawImage(artImage, 0, 0);
    this._uploadArt();
    this.needsDraw = true;
  }

  _uploadArt() {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.texArt);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.artCanvas);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  }

  /** 바닥 그림을 올린다. img: 그림(없으면 절차적 바닥으로), mat: 작업 면 {x,y,w,h} (그림에서의 비율 0..1) */
  setTable(img, mat) {
    const gl = this.gl;
    if (!img) { this.table = null; gl.useProgram(this.prog); gl.uniform1f(this.u.uTabTex, 0); this.needsDraw = true; return; }
    gl.bindTexture(gl.TEXTURE_2D, this.texTable);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
    this.table = { w: img.naturalWidth || img.width, h: img.naturalHeight || img.height, mat };
    gl.useProgram(this.prog); gl.uniform1f(this.u.uTabTex, 1);
    this.needsDraw = true;
  }
  /** 바닥 그림 배율: 판(확대 1 기준)이 작업 면 안에 들어오게, 그리고 화면을 작업 면 중심 기준으로 빈틈없이 덮게 */
  _tableUniform() {
    const tb = this.table, v = this.view;
    if (!tb || !v) return [0.5, 0.5, 1.5, 1.0];
    const m = tb.mat, cx = (m.x + m.w / 2) * tb.w, cy = (m.y + m.h / 2) * tb.h;
    const side = Math.min(m.w * tb.w, m.h * tb.h) * 0.93 / v.fit;   // 판 한 변에 해당하는 그림 px
    // k = 그림 1px 당 화면 px (확대 1 기준)
    const k = Math.max(v.base / side, v.cx / cx, (v.w - v.cx) / (tb.w - cx), v.cy / cy, (v.h - v.cy) / (tb.h - cy));
    return [cx / tb.w, cy / tb.h, v.base / k / tb.w, v.base / k / tb.h];
  }

  /** 떼어낸 유물을 유물 그림에서 지운다. cells: 격자 칸 번호 목록 */
  eraseArt(cells) {
    const c = this.artCanvas; if (!c) return;
    const g = c.getContext('2d'), k = c.width / N;
    for (const i of cells) { const x = i % N, y = (i / N) | 0; g.clearRect((x - 1) * k, (y - 1) * k, k * 3, k * 3); }
    this._uploadArt(); this.updateStatic(); this.needsDraw = true;
  }
  updateStatic() {
    if (!this.field) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.texStatic);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, N, N, gl.RGBA, gl.FLOAT, this.field.staticData());
    this._blurRect(0, 0, N - 1, N - 1);
  }
  /** 표면 높이 max(H, A) 를 [1 4 6 4 1] 로 가로·세로 블러해 그 영역만 올린다 (x0..x1, y0..y1 포함) */
  _blurRect(x0, y0, x1, y1) {
    const f = this.field; if (!f) return;
    const t0 = performance.now();
    const S = f.S, A = f.A, B = this.blur, T = this.blurTmp, gl = this.gl;
    x0 = Math.max(0, x0 - 2); y0 = Math.max(0, y0 - 2); x1 = Math.min(N - 1, x1 + 2); y1 = Math.min(N - 1, y1 + 2);
    const ya = Math.max(0, y0 - 2), yb = Math.min(N - 1, y1 + 2);
    const h = (i) => { const v = S[i * 4], a = A[i]; return v > a ? v : a; };
    for (let y = ya; y <= yb; y++) {
      const row = y * N;
      for (let x = x0; x <= x1; x++) {
        const xm2 = x > 1 ? x - 2 : 0, xm1 = x > 0 ? x - 1 : 0, xp1 = x < N - 1 ? x + 1 : N - 1, xp2 = x < N - 2 ? x + 2 : N - 1;
        T[row + x] = (h(row + xm2) + h(row + xp2) + 4 * (h(row + xm1) + h(row + xp1)) + 6 * h(row + x)) * 0.0625;
      }
    }
    for (let y = y0; y <= y1; y++) {
      const r0 = (y > 1 ? y - 2 : 0) * N, r1 = (y > 0 ? y - 1 : 0) * N, r2 = y * N, r3 = (y < N - 1 ? y + 1 : N - 1) * N, r4 = (y < N - 2 ? y + 2 : N - 1) * N;
      // 가장자리 줄은 위에서 계산한 범위(ya..yb) 안으로 묶는다
      const q0 = Math.max(r0, ya * N), q1 = Math.max(r1, ya * N), q3 = Math.min(r3, yb * N), q4 = Math.min(r4, yb * N);
      for (let x = x0; x <= x1; x++) B[r2 + x] = (T[q0 + x] + T[q4 + x] + 4 * (T[q1 + x] + T[q3 + x]) + 6 * T[r2 + x]) * 0.0625;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.texBlur);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, N); gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, x0); gl.pixelStorei(gl.UNPACK_SKIP_ROWS, y0);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1, gl.RED, gl.FLOAT, B);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0); gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0); gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
    this.blurMs = performance.now() - t0; this.blurMax = Math.max(this.blurMax || 0, this.blurMs);
  }
  /** 금 세기(Uint8 N×N)를 올린다 */
  uploadCrack(data) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.texCrack);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, N, N, gl.RED, gl.UNSIGNED_BYTE, data);
    this.needsDraw = true;
  }

  /** 바뀐 영역만 텍스처로 올린다 */
  upload(field) {
    const d = field.takeDirty();
    if (!d) return;
    const gl = this.gl;
    const w = d.x1 - d.x0 + 1, h = d.y1 - d.y0 + 1;
    gl.bindTexture(gl.TEXTURE_2D, this.texState);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, N);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, d.x0);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, d.y0);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, d.x0, d.y0, w, h, gl.RGBA, gl.FLOAT, field.S);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
    this._blurRect(d.x0, d.y0, d.x1, d.y1);
    this.needsDraw = true;
  }

  /** cssW, cssH: 캔버스 CSS 크기. rect: 발굴판 사각형 {x, y, size} (CSS px). baseSize: 확대 1 일 때의 판 크기 */
  resize(cssW, cssH, rect, baseSize, fit, center) {
    // fit: 블록이 판 한 변에서 차지하는 비율 (작업 면에 블록이 들어오게 바닥 배율을 정한다)
    this.view = { w: cssW, h: cssH, base: baseSize || rect.size, fit: fit || 0.9, cx: center ? center.x : cssW / 2, cy: center ? center.y : cssH / 2 };
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    const maxPx = 2.6e6;
    if (cssW * cssH * dpr * dpr > maxPx) dpr = Math.sqrt(maxPx / (cssW * cssH));
    this.dpr = dpr;
    const w = Math.max(2, Math.round(cssW * dpr)), h = Math.max(2, Math.round(cssH * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this.rect = rect;
    this.needsDraw = true;
  }

  draw(time, glow) {
    const gl = this.gl, u = this.u;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.prog);
    gl.uniform2f(u.uRes, this.canvas.width, this.canvas.height);
    gl.uniform3f(u.uRect, this.rect.x * this.dpr, this.rect.y * this.dpr, this.rect.size * this.dpr);
    gl.uniform1f(u.uDpr, this.dpr);
    gl.uniform1f(u.uGlow, glow || 0);
    gl.uniform1f(u.uTime, time);
    const tm = this._tableUniform();
    gl.uniform4f(u.uTabM, tm[0], tm[1], tm[2], tm[3]);
    gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, this.texTable);
    gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, this.texBlur);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.texState);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.texStatic);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.texArt);
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, this.texCrack);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.needsDraw = false;
  }

  dispose() {
    const gl = this.gl;
    for (const t of [this.texState, this.texStatic, this.texArt, this.texCrack, this.texTable, this.texBlur]) gl.deleteTexture(t);
    gl.deleteProgram(this.prog);
    const ext = gl.getExtension('WEBGL_lose_context');
    if (ext) ext.loseContext();
  }
}
