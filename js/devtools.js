// 테스트 도우미: 포인터 입력을 흉내 내고 프레임을 직접 진행시킨다 (콘솔에서 T.tap(0.5,0.5) 등)
window.T = (function () {
  const S = () => window.__dig.session;
  const at = (u, v) => { const s = S(); return { x: s.rect.x + u * s.rect.size, y: s.rect.y + v * s.rect.size }; };
  const put = (u, v) => { const s = S(), p = at(u, v); s.ptr.x = p.x; s.ptr.y = p.y; s.ptr.type = 'mouse'; s.ptr.seen = true; s.ptr.inside = true; };
  return {
    tool(id) { window.__dig.selectTool(id, false); },
    tap(u, v, n = 1) { const s = S(); if (!s.tool.tap) { for (let k = 0; k < n; k++) this.press(u, v, 0.05); return; } for (let k = 0; k < n; k++) { put(u, v); s.startStrike(); for (let i = 0; i < 7; i++) s.step(0.016); } },
    drag(u0, v0, u1, v1, n = 24) { const s = S(); put(u0, v0); s.ptr.down = true; s.last = s.grid(s.tip()); s.dragDist = 99; s.struck = true; s.strikeTimer = 9; for (let i = 1; i <= n; i++) { put(u0 + (u1 - u0) * i / n, v0 + (v1 - v0) * i / n); s.step(0.016); } s.ptr.down = false; s.loop(null); },
    hold(u, v, sec) { const s = S(); put(u, v); s.ptr.down = true; s.last = s.grid(s.tip()); s.dragDist = 0; s.struck = true; s.strikeTimer = 9; for (let t = 0; t < sec; t += 0.016) s.step(0.016); s.ptr.down = false; s.loop(null); },
    idle(sec) { const s = S(); for (let t = 0; t < sec; t += 0.016) s.step(0.016); },
    park() { const s = S(); s.ptr.inside = false; s.ptr.seen = false; s.step(0.016); },
    prog() { return S().field.progress(); },
    /** 실제 누르기·떼기 흐름 그대로: (u,v)를 sec 초 누르고 있다가 뗀다. dropper·hand 탭/비비기 확인용 */
    press(u, v, sec = 0.05) {
      const s = S(); put(u, v);
      s.onDown({ pointerId: 7, pointerType: 'mouse', button: 0, clientX: s.bounds.left + s.ptr.x, clientY: s.bounds.top + s.ptr.y, preventDefault() {} });
      for (let t = 0; t < sec; t += 0.016) s.step(0.016);
      s.onUp({ pointerId: 7, pointerType: 'mouse' });
      for (let i = 0; i < 12; i++) s.step(0.016);
    },
    flip() { window.__dig.flipDual(); return S().tool.end; },
    /** 그 지점의 [H, D, W, G] */
    cell(u, v) { const s = S(), N = 384, x = Math.floor(u * N), y = Math.floor(v * N), i = (y * N + x) * 4, f = s.field.S; return [f[i], f[i + 1], f[i + 2], f[i + 3]].map((q) => +q.toFixed(4)); },

    /**
     * 자동 발굴 봇 (상성 검증용). plan: 우선순위 도구 목록. 지점마다 상성 효율 0.3 이상이고 안전한(유물 위 덮개가 충분한) 첫 도구를 쓴다.
     * 한 번 부를 때 budgetMs 동안만 돌고 상태를 돌려준다. 다 떼어내거나 깨지면 done.
     * 사용: await T.autoStart(['hammer','chisel','knife','brush']); 반복 T.autoRun()
     */
    async autoStart(plan, opt = {}) {
      if (window.__dig.loadoutAll) window.__dig.loadoutAll();   // 도구 가방 고르기를 건너뛰고 모든 도구 (index.html 에서 봇을 돌릴 때)
      const s = S(), c = await import('./compat.js?v=' + Date.now()).catch(() => import('./js/compat.js'));
      s.running = false;
      // 그리기를 끄고 시뮬레이션만 (빠르게)
      s.renderer.draw = () => {}; s.renderer.upload = (f) => { f.takeDirty(); }; s.renderer.uploadCrack = () => {}; s.renderer.eraseArt = () => {};
      s.fx.draw = () => {}; s.drawTool = () => {}; s.drawPry = () => {};
      s.o.onPiece = () => { s.locked = false; };
      this._auto = { c, plan, t0: s.time, pass: 0, step: opt.step || 11, safe: Object.assign({ hammer: 0.13, chisel: 0.07, nail: 0.07, drill: -0.001, knife: 0.015, wirebrush: 0.01, dualpick: 0.03 }, opt.safe || {}), log: [] };
      return 'ok';
    },
    autoRun(budgetMs = 25000) {
      const s = S(), a = this._auto, f = s.field, N = 384, c = a.c.compat, TOOLS = window.__dig.TOOLS;
      const t0 = performance.now();
      // 반경 R 안 유물 칸의 가장 얇은 덮개. skipExposed: 이미 드러난 칸은 빼고 본다 (타격은 드러난 칸을 다치게 하지 않는다)
      const nearCover = (x, y, h, R, skipExposed) => {
        let best = 9; const st = Math.max(2, Math.round(R / 5));
        for (let dy = -R; dy <= R; dy += st) for (let dx = -R; dx <= R; dx += st) {
          const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= N || yy >= N) continue;
          const j = yy * N + xx; if (!f.mask[j]) continue;
          const cv = f.S[j * 4] - f.A[j];   // 그 유물 칸 자신의 덮개 두께
          if (skipExposed && cv <= 0.006) continue;
          best = Math.min(best, cv);
        }
        return best;
      };
      while (performance.now() - t0 < budgetMs) {
        if (s.failed) return { done: true, failed: true, time: +(s.time - a.t0).toFixed(0), passes: a.pass };
        if (s.acquired.every(Boolean)) return { done: true, failed: false, time: +(s.time - a.t0).toFixed(0), passes: a.pass, preserve: +f.progress().preserve.toFixed(3) };
        // 한 바퀴(pass)의 지점 목록. 시간이 다 되면 다음 호출에서 이어서 한다
        if (!a.pts) {
          a.pass++; a.pts = []; a.k = 0;
          const off = (a.pass * 5) % a.step;
          for (let y = 4 + off; y < N - 4; y += a.step) for (let x = 4 + ((y / a.step) | 0) % 2 * 5 + off; x < N - 4; x += a.step) a.pts.push(y * N + x);
        }
        for (; a.k < a.pts.length; a.k++) {
          if (performance.now() - t0 > budgetMs) return { done: false, time: +(s.time - a.t0).toFixed(0), passes: a.pass, at: a.k + '/' + a.pts.length, last: a.log[a.log.length - 1] };
          const i = a.pts[a.k], x = i % N, y = (i / N) | 0, h = f.S[i * 4];
          if (f.H0[i] < 0.05 || h <= f.floorAt(i) + 0.004) continue;
          const m = f.mats[f.matIdx(i, h)], wet = Math.min(1, f.S[i * 4 + 2]);
          // 계획한 도구들의 (도구, 모드) 가운데 효율이 가장 높고 안전한 것을 고른다
          let pick = null, mode = 'use', bestE = 0.15;
          for (const id of a.plan) for (const md of (TOOLS[id].tap && TOOLS[id].drag ? ['tap', 'drag'] : TOOLS[id].tap ? ['tap'] : ['use'])) {
            const tl = TOOLS[id];
            const e = c(tl, m, wet, md);
            if (e.eff < bestE || 'BMTU'.includes(e.react)) continue;
            const dmg = (tl.tap && tl.tap.dmg) || (tl.grind && tl.grind.dmg) || (tl.drag && tl.drag.dmg) || 0;
            // 유물 손상이 아주 작은 긁기 도구(와이어 브러시 0.1, 조각칼 0.25)는 드러난 유물 옆에서도 쓴다
            if (dmg > (md === 'tap' ? 0 : 0.3)) {
              if (tl.tap && f.mask[i] && h - f.A[i] <= 0.006) continue;   // 드러난 유물을 직접 치지 않는다
              if (md === 'tap') {
                // 타격은 중심 높이에서 depth 만큼 판다: 원 안(드러나지 않은) 유물 표면이 그보다 충분히 아래여야 안전
                const R = Math.ceil(tl.tap.r * 1.2); let topA = -1;
                for (let dy = -R; dy <= R; dy += 2) for (let dx = -R; dx <= R; dx += 2) {
                  const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= N || yy >= N || dx * dx + dy * dy > R * R) continue;
                  const j = yy * N + xx; if (f.mask[j] && f.S[j * 4] - f.A[j] > 0.006) topA = Math.max(topA, f.A[j]);
                }
                if (topA >= 0 && h - topA < tl.tap.depth * 1.25 - 0.025) continue;
              } else if (md !== 'tap' && nearCover(x, y, h, Math.ceil(tl.grind ? tl.grind.r * 0.5 : ((tl.drag && tl.drag.r) || 6)), false) < (a.safe[id] || 0.03)) continue;
            }
            pick = id; mode = md; bestE = e.eff + 0.001;
          }
          if (!pick) continue;
          if (s.tool.id !== pick) window.__dig.selectTool(pick, false);
          const u = (x + 0.5) / N, v = (y + 0.5) / N;
          if (mode === 'tap') this.tap(u, v, 1);
          else if (TOOLS[pick].grind) {
            // 갈기는 유물 위 덮개가 얇으면 짧게만 댄다 (사람이 조심해서 떼는 것처럼)
            const cov = nearCover(x, y, h, 4);
            this.hold(u, v, Math.max(0.03, Math.min(0.25, (cov - 0.002) / 0.005 * 0.016)));
          }
          else if (TOOLS[pick].scribe || TOOLS[pick].steam) this.hold(u, v, 0.12);   // 에어 스크라이브·증기: 누르고 있는 도구
          else this.drag(u - 0.02, v, u + 0.02, v, 6);
          if (s.failed) break;
        }
        a.pts = null;
        // 쓸고 불기: 가루·모래·굴러다니는 조각 치우기
        const sweepTool = a.plan.includes('brush') ? 'brush' : null;
        if (sweepTool) {
          window.__dig.selectTool('brush', false);
          for (let v = 0.06; v < 0.95; v += 0.05) { this.drag(0.5, v, 0.02, v, 14); this.drag(0.5, v, 0.98, v, 14); }
        }
        if (a.plan.includes('blower')) { window.__dig.selectTool('blower', false); for (const [u, v] of [[0.3, 0.3], [0.7, 0.3], [0.3, 0.7], [0.7, 0.7], [0.5, 0.5]]) this.hold(u, v, 0.5); }
        this.idle(0.5);
        // 떼어낼 수 있는 유물은 떼어낸다
        for (let p = 0; p < s.ready.length; p++) if (s.ready[p] && !s.acquired[p]) { s.startPry(p); this.idle(1.1); s.locked = false; }
        const pr = s.lastProgress;
        a.log.push([a.pass, +(s.time - a.t0).toFixed(0), pr && pr.pieceFrac.map((q) => +q.toFixed(2)).join(','), pr && pr.rimFrac.map((q) => +q.toFixed(2)).join(','), pr && pr.dustOk.map((q) => (q ? 1 : 0)).join(''), s.acquired.filter(Boolean).length + '/' + s.acquired.length, pr && pr.damage.map((q) => q | 0).join(',')]);
        if (s.time - a.t0 > (a.maxSim || 1800)) return { done: true, failed: false, timeout: true, time: +(s.time - a.t0).toFixed(0), passes: a.pass };
      }
      return { done: false, time: +(S().time - a.t0).toFixed(0), passes: a.pass, last: a.log[a.log.length - 1] };
    },
  };
})();

