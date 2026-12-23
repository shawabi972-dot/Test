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
  const NO_INPUT = { connected: false, source: 'none', id: '', mx: 0, cx: 0, cy: 0, mode: 'idle', raw: null, jc: null, jp: 0, jl: 0,
    fon: false, fch: 0, fpc: null, fpt: 'straight', fpp: 0.7, fpw: 0, fax: 0, fay: 0 };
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

  // ---------- fight mode (v4) ----------
  // A switch on the radio (keyboard F) takes him into a gym in front of a heavy bag (arena.js). The right
  // stick throws punches (StickInput.read().fight), the left stick moves his body: lean toward / away
  // from the bag (past 0.6 he shuffles), down = duck, up = tall. Orthodox: the lead (left) hand and leg
  // are the near limbs (A), the rear hand and leg the far ones (B).
  //
  // Poses and punches are keyframes from the motion design (FPD). Stance frame: x toward the bag from
  // the stance origin (fBase), y = world y (down +). Hands are from the shoulder (NECK), same axes:
  // lh = lead hand, rh = rear hand; lf / rf = lead / rear foot: x of the flat ankle, heel lift, foot lift.
  // pel / torso / head: hips, and torso / head angles from vertical (+ = toward the bag). Move keys are
  // deltas on the live guard ('G' = the live guard hand), so lean, duck and bounce work while punching.
  // keyframes: the motion design's moves.json (guard, body, chamber, moves, byType, stagger, shuffle)
  const FPD = {
    GUARD: { pel: [0, -81], torso: 0.2, head: 0.5, lf: { x: 26, heel: 0, lift: 0 }, rf: { x: -30, heel: 3, lift: 0 }, lh: [34, -10], rh: [15, -9] },
    BAG: { dist: 64, width: 35, top: -178, bottom: -63 },
    BOUNCE: { amp: 1.6, hz: 1.9, heel: 2.5, sway: 1.2, armLagMs: 60 },
    BODY: {
      leanIn: { pel: [7, 2], torso: 0.22, head: 0.1, lf: { heel: 0 }, rf: { heel: 4 }, lh: [-4, -2], rh: [0, -1] },
      leanBack: { pel: [-7, 3], torso: -0.3, head: -0.24, lf: { heel: 0 }, rf: { heel: -4 }, lh: [-6, 0], rh: [-1, 0] },
      duck: { pel: [-8, 30], torso: 0.53, head: 0.06, lf: { heel: 0 }, rf: { heel: 2 }, lh: [-9, -3], rh: [-1, -2] },
      tall: { pel: [0, -5], torso: -0.08, head: -0.1, lf: { heel: 5 }, rf: { heel: 5 }, lh: [0, -2], rh: [0, -1] },
    },
    // the live wind-up of a straight (stick held back), as karate chambers it: the shoulders turn away (neck
    // back), the weight settles on the rear foot (lead heel up), the fist is pulled back to the ribs with the
    // elbow driven straight back behind him; the other hand stays up in front, to snap back as the punch goes
    CHAMBER: {
      lead: { pel: [-7, 3], torso: -0.13, head: -0.1, lf: { heel: 3 }, rf: { heel: -3 }, lh: [2, 20], rh: [16, -12] },
      rear: { pel: [-8, 3], torso: -0.16, head: -0.1, lf: { heel: 2 }, rf: { heel: -3 }, lh: [40, -12], rh: [-7, 21] },
    },
    // Every punch: the hips turn first and the fist arrives last, the elbow stays behind the fist, and the
    // other hand snaps back to the chin as the punch goes out (karate's hikite), which is where the snap comes from.
    MOVES: {
      jab: {
        arm: "lead",
        type: "straight",
        target: "head ~ y -150",
        ease: { chamber: "inOut", extend: "linear", impact: "out2", retract: "inOut" },
        keys: [{ t: 0, ph: "start", lh: "G", rh: "G" }, { t: 25, ph: "chamber", pel: [-1, 0], torso: -0.01, lh: [31, -7], rh: [15, -10] }, { t: 95, ph: "extend", pel: [4, 1], torso: 0.07, head: 0.1, lf: { heel: 0 }, rf: { heel: 1 }, lh: [54.5, -19.5], rh: [10, -14] }, { t: 120, ph: "impact", pel: [6, 1], torso: 0.09, head: 0.1, rf: { heel: 1 }, lh: [54.8, -19.2], rh: [10, -14] }, { t: 250, ph: "retract", lh: "G", rh: "G" }],
      },
      cross: {
        arm: "rear",
        type: "straight",
        target: "head ~ y -150",
        ease: { chamber: "inOut", extend: "linear", impact: "out2", retract: "inOut" },
        keys: [{ t: 0, ph: "start", lh: "G", rh: "G" }, { t: 70, ph: "chamber", pel: [-3, 1], torso: -0.05, head: -0.01, rf: { heel: -2 }, lh: [37, -11], rh: [13, -11] }, { t: 150, ph: "extend", pel: [7, 3], torso: 0.13, head: 0.16, lf: { heel: 0 }, rf: { heel: 9, dx: 1 }, lh: [14, -13], rh: [53.2, -21.5] }, { t: 180, ph: "impact", pel: [9, 3], torso: 0.15, head: 0.16, rf: { heel: 9, dx: 1 }, lh: [14, -13], rh: [53.4, -21] }, { t: 350, ph: "retract", lh: "G", rh: "G" }],
      },
      // uppercuts load low: knees dip, the shoulder drops, the fist sinks to the belt with the elbow back by
      // the hip; then the legs drive up with the elbow kept under the fist, finishing ~45 deg up-and-forward
      // (the bag's side only feels the forward part of a fist)
      leadUppercut: {
        arm: "lead",
        type: "uppercut",
        target: "bag lower-middle, rising ~ y -135",
        windupSkip: 0.4,
        ease: { chamber: "inOut", extend: "in15", impact: "out2", retract: "inOut" },
        keys: [{ t: 0, ph: "start", lh: "G", rh: "G" }, { t: 110, ph: "chamber", pel: [3, 14], torso: 0.18, head: 0.1, lf: { dx: 7 }, rf: { heel: 1 }, lh: [8, 32], rh: [13, -13] }, { t: 170, ph: "extend", pel: [10, 5], torso: 0.14, head: 0.05, lf: { dx: 7 }, rf: { heel: 4 }, lh: [28, 14], rh: [12, -14] }, { t: 225, ph: "extend", pel: [15, -2], torso: 0.08, head: -0.04, lf: { dx: 7 }, rf: { heel: 6 }, lh: [45, -4], rh: [12, -14] }, { t: 250, ph: "impact", pel: [15, -2], torso: 0.08, head: -0.04, lf: { dx: 7 }, rf: { heel: 6 }, lh: [46, -10], rh: [12, -14] }, { t: 430, ph: "retract", lh: "G", rh: "G" }],
      },
      rearUppercut: {
        arm: "rear",
        type: "uppercut",
        target: "bag lower-middle, rising ~ y -135",
        windupSkip: 0.4,
        ease: { chamber: "inOut", extend: "in15", impact: "out2", retract: "inOut" },
        keys: [{ t: 0, ph: "start", lh: "G", rh: "G" }, { t: 130, ph: "chamber", pel: [-2, 15], torso: 0.16, head: 0.08, lf: { dx: 6 }, rf: { heel: -3 }, lh: [26, -13], rh: [4, 32] }, { t: 200, ph: "extend", pel: [8, 6], torso: 0.16, head: 0.06, lf: { dx: 6 }, rf: { heel: 6, dx: 1 }, lh: [18, -13], rh: [26, 15] }, { t: 260, ph: "extend", pel: [15, -1], torso: 0.1, head: -0.02, lf: { dx: 6 }, rf: { heel: 12, dx: 2 }, lh: [16, -13], rh: [46, -3] }, { t: 290, ph: "impact", pel: [15, -1], torso: 0.1, head: -0.02, lf: { dx: 6 }, rf: { heel: 12, dx: 2 }, lh: [16, -13], rh: [47, -8] }, { t: 490, ph: "retract", lh: "G", rh: "G" }],
      },
      // Haymakers are overhand whips, so the punching arm's keys are joint angles (la / ra: [upper arm,
      // forearm] in degrees, 0 = toward the bag, 90 = down, 180 = back, 270 = up), not hand positions: the
      // load draws the elbow back at shoulder height with the fist cocked behind the head (hips and shoulders
      // turned away, weight on the rear foot); the hips turn first, the elbow comes up and over with the fist
      // trailing it, then the forearm whips over and down onto the bag's upper third.
      leadHaymaker: {
        arm: "lead",
        type: "haymaker",
        target: "bag top part, coming down ~ y -160",
        windupSkip: 0.5,
        joint: true,
        ease: { chamber: "inOut", extend: "in2", impact: "out2", retract: "inOut" },
        keys: [{ t: 0, ph: "start", lh: "G", rh: "G" }, { t: 140, ph: "chamber", pel: [-6, 3], torso: -0.14, head: -0.05, rf: { heel: -4 }, lf: { heel: 2 }, la: [190, 290], rh: [14, -13] }, { t: 210, ph: "extend", pel: [0, 2], torso: 0.04, head: 0.05, rf: { heel: 3 }, la: [240, 320], rh: [12, -14] }, { t: 268, ph: "extend", pel: [6, 4], torso: 0.16, head: 0.13, rf: { heel: 6 }, la: [283, 352], rh: [11, -14] }, { t: 300, ph: "extend", pel: [9, 5], torso: 0.21, head: 0.16, rf: { heel: 7 }, la: [305, 372], rh: [11, -14] }, { t: 318, ph: "impact", pel: [10, 6], torso: 0.22, head: 0.17, rf: { heel: 7 }, la: [313, 381], rh: [11, -14] }, { t: 420, ph: "retract", pel: [5, 3], torso: 0.12, head: 0.08, rf: { heel: 3 }, lh: [36, 0], rh: [14, -12] }, { t: 570, ph: "retract", lh: "G", rh: "G" }],
      },
      rearHaymaker: {
        arm: "rear",
        type: "haymaker",
        target: "bag top part, coming down ~ y -160",
        windupSkip: 0.5,
        joint: true,
        ease: { chamber: "inOut", extend: "in2", impact: "out2", retract: "inOut" },
        keys: [{ t: 0, ph: "start", lh: "G", rh: "G" }, { t: 170, ph: "chamber", pel: [-9, 4], torso: -0.2, head: -0.08, rf: { heel: -4 }, lf: { heel: 3 }, lh: [40, -15], ra: [188, 292] }, { t: 255, ph: "extend", pel: [-1, 3], torso: 0.02, head: 0.04, rf: { heel: 4, dx: 1 }, lh: [30, -13], ra: [238, 318] }, { t: 320, ph: "extend", pel: [7, 6], torso: 0.18, head: 0.16, rf: { heel: 10, dx: 2 }, lh: [18, -12], ra: [282, 350] }, { t: 355, ph: "extend", pel: [11, 7], torso: 0.26, head: 0.23, rf: { heel: 12, dx: 2 }, lh: [16, -12], ra: [305, 372] }, { t: 375, ph: "impact", pel: [12, 8], torso: 0.28, head: 0.25, rf: { heel: 12, dx: 2 }, lh: [16, -12], ra: [313, 381] }, { t: 470, ph: "retract", pel: [6, 5], torso: 0.16, head: 0.12, rf: { heel: 6, dx: 1 }, lh: [20, -11], rh: [34, 2] }, { t: 650, ph: "retract", lh: "G", rh: "G" }],
      },
    },
    BY_TYPE: {
      straight: { lead: "jab", rear: "cross" },
      uppercut: { lead: "leadUppercut", rear: "rearUppercut" },
      haymaker: { lead: "leadHaymaker", rear: "rearHaymaker" },
    },
    STAGGER: {
      ease: { hit: "out2", catch: "inOut", recover: "inOut" },
      keys: [{ t: 0, ph: "start", lh: "G", rh: "G" }, { t: 70, ph: "hit", pel: [-6, 0], torso: -0.3, head: -0.62, rf: { heel: -4 }, lh: [24, -16], rh: [17, -14] }, { t: 230, ph: "catch", pel: [-12, 5], torso: -0.06, head: -0.12, lf: { dx: -12, lift: 0 }, rf: { heel: -2 }, lh: [28, -14], rh: [16, -12] }, { t: 420, ph: "recover", pel: [-12, 1], torso: 0, head: 0, lf: { dx: -12 }, rf: { dx: -12 }, lh: "G", rh: "G" }],
      stepLift: { foot: "lf", from: 70, to: 230, height: 6 },
      dragLift: { foot: "rf", from: 250, to: 420, height: 1.5 },
    },
    SHUFFLE: { stepLen: [8, 18], period: [240, 190], leadFirst: 0.55, rearFrom: 0.4, lift: [2.5, 1.5], pelvisLag: 0.12, bob: 1.2 },
  };
  // joint keys: degrees to radians, and the hand each one puts the fist at (the reach maths reads hands)
  for (const name in FPD.MOVES) {
    const M = FPD.MOVES[name];
    if (!M.joint) continue;
    const ak = M.arm === 'lead' ? 'la' : 'ra', hk = M.arm === 'lead' ? 'lh' : 'rh';
    for (const k of M.keys) if (Array.isArray(k[ak])) {
      k[ak] = [k[ak][0] * PI / 180, k[ak][1] * PI / 180];
      const q = armFK(k[ak]); k[hk] = [q[2], q[3]];
    }
  }
  const F_BLEND = 0.45;          // s to blend into / out of the stance
  const F_SCENE = 0.4;           // s scene crossfade outdoors <-> gym
  const F_DECEL = 850;           // stepping in at speed: he brakes to a stop at this rate
  const F_NEAR = 55, F_FAR = 260;      // stance origin to the bag's surface: closest (guard gloves just off it) / furthest
  const F_JAM = 12;              // a step in after a bag that has swung away may take him this much closer (given back after)
  const F_HIT_R = 8;             // glove radius for the bag (drawn about the same)
  const F_BUMP = 35;             // the bag swinging back at him faster than this (px/s) staggers him (leaning: 10..20)
  const HAND_MIN = 16.5, REACH_SAFE = 57.5;
  const ARMS = { lead: [EA, HA], rear: [EB, HB] };
  // What a punch gives the bag, at full power. m: effective kg behind the fist at the snap (sets the force the
  // HUD shows); push: the drive on through the leather afterwards (kg px/s), legs and hips behind it, which is
  // what really swings a 35 kg bag. Tuned so that from a bag at rest a jab moves it ~3 deg, a cross ~9, an
  // uppercut ~9.5 and a haymaker ~17; the rear hand hits ~1.4x harder than the lead.
  // v: the fist's speed into the bag (px/s) at full power, as the springs deliver it; a fist that happens to
  // meet the leather a little early or late in its travel, or comes from the guard instead of a wind-up (the
  // power already says so), isn't a different punch, so the strike's weight is scaled against its speed
  // (a bag running away from the fist still takes less: that is the closing speed, not the fist's).
  const PUNCH = {
    jab: { m: 0.88, push: 0, v: 1150 }, cross: { m: 1.05, push: 1650, v: 1450 },
    leadUppercut: { m: 1.6, push: 850, v: 900 }, rearUppercut: { m: 2.0, push: 450, v: 950 },
    leadHaymaker: { m: 1.7, push: 3800, v: 1300 }, rearHaymaker: { m: 2.25, push: 2650, v: 1250 },
  };
  const PUSH_V = 420;            // px/s: a bag already moving off faster than the fist can follow isn't pushed
  const SWING_CAP = 23;          // deg: past this the push fades out (a flurry tops out ~25 deg)
  // the extension at full power, against the motion design's timing (the stick has already done the
  // wind-up, so the fist is on its way at once); a lazy punch goes out slower (powK)
  const EXT_K = { straight: 0.66, uppercut: 0.58, haymaker: 0.52 };
  const powK = p => 0.32 + 0.68 * Math.pow(clamp(p, 0.25, 1), 0.75);   // 1 at full power, 0.84 at 0.7, 0.6 at 0.3
  const F_REACH = { min: -12, hip: 7, step: 22 };   // reach adjust (px): shortened .. hips .. a step in
  const FOLLOW = { straight: [2, 6], uppercut: [4, 5], haymaker: [5, 6] };   // the glove sinks in this far (px) at full power [lead, rear]
  const lerp2 = (a, b, u) => [lerp(a[0], b[0], u), lerp(a[1], b[1], u)];
  const easeOut2 = u => { u = clamp(u, 0, 1); return 1 - (1 - u) * (1 - u); };
  const FP_EASE = {
    linear: u => u,
    inOut: u => 0.5 - 0.5 * Math.cos(PI * clamp(u, 0, 1)),
    out2: u => { u = clamp(u, 0, 1); return 1 - (1 - u) * (1 - u); },
    out3: u => { u = clamp(u, 0, 1); return 1 - Math.pow(1 - u, 3); },
    in2: u => { u = clamp(u, 0, 1); return u * u; },
    in15: u => { u = clamp(u, 0, 1); return u * Math.sqrt(u); },   // the fist still speeding up when it lands
  };
  let mode = 'walk', modeT = 0, fightW = 0, sceneMix = 0;
  let fBase = 0, fVel = 0, fLeanS = 0, fDuckS = 0, fTallS = 0;
  let fGoalX = 0, fGoalVX = 0, fGoalPrev = null, fHipV = 0, fHipPrev = null;
  let bagX = 0, bagR = 17.5, arenaWarned = false;
  let nextArm = 'lead', fThrown = 0, fLanded = 0, fCombo = 0, fLastLand = -9;
  let fLastPunch = null, fHitBy = null, fpCount = null, chamberS = 0;
  let hitStop = 0, fShakeT = 0, fShakeA = 0, fSnap = null;
  let stumbleT = 0, extremeT = 0, fBusy = 0;
  let cur = null, punQ = null, stag = null, lastPose = null;
  const shuf = { dir: 0, u: 0, L: 0, period: 0.24, give: false };
  // a step in with a punch at a bag that has swung out of range: { L, t, tLead, tRear } (lead foot, then rear)
  let pstep = null;
  // the live wind-up's uppercut / haymaker load (the stick dipped / rose while wound up), held through the throw
  let preT = null, preK = 0;
  let gNeckX = null;             // world x of the guard's shoulders this step (without the live wind-up)
  let stepped = 0;               // px he has stepped in after the bag with his punches (given back as it returns)
  let fIdleT = 0;                // s since his last punch finished
  // fight-mode arm springs, per point (0 = the normal GAIN): both arms stiffer on guard, the
  // punching arm much stiffer while it throws
  const fKp = new Float64Array(N), fKd = new Float64Array(N), fVl = new Float64Array(N);
  const fTx = new Float64Array(N), fTy = new Float64Array(N);
  const wTx = new Float64Array(N), wTy = new Float64Array(N);   // the walk pose, kept for the step-in

  // ---- the motion design's pose maths (ported from its fightpose.js) ----
  // A pose also carries each arm as joint angles, la / ra = [upper arm, forearm] (radians, stance frame:
  // 0 = toward the bag, PI/2 = down), and lj / rj: that arm is driven by its angles (a swing, like the
  // haymaker's whip) rather than by its hand with the elbow below it (the guard, straights, uppercuts).
  const fpClone = P => ({ pel: P.pel.slice(), torso: P.torso, head: P.head,
    lf: Object.assign({}, P.lf), rf: Object.assign({}, P.rf), lh: P.lh.slice(), rh: P.rh.slice(),
    la: P.la ? P.la.slice() : armAng(P.lh, 1), ra: P.ra ? P.ra.slice() : armAng(P.rh, 1), lj: !!P.lj, rj: !!P.rj });
  function fpAdd(P, D, k) {
    if (!D || !k) return P;
    if (D.pel) { P.pel[0] += D.pel[0] * k; P.pel[1] += D.pel[1] * k; }
    if (D.torso) P.torso += D.torso * k;
    if (D.head) P.head += D.head * k;
    for (const f of ['lf', 'rf']) if (D[f]) {
      if (D[f].heel) P[f].heel += D[f].heel * k;
      if (D[f].dx) P[f].x += D[f].dx * k;
      if (D[f].lift) P[f].lift += D[f].lift * k;
    }
    return P;
  }
  const fpCH = P => {
    const la = P.la || armAng(P.lh, 1), ra = P.ra || armAng(P.rh, 1);
    return [P.pel[0], P.pel[1], P.torso, P.head, P.lf.x, P.lf.heel, P.lf.lift, P.rf.x, P.rf.heel, P.rf.lift,
      P.lh[0], P.lh[1], P.rh[0], P.rh[1], la[0], la[1], ra[0], ra[1]];
  };
  const fpUNCH = v => ({ pel: [v[0], v[1]], torso: v[2], head: v[3], lf: { x: v[4], heel: v[5], lift: v[6] },
    rf: { x: v[7], heel: v[8], lift: v[9] }, lh: [v[10], v[11]], rh: [v[12], v[13]],
    la: [v[14], v[15]], ra: [v[16], v[17]], lj: false, rj: false });
  const CH_ANG = 14;             // channels from here on are angles (lead upper, lead fore, rear upper, rear fore)
  // the turn from angle a0 to a1 the short way round; an upper arm swinging close to half a turn goes down
  // past his side, not up over his head
  function angTurn(a1, a0, upper) {
    let d = a1 - a0;
    d -= TAU * Math.round(d / TAU);
    if (upper && Math.abs(d) > 0.8 * PI) {
      const lo = Math.min(a0, a0 + d), hi = Math.max(a0, a0 + d), down = PI / 2;
      if (down + TAU * Math.ceil((lo - down) / TAU) > hi) d -= sgn(d) * TAU;
    }
    return d;
  }
  const isUpperCh = c => c === CH_ANG || c === CH_ANG + 2;
  // mix two channel vectors, the angles the short way round
  const fpMix = (a, b, k) => a.map((x, c) => x + (c < CH_ANG ? b[c] - x : angTurn(b[c], x, isUpperCh(c))) * k);
  const angOf = q => [Math.atan2(q[1], q[0]), Math.atan2(q[3] - q[1], q[2] - q[0])];
  // an arm as angles from its hand (elbow below the shoulder->hand line: side 1, above: -1), and back
  function armAng(h, side) { return angOf(fpArmIK(h[0], h[1], side || 1)); }
  function armFK(a) {
    const ex = Math.cos(a[0]) * LEN.upper, ey = Math.sin(a[0]) * LEN.upper;
    return [ex, ey, ex + Math.cos(a[1]) * LEN.fore, ey + Math.sin(a[1]) * LEN.fore];
  }
  // a hand at (hx, hy) with the elbow on whichever side keeps the upper arm nearest the angle phi
  function ikNear(hx_, hy_, phi) {
    const A = fpArmIK(hx_, hy_, 1), B = fpArmIK(hx_, hy_, -1);
    const dA = Math.abs(angTurn(Math.atan2(A[1], A[0]), phi, false)), dB = Math.abs(angTurn(Math.atan2(B[1], B[0]), phi, false));
    return dB < dA ? B : A;
  }
  // both arms from their hands, elbows down (a pose built from hand positions)
  function armSync(P) { P.la = armAng(P.lh, 1); P.ra = armAng(P.rh, 1); P.lj = false; P.rj = false; return P; }
  // after mixing: an arm driven by its angles gets its hand from them, the others their angles from the hand
  function fpArms(P, jl, jr) {
    for (const [hk, ak, jf, j] of [['lh', 'la', 'lj', jl], ['rh', 'ra', 'rj', jr]]) {
      if (j) {
        const q = armFK(P[ak]), h = [q[2], q[3]], hc = fpClampHand(h);
        if (hc !== h) { const r = ikNear(hc[0], hc[1], P[ak][0]); P[ak] = angOf(r); P[hk] = [r[2], r[3]]; }
        else P[hk] = h;
      } else { P[hk] = fpClampHand(P[hk]); P[ak] = armAng(P[hk], 1); }
      P[jf] = !!j;
    }
    return P;
  }
  const fpFwd = p => 0.7 + 0.3 * clamp(p, 0.25, 1);    // forward travel (the reach) shrinks less with power...
  const fpBodyK = p => 0.4 + 0.6 * clamp(p, 0.25, 1);  // ...than dips, heel pivot and head
  // skip: how much of the chamber is already done (a held wind-up, or the live preview of this very punch)
  function fpTimeScale(ph, power, skip, type) {
    const p = clamp(power, 0.25, 1);
    switch (ph) {
      case 'chamber': return (0.6 + 0.4 * p) * (1 - clamp(skip || 0, 0, 0.92));
      case 'extend': return (EXT_K[type] || 1) / powK(p);   // harder = faster out (~1.6x quicker than a lazy one)...
      case 'impact': return 0.4 + 0.6 * p;     // ...sits in longer...
      case 'retract': return 0.62 + 0.13 * p;  // ...and snaps back (as fast as it went out), a little slower after a big one
      default: return 1;
    }
  }
  // the guard with the body on the left stick: lean, height -1..1 (+ = toward the bag / tall), bounce
  function fpGuard(lean, height, t, bounce) {
    const P = fpClone(FPD.GUARD), B = FPD.BODY;
    const armD = (d, k) => { P.lh[0] += d.lh[0] * k; P.lh[1] += d.lh[1] * k; P.rh[0] += d.rh[0] * k; P.rh[1] += d.rh[1] * k; };
    const l = clamp(lean, -1, 1), h = clamp(height, -1, 1);
    const kl = l >= 0 ? smooth(l) * 0.4 + l * 0.6 : smooth(-l) * 0.4 - l * 0.6;
    const kin = kl * (1 - 0.6 * Math.max(0, -h));   // ducking already carries the head forward
    if (l > 0) { fpAdd(P, B.leanIn, kin); armD(B.leanIn, kin); }
    if (l < 0) { fpAdd(P, B.leanBack, kl); armD(B.leanBack, kl); }
    if (h < 0) { fpAdd(P, B.duck, -h); armD(B.duck, -h); }
    if (h > 0) { fpAdd(P, B.tall, h); armD(B.tall, h); }
    if (bounce) {
      // on the balls of the feet: hips bob, heels lift at the top, a slow front/back rhythm
      const bo = FPD.BOUNCE, ph = TAU * bo.hz * t, b = bounce * (1 - 0.7 * Math.max(0, -h));
      P.pel[1] += -bo.amp * Math.sin(ph) * b;
      P.pel[0] += bo.sway * Math.sin(ph / 2) * b;
      const up = (0.5 + 0.5 * Math.sin(ph)) * bo.heel * b;
      P.lf.heel += up * 0.6; P.rf.heel += up;
    }
    P.lf.heel = Math.max(0, P.lf.heel); P.rf.heel = Math.max(0, P.rf.heel);
    return armSync(P);
  }
  function fpChamber(G, arm, w) {
    const P = fpClone(G), C = FPD.CHAMBER[arm], k = smooth(w), G0 = FPD.GUARD;
    fpAdd(P, C, k);
    P.lh = [lerp(G.lh[0], C.lh[0] + (G.lh[0] - G0.lh[0]), k), lerp(G.lh[1], C.lh[1] + (G.lh[1] - G0.lh[1]), k)];
    P.rh = [lerp(G.rh[0], C.rh[0] + (G.rh[0] - G0.rh[0]), k), lerp(G.rh[1], C.rh[1] + (G.rh[1] - G0.rh[1]), k)];
    P.lf.heel = Math.max(0, P.lf.heel); P.rf.heel = Math.max(0, P.rf.heel);
    return armSync(P);
  }
  function fpTimeline(M, power, skip) {
    const out = [];
    let tPrev = 0, tsPrev = 0;
    for (const k of M.keys) {
      const ts = tsPrev + (k.t - tPrev) * fpTimeScale(k.ph, power, skip, M.type);
      out.push({ k, ts });
      tPrev = k.t; tsPrev = ts;
    }
    return out;
  }
  // adj { hip, hand }: on the extend / impact keys, extra hip drive (px) so a punch reaches a bag a little
  // out of range, and a shorter arm (hand < 0) for one that has come too close
  function fpKeyPose(S, G, k, power, windup, isFirst, M, adj) {
    if (isFirst) return fpClone(S);
    const P = fpClone(G), kf = fpFwd(power), kb = fpBodyK(power);
    const ah = adj && (k.ph === 'extend' || k.ph === 'impact') ? adj : null;
    if (k.pel) P.pel[1] += k.pel[1] * kb;
    if (k.pel || ah) P.pel[0] += (k.pel ? k.pel[0] * kf : 0) + (ah ? ah.hip : 0);
    if (k.torso) P.torso += k.torso * kf;
    fpAdd(P, { head: k.head, lf: k.lf, rf: k.rf }, kb);
    P.lh = k.lh === 'G' || !k.lh ? G.lh.slice() : k.lh.slice();
    P.rh = k.rh === 'G' || !k.rh ? G.rh.slice() : k.rh.slice();
    if (ah && ah.hand && M) { const hk = M.arm === 'lead' ? 'lh' : 'rh'; P[hk][0] += ah.hand; }
    if (k.ph === 'chamber') {
      // a weaker punch loads less; a straight out of a held wind-up loads from the wind-up itself
      const c = 0.55 + 0.45 * clamp(power, 0.25, 1);
      P.lh = [lerp(G.lh[0], P.lh[0], c), lerp(G.lh[1], P.lh[1], c)];
      P.rh = [lerp(G.rh[0], P.rh[0], c), lerp(G.rh[1], P.rh[1], c)];
      if (M && M.type === 'straight' && windup > 0) {
        const v = fpCH(armSync(P)), vc = fpCH(fpChamber(G, M.arm, 1)), w = clamp(windup, 0, 1);
        Object.assign(P, fpUNCH(fpMix(v, vc, w)));
      }
    }
    P.lf.heel = Math.max(0, P.lf.heel); P.rf.heel = Math.max(0, P.rf.heel);
    armSync(P);
    if (M && M.joint) {
      // the punching arm by its joint angles (a key without them, the guard's: elbow down)
      const hk = M.arm === 'lead' ? 'lh' : 'rh', ak = M.arm === 'lead' ? 'la' : 'ra';
      if (Array.isArray(k[ak])) {
        let a = k[ak].slice();
        if (k.ph === 'chamber') {
          // a weaker punch loads less: the arm turns only part of the way back from the guard
          const c = 0.55 + 0.45 * clamp(power, 0.25, 1), g = armAng(G[hk], 1);
          a = [g[0] + angTurn(a[0], g[0], true) * c, g[1] + angTurn(a[1], g[1], false) * c];
        }
        if (ah && ah.hand) {
          // reach adjust: the fist moved along, the arm solved again with its elbow on the same side
          const q = armFK(a);
          a = angOf(ikNear(q[2] + ah.hand, q[3], a[0]));
        }
        P[ak] = a;
        const q = armFK(a); P[hk] = [q[2], q[3]];
      }
      P[M.arm === 'lead' ? 'lj' : 'rj'] = true;
    }
    return P;
  }
  function fpClampHand(h) {
    const d = Math.hypot(h[0], h[1]) || 1e-6, dc = clamp(d, HAND_MIN, REACH_SAFE);
    return dc === d ? h : [h[0] * dc / d, h[1] * dc / d];
  }
  // a move tMs after it started: S = the pose it started from, G = the live guard it works on
  function fpSample(M, tMs, power, windup, G, S, TL, adj) {
    const V = TL.map((e, i) => fpCH(fpKeyPose(S, G, e.k, power, windup, i === 0, M, adj || null)));
    for (let i = 1; i < V.length; i++) for (let c = CH_ANG; c < CH_ANG + 4; c++) V[i][c] = V[i - 1][c] + angTurn(V[i][c], V[i - 1][c], isUpperCh(c));
    const T = TL.map(e => e.ts), n = TL.length, end = T[n - 1];
    // an arm is driven by its angles if this move swings it, or it was still swinging when the move began
    const jl = !!S.lj || (!!M.joint && M.arm === 'lead'), jr = !!S.rj || (!!M.joint && M.arm === 'rear');
    if (tMs >= end) return { pose: fpArms(fpUNCH(V[n - 1]), false, false), phase: 'done', u: 1 };
    if (tMs <= 0) return { pose: fpArms(fpUNCH(V[0]), jl, jr), phase: TL[1].k.ph, u: 0 };
    let i = 1; while (T[i] < tMs) i++;
    const ph = TL[i].k.ph;
    let a = i - 1; while (a > 0 && TL[a].k.ph === ph) a--;      // the phase runs from key a...
    let b = i; while (b + 1 < n && TL[b + 1].k.ph === ph) b++;  // ...to key b, with one ease
    const ease = FP_EASE[(M.ease && M.ease[ph]) || 'inOut'] || FP_EASE.inOut;
    const u = (tMs - T[a]) / (T[b] - T[a]);
    const te = T[a] + ease(u) * (T[b] - T[a]);
    let s = a + 1; while (s < b && T[s] < te) s++;
    const t0 = T[s - 1], t1 = T[s], w = (te - t0) / Math.max(1e-6, t1 - t0);
    let out;
    if (b === a + 1) out = V[a].map((p0, c) => p0 + (V[b][c] - p0) * w);
    else {
      // arcs: cubic Hermite through the phase's keys (Catmull-Rom inside, one-sided at the ends)
      const tan = (j) => {
        const jl = Math.max(a, j - 1), jr = Math.min(b, j + 1), dt_ = T[jr] - T[jl];
        return V[j].map((v, c) => (V[jr][c] - V[jl][c]) / dt_);
      };
      const m0 = tan(s - 1), m1 = tan(s), h = t1 - t0, w2 = w * w, w3 = w2 * w;
      const h00 = 2 * w3 - 3 * w2 + 1, h10 = w3 - 2 * w2 + w, h01 = -2 * w3 + 3 * w2, h11 = w3 - w2;
      out = V[s - 1].map((p0, c) => h00 * p0 + h10 * h * m0[c] + h01 * V[s][c] + h11 * h * m1[c]);
    }
    return { pose: fpArms(fpUNCH(out), jl, jr), phase: ph, u };
  }
  // one step-drag cycle u = 0..1, dir +1 toward the bag (lead foot first, the rear drags after), -1
  // away (rear foot first); feet and hips relative to where the cycle started
  function fpShuffle(G, u, dir, L) {
    const P = fpClone(G), S = FPD.SHUFFLE, e = FP_EASE.inOut;
    const first = dir > 0 ? 'lf' : 'rf', second = dir > 0 ? 'rf' : 'lf';
    const u1 = clamp(u / S.leadFirst, 0, 1), u2 = clamp((u - S.rearFrom) / (1 - S.rearFrom), 0, 1);
    P[first].x += dir * L * e(u1); P[first].lift += S.lift[0] * Math.sin(PI * u1);
    P[second].x += dir * L * e(u2); P[second].lift += S.lift[1] * Math.sin(PI * u2);
    P[first].heel += 2 * Math.sin(PI * u1);
    const mid = (e(u1) + e(u2)) / 2, lag = clamp((u - S.pelvisLag) / (1 - S.pelvisLag), 0, 1);
    P.pel[0] += dir * L * lerp(mid, e(lag), 0.5);
    P.pel[1] += S.bob * Math.sin(PI * u);
    return P;
  }
  // elbow below the shoulder->hand line (his frame, y down), or above it for side -1; returns [elbow x, y, hand x, y]
  function fpArmIK(hx_, hy_, side) {
    let d = Math.hypot(hx_, hy_) || 1e-6;
    const ux = hx_ / d, uy = hy_ / d;
    d = clamp(d, HAND_MIN, REACH_SAFE);
    const a = (side < 0 ? -1 : 1) * Math.acos(clamp((LEN.upper * LEN.upper + d * d - LEN.fore * LEN.fore) / (2 * LEN.upper * d), -1, 1));
    const c = Math.cos(a), s = Math.sin(a);
    return [(ux * c - uy * s) * LEN.upper, (ux * s + uy * c) * LEN.upper, ux * d, uy * d];
  }
  // the toe pivots on the floor, a heel lift raises the ankle, a lift raises the whole foot
  function fpFoot(F) {
    const toeX = F.x + Math.sqrt(LEN.foot * LEN.foot - 4);
    const hl = Math.max(0, F.heel), rise = 2 + hl;
    const ax_ = toeX - Math.sqrt(Math.max(0, LEN.foot * LEN.foot - rise * rise));
    return [ax_, -4 - hl - F.lift, toeX, -2 - F.lift];
  }

  // ---- arena.js ----
  function arena() { const A = window.Arena; return A && typeof A === 'object' ? A : null; }
  function aCall(name, a, b, c, d, e) {
    const A = arena();
    if (!A || typeof A[name] !== 'function') return undefined;
    try { return A[name](a, b, c, d, e); } catch (err) {
      if (!arenaWarned) { arenaWarned = true; console.warn('Arena.' + name + ' failed', err); }
      return undefined;
    }
  }
  function arenaActive() { return mode === 'fight' && !!arena() && aCall('isActive') !== false; }
  function bagRadius() { const A = arena(), r = A && A.BAG ? Number(A.BAG.radius) : NaN; return r > 4 && r < 80 ? r : 17.5; }
  // the bag's centre line right now (it swings), else where it was hung
  function bagNowX() {
    const s = arena() ? aCall('state') : null;
    return s && Number.isFinite(s.x) && s.active !== false ? s.x : bagX;
  }
  // from his shoulders to the bag's surface, along his facing
  function bagDistNow() { return (bagNowX() - face * bagR - px[NECK]) * face; }

  // The bag's shape right now, for the fighter's own geometry (what of him it overlaps, how far its near
  // side is at a height and how fast that moves): the leather's axis, top -> bottom, from Arena.state(),
  // this step's and the last step's. Read once per step, after the bag moved.
  let bagG = null, bagGP = null, bagCornerR = 8, bagW2 = 9.1;
  function bagGeomStep() {
    const s = arenaActive() ? aCall('state') : null;
    const ok = s && s.active !== false && s.top && s.bottom && [s.top.x, s.top.y, s.bottom.x, s.bottom.y].every(Number.isFinite) &&
      Math.abs(s.bottom.y - s.top.y) > 20;
    const g = ok ? { tx: s.top.x, ty: s.top.y, bx: s.bottom.x, by: s.bottom.y } : null;
    bagGP = g && bagG ? bagG : g; bagG = g;
  }
  // signed distance from (x, y) to the leather (< 0 inside) and the outward normal
  function bagSD(Gm, x, y, out) {
    const ax = Gm.bx - Gm.tx, ay = Gm.by - Gm.ty, L = Math.hypot(ax, ay) || 1, ux = ax / L, uy = ay / L;
    const rx = x - (Gm.tx + Gm.bx) / 2, ry = y - (Gm.ty + Gm.by) / 2;
    const s = rx * ux + ry * uy, n = -rx * uy + ry * ux;
    const RC = bagCornerR, qs = Math.abs(s) - (L / 2 - RC), qn = Math.abs(n) - (bagR - RC);
    let d, gs, gn;
    if (qs > 0 && qn > 0) { const l = Math.hypot(qs, qn); d = l - RC; gs = qs / l; gn = qn / l; }
    else if (qs > qn) { d = qs - RC; gs = 1; gn = 0; }
    else { d = qn - RC; gs = 0; gn = 1; }
    if (s < 0) gs = -gs;
    if (n < 0) gn = -gn;
    out.d = d; out.nx = gs * ux - gn * uy; out.ny = gs * uy + gn * ux;
    // the leather's own velocity there (this step's pose against the last one)
    out.vx = 0; out.vy = 0;
    if (bagGP && bagGP !== Gm) {
      const bx_ = bagGP.bx - bagGP.tx, by_ = bagGP.by - bagGP.ty, L2 = Math.hypot(bx_, by_) || 1, vx_ = bx_ / L2, vy_ = by_ / L2;
      const qx = (bagGP.tx + bagGP.bx) / 2 + s * vx_ - n * vy_, qy = (bagGP.ty + bagGP.by) / 2 + s * vy_ + n * vx_;
      out.vx = (x - qx) / DT; out.vy = (y - qy) / DT;
    }
    return out;
  }
  // world x of the bag's near side (toward him) at height y, t s from now (a pendulum about where it hangs)
  function bagFaceX(Gm, y) {
    const k = (y - Gm.ty) / ((Gm.by - Gm.ty) || 1), c = Math.cos(Math.atan2(Gm.bx - Gm.tx, Gm.by - Gm.ty));
    return Gm.tx + clamp(k, 0.07, 0.93) * (Gm.bx - Gm.tx) - face * bagR / Math.max(0.5, c);
  }
  function bagFaceAt(y, t) {
    const rest = bagX - face * bagR;
    if (!bagG) return rest;
    const x0 = bagFaceX(bagG, y), v = clamp((x0 - bagFaceX(bagGP || bagG, y)) / DT, -600, 600);
    return x0 + v * t - 0.5 * bagW2 * (x0 - rest) * t * t;
  }

  // ---- switching ----
  function enterFight() {
    mode = 'fight'; modeT = 0;
    stopState = 0; stopT = 0; skidAmt = 0; catchT = 0; catchCount = 0; overT = 0; jQueue = 0; hardT = 0;
    fVel = Math.abs(vAct) > 8 ? vAct : 0;
    // he squares up where he comes to a stop, with the bag hung in front of him where the punches
    // reach it: its surface FPD.BAG.dist ahead of his shoulders in the guard
    const stopD = fVel * Math.abs(fVel) / (2 * F_DECEL);
    const G = FPD.GUARD;
    fBase = px[PELV] - face * G.pel[0];
    bagR = bagRadius();
    {
      const A = arena(), B = A && A.BAG ? A.BAG : {};
      const c = Number(B.cornerRadius), T = Number(B.period);
      bagCornerR = c > 0 && c < bagR ? c : 8;
      bagW2 = T > 0.5 && T < 10 ? (TAU / T) * (TAU / T) : 9.1;
    }
    bagX = fBase + stopD + face * (G.pel[0] + Math.sin(G.torso) * LEN.torso + FPD.BAG.dist + bagR);
    aCall('enter', { x: bagX, face });
    bagG = null; bagGP = null; bagGeomStep();
    fpCount = input.fpc;           // a punch count already there is not a punch
    cur = null; punQ = null; stag = null; chamberS = 0; stumbleT = 0; extremeT = 0; nextArm = 'lead'; fSnap = null;
    shuf.dir = 0; shuf.u = 0; pstep = null; preT = null; preK = 0; stepped = 0; fIdleT = 0; bagComing = 0;
    if (fightW === 0) {
      fLeanS = clamp(input.cx * face, -1, 1); fDuckS = Math.max(0, -input.cy); fTallS = Math.max(0, input.cy);
      fGoalPrev = null; fHipPrev = null; lastPose = null;
    }
  }

  function leaveFight() {
    mode = 'walk'; modeT = 0;
    aCall('exit');
    cur = null; punQ = null; stag = null; chamberS = 0; hitStop = 0; stumbleT = 0; fBusy = 0; fSnap = null;
    shuf.dir = 0; shuf.u = 0; pstep = null; preT = null; preK = 0; bagG = null; bagGP = null;
    vCmd = 0; aCmd = 0; base = px[PELV] - shiftX;
    jLastCount = input.jc; jQueue = 0;
    leanArmed = false; graceT = GRACE;   // a lean held from the stance mustn't floor him the moment he walks
  }

  // Switch only on his feet: a jump or a fall finishes first. A short dwell rides out a jittery switch.
  function updateMode(dt) {
    modeT += dt;
    const ready = phase === 'up' && jst === 0 && modeT >= 0.25;
    if (input.fon && mode === 'walk' && ready) enterFight();
    else if (!input.fon && mode === 'fight' && ready && !stag) leaveFight();
    fightW = approach(fightW, mode === 'fight' && phase === 'up' ? 1 : 0, dt / F_BLEND);
    sceneMix = approach(sceneMix, mode === 'fight' ? 1 : 0, dt / F_SCENE);
  }

  // ---- punches ----
  function moveOf(type, arm) { return FPD.MOVES[FPD.BY_TYPE[type][arm]]; }

  // one throw from the stick: the next arm goes now, or (while a punch is still on its way out) it
  // waits until that one is past its impact; one at most waits
  function requestPunch(type, p, windup) {
    const req = { type, p, windup };
    if ((cur && cur.phase !== 'retract') || stag) { if (!punQ) punQ = req; return; }
    startPunch(req);
  }

  function startPunch(req) {
    const arm = nextArm;
    nextArm = arm === 'lead' ? 'rear' : 'lead';
    const M = moveOf(req.type, arm), name = FPD.BY_TYPE[req.type][arm], p = clamp(req.p, 0.25, 1);
    const wind = clamp(Math.max(req.windup || 0, chamberS), 0, 1);
    // how much of the chamber is already done: a straight out of a held wind-up; an uppercut or haymaker
    // whose load the live wind-up has been showing (the stick went through the bottom / over the top)
    const pre = preT === req.type ? preK : 0;
    // (a straight thrown straight from the guard still loads a little, but quicker than the design's chamber)
    const skip = req.type === 'straight' ? Math.max(0.9 * wind, 0.45) : Math.max((M.windupSkip || 0) * wind, 0.92 * pre);
    const TL = fpTimeline(M, p, skip);
    let tExt = 0;
    for (const e of TL) if (e.k.ph === 'extend') tExt = e.ts;
    const rec = { type: req.type, arm, power: req.p, landed: false, newtons: 0, t: performance.now() / 1000 };
    const PM = PUNCH[name] || { m: 2, push: 0 };
    cur = {
      type: req.type, arm, M, p, w: wind, TL, end: TL[TL.length - 1].ts / 1000, tExt: tExt / 1000,
      t: 0, phase: 'chamber', u: 0, S: lastPose ? fpClone(lastPose) : fpClone(FPD.GUARD),
      // reach: where the bag will be when the fist gets there (it swings): the hips drive further, past
      // that the lead foot steps in; one that has come too close is thrown shorter
      neck0: gNeckX === null ? px[NECK] : gNeckX, yHit: py[NECK] + (req.type === 'uppercut' ? -4 : -16),
      reach: 0, adj: { hip: 0, hand: 0 }, aim: moveReach(M, p),
      landed: false, hold: null, done: false, rec,
      // power is speed (the extension above) and weight: a lazy punch has less of the body behind it
      mass: PM.m * (0.25 + 0.75 * p) * (1 + 0.1 * Math.max(0, fLeanS)), vRef: (PM.v || 900) * (0.4 + 0.6 * powK(p)),
      push: PM.push * (0.15 + 0.85 * p) * (1 + 0.1 * Math.max(0, fLeanS)),
    };
    trackReach(0);
    chamberS = 0; preK = 0; preT = null;
    fThrown++;
    fLastPunch = rec;      // the HUD's punch card: one object (type, arm, power, t) for the whole punch
  }

  // How far in front of the guard's shoulders a move's glove reaches at the end of its extension, at power
  // p (a lazier punch drives its hips and lean forward less). It is aimed to meet the bag F_SPARE short of
  // that, while the fist is still travelling fast rather than with the arm already locked out.
  const F_SPARE = 10;
  function moveReach(M, p) {
    let k = null;
    for (const e of M.keys) if (e.ph === 'extend') k = e;
    if (!k) return FPD.BAG.dist + F_SPARE;
    const g = FPD.GUARD.torso, kf = fpFwd(p), hk = M.arm === 'lead' ? 'lh' : 'rh';
    const fwd = (k.pel ? k.pel[0] * kf : 0) + LEN.torso * (Math.sin(g + (k.torso || 0) * kf) - Math.sin(g));
    const hand = Array.isArray(k[hk]) ? fpClampHand(k[hk])[0] : FPD.GUARD[hk][0];
    return fwd + hand + F_HIT_R;
  }
  // The punch follows the bag until it's committed (the last third of the extension): the gap at the moment
  // the fist gets there, from the guard's shoulders where the punch started.
  function trackReach(dt) {
    if (!cur || cur.landed || !arenaActive()) return;
    const left = cur.tExt - cur.t;
    if (dt > 0 && left < 0.33 * cur.tExt) return;
    const gap = (bagFaceAt(cur.yHit, Math.max(0, left)) - cur.neck0) * face;
    const want = clamp(gap - (cur.aim - F_SPARE), F_REACH.min, F_REACH.hip + F_REACH.step);
    cur.reach = dt > 0 ? approach(cur.reach, want, 350 * dt) : want;
    const r = cur.reach;
    cur.adj.hip = clamp(r, -4, F_REACH.hip);
    cur.adj.hand = Math.min(0, r + 4);
    // out of range: a step in, the lead foot landing as the fist does (never closer than F_NEAR to where
    // the bag hangs, and not on top of a shuffle)
    let L = Math.max(0, r - F_REACH.hip);
    const near = (bagX - face * bagR - fBase) * face;
    L = Math.min(L, F_REACH.step, near - (F_NEAR - F_JAM - 1));
    if (pstep && pstep.t < pstep.tLead * 0.6) pstep.L = Math.max(pstep.L, L);
    else if (!pstep && L >= 3) {
      // a step back he was taking to give the bag room is cut short: the punch goes after it instead
      if (shuf.dir < 0 && shuf.give) {
        const d = shuf.L * smooth(shuf.u);
        fBase -= face * d; stepped += shuf.L - d; shuf.dir = 0; shuf.u = 0; shuf.give = false;
      }
      // (the lead foot lands a little before the fist does, so the hips are behind it when it gets there)
      if (!shuf.dir) pstep = { L, t: 0, tLead: Math.max(0.04, 0.75 * (cur.tExt - cur.t)), tRear: 0.14 };
    }
  }
  function stepStepIn(dt) {
    if (!pstep) return;
    pstep.t += dt;
    if (pstep.t >= pstep.tLead + pstep.tRear) { fBase += face * pstep.L; stepped += pstep.L; pstep = null; }
  }
  // Rolling with the bag: having followed it in with his punches, he gives that ground back as it swings
  // home at him (nothing on its way out, the stick not leaning in) instead of standing there to be bumped.
  let bagComing = 0;             // smoothed speed of the bag's near side toward him (px/s)
  function giveGround(dt) {
    if (!bagG) return;
    const y = py[NECK] - 16, x0 = bagFaceX(bagG, y), x1 = bagFaceX(bagGP || bagG, y);
    bagComing += (-(x0 - x1) / DT * face - bagComing) * Math.min(1, dt * 10);
    if (stepped < 3 || shuf.dir || pstep || stag || punQ || (cur && cur.phase !== 'retract') || fLeanS > 0.3 || chamberS > 0.25 || preK > 0.25) return;
    // the bag swinging home at him and about to be inside his range, or, once the flurry is over, him
    // left jammed up closer than he'd stand to it
    const soon = gNeckX === null ? FPD.BAG.dist : (bagFaceAt(y, 0.3) - gNeckX) * face;
    const jammed = (bagX - face * bagR - fBase) * face < F_NEAR - 2 && fIdleT > 0.35;
    if (!(bagComing > 20 && soon < FPD.BAG.dist - 2) && !jammed) return;
    const L = Math.min(stepped, 16);
    const before = shuf.dir;
    startShuffle(-1, L, 0.2);
    if (shuf.dir !== before) { stepped = Math.max(0, stepped - shuf.L); shuf.give = true; }
  }
  // the step in, on the stance pose: the lead foot slides in with the hips driving behind the punch, the
  // rear foot follows once it has landed
  function fpStepIn(G, S) {
    const P = fpClone(G), e = FP_EASE.inOut;
    const u1 = clamp(S.t / S.tLead, 0, 1), u2 = clamp((S.t - S.tLead) / S.tRear, 0, 1);
    P.lf.x += S.L * e(u1); P.lf.lift += 2.5 * Math.sin(PI * u1);
    P.rf.x += S.L * e(u2); P.rf.lift += 1.2 * Math.sin(PI * u2);
    P.rf.heel += 3 * Math.sin(PI * Math.min(1, u1 * 1.2));
    P.pel[0] += S.L * e(u1);
    return P;
  }

  function stepPunch(dt) {
    if (cur) {
      cur.t += dt;
      trackReach(dt);
      if (!cur.done && cur.t >= cur.tExt) {
        cur.done = true;
        // a big haymaker that finds nothing while he leans right over: he stumbles a step after it
        if (!cur.landed && cur.type === 'haymaker' && cur.p >= 0.6 && fLeanS > 0.85 && extremeT > 0.4) {
          stumbleT = 0.4;
          if (!shuf.dir) startShuffle(1, 15, 0.26);
        }
      }
      if (cur.t >= cur.end) cur = null;
    }
    if (punQ && (!cur || cur.phase === 'retract') && !stag) { const r = punQ; punQ = null; startPunch(r); }
    // arm springs: guard x2; an arm winding up follows the stick back hard and fast; the punching arm
    // kp 2600 / kd 96 / feed-forward 3200 while it throws and snaps back nearly as hard, and the other
    // hand is pulled back to the chin with it (hikite)
    for (const i of [EA, HA, EB, HB]) { fKp[i] = 900; fKd[i] = 64; fVl[i] = 1400; }
    fBusy = 0;
    if ((!cur || cur.phase === 'retract') && (chamberS > 0.02 || preK > 0.02) && !stag) {
      for (const i of ARMS[nextArm]) { fKp[i] = 1800; fKd[i] = 82; fVl[i] = 2400; }
    }
    if (cur) {
      const ph = cur.phase, hard = ph === 'extend' || ph === 'impact';
      fBusy = ph === 'retract' ? 1 - smooth(cur.u) : 1;
      for (const i of ARMS[cur.arm]) {
        fKp[i] = hard ? 2600 : ph === 'chamber' ? 1900 : 1500;
        fKd[i] = hard ? 96 : ph === 'chamber' ? 84 : 76;
        fVl[i] = hard ? 3200 : ph === 'chamber' ? 2400 : 2000;
      }
      if (hard) for (const i of ARMS[cur.arm === 'lead' ? 'rear' : 'lead']) { fKp[i] = 1500; fKd[i] = 76; fVl[i] = 2000; }
    }
  }

  // ---- footwork ----
  function startShuffle(dir, L, period) {
    if (arenaActive()) {
      // toward the bag never closer than F_NEAR; away not out of the frame
      const near = (bagX - face * bagR - fBase) * face;
      L = Math.min(L, dir > 0 ? near - F_NEAR : F_FAR - near);
    }
    if (L < 2) return;
    shuf.dir = dir; shuf.u = 0; shuf.L = L; shuf.period = period;
  }
  function stepShuffle(dt) {
    if (shuf.dir) {
      // a started step always finishes, so the feet are never left split
      shuf.u += dt / shuf.period;
      if (shuf.u >= 1) {
        fBase += face * shuf.dir * shuf.L;
        if (shuf.dir < 0 && !shuf.give) stepped = Math.max(0, stepped - shuf.L);
        shuf.dir = 0; shuf.u = 0; shuf.give = false;
      }
    }
    // past 0.6 of lean he shuffles that way: 8..18 px steps, ~33..95 px/s (shorter steps ducked)
    const al = Math.abs(fLeanS);
    if (!shuf.dir && !stag && !pstep && al > 0.6) {
      const k = clamp((al - 0.6) / 0.4, 0, 1), S = FPD.SHUFFLE;
      startShuffle(sgn(fLeanS), lerp(S.stepLen[0], S.stepLen[1], k) * (1 - 0.4 * fDuckS), lerp(S.period[0], S.period[1], k) / 1000);
    }
  }

  function fightInput(dt) {
    // live wind-up of the next arm: follows the stick back quickly and lets go slowly (the throw is a
    // swing through the middle, so the fist stays cocked until the punch fires)
    const ch = input.fch;
    chamberS = ch > chamberS ? approach(chamberS, ch, dt * 16) : approach(chamberS, ch, dt * 2.6);
    // the stick going down (up) while wound up loads an uppercut (haymaker): shown at once, and held for the
    // throw, which comes back through the middle on its way forward. Once loaded, it stays loaded for as
    // long as the stick stays in that corner (the pull back fades there: it is up or down, not back).
    const ay = input.fay, side = ay < 0 ? 'uppercut' : 'haymaker', held = preT === side && preK > 0.2;
    const want = Math.abs(ay) > 0.3 && (chamberS > 0.15 || held) ? side : null;
    if (want && want !== preT && (!preT || preK < 0.5 || Math.abs(ay) > 0.45)) { preT = want; preK = 0; }
    if (preT) {
      const k = want === preT ? Math.min(1, Math.abs(ay) / 0.45) * Math.max(smooth(chamberS), held ? preK : 0) : 0;
      preK = k > preK ? approach(preK, k, dt * 30) : Math.max(k, preK - dt * 3);
      if (preK <= 0) preT = null;
    }
    if (input.fpc !== null) {
      if (fpCount === null) fpCount = input.fpc;
      else if (input.fpc !== fpCount) {
        if (input.fpc > fpCount) requestPunch(input.fpt, input.fpp, input.fpw);
        fpCount = input.fpc;
      }
    }
  }

  function fightUpdate(dt) {
    if (fightW < 0.02) {
      // just squared up (or back up after a fall): the stance starts from where he stands
      fBase = px[PELV] - face * FPD.GUARD.pel[0];
      shuf.dir = 0; shuf.u = 0; cur = null; stag = null; punQ = null; pstep = null; stepped = 0;
    }
    fightInput(dt);
    // left stick: lean toward (+) / away from the bag, duck, stand tall
    fLeanS += (clamp(input.cx * face, -1, 1) - fLeanS) * Math.min(1, dt * 9);
    fDuckS += (Math.max(0, -input.cy) - fDuckS) * Math.min(1, dt * 9);
    fTallS += (Math.max(0, input.cy) - fTallS) * Math.min(1, dt * 6);
    extremeT = Math.abs(fLeanS) > 0.85 ? extremeT + dt : 0;
    stumbleT = Math.max(0, stumbleT - dt);
    // stepping in at speed: he glides to a stop
    if (fVel) { fVel = approach(fVel, 0, F_DECEL * dt); fBase += fVel * dt; }
    if (stag) {
      stag.t += dt;
      // the stagger stepped him back: the stance starts again from there
      if (stag.t >= stag.end) { fBase -= face * stag.back * stag.k; stepped = Math.max(0, stepped - stag.back * stag.k); stag = null; }
    }
    stepShuffle(dt);
    stepPunch(dt);
    stepStepIn(dt);
    fIdleT = cur || punQ ? 0 : fIdleT + dt;
    giveGround(dt);
    if (arenaActive()) {
      const nearMin = stepped > 0 ? F_NEAR - F_JAM : F_NEAR;
      if ((bagX - face * bagR - fBase) * face < nearMin - 1 && !shuf.dir && !stag && !pstep) fBase = bagX - face * (bagR + nearMin);
      if (Math.abs(bagX - px[PELV]) > 10 && sgn(bagX - px[PELV]) !== face) { face = sgn(bagX - px[PELV]); flipT = 0.3; }
    }
  }

  // stepping out: the stance lets go of him where he is (no pull back to the old spot)
  function fightFollow() {
    fBase = px[PELV] - face * (lastPose ? lastPose.pel[0] : 0);
    fVel = 0; fBusy = 0; shuf.dir = 0; shuf.u = 0;
    for (const i of [EA, HA, EB, HB]) fKp[i] = 0;
  }

  // Close to the bag, the guard and a lean stop just short of where it hangs at rest (or further out, while
  // it has swung away): he doesn't lean on the leather (that would shove 35 kg about every step). A bag
  // swinging back at him still reaches him (giveToBag, fightContacts).
  function keepOffBag(P) {
    if (!arenaActive()) return P;
    let surf = (bagX - face * bagR - fBase) * face;            // the resting bag's surface, stance frame
    if (bagG) surf = Math.max(surf, (bagFaceX(bagG, py[NECK] - 10) - fBase) * face);
    const over = P.pel[0] + Math.sin(P.torso) * LEN.torso + Math.sin(P.head) * LEN.neck + 11 - (surf - 2);
    if (over > 0) { const d = over / (LEN.torso + LEN.neck); P.torso -= d; P.head -= d; }
    const room = surf - (P.pel[0] + Math.sin(P.torso) * LEN.torso) - F_HIT_R - 1;
    let moved = false;
    for (const hk of ['lh', 'rh']) if (P[hk][0] > room) { P[hk][0] = Math.max(room, 6); moved = true; }
    return moved ? armSync(P) : P;
  }

  const BODY_LEAD_MS = 26;
  // The fight pose of this step (stance frame)
  function fightPose() {
    const G = fpGuard(fLeanS, fTallS - fDuckS, simTime, 1 - 0.85 * fBusy);
    let B = keepOffBag(shuf.dir ? fpShuffle(G, shuf.u, shuf.dir, shuf.L) : G);
    if (pstep) B = fpStepIn(B, pstep);
    if (stumbleT > 0) B.torso += 0.14 * Math.sin(PI * stumbleT / 0.4);
    gNeckX = fBase + face * (B.pel[0] + Math.sin(B.torso) * LEN.torso);   // the guard's shoulders (punches start from here)
    // live wind-up of the next arm while the other one isn't on its way out; the stick going down
    // previews an uppercut's load (hand dropped, knees dipped), going up a haymaker's (cocked overhead)
    if ((chamberS > 0.001 || (preT && preK > 0)) && (!cur || cur.phase === 'retract') && !stag) {
      const B0 = B;
      B = fpChamber(B0, nextArm, chamberS);
      if (preT && preK > 0) {
        const pv = moveOf(preT, nextArm), lead = nextArm === 'lead', hk = lead ? 'lh' : 'rh';
        const key = pv.keys[1], K = fpKeyPose(B0, B0, key, 1, 0, false, pv, null);
        const vB = fpCH(B), vK = fpCH(K), kb = 0.75 * preK;
        // the body leans into the load less than the hand does (it is still the guard until the throw)
        const P_ = fpUNCH(fpMix(vB, vK, kb));
        if (pv.joint) {
          // a haymaker's load: the arm turns back into it (elbow back, fist cocked behind the head)
          const vA = fpMix(vB, vK, preK), c = lead ? CH_ANG : CH_ANG + 2;
          P_[lead ? 'la' : 'ra'] = [vA[c], vA[c + 1]];
        } else if (Array.isArray(key[hk])) P_[hk] = lerp2(B[hk], key[hk], preK);
        B = fpArms(P_, pv.joint && lead, pv.joint && !lead);
      }
    }
    let P = B;
    if (stag) {
      // bumped: the move's own keys, scaled down for a light bump (from the pose he was in, which
      // heads back to the guard as it would have without the bump)
      const s = fpSample(FPD.STAGGER, stag.t * 1000, 1, 0, B, stag.S, stag.TL, 0);
      const vS = fpCH(stag.S), vB = fpCH(B), vT = fpCH(s.pose), r = smooth(stag.t / 0.07);
      P = fpArms(fpUNCH(fpMix(fpMix(vS, vB, r), vT, stag.k)), s.pose.lj, s.pose.rj);
      for (const L of [FPD.STAGGER.stepLift, FPD.STAGGER.dragLift]) {
        if (!L) continue;
        const u = (stag.t * 1000 - L.from) / (L.to - L.from);
        if (u > 0 && u < 1) P[L.foot].lift += L.height * Math.sin(PI * u) * stag.k;
      }
    } else if (cur) {
      const s = fpSample(cur.M, cur.t * 1000, cur.p, cur.w, B, cur.S, cur.TL, cur.adj);
      P = s.pose;
      // the hips lead and the fist arrives last: the body runs a little ahead of the arms (eased in, so
      // the start doesn't jump), which also makes up for the hips' heavier springs lagging the arms'
      const lead = BODY_LEAD_MS * smooth(cur.t / 0.05);
      if (lead > 0.5) {
        const b = fpSample(cur.M, cur.t * 1000 + lead, cur.p, cur.w, B, cur.S, cur.TL, cur.adj).pose;
        P.pel = b.pel; P.torso = b.torso; P.head = b.head; P.lf = b.lf; P.rf = b.rf;
      }
      cur.phase = s.phase === 'done' ? 'retract' : s.phase;
      cur.u = s.u;
      // the swing through the air (with sound on): louder and brighter the harder it's thrown
      if (cur.phase === 'extend' && !cur.whoosh) { cur.whoosh = true; if (cur.p >= 0.4) aCall('whoosh', cur.p); }
    }
    lastPose = P;
    return P;
  }

  // The fight pose as muscle targets, into fTx / fTy (world)
  function fightTargets() {
    const P = fightPose();
    const f = face, hx = px[PELV], hy = py[PELV];
    const gx = fBase + f * P.pel[0];
    fGoalVX = fGoalPrev === null ? 0 : clamp((gx - fGoalPrev) / DT, -500, 500);
    fHipV = fHipPrev === null ? 0 : clamp((-P.pel[1] - fHipPrev) / DT, -500, 500);
    fGoalPrev = gx; fHipPrev = -P.pel[1]; fGoalX = gx;
    fTx[PELV] = gx; fTy[PELV] = P.pel[1];
    // torso and head hang on the actual hips, so the lean stays right while the hips catch up
    const nx = hx + f * Math.sin(P.torso) * LEN.torso, ny = hy - Math.cos(P.torso) * LEN.torso;
    fTx[NECK] = nx; fTy[NECK] = ny;
    fTx[HEAD] = nx + f * Math.sin(P.head) * LEN.neck; fTy[HEAD] = ny - Math.cos(P.head) * LEN.neck;
    for (const arm of ['lead', 'rear']) {
      const [e, h] = ARMS[arm], joint = arm === 'lead' ? P.lj : P.rj, phi = (arm === 'lead' ? P.la : P.ra)[0];
      let rx = arm === 'lead' ? P.lh[0] : P.rh[0], ry = arm === 'lead' ? P.lh[1] : P.rh[1];
      let ik = joint ? armFK(arm === 'lead' ? P.la : P.ra) : null;
      if (cur && cur.arm === arm && cur.hold) {
        ik = null;
        // a fist that met the bag stays there through the impact (driving on through it a little for a
        // power punch), then comes back along the move's own retract (its path shifted by where the
        // fist really stopped, the shift fading out)
        let hwx = cur.hold[0], hwy = cur.hold[1];
        if (cur.ft) { const e_ = easeOut2((cur.t - cur.ft.t0) / 0.07) * cur.ft.len; hwx += cur.ft.dx * e_; hwy += cur.ft.dy * e_; }
        const hr = [(hwx - nx) * f, hwy - ny];
        if (cur.phase !== 'retract') { rx = hr[0]; ry = hr[1]; cur.holdOff = null; }
        else {
          if (!cur.holdOff) cur.holdOff = [hr[0] - rx, hr[1] - ry];
          const k = 1 - smooth(cur.u);
          rx += cur.holdOff[0] * k; ry += cur.holdOff[1] * k;
        }
      }
      if (!ik) ik = joint ? ikNear(rx, ry, phi) : fpArmIK(rx, ry);
      fTx[e] = nx + f * ik[0]; fTy[e] = ny + ik[1];
      fTx[h] = nx + f * ik[2]; fTy[h] = ny + ik[3];
      // the arm hangs from the shoulder he really has: a hand target out of its reach would drag the whole
      // body after it (a lunge on every punch that misses, and a reach nobody can plan a punch with)
      const dxn = fTx[h] - px[NECK], dyn = fTy[h] - py[NECK], dn = Math.hypot(dxn, dyn);
      if (dn > REACH_SAFE) {
        const k2 = joint ? ikNear(f * dxn, dyn, Math.atan2(ik[1], ik[0])) : fpArmIK(f * dxn, dyn);
        fTx[e] = px[NECK] + f * k2[0]; fTy[e] = py[NECK] + k2[1];
        fTx[h] = px[NECK] + f * k2[2]; fTy[h] = py[NECK] + k2[3];
      }
    }
    for (const [k, a, to, F] of [[KA, AA, TA, P.lf], [KB, AB, TB, P.rf]]) {
      const ft = fpFoot(F);
      fTx[a] = fBase + f * ft[0]; fTy[a] = ft[1];
      fTx[to] = fBase + f * ft[2]; fTy[to] = ft[3];
      const [kx, ky] = legIK(hx, hy, fTx[a], fTy[a], faceS);
      fTx[k] = kx; fTy[k] = ky;
    }
    giveToBag();
  }

  // The swinging bag where his guard and body would be: they give way (the targets move out of the
  // leather) instead of the muscles shoving 35 kg about every step. The fist on its way out is left alone
  // (it is meant to hit), as is one sitting in its dent.
  // [a, b, t (a..b), radius, points that move]
  const GIVE_PTS = [
    [HEAD, HEAD, 0, 11, [HEAD]], [NECK, NECK, 0, 9, [NECK, HEAD, EA, HA, EB, HB]],
    [PELV, NECK, 0.7, 10, [NECK, HEAD, EA, HA, EB, HB]], [PELV, NECK, 0.4, 10, [NECK, HEAD, EA, HA, EB, HB]],
    [NECK, EA, 0.6, 4, [EA, HA]], [EA, EA, 0, 5, [EA, HA]], [EA, HA, 0.5, 5, [EA, HA]], [HA, HA, 0, F_HIT_R, [HA]],
    [NECK, EB, 0.6, 4, [EB, HB]], [EB, EB, 0, 5, [EB, HB]], [EB, HB, 0.5, 5, [EB, HB]], [HB, HB, 0, F_HIT_R, [HB]],
  ];
  const SD_ = { d: 0, nx: 0, ny: 0, vx: 0, vy: 0 };
  function giveToBag() {
    if (!bagG || !arenaActive()) return;
    // the punching fist itself is left alone; its elbow and forearm still give (an overhand's elbow
    // would otherwise follow the fist into the bag's top corner)
    const busy = cur && (cur.phase === 'chamber' || cur.phase === 'extend' || cur.phase === 'impact') ? [ARMS[cur.arm][1]] : null;
    for (let it = 0; it < 2; it++) {
      for (const [a, b, t, r, mv] of GIVE_PTS) {
        if (busy && a === busy[0] && b === busy[0]) continue;
        const x = lerp(fTx[a], fTx[b], t), y = lerp(fTy[a], fTy[b], t);
        bagSD(bagG, x, y, SD_);
        // a little ahead of where the bag is going (it moves on during this step)
        const ahead = Math.max(0, -(SD_.vx * SD_.nx + SD_.vy * SD_.ny)) * DT * 2;
        const pen = r + 1 + ahead - SD_.d;
        if (pen <= 0) continue;
        const k = Math.min(pen, 30);
        for (const i of mv) {
          if (busy && busy.includes(i)) continue;
          fTx[i] += SD_.nx * k; fTy[i] += SD_.ny * k;
        }
      }
    }
  }

  // Lay the fight pose over the walk pose. The feet step across instead of sliding: squaring up, the
  // lead foot steps forward, then the rear foot back (the other way round stepping out).
  function blendFight(fw) {
    const partial = fightW < 1;
    if (partial) for (let i = 0; i < N; i++) { wTx[i] = tx[i]; wTy[i] = ty[i]; }
    for (let i = 0; i < N; i++) { tx[i] = lerp(tx[i], fTx[i], fw); ty[i] = lerp(ty[i], fTy[i], fw); }
    if (!partial) return;
    for (const [k, a, to, w0] of [[KA, AA, TA, fightW / 0.6], [KB, AB, TB, (fightW - 0.4) / 0.6]]) {
      const w = smooth(w0), lift = 5 * Math.sin(PI * w);
      tx[a] = lerp(wTx[a], fTx[a], w); ty[a] = lerp(wTy[a], fTy[a], w) - lift;
      tx[to] = lerp(wTx[to], fTx[to], w); ty[to] = lerp(wTy[to], fTy[to], w) - lift;
      const [kx, ky] = legIK(px[PELV], py[PELV], tx[a], ty[a], faceS);
      tx[k] = kx; ty[k] = ky;
    }
  }

  // move a point out of the bag and stop it moving into it (relative to the bag's surface); what the
  // bag gives it outward is capped, so a swinging bag shoves but never flings
  function pushOut(i, c, recoil, cap) {
    const nx = c.nx, ny = c.ny, d = Math.min(c.depth, 12);
    px[i] += nx * d; py[i] += ny * d; ox[i] += nx * d; oy[i] += ny * d;
    const bvx = Number(c.vx) || 0, bvy = Number(c.vy) || 0;
    let vx = (px[i] - ox[i]) / DT, vy = (py[i] - oy[i]) / DT;
    const rn = (vx - bvx) * nx + (vy - bvy) * ny;
    if (rn < 0) { vx -= rn * nx; vy -= rn * ny; }
    const vn = vx * nx + vy * ny;
    if (vn > cap) { vx -= (vn - cap) * nx; vy -= (vn - cap) * ny; }
    if (recoil) { vx += nx * recoil; vy += ny * recoil; }
    ox[i] = px[i] - vx * DT; oy[i] = py[i] - vy * DT;
  }

  // The drive on through the bag after the snap (legs and hips behind the fist): one more, inelastic,
  // exchange at the fist worth cur.push kg px/s. It's what swings a heavy bag (a jab, all snap, barely moves
  // it). A bag already running away from him gets less of it (the fist can't follow it faster than
  // PUSH_V), and the bag's swing is never driven past SWING_CAP.
  function drivePush(c, away0) {
    if (!(cur.push > 0)) return;
    const s = aCall('state'), sw = s && Number.isFinite(s.swingDeg) ? s.swingDeg : 0;
    let J = cur.push * clamp(1 - Math.max(0, away0) / PUSH_V, 0, 1);
    J *= clamp(1 - (sw / SWING_CAP) * (sw / SWING_CAP), 0, 1);
    if (J < 1) return;
    const h = ARMS[cur.arm][1], m = 6, mb = Number(c.bagMass) > 0 ? Number(c.bagMass) : 20, dv = J * (1 / m + 1 / Math.min(mb, 200));
    const bvx = Number(c.vx) || 0, bvy = Number(c.vy) || 0;
    aCall('contact', { x: px[h] - c.nx * 1.5, y: py[h] - c.ny * 1.5 }, { x: bvx - c.nx * dv, y: bvy - c.ny * dv }, F_HIT_R, m, 'body');
  }

  function punchLands(c) {
    const pw = clamp(Number(c.power) || 0, 0, 1);
    const [e, h] = ARMS[cur.arm];
    cur.landed = true;
    cur.hold = [px[h], py[h]];       // the fist stays where it hit for the impact, then comes back
    // ...sinking into the leather a little, along its own path (an uppercut drives up the bag rather
    // than shoving it away)
    let fdx = (px[h] - ox[h]) / DT, fdy = (py[h] - oy[h]) / DT;
    const fl = Math.hypot(fdx, fdy) || 1;
    fdx = 0.5 * fdx / fl - 0.5 * c.nx; fdy = 0.5 * fdy / fl - 0.5 * c.ny;
    const dl = Math.hypot(fdx, fdy) || 1;
    const len = FOLLOW[cur.type][cur.arm === 'lead' ? 0 : 1] * (0.4 + 0.6 * clamp((cur.p - 0.25) / 0.75, 0, 1));
    cur.ft = { dx: fdx / dl, dy: fdy / dl, len, t0: cur.t };
    cur.rec.landed = true; cur.rec.newtons = Math.max(0, Math.round(Number(c.newtons) || 0));
    cur.rec.hit = Math.round(pw * 100) / 100;
    fLanded++;
    fCombo = simTime - fLastLand < 1.2 ? fCombo + 1 : 1; fLastLand = simTime;
    // hit-stop: everything holds still for a beat (40..70 ms, harder = longer); a little shake on big ones
    hitStop = 0.04 + 0.03 * pw;
    if (pw > 0.45) { fShakeT = 0.16; fShakeA = 1 + 4.5 * pw; }
    // the elbow stops with the fist instead of folding on through, and no feed-forward kick from the
    // target jumping back to the hit point
    ox[e] = px[e] - (px[e] - ox[e]) * 0.4; oy[e] = py[e] - (py[e] - oy[e]) * 0.4;
    fSnap = [e, h];
  }

  function staggered(speed) {
    if (stag || phase !== 'up') return;
    const TL = fpTimeline(FPD.STAGGER, 1, 0);
    let back = 0;
    for (const e of TL) if (e.k.lf && e.k.lf.dx) back = -e.k.lf.dx;
    // a heavy bag swings back slowly (~0.4..1 m/s after a big hit): scaled from a nudge to the full stagger
    stag = { t: 0, S: lastPose ? fpClone(lastPose) : fpClone(FPD.GUARD), TL, end: TL[TL.length - 1].ts / 1000, back,
      k: clamp((speed - 25) / 60, 0.35, 1) };
    fHitBy = { t: performance.now() / 1000, speed: Math.round(speed) };
    cur = null; punQ = null; chamberS = 0;      // a punch on its way is smothered
    if (shuf.dir) { fBase += face * shuf.dir * shuf.L * smooth(shuf.u); shuf.dir = 0; shuf.u = 0; }
    if (pstep) { const d = pstep.L * smooth(pstep.t / (pstep.tLead + pstep.tRear)); fBase += face * d; stepped += d; pstep = null; }
  }

  // Him against the bag, sampled along the body and arms (the tilted bag catches forearms and chest, not
  // just joints): [a, b, t (a..b), radius, kg, points pushed out]
  const BODY_PTS = [
    [HEAD, HEAD, 0, 11, 5, [HEAD]], [NECK, NECK, 0, 9, 10, [NECK]],
    [PELV, NECK, 0.7, 10, 12, [NECK, PELV]], [PELV, NECK, 0.4, 10, 12, [NECK, PELV]], [PELV, PELV, 0, 10, 12, [PELV]],
    [NECK, EA, 0.6, 4, 0.8, [EA]], [EA, EA, 0, 5, 0.8, [EA]], [EA, HA, 0.5, 5, 0.8, [EA, HA]],
    [NECK, EB, 0.6, 4, 0.8, [EB]], [EB, EB, 0, 5, 0.8, [EB]], [EB, HB, 0.5, 5, 0.8, [EB, HB]],
  ];
  function fightContacts(dt) {
    const A = arena();
    if (!A || typeof A.contact !== 'function' || !arenaActive()) return;
    const call = (x, y, vx, vy, r, m, kind) => { try { return A.contact({ x, y }, { x: vx, y: vy }, r, m, kind); } catch (err) { return null; } };
    const hit = (i, r, m, kind) => call(px[i], py[i], (px[i] - ox[i]) / dt, (py[i] - oy[i]) / dt, r, m, kind);
    const ok = c => c && c.depth > 0 && Number.isFinite(c.nx) && Number.isFinite(c.ny) && Number.isFinite(c.depth);
    // how fast the leather comes at a point of his (before any exchange), px/s
    const toward = (x, y) => { if (!bagG) return 0; bagSD(bagG, x, y, SD_); return SD_.d < 12 ? SD_.vx * SD_.nx + SD_.vy * SD_.ny : 0; };
    let bump = 0;
    // fists: a punch on its way out strikes; one that has landed sits in its dent; the others rest on the bag
    for (const arm of ['lead', 'rear']) {
      const h = ARMS[arm][1], mine = !!cur && cur.arm === arm;
      const strike = mine && !cur.landed && !cur.hold && phase === 'up' && (cur.phase === 'extend' || cur.phase === 'impact');
      const sitting = mine && !strike && !!cur.hold && cur.phase !== 'retract';
      const tw = toward(px[h], py[h]);
      if (!strike && cur && cur.phase !== 'retract' && !sitting) {
        // the guard glove while the other hand throws: kept out of the leather, no shove (the body
        // driving the punch would otherwise push the bag with it)
        if (bagG && SD_.d < F_HIT_R) { pushOut(h, { nx: SD_.nx, ny: SD_.ny, depth: F_HIT_R - SD_.d, vx: SD_.vx, vy: SD_.vy }, 0, 150); bump = Math.max(bump, tw); }
        continue;
      }
      let m = sitting ? 0.5 : 1;
      if (strike) {
        // the fist's own speed into the leather (SD_ from toward(): the normal at the glove)
        const vf = bagG ? -((px[h] - ox[h]) / dt * SD_.nx + (py[h] - oy[h]) / dt * SD_.ny) : cur.vRef;
        // (the arena's force is the impulse over a contact time that shortens with speed: the 1.25 takes
        // that out too, so the force the HUD shows follows the power, whatever the springs made of it)
        m = cur.mass * clamp(Math.pow(cur.vRef / Math.max(vf, 60), 1.25), 0.5, 2);
        // a bag already swinging hard away from him: the fist only catches up with it (never a runaway swing)
        const s = aCall('state'), sw = s && Number.isFinite(s.swingDeg) ? s.swingDeg : 0;
        if (tw < -5 && sw > SWING_CAP - 8) m *= clamp(1 - (sw - (SWING_CAP - 8)) / 12, 0.4, 1);
      }
      const c = hit(h, F_HIT_R, m, strike ? 'fist' : 'body');
      // (a fist that just hit can sit in its own dent: depth 0, but it still landed)
      if (!c || !Number.isFinite(c.nx) || !Number.isFinite(c.ny) || !(c.depth > 0 || (strike && c.hit))) continue;
      if (!strike) {
        pushOut(h, c, 0, 150);
        if (!mine) bump = Math.max(bump, tw);
        continue;
      }
      // the glove meets the leather: out of the bag, and the little bounce back the bag works out
      // (momentum kept), never more than a recoil
      const d = clamp(Number(c.depth) || 0, 0, 12);
      px[h] += c.nx * d; py[h] += c.ny * d;
      let vx = Number.isFinite(c.outVx) ? c.outVx : Number(c.vx) || 0, vy = Number.isFinite(c.outVy) ? c.outVy : Number(c.vy) || 0;
      const vm = Math.hypot(vx, vy);
      if (vm > 260) { vx *= 260 / vm; vy *= 260 / vm; }
      ox[h] = px[h] - vx * dt; oy[h] = py[h] - vy * dt;
      if (c.hit !== false) { punchLands(c); drivePush(c, -tw); }
      else { cur.hold = [px[h], py[h]]; fSnap = ARMS[arm].slice(); }   // too soft to count: smothered on the bag
    }
    // body and arms: he can't pass through it, and a bag swinging back into him (or into his guard: 35 kg
    // coming back even slowly) shoves him. Arms only keep out of the leather (they're light, and the
    // punching one's weight is already in the punch: counting it again would shove the bag on through).
    const busy = cur && (cur.phase !== 'retract' || cur.u < 0.4) ? ARMS[cur.arm] : null;
    for (const [a, b, t, r, m, mv] of BODY_PTS) {
      const x = lerp(px[a], px[b], t), y = lerp(py[a], py[b], t);
      if (m < 1) {
        if (!bagG) continue;
        bagSD(bagG, x, y, SD_);
        if (SD_.d >= r) continue;
        const sd = { nx: SD_.nx, ny: SD_.ny, depth: r - SD_.d, vx: SD_.vx, vy: SD_.vy };
        for (const i of mv) pushOut(i, sd, 0, 160);
        if (!(busy && mv.some(i => busy.includes(i)))) bump = Math.max(bump, SD_.vx * SD_.nx + SD_.vy * SD_.ny);
        continue;
      }
      const vx = lerp(px[a] - ox[a], px[b] - ox[b], t) / dt, vy = lerp(py[a] - oy[a], py[b] - oy[b], t) / dt;
      const tw = toward(x, y);
      const c = call(x, y, vx, vy, r, m, 'body');
      if (!ok(c)) continue;
      for (const i of mv) pushOut(i, c, 0, 160);
      bump = Math.max(bump, tw);
    }
    if (bump > F_BUMP) staggered(bump);
  }

  function fightBalance(dt) {
    const al = Math.abs(fLeanS);
    const commit = lastPose ? clamp(Math.abs(lastPose.torso - FPD.GUARD.torso) / 0.5, 0, 1) : 0;
    let b = 0.12 + 0.42 * Math.pow(al, 1.4) + 0.3 * commit * (0.5 + 0.5 * al) + 0.1 * fTallS;
    if (stag) b = Math.max(b, 0.85 - 0.5 * stag.t / stag.end);
    if (stumbleT > 0) b = Math.max(b, 0.9);
    balance += (clamp(b, 0, 1) - balance) * Math.min(1, dt * 10);
    // the same safety net as on foot (it shouldn't come to this in a fight)
    const ta = torsoAngle();
    if (Math.abs(ta) > 1.4 || -py[PELV] < 18) fall(ta * face > 0 ? 'forward' : 'back');
  }

  function fightState() {
    const P = cur;
    return {
      stance: fightW, duck: clamp(fDuckS, 0, 1), lean: clamp(fLeanS, -1, 1), nextArm,
      punch: P ? { type: P.type, arm: P.arm, phase: P.phase, t: P.t, power: P.p } : null,
      lastPunch: fLastPunch ? Object.assign({}, fLastPunch) : null,
      thrown: fThrown, landed: fLanded, combo: simTime - fLastLand < 1.2 ? fCombo : 0,
      charge: clamp(chamberS, 0, 1),
      bagDist: bagDistNow(),
      hitBy: fHitBy ? Object.assign({}, fHitBy) : null,
    };
  }

  // the last few steps of each fist (world x, y pairs), for the smear a fast punch leaves behind it
  const FIST_N = 8, fistHist = { [HA]: [], [HB]: [] };
  function recordFists(on) {
    for (const h of [HA, HB]) {
      const q = fistHist[h];
      if (!on) { q.length = 0; continue; }
      q.push(px[h], py[h]);
      if (q.length > FIST_N * 2) q.splice(0, 2);
    }
  }
  function step(dt) {
    // hit-stop: the whole sim (bag included) holds still for a beat after a landed punch
    if (hitStop > 0) { hitStop = Math.max(0, hitStop - dt); return; }
    recordFists(fightW > 0 && phase === 'up');
    simTime += dt;
    phaseT += dt;
    updateMode(dt);
    const fighting = mode === 'fight', fAny = fighting || fightW > 0;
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
    if (fAny || input.fon) {
      // no jumping in fight mode or on the way in / out (the left stick is his body there)
      if (input.jc !== null) jLastCount = input.jc;
      jQueue = 0;
    } else if (input.jc !== null) {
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

    // in fight mode the right stick throws punches: it doesn't walk him
    const mxW = fighting ? 0 : input.mx;
    const stickIdle = mxW === 0;
    des = up ? targetSpeed(mxW) : 0;

    // ---- standing catch steps: at most CATCH_MAX, never turning him round ----
    if (catchT > 0 && catchT - dt <= 0) catchCool = 0.3;   // settle onto the new foot before the next one
    catchT = Math.max(0, catchT - dt);
    catchCool = Math.max(0, catchCool - dt);
    let catchFall = 0;
    if (fAny) { catchT = 0; catchCount = 0; }
    else if (up && stickIdle) {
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
    if (up && !fAny && stopState === 0 && (jst === 0 || jst === 4) && Math.abs(vAct) > STOP_AT * VMAX && des * sgn(vAct) < 40) {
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
    if (up && !fighting && !stickIdle && !stopState && jst !== 1 && jst !== 2) {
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
        if (fighting && arenaActive()) nf = sgn(bagX - px[PELV]);     // in the gym he gets up facing the bag
        else if (Math.abs(mxW) > 0.05) nf = sgn(mxW);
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
    if (phase === 'up' && fighting) base = px[PELV] - shiftX;   // the stance holds him: the walk anchor just follows
    else if (phase === 'up') {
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
    // fight stance laid over the standing pose, blended in / out as he squares up / walks off
    const fw = up && fAny ? smooth(fightW) : 0;
    if (fAny) {
      if (fighting && up) fightUpdate(dt); else fightFollow();
      if (up) {
        fightTargets();
        blendFight(fw);
        if (fSnap) { for (const i of fSnap) { ptx[i] = tx[i]; pty[i] = ty[i]; } fSnap = null; }
      }
    }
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
        } else ay += st * (1300 * (ty[i] - py[i]) - 65 * (vyi + fw * fHipV)) - st * G;
        // fight stance: the hips are held over the stance (weight shifts, punches, footwork) and
        // carried along with its speed
        if (fw > 0) ax = lerp(ax, st * (520 * clamp(fGoalX - px[i], -40, 40) + 48 * (fGoalVX - vxi)), fw);
      } else {
        // the take-off arm swing is fast: stiffer arms keep the hands up with it (no forearm trailing across the face)
        const si = Math.max(st, tone[i]) * ((jst === 1 || jst === 2) && i >= EA ? 2.2 : 1);
        let [kp, kd] = GAIN[i];
        let vl = (jst === 1 || jst === 2) && i >= EA ? 2600 : 900;
        // fight stance: stiffer arms on guard, and a punching arm much stronger while it throws
        if (fw > 0 && fKp[i] > 0) { kp = lerp(kp, fKp[i], fw); kd = lerp(kd, fKd[i], fw); vl = Math.max(vl, fVl[i]); }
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
    // the bag swings on (once per physics step), then fists and body meet it
    if (fighting) { aCall('step', dt); bagGeomStep(); fightContacts(dt); }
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
    if (phase === 'up' && fighting) { graceT = Math.max(0, graceT - dt); fightBalance(dt); }
    else if (phase === 'up') {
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
      // v4: 'walk' | 'fight' (the old gait word is in `gait`, the stick's label in `moveMode`)
      mode, modeT, moveMode: input.mode, x: input.mx, hipX: px[PELV], hipY, velX: vAct,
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
      // v4 fight mode (null on foot)
      fight: mode === 'fight' ? fightState() : null,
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
    const gloves = fightW > 0 && phase !== 'fallen' ? smooth(clamp(fightW * 2.5, 0, 1)) : 0;
    // far side
    seg([NECK, EB, HB], 7, far);
    seg([PELV, KB, AB], 9.5, far);
    seg([AB, TB], 6, '#b8461b');
    // torso
    seg([PELV, NECK], 16, near);
    // the lead glove (far arm) sits in front of the body, behind the head
    if (gloves > 0) { drawSmear(HB, scale, groundY, true, gloves); drawGlove(X, Y, EB, HB, scale, true, gloves); }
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
    if (gloves > 0) { drawSmear(HA, scale, groundY, false, gloves); drawGlove(X, Y, EA, HA, scale, false, gloves); }
  }

  // A fist moving fast leaves a short smear along the path it just took: widest and strongest right
  // behind the glove, fading back along the swing (a curve for a haymaker, a line for a straight).
  function drawSmear(h, scale, groundY, isFar, alpha) {
    const q = fistHist[h], n = q.length / 2;
    if (n < 4 || reduceMotion()) return;
    const sp = Math.hypot(q[2 * n - 2] - q[2 * n - 6], q[2 * n - 1] - q[2 * n - 5]) / (2 * DT);
    const k = clamp((sp - 500) / 900, 0, 1) * alpha;
    if (k <= 0.02) return;
    const sx = i => (q[2 * i] - camX) * scale + W / 2, sy = i => groundY + q[2 * i + 1] * scale;
    ctx.save();
    ctx.lineCap = 'round';
    const rgb = isFar ? '142,22,34' : '207,34,51';
    for (let i = 1; i < n; i++) {
      const u = i / (n - 1);
      ctx.strokeStyle = `rgba(${rgb},${(0.32 * u * u * k).toFixed(3)})`;
      ctx.lineWidth = (3 + 12 * u) * scale;
      ctx.beginPath(); ctx.moveTo(sx(i - 1), sy(i - 1)); ctx.lineTo(sx(i), sy(i)); ctx.stroke();
    }
    // a bright core streak on the fastest ones
    if (sp > 1100) {
      ctx.strokeStyle = `rgba(255,255,255,${(0.22 * k).toFixed(3)})`;
      ctx.lineWidth = 2 * scale;
      ctx.beginPath(); ctx.moveTo(sx(Math.floor(n / 3)), sy(Math.floor(n / 3)));
      for (let i = Math.floor(n / 3) + 1; i < n; i++) ctx.lineTo(sx(i), sy(i));
      ctx.stroke();
    }
    ctx.restore();
  }

  // A boxing glove on the hand, along the forearm: padded fist (about the size of his face, as real
  // 16 oz gloves are), thumb along the top, a cuff over the wrist. The far one is in shadow.
  function drawGlove(X, Y, e, h, scale, isFar, alpha) {
    const hx = X(h), hy = Y(h);
    let dx = hx - X(e), dy = hy - Y(e);
    const dl = Math.hypot(dx, dy) || 1;
    dx /= dl; dy /= dl;
    const ang = Math.atan2(dy, dx), s = scale;
    // thumb on the upper side of the fist (as seen, whichever way the forearm points)
    const up = Math.cos(ang) >= 0 ? -1 : 1;
    ctx.save();
    if (alpha < 1) ctx.globalAlpha *= alpha;
    ctx.translate(hx, hy); ctx.rotate(ang);
    const body = isFar ? '#8e1622' : '#cf2233', dark = isFar ? '#5e0d16' : '#8f1320';
    const cuff = isFar ? '#bdb6ab' : '#f3eee4';
    // cuff
    ctx.fillStyle = cuff;
    ctx.beginPath(); ctx.ellipse(-4.5 * s, 0, 5.2 * s, 5.4 * s, 0, 0, TAU); ctx.fill();
    ctx.fillStyle = isFar ? '#8f877c' : ACCENT;
    ctx.fillRect(-6.4 * s, -5.1 * s, 1.9 * s, 10.2 * s);
    // fist
    ctx.fillStyle = body;
    ctx.beginPath(); ctx.ellipse(4.6 * s, 0.3 * up * s, 8.6 * s, 7.6 * s, 0, 0, TAU); ctx.fill();
    // thumb
    ctx.beginPath(); ctx.ellipse(1.6 * s, up * 5.6 * s, 5.4 * s, 3.4 * s, up * -0.25, 0, TAU); ctx.fill();
    ctx.strokeStyle = dark; ctx.lineWidth = Math.max(1, 1.1 * s);
    ctx.beginPath(); ctx.ellipse(1.6 * s, up * 5.6 * s, 5.4 * s, 3.4 * s, up * -0.25, up > 0 ? PI * 1.05 : 0.05 * PI, up > 0 ? PI * 1.95 : 0.95 * PI); ctx.stroke();
    // knuckle highlight
    ctx.strokeStyle = isFar ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.32)';
    ctx.lineWidth = Math.max(1, 1.6 * s);
    ctx.beginPath(); ctx.arc(5.2 * s, 0.3 * up * s, 5.6 * s, up < 0 ? -1.1 : 0.2, up < 0 ? -0.2 : 1.1); ctx.stroke();
    ctx.restore();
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

  // one arena.js layer, isolated: a failing layer is skipped from then on instead of killing the frame
  const layerFailed = {};
  function drawLayer(A, name, view, alpha) {
    if (layerFailed[name]) return;
    ctx.save();
    if (alpha < 1) ctx.globalAlpha = alpha;
    try { A[name](ctx, view); } catch (e) { layerFailed[name] = true; console.warn('Arena.' + name + ' failed', e); }
    ctx.restore();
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
    // in the gym the camera frames him and the bag together (same floor line)
    const mix = smooth(sceneMix);
    const camGoalX = mix > 0 ? lerp(px[PELV] + look, (px[PELV] + bagNowX()) / 2, mix) : px[PELV] + look;
    camX += (camGoalX - camX) * 0.08;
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
    // a big punch on the bag: a short, sharp shake (in real time, so it plays through the hit-stop)
    fShakeT = Math.max(0, fShakeT - fdt);
    if (fShakeT > 0 && !calm) {
      const a = fShakeA * (fShakeT / 0.16) * (fShakeT / 0.16);
      sx += Math.sin(now * 0.11) * a; sy += Math.cos(now * 0.157) * a * 0.6;
    }
    ctx.save();
    ctx.translate(sx, sy);
    const view = { w: W, h: H, scale, camX, groundY: gY, t: now / 1000 };
    const A = arena();
    // gym <-> outdoors: the gym underneath, the sky and road fading out over it
    if (mix > 0 && A && typeof A.drawBackground === 'function') drawLayer(A, 'drawBackground', view, 1);
    if (mix < 1) {
      if (mix > 0) { ctx.save(); ctx.globalAlpha = 1 - mix; }
      drawBackground(scale, gY);
      drawGround(scale, gY);
      if (mix > 0) ctx.restore();
    }
    if (mix > 0 && A && typeof A.drawBag === 'function') drawLayer(A, 'drawBag', view, mix);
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
    if (mix > 0 && A && typeof A.drawFx === 'function') drawLayer(A, 'drawFx', view, 1);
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
      // v4: fight switch, live wind-up and punches (all optional: an older input.js just never fights)
      const fi = r.fight && typeof r.fight === 'object' ? r.fight : null;
      const fp = fi && fi.punch && typeof fi.punch === 'object' ? fi.punch : null;
      const aim = fi && fi.aim && typeof fi.aim === 'object' ? fi.aim : null;
      return {
        connected: !!r.connected, source: r.source || 'none', id: r.id || '',
        mx, cx: num(com.x), cy: num(com.y), mode, raw: r,
        jc, jp: j && Number.isFinite(j.power) ? clamp(j.power, 0.25, 1) : 0.75, jl: j ? clamp(Number(j.load) || 0, 0, 1) : 0,
        fon: !!(fi && fi.on === true), fch: fi ? clamp(Number(fi.charge) || 0, 0, 1) : 0,
        fpc: fp && Number.isFinite(fp.count) ? fp.count : null,
        fpt: fp && (fp.type === 'uppercut' || fp.type === 'haymaker') ? fp.type : 'straight',
        fpp: fp && Number.isFinite(fp.power) ? clamp(fp.power, 0.25, 1) : 0.7,
        fpw: fp && Number.isFinite(fp.windup) ? clamp(fp.windup, 0, 1) : 0,
        fax: aim ? num(aim.x) : 0, fay: aim ? num(aim.y) : 0,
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

  // the punch gesture is read relative to the way he faces the bag
  function syncFacing() {
    if (mode !== 'fight') return;
    const s = SI();
    if (s && typeof s.setFacing === 'function') { try { s.setFacing(face); } catch (e) {} }
  }

  let acc = 0, last = performance.now();
  function frame(now) {
    let dt = (now - last) / 1000; last = now;
    if (!(dt > 0)) dt = 0;
    acc += Math.min(dt, 0.1);
    syncFacing();
    input = readInput();
    while (acc >= DT) { step(DT); acc -= DT; }
    render();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // Sound toggle (index.html #sound): arena.js makes the thuds; browsers only allow audio after a click.
  const soundBtn = document.getElementById('sound');
  if (soundBtn) {
    const show = (on, msg) => {
      soundBtn.textContent = msg || (on ? 'Sound: on' : 'Sound: off');
      soundBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    };
    soundBtn.addEventListener('click', () => {
      const A = arena();
      if (!A || typeof A.enableSound !== 'function') { show(false, 'Sound isn’t available'); return; }
      if (A.soundOn) {
        try { if (typeof A.disableSound === 'function') A.disableSound(); else A.soundOn = false; } catch (e) {}
        show(!!A.soundOn);
        return;
      }
      let p;
      try { p = A.enableSound(); } catch (e) { p = false; }
      Promise.resolve(p).then((ok) => show(!!ok, ok ? null : 'Sound isn’t available'), () => show(false, 'Sound isn’t available'));
    });
  }

  window.__game = {
    // hipY is the hip's height above the ground in world px (positive = up).
    state: getState,
    // Test helper (not in the contract): run the physics for `seconds` right now with the
    // current stick input (re-read every step). Returns the state afterwards.
    advance(seconds) {
      const n = Math.max(0, Math.min(Math.round((Number(seconds) || 0) / DT), 120 * 60));
      for (let i = 0; i < n; i++) { syncFacing(); input = readInput(); step(DT); }
      // keep him on screen after a jump in time (and him and the bag in the gym)
      camX = sceneMix > 0 ? lerp(px[PELV], (px[PELV] + bagNowX()) / 2, smooth(sceneMix)) : px[PELV];
      trail.length = 0;
      return getState();
    },
    // Test helper (not in the contract): the 13 body points [{x, y, vx, vy}] in world px (y down), px/s.
    points() {
      const out = [];
      for (let i = 0; i < N; i++) out.push({ x: px[i], y: py[i], vx: (px[i] - ox[i]) / DT, vy: (py[i] - oy[i]) / DT });
      return out;
    },
  };
}
