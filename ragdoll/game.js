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
  // crouch as felt by his top speed: lags the stick going down, so a quick jump load at a sprint
  // doesn't cost the run-up (holding a crouch still slows him)
  let crouchSpd = 0, crouchHeld = 0;

  // ---------- jump (v3) ----------
  // jst: 0 none, 1 load (quick dip when he isn't crouched yet), 2 push (legs extend), 3 air, 4 land (absorb)
  const JUMP_COOL = 0.25;       // seconds after landing before the next take-off
  const H_MIN = 18, H_MAX = 95; // planned hip rise above normal stance: weakest hop .. full power
  const LAND_OK = 0.45;         // landing within this of upright (rad) is clean
  const LAND_BAIL = 0.8;        // ...within this he stays up but it's hard; past it he bails
  const HARD_V = 500;           // impact (px/s down) above this is a hard landing
  const LAND_H = 80;            // hip height when the legs first reach the ground
  let jst = 0, jT = 0, jPow = 0, jLastCount = null, jCool = 0, jumps = 0, jQueue = 0, jQueuePow = 0.75;
  let jLoadDur = 0.1, jLoadH0 = 0, jLoadH1 = 0, jPushDur = 0.1, jH0 = 0, jHrel = 90, jV0 = 0, jVx = 0, jPitch = 0.6;
  let jLean0 = 0, jArm0 = 0, jSwing = -1, jGoalH = 0, jPushLean0 = 0.5;
  const jToe = [0, 0];
  // air: time, max hip rise, rotation (back-positive: + = backward for his facing), spin rate,
  // open-body spin "momentum", tuck 0..1, legs reaching for the ground 0..1
  let airT = 0, airMaxH = 0, airR = 0, airW = 0, spinL = 0, tuck = 0, reach = 0, airTL = 0;
  let jComOff = 20, airGrab = 0, flipHeld = false, flipTried = false, poseLean = 0, landJudgeT = 0;
  let airTh0 = 0, airTorso = 0, airTorsoPrev = 0, airLeanP = 0, airRot = 0, airSp = 0, takeX = 0;
  // landing: hip height/velocity of the absorb spring, pose crouch from it, planted feet hold
  let lh = 0, lv = 0, landC = 0, landHold = 0, landHoldDur = 0.3, hardT = 0, lastJump = null, landShowT = 0;
  const holdX = [0, 0];
  // target blending across stage switches (stored relative to the pelvis)
  const bx = new Float64Array(N), by = new Float64Array(N);
  let blendT = 0, blendDur = 0;
  // juice
  const parts = [];             // dust puffs, world coords
  let shakeT = 0;
  const NO_INPUT = { connected: false, source: 'none', id: '', mx: 0, cx: 0, cy: 0, mode: 'idle', raw: null, jc: null, jp: 0, jl: 0 };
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
    const c = Math.min(crouchOf(comYs), crouchSpd), t = tallOf(comYs);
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
    // a landing dip poses like a crouch (lean, arms forward) without touching his speed
    const crouch = Math.max(crouchEff(), landC), tall = tallOf(comYs);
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
    poseLean = lean;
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
    if (jst === 4) h -= hipTarget() - lh;                  // landing: the absorb spring's dip
    tx[PELV] = hx; ty[PELV] = -h;

    // legs; low hips can't kick the heel up behind without dragging the knee, so less kick
    const kickK = lerp(0.2, 1, smooth((hipTarget() - 48) / 30)) * (jst === 4 ? 0.35 : 1);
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
      if (jst === 4) {
        // landing: no foot kicks up behind him (at least 20 px below the hips, at most 50 px back)
        ayw = Math.max(ayw, -h + 20);
        if ((axw - hx) * face < -50) axw = hx - face * 50;
      }
      if (landHold > 0) {
        // just landed: the feet stay where they touched down, then hand over to the gait
        const hw = smooth(landHold);
        axw = lerp(axw, holdX[side > 0 ? 0 : 1], hw); ayw = lerp(ayw, -4, hw);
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
  // vbx: horizontal speed to keep (a bail from the air passes the centre of mass's, since a
  // spinning pelvis is no measure of how fast the body travels)
  function fall(dir, vbx) {
    jst = 0; landC = 0; landHold = 0; hardT = 0; jQueue = 0;
    phase = 'fallen'; phaseT = 0; flipT = 0; overT = 0; catchT = 0; catchCount = 0;
    stopState = 0; stopT = 0; skidAmt = 0; stumbleAmt = 0;
    fallDir = dir; lieT = 0;
    fallToneT = dir === 'forward' ? 0.5 : 0;
    // Go limp at once: the muscles and the gait anchor must not push on the way out.
    strength = 0; base = px[PELV];
    // Whole body keeps the pelvis' current momentum (no fling); limbs that were swinging
    // faster than the body are brought back to it.
    const vb = Number.isFinite(vbx) ? vbx : (px[PELV] - ox[PELV]) / DT;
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

  // ---------- jump ----------
  const wrapPi = a => { a = (a + PI) % TAU; if (a < 0) a += TAU; return a - PI; };

  function comVel() {
    let m = 0, vx = 0, vy = 0, cx = 0, cy = 0;
    for (let i = 0; i < N; i++) {
      const mi = 1 / invM[i]; m += mi;
      cx += px[i] * mi; cy += py[i] * mi;
      vx += (px[i] - ox[i]) * mi; vy += (py[i] - oy[i]) * mi;
    }
    return [cx / m, cy / m, vx / m / DT, vy / m / DT];
  }

  // Steer the whole body's spin (about its own centre of mass) toward w (rad/s, + = like lean):
  // a rigid velocity field, so the centre of mass and its momentum are untouched.
  function spinTo(w, k) {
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
    const dw = k * (L / I - w * DT);
    for (let i = 0; i < N; i++) {
      const rx = px[i] - cx, ry = py[i] - cy;
      ox[i] -= dw * ry; oy[i] += dw * rx;
    }
  }

  function startBlend(d) {
    for (let i = 0; i < N; i++) { bx[i] = tx[i] - px[PELV]; by[i] = ty[i] - py[PELV]; }
    blendT = blendDur = d;
  }
  function applyBlend(dt) {
    if (blendT <= 0) return;
    blendT = Math.max(0, blendT - dt);
    const w = smooth(1 - blendT / blendDur);
    for (let i = 0; i < N; i++) if (i !== PELV) {
      tx[i] = lerp(bx[i] + px[PELV], tx[i], w); ty[i] = lerp(by[i] + py[PELV], ty[i], w);
    }
  }

  function dust(x, n, spread, up, size, dir) {
    for (let k = 0; k < n; k++) {
      const s = (k % 2 ? 1 : -1) * (dir ? (k % 3 === 0 ? -0.4 : 1) * sgn(dir) : 1);
      const r = Math.random();
      parts.push({
        x: x + (Math.random() - 0.5) * 14, y: -2 - Math.random() * 3,
        vx: s * spread * (0.35 + 0.65 * r), vy: -up * (0.3 + 0.7 * Math.random()),
        r: size * (0.5 + 0.5 * Math.random()), life: 0, max: 0.35 + 0.35 * Math.random(),
      });
    }
    if (parts.length > 90) parts.splice(0, parts.length - 90);
  }
  function stepParts(dt) {
    for (let k = parts.length - 1; k >= 0; k--) {
      const q = parts[k];
      q.life += dt;
      if (q.life >= q.max) { parts.splice(k, 1); continue; }
      const drag = Math.exp(-dt * 5);
      q.vx *= drag; q.vy = q.vy * drag + 25 * dt;        // drifts up and settles
      q.x += q.vx * dt; q.y = Math.min(-1, q.y + q.vy * dt);
    }
  }

  // how high the arms swing up at take-off: a hop barely lifts them, a full jump throws them overhead
  function jArmTop() { return lerp(1.5, 2.75, smooth((jPow - 0.25) / 0.6)); }

  function startJump(p) {
    jPow = clamp(Number.isFinite(p) ? p : 0.75, 0.25, 1);
    const q = (jPow - 0.25) / 0.75;
    const h = -py[PELV];
    catchT = 0; catchCount = 0; stopState = 0; stopT = 0; hardT = 0; landC = 0; landHold = 0;
    jT = 0;
    jPushLean0 = jLean0 = torsoAngle() * face;
    jArm0 = Math.atan2((px[EA] - px[NECK]) * face, py[EA] - py[NECK]);
    // running: take off from the planted foot, the other knee drives up
    jSwing = -1;
    if (gaitAmt > 0.5 && Math.abs(vCmd) > 120) {
      if (Math.abs(py[AA] - py[AB]) > 3) jSwing = py[AA] < py[AB] ? 0 : 1;
      else jSwing = (px[AA] - px[AB]) * face < 0 ? 0 : 1;   // the one behind swings through
    }
    jToe[0] = px[TA]; jToe[1] = px[TB];
    if (jSwing >= 0) {
      // running: plant the take-off foot where the hips pass over it halfway through the push
      const li = 1 - jSwing;
      jToe[li] = px[PELV] + vCmd * (0.06 + 0.5 * lerp(0.08, 0.12, (jPow - 0.25) / 0.75)) + face * 10;
    }
    const sp = clamp(Math.abs(vCmd) / VMAX, 0, 1.12);
    jGoalH = lerp(H_MIN, H_MAX, q) * (1 + 0.12 * sp * q);    // a run-up adds a little height
    jHrel = 86 + 9 * jPow;
    jPitch = 0.4 + 0.55 * jPow;
    jPushDur = lerp(0.08, 0.12, q);
    // counter-movement: a quick dip with the arms swinging back, then the push. Already crouched
    // (the stick pull), it is just a flick of the arms and a few px lower.
    jst = 1; jLoadH0 = h;
    if (h > STAND_H - 14) { jLoadDur = lerp(0.07, 0.12, q); jLoadH1 = Math.max(50, h - 10 - 22 * q); }
    else { jLoadDur = 0.06; jLoadH1 = Math.max(44, h - 3 - 4 * q); }
    startBlend(0.05);
  }

  function release() {
    const [, , vx, vy] = comVel();
    const leanIn = Math.abs(vCmd) > 30 ? clamp(comXs * sgn(vCmd), 0, 1) : 0;
    jVx = vCmd * (1 + 0.1 * leanIn);
    const hr = -py[PELV];
    const [, cyc] = comVel();
    jComOff = -cyc - hr;                           // centre of mass above the hips, legs extended
    const rise = Math.max(3, STAND_H + jGoalH - hr);
    jV0 = Math.sqrt(2 * G * rise) * 1.04;
    const dvx = jVx - vx, dvy = -jV0 - vy;
    for (let i = 0; i < N; i++) { ox[i] -= dvx * DT; oy[i] -= dvy * DT; }
    jst = 3; jT = 0; airT = 0; airMaxH = Math.max(0, hr - STAND_H);
    airR = 0; airW = 0; spinL = 0; tuck = 0; reach = 0; flipHeld = false; flipTried = false;
    airSp = clamp(Math.abs(jVx) / VMAX, 0, 1.12);
    airLeanP = 0.02;
    airTorsoPrev = torsoAngle(); airTorso = airTorsoPrev;
    // body angle measured from upright (rot 0 = standing straight), back-positive
    airTh0 = 0;
    airR = airRot = -face * (airTorsoPrev - face * airLeanP);
    takeX = (px[TA] + px[TB]) / 2;
    jumps++;
    vAct = jVx;
    const tox = jSwing >= 0 ? px[jSwing === 0 ? TB : TA] : takeX;
    dust(tox, Math.round(4 + 8 * jPow), 60 + 80 * jPow, 25 + 30 * jPow, 5 + 4 * jPow, -face * sgn(jVx || 0.0001) * (Math.abs(jVx) > 60 ? 1 : 0));
    startBlend(0.05);
  }

  // Grounded take-off pose (load dip and push), laid over computeTargets()'s pose.
  function takeoffTargets() {
    const f = face, hx = px[PELV], hy = py[PELV];
    let h, lean, sArm, eArm, pitch = 0, u;
    if (jst === 1) {
      u = clamp(jT / jLoadDur, 0, 1);
      const e = smooth(u);
      h = lerp(jLoadH0, jLoadH1, e);
      lean = lerp(jLean0, 0.5 + 0.15 * jPow, e);
      sArm = lerp(jArm0, -0.9, smooth(u * 1.3)); eArm = 0.35;
    } else {
      u = clamp(jT / jPushDur, 0, 1);
      h = lerp(jH0, jHrel, (3 * u * u - u * u * u) / 2);   // accelerating: fastest at the end
      lean = lerp(jPushLean0, 0.1, smooth(u * 1.1));
      sArm = lerp(Math.min(jArm0, -0.9), jArmTop(), smooth(u * 1.25)); eArm = lerp(0.35, 0.06, smooth(u * 1.4));
      pitch = jPitch * smooth((u - 0.4) / 0.6);           // toes push last
    }
    ty[PELV] = -h; tx[PELV] = hx;
    tx[NECK] = hx + f * Math.sin(lean) * LEN.torso; ty[NECK] = hy - Math.cos(lean) * LEN.torso;
    const hl = lean * 0.75 - (jst === 2 ? 0.15 * u : 0);
    tx[HEAD] = tx[NECK] + f * Math.sin(hl) * LEN.neck; ty[HEAD] = ty[NECK] - Math.cos(hl) * LEN.neck;
    const legs = [[KA, AA, TA, 0], [KB, AB, TB, 1]];
    for (const [k, a, to, li] of legs) {
      if (li === jSwing && jst === 2) {
        // free leg: knee drives forward and up
        const th = lerp(0.3, 1.45, smooth(u * 1.3)), kb = lerp(1.2, 1.9, u);
        const kx = hx + f * Math.sin(th) * LEN.thigh, ky = hy + Math.cos(th) * LEN.thigh;
        const sa = th - kb;
        const ax_ = kx + f * Math.sin(sa) * LEN.shin, ay_ = ky + Math.cos(sa) * LEN.shin;
        tx[k] = kx; ty[k] = ky; tx[a] = ax_; ty[a] = ay_;
        tx[to] = ax_ + f * Math.cos(0.5) * LEN.foot; ty[to] = ay_ + Math.sin(0.5) * LEN.foot;
        continue;
      }
      // planted: the toe stays, the ankle rises about it
      const toeX = jToe[li];
      const ax_ = toeX - f * Math.cos(pitch) * LEN.foot, ay_ = -4 - Math.sin(pitch) * (LEN.foot - 2);
      tx[a] = ax_; ty[a] = ay_; tx[to] = toeX; ty[to] = 0;
      const [kx, ky] = legIK(hx, hy, ax_, ay_, faceS);
      tx[k] = kx; ty[k] = ky;
    }
    const nx = tx[NECK], ny = ty[NECK];
    for (const [e, hd, side] of [[EA, HA, 1], [EB, HB, -1]]) {
      const s_ = sArm + side * 0.1 * (jst === 2 ? 1 - u : 1), fa = s_ + eArm;
      const ex = nx + f * Math.sin(s_) * LEN.upper, ey = ny + Math.cos(s_) * LEN.upper;
      tx[e] = ex; ty[e] = ey;
      tx[hd] = ex + f * Math.sin(fa) * LEN.fore; ty[hd] = ey + Math.cos(fa) * LEN.fore;
    }
  }

  // Flight pose in his own frame (angles measured forward from straight down), turned by the
  // body rotation and hung on the actual pelvis.
  function airTargets() {
    const f = face, hx = px[PELV], hy = py[PELV];
    const th = airTh0 - f * airR;                  // world-signed body angle
    const c = Math.cos(th), s = Math.sin(th);
    const put = (i, x0, y0, a, len) => {
      const lx = f * Math.sin(a) * len, ly = Math.cos(a) * len;
      tx[i] = x0 + lx * c - ly * s; ty[i] = y0 + lx * s + ly * c;
    };
    const T = tuck, R = reach, E = 1 - smooth(airT / 0.14);   // E: just left the ground
    const G2 = flipHeld || flipTried ? smooth((T - 0.6) / 0.3) : 0;   // only a flip tuck grabs the shins
    airGrab = G2;
    // coming out of a flip still pitched: the hips stay folded (or open) by that much, so the feet
    // swing down under him and the torso comes up last
    const pitchF = wrapPi(-airR);
    const legComp = clamp(pitchF, -0.45, 1.5) * R;
    const mv = clamp(Math.abs(jVx) / 200, 0, 1);
    // running leap: a hitch-kick (legs keep cycling ~1.5 Hz) that settles into a hang with both
    // knees forward by late flight, over normalised air time
    const tau = airT / Math.max(0.2, airT + airTL);
    const cyc = TAU * 1.5 * airT, amp = 1 - smooth((tau - 0.45) / 0.3);
    const lean = 0.04 + lerp(0.42, 0.25, mv * (1 - G2)) * T + 0.25 * G2 * T + 0.16 * R * (1 - T) - 0.05 * E;
    airLeanP = lean;
    put(NECK, hx, hy, PI - lean, LEN.torso);
    put(HEAD, tx[NECK], ty[NECK], PI - lean * 0.8 + 0.1 * R - 0.12 * T, LEN.neck);
    // legs: A leads, B trails; tuck pulls both knees to the chest; reach sets the landing
    const legs = [[KA, AA, TA, 1], [KB, AB, TB, -1]];
    for (const [k, a, to, side] of legs) {
      const lead = side > 0;
      let thA = lerp(lead ? 0.12 : -0.22, lead ? 0.25 : 0.05, 1 - E);           // trailing after the push
      let kbA = lerp(0.18, lead ? 0.5 : 0.75, 1 - E);
      // reach for the ground: moving, lead leg out in front and trail leg tucked under; standing, both under him
      // reach for the ground: both feet a little ahead of the hips (the lead one lower, to land first)
      const rTh = lead ? lerp(0.3, 0.62, mv) : lerp(0.24, 0.5, mv);
      const rKb = lead ? lerp(0.36, 0.28, mv) : lerp(0.34, 0.7, mv);
      thA = lerp(thA, rTh, R); kbA = lerp(kbA, rKb, R);
      // tuck: knees up, heels pulled in under the seat (a hard flip tuck brings the knees to the chest)
      // ...and at speed the natural tuck is a stride: lead knee up in front, trail leg folded behind
      const stride = mv * (1 - G2);
      const ck = Math.cos(cyc + (lead ? 0 : PI)) * amp;
      const hTh = 0.55 + 0.8 * ck, hKb = 1.45 - 0.25 * ck;
      const nTh = lerp(1.75, hTh, stride), nKb = lerp(2.4, hKb, stride);
      thA = lerp(thA, lerp(nTh, 2.35, G2) + (lead ? 0.1 : -0.06), T); kbA = lerp(kbA, lerp(nKb, 2.35, G2), T);
      thA += legComp;
      put(k, hx, hy, thA, LEN.thigh);
      const sa = thA - kbA;
      put(a, tx[k], ty[k], sa, LEN.shin);
      // feet: pointed after the push, flat (toes slightly up) to land
      const fa = lerp(sa + 1.05, PI / 2 + 0.12, Math.max(R, 0.6 * T));
      put(to, tx[a], ty[a], fa, LEN.foot);
    }
    // arms: thrown up by the push, then out for balance; in a tuck they grab the shins; reach forward to land
    const settleA = smooth(airT / 0.4);
    const nx = tx[NECK], ny = ty[NECK];
    for (const [e, hd, side, leg] of [[EA, HA, 1, AA], [EB, HB, -1, AB]]) {
      // out for balance: near arm forward and a little low, far arm higher and back; running, the
      // arms swing against the legs' hitch-kick
      const swing = mv * (1 - G2) * 0.45 * Math.cos(cyc + (side > 0 ? PI : 0)) * amp;
      let sh = lerp(jArmTop(), side > 0 ? 1.6 : 2.15, settleA) + swing + 0.12 * Math.sin(airT * 7 + side * 1.3) * (1 - mv) * (1 - G2) * (1 - R) * settleA;
      let el = lerp(0.08, side > 0 ? 0.6 : 0.4, settleA);
      sh = lerp(sh, 1.2 + side * 0.08, R); el = lerp(el, 0.4, R);
      put(e, nx, ny, sh, LEN.upper);
      put(hd, tx[e], ty[e], sh + el, LEN.fore);
      if (G2 > 0) {
        // hands to the shins (halfway down from the knee)
        const k = leg === AA ? KA : KB;
        const gx = (tx[k] * 0.55 + tx[leg] * 0.45) + f * c * 4, gy = (ty[k] * 0.55 + ty[leg] * 0.45);
        const w = G2;
        tx[hd] = lerp(tx[hd], gx, w); ty[hd] = lerp(ty[hd], gy, w);
        const mx = (nx + tx[hd]) / 2, my = (ny + ty[hd]) / 2;
        // elbow out to the side of the line shoulder-hand (forward of the body)
        const dx = tx[hd] - nx, dy = ty[hd] - ny, dl = Math.hypot(dx, dy) || 1;
        const bend = Math.sqrt(Math.max(0, (LEN.upper + LEN.fore) ** 2 / 4 - dl * dl / 4));
        const ex = mx + (dy / dl) * bend * f * 0.9, ey = my - (dx / dl) * bend * f * 0.9;
        tx[e] = lerp(tx[e], ex, w); ty[e] = lerp(ty[e], ey, w);
      }
    }
  }

  // Air control: small lean tilts him; a strong lean held spins him into a tight tucked flip, and
  // the spin keeps building for as long as it is held. Letting go opens the tuck, which is how he
  // stops the turn (and only then does he get help spotting the landing near upright).
  function airControl(dt, vU) {
    const q = clamp(jGoalH / H_MAX, 0, 1.15);
    const tApex = Math.max(0.08, jV0 / G);
    const desc = vU < 0;
    const reachG = desc ? smooth(1 - airTL / 0.3) : 0;
    const mvA = clamp(Math.abs(jVx) / 200, 0, 1);
    const natT = lerp(0.55, 0.85, mvA) * q * smooth(airT / tApex) * (1 - reachG);
    const lb = -input.cx * face;                 // the stick itself: air control reacts at once
    const mag = Math.abs(lb), d = sgn(lb);
    const LMAX = 8 + 5 * airSp;                  // open-body spin rate cap (rad/s)
    let tuckG = natT, reachUse = reachG;
    flipHeld = mag >= 0.6 && airT > 0.02;
    if (flipHeld) {
      const k = clamp((mag - 0.5) / 0.5, 0, 1);
      spinL = clamp(spinL + d * (10.5 + 7 * airSp) * k * dt, -LMAX, LMAX);
      tuckG = 0.92;
      reachUse = 0;
      if (Math.abs(airRot) > 0.5) flipTried = true;
    } else if (flipTried && Math.abs(airW) > 1.5) {
      // let go mid-flip: he opens out and spots the landing. If the next upright is within reach
      // he times the rest of the turn to arrive on it (opening can slow the turn, never speed it
      // up: too early and he comes up short); otherwise the leftover spin just carries him on
      const dw = sgn(airW), sR = dw * airRot, sW = Math.abs(airW);
      const kA = Math.floor(sR / TAU);
      const kT = kA >= 1 && sR - kA * TAU < 0.35 ? kA : kA + 1;
      const rem = kT * TAU - sR;
      const open = 1 + 1.2 * tuck;
      if (rem < 2.6) {
        const need = rem / Math.max(airTL + (dw > 0 ? 0.012 : -0.015), 0.05);
        const wNew = approach(sW, clamp(need, 0, sW), 110 * dt);
        tuckG = airTL > 0.15 ? clamp(wNew / (2 * LMAX), 0, 0.6) : 0;
        reachUse = smooth(1 - airTL / 0.26);
        spinL = dw * wNew / open;
      } else reachUse = 0;
    } else {
      const n = Math.round(airR / TAU), off = airR - n * TAU;
      if (Math.abs(off) < 1.0) {
        // near upright: small lean tilts him; a running leap pitches a little forward
        const goal = clamp(lb, -0.6, 0.6) * 0.6 - 0.14 * clamp(Math.abs(jVx) / 300, 0, 1) * (1 - reach);
        const acc = clamp(55 * (goal - off) - 11 * airW, -28, 28);
        spinL += acc / (1 + 1.2 * tuck) * dt;
      } else if (flipTried) reachUse = 0;        // still coming round: legs stay folded
    }
    tuck = approach(tuck, tuckG, dt * (flipHeld ? 10 : 8));
    reach = approach(reach, reachUse, dt * 7);
    airW = spinL * (1 + 1.2 * tuck);
    airR += airW * dt;
  }

  function completedFlips(r) { return sgn(r) * Math.floor((Math.abs(r) + LAND_OK) / TAU); }

  function airStep(dt) {
    airT += dt;
    const [, ccy, vcx, vcy] = comVel();
    const vU = -vcy;
    // time until the legs can reach the ground, from the centre of mass (the hips swing round it in a flip)
    const dh = -ccy - (LAND_H + jComOff);
    const disc = vU * vU + 2 * G * dh;
    airTL = disc > 0 ? Math.max(0, (vU + Math.sqrt(disc)) / G) : 0;
    airControl(dt, vU);
    airTargets();
    applyBlend(dt);
    // muscles on but softer, and purely internal: the centre of mass flies a clean parabola
    // softer than on the ground, but a flip tuck is held tight against the spin
    const soft = 0.75 + 0.55 * airGrab;
    let m = 0, sx = 0, sy = 0;
    for (let i = 0; i < N; i++) {
      const mi = 1 / invM[i]; m += mi;
      if (i === PELV) { fx[i] = 0; fy[i] = 0; ptx[i] = tx[i]; pty[i] = ty[i]; continue; }
      const vxi = (px[i] - ox[i]) / dt, vyi = (py[i] - oy[i]) / dt;
      const [kp, kd] = GAIN[i];
      const vtx = clamp((tx[i] - ptx[i]) / dt, -1600, 1600), vty = clamp((ty[i] - pty[i]) / dt, -1600, 1600);
      const sf = i >= EA ? soft + 0.6 * airGrab : soft;
      fx[i] = sf * (kp * (tx[i] - px[i]) + kd * (vtx - vxi));
      fy[i] = sf * (kp * (ty[i] - py[i]) + kd * (vty - vyi));
      sx += fx[i] * mi; sy += fy[i] * mi;
      ptx[i] = tx[i]; pty[i] = ty[i];
    }
    for (let i = 0; i < N; i++) { fx[i] -= sx / m; fy[i] -= sy / m - G; }
    for (let i = 0; i < N; i++) {
      const nx = px[i] + (px[i] - ox[i]) + fx[i] * dt * dt;
      const ny = py[i] + (py[i] - oy[i]) + fy[i] * dt * dt;
      ox[i] = px[i]; oy[i] = py[i]; px[i] = nx; py[i] = ny;
    }
    spinTo(-face * airW, 1 - Math.exp(-dt * 16));
    if (airGrab > 0) {
      // a flip tuck is held as a shape against the spin (limbs nudged toward the pose, keeping
      // their velocities and the centre of mass where it is)
      const kh = 0.2 * airGrab;
      let mm = 0, mx = 0, my = 0;
      for (let i = 0; i < N; i++) if (i !== PELV) {
        const dx = (tx[i] - px[i]) * kh, dy = (ty[i] - py[i]) * kh, mi = 1 / invM[i];
        px[i] += dx; ox[i] += dx; py[i] += dy; oy[i] += dy; mx += dx * mi; my += dy * mi;
      }
      for (let i = 0; i < N; i++) mm += 1 / invM[i];
      for (let i = 0; i < N; i++) { px[i] -= mx / mm; ox[i] -= mx / mm; py[i] -= my / mm; oy[i] -= my / mm; }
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
      for (let i = 0; i < N; i++) {
        if (py[i] > -RAD[i]) {
          py[i] = -RAD[i];
          if (oy[i] < py[i]) oy[i] = py[i] + (oy[i] - py[i]) * -0.15;
          contact[i] = 1;
        }
      }
    }
    for (let i = 0; i < N; i++) if (contact[i]) { const v = px[i] - ox[i]; ox[i] = px[i] - v * (1 - FRIC[i]); }
    for (let i = 0; i < N; i++) if (!Number.isFinite(px[i]) || !Number.isFinite(py[i]) || Math.abs(px[i] - px[PELV]) > 400) {
      const x0 = Number.isFinite(px[PELV]) ? px[PELV] : 0;
      resetPose(x0); vCmd = 0; vAct = 0; aCmd = 0; phase = 'up'; strength = 1; fallDir = null; jst = 0;
      stopState = 0; skidAmt = 0; stumbleAmt = 0; return;
    }
    // measured rotation (unwrapped torso angle less the pose's own lean)
    const ta = torsoAngle();
    airTorso += wrapPi(ta - airTorsoPrev); airTorsoPrev = ta;
    airRot = -face * (airTorso - face * airLeanP - airTh0);
    const [, , vx2, vy2] = comVel();
    vAct = vx2;
    const hNow = -py[PELV];
    airMaxH = Math.max(airMaxH, hNow - STAND_H);
    hipLP += (hNow - hipLP) * Math.min(1, dt * 5);
    comBodyLP += (0 - comBodyLP) * Math.min(1, dt * 6);
    const off = Math.abs(wrapPi(airRot));
    balance += (clamp(0.8 * off / 0.9, 0, 1) - balance) * Math.min(1, dt * 12);
    if (airT > 0.06) {
      const feet = contact[AA] || contact[AB] || contact[TA] || contact[TB];
      const body = contact[HEAD] || contact[NECK] || contact[PELV] || contact[HA] || contact[HB] ||
        contact[EA] || contact[EB] || contact[KA] || contact[KB];
      if (body || (feet && vy2 > 0)) land(!!body, vx2, vy2);
      else if (feet && airT > 2.5) land(false, vx2, vy2);
    }
  }

  function land(bodyHit, vcx, vcy) {
    const ta = torsoAngle();
    const errF = wrapPi(ta - face * airLeanP) * face;        // + = pitched forward of his landing pose
    const mvL = clamp(Math.abs(vcx) / 300, 0, 1);
    // running on, a forward pitch is how he lands into the run: allow some of it
    const errRun = errF > 0 ? Math.max(0, errF - 0.3 * mvL) : errF;
    const errEff = errRun - clamp(0.02 * airW, -0.12, 0.12);    // still turning: a little credit for where he is going
    const leanHeld = flipHeld && (flipTried || Math.abs(airW) > 4);   // still tucked and spinning into the ground
    const impact = Math.max(0, vcy);
    const flips = completedFlips(airRot);
    const feetX = (px[TA] + px[TB]) / 2;
    const rec = { height: airMaxH, distance: Math.abs(feetX - takeX), airTime: airT, flips, landing: 'clean', power: jPow };
    jCool = JUMP_COOL; landShowT = 1.2;
    dust(feetX, Math.round(6 + impact / 45), 70 + impact * 0.25, 20 + impact * 0.06, 5 + impact / 90, 0);
    if (bodyHit || Math.abs(errEff) > LAND_BAIL) {
      rec.landing = 'bail';
      rec.flips = Math.abs(wrapPi(airRot)) < LAND_OK ? flips : sgn(airRot) * Math.floor(Math.abs(airRot) / TAU);
      lastJump = rec; jst = 0; landC = 0; landHold = 0; blendT = 0;
      if (impact > 380) shakeT = 0.15;
      vAct = vcx;
      fall(errEff > 0 ? 'forward' : 'back', vcx);
      return;
    }
    // hard: a big drop, a sloppy (but survivable) angle, or still holding the flip into the ground
    const hard = impact > HARD_V || Math.abs(errEff) > LAND_OK || leanHeld;
    const stuck = !hard && Math.abs(errEff) < 0.12 && Math.abs(airW) < 2.5 && Math.abs(vcx) < 60;
    rec.landing = hard ? 'hard' : stuck ? 'stuck' : 'clean';
    rec.flips = Math.round(airRot / TAU);  // on his feet, so the turn was close to whole flips
    lastJump = rec;
    jst = 4; jT = 0;
    vCmd = vcx; vAct = vcx; aCmd = 0;
    shiftX = bodyShift(); base = px[PELV] - shiftX;
    lh = -py[PELV]; lv = -vcy;
    if (rec.flips) lv = Math.min(lv, -320);   // coming out of a flip he sinks into it
    holdX[0] = px[AA]; holdX[1] = px[AB];
    const moving = Math.abs(vcx) > 60;
    landHoldDur = moving ? lerp(0.14, 0, clamp(Math.abs(vcx) / 250, 0, 1)) : 0.5;   // running on: the gait takes the feet
    landHold = 1;
    if (moving) phi = 0.02;                // the lead leg (A) starts its stance
    hardT = hard && (Math.abs(vcx) > 180 || leanHeld || Math.abs(errEff) > LAND_OK) ? 0.6 : 0;
    landJudgeT = 0.2;
    if (hardT) vCmd *= 0.88;
    if (hard) shakeT = 0.15;
    leanArmed = false; graceT = 0.4; overT = 0; catchT = 0; catchCount = 0; stopState = 0;
    tuck = 0; reach = 0;
    dampSpin(0.7);                         // legs and hips soak up what is left of the spin
    startBlend(0.06);
  }

  function step(dt) {
    simTime += dt;
    phaseT += dt;
    const up = phase === 'up';

    // the body follows the left-stick dot
    comXs += (input.cx - comXs) * Math.min(1, dt * 8);
    // pulling down to load a jump, the hips follow quicker, so a fast dip launches from a real crouch
    comYs += (input.cy - comYs) * Math.min(1, dt * (input.jl > 0.5 ? 10 : 5));
    const cNow = crouchOf(comYs);
    crouchHeld = crouchOf(input.cy) > 0.3 ? crouchHeld + dt : 0;
    if (cNow < crouchSpd) crouchSpd += (cNow - crouchSpd) * Math.min(1, dt * 6);
    else if (crouchHeld > 0.5) crouchSpd += (cNow - crouchSpd) * Math.min(1, dt * 2.5);
    stepParts(dt);
    shakeT = Math.max(0, shakeT - dt);
    landShowT = Math.max(0, landShowT - dt);

    // ---- jump: one take-off per new gesture count (StickInput.read().jump) ----
    jCool = Math.max(0, jCool - dt);
    if (input.jc !== null) {
      if (jLastCount === null) jLastCount = input.jc;            // a count already there on load is not a jump
      else if (input.jc !== jLastCount) {
        // a flick while landing is kept for a moment (fires once the legs are ready); one
        // mid-air, lying down or getting up is ignored
        if (input.jc > jLastCount && up && (jst === 0 || jst === 4)) { jQueue = 0.4; jQueuePow = input.jp; }
        // a flick just before touchdown (late in the descent) is kept and fires after the landing
        else if (input.jc > jLastCount && up && jst === 3 && airT > jV0 / G && airTL < 0.3) { jQueue = airTL + 0.45; jQueuePow = input.jp; }
        jLastCount = input.jc;
      }
    }
    jQueue = Math.max(0, jQueue - dt);
    if (jQueue > 0 && up && (jst === 0 || (jst === 4 && jT > 0.12)) && jCool <= 0 && strength > 0.9) { jQueue = 0; startJump(jQueuePow); }
    if (jst === 1 || jst === 2) {
      jT += dt;
      if (jst === 1 && jT >= jLoadDur) { jst = 2; jT = 0; jH0 = -py[PELV]; jPushLean0 = torsoAngle() * face; startBlend(0.03); }
      else if (jst === 2 && jT >= jPushDur) release();
    }
    if (jst === 3) { airStep(dt); return; }
    if (jst === 4) {
      // landing: a spring-damper hip height takes the impact, deeper for a harder landing
      jT += dt;
      // running on, the legs take it quicker and shallower (no knee-to-the-ground lunge)
      const mvL = clamp(Math.abs(vCmd) / 300, 0, 1);
      const hT = hipTarget(), w = lerp(6.5, 9.5, mvL), z = 0.6, floorH = lerp(38, 54, mvL);
      lv += (w * w * (hT - lh) - 2 * z * w * lv) * dt; lh += lv * dt;
      if (lh < floorH) { lh = floorH; if (lv < 0) lv = 0; }
      // judge the first moments on his feet too: folding over the landing is hard, or a bail
      if (landJudgeT > 0 && lastJump) {
        landJudgeT = Math.max(0, landJudgeT - dt);
        const dev = Math.abs(wrapPi(torsoAngle() - poseLean));
        if (dev > 1.25) { lastJump.landing = 'bail'; fall(wrapPi(torsoAngle() - poseLean) * face > 0 ? 'forward' : 'back'); }
        else if (dev > 0.8 && (lastJump.landing === 'clean' || lastJump.landing === 'stuck')) {
          lastJump.landing = 'hard'; if (Math.abs(vCmd) > 120) hardT = Math.max(hardT, 0.5);
        }
      }
      landC = clamp((hT - lh) / (STAND_H * CROUCH_DROP), 0, 1);
      landHold = landHoldDur > 0 ? Math.max(0, 1 - jT / landHoldDur) : 0;
      if ((jT > 0.3 && Math.abs(lh - hT) < 1.5 && Math.abs(lv) < 12) || jT > 1.6) { jst = 0; landC = 0; landHold = 0; }
    }
    hardT = Math.max(0, hardT - dt);
    const jumping = jst !== 0;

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
      if (catchT <= 0 && catchCool <= 0 && over && Math.abs(vCmd) < 30 && leanArmed && graceT <= 0 && !jumping) {
        if (catchCount >= CATCH_MAX) catchFall = sgn(comXs * face);
        else { catchT = 0.42; catchDir = sgn(comXs); catchCount++; }
      }
      // first shift the hips over the stance foot, then step
      if (catchT > 0 && catchT < 0.34) des = catchDir * (50 + 70 * clamp((Math.abs(comXs) - CATCH_AT) / (1 - CATCH_AT), 0, 1));
    } else if (!stickIdle) { catchT = 0; catchCount = 0; }

    // ---- hard stop from speed: latch, then skid (leaning back) or stumble and go down ----
    const backNow = -sgn(vAct) * (Math.abs(input.cx) > Math.abs(comXs) ? input.cx : comXs);
    if (up && stopState === 0 && (jst === 0 || jst === 4) && Math.abs(vAct) > STOP_AT * VMAX && des * sgn(vAct) < 40) {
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
    // hard landing at speed: a stumbling step or two
    if (hardT > 0) stumbleAmt = Math.max(stumbleAmt, 0.6 * Math.sin(PI * (1 - hardT / 0.6)));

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
    // pushing off: his speed carries through the take-off (no braking or charging mid-push)
    if (jst !== 1 && jst !== 2) vCmd += clamp((stopState ? 0 : des) - vCmd, -rate * dt, rate * dt);
    aCmd += ((vCmd - prevV) / dt - aCmd) * Math.min(1, dt * 8);

    // ---- facing: turn only once he has stopped going the other way ----
    const oldFace = face;
    if (up && !stickIdle && !stopState && jst !== 1 && jst !== 2) {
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
      // take-off and landing: a planted foot checks the hips for a moment; the anchor stays with
      // the body so it doesn't spring them forward afterwards (only the speed match pulls)
      if (jst !== 0 && Math.abs(vCmd) > 30) base = px[PELV] - shiftX;
    } else base = px[PELV];
    computeTargets();
    if (jst === 1 || jst === 2) takeoffTargets();
    applyBlend(dt);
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
        const kv = jst !== 0 && Math.abs(vCmd) > 30 ? 30 : 14 + 20 * still;   // take-off / landing: carry the speed through
        ax = st * (kv * (vCmd - vxi) + (40 + 110 * still) * clamp(goal - px[i], -30, 30));
        if (jst === 2 || jst === 1 || jst === 4) {
          // take-off / landing: the hips follow a moving height target, so feed its speed forward
          const vty = clamp((ty[i] - pty[i]) / dt, -1200, 1200);
          const kp = jst === 2 ? 2600 : 1500, kd = jst === 2 ? 100 : 75;
          ay += st * (kp * (ty[i] - py[i]) + kd * (vty - vyi)) - st * G;
        } else ay += st * (1300 * (ty[i] - py[i]) - 65 * vyi) - st * G;
      } else {
        // the take-off arm swing is fast: stiffer arms keep the hands up with it (no forearm trailing across the face)
        const si = Math.max(st, tone[i]) * ((jst === 1 || jst === 2) && i >= EA ? 2.2 : 1);
        const [kp, kd] = GAIN[i];
        const vl = (jst === 1 || jst === 2) && i >= EA ? 2600 : 900;
        const vtx = clamp((tx[i] - ptx[i]) / dt, -vl, vl), vty = clamp((ty[i] - pty[i]) / dt, -vl, vl);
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

    if (jst === 4 || (jst === 0 && jCool > 0 && phase === 'up')) {
      // landing: the legs take the impact; nothing (a leftover spin, a leg springing out of
      // the squat) may shoot the hips on faster than he was going
      const maxV = Math.max(Math.abs(vCmd), 60) * 1.1 * dt;
      const moved = px[PELV] - pelvX0;
      if (Math.abs(moved) > maxV) {
        const sh = moved - Math.sign(moved) * maxV;
        for (let i = 0; i < N; i++) { px[i] -= sh; ox[i] -= sh; }
      }
      const vp = px[PELV] - ox[PELV];
      if (Math.abs(vp) > maxV) { const ex = vp - Math.sign(vp) * maxV; for (let i = 0; i < N; i++) ox[i] += ex; }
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
      if (jumping) { overT = 0; if (Math.abs(ta) > 1.5) fall(ta * face > 0 ? 'forward' : 'back'); }
      else if (overT >= FALL_HOLD) fall(dir > 0 ? 'forward' : 'back');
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
      // v3 jump
      airborne: jst === 3,
      air: jst === 3 ? { t: airT, height: hipY - STAND_H, maxHeight: airMaxH, flips: completedFlips(airRot), rot: airRot } : null,
      lastJump: lastJump ? Object.assign({}, lastJump) : null,
      jumps,
      jumpLoad: phase === 'up' && jst !== 3 ? input.jl : 0,
      // extras: take-off stage, spin rate (rad/s, + = backward) and tuck, for the HUD
      jump: ['', 'load', 'push', 'air', 'land'][jst] || null, spin: jst === 3 ? airW : 0, tuck: jst === 3 ? tuck : 0,
    };
  }

  // ---------- rendering ----------
  const canvas = document.getElementById('stage');
  const ctx = canvas ? canvas.getContext('2d') : null;
  let W = 0, H = 0, dpr = 1, camX = 0, camY = 0;
  const trail = [];             // ghost silhouettes while flying fast: { x, y, age }
  let trailTick = 0, lastRender = 0;
  const reduceMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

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
    // shadow: shrinks and fades as he leaves the ground
    const up = Math.max(0, Math.min(-py[AA], -py[AB], -py[PELV] + 10) - 4);
    const sk = 1 / (1 + up / 110);
    ctx.fillStyle = `rgba(0,0,0,${(0.28 * (0.35 + 0.65 * sk)).toFixed(3)})`;
    const shW = (26 + clamp(-py[PELV], 0, 90) * 0.1) * (0.45 + 0.55 * sk);
    ctx.beginPath(); ctx.ellipse(X(PELV), groundY + 2 * scale, shW * scale, 4 * scale * (0.6 + 0.4 * sk), 0, 0, TAU); ctx.fill();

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

  // Faint copies of where he just was, one flat colour.
  function drawGhost(g, scale, groundY, alpha) {
    const X = i => (g.x[i] - camX) * scale + W / 2, Y = i => groundY + g.y[i] * scale;
    ctx.strokeStyle = `rgba(27,31,36,${alpha.toFixed(3)})`; ctx.fillStyle = ctx.strokeStyle;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const seg = (pts, w) => {
      ctx.lineWidth = w * scale; ctx.beginPath(); ctx.moveTo(X(pts[0]), Y(pts[0]));
      for (let k = 1; k < pts.length; k++) ctx.lineTo(X(pts[k]), Y(pts[k]));
      ctx.stroke();
    };
    seg([PELV, NECK, HEAD], 14); seg([PELV, KA, AA, TA], 9); seg([PELV, KB, AB, TB], 9);
    seg([NECK, EA, HA], 7); seg([NECK, EB, HB], 7);
    ctx.beginPath(); ctx.arc(X(HEAD), Y(HEAD), 11 * scale, 0, TAU); ctx.fill();
  }

  function drawDust(scale, groundY) {
    for (const q of parts) {
      const u = q.life / q.max;
      const r = q.r * (1 + 1.6 * u) * scale;
      ctx.fillStyle = `rgba(226,234,240,${(0.5 * (1 - u) * (1 - u)).toFixed(3)})`;
      ctx.beginPath(); ctx.arc((q.x - camX) * scale + W / 2, groundY + q.y * scale - r * 0.4, r, 0, TAU); ctx.fill();
    }
  }

  // Fallback when hud.js is missing: just the status word.
  function drawStatusWord(state) {
    const pad = W < 480 ? 12 : 20;
    const names = { idle: 'Standing', shuffle: 'Shuffling', walk: 'Walking', jog: 'Jogging', run: 'Running' };
    let label = names[state.gait] || 'Standing';
    if (phase === 'fallen') label = 'Whoops!';
    else if (phase === 'rising') label = 'Getting up';
    else if (state.airborne) label = Math.abs(state.air.rot) > 2 ? (state.air.rot > 0 ? 'Backflip!' : 'Frontflip!') : 'Jump!';
    else if (landShowT > 0 && lastJump) label = { stuck: 'Stuck it!', hard: 'Hard landing', clean: 'Landed', bail: 'Bail!' }[lastJump.landing];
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
    // high jumps: the camera rises a little so his head stays in view (the ground slides down,
    // never more than ~13% of the view, so it stays on screen)
    let top = 0;
    for (let i = 0; i < N; i++) top = Math.max(top, -py[i] + RAD[i]);
    const camGoal = clamp(top + H * 0.13 / scale - groundY / scale, 0, H * 0.13 / scale);
    camY += (camGoal - camY) * (camGoal > camY ? 0.18 : 0.07);
    const gY = groundY + camY * scale;
    const now = performance.now();
    const fdt = lastRender ? Math.min(0.1, (now - lastRender) / 1000) : 0;
    lastRender = now;
    const calm = reduceMotion();
    let sx = 0, sy = 0;
    if (shakeT > 0 && !calm) {
      const a = 3 * (shakeT / 0.15);
      sx = Math.sin(now * 0.09) * a; sy = Math.cos(now * 0.13) * a * 0.7;
    }
    ctx.save();
    ctx.translate(sx, sy);
    drawBackground(scale, gY);
    drawGround(scale, gY);
    // ghost trail while flying fast (or spinning)
    for (const g of trail) g.age += fdt;
    while (trail.length && trail[0].age > 0.12) trail.shift();
    const [, , cvx, cvy] = jst === 3 ? comVel() : [0, 0, 0, 0];
    if (jst === 3 && !calm && (Math.hypot(cvx, cvy) > 330 || Math.abs(airW) > 6)) {
      if (++trailTick % 2 === 0) { trail.push({ x: Float64Array.from(px), y: Float64Array.from(py), age: 0 }); if (trail.length > 3) trail.shift(); }
    }
    for (const g of trail) drawGhost(g, scale, gY, 0.11 * (1 - g.age / 0.12));
    drawFigure(scale, gY);
    drawDust(scale, gY);
    ctx.restore();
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
      const j = r.jump && typeof r.jump === 'object' ? r.jump : null;
      const jc = j && Number.isFinite(j.count) ? j.count : null;
      return {
        connected: !!r.connected, source: r.source || 'none', id: r.id || '',
        mx, cx: num(com.x), cy: num(com.y), mode, raw: r,
        jc, jp: j && Number.isFinite(j.power) ? clamp(j.power, 0.25, 1) : 0.75, jl: j ? clamp(Number(j.load) || 0, 0, 1) : 0,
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
      trail.length = 0;
      return getState();
    },
  };
}
