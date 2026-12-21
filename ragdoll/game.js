// Ragdoll walker: Verlet ragdoll + procedural gait, steered by window.StickInput (see CONTRACT.md).
{
  'use strict';

  // ---------- constants ----------
  const DT = 1 / 120;          // fixed physics step
  const ITER = 6;              // constraint iterations per step
  const G = 1100;              // gravity, world px/s^2 (figure is ~170 px tall)
  const STAND_H = 80;          // pelvis height when standing
  const ACCEL = 520, DECEL = 760; // command velocity ramp, px/s^2
  const LIE_TIME = 1.5;        // seconds lying limp before getting up
  const RISE_TIME = 1.1;
  const ACCENT = '#ff5a1f';

  const SI = () => window.StickInput;
  const thresholds = () => {
    const s = SI();
    return {
      dead: s && typeof s.DEADZONE === 'number' ? s.DEADZONE : 0.12,
      run: s && typeof s.RUN_AT === 'number' ? s.RUN_AT : 0.8,
    };
  };

  // ---------- body ----------
  const LEN = { neck: 18, torso: 56, thigh: 42, shin: 42, foot: 16, upper: 30, fore: 28 };
  const HEAD = 0, NECK = 1, PELV = 2, KA = 3, AA = 4, TA = 5, KB = 6, AB = 7, TB = 8,
    EA = 9, HA = 10, EB = 11, HB = 12, N = 13;
  const px = new Float64Array(N), py = new Float64Array(N);
  const ox = new Float64Array(N), oy = new Float64Array(N);
  const tx = new Float64Array(N), ty = new Float64Array(N);   // muscle targets
  const ptx = new Float64Array(N), pty = new Float64Array(N); // previous targets
  const fx = new Float64Array(N), fy = new Float64Array(N);   // accelerations
  const invM = [1, 0.45, 0.35, 1, 1, 1.4, 1, 1, 1.4, 1.2, 1.4, 1.2, 1.4];
  const RAD = [11, 4, 6, 4, 4, 2, 4, 4, 2, 3, 3, 3, 3];
  const FRIC = [0.1, 0.1, 0.1, 0.1, 0.45, 0.45, 0.1, 0.45, 0.45, 0.1, 0.12, 0.1, 0.12];
  //            kp     kd
  const GAIN = [[700, 45], [1100, 60], [0, 0], [900, 50], [1700, 75], [1400, 70],
    [900, 50], [1700, 75], [1400, 70], [450, 38], [450, 38], [450, 38], [450, 38]];
  const CONS = [
    [HEAD, NECK, LEN.neck], [NECK, PELV, LEN.torso],
    [PELV, KA, LEN.thigh], [KA, AA, LEN.shin], [AA, TA, LEN.foot],
    [PELV, KB, LEN.thigh], [KB, AB, LEN.shin], [AB, TB, LEN.foot],
    [NECK, EA, LEN.upper], [EA, HA, LEN.fore], [NECK, EB, LEN.upper], [EB, HB, LEN.fore],
  ];
  const PI = Math.PI, TAU = PI * 2;
  // [a, b(joint), c, lo, hi]  relative angle c-around-b measured from a, mirrored by facing.
  const LIMITS = [
    [PELV, KA, AA, PI - 0.05, PI + 2.5], [PELV, KB, AB, PI - 0.05, PI + 2.5],   // knees
    [NECK, EA, HA, PI - 2.6, PI + 0.05], [NECK, EB, HB, PI - 2.6, PI + 0.05],   // elbows
    [NECK, PELV, KA, PI - 2.3, PI + 0.6], [NECK, PELV, KB, PI - 2.3, PI + 0.6], // hips
    [KA, AA, TA, PI / 2 - 0.45, PI / 2 + 1.0], [KB, AB, TB, PI / 2 - 0.45, PI / 2 + 1.0], // ankles
    [PELV, NECK, HEAD, PI - 0.6, PI + 0.6],                                     // neck
  ];

  // ---------- sim state ----------
  let face = 1, vCmd = 0, vAct = 0, phi = 0, runB = 0, gaitAmt = 0, strength = 1;
  let phase = 'up';            // 'up' | 'fallen' | 'rising'
  let phaseT = 0, riseFrom = STAND_H, tripT = 0, simTime = 0, haveTargets = false;
  let input = { connected: false, source: 'none', id: '', axis: -1, x: 0, mode: 'idle', speed: 0 };
  let inputMissing = false;
  let flipT = 0, xRef = 0, fallSpeed = 0;
  const contact = new Uint8Array(N); // xRef: kinematic gait anchor moving at the commanded speed

  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = t => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };

  function desiredVel(inp) {
    if (!inp || inp.mode === 'idle') return 0;
    const s = clamp(Math.abs(inp.x), 0, 1);
    const sign = inp.x < 0 ? -1 : 1;
    // halfway (0.5) -> 90 px/s calm walk; full (1.0) -> 300 px/s run
    return sign * (inp.mode === 'run' ? 300 * s : 180 * s);
  }

  // Foot placement relative to pelvis (forward = +x along facing, y up = negative)
  function footRel(p, L, D, lift, r) {
    p = ((p % 1) + 1) % 1;
    if (p < D) {
      const u = p / D;
      return [L / 2 - u * L, 0, 0];
    }
    const u = (p - D) / (1 - D);
    const e = (1 - Math.cos(PI * u)) / 2;
    const s = Math.sin(PI * u);
    // running: heel kicks back early in swing, knee drives forward late
    const early = Math.sin(PI * clamp(u * 1.7, 0, 1));     // heel kick, first part of swing
    const kick = r * 14 * early * (1 - u);
    const ys = Math.sin(PI * Math.pow(u, lerp(1, 0.75, r)));
    return [-L / 2 + e * L - kick, -lift * ys - r * 16 * early, 0.35 * s];
  }

  function legIK(hx, hy, ax_, ay_) {
    let dx = ax_ - hx, dy = ay_ - hy;
    let d = Math.hypot(dx, dy) || 1e-6;
    const maxD = LEN.thigh + LEN.shin - 0.5;
    if (d > maxD) { dx *= maxD / d; dy *= maxD / d; d = maxD; }
    d = Math.max(d, 12);
    const a = Math.acos(clamp((LEN.thigh * LEN.thigh + d * d - LEN.shin * LEN.shin) / (2 * LEN.thigh * d), -1, 1));
    const th = Math.atan2(dy, dx) - face * a;
    return [hx + Math.cos(th) * LEN.thigh, hy + Math.sin(th) * LEN.thigh];
  }

  function computeTargets() {
    const t = simTime;
    const hx = px[PELV], hy = py[PELV];
    const idle = 1 - gaitAmt;
    const spd = Math.abs(vCmd);
    const r = runB;
    const f = lerp(0.55 + spd / 170, 1.25 + spd / 900, r);
    const D = lerp(0.6, 0.36, r);
    const lift = lerp(7 + spd * 0.05, 26, r);
    const vG = vCmd * face;
    const L = clamp(vG / Math.max(f, 0.3) * D, -60, 125);

    // torso & head
    let lean = gaitAmt * lerp(0.05, 0.3, r) + clamp((vCmd - vAct) * face * 0.0012, -0.15, 0.15);
    lean += idle * Math.sin(t * 0.9) * 0.025;
    if (phase === 'rising') lean = 0.12 * (1 - smooth(phaseT / RISE_TIME));
    const breathe = idle * Math.sin(t * 1.7) * 1.3;
    const sl = Math.sin(lean * face), cl = Math.cos(lean);
    tx[NECK] = hx + sl * LEN.torso; ty[NECK] = hy - cl * LEN.torso + breathe;
    const hl = lean * face * 1.15 + idle * Math.sin(t * 0.6) * 0.04;
    tx[HEAD] = tx[NECK] + Math.sin(hl) * LEN.neck; ty[HEAD] = ty[NECK] - Math.cos(hl) * LEN.neck;

    // legs
    const legs = [[KA, AA, TA, phi, 6], [KB, AB, TB, phi + 0.5, -6]];
    for (const [k, a, to, p, standX] of legs) {
      const [gx, gy, pitch] = footRel(p, L, D, lift, r);
      const fxr = lerp(standX, gx + r * 6, gaitAmt);
      const fyr = gy * gaitAmt;
      const axw = xRef + face * fxr, ayw = -4 + fyr;
      tx[a] = axw; ty[a] = ayw;
      const pt = pitch * gaitAmt;
      tx[to] = axw + face * Math.cos(pt) * LEN.foot; ty[to] = Math.min(ayw + Math.sin(pt) * LEN.foot, -2) + (fyr === 0 ? 2 : 0);
      if ((px[to] - px[a]) * face < 3) { // foot still points the old way after a turn: swing the toe over the top
        tx[to] = px[a] + face * 6; ty[to] = py[a] - LEN.foot;
      }
      const [kx, ky] = legIK(hx, hy, axw, ayw);
      tx[k] = kx; ty[k] = ky;
    }

    // arms (opposite to legs)
    const amp = gaitAmt * lerp(0.2 + spd * 0.0035, 0.85, r);
    const bend = lerp(0.2 + gaitAmt * 0.1, 1.55, r);
    const nx = tx[NECK], ny = ty[NECK];
    const arms = [[EA, HA, phi, 1], [EB, HB, phi + 0.5, -1]];
    for (const [e, h, p, side] of arms) {
      let sg = -amp * Math.cos(TAU * (p - 0.05)) + idle * (0.06 + Math.sin(t * 1.7 + side) * 0.03) + lean * 0.4 - gaitAmt * (1 - r) * 0.05;
      const ex = nx + face * Math.sin(sg) * LEN.upper, ey = ny + Math.cos(sg) * LEN.upper;
      const fa = sg + bend + (r * 0.25 * Math.cos(TAU * p));
      tx[e] = ex; ty[e] = ey;
      tx[h] = ex + face * Math.sin(fa) * LEN.fore; ty[h] = ey + Math.cos(fa) * LEN.fore;
    }

    // pelvis height
    const bob = gaitAmt * ((1 - r) * 2.2 * (1 + Math.cos(TAU * 2 * phi)) / 2 + r * 3 * Math.cos(TAU * 2 * (phi - 0.1)));
    let h = STAND_H - r * 5 - bob - idle * (1 + Math.sin(t * 1.7)) * 0.6;
    if (phase === 'rising') h = lerp(riseFrom, STAND_H, smooth(phaseT / RISE_TIME));
    tx[PELV] = hx; ty[PELV] = -h;
  }

  function resetPose(x) {
    for (let i = 0; i < N; i++) { px[i] = x; py[i] = -STAND_H; }
    simTime = 0; gaitAmt = 0; runB = 0; xRef = x;
    computeTargets();
    // run the IK a couple of times from the pelvis outward
    for (let n = 0; n < 3; n++) {
      for (let i = 0; i < N; i++) if (i !== PELV) { px[i] = tx[i]; py[i] = ty[i]; }
      computeTargets();
    }
    for (let i = 0; i < N; i++) { ox[i] = px[i]; oy[i] = py[i]; ptx[i] = tx[i]; pty[i] = ty[i]; }
    haveTargets = true;
  }

  function rotAround(i, cx, cy, ang) {
    const c = Math.cos(ang), s = Math.sin(ang);
    const dx = px[i] - cx, dy = py[i] - cy;
    px[i] = cx + dx * c - dy * s; py[i] = cy + dx * s + dy * c;
  }

  function applyLimits() {
    // joint limits matter when the muscles are slack (limp / getting up); upright, the muscles hold the pose
    if (flipT > 0 || strength > 0.6) return;
    for (const [a, b, c, lo, hi] of LIMITS) {
      const a1 = Math.atan2(py[a] - py[b], px[a] - px[b]);
      const a2 = Math.atan2(py[c] - py[b], px[c] - px[b]);
      let rel = ((a2 - a1) % TAU + TAU) % TAU;
      const r = face > 0 ? rel : TAU - rel;
      if (r >= lo && r <= hi) continue;
      const dLo = ((lo - r) % TAU + TAU) % TAU; // going up to lo
      const dHi = ((r - hi) % TAU + TAU) % TAU; // going down to hi
      const dr = dLo < dHi ? dLo : -dHi;
      const drel = face * clamp(dr, -0.06, 0.06);
      const wa = invM[a], wc = invM[c], ws = wa + wc;
      // rotate the two segments about the joint, then shift all three points so their
      // mass-weighted centre stays put: the limit can bend the body but never push it along
      const ra = -drel * wa / ws, rc = drel * wc / ws;
      const ax0 = px[a], ay0 = py[a], cx0 = px[c], cy0 = py[c];
      rotAround(c, px[b], py[b], rc);
      rotAround(a, px[b], py[b], ra);
      const ma = 1 / invM[a], mb = 1 / invM[b], mc = 1 / invM[c], mt = ma + mb + mc;
      const sx = (ma * (px[a] - ax0) + mc * (px[c] - cx0)) / mt;
      const sy = (ma * (py[a] - ay0) + mc * (py[c] - cy0)) / mt;
      px[a] -= sx; py[a] -= sy; px[b] -= sx; py[b] -= sy; px[c] -= sx; py[c] -= sy;
    }
  }

  function torsoAngle() { return Math.atan2(px[NECK] - px[PELV], -(py[NECK] - py[PELV])); }

  function fall() {
    phase = 'fallen'; phaseT = 0; tripT = 0; flipT = 0;
    // Go limp at once: the muscles and the gait anchor must not push on the way out.
    strength = 0; xRef = px[PELV];
    // Whole body keeps the pelvis' current momentum (no fling); limbs that were swinging
    // faster than the body are brought back to it.
    const vb = (px[PELV] - ox[PELV]) / DT;
    fallSpeed = Math.max(Math.abs(vb), 60);
    for (let i = 0; i < N; i++) ox[i] = px[i] - vb * DT;
    // upper body keeps going, feet catch: pitch forward (in the direction of motion)
    const dir = Math.sign(vb) || face;
    for (const i of [HEAD, NECK, EA, EB, HA, HB]) ox[i] -= dir * 50 * DT;
    for (const i of [AA, AB, TA, TB]) ox[i] += dir * 50 * DT;
  }

  function step(dt) {
    simTime += dt;
    const inp = input;
    const des = phase === 'up' ? desiredVel(inp) : 0;
    const speedingUp = Math.abs(des) > Math.abs(vCmd) && (Math.sign(des) === Math.sign(vCmd) || vCmd === 0);
    const rate = speedingUp ? ACCEL : DECEL;
    vCmd += clamp(des - vCmd, -rate * dt, rate * dt);
    const oldFace = face;
    if (phase === 'up') {
      if (Math.abs(vCmd) > 12) face = Math.sign(vCmd);
      else if (des !== 0) face = Math.sign(des);
    }
    if (face !== oldFace) flipT = 0.3;
    flipT = Math.max(0, flipT - dt);

    const vx = (px[PELV] - ox[PELV]) / dt;
    vAct += (vx - vAct) * Math.min(1, dt * 10);

    const spd = Math.abs(vCmd);
    runB += (smooth((spd - 150) / 110) - runB) * Math.min(1, dt * 5);
    gaitAmt += (clamp(spd / 25, 0, 1) - gaitAmt) * Math.min(1, dt * 8);
    if (phase !== 'up') gaitAmt = 0;
    const f = lerp(0.55 + spd / 170, 1.25 + spd / 900, runB);
    if (gaitAmt > 0.02) phi = (phi + f * dt) % 1;

    // muscle strength
    phaseT += dt;
    let sT = 1;
    if (phase === 'fallen') {
      sT = 0;
      const still = Math.abs(vx) < 40;
      if ((phaseT > LIE_TIME && still) || phaseT > LIE_TIME + 1.5) {
        phase = 'rising'; phaseT = 0; riseFrom = Math.max(-py[PELV], 10); vCmd = 0;
        const ta = torsoAngle(); if (Math.abs(ta) > 0.3 && Math.sign(ta) !== face) { face = Math.sign(ta); flipT = 0.3; } // stand up facing where the head lies
      }
    } else if (phase === 'rising') {
      sT = smooth(phaseT / 0.35);
      if (phaseT > RISE_TIME && Math.abs(torsoAngle()) < 0.3) { phase = 'up'; phaseT = 0; }
    }
    strength += (sT - strength) * Math.min(1, dt * (sT < strength ? 25 : 12));
    const s = strength;

    if (phase === 'up') xRef += vCmd * dt + clamp(px[PELV] - xRef, -40, 40) * 3 * dt;
    else xRef = px[PELV];
    computeTargets();
    if (!haveTargets) { for (let i = 0; i < N; i++) { ptx[i] = tx[i]; pty[i] = ty[i]; } haveTargets = true; }

    for (let i = 0; i < N; i++) {
      const vxi = (px[i] - ox[i]) / dt, vyi = (py[i] - oy[i]) / dt;
      let ax = 0, ay = G;
      if (i === PELV) {
        ax = s * (14 * (vCmd - vxi) + 40 * clamp(xRef - px[i], -30, 30));
        ay += s * (1300 * (ty[i] - py[i]) - 65 * vyi) - s * G;
      } else {
        const [kp, kd] = GAIN[i];
        const vtx = clamp((tx[i] - ptx[i]) / dt, -900, 900), vty = clamp((ty[i] - pty[i]) / dt, -900, 900);
        ax = s * (kp * (tx[i] - px[i]) + kd * (vtx - vxi));
        ay += s * (kp * (ty[i] - py[i]) + kd * (vty - vyi)) - s * G;
      }
      fx[i] = ax; fy[i] = ay;
      ptx[i] = tx[i]; pty[i] = ty[i];
    }
    if (phase !== 'up') {
      // muscles are internal forces: no net horizontal push while getting up
      let m = 0, sum = 0;
      for (let i = 0; i < N; i++) { m += 1 / invM[i]; sum += fx[i] / invM[i]; }
      for (let i = 0; i < N; i++) fx[i] -= sum / m;
    }
    const damp = 0.9995;
    for (let i = 0; i < N; i++) {
      const nx = px[i] + (px[i] - ox[i]) * damp + fx[i] * dt * dt;
      const ny = py[i] + (py[i] - oy[i]) * damp + fy[i] * dt * dt;
      ox[i] = px[i]; oy[i] = py[i]; px[i] = nx; py[i] = ny;
    }

    contact.fill(0);
    for (let it = 0; it < ITER; it++) {
      for (const [a, b, len] of CONS) {
        const dx = px[b] - px[a], dy = py[b] - py[a];
        const d = Math.hypot(dx, dy) || 1e-6;
        const diff = (d - len) / d, w = invM[a] + invM[b];
        const wa = invM[a] / w, wb = invM[b] / w;
        px[a] += dx * diff * wa; py[a] += dy * diff * wa;
        px[b] -= dx * diff * wb; py[b] -= dy * diff * wb;
      }
      applyLimits();
      for (let i = 0; i < N; i++) {
        if (py[i] > -RAD[i]) {
          py[i] = -RAD[i];
          if (oy[i] < py[i]) oy[i] = py[i] + (oy[i] - py[i]) * -0.15; // small bounce
          contact[i] = 1;
        }
      }
    }
    // ground friction (much stronger for a limp body sliding on the ground)
    const limp = phase === 'fallen';
    for (let i = 0; i < N; i++) {
      if (!contact[i] && py[i] < -RAD[i] - 0.5) continue;
      const fr = limp ? Math.max(FRIC[i], 0.2) : FRIC[i];
      const v = px[i] - ox[i]; ox[i] = px[i] - v * (1 - fr);
    }
    if (phase !== 'up') {
      // never let a limp/rising body move faster than it was going when it fell
      const cap = (phase === 'fallen' ? fallSpeed * 1.15 : 160) * dt;
      for (let i = 0; i < N; i++) {
        const v = px[i] - ox[i];
        if (v > cap) ox[i] = px[i] - cap; else if (v < -cap) ox[i] = px[i] + cap;
      }
    }

    // safety net: if the solver ever blows up, stand him back up
    for (let i = 0; i < N; i++) if (!Number.isFinite(px[i]) || !Number.isFinite(py[i]) || Math.abs(px[i] - px[PELV]) > 400) {
      const x0 = Number.isFinite(px[PELV]) ? px[PELV] : 0; resetPose(x0); vCmd = 0; vAct = 0; phase = 'up'; strength = 1; return;
    }

    // balance: trip on a hard stop / reversal at full run, or if the torso tips over
    if (phase === 'up') {
      const lean = torsoAngle() * face;
      const hard = Math.abs(vAct) > 205 && des * Math.sign(vAct) < 40;
      tripT = hard ? tripT + dt : 0;
      if (tripT > 0.08 || Math.abs(lean) > 1.0 || -py[PELV] < 35) fall();
    }
  }

  // ---------- rendering ----------
  const canvas = document.getElementById('stage');
  const ctx = canvas ? canvas.getContext('2d') : null;
  let W = 0, H = 0, dpr = 1, camX = 0;

  function resize() {
    if (!canvas) return;
    const r = canvas.parentElement.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 3);
    W = Math.max(1, Math.round(r.width)); H = Math.max(1, Math.round(r.height));
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
  }

  const hash = i => { const s = Math.sin(i * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
  const FONT = '"Bricolage Grotesque", system-ui, sans-serif';

  function drawBackground(scale, groundY) {
    const g = ctx.createLinearGradient(0, 0, 0, groundY);
    g.addColorStop(0, '#2fa6e6'); g.addColorStop(1, '#a9e2fb');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, groundY + 1);

    // sun
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.beginPath(); ctx.arc(W * 0.82, groundY * 0.28, Math.min(W, H) * 0.07, 0, TAU); ctx.fill();

    // clouds (parallax 0.08)
    const cw = 260;
    const cOff = camX * 0.08 * scale;
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    for (let i = Math.floor((cOff - 200) / cw); i <= Math.floor((cOff + W + 200) / cw); i++) {
      if (hash(i) < 0.35) continue;
      const x = i * cw - cOff + hash(i + 9) * 120, y = groundY * (0.12 + hash(i + 3) * 0.3);
      const s = 0.6 + hash(i + 5) * 0.7;
      ctx.beginPath();
      ctx.ellipse(x, y, 46 * s, 14 * s, 0, 0, TAU);
      ctx.ellipse(x + 22 * s, y - 9 * s, 26 * s, 15 * s, 0, 0, TAU);
      ctx.ellipse(x - 18 * s, y - 5 * s, 20 * s, 12 * s, 0, 0, TAU);
      ctx.fill();
    }

    // far hills (0.2) and near hills (0.45)
    const layer = (par, step, baseY, amp, color, seed) => {
      const off = camX * par * scale;
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.moveTo(0, groundY + 1);
      const i0 = Math.floor(off / step) - 1, i1 = Math.ceil((off + W) / step) + 1;
      for (let i = i0; i <= i1; i++) {
        const x = i * step - off;
        const y = baseY - hash(i * 3.1 + seed) * amp;
        if (i === i0) ctx.lineTo(x, y);
        else {
          const xp = (i - 0.5) * step - off, yp = baseY - hash((i - 1) * 3.1 + seed) * amp;
          ctx.quadraticCurveTo(xp, Math.min(yp, y) - amp * 0.15, x, y);
        }
      }
      ctx.lineTo(W, groundY + 1); ctx.closePath(); ctx.fill();
    };
    layer(0.2, 140, groundY - 30, groundY * 0.28, '#7cc6ea', 1.7);
    layer(0.45, 90, groundY - 6, groundY * 0.16, '#4aa3d6', 7.3);
  }

  function drawGround(scale, groundY) {
    ctx.fillStyle = '#23303d';
    ctx.fillRect(0, groundY, W, H - groundY);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, groundY, W, Math.max(2, 3 * scale));
    // distance markers every 100 world px
    const left = camX - W / 2 / scale, right = camX + W / 2 / scale;
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ctx.font = `600 ${Math.round(clamp(11 * scale, 10, 15))}px ${FONT}`;
    for (let m = Math.floor(left / 100) * 100; m <= right + 100; m += 100) {
      const sx = (m - camX) * scale + W / 2;
      const big = m % 500 === 0;
      ctx.fillStyle = big ? ACCENT : 'rgba(255,255,255,0.75)';
      ctx.fillRect(sx - 1, groundY, 2, (big ? 16 : 9) * scale);
      ctx.fillStyle = big ? ACCENT : 'rgba(255,255,255,0.6)';
      ctx.fillText(String(m / 100), sx, groundY + (big ? 19 : 12) * scale);
    }
    // small ground speckles for motion
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    for (let i = Math.floor(left / 23) - 1; i <= right / 23 + 1; i++) {
      const sx = (i * 23 - camX) * scale + W / 2;
      ctx.fillRect(sx, groundY + (8 + hash(i) * 40) * scale, 2 * scale, 2 * scale);
    }
  }

  function drawFigure(scale, groundY) {
    const X = i => (px[i] - camX) * scale + W / 2;
    const Y = i => groundY + py[i] * scale;
    // shadow
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    const shW = 26 + clamp(-py[PELV], 0, 90) * 0.1;
    ctx.beginPath(); ctx.ellipse(X(PELV), groundY + 2 * scale, shW * scale, 4 * scale, 0, 0, TAU); ctx.fill();

    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const seg = (pts, w, col) => {
      ctx.strokeStyle = col; ctx.lineWidth = w * scale;
      ctx.beginPath(); ctx.moveTo(X(pts[0]), Y(pts[0]));
      for (let k = 1; k < pts.length; k++) ctx.lineTo(X(pts[k]), Y(pts[k]));
      ctx.stroke();
    };
    const far = '#55606d', near = '#1b1f24';
    // far side
    seg([NECK, EB, HB], 7, far);
    seg([PELV, KB, AB], 9.5, far);
    seg([AB, TB], 6, '#b8461b');
    // torso
    seg([PELV, NECK], 16, near);
    // scarf (accent)
    ctx.strokeStyle = ACCENT; ctx.lineWidth = 5 * scale;
    ctx.beginPath();
    const sx0 = X(NECK), sy0 = Y(NECK) + 3 * scale;
    ctx.moveTo(sx0, sy0);
    const flutter = Math.sin(simTime * 14) * 3 * clamp(Math.abs(vAct) / 200, 0, 1);
    ctx.lineTo(sx0 - face * (10 + Math.abs(vAct) * 0.05) * scale, sy0 + (6 - Math.abs(vAct) * 0.012 + flutter) * scale);
    ctx.stroke();
    // head
    seg([NECK, HEAD], 7, near);
    ctx.fillStyle = near;
    ctx.beginPath(); ctx.arc(X(HEAD), Y(HEAD), 11 * scale, 0, TAU); ctx.fill();
    // eye shows the facing direction
    const ha = Math.atan2(py[HEAD] - py[NECK], px[HEAD] - px[NECK]) + PI / 2;
    const ex = X(HEAD) + (Math.cos(ha) * face * 5.5 - Math.sin(ha) * -1.5) * scale;
    const ey = Y(HEAD) + (Math.sin(ha) * face * 5.5 + Math.cos(ha) * -1.5) * scale;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(ex, ey, 2.2 * scale, 0, TAU); ctx.fill();
    // near side
    seg([PELV, KA, AA], 10, near);
    seg([AA, TA], 6.5, ACCENT);
    seg([NECK, EA, HA], 7.5, near);
  }

  function drawHUD() {
    const { dead, run } = thresholds();
    const pad = W < 480 ? 12 : 20;
    let label = { idle: 'Idle', walk: 'Walking', run: 'Running' }[input.mode] || 'Idle';
    let sub = `${Math.abs(vAct).toFixed(0)} px/s ${vAct > 8 ? '→' : vAct < -8 ? '←' : ''}`;
    if (phase === 'fallen') { label = 'Whoops!'; sub = 'tripped — getting up…'; }
    else if (phase === 'rising') { label = 'Getting up'; }
    const big = clamp(W * 0.075, 26, 52);
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.font = `800 ${big}px ${FONT}`;
    ctx.fillStyle = 'rgba(10,30,50,0.25)';
    ctx.fillText(label, pad + 2, pad + 3);
    ctx.fillStyle = phase === 'up' ? '#ffffff' : ACCENT;
    ctx.fillText(label, pad, pad);
    ctx.font = `600 ${clamp(big * 0.36, 12, 18)}px ${FONT}`;
    ctx.fillStyle = 'rgba(10,30,50,0.45)';
    ctx.fillText(sub, pad + 2, pad + big * 1.05 + 1.5);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(sub, pad + 1, pad + big * 1.05);

    // stick meter
    const mw = Math.min(W - pad * 2, 420), mh = 12;
    const mx = (W - mw) / 2, my = H - pad - mh - 14;
    const cx = mx + mw / 2;
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    roundRect(mx - 6, my - 22, mw + 12, mh + 42, 10); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    roundRect(mx, my, mw, mh, 6); ctx.fill();
    // zones
    const xAt = v => cx + v * mw / 2;
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.fillRect(xAt(dead), my, xAt(run) - xAt(dead), mh);
    ctx.fillRect(xAt(-run), my, xAt(-dead) - xAt(-run), mh);
    ctx.fillStyle = 'rgba(255,90,31,0.45)';
    ctx.fillRect(xAt(run), my, xAt(1) - xAt(run), mh);
    ctx.fillRect(xAt(-1), my, xAt(-run) - xAt(-1), mh);
    // fill to current x
    const x = clamp(input.x || 0, -1, 1);
    ctx.fillStyle = input.mode === 'run' ? ACCENT : '#ffffff';
    ctx.fillRect(Math.min(cx, xAt(x)), my + 3, Math.abs(xAt(x) - cx), mh - 6);
    // ticks
    ctx.fillStyle = '#ffffff';
    ctx.font = `600 10px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    for (const [v, t] of [[0, ''], [dead, 'walk'], [-dead, 'walk'], [run, 'run'], [-run, 'run']]) {
      ctx.fillRect(xAt(v) - 1, my - 5, 2, mh + 10);
      if (t && mw > 260) ctx.fillText(t, xAt(v), my - 6);
    }
    // knob
    ctx.fillStyle = input.mode === 'run' ? ACCENT : '#ffffff';
    ctx.beginPath(); ctx.arc(xAt(x), my + mh / 2, 8, 0, TAU); ctx.fill();
    ctx.strokeStyle = '#1b1f24'; ctx.lineWidth = 2; ctx.stroke();
    ctx.textBaseline = 'top'; ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillText(`stick x ${x >= 0 ? '+' : ''}${x.toFixed(2)}`, cx, my + mh + 5);

    if (inputMissing || !input.connected) {
      ctx.font = `600 ${clamp(W * 0.03, 12, 15)}px ${FONT}`;
      ctx.textAlign = 'right'; ctx.textBaseline = 'top';
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.fillText(inputMissing ? 'input.js not loaded' : 'no controller — use arrow keys', W - pad, pad + 4);
    }
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }

  function render() {
    if (!ctx || W < 2) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const groundY = Math.round(H * 0.74);
    const scale = clamp((groundY * 0.62) / 170, 0.55, 2.4);
    const look = clamp(vAct * 0.25, -W * 0.18 / scale, W * 0.18 / scale);
    camX += (px[PELV] + look - camX) * 0.08;
    drawBackground(scale, groundY);
    drawGround(scale, groundY);
    drawFigure(scale, groundY);
    drawHUD();
  }

  // ---------- input ----------
  function readInput() {
    const s = SI();
    if (!s || typeof s.read !== 'function') { inputMissing = true; return { connected: false, source: 'none', id: '', axis: -1, x: 0, mode: 'idle', speed: 0 }; }
    try {
      const r = s.read() || {};
      return {
        connected: !!r.connected, source: r.source || 'none', id: r.id || '', axis: r.axis ?? -1,
        x: Number.isFinite(r.x) ? r.x : 0, mode: r.mode === 'walk' || r.mode === 'run' ? r.mode : 'idle',
        speed: Number.isFinite(r.speed) ? r.speed : 0,
      };
    } catch (e) {
      return { connected: false, source: 'none', id: '', axis: -1, x: 0, mode: 'idle', speed: 0 };
    }
  }

  // ---------- boot ----------
  const controls = document.getElementById('controls');
  if (SI() && typeof SI().init === 'function') {
    try { SI().init(controls); } catch (e) {
      if (controls) controls.textContent = 'Controller panel failed to start: ' + e.message;
    }
  } else {
    inputMissing = true;
    if (controls) {
      controls.innerHTML = '<p class="warn">The controller module (input.js) did not load, so the stick cannot be read. The figure will just stand.</p>';
    }
  }

  resetPose(0);
  if (canvas) {
    resize();
    if ('ResizeObserver' in window) new ResizeObserver(resize).observe(canvas.parentElement);
    else addEventListener('resize', resize);
  }

  let acc = 0, last = performance.now();
  function frame(now) {
    let dt = (now - last) / 1000; last = now;
    if (!(dt > 0)) dt = 0;
    acc += Math.min(dt, 0.1);
    input = readInput();
    while (acc >= DT) { step(DT); acc -= DT; }
    render();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  window.__game = {
    // hipY is the hip's height above the ground in world px (positive = up).
    state() {
      return {
        mode: input.mode, x: input.x, hipX: px[PELV], hipY: -py[PELV], velX: vAct,
        fallen: phase !== 'up', face, phase,
      };
    },
  };
}