// ── 키트 점검용 도우미 (콘솔: await T.kit('goldbar'); T.fast(() => T.safeDig('chisel','woodchisel',2)); await T.shot(1.5)) ──
Object.assign(window.T, {
  /** 키트 진입 후 물성 목록 */
  async kit(id) { const D = window.__dig; await D.startKit(id); await new Promise((r) => setTimeout(r, 2200)); return D.session.field.mats.map((m) => m.id + (m.effCol ? '/' + m.effCol : '')); },
  /** 그리기를 끄고 fn 을 빨리 돌린다. [결과, ms] */
  fast(fn) {
    const s = window.__dig.session, R = s.renderer, F = s.fx, d = R.draw, fd = F.draw, dt = s.drawTool, dp = s.drawPry;
    R.draw = () => {}; F.draw = () => {}; s.drawTool = () => {}; s.drawPry = () => {};
    const t0 = performance.now(); let r;
    try { r = fn(); } finally { R.draw = d; F.draw = fd; s.drawTool = dt; s.drawPry = dp; R.needsDraw = true; }
    return [r, Math.round(performance.now() - t0)];
  },
  /** 격자로 돌며 판다: 유물에서 먼 곳은 hard, 유물 16칸 안은 soft 도구. box = [u0,v0,u1,v1] */
  safeDig(hard, soft, passes = 1, st = 0.05, n = 1, box = [0.06, 0.06, 0.95, 0.95]) {
    const D = window.__dig, N = 384;
    for (let p = 0; p < passes; p++) {
      const s = D.session, f = s.field;
      if (s.failed) return 'failed';
      for (let v = box[1]; v < box[3]; v += st) for (let u = box[0]; u < box[2]; u += st) {
        const x = Math.floor(u * N), y = Math.floor(v * N), i = y * N + x;
        if (f.H0[i] < 0.05) continue;
        if (f.S[i * 4] <= f.floorAt(i) + 0.004) continue;
        let near = false;
        for (let dy = -16; dy <= 16 && !near; dy += 4) for (let dx = -16; dx <= 16; dx += 4) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < N && yy < N && f.mask[yy * N + xx]) { near = true; break; } }
        const tl = near ? soft : hard; if (!tl) continue;
        if (s.tool.id !== tl) D.selectTool(tl, false);
        if (s.tool.tap) this.tap(u, v, n); else if (s.tool.grind || s.tool.pour || s.tool.blow || s.tool.sonic || s.tool.scribe || s.tool.steam) this.hold(u, v, 0.12); else this.drag(u - 0.02, v, u + 0.02, v, 5);
      }
    }
    return 'ok';
  },
  sweep(tool, u0, v0, u1, v1, st = 0.05) { window.__dig.selectTool(tool, false); for (let v = v0; v <= v1; v += st) this.drag(u0, v, u1, v, 14); },
  /** 확대(z, 중심 cu·cv)하고 한 번 그린 뒤 진행 상태를 돌려준다 */
  async shot(z, cu = 0.5, cv = 0.5) {
    const s = window.__dig.session; this.park();
    if (z) { s.resetZoom(); const r = s.rect; s.zoomAt(r.x + r.size * cu, r.y + r.size * cv, z); }
    s.renderer.needsDraw = true; await new Promise((r) => setTimeout(r, 1500)); s.renderer.needsDraw = true; await new Promise((r) => setTimeout(r, 300));
    const p = s.field.progress(), hp = document.querySelector('#hud-preserve');
    return { clean: +p.clean.toFixed(3), pres: +p.preserve.toFixed(3), dmg: p.damage.map((d) => d | 0), frac: p.pieceFrac.map((d) => +d.toFixed(2)), failed: s.failed, warn: hp && hp.dataset.warn, simSec: Math.round(s.time) };
  },
});

