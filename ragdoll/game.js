// Ragdoll walker v2: Verlet ragdoll + procedural gait. The right stick sets his speed
// (continuously), the left stick moves his centre of mass: down = crouch, up = tall,
// sideways = lean, read relative to where he is going. See CONTRACT.md.
{
  'use strict';

  // ---------- constants ----------
  const DT = 1 / 120;          // fixed physics step
  const ITER = 6;              // constraint iterations per step
  const G = 1100;              // gravity, world px/s^2 (figure is ~175 px tall)
  const STAND_H = 83;          // pelvis height when standing normally (knees softly bent)
  const VMAX = 400;            // full right stick, normal height, no lean (px/s)
  const VCAP = 1.12;           // leaning into a full sprint can reach this fraction of VMAX
  const ACCEL = 560, DECEL = 850; // command velocity ramp, px/s^2 (lean changes these)
  const CROUCH_DROP = 0.45;    // deepest crouch lowers the hips by this fraction
  const TOE_RISE = 8;          // standing tall: heels this far off the ground
  const TALL_RISE = 9;         // ...and the hips this much higher
  const CATCH_AT = 0.8;        // standing still: lean past this and he takes a catch step
  const CATCH_MAX = 2;         // ...at most this many; still past it after that, he falls
  const FALL_HOLD = 0.35;      // seconds of balance past the limit before he goes over
  const STOP_AT = 0.7;         // stick released / reversed above this fraction of VMAX = hard stop
  const STUMBLE_T = 0.65;      // a hard stop without leaning back: stumbling steps, then down
  const LIE_TIME = 1.5;        // seconds lying limp before getting up
  const GRACE = 0.5;           // seconds after getting up before lean can floor him again
  const ACCENT = '#ff5a1f';

  const SI = () => window.StickInput;

  // ---------- body ----------
  const LEN = { neck: 18, torso: 56, thigh: 42, shin: 42, foot: 16, upper: 30, fore: 28 };
  const LEG = LEN.thigh + LEN.shin;
  const HEAD = 0, NECK = 1, PELV = 2, KA = 3, AA = 4, TA = 5, KB = 6, AB = 7, TB = 8,
    EA = 9, HA = 10, EB = 11, HB = 12, N = 13;
  const px = new Float64Array(N), py = new Float64Array(N);
  const ox = new Float64Array(N), oy = new Float64Array(N);
  const tx = new Float64Array(N), ty = new Float64Array(N);   // muscle targets
  const ptx = new Float64Array(N), pty = new Float64Array(N); // previous targets
  const fx = new Float64Array(N), fy = new Float64Array(N);   // accelerations
  const tone = new Float64Array(N);                           // per-point strength while limp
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
    [NECK, PELV, KA, PI - 2.3, PI + 0.6], [NECK, PELV, KB, PI - 2.3, PI + 0.6], // hips (lo = flexion)
    [KA, AA, TA, PI / 2 - 0.45, PI / 2 + 1.0], [KB, AB, TB, PI / 2 - 0.45, PI / 2 + 1.0], // ankles
    [PELV, NECK, HEAD, PI - 0.6, PI + 0.6],                                     // neck
  ];

  // ---------- sim state ----------
  let face = 1, faceS = 1;     // facing, and the smoothed facing the pose turns through
  let vCmd = 0, vAct = 0, aCmd = 0, des = 0, phi = 0, runB = 0, sprintB = 0, gaitAmt = 0, strength = 1;
  let phase = 'up';            // 'up' | 'fallen' | 'rising'
  let phaseT = 0, simTime = 0, haveTargets = false;
  let flipT = 0, base = 0, fallSpeed = 0, shiftX = 0;
  // centre-of-mass control: the body follows the stick dot through these (smoothed)
  let comXs = 0, comYs = 0, balance = 0, overT = 0, graceT = 0, fallDir = null, leanArmed = true;
  let catchT = 0, catchCool = 0, catchDir = 1, catchCount = 0, hipLP = STAND_H;
  // hard stop from speed: 0 none, 1 stumbling, 2 skidding (leaning back into it)
  let stopState = 0, stopT = 0, stopDir = 1, skidAmt = 0, stumbleAmt = 0;
  // limp fall and get-up
  let fallToneT = 0, slipT = 0, lieT = 0, riseStage = 0, riseStageT = 0, riseLean = 0, riseH = 0, kneelAmt = 0;
  // gait parameters, worked out once per step and shared with the pose
  let cad = 0.6, contactD = 0.62, lift = 7, strideK = 1;
  // the automatic part of his torso lean (gait, squat, acceleration) and how much lean one unit
  // of stick gives: used to report the body's own COM offset in stick units
  let autoLean = 0, leanGain = 0.3, comBodyLP = 0;
  const NO_INPUT = { connected: false, source: 'none', id: '', mx: 0, cx: 0, cy: 0, mode: 'idle', raw: null };
  let input = NO_INPUT;
  let inputMissing = false;
  const contact = new Uint8Array(N);

  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = t => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
  const approach = (v, target, maxStep) => v + clamp(target - v, -maxStep, maxStep);
  const crouchOf = y => Math.max(0, -y);   // 0..1 from the smoothed height dot
  const tallOf = y => Math.max(0, y);
  const sgn = v => (v < 0 ? -1 : 1);

  // Speed is continuous in the stick: |x| * VMAX, scaled by height and by lean relative to
  // the way the stick points: leaning in drives him faster, leaning away brakes.
  function targetSpeed(mx) {
    if (!mx) return 0;
    const dir = mx < 0 ? -1 : 1;
    const c = crouchOf(comYs), t = tallOf(comYs);
    const hf = c > 0 ? 1 - 0.45 * c : 1 + 0.08 * t;
    const rel = comXs * dir;
    const lf = rel >= 0 ? 1 + 0.45 * rel : 1 + 0.5 * rel;
    return dir * Math.min(Math.abs(mx) * lf, VCAP) * VMAX * hf;
  }

  // Foot placement relative to the gait anchor (forward = +x along facing, y up = negative).
  // heel: 0..1, toes up at touch-down (leaning back = heels first). sp: sprint amount.
  function footRel(p, L, D, lift, r, heel, sp, kk) {
    p = ((p % 1) + 1) % 1;
    if (p < D) {
      const u = p / D;
      return [L / 2 - u * L, 0, -heel * 0.55 * (1 - smooth(u / 0.35))];
    }
    const u = (p - D) / (1 - D);
    const e = (1 - Math.cos(PI * u)) / 2;
    const s = Math.sin(PI * u);
    // running: heel kicks back early in swing, knee drives forward late
    const early = Math.sin(PI * clamp(u * 1.7, 0, 1));
    const kick = r * kk * (14 + 6 * sp) * early * (1 - u);
    const ys = Math.sin(PI * Math.pow(u, lerp(1, 0.75, r)));
    const pitch = 0.35 * s * (1 - heel) - heel * 0.55 * smooth((u - 0.55) / 0.45);
    return [-L / 2 + e * L - kick, -lift * ys - r * kk * (16 + 5 * sp) * early, pitch];
  }

  // Knee position for a hip and ankle. fs is the smoothed facing (-1..1): the knee bends
  // toward it, and passes through the middle while he turns instead of snapping across.
  function legIK(hx, hy, ax_, ay_, fs) {
    let dx = ax_ - hx, dy = ay_ - hy;
    let d = Math.hypot(dx, dy) || 1e-6;
    const maxD = LEG - 0.5;
    if (d > maxD) { dx *= maxD / d; dy *= maxD / d; d = maxD; }
    d = Math.max(d, 12);
    const a = Math.acos(clamp((LEN.thigh * LEN.thigh + d * d - LEN.shin * LEN.shin) / (2 * LEN.thigh * d), -1, 1));
    const base_ = Math.atan2(dy, dx);
    const w = (fs + 1) / 2;
    const k1x = Math.cos(base_ - a), k1y = Math.sin(base_ - a);   // facing right
    const k2x = Math.cos(base_ + a), k2y = Math.sin(base_ + a);   // facing left
    return [hx + lerp(k2x, k1x, w) * LEN.thigh, hy + lerp(k2y, k1y, w) * LEN.thigh];
  }

  // crouch actually used by the body: he can't squat all the way down while running
  function crouchEff() { return Math.min(crouchOf(comYs), 1 - 0.2 * runB - 0.08 * gaitAmt); }

  function hipTarget() {
    return STAND_H * (1 - CROUCH_DROP * crouchEff()) + TALL_RISE * tallOf(comYs) * (1 - 0.5 * gaitAmt);
  }

  // Where the pelvis sits over the feet (world px, + = right): lean shifts it, a squat sits back,
  // a skid sits back over the braking feet.
  function bodyShift() {
    const mv = gaitAmt, c = crouchEff();
    const cx = phase === 'up' ? comXs : 0;
    return cx * lerp(15, 9, mv) - faceS * c * 13 * (1 - 0.5 * mv) - face * 10 * skidAmt;
  }

  function computeTargets() {
    const t = simTime;
    const hx = px[PELV], hy = py[PELV];
    const mv = gaitAmt, idle = 1 - mv, r = runB, sp = sprintB;
    const s = Math.abs(vCmd) / VMAX;
    const up = phase === 'up';
    const cx = up ? comXs : 0;
    const fs = faceS, fsg = sgn(fs) * Math.max(Math.abs(fs), 0.3);
    const crouch = crouchEff(), tall = tallOf(comYs);
    const rel = cx * face * mv;                 // lean relative to travel while moving
    const back = Math.max(0, -rel);
    const backAny = Math.max(0, -cx * face);    // also when standing
    const vG = vCmd * face;
    const f = cad, D = contactD;
    const L = clamp(vG / Math.max(f, 0.3) * D, -60, 160) * (1 - 0.7 * skidAmt);

    // torso & head; lean is world-signed (+ = toward +x)
    const auto = mv * (lerp(0.05, 0.24, r) + 0.12 * sp)
      + crouch * 0.5 * (1 - 0.3 * mv) * (1 - backAny)
      + clamp((vCmd - vAct) * face * 0.0012, -0.15, 0.15)
      + 0.5 * stumbleAmt;
    leanGain = lerp(0.3, 0.62, mv);
    autoLean = fs * auto;
    let lean = autoLean + cx * leanGain + idle * Math.sin(t * 0.9) * 0.025;
    lean = clamp(lean, -1.05, 1.15);
    if (phase === 'rising') lean = riseLean;
    const breathe = idle * Math.sin(t * 1.7) * 1.3 * (1 - 0.7 * crouch);
    tx[NECK] = hx + Math.sin(lean) * LEN.torso; ty[NECK] = hy - Math.cos(lean) * LEN.torso + breathe;
    // head keeps looking ahead: follows a forward lean, stays more upright leaning back
    const hl = lean * (lean * fs > 0 ? 1.12 : 0.7) + idle * Math.sin(t * 0.6) * 0.04;
    tx[HEAD] = tx[NECK] + Math.sin(hl) * LEN.neck; ty[HEAD] = ty[NECK] - Math.cos(hl) * LEN.neck;

    // pelvis height (needed for the leg reach below)
    const bob = mv * ((1 - r) * 2.2 * (1 + Math.cos(TAU * 2 * phi)) / 2 + r * 3 * Math.cos(TAU * 2 * (phi - 0.1)));
    const turning = 1 - smooth(Math.abs(fs) / 0.5);       // mid-turn: knees soften, hips drop
    let h = hipTarget() - mv * r * 5 * (1 - crouch) - bob * (1 - 0.4 * crouch)
      - idle * (1 + Math.sin(t * 1.7)) * 0.6 * (1 - 0.7 * crouch) - 9 * turning - 8 * skidAmt;
    if (phase === 'rising') h = riseH;
    tx[PELV] = hx; ty[PELV] = -h;

    // legs; low hips can't kick the heel up behind without dragging the knee, so less kick
    const kickK = lerp(0.2, 1, smooth((hipTarget() - 48) / 30));
    const legs = [[KA, AA, TA, phi, 1], [KB, AB, TB, phi + 0.5, -1]];
    for (const [k, a, to, p, side] of legs) {
      const [gx, gy, pitch] = footRel(p, L, D, lift, r, back, sp, kickK);
      // standing: a slightly wider stance when shifting weight; the foot on the far side unweights
      const worldSide = fs * side;
      const unweight = idle * Math.max(0, -worldSide * cx);
      const standX = side * (6 + 8 * Math.abs(cx) + 4 * crouch);
      const fyr = gy * mv;
      const heelUp = TOE_RISE * tall * (1 - 0.5 * mv) + 7 * unweight;
      let axw = base + lerp(fs * standX, face * (gx + r * 6 + 14 * skidAmt), mv);
      let ayw = -4 - heelUp + fyr;
      if (phase === 'rising') {
        // kneel: feet tucked behind the hips, then step under them to stand
        axw = lerp(axw, base - face * 22, kneelAmt);
      }
      // never reach further than a nearly straight leg: low hips take shorter steps
      const vert = h + ayw;                                // hip height above the foot
      const reach = Math.sqrt(Math.max(36, (0.97 * LEG) ** 2 - vert * vert));
      axw = clamp(axw, hx - reach, hx + reach);
      tx[a] = axw; ty[a] = ayw;
      const standPitch = Math.asin(clamp(heelUp / LEN.foot, 0, 0.95));
      const pt = pitch * mv + standPitch;
      tx[to] = axw + fsg * Math.cos(pt) * LEN.foot;
      ty[to] = Math.min(ayw + Math.sin(pt) * LEN.foot, -2) + (fyr === 0 && pt >= 0 ? 2 : 0);
      if ((px[to] - px[a]) * fsg < 3 && Math.abs(fs) > 0.3) { // foot still points the old way after a turn: swing the toe over the top
        tx[to] = px[a] + fsg * 6; ty[to] = py[a] - LEN.foot;
      }
      const [kx, ky] = legIK(hx, phase === 'rising' ? -h : hy, axw, ayw, fs);
      tx[k] = kx; ty[k] = ky;
    }

    // arms (opposite to legs): about +-30 deg at a walk, a bent-elbow pump at a sprint
    const amp = mv * lerp(0.25 + 0.3 * s, 0.85, r) * (1 + 0.3 * sp) * (1 + 0.6 * stumbleAmt);
    const bend = lerp(0.25 + mv * 0.15, 1.5, r);
    const nx = tx[NECK], ny = ty[NECK];
    const leanF = lean * fs;
    const arms = [[EA, HA, phi, 1], [EB, HB, phi + 0.5, -1]];
    for (const [e, h_, p, side] of arms) {
      const sg = Math.min(1.15, -amp * Math.cos(TAU * (p - 0.05)) + idle * (0.06 + Math.sin(t * 1.7 + side) * 0.03)
        + leanF * 0.25 - mv * (1 - r) * 0.05
        + crouch * 0.9 * (1 - 0.5 * mv)       // squat: arms reach forward as a counterweight
        + back * 0.45 + 0.5 * skidAmt);        // leaning back / skidding: arms come forward
      let ex = nx + fsg * Math.sin(sg) * LEN.upper, ey = ny + Math.cos(sg) * LEN.upper;
      const fa = sg + bend + (r * 0.25 * Math.cos(TAU * p)) + crouch * 0.3;
      let hx_ = ex + fsg * Math.sin(fa) * LEN.fore, hy_ = ey + Math.cos(fa) * LEN.fore;
      if (phase === 'rising' && kneelAmt > 0) {
        // hands on the ground in front of the shoulders
        const gx_ = nx + face * 10, gy_ = -3;
        hx_ = lerp(hx_, gx_, kneelAmt); hy_ = lerp(hy_, gy_, kneelAmt);
        ex = lerp(ex, (nx + gx_) / 2 - face * 4, kneelAmt); ey = lerp(ey, (ny + gy_) / 2, kneelAmt);
      }
      tx[e] = ex; ty[e] = ey; tx[h_] = hx_; ty[h_] = hy_;
    }
  }

  // Forward fall: arms reach out ahead and down so the hands land first.
  function fallArmTargets() {
    const dir = fallDir === 'back' ? -face : face;
    const nx = px[NECK], ny = py[NECK];
    for (const [e, h] of [[EA, HA], [EB, HB]]) {
      const hxT = nx + dir * 34, hyT = Math.min(-3, ny + 50);
      tx[h] = hxT; ty[h] = hyT;
      tx[e] = (nx + hxT) / 2 + dir * 4; ty[e] = (ny + hyT) / 2;
    }
  }

  function resetPose(x) {
    for (let i = 0; i < N; i++) { px[i] = x; py[i] = -hipTarget(); }
    simTime = 0; gaitAmt = 0; runB = 0; sprintB = 0; base = x; faceS = face; shiftX = bodyShift();
    computeTargets();
    // run the IK a couple of times from the pelvis outward
    for (let n = 0; n < 3; n++) {
      for (let i = 0; i < N; i++) if (i !== PELV) { px[i] = tx[i]; py[i] = ty[i]; }
      py[PELV] = ty[PELV];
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
    const limp = phase === 'fallen';
    for (let li = 0; li < LIMITS.length; li++) {
      const [a, b, c, lo0, hi] = LIMITS[li];
      let lo = lo0;
      // limp knees keep a slight bend, so a loaded leg folds instead of propping him up straight
      if (li < 2 && limp) lo = PI + 0.3;
      // falling forward the hips fold no more than ~90 deg: he topples over his feet like a plank
      // instead of jackknifing into a pike on his head
      if (li === 4 || li === 5) if (limp && fallDir === 'forward') lo = PI - 1.6;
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

  function dampSpin(k) {
    let m = 0, cx = 0, cy = 0, vx = 0, vy = 0;
    for (let i = 0; i < N; i++) {
      const mi = 1 / invM[i]; m += mi;
      cx += px[i] * mi; cy += py[i] * mi; vx += (px[i] - ox[i]) * mi; vy += (py[i] - oy[i]) * mi;
    }
    cx /= m; cy /= m; vx /= m; vy /= m;
    let L = 0, I = 0;
    for (let i = 0; i < N; i++) {
      const mi = 1 / invM[i], rx = px[i] - cx, ry = py[i] - cy;
      L += mi * (rx * (py[i] - oy[i] - vy) - ry * (px[i] - ox[i] - vx));
      I += mi * (rx * rx + ry * ry);
    }
    if (I < 1e-6) return;
    const w = k * L / I;     // per-step angular velocity to remove
    for (let i = 0; i < N; i++) {
      const rx = px[i] - cx, ry = py[i] - cy;
      ox[i] -= w * ry; oy[i] += w * rx;   // v -= w x r
    }
  }

  function torsoAngle() { return Math.atan2(px[NECK] - px[PELV], -(py[NECK] - py[PELV])); }

  // dir: 'forward' = head goes the way he faces (faceplant), 'back' = onto his back
  function fall(dir) {
    phase = 'fallen'; phaseT = 0; flipT = 0; overT = 0; catchT = 0; catchCount = 0;
    stopState = 0; stopT = 0; skidAmt = 0; stumbleAmt = 0;
    fallDir = dir; lieT = 0;
    fallToneT = dir === 'forward' ? 0.5 : 0;
    // Go limp at once: the muscles and the gait anchor must not push on the way out.
    strength = 0; base = px[PELV];
    // Whole body keeps the pelvis' current momentum (no fling); limbs that were swinging
    // faster than the body are brought back to it.
    const vb = (px[PELV] - ox[PELV]) / DT;
    fallSpeed = Math.max(Math.abs(vb), 60);
    for (let i = 0; i < N; i++) ox[i] = px[i] - vb * DT;
    // upper body tips over the way he is falling, the feet go the other way
    const headDir = dir === 'back' ? -face : face;
    const push = dir === 'back' ? 70 : 50;
    for (const i of [HEAD, NECK, EA, EB, HA, HB]) ox[i] -= headDir * push * DT;
    for (const i of [AA, AB, TA, TB]) ox[i] += headDir * push * DT;
    // faceplant: knees give way (forward and down, the way they bend) so the legs fold instead
    // of locking into a straight strut that props him up on his head. Not when going over
    // backwards: that would fold him down onto his heels instead of onto his back.
    if (dir === 'forward') for (const i of [KA, KB]) { ox[i] -= face * 70 * DT; oy[i] -= 50 * DT; }
    else {
      // going over backwards: the feet slip out forward (instead of planting and vaulting his
      // hips up over them), hips drop back behind the heels, knees soften a little
      slipT = 0.4;
      for (const i of [AA, AB, TA, TB]) ox[i] += headDir * 60 * DT;
      ox[PELV] -= headDir * 60 * DT;
      for (const i of [KA, KB]) { ox[i] -= face * 25 * DT; oy[i] -= 20 * DT; }
    }
  }

  // How far his centre of mass is past what the current speed can hold up, as a ratio
  // (>= 1 = past the limit), and which way: 1 forward, -1 back (relative to his facing).
  function computeBalance(stickIdle, lean = comXs) {
    const c = crouchEff(), t = tallOf(comYs);
    const steady = 1 + 0.2 * c - 0.1 * t;           // low hips are steadier, tiptoes less so
    if (stickIdle) {
      // standing: weight over one foot; past CATCH_AT he steps (and after CATCH_MAX steps, falls)
      return [Math.abs(lean) / (CATCH_AT + 0.25) / steady, sgn(lean * face)];
    }
    const s = Math.abs(vCmd) / VMAX;
    const acc = aCmd * face;                          // + = speeding up the way he faces
    const rel = lean * face;
    const limF = (0.45 + 1.0 * s + clamp(acc / 1500, 0, 0.35)) * steady;   // forward lean needs speed
    const limB = (1.2 - 0.75 * s + clamp(-acc / 1500, 0, 0.4)) * steady;   // back lean needs slowing
    return rel >= 0 ? [rel / limF, 1] : [-rel / limB, -1];
  }

  function step(dt) {
    simTime += dt;
    phaseT += dt;
    const up = phase === 'up';

    // the body follows the left-stick dot
    comXs += (input.cx - comXs) * Math.min(1, dt * 8);
    comYs += (input.cy - comYs) * Math.min(1, dt * 5);

    const stickIdle = input.mx === 0;
    des = up ? targetSpeed(input.mx) : 0;

    // ---- standing catch steps: at most CATCH_MAX, never turning him round ----
    if (catchT > 0 && catchT - dt <= 0) catchCool = 0.3;   // settle onto the new foot before the next one
    catchT = Math.max(0, catchT - dt);
    catchCool = Math.max(0, catchCool - dt);
    let catchFall = 0;
    if (up && stickIdle) {
      const over = Math.abs(comXs) > CATCH_AT;
      if (Math.abs(comXs) < CATCH_AT - 0.15) catchCount = 0;
      if (catchT <= 0 && catchCool <= 0 && over && Math.abs(vCmd) < 30 && leanArmed && graceT <= 0) {
        if (catchCount >= CATCH_MAX) catchFall = sgn(comXs * face);
        else { catchT = 0.42; catchDir = sgn(comXs); catchCount++; }
      }
      // first shift the hips over the stance foot, then step
      if (catchT > 0 && catchT < 0.34) des = catchDir * (50 + 70 * clamp((Math.abs(comXs) - CATCH_AT) / (1 - CATCH_AT), 0, 1));
    } else if (!stickIdle) { catchT = 0; catchCount = 0; }

    // ---- hard stop from speed: latch, then skid (leaning back) or stumble and go down ----
    const backNow = -sgn(vAct) * (Math.abs(input.cx) > Math.abs(comXs) ? input.cx : comXs);
    if (up && stopState === 0 && Math.abs(vAct) > STOP_AT * VMAX && des * sgn(vAct) < 40) {
      stopState = 1; stopT = 0; stopDir = sgn(vAct);
    }
    if (stopState) {
      stopT += dt;
      if (!up || des * stopDir > 0.5 * Math.abs(vCmd)) stopState = 0;          // pushed on again
      else if (backNow >= 0.3) stopState = 2;                                   // leaning back: skid
      else if (stopState === 2 && backNow < 0.15) { stopState = 1; stopT = Math.min(stopT, 0.3); }
      if (stopState && Math.abs(vCmd) < 50) stopState = 0;                      // stopped
    }
    skidAmt = approach(skidAmt, stopState === 2 ? 1 : 0, dt * 6);
    stumbleAmt = stopState === 1 ? smooth(stopT / STUMBLE_T) : approach(stumbleAmt, 0, dt * 4);

    // ---- ramp the command; leaning into the run charges, leaning back brakes ----
    const travel = Math.sign(des) || Math.sign(vCmd) || face;
    const rel = comXs * travel;
    const fwd = Math.max(0, rel), back = Math.max(0, -rel);
    const speedingUp = Math.abs(des) > Math.abs(vCmd) && (Math.sign(des) === Math.sign(vCmd) || vCmd === 0);
    const crouch = crouchEff();
    let rate = speedingUp ? (ACCEL + 900 * fwd - 250 * back) * (1 - 0.25 * crouch) : DECEL + 1000 * back;
    if (stopState === 1) rate = 300;          // stumbling: momentum carries him on
    else if (stopState === 2) rate = 1500;    // skidding: hard braking
    const prevV = vCmd;
    vCmd += clamp((stopState ? 0 : des) - vCmd, -rate * dt, rate * dt);
    aCmd += ((vCmd - prevV) / dt - aCmd) * Math.min(1, dt * 8);

    // ---- facing: turn only once he has stopped going the other way ----
    const oldFace = face;
    if (up && !stickIdle && !stopState) {
      if (Math.abs(vCmd) > 12) face = sgn(vCmd);
      else if (Math.abs(input.mx) > 0.05 && des !== 0 && sgn(des) !== face && vCmd * des >= 0) face = sgn(des);
    }
    if (face !== oldFace) flipT = 0.3;
    flipT = Math.max(0, flipT - dt);
    faceS = approach(faceS, face, dt / 0.15);   // a full turn (2 units) takes ~0.3 s

    const vx = (px[PELV] - ox[PELV]) / dt;
    vAct += (vx - vAct) * Math.min(1, dt * 10);

    // ---- gait: every parameter blends continuously with speed (no walk/run switch) ----
    const spd = Math.abs(vCmd), s = spd / VMAX;
    runB += (smooth((s - 0.2) / 0.8) - runB) * Math.min(1, dt * 6);
    sprintB += (smooth((s - 0.65) / 0.35) - sprintB) * Math.min(1, dt * 6);
    gaitAmt += (clamp(spd / 25, 0, 1) - gaitAmt) * Math.min(1, dt * 8);
    if (!up) gaitAmt = 0;
    const relG = comXs * face * gaitAmt;
    const fwdG = Math.max(0, relG), backG = Math.max(0, -relG);
    // low hips take shorter, quicker steps
    strideK = 0.35 + 0.65 * clamp(hipTarget() / STAND_H, 0.5, 1.1);
    cad = (0.6 + 0.75 * Math.pow(s, 0.7)) * (1 - 0.14 * relG) / strideK * (1 + 0.25 * stumbleAmt) * (1 - 0.8 * skidAmt);
    contactD = clamp(0.62 - 0.30 * runB - 0.06 * sprintB + 0.05 * backG - 0.03 * fwdG, 0.26, 0.68);
    lift = lerp(6 + 22 * s, 28, runB) * (1 + 0.3 * sprintB) * (1 + 0.25 * fwdG - 0.3 * backG) * (1 - 0.3 * crouch);
    if (gaitAmt > 0.02) phi = (phi + cad * dt) % 1;

    // ---- muscle strength, lying, getting up ----
    let sT = 1;
    if (phase === 'fallen') {
      sT = 0;
      // the lying time starts once he is actually down and nearly still
      if (-py[PELV] < 42 && Math.abs(vx) < 40) lieT += dt;
      if (lieT > LIE_TIME * 0.7 || phaseT > LIE_TIME + 2.5) {
        phase = 'rising'; phaseT = 0; vCmd = 0; aCmd = 0;
        // stand up facing the stick if it is held, else toward his feet after a back fall
        // and toward his head after a faceplant
        const ta = torsoAngle();
        const feet = (px[AA] + px[AB]) / 2 - px[PELV], head = px[HEAD] - px[PELV];
        let nf = face;
        if (Math.abs(input.mx) > 0.05) nf = sgn(input.mx);
        else if (fallDir === 'back') { if (Math.abs(feet) > 30) nf = sgn(feet); }
        else if (Math.abs(head) > 10) nf = sgn(head);
        if (nf !== face) { face = nf; flipT = 0.3; }
        riseStage = 0; riseStageT = 0; riseLean = clamp(ta, -PI, PI); riseH = Math.max(-py[PELV], 8);
        kneelAmt = 1;
      }
    } else if (phase === 'rising') {
      sT = smooth(phaseT / 0.6);   // muscles come back gradually: no snap onto the knees
      riseStageT += dt;
      // stage 0: onto hands and knees; stage 1: stand. Torso turns <= 4 rad/s, hips rise <= 150 px/s.
      const goalLean = riseStage === 0 ? face * 1.2 : face * 0.06;
      const goalH = riseStage === 0 ? 36 : hipTarget();
      // standing up from hands and knees moves the hips forward over the feet: take it gently
      riseLean = approach(riseLean, goalLean, (riseStage === 0 ? 4 : 2.2) * dt);
      riseH = approach(riseH, goalH, (riseStage === 0 ? 80 : 100) * dt);
      if (riseStage === 1) kneelAmt = 1 - smooth((riseH - 36) / Math.max(1, hipTarget() - 36));
      if (riseStage === 0 && riseStageT > 0.4 && Math.abs(riseLean - goalLean) < 0.15 && Math.abs(riseH - goalH) < 4) {
        riseStage = 1; riseStageT = 0;
      } else if (riseStage === 1 && riseStageT > 0.6 && Math.abs(riseH - goalH) < 3 && Math.abs(torsoAngle()) < 0.3) {
        phase = 'up'; phaseT = 0; fallDir = null; graceT = GRACE; overT = 0; kneelAmt = 0;
        leanArmed = false; // the lean must come back under the limit once before it can floor him again
        comXs = 0;         // ease back into whatever lean the stick is holding
      }
    }
    strength += (sT - strength) * Math.min(1, dt * (sT < strength ? 25 : 12));
    const st = strength;

    shiftX += (bodyShift() - shiftX) * Math.min(1, dt * 10);
    if (phase === 'up') {
      // anchor moves with the command and drifts onto the body; once stopped it settles fast
      // so a stop doesn't spring him back
      // (and once he is standing still it holds, so the feet stay planted)
      const settle = des !== 0 ? 3 : Math.abs(vCmd) > 1 && Math.abs(vCmd) < 40 ? 12 : vCmd === 0 ? 0.5 : 3;
      base += vCmd * dt + clamp(px[PELV] - shiftX - base, -40, 40) * settle * dt;
      if (prevV !== 0 && vCmd === 0 && des === 0) base = px[PELV] - shiftX;   // just stopped: plant here
    } else base = px[PELV];
    computeTargets();
    if (!haveTargets) { for (let i = 0; i < N; i++) { ptx[i] = tx[i]; pty[i] = ty[i]; } haveTargets = true; }

    // limp tone: falling forward, the arms reach out to catch him
    tone.fill(0);
    if (phase === 'fallen' && fallToneT > 0) {
      fallToneT = Math.max(0, fallToneT - dt);
      fallArmTargets();
      const k = 0.4 * smooth(fallToneT / 0.15);
      tone[EA] = tone[HA] = tone[EB] = tone[HB] = k;
    }

    for (let i = 0; i < N; i++) {
      const vxi = (px[i] - ox[i]) / dt, vyi = (py[i] - oy[i]) / dt;
      let ax = 0, ay = G;
      if (i === PELV) {
        const goal = phase === 'up' ? base + shiftX : base;
        // standing still he plants himself: a firmer hold over the feet, so a squat or a stop
        // doesn't sway or creep
        const still = phase === 'up' && des === 0 && vCmd === 0 && catchT <= 0 ? 1 : 0;
        ax = st * ((14 + 20 * still) * (vCmd - vxi) + (40 + 110 * still) * clamp(goal - px[i], -30, 30));
        ay += st * (1300 * (ty[i] - py[i]) - 65 * vyi) - st * G;
      } else {
        const si = Math.max(st, tone[i]);
        const [kp, kd] = GAIN[i];
        const vtx = clamp((tx[i] - ptx[i]) / dt, -900, 900), vty = clamp((ty[i] - pty[i]) / dt, -900, 900);
        ax = si * (kp * (tx[i] - px[i]) + kd * (vtx - vxi));
        ay += si * (kp * (ty[i] - py[i]) + kd * (vty - vyi)) - st * G;
      }
      fx[i] = ax; fy[i] = ay;
      ptx[i] = tx[i]; pty[i] = ty[i];
    }
    if (phase !== 'up') {
      // muscles are internal forces: no net horizontal push while limp or getting up
      let m = 0, sum = 0;
      for (let i = 0; i < N; i++) { m += 1 / invM[i]; sum += fx[i] / invM[i]; }
      for (let i = 0; i < N; i++) fx[i] -= sum / m;
    }
    const pelvX0 = px[PELV];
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
    slipT = Math.max(0, slipT - dt);
    for (let i = 0; i < N; i++) {
      if (!contact[i] && py[i] < -RAD[i] - 0.5) continue;
      let fr = limp ? Math.max(FRIC[i], 0.2) : FRIC[i];
      if (limp && slipT > 0 && i >= AA && i <= TB && i !== KB) fr = 0.02;   // feet sliding out
      const v = px[i] - ox[i]; ox[i] = px[i] - v * (1 - fr);
    }
    // Once his head or hands hit the ground, arms and knees soak up the spin: damp the limp
    // body's rotation about its own centre of mass so he lands flat instead of cartwheeling
    // over his head. Linear momentum and the centre are untouched (no fling).
    if (limp && (contact[HEAD] || contact[NECK] || contact[HA] || contact[HB])) dampSpin(1 - Math.exp(-dt * 9));
    if (phase !== 'up') {
      // never let a limp/rising body move faster than it was going when it fell
      const cap = (phase === 'fallen' ? fallSpeed * 1.15 : 90) * dt;
      for (let i = 0; i < N; i++) {
        const v = px[i] - ox[i];
        if (v > cap) ox[i] = px[i] - cap; else if (v < -cap) ox[i] = px[i] + cap;
      }
    }

    if (phase !== 'up') {
      // and the hips themselves never travel faster than that either: constraint and joint-limit
      // corrections can swing the pelvis round (toppling, folding onto the knees); slide the whole
      // body back by the excess, which keeps its shape and velocities, like the ground holding him
      const maxV = (phase === 'fallen' ? Math.max(fallSpeed, 100) * 1.15 : 90) * dt;
      const moved = px[PELV] - pelvX0;
      if (Math.abs(moved) > maxV) {
        const sh = moved - Math.sign(moved) * maxV;
        for (let i = 0; i < N; i++) { px[i] -= sh; ox[i] -= sh; }
      }
    }

    // safety net: if the solver ever blows up, stand him back up
    for (let i = 0; i < N; i++) if (!Number.isFinite(px[i]) || !Number.isFinite(py[i]) || Math.abs(px[i] - px[PELV]) > 400) {
      const x0 = Number.isFinite(px[PELV]) ? px[PELV] : 0;
      resetPose(x0); vCmd = 0; vAct = 0; aCmd = 0; phase = 'up'; strength = 1; fallDir = null;
      stopState = 0; skidAmt = 0; stumbleAmt = 0; return;
    }

    hipLP += (-py[PELV] - hipLP) * Math.min(1, dt * 5);
    // the body's own lean in stick units: torso angle minus the automatic lean
    const bodyLean = phase === 'up' ? (torsoAngle() - autoLean) / leanGain : 0;
    comBodyLP += (clamp(bodyLean, -1.2, 1.2) - comBodyLP) * Math.min(1, dt * 6);

    // ---- balance ----
    if (phase === 'up') {
      graceT = Math.max(0, graceT - dt);
      const [b, dir] = computeBalance(stickIdle);
      // after getting up, lean can floor him again only once the stick has come back under the limit
      if (!leanArmed && computeBalance(stickIdle, input.cx)[0] < 0.8) leanArmed = true;
      if (b >= 1 && leanArmed && graceT <= 0) overT += dt; else overT = Math.max(0, overT - dt * 2);
      // shown balance: up to 0.8 while within the limit; 0.8..1 only while he is actually going over
      let show = 0.8 * Math.min(b, 1);
      if (overT > 0) show = Math.max(show, 0.8 + 0.2 * overT / FALL_HOLD);
      if (stickIdle && catchCount > 0 && Math.abs(comXs) > CATCH_AT) show = Math.max(show, 0.8 + 0.08 * catchCount);
      if (stopState === 1) show = Math.max(show, 0.8 + 0.2 * stopT / STUMBLE_T);
      const ta = torsoAngle();
      if (overT >= FALL_HOLD) fall(dir > 0 ? 'forward' : 'back');
      else if (catchFall) fall(catchFall > 0 ? 'forward' : 'back');
      else if (stopState === 1 && stopT >= STUMBLE_T) fall('forward');
      else if (Math.abs(ta) > 1.4 || -py[PELV] < Math.max(12, hipTarget() - 44)) fall(ta * face > 0 ? 'forward' : 'back');
      balance += (clamp(show, 0, 1) - balance) * Math.min(1, dt * 12);
    } else {
      balance = phase === 'fallen' ? 1 : balance + (0 - balance) * Math.min(1, dt * 4);
    }
  }

  // ---------- state ----------
  function gaitLabel() {
    const s = Math.abs(vCmd) / VMAX;
    if (s < 0.03) return 'idle';
    if (s < 0.25) return 'shuffle';
    if (s < 0.5) return 'walk';
    if (s < 0.75) return 'jog';
    return 'run';
  }

  function getState() {
    const hipY = -py[PELV];
    // crouch from the actual hip height, ignoring the normal dip of a running gait
    const ref = STAND_H - gaitAmt * (runB * 5 + (1 - runB) * 1.1);
    const crouch = hipLP <= ref ? (ref - hipLP) / (STAND_H * CROUCH_DROP) : -(hipLP - ref) / TALL_RISE;
    return {
      mode: input.mode, x: input.mx, hipX: px[PELV], hipY, velX: vAct,
      fallen: phase !== 'up', face, phase,
      speed: clamp(Math.abs(vCmd) / VMAX, 0, 1),
      com: { x: comXs, y: comYs },
      lean: torsoAngle(),
      crouch: clamp(crouch, -1, 1),
      balance: clamp(balance, 0, 1),
      fallDir: phase === 'up' ? null : fallDir,
      // extras (not in the contract): handy for the HUD and tests
      gait: gaitLabel(), targetVel: des, vCmd,
      stop: stopState === 1 ? 'stumble' : stopState === 2 ? 'skid' : null,
      // body's own centre-of-mass offset in stick units (lean minus the automatic running /
      // squat lean, low-passed), so it sits on the stick dot when nothing unusual is happening
      comBody: { x: clamp(comBodyLP, -1, 1), y: clamp(-crouch, -1, 1) },
    };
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
    ctx.lineTo(sx0 - faceS * (10 + Math.abs(vAct) * 0.05) * scale, sy0 + (6 - Math.abs(vAct) * 0.012 + flutter) * scale);
    ctx.stroke();
    // head
    seg([NECK, HEAD], 7, near);
    ctx.fillStyle = near;
    ctx.beginPath(); ctx.arc(X(HEAD), Y(HEAD), 11 * scale, 0, TAU); ctx.fill();
    // eye shows the facing direction
    const ha = Math.atan2(py[HEAD] - py[NECK], px[HEAD] - px[NECK]) + PI / 2;
    const ex = X(HEAD) + (Math.cos(ha) * faceS * 5.5 - Math.sin(ha) * -1.5) * scale;  // eye slides across while he turns
    const ey = Y(HEAD) + (Math.sin(ha) * faceS * 5.5 + Math.cos(ha) * -1.5) * scale;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(ex, ey, 2.2 * scale, 0, TAU); ctx.fill();
    // near side
    seg([PELV, KA, AA], 10, near);
    seg([AA, TA], 6.5, ACCENT);
    seg([NECK, EA, HA], 7.5, near);
  }

  // Fallback when hud.js is missing: just the status word.
  function drawStatusWord(state) {
    const pad = W < 480 ? 12 : 20;
    const names = { idle: 'Standing', shuffle: 'Shuffling', walk: 'Walking', jog: 'Jogging', run: 'Running' };
    let label = names[state.gait] || 'Standing';
    if (phase === 'fallen') label = 'Whoops!';
    else if (phase === 'rising') label = 'Getting up';
    else if (state.crouch > 0.5) label = state.gait === 'idle' ? 'Crouching' : 'Crouch-walking';
    const big = clamp(W * 0.075, 24, 52);
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.font = `800 ${big}px ${FONT}`;
    ctx.fillStyle = 'rgba(10,30,50,0.25)';
    ctx.fillText(label, pad + 2, pad + 3);
    ctx.fillStyle = phase === 'up' ? '#ffffff' : ACCENT;
    ctx.fillText(label, pad, pad);
  }

  let hudFailed = false;
  function render() {
    if (!ctx || W < 2) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // The HUD uses the top-left corner and the bottom ~28% (both corners). Ground line at 70%
    // keeps his feet above that band; he stays near the middle so the corners stay clear.
    const groundY = Math.round(H * 0.7);
    const scale = clamp((groundY * 0.6) / 170, 0.5, 2.4);
    const look = clamp(vAct * 0.2, -W * 0.1 / scale, W * 0.1 / scale);
    camX += (px[PELV] + look - camX) * 0.08;
    drawBackground(scale, groundY);
    drawGround(scale, groundY);
    drawFigure(scale, groundY);
    const state = getState();
    const hud = window.Hud;
    if (hud && typeof hud.draw === 'function' && !hudFailed) {
      ctx.save();
      try { hud.draw(ctx, W, H, input.raw || synthInput(), state); } catch (e) {
        hudFailed = true; console.error('Hud.draw failed', e);
      }
      ctx.restore();
    } else drawStatusWord(state);
    if (inputMissing || !input.connected) {
      ctx.font = `600 ${clamp(W * 0.03, 12, 15)}px ${FONT}`;
      ctx.textAlign = 'right'; ctx.textBaseline = 'top';
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      const pad = W < 480 ? 12 : 20;
      ctx.fillText(inputMissing ? 'input.js not loaded' : 'no controller — use the keys', W - pad, pad + 4);
    }
  }

  // ---------- input ----------
  function synthInput() {
    return {
      connected: input.connected, source: input.source, id: input.id,
      move: { axis: -1, raw: input.mx, x: input.mx }, com: { axisX: -1, axisY: -1, x: input.cx, y: input.cy },
      axis: -1, x: input.mx, speed: Math.abs(input.mx), mode: input.mode,
    };
  }

  function readInput() {
    const s = SI();
    if (!s || typeof s.read !== 'function') { inputMissing = true; return NO_INPUT; }
    try {
      const r = s.read() || {};
      const num = v => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, -1, 1) : 0);
      // v2 has move.x / com.{x,y}; a v1 input.js only has x (and mode 'idle' inside its deadzone)
      let mx;
      if (r.move && typeof r.move === 'object') mx = num(r.move.x);
      else mx = r.mode === 'idle' ? 0 : num(r.x);
      const com = r.com && typeof r.com === 'object' ? r.com : {};
      const mode = r.mode === 'walk' || r.mode === 'run' ? r.mode : (mx === 0 ? 'idle' : Math.abs(mx) < 0.6 ? 'walk' : 'run');
      return {
        connected: !!r.connected, source: r.source || 'none', id: r.id || '',
        mx, cx: num(com.x), cy: num(com.y), mode, raw: r,
      };
    } catch (e) {
      return NO_INPUT;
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
      controls.innerHTML = '<p class="warn">The controller module (input.js) did not load, so the sticks cannot be read. The figure will just stand.</p>';
    }
  }

  input = readInput();
  comYs = input.cy; // start at whatever height the throttle is resting at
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
    state: getState,
    // Test helper (not in the contract): run the physics for `seconds` right now with the
    // current stick input (re-read every step). Returns the state afterwards.
    advance(seconds) {
      const n = Math.max(0, Math.min(Math.round((Number(seconds) || 0) / DT), 120 * 60));
      for (let i = 0; i < n; i++) { input = readInput(); step(DT); }
      camX = px[PELV]; // keep him on screen after a jump in time
      return getState();
    },
  };
}
