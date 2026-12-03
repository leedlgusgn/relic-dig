// 난수·노이즈·보로노이 유틸

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hash2(x, y, seed = 0) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export function valueNoise(x, y, seed = 0) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const fx = x - xi, fy = y - yi;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const a = hash2(xi, yi, seed), b = hash2(xi + 1, yi, seed);
  const c = hash2(xi, yi + 1, seed), d = hash2(xi + 1, yi + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

export function fbm(x, y, oct = 4, seed = 0) {
  let s = 0, amp = 0.5, f = 1, norm = 0;
  for (let i = 0; i < oct; i++) {
    s += amp * valueNoise(x * f, y * f, seed + i * 17);
    norm += amp; amp *= 0.5; f *= 2.03;
  }
  return s / norm;
}

/**
 * 지터 격자 보로노이. 각 픽셀이 속한 사이트 번호를 미리 계산해 둔다.
 * 깨지는 물성은 이 셀 단위로 떨어져 나가 각진 파단면을 만든다.
 */
export function buildVoronoi(n, cell, seed) {
  const gw = Math.ceil(n / cell) + 2;
  const count = gw * gw;
  const sx = new Float32Array(count), sy = new Float32Array(count);
  const rnd = mulberry32(seed);
  for (let gy = 0; gy < gw; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const s = gy * gw + gx;
      sx[s] = (gx - 1 + 0.12 + rnd() * 0.76) * cell;
      sy[s] = (gy - 1 + 0.12 + rnd() * 0.76) * cell;
    }
  }
  const id = new Int32Array(n * n);
  for (let y = 0; y < n; y++) {
    const gy0 = Math.floor(y / cell) + 1;
    for (let x = 0; x < n; x++) {
      const gx0 = Math.floor(x / cell) + 1;
      let best = 1e9, bi = 0;
      for (let oy = -1; oy <= 1; oy++) {
        const gy = gy0 + oy;
        if (gy < 0 || gy >= gw) continue;
        for (let ox = -1; ox <= 1; ox++) {
          const gx = gx0 + ox;
          if (gx < 0 || gx >= gw) continue;
          const s = gy * gw + gx;
          const dx = sx[s] - x, dy = sy[s] - y;
          const d = dx * dx + dy * dy;
          if (d < best) { best = d; bi = s; }
        }
      }
      id[y * n + x] = bi;
    }
  }
  return { id, sx, sy, gw, cell, count };
}