// ── 좌표 변환 점검: 조각의 판 좌표는 확대·이동과 무관해야 하고, 화면 위치는 판(rect)에 붙어 따라와야 한다 ──
Object.assign(window.T, {
  fxZoomTest() {
    const s = window.__dig.session, fx = s.fx, out = [];
    s.resetZoom();
    const o = { t: 'rest', x: 200, y: 300, s: 4, life: 1, dur: 99, gr: 1, c: { top: '#fff', dim: '#000' }, P: {} };
    fx.p.push(o);
    const rel = () => { const st = fx.toStage(o), r = s.rect; return [(st.x - r.x) / r.size, (st.y - r.y) / r.size, st.s / r.size]; };
    const a = rel(), board0 = [o.x, o.y, o.s];
    const r0 = s.rect; s.zoomAt(r0.x + r0.size * 0.3, r0.y + r0.size * 0.6, 3); s.step(0.016);
    const b = rel(); out.push(['zoom3', s.rect.size / r0.size]);
    s.resetZoom(); s.step(0.016);
    const c = rel();
    const same = (p, q) => p.every((v, i) => Math.abs(v - q[i]) < 1e-9);
    fx.p.splice(fx.p.indexOf(o), 1);
    return { pass: same(a, b) && same(a, c) && o.x === board0[0] && o.y === board0[1] && o.s === board0[2], rel: a, afterZoom: b, afterReset: c, info: out };
  },
});
