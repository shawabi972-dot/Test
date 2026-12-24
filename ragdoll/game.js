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
  let jLean0 = 0, jArm0 = 0, jSwing = -1, jGoalH = 0, jPushLean0 = 0.5, jDrop = false;
  const jToe = [0, 0];
  // air: time, max hip rise, rotation (back-positive: + = backward for his facing), spin rate,
  // open-body spin "momentum", tuck 0..1, legs reaching for the ground 0..1
  let airT = 0, airMaxH = 0, airR = 0, airW = 0, spinL = 0, tuck = 0, reach = 0, airTL = 0;
  let jComOff = 20, airGrab = 0, flipHeld = false, flipTried = false, poseLean = 0, landJudgeT = 0;
  let airTh0 = 0, airTorso = 0, airTorsoPrev = 0, airLeanP = 0, airRot = 0, airSp = 0, takeX = 0;
  // landing: hip height/velocity of the absorb spring, pose crouch from it, planted feet hold
  let lh = 0, lv = 0, landC = 0, landHold = 0, landHoldDur = 0.3, hardT = 0, lastJump = null, landShowT = 0;
  const holdX = [0, 0], holdW = [1, 1];   // ...and which feet are held (a foot still swinging isn't pulled down)
  // ---------- terrain (v5) ----------
  // supS: height of the surface carrying him (px up; the hips are held this much above where they'd be on the floor),
  // smoothed, so a step up or down is a rise or a sink of the hips rather than a jump; supT: where it is heading
  let supS = 0, supT = 0;
  const ftLo = [0, 0], ftSw = [0, 0];   // per foot: the ground it lifted off from; 1 while it swings
  let gaitCommit = false;               // computeTargets() may update the per-foot state (once per physics step)
  let jG0 = 0, airTop = 0, flipLock = false;   // in the air: surface he left, highest hip height (world), no flip until the lean is let go
  let wallAt = null;                    // the face ahead he can't step onto (slowing for it): { o, x, dist, top, rise, dir }
  // target blending across stage switches (stored relative to the pelvis)
  const bx = new Float64Array(N), by = new Float64Array(N);
  let blendT = 0, blendDur = 0;
  // juice
  const parts = [];             // dust puffs, world coords
  let shakeT = 0;
  const NO_INPUT = { connected: false, source: 'none', id: '', mx: 0, cx: 0, cy: 0, mode: 'idle', raw: null, jc: null, jp: 0, jl: 0,
    upc: null, js: 0, jsa: -1,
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

  // ---------- world (v5): the obstacle course from world.js (without it the floor is flat at y = 0) ----------
  // An obstacle is a block standing on the floor: { x0, x1, top } (top = its height, px up; its surface is at y = -top).
  const STEP_MIN = 18, STEP_MAX = 52;      // rise bands: curb < STEP_MIN <= step <= STEP_MAX < climb (CONTRACT.md v5)
  const MANTLE_MAX = 155, REACH_MAX = 290;  // ...mantle up to MANTLE_MAX, jump to grab up to REACH_MAX
  const KONG_MIN = 60, KONG_MAX = 115, KONG_CLEAR = 140, KONG_V = 0.6 * 400;   // monkey vault: rise, over if this deep, speed
  const THIN_D = 24;                        // a thin wall / fence is at most this deep
  const NO_OBS = Object.freeze([]);
  let obsSrc = null, obsList = NO_OBS, worldWarned = false;
  let nearObs = NO_OBS;                    // obstacles within reach of his body this step (broad phase)
  const cNx = new Float64Array(N), cNy = new Float64Array(N);   // contact normals this step
  function worldObj() { const W = window.World; return W && typeof W === 'object' ? W : null; }
  function wWarn(name, e) { if (!worldWarned) { worldWarned = true; console.warn('World.' + name + ' failed', e); } }
  // the course, checked once (blocks with finite numbers, sorted by x0)
  function obstacles() {
    const W = worldObj(), src = W && Array.isArray(W.OBSTACLES) ? W.OBSTACLES : null;
    if (src === obsSrc) return obsList;
    obsSrc = src;
    obsList = src ? src.filter(o => o && Number.isFinite(+o.x0) && Number.isFinite(+o.x1) && Number.isFinite(+o.top) && +o.x1 > +o.x0 && +o.top > 0)
      .map(o => ({ id: o.id !== undefined ? o.id : null, x0: +o.x0, x1: +o.x1, top: +o.top, kind: String(o.kind || 'box'), name: String(o.name || ''), ref: o }))
      .sort((a, b) => a.x0 - b.x0) : NO_OBS;
    return obsList;
  }
  // highest surface under [x - h, x + h] (px up; 0 = the floor)
  function gndIn(L, x, h) { let g = 0; for (const o of L) if (o.x1 > x - h && o.x0 < x + h && o.top > g) g = o.top; return g; }
  function groundAt(x, h) { return gndIn(obstacles(), x, h || 0); }
  function gndNear(x, h) { return gndIn(nearObs, x, h || 0); }
  function obstacleAt(x) { for (const o of obstacles()) if (x >= o.x0 && x <= o.x1) return o; return null; }
  // the highest surface under [x - h, x + h] that is not above the point (x, y): what a body there rests on / falls to
  function groundUnder(x, y, h) {
    let g = 0;
    for (const o of obstacles()) if (o.x1 > x - h && o.x0 < x + h && o.top > g && o.top <= -y + 8) g = o.top;
    return g;
  }
  function updateNear() {
    const L = obstacles();
    // (in the gym the course isn't there: fight mode has its own floor and the bag)
    if (!L.length || mode === 'fight') { nearObs = NO_OBS; return; }
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < N; i++) { if (px[i] < lo) lo = px[i]; if (px[i] > hi) hi = px[i]; }
    lo -= 90; hi += 90;
    let out = null;
    for (const o of L) if (o.x1 > lo && o.x0 < hi) (out || (out = [])).push(o);
    nearObs = out || NO_OBS;
  }
  // a circle against the blocks and the floor (own maths: used if World.collide is missing or fails)
  const C_ = { x: 0, y: 0, nx: 0, ny: -1, hit: false };
  function boxCollide(x, y, r) {
    let cx = x, cy = y, hit = false, nx = 0, ny = -1;
    for (const o of nearObs) {
      if (cx + r <= o.x0 || cx - r >= o.x1 || cy - r >= 0 || cy + r <= -o.top) continue;
      const qx = clamp(cx, o.x0, o.x1), qy = clamp(cy, -o.top, 0), dx = cx - qx, dy = cy - qy, d = Math.hypot(dx, dy);
      if (d > 1e-9) {
        if (d >= r) continue;
        cx += dx / d * (r - d); cy += dy / d * (r - d); nx = dx / d; ny = dy / d;
      } else {
        const dl = cx - o.x0, dr = o.x1 - cx, dt = cy + o.top;
        if (dt <= dl && dt <= dr) { cy = -o.top - r; nx = 0; ny = -1; }
        else if (dl < dr) { cx = o.x0 - r; nx = -1; ny = 0; }
        else { cx = o.x1 + r; nx = 1; ny = 0; }
      }
      hit = true;
    }
    if (cy > -r) { cy = -r; hit = true; nx = 0; ny = -1; }
    C_.x = cx; C_.y = cy; C_.nx = nx; C_.ny = ny; C_.hit = hit;
    return C_;
  }
  const CW_ = { x: 0, y: 0, nx: 0, ny: -1, depth: 0, hit: false, onTop: false, obstacle: null, wall: null };
  // prevX, prevY: where the point was at the start of the step (the world keeps a fast point from tunnelling through)
  function collideAt(x, y, r, prevX, prevY) {
    const W = worldObj();
    if (W && (typeof W.collideInto === 'function' || typeof W.collide === 'function')) {
      try {
        const c = typeof W.collideInto === 'function' ? W.collideInto(CW_, x, y, r, prevX, prevY) : W.collide(x, y, r, prevX, prevY);
        if (c && Number.isFinite(c.x) && Number.isFinite(c.y)) {
          let nx = Number(c.nx), ny = Number(c.ny);
          const nl = Math.hypot(nx, ny);
          if (nl > 1e-6) { nx /= nl; ny /= nl; } else { nx = 0; ny = -1; }
          C_.x = c.x; C_.y = c.y; C_.nx = nx; C_.ny = ny; C_.hit = !!c.hit && (c.x !== x || c.y !== y || c.depth > 0);
          return C_;
        }
      } catch (e) { wWarn('collide', e); }
    }
    return boxCollide(x, y, r);
  }
  // every point out of the floor and the blocks: the part of its speed into the surface bounces back a little
  // (as off the floor), the contact normal is kept for friction and for telling a landing from a wall
  function worldContacts() {
    for (let i = 0; i < N; i++) {
      const c = collideAt(px[i], py[i], RAD[i], ox[i], oy[i]);
      if (!c.hit) continue;
      px[i] = c.x; py[i] = c.y;
      const vn = (px[i] - ox[i]) * c.nx + (py[i] - oy[i]) * c.ny;
      if (vn < 0) { ox[i] += 1.15 * vn * c.nx; oy[i] += 1.15 * vn * c.ny; }
      contact[i] = 1; cNx[i] = c.nx; cNy[i] = c.ny;
    }
  }
  // sliding friction along whatever surface a point touches (or rests on, within 0.5 px)
  function worldFriction(frOf) {
    for (let i = 0; i < N; i++) {
      let nx = 0, ny = -1;
      if (contact[i]) { nx = cNx[i]; ny = cNy[i]; }
      else if (py[i] < -(gndNear(px[i], 0) + RAD[i]) - 0.5) continue;
      const fr = frOf(i), vt = -(px[i] - ox[i]) * ny + (py[i] - oy[i]) * nx;
      ox[i] -= fr * vt * ny; oy[i] += fr * vt * nx;
    }
  }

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

  // Foot placement relative to the gait anchor (forward = +x along facing, y up = negative): [ankle x, ankle y, foot
  // pitch (+ = heel up about the toe)]. heel: 0..1, toes up at touch-down (leaning back = heels first). sp: sprint amount.
  // Stance: the toe stays still on the ground while the hips pass over it. Running, the foot lands just in front of the
  // hips and pushes off well behind them, the heel peeling up about the toe (no flat foot dragged back). Swing: the
  // foot carries on back and up toward the seat, the knee drives through, the shin reaches and paws back so the foot
  // lands moving with the ground (no slide, no stop).
  // ankle ahead of the anchor at touch-down (a long stance can't push off further back than the leg reaches)
  const tdX = (L, r) => Math.max(L * (0.5 - 0.3 * smooth(r * 1.4)), L - 56);
  function footRel(p, L, D, lift, r, heel, sp, kk) {
    p = ((p % 1) + 1) % 1;
    const F = LEN.foot, xTD = tdX(L, r);
    const pTO = lerp(0.5, 1.0, r) * smooth(Math.abs(L) / 36) * (1 - heel);   // toe-off pitch (none in a shuffle)
    if (p < D) {
      const u = p / D, r0 = lerp(0.6, 0.42, r);
      const pt = pTO * smooth((u - r0) / (1 - r0)) - (heel * 0.55 + 0.12 * r) * (1 - smooth(u / 0.3));
      const pu = Math.max(0, pt);
      return [xTD - u * L + F * (1 - Math.cos(pu)), -F * Math.sin(pu), pt];
    }
    const u = (p - D) / (1 - D);
    const xTO = xTD - L + F * (1 - Math.cos(pTO)), yTO = F * Math.sin(pTO);
    // x: up off the toe and straight through (heel up under the seat, the knee driving), a reach and a paw back to
    // arrive with (part of) the ground's speed under him
    const vg = -L * (1 - D) / Math.max(D, 0.2), m0 = 0, m1 = vg * lerp(0.15, 0.42, r);
    const u2 = u * u, u3 = u2 * u;
    let x = (2 * u3 - 3 * u2 + 1) * xTO + (u3 - 2 * u2 + u) * m0 + (-2 * u3 + 3 * u2) * xTD + (u3 - u2) * m1;
    const early = Math.sin(PI * clamp(u * 1.7, 0, 1));
    x -= r * kk * (4 + 3 * sp) * early * (1 - u);
    const ys = Math.sin(PI * Math.pow(u, lerp(1, 0.72, r)));
    const y = -yTO * (1 - smooth(u / 0.3)) - lift * ys - r * kk * (14 + 6 * sp) * early;
    // foot: still pointed from the push, toes up as the shin reaches, flat to land
    const sw = 0.35 * Math.sin(PI * u) * (1 - heel) - heel * 0.55 * smooth((u - 0.55) / 0.45) - 0.12 * r * smooth((u - 0.7) / 0.3);
    const pitch = lerp(pTO, sw, smooth(u / 0.45));
    return [x, y, pitch];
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

  // ---- the gait on uneven ground (v5) ----
  // The ground as the gait reads it from the support height ref: a step up or down is real; a drop deeper than a step
  // reads as level (he walks out over it and drops), and so does a face too high to step onto (he is kept off it)
  function gaitG(x, h, ref) { const g = gndNear(x, h); return Math.abs(g - ref) > STEP_MAX ? ref : g; }
  // This foot's ground: standing still, under it; walking, the ground it touched down on for the whole stance (a
  // foot sliding with the stride doesn't drop off an edge), and swinging, toward where it will touch down: up a step
  // early in the swing; down a step at once (swingClear keeps it over the edge it is leaving)
  function footG(fi, p, ax, D, dir, L, r) {
    const pp = ((p % 1) + 1) % 1;
    if (!(gaitAmt > 0.3 && phase === 'up')) {
      const here = gaitG(ax + dir * 7, 10, supS);
      if (gaitCommit) { ftSw[fi] = 0; ftLo[fi] = here; }
      return here;
    }
    if (pp < D) {
      if (ftSw[fi] && gaitCommit) { ftSw[fi] = 0; ftLo[fi] = gaitG(ax + dir * 7, 10, supS); }
      return ftLo[fi];
    }
    if (gaitCommit) ftSw[fi] = 1;
    const u = (pp - D) / (1 - D), tau = (1 - pp) / Math.max(cad, 0.3);
    // the touch-down spot: where the gait will plant it, carried on by his speed, within a stride of the hips
    const hT = px[PELV] + vAct * tau;
    const xTd = clamp(base + vCmd * tau + face * (tdX(L, r) + 14 * skidAmt), hT - 45, hT + 45);
    const gTd = gaitG(xTd + dir * 7, 10, supS), g0 = ftLo[fi];
    return gTd > g0 ? lerp(g0, gTd, smooth(u / 0.5)) : gTd;
  }
  // Lowest ankle height (px up) for a swinging foot at ax moving toward dir, standing on gF: clear of every block
  // above gF that is under the foot, and rising into the ones ahead along a slope (it lifts as it comes, no pop)
  function swingClear(ax, dir, gF) {
    const lo = dir > 0 ? ax - 4 : ax - LEN.foot - 3, hi = dir > 0 ? ax + LEN.foot + 3 : ax + 4;
    let need = 0;
    for (const o of nearObs) {
      if (o.top <= gF + 2 || o.top > supS + STEP_MAX + 2) continue;   // below the foot already, or a wall
      let gap;
      if (o.x1 > lo && o.x0 < hi) gap = 0;
      else if (dir > 0 ? o.x0 >= hi : o.x1 <= lo) gap = dir > 0 ? o.x0 - hi : lo - o.x1;
      else continue;                                                  // behind it: the foot is leaving it
      const h = o.top + 11 - 0.8 * gap;
      if (h > need) need = h;
    }
    return need;
  }
  // a foot never steps into a face too high to step onto: it is kept on the side of it the hips are on
  function keepOffWalls(ax, dir, hx) {
    for (const o of nearObs) {
      if (o.top <= supS + STEP_MAX) continue;
      const lo = dir > 0 ? ax - 4 : ax - LEN.foot - 3, hi = dir > 0 ? ax + LEN.foot + 3 : ax + 4;
      if (hi <= o.x0 || lo >= o.x1) continue;
      ax += hx < (o.x0 + o.x1) / 2 ? o.x0 - hi : o.x1 - lo;
    }
    return ax;
  }
  // The height the hips ride over: the ground in a window a little ahead of them as he goes (a step is taken as the
  // hips come up to it), centred and narrow while he stands
  const SUP_K = [[-1, 0.25], [-0.5, 0.75], [0, 1], [0.5, 0.75], [1, 0.25]];
  function supportTarget() {
    if (!nearObs.length) return 0;
    const dir = Math.abs(vCmd) > 5 ? sgn(vCmd) : face, mv = gaitAmt;
    const c = 14 * mv, w = 12 + 18 * mv;
    let s = 0, ws = 0;
    for (const [k, wt] of SUP_K) { s += wt * gaitG(px[PELV] + dir * (c + k * w), 2, supS); ws += wt; }
    return s / ws;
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
    // (speeding up he drives forward from the ground; braking he sits back into it)
    const auto = mv * (lerp(0.05, 0.26, smooth(r * 1.08)) + 0.1 * sp)
      + crouch * 0.5 * (1 - 0.3 * mv) * (1 - backAny)
      + clamp((vCmd - vAct) * face * 0.0012, -0.15, 0.15)
      + mv * clamp(aCmd * face * 0.00026, -0.2, 0.16) * (1 - stumbleAmt)
      + 0.5 * stumbleAmt;
    leanGain = lerp(0.3, 0.62, mv);
    autoLean = fs * auto;
    let lean = autoLean + cx * leanGain + idle * Math.sin(t * 0.9) * 0.025;
    lean = clamp(lean, -1.05, 1.15);
    if (phase === 'rising') lean = riseLean;
    poseLean = lean;
    const breathe = idle * Math.sin(t * 1.7) * 1.3 * (1 - 0.7 * crouch);
    tx[NECK] = hx + Math.sin(lean) * LEN.torso; ty[NECK] = hy - Math.cos(lean) * LEN.torso + breathe;
    // head keeps looking ahead: follows a forward lean, stays more upright leaning back; running, the eyes stay level
    // (the head is held steadier than the trunk)
    const hl = lean * (lean * fs > 0 ? lerp(1.12, 0.62, mv * r) : 0.7) + idle * Math.sin(t * 0.6) * 0.04;
    tx[HEAD] = tx[NECK] + Math.sin(hl) * LEN.neck; ty[HEAD] = ty[NECK] - Math.cos(hl) * LEN.neck;

    // pelvis height (needed for the leg reach below)
    // (running: the hips sink as the leg loads after touch-down and rise through the push into the flight between steps;
    // timed early, the hips lag their target)
    const bob = mv * ((1 - r) * 2.2 * (1 + Math.cos(TAU * 2 * phi)) / 2 + r * (3 + 1 * sp) * Math.cos(TAU * 2 * (phi - 0.2 * D)));
    const turning = 1 - smooth(Math.abs(fs) / 0.5);       // mid-turn: knees soften, hips drop
    let h = hipTarget() - mv * r * 2 * (1 - crouch) - bob * (1 - 0.4 * crouch)
      - idle * (1 + Math.sin(t * 1.7)) * 0.6 * (1 - 0.7 * crouch) - 9 * turning - 8 * skidAmt;
    if (phase === 'rising') h = riseH;
    if (jst === 4) h -= hipTarget() - lh;                  // landing: the absorb spring's dip
    const S = supS, terr = nearObs.length > 0;             // the surface carrying him (v5 terrain)
    tx[PELV] = hx; ty[PELV] = -(h + S);

    // legs; low hips can't kick the heel up behind without dragging the knee, so less kick
    const kickK = lerp(0.2, 1, smooth((hipTarget() - 48) / 30)) * (jst === 4 ? 0.35 : 1);
    const legs = [[KA, AA, TA, phi, 1, 0], [KB, AB, TB, phi + 0.5, -1, 1]];
    for (const [k, a, to, p, side, fi] of legs) {
      const [gx, gy, pitch] = footRel(p, L, D, lift, r, back, sp, kickK);
      // standing: a slightly wider stance when shifting weight; the foot on the far side unweights
      const worldSide = fs * side;
      const unweight = idle * Math.max(0, -worldSide * cx);
      const standX = side * (6 + 8 * Math.abs(cx) + 4 * crouch);
      const fyr = gy * mv;
      const heelUp = TOE_RISE * tall * (1 - 0.5 * mv) + 7 * unweight;
      let axw = base + lerp(fs * standX, face * (gx + 14 * skidAmt), mv);
      let ayw = -4 - heelUp + fyr;
      if (phase === 'rising') {
        // kneel: feet tucked behind the hips, then step under them to stand
        axw = lerp(axw, base - face * 22, kneelAmt);
      }
      // landing: no foot kicks up behind him (at most 50 px back; at least 20 px below the hips, below)
      if (jst === 4 && (axw - hx) * face < -50) axw = hx - face * 50;
      // just landed: the feet stay where they touched down, then hand over to the gait
      const hw = landHold > 0 ? smooth(landHold) * holdW[fi] : 0;
      if (hw > 0) axw = lerp(axw, holdX[side > 0 ? 0 : 1], hw);
      // terrain: the ground under this foot, or (swinging) from where it lifted toward where it will land, and
      // lifted clear of every edge on its way; never into a face too high to step onto
      let gF = 0;
      if (terr) {
        axw = keepOffWalls(axw, fsg, hx);
        gF = footG(fi, p, axw, D, fsg, L, r);
        const ay0 = ayw;
        ayw -= gF;
        if (ftSw[fi] && hw < 1) {
          // a swinging foot is never lifted above 22 px under the hips by the ground (only as high as on the flat)
          ayw = Math.max(ayw, Math.min(ay0, -(h + S) + 22));
          ayw = Math.min(ayw, -swingClear(axw, fsg, gF));
        }
      }
      if (jst === 4) ayw = Math.max(ayw, -(h + S) + 20);
      if (hw > 0) ayw = lerp(ayw, -(gF + 4), hw);
      // never reach further than a nearly straight leg: low hips take shorter steps
      if (terr && gF < S - 3 && Math.abs(axw - hx) < 0.97 * LEG) {
        // stepping down: the foot keeps its place over the lower ground and reaches down as far as the leg goes (it
        // touches down as the hips sink), instead of being pulled back over the edge
        ayw = Math.min(ayw, -(h + S) + Math.sqrt((0.97 * LEG) ** 2 - (axw - hx) ** 2));
      }
      const vert = h + S + ayw;                            // hip height above the foot
      const reach = Math.sqrt(Math.max(36, (0.97 * LEG) ** 2 - vert * vert));
      axw = clamp(axw, hx - reach, hx + reach);
      let gT = gF;
      if (terr) {
        // and never into a block it could stand on
        ayw = Math.min(ayw, -(gaitG(axw + fsg * 7, 10, S) + 4));
        gT = Math.max(gF, gaitG(axw + fsg * LEN.foot, 3, S));
      }
      tx[a] = axw; ty[a] = ayw;
      const standPitch = Math.asin(clamp(heelUp / LEN.foot, 0, 0.95));
      const pt = pitch * mv + standPitch;
      tx[to] = axw + fsg * Math.cos(pt) * LEN.foot;
      ty[to] = Math.min(ayw + Math.sin(pt) * LEN.foot, -(gT + 2)) + (fyr === 0 && pt >= 0 ? 2 : 0);
      if ((px[to] - px[a]) * fsg < 3 && Math.abs(fs) > 0.3) { // foot still points the old way after a turn: swing the toe over the top
        tx[to] = px[a] + fsg * 6; ty[to] = py[a] - LEN.foot;
      }
      const [kx, ky] = legIK(hx, phase === 'rising' ? -(h + S) : hy, axw, ayw, fs);
      tx[k] = kx; ty[k] = ky;
    }

    // arms against the legs (an arm is back while the knee on its side drives through): a relaxed swing at a walk;
    // running, an elbow-led pump, the hand from chin height in front to past the hip behind, the elbow opening on the
    // way back and closing on the drive forward a beat after the upper arm (a bigger swing back than forward)
    const ampW = 0.3 + 0.28 * s, k = mv * (1 + 0.6 * stumbleAmt);
    const ampF = k * lerp(ampW, 0.76, r) * (1 + 0.1 * sp), ampB = k * lerp(ampW, 0.98, r) * (1 + 0.12 * sp);
    const po = lerp(0.03, -0.07, r);
    const nx = tx[NECK], ny = ty[NECK];
    const leanF = lean * fs;
    const arms = [[EA, HA, phi, 1], [EB, HB, phi + 0.5, -1]];
    for (const [e, h_, p, side] of arms) {
      const w = -Math.cos(TAU * (p - po)), we = (1 - Math.cos(TAU * (p - po - 0.04))) / 2;
      const sg = Math.min(1.15, (ampF + ampB) / 2 * w + (ampF - ampB) / 2 * w * w
        + idle * (0.06 + Math.sin(t * 1.7 + side) * 0.03)
        + leanF * lerp(0.25, 0.3, r) - mv * (1 - r) * 0.05 - mv * r * 0.06
        + crouch * 0.9 * (1 - 0.5 * mv)       // squat: arms reach forward as a counterweight
        + back * 0.45 + 0.5 * skidAmt);        // leaning back / skidding: arms come forward
      let ex = nx + fsg * Math.sin(sg) * LEN.upper, ey = ny + Math.cos(sg) * LEN.upper;
      const bend = lerp(0.22 + mv * (0.15 + 0.12 * we), lerp(1.32, 1.8, we), r);
      const fa = sg + bend + crouch * 0.3;
      let hx_ = ex + fsg * Math.sin(fa) * LEN.fore, hy_ = ey + Math.cos(fa) * LEN.fore;
      if (phase === 'rising' && kneelAmt > 0) {
        // hands on the ground in front of the shoulders
        const gx_ = nx + face * 10, gy_ = -(S + 3);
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
    // standing on whatever surface is there
    supS = supT = groundAt(x, 10); ftLo[0] = ftLo[1] = supS; ftSw[0] = ftSw[1] = 0;
    for (let i = 0; i < N; i++) { px[i] = x; py[i] = -(hipTarget() + supS); }
    updateNear();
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
    const g = groundUnder(x, Math.max(py[AA], py[AB]), 6);
    for (let k = 0; k < n; k++) {
      const s = (k % 2 ? 1 : -1) * (dir ? (k % 3 === 0 ? -0.4 : 1) * sgn(dir) : 1);
      const r = Math.random();
      parts.push({
        x: x + (Math.random() - 0.5) * 14, y: -(g + 2 + Math.random() * 3), g,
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
      q.x += q.vx * dt; q.y = Math.min(-q.g - 1, q.y + q.vy * dt);
    }
  }

  // how high the arms swing up at take-off: a hop barely lifts them, a full jump throws them overhead (they get there
  // just after the feet leave: by the take-off they are forward and rising, the swing carries on into the flight)
  function jArmTop() { return lerp(1.5, 2.75, smooth((jPow - 0.25) / 0.6)); }
  function jArmPush() { return lerp(1.15, 1.75, smooth((jPow - 0.25) / 0.6)); }
  const J_BACK = -0.6;          // the arms' backswing in the dip (rad, behind)

  function startJump(p) {
    if (pkJump(clamp(Number.isFinite(p) ? p : 0.75, 0.25, 1))) return;   // v5: grab / cat leap / precision / vault
    jPow = clamp(Number.isFinite(p) ? p : 0.75, 0.25, 1);
    const q = (jPow - 0.25) / 0.75;
    const h = -py[PELV] - supS;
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
    const hr = -py[PELV] - supS;                   // hip height above the surface he takes off from
    const [, cyc] = comVel();
    jComOff = -cyc + py[PELV];                     // centre of mass above the hips, legs extended
    const rise = Math.max(3, STAND_H + jGoalH - hr);
    jV0 = Math.sqrt(2 * G * rise) * 1.04;
    const dvx = jVx - vx, dvy = -jV0 - vy;
    for (let i = 0; i < N; i++) { ox[i] -= dvx * DT; oy[i] -= dvy * DT; }
    jst = 3; jT = 0; airT = 0; airMaxH = Math.max(0, hr - STAND_H); jDrop = false;
    airR = 0; airW = 0; spinL = 0; tuck = 0; reach = 0; flipHeld = false; flipTried = false; flipLock = false;
    jG0 = supS; airTop = -py[PELV];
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
      sArm = lerp(jArm0, Math.min(J_BACK, jArm0 - 0.3), smooth(u * 1.2)); eArm = 0.35;
    } else {
      u = clamp(jT / jPushDur, 0, 1);
      h = lerp(jH0, jHrel, (3 * u * u - u * u * u) / 2);   // accelerating: fastest at the end
      lean = lerp(jPushLean0, 0.1, smooth(u * 1.1));
      sArm = lerp(Math.min(jArm0 - 0.3, J_BACK), jArmPush(), smooth(u)); eArm = lerp(0.35, 0.12, smooth(u * 1.2));
      pitch = jPitch * smooth((u - 0.4) / 0.6);           // toes push last
    }
    ty[PELV] = -(h + supS); tx[PELV] = hx;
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
      const ax_ = toeX - f * Math.cos(pitch) * LEN.foot, ay_ = -(supS + 4) - Math.sin(pitch) * (LEN.foot - 2);
      tx[a] = ax_; ty[a] = ay_; tx[to] = toeX; ty[to] = -supS;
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
      // (the swing from the take-off carries on up for a moment, then they settle out)
      // stepping off an edge (no push), the arms come up and out for balance instead
      const top = jDrop ? (side > 0 ? 1.8 : 2.15) : lerp(jArmPush(), jArmTop(), smooth(airT / 0.13));
      let sh = lerp(top, jDrop ? (side > 0 ? 1.75 : 2.1) : side > 0 ? 1.6 : 2.15, smooth((airT - 0.06) / 0.4)) + swing
        + 0.12 * Math.sin(airT * 7 + side * 1.3) * (1 - mv) * (1 - G2) * (1 - R) * settleA;
      let el = jDrop ? lerp(0.75, side > 0 ? 0.6 : 0.45, settleA) : lerp(0.12, side > 0 ? 0.6 : 0.4, settleA);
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
    if (flipLock && mag < 0.3) flipLock = false;
    flipHeld = mag >= 0.6 && airT > 0.02 && !flipLock;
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
    const [ccx, ccy, vcx, vcy] = comVel();
    const vU = -vcy;
    // time until the legs can reach the ground, from the centre of mass (the hips swing round it in a flip); the
    // ground is whatever surface is below him (v5)
    const gB = nearObs.length ? groundUnder(ccx + vcx * clamp(airTL, 0, 0.6), Math.max(py[AA], py[AB]), 10) : 0;
    const dh = -ccy - gB - (LAND_H + jComOff);
    const disc = vU * vU + 2 * G * dh;
    airTL = disc > 0 ? Math.max(0, (vU + Math.sqrt(disc)) / G) : 0;
    // v5: a big drop while moving lands in a parkour roll; hands passing an edge he can hang from catch it
    if (pkAirMoves(ccx, ccy, vcx, vU, gB) && moveStep(dt)) return;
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
    const obs = nearObs.length > 0;
    for (let it = 0; it < ITER; it++) {
      for (const [a, b, len] of CONS) {
        const dx = px[b] - px[a], dy = py[b] - py[a];
        const d = Math.hypot(dx, dy) || 1e-6;
        const diff = (d - len) / d, w = invM[a] + invM[b];
        const wa = invM[a] / w, wb = invM[b] / w;
        px[a] += dx * diff * wa; py[a] += dy * diff * wa;
        px[b] -= dx * diff * wb; py[b] -= dy * diff * wb;
      }
      if (obs) worldContacts();
      else for (let i = 0; i < N; i++) {
        if (py[i] > -RAD[i]) {
          py[i] = -RAD[i];
          if (oy[i] < py[i]) oy[i] = py[i] + (oy[i] - py[i]) * -0.15;
          contact[i] = 1;
        }
      }
    }
    if (obs) { for (let i = 0; i < N; i++) if (contact[i]) { const fr = FRIC[i], vt = -(px[i] - ox[i]) * cNy[i] + (py[i] - oy[i]) * cNx[i]; ox[i] -= fr * vt * cNy[i]; oy[i] += fr * vt * cNx[i]; } }
    else for (let i = 0; i < N; i++) if (contact[i]) { const v = px[i] - ox[i]; ox[i] = px[i] - v * (1 - FRIC[i]); }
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
    const hNow = -py[PELV] - jG0;
    airMaxH = Math.max(airMaxH, hNow - STAND_H);
    airTop = Math.max(airTop, -py[PELV]);
    hipLP += (hNow - hipLP) * Math.min(1, dt * 5);
    comBodyLP += (0 - comBodyLP) * Math.min(1, dt * 6);
    const off = Math.abs(wrapPi(airRot));
    balance += (clamp(0.8 * off / 0.9, 0, 1) - balance) * Math.min(1, dt * 12);
    if (airT > 0.06) {
      const on = obs ? (i => contact[i] && cNy[i] < -0.5) : (i => contact[i]);
      const feet = on(AA) || on(AB) || on(TA) || on(TB);
      const body = on(HEAD) || on(NECK) || on(PELV) || on(HA) || on(HB) || on(EA) || on(EB) || on(KA) || on(KB);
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
    const gL = nearObs.length ? groundUnder((px[AA] + px[AB]) / 2, Math.max(py[AA], py[AB]), 10) : 0;
    supS = supT = gL; ftLo[0] = ftLo[1] = gL; ftSw[0] = ftSw[1] = 0;
    if (gL > 0 && !bodyHit && Math.abs(errEff) <= LAND_OK && pkLandThin(gL)) { lastJump = rec; jCool = JUMP_COOL; return; }
    lh = -py[PELV] - gL; lv = -vcy;
    if (rec.flips) lv = Math.min(lv, -320);   // coming out of a flip he sinks into it
    holdX[0] = px[AA]; holdX[1] = px[AB]; holdW[0] = holdW[1] = 1;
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

  // ---- PkPose: ported from the motion design (scratchpad/parkour/pkpose.js); since retouched by the motion polish pass
  // (kong / kongUp keys for momentum and a short flight, mantle / climb-up trailing leg, vault free arm, softer take-off
  // arm swings, precision apex, a quick toe-off into a flight or a short segment) ----
  // PkPose: parkour moves for the 13-point ragdoll in game.js: keyframe data + a sampler.
  // Pure functions, no DOM. Browser: window.PkPose. Node: require('./pkpose.js').
  //
  // OBSTACLE FRAME (every move is authored in it): origin = the obstacle's NEAR TOP CORNER, x = his travel
  // direction (+ = toward and across the obstacle), y = DOWN. Top surface y = 0 for x in [0, depth]; the floor he
  // comes from is y = +rise (x < 0); the floor beyond the far face is y = +farRise (x > depth, default = rise).
  // World: wx = faceX + face * x, wy = -top + y   (faceX = World.ahead().faceX, top = obstacle top above the floor).
  // Moves with another terrain say so in M.terrain: 'edge' (stepDown: he leaves a platform; origin = its edge, the
  // platform is x <= 0, the lower floor y = +rise for x > 0) and 'flat' (roll: origin = touchdown point, floor y = 0).
  //
  // RIG: points HEAD 0, NECK 1 (= both shoulders), PELV 2, KA 3, AA 4, TA 5, KB 6, AB 7, TB 8, EA 9, HA 10, EB 11, HB 12.
  // A = near limbs, B = far limbs. Bone lengths LEN below; every pose this module returns has exact bone lengths.
  //
  // ANGLES. torso = angle of PELV->NECK from vertical, head = angle of NECK->HEAD from vertical; radians, + = leaning
  // toward +x. Limb angles in keys are DEGREES, absolute bone directions in the frame: 0 = +x (forward), 90 = down,
  // 180 = back, 270 / -90 = up.  armA/armB = [upper arm, forearm], legA/legB = [thigh, shin, foot].
  // Internally (and in jArm / jLeg keys) limbs are joint angles: shoulder = upper - torsoDir, elbow flex = upper - fore,
  // hip = thigh - torsoDir, knee flex = shin - thigh, ankle = foot - shin, with torsoDir = torso - 90deg.
  // Interpolating joint angles keeps every in-between pose anatomical (no wrap-around, no elbow/knee flipping).
  //
  // BEND SIDE (the haymaker lesson): side +1 is the anatomical bend and is what every key here uses.
  //   elbow (+1): the upper arm is the shoulder->hand line turned by +a in this x-forward / y-down frame
  //               (= game.js fpArmIK side 1: elbow BELOW the line for a hand in front, BEHIND it for a hand below the
  //               shoulder (push-up / dip / mantle press), IN FRONT of it for a hand overhead (hang, pull-up)).
  //   knee  (+1): the thigh is the hip->ankle line turned by -a (= game.js legIK with fs = +1): the knee points
  //               forward/up, the shin folds back.  Facing left, mirror x; the bend sides mirror with it.
  const PkPose = (function () {
    'use strict';
    const PI = Math.PI, TAU = 2 * PI, D2R = PI / 180, R2D = 180 / PI;

    // ---------- rig ----------
    const LEN = { neck: 18, torso: 56, thigh: 42, shin: 42, foot: 16, upper: 30, fore: 28 };
    const G = 1100;
    const RIG = {
      LEN, G, STAND_H: 83,
      REACH_SAFE: 57.5,          // never ask a hand to be further than this from NECK (elbow ~165 deg)
      HAND_MIN: 16.5,            // ...or closer (elbow folded to the rig's 31 deg limit)
      LEG_SAFE: 83,              // hip->ankle at most (leg nearly straight)
      LEG_MIN: 14,
      RAD: [11, 4, 6, 4, 4, 2, 4, 4, 2, 3, 3, 3, 3],   // game.js collision radii per point
      // joint ranges (deg) = game.js LIMITS (the checker uses them)
      JOINT: { elbow: [-3, 149], knee: [-3, 143], hip: [48, 214], ankle: [-116, -33], neck: [-34, 34] },
    };
    const IDX = { HEAD: 0, NECK: 1, PELV: 2, KA: 3, AA: 4, TA: 5, KB: 6, AB: 7, TB: 8, EA: 9, HA: 10, EB: 11, HB: 12 };
    // real segment mass fractions (for the centre of mass that the flight phases keep ballistic)
    const SEG = [
      [0, 0, 0.081],              // head (point)
      [2, 1, 0.497],              // trunk (PELV-NECK midpoint)
      [1, 9, 0.028], [9, 10, 0.022], [1, 11, 0.028], [11, 12, 0.022],
      [2, 3, 0.100], [3, 4, 0.0465], [4, 5, 0.0145], [2, 6, 0.100], [6, 7, 0.0465], [7, 8, 0.0145],
    ];

    // ---------- small maths ----------
    const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
    const lerp = (a, b, t) => a + (b - a) * t;
    const wrapTo = (a, lo) => lo + (((a - lo) % TAU) + TAU) % TAU;          // into [lo, lo + 2pi)
    const EASE = {
      linear: u => u,
      inOut: u => 0.5 - 0.5 * Math.cos(PI * clamp(u, 0, 1)),
      in2: u => { u = clamp(u, 0, 1); return u * u; },
      in3: u => { u = clamp(u, 0, 1); return u * u * u; },
      out2: u => { u = clamp(u, 0, 1); return 1 - (1 - u) * (1 - u); },
      out3: u => { u = clamp(u, 0, 1); return 1 - Math.pow(1 - u, 3); },
      smooth: u => { u = clamp(u, 0, 1); return u * u * (3 - 2 * u); },
    };
    // canonical ranges for joint angles (rad): the cut sits in the middle of the impossible arc, so linear
    // interpolation between two anatomical keys never swings through it
    const JR = {
      sh: -70 * D2R,   // shoulder: flexion overhead ~0, hanging 180, extension behind ~240; cut at 290 / -70
      el: -110 * D2R,  // elbow flex -3..149
      hip: -49 * D2R,  // hip 48..214
      kn: -110 * D2R,  // knee flex -3..143
      an: -255 * D2R,  // ankle -116..-33
      nk: -PI,         // neck
    };

    // ---------- IK (explicit bend side; +1 = anatomical, see the header) ----------
    // arm from shoulder (nx, ny) to hand (hx, hy): absolute [upper, fore] radians and the hand actually reached
    function armIK(nx, ny, hx, hy, side) {
      const dx = hx - nx, dy = hy - ny, d0 = Math.hypot(dx, dy) || 1e-6;
      const d = clamp(d0, RIG.HAND_MIN, RIG.REACH_SAFE);
      const base = Math.atan2(dy, dx);
      const a = Math.acos(clamp((LEN.upper * LEN.upper + d * d - LEN.fore * LEN.fore) / (2 * LEN.upper * d), -1, 1));
      const up = base + (side < 0 ? -1 : 1) * a;
      const ex = nx + Math.cos(up) * LEN.upper, ey = ny + Math.sin(up) * LEN.upper;
      const rx = nx + Math.cos(base) * d, ry = ny + Math.sin(base) * d;
      return { up, fore: Math.atan2(ry - ey, rx - ex), miss: d0 - d };
    }
    // leg from hip (px_, py_) to ankle (ax, ay): absolute [thigh, shin] radians
    function legIK(px_, py_, ax, ay, side) {
      const dx = ax - px_, dy = ay - py_, d0 = Math.hypot(dx, dy) || 1e-6;
      const d = clamp(d0, RIG.LEG_MIN, RIG.LEG_SAFE);
      const base = Math.atan2(dy, dx);
      const a = Math.acos(clamp((LEN.thigh * LEN.thigh + d * d - LEN.shin * LEN.shin) / (2 * LEN.thigh * d), -1, 1));
      const th = base - (side < 0 ? -1 : 1) * a;
      const kx = px_ + Math.cos(th) * LEN.thigh, ky = py_ + Math.sin(th) * LEN.thigh;
      const rx = px_ + Math.cos(base) * d, ry = py_ + Math.sin(base) * d;
      return { th, sh: Math.atan2(ry - ky, rx - kx), miss: d0 - d };
    }

    // ---------- canonical pose <-> points ----------
    // pose: { x, y (pelvis), th (torso), nk (head - torso), aA/aB: [shoulder, elbowFlex], lA/lB: [hip, knee, ankle] }
    const torsoDir = th => th - PI / 2;
    function neckOf(P) { return [P.x + Math.sin(P.th) * LEN.torso, P.y - Math.cos(P.th) * LEN.torso]; }
    function points(P) {
      const pts = new Array(13);
      const N = neckOf(P), td = torsoDir(P.th), h = P.th + P.nk;
      pts[2] = [P.x, P.y]; pts[1] = N;
      pts[0] = [N[0] + Math.sin(h) * LEN.neck, N[1] - Math.cos(h) * LEN.neck];
      for (const [a, ei, hi] of [[P.aA, 9, 10], [P.aB, 11, 12]]) {
        const up = td + a[0], fo = up - a[1];
        const E = [N[0] + Math.cos(up) * LEN.upper, N[1] + Math.sin(up) * LEN.upper];
        pts[ei] = E; pts[hi] = [E[0] + Math.cos(fo) * LEN.fore, E[1] + Math.sin(fo) * LEN.fore];
      }
      for (const [l, ki, ai, ti] of [[P.lA, 3, 4, 5], [P.lB, 6, 7, 8]]) {
        const thg = td + l[0], sh = thg + l[1], ft = sh + l[2];
        const K = [P.x + Math.cos(thg) * LEN.thigh, P.y + Math.sin(thg) * LEN.thigh];
        const A = [K[0] + Math.cos(sh) * LEN.shin, K[1] + Math.sin(sh) * LEN.shin];
        pts[ki] = K; pts[ai] = A; pts[ti] = [A[0] + Math.cos(ft) * LEN.foot, A[1] + Math.sin(ft) * LEN.foot];
      }
      return pts;
    }
    const ang = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
    function fromPoints(p) {
      const th = Math.atan2(p[1][0] - p[2][0], -(p[1][1] - p[2][1]));
      const h = Math.atan2(p[0][0] - p[1][0], -(p[0][1] - p[1][1]));
      const td = torsoDir(th);
      const arm = (e, hd) => { const up = ang(p[1], p[e]), fo = ang(p[e], p[hd]); return [wrapTo(up - td, JR.sh), wrapTo(up - fo, JR.el)]; };
      const leg = (k, a, t) => { const tg = ang(p[2], p[k]), sh = ang(p[k], p[a]), ft = ang(p[a], p[t]);
        return [wrapTo(tg - td, JR.hip), wrapTo(sh - tg, JR.kn), wrapTo(ft - sh, JR.an)]; };
      return { x: p[2][0], y: p[2][1], th, nk: wrapTo(h - th, JR.nk), aA: arm(9, 10), aB: arm(11, 12), lA: leg(3, 4, 5), lB: leg(6, 7, 8) };
    }
    const clonePose = P => ({ x: P.x, y: P.y, th: P.th, nk: P.nk, aA: P.aA.slice(), aB: P.aB.slice(), lA: P.lA.slice(), lB: P.lB.slice() });
    function com(pts) {
      let x = 0, y = 0;
      for (const [a, b, m] of SEG) { x += m * (pts[a][0] + pts[b][0]) / 2; y += m * (pts[a][1] + pts[b][1]) / 2; }
      return [x, y];
    }
    // joint angles from absolute ones (for a pose being built)
    const armRel = (th, up, fo) => [wrapTo(up - torsoDir(th), JR.sh), wrapTo(up - fo, JR.el)];
    const legRel = (th, tg, sh, ft) => [wrapTo(tg - torsoDir(th), JR.hip), wrapTo(sh - tg, JR.kn), wrapTo(ft - sh, JR.an)];

    // ---------- terrain (for the safety push-out and the checker) ----------
    // returns a list of solid axis-aligned rects [x0, y0, x1, y1] (y down) for the move's terrain
    function terrain(ctx) {
      const BIG = 1e5, r = ctx.rise, d = ctx.depth, fr = ctx.farRise;
      if (ctx.terrain === 'flat') return [[-BIG, 0, BIG, BIG]];
      if (ctx.terrain === 'edge') return [[-BIG, 0, 0, BIG], [0, r, BIG, BIG]];
      return [[0, 0, d, BIG], [-BIG, r, 0, BIG], [d, fr, BIG, BIG]];
    }
    // push a circle (x, y, rad) out of the solids by the smallest move (a few passes)
    function pushOut(x, y, rad, rects) {
      for (let pass = 0; pass < 3; pass++) {
        let moved = false;
        for (const [x0, y0, x1, y1] of rects) {
          const cx = clamp(x, x0, x1), cy = clamp(y, y0, y1);
          const inside = x > x0 && x < x1 && y > y0 && y < y1;
          if (inside) {
            const dl = x - x0, dr = x1 - x, dt = y - y0, db = y1 - y, m = Math.min(dl, dr, dt, db);
            if (m === dt) y = y0 - rad; else if (m === dl) x = x0 - rad; else if (m === dr) x = x1 + rad; else y = y1 + rad;
            moved = true;
          } else {
            const dx = x - cx, dy = y - cy, dd = Math.hypot(dx, dy);
            if (dd < rad - 1e-9) { x = cx + dx / (dd || 1) * rad; y = cy + dy / (dd || 1) * rad; moved = true; }
          }
        }
        if (!moved) break;
      }
      return [x, y];
    }
    // signed clearance of a circle against the solids (negative = overlap)
    function clearance(x, y, rad, rects) {
      let best = Infinity;
      for (const [x0, y0, x1, y1] of rects) {
        const inside = x > x0 && x < x1 && y > y0 && y < y1;
        if (inside) best = Math.min(best, -Math.min(x - x0, x1 - x, y - y0, y1 - y) - rad);
        else { const cx = clamp(x, x0, x1), cy = clamp(y, y0, y1); best = Math.min(best, Math.hypot(x - cx, y - cy) - rad); }
      }
      return best;
    }

    // ---------- value tokens ----------
    // number = frame value (x from the near face, y from the top). Strings: 'N+d' near face, 'R+d' far face (x = depth),
    // 'S+d' the start pose's pelvis (+ d * speed factor k: distance covered at the authored speed), 'T+d' top (y 0),
    // 'F+d' near floor (y = rise), 'G+d' far floor (y = farRise), '$name+d' a value from M.adapt().
    // { lo, hi } = lerp over the move's rise band; { r: [rises], v: [values] } piecewise in rise; { d: [depths], v }
    // in depth; { sp: [speeds px/s], v } in approach speed. Values inside can be tokens too.
    function rv(v, axis, ctx) {
      if (typeof v === 'number') return v;
      if (typeof v === 'string') {
        const m = /^(\$[a-zA-Z0-9]+|[NRSTFG])\s*([+-]\s*\d+(?:\.\d+)?)?$/.exec(v);
        if (!m) throw new Error('bad token ' + v);
        const off = m[2] ? Number(m[2].replace(/\s+/g, '')) : 0;
        switch (m[1]) {
          case 'N': case 'T': return off;
          case 'R': return ctx.depth + off;
          case 'F': return ctx.rise + off;
          case 'G': return ctx.farRise + off;
          case 'S': return (axis === 'y' ? ctx.startPose.y : ctx.startPose.x) + off * (axis === 'y' ? 1 : ctx.kS);
          default: {
            const val = ctx.vars[m[1].slice(1)];
            if (typeof val !== 'number') throw new Error('no var ' + m[1]);
            return val + off;
          }
        }
      }
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        if ('lo' in v) return lerp(rv(v.lo, axis, ctx), rv(v.hi, axis, ctx), ctx.band);
        const key = 'r' in v ? 'r' : 'd' in v ? 'd' : 'sp';
        const at = key === 'r' ? ctx.rise : key === 'd' ? ctx.depth : ctx.v;
        const xs = v[key], ys = v.v;
        if (at <= xs[0]) return rv(ys[0], axis, ctx);
        for (let i = 1; i < xs.length; i++) if (at <= xs[i]) {
          const u = (at - xs[i - 1]) / (xs[i] - xs[i - 1]);
          return lerp(rv(ys[i - 1], axis, ctx), rv(ys[i], axis, ctx), u);
        }
        return rv(ys[ys.length - 1], axis, ctx);
      }
      throw new Error('bad value ' + JSON.stringify(v));
    }
    const rv2 = (a, ctx) => [rv(a[0], 'x', ctx), rv(a[1], 'y', ctx)];

    // ---------- keys -> resolved poses ----------
    const LIMBS = [
      { arm: true, pos: 'hA', abs: 'armA', rel: 'jArmA', P: 'aA', c: 'hA', pt: 10, side: 'sA' },
      { arm: true, pos: 'hB', abs: 'armB', rel: 'jArmB', P: 'aB', c: 'hB', pt: 12, side: 'sB' },
      { arm: false, pos: 'fA', abs: 'legA', rel: 'jLegA', P: 'lA', c: 'fA', pt: 4, side: 'kA' },
      { arm: false, pos: 'fB', abs: 'legB', rel: 'jLegB', P: 'lB', c: 'fB', pt: 7, side: 'kB' },
    ];
    const SWAP_LEGS = [['fA', 'fB'], ['legA', 'legB'], ['jLegA', 'jLegB'], ['kA', 'kB']];
    const SWAP_ARMS = [['hA', 'hB'], ['armA', 'armB'], ['jArmA', 'jArmB'], ['sA', 'sB']];
    function swapKey(k, pairs) {
      const o = Object.assign({}, k);
      if (k.c) o.c = Object.assign({}, k.c);
      for (const [a, b] of pairs) {
        const va = k[a], vb = k[b]; delete o[a]; delete o[b];
        if (vb !== undefined) o[a] = vb; if (va !== undefined) o[b] = va;
        if (k.c) { delete o.c[a]; delete o.c[b]; if (k.c[b] !== undefined) o.c[a] = k.c[b]; if (k.c[a] !== undefined) o.c[b] = k.c[a]; }
      }
      return o;
    }

    // the start pose's contacts (feet / hands resting on a surface), from its points
    function startContacts(pts, ctx) {
      const rects = terrain(ctx), c = {};
      const near = (i, r) => clearance(pts[i][0], pts[i][1], r, rects) < 2.5;
      const surf = (x, y) => {
        if (ctx.terrain === 'flat') return 'floor';
        if (ctx.terrain === 'edge') return x <= 0 ? 'top' : 'floor';
        if (x >= -1 && x <= ctx.depth + 1 && y <= 4) return 'top';
        if (x < 0) return y >= ctx.rise - 8 ? 'floor' : 'face';
        return y >= ctx.farRise - 8 ? 'farFloor' : 'face';
      };
      for (const [k, ai, ti] of [['fA', 4, 5], ['fB', 7, 8]]) if (near(ai, 4) || near(ti, 2)) c[k] = surf(pts[ti][0], pts[ti][1]);
      for (const [k, hi] of [['hA', 10], ['hB', 12]]) if (near(hi, 3)) c[k] = surf(pts[hi][0], pts[hi][1]);
      return c;
    }

    function resolveKey(k, ctx, prevR, i) {
      const prev = prevR.P, P = clonePose(prev);
      if (k.pel) { const p = k.pel === 'S' ? [ctx.startPose.x, ctx.startPose.y] : rv2(k.pel, ctx); P.x = p[0]; P.y = p[1]; }
      const headAbs = k.head !== undefined ? rv(k.head, 'a', ctx) : prev.th + prev.nk;
      if (k.torso !== undefined) P.th = rv(k.torso, 'a', ctx);
      P.nk = wrapTo(headAbs - P.th, JR.nk);
      const N = neckOf(P), c = {}, plant = {};
      for (const L of LIMBS) {
        const side = k[L.side] === -1 ? -1 : 1;
        const cv = k.c && k.c[L.c];
        let target = null;
        if (k[L.pos] === 'S') {
          // keep the start pose's hand / foot exactly where it is
          const sp = ctx.startPts;
          target = L.arm ? [sp[L.pt][0], sp[L.pt][1]] : [sp[L.pt][0], sp[L.pt][1], ang(sp[L.pt], sp[L.pt + 1])];
          if (cv === undefined && ctx.startC[L.c]) c[L.c] = ctx.startC[L.c];
        } else if (k[L.pos] === 'P') {
          // keep the previous key's target (or where that key left the limb)
          const pr = prevR.plant[L.c];
          if (pr) target = pr.pt.slice();
          else { const pp = points(prev); target = L.arm ? pp[L.pt].slice() : [pp[L.pt][0], pp[L.pt][1], ang(pp[L.pt], pp[L.pt + 1])]; }
          if (cv === undefined && prevR.c[L.c]) c[L.c] = prevR.c[L.c];
        } else if (k[L.pos] && !Array.isArray(k[L.pos]) && k[L.pos].toe) {
          // heel raise / lower about a pinned toe: { toe: 'P' | 'S' | [x, y], ang: footDeg }
          const tk = k[L.pos].toe;
          let toe;
          if (Array.isArray(tk)) toe = rv2(tk, ctx);
          else {
              let base;
            if (tk === 'S') { const sp = ctx.startPts; base = [sp[L.pt][0], sp[L.pt][1], ang(sp[L.pt], sp[L.pt + 1])]; if (cv === undefined && ctx.startC[L.c]) c[L.c] = ctx.startC[L.c]; }
            else { const pr = prevR.plant[L.c]; if (pr) base = pr.pt; else { const pp = points(prev); base = [pp[L.pt][0], pp[L.pt][1], ang(pp[L.pt], pp[L.pt + 1])]; }
              if (cv === undefined && prevR.c[L.c]) c[L.c] = prevR.c[L.c]; }
            toe = [base[0] + Math.cos(base[2]) * LEN.foot, base[1] + Math.sin(base[2]) * LEN.foot];
          }
          const fa = rv(k[L.pos].ang, 'a', ctx) * D2R;
          target = [toe[0] - Math.cos(fa) * LEN.foot, toe[1] - Math.sin(fa) * LEN.foot, fa];
        } else if (k[L.pos]) {
          const t = rv2(k[L.pos], ctx);
          target = L.arm ? t : [t[0], t[1], rv(k[L.pos][2], 'a', ctx) * D2R];
        }
        if (target) {
          if (L.arm) {
            const ik = armIK(N[0], N[1], target[0], target[1], side);
            P[L.P] = armRel(P.th, ik.up, ik.fore);
          } else {
            const ik = legIK(P.x, P.y, target[0], target[1], side);
            P[L.P] = legRel(P.th, ik.th, ik.sh, target[2]);
          }
        } else if (k[L.abs]) {
          const a = k[L.abs].map(v => rv(v, 'a', ctx) * D2R);
          P[L.P] = L.arm ? armRel(P.th, a[0], a[1]) : legRel(P.th, a[0], a[1], a[2]);
        } else if (k[L.rel]) {
          const a = k[L.rel].map(v => rv(v, 'a', ctx) * D2R);
          P[L.P] = L.arm ? [wrapTo(a[0], JR.sh), wrapTo(a[1], JR.el)] : [wrapTo(a[0], JR.hip), wrapTo(a[1], JR.kn), wrapTo(a[2], JR.an)];
        }
        if (cv) c[L.c] = cv;
        if (c[L.c] && target) plant[L.c] = { pt: target, side };
        else if (c[L.c] && !target) {
          // a contact without a target: plant where the limb ends up in this key
          const pts = points(P);
          plant[L.c] = { pt: L.arm ? pts[L.pt].slice() : [pts[L.pt][0], pts[L.pt][1], ang(pts[L.pt], pts[L.pt + 1])], side };
        }
      }
      return { P, c, plant };
    }

    // ---------- plan: resolve a move for an obstacle / speed / start pose ----------
    // opts: { rise, depth, farRise, speed (px/s, his |vx| at the start), start: pose | points(13), vel: [vx, vy] (start
    //         pelvis velocity px/s), swapLegs, swapArms }
    function plan(M, opts) {
      if (typeof M === 'string') M = MOVES[M];
      opts = opts || {};
      const ref = M.ref || {};
      const rise = opts.rise != null ? opts.rise : ref.rise, depth = opts.depth != null ? opts.depth : ref.depth;
      const farRise = opts.farRise != null ? opts.farRise : rise;
      const v = Math.abs(opts.speed != null ? opts.speed : (ref.speed || 0));
      const vRef = M.vRef || ref.speed || 0;
      const ctx = { rise, depth, farRise, v, terrain: M.terrain || 'box', vars: {} };
      const band = M.band && M.band.rise ? M.band.rise : [rise, rise + 1];
      ctx.band = clamp((rise - band[0]) / Math.max(1, band[1] - band[0]), 0, 1);
      ctx.kS = vRef > 0 ? clamp(v / vRef, M.kS ? M.kS[0] : 0, M.kS ? M.kS[1] : 1.6) : 1;
      let startPose = opts.start;
      if (!startPose) startPose = (M.defaultStart || defaultStart)(ctx, M);
      if (Array.isArray(startPose)) startPose = fromPoints(startPose);
      ctx.startPose = startPose;
      if (!opts.vel) opts = Object.assign({}, opts, { vel: [v * (M.startDir != null ? M.startDir : 1), 0] });
      ctx.startPts = points(startPose);
      ctx.startC = startContacts(ctx.startPts, ctx);
      if (M.adapt) M.adapt(ctx, opts);
      let keys = M.keys.filter(k => !k.when || ctx.vars[k.when]);
      if (opts.swapLegs) keys = keys.map(k => swapKey(k, SWAP_LEGS));
      if (opts.swapArms) keys = keys.map(k => swapKey(k, SWAP_ARMS));
      const R = [{ P: startPose, c: Object.assign({}, ctx.startC), plant: {}, k: keys[0] }];
      for (const L of LIMBS) if (R[0].c[L.c]) {
        const sp = ctx.startPts;
        R[0].plant[L.c] = { pt: L.arm ? sp[L.pt].slice() : [sp[L.pt][0], sp[L.pt][1], ang(sp[L.pt], sp[L.pt + 1])], side: 1 };
      }
      for (let i = 1; i < keys.length; i++) {
        const r = resolveKey(keys[i], ctx, R[i - 1], i);
        r.k = keys[i];
        R.push(r);
      }
      const n = R.length;
      // durations (ms); 'run' segments scale with vRef / v
      const dur = [0];
      const tsK = vRef > 0 && v > 1 ? clamp(vRef / v, M.tsClamp ? M.tsClamp[0] : 0.7, M.tsClamp ? M.tsClamp[1] : 1.6) : (M.tsIdle || 1);
      for (let i = 1; i < n; i++) {
        let d = keys[i].t - keys[i - 1].t;
        if (keys[i].ts === 'run') d *= tsK;
        dur.push(Math.max(1, d));
      }
      // air phases: COM ballistic between the phase's first and last key; duration from apex / vx / authored
      const air = [];
      for (let i = 1; i < n; i++) {
        if (!keys[i].air || (i > 1 && keys[i - 1].air)) continue;
        let j = i; while (j + 1 < n && keys[j + 1].air) j++;
        const i0 = i - 1, i1 = j;
        const cA = com(points(R[i0].P)), cB = com(points(R[i1].P));
        const kB = keys[i1];
        let T = 0; for (let s = i; s <= j; s++) T += dur[s];
        T /= 1000;
        if (kB.apex != null) {
          const ap = rv(kB.apex, 'a', ctx);
          if (kB.rising && cB[1] < cA[1]) {
            // reach the end on the way UP, the apex still ap px above it (a catch while rising)
            const H = cA[1] - cB[1], vy = Math.sqrt(2 * G * (H + ap));
            T = (vy - Math.sqrt(Math.max(0, vy * vy - 2 * G * H))) / G;
          } else {
            const yA = Math.min(cA[1], cB[1]) - ap;
            T = Math.sqrt(2 * Math.max(0, cA[1] - yA) / G) + Math.sqrt(2 * Math.max(0, cB[1] - yA) / G);
          }
          if (kB.slide) {
            // keep his horizontal speed: slide the landing (and every later key) along x to where the flight takes him
            const vx = rv(kB.vx != null ? kB.vx : 1, 'a', ctx) * Math.max(v, M.vMin || 0);
            const want = vx * T, have = cB[0] - cA[0];
            const sh = clamp(want - have, kB.slide[0], kB.slide[1]);
            if (Math.abs(sh) > 0.01) {
              for (let q = i1; q < n; q++) {
                R[q].P.x += sh;
                for (const kk in R[q].plant) R[q].plant[kk].pt[0] += sh;
              }
              cB[0] += sh;
              if (vx > 1) T = Math.max(T, (cB[0] - cA[0]) / vx);
            }
          }
        } else if (kB.vx != null) {
          const vx = Math.max(60, rv(kB.vx, 'a', ctx) * Math.max(v, M.vMin || 0));
          T = Math.abs(cB[0] - cA[0]) / vx;
        }
        T = clamp(T, (kB.tMin || 40) / 1000, (kB.tMax || 1200) / 1000);
        let sum = 0; for (let s = i; s <= j; s++) sum += dur[s];
        for (let s = i; s <= j; s++) dur[s] *= T * 1000 / sum;
        const vA = [(cB[0] - cA[0]) / T, (cB[1] - cA[1]) / T - 0.5 * G * T];
        air.push({ i0, i1, cA, cB, vA, T });
      }
      const T = [0]; for (let i = 1; i < n; i++) T.push(T[i - 1] + dur[i]);
      // body channels (pelvis x, y, torso, neck): monotone cubic Hermite through all keys
      const BODY = R.map(r => [r.P.x, r.P.y, r.P.th, r.P.nk]);
      const mB = tangents(BODY, T, i => {
        const k = keys[i];
        if (i === 0) {
          // (M.w0: the torso is already pitching into the move at this rate, rad/s, so it leans in from the first frame)
          const sv = opts.vel || [0, 0];
          return [sv[0] / 1000, sv[1] / 1000, (M.w0 || 0) / 1000, 0];
        }
        if (k.stop) return [0, 0, 0, 0];
        if (k.v) return [rv(k.v[0], 'a', ctx) / 1000, rv(k.v[1], 'a', ctx) / 1000, null, null];
        if (i === n - 1) {
          const ev = M.end && M.end.v ? M.end.v : [0, 0];
          return [rv(ev[0], 'a', ctx) * (M.end.vScale ? ctx.kS : 1) / 1000, ev[1] / 1000, 0, 0];
        }
        for (const a of air) {
          if (i === a.i0) return [a.vA[0] / 1000, a.vA[1] / 1000, null, null];
          if (i === a.i1) return [a.vA[0] / 1000, (a.vA[1] + G * a.T) / 1000, null, null];
        }
        return null;
      });
      // limb channels: joint angles, monotone Hermite; planted segments hold their target (IK), steps lift
      const limbs = LIMBS.map(L => {
        const V = R.map(r => r.P[L.P].slice());
        const seg = [null];
        for (let i = 1; i < n; i++) {
          const a = R[i - 1].plant[L.c], b = R[i].plant[L.c];
          let mode = 'free';
          if (a && b) {
            const same = Math.hypot(a.pt[0] - b.pt[0], a.pt[1] - b.pt[1]) < 0.6 && (L.arm || Math.abs(a.pt[2] - b.pt[2]) < 0.02);
            mode = same ? 'hold' : 'step';
          }
          seg.push({ mode, a, b, ease: keys[i].e ? (keys[i].e[L.c] || keys[i].e.all || keys[i].e.limbs) : null,
            lift: keys[i].lift && keys[i].lift[L.c] != null ? keys[i].lift[L.c] : null });
        }
        const m = tangents(V, T, i => {
          const before = seg[i], after = seg[i + 1];
          if ((before && before.mode !== 'free') || (after && after.mode !== 'free')) return V[i].map(() => 0);
          if (i === 0) return V[i].map(() => 0);
          return null;
        });
        return { L, V, m, seg };
      });
      const events = [];
      for (let i = 1; i < n; i++) if (keys[i].ev) events.push({ t: T[i], ev: keys[i].ev, key: i });
      const phases = [];
      for (let i = 1; i < n; i++) {
        const ph = keys[i].ph || 'move';
        if (phases.length && phases[phases.length - 1].name === ph) phases[phases.length - 1].t1 = T[i];
        else phases.push({ name: ph, t0: T[i - 1], t1: T[i] });
      }
      return { M, ctx, keys, R, T, dur, air, BODY, mB, limbs, events, phases, end: T[n - 1], rects: terrain(ctx) };
    }

    // monotone (Fritsch-Carlson style) tangents for a list of channel vectors V at times T; over(i) may return
    // an array of overrides (null entries = computed)
    function tangents(V, T, over) {
      const n = V.length, nc = V[0].length, out = [];
      for (let i = 0; i < n; i++) {
        const o = over ? over(i) : null, m = new Array(nc);
        for (let c = 0; c < nc; c++) {
          if (o && o[c] != null) { m[c] = o[c]; continue; }
          if (i === 0 || i === n - 1) { m[c] = 0; continue; }
          const h0 = T[i] - T[i - 1], h1 = T[i + 1] - T[i];
          const d0 = (V[i][c] - V[i - 1][c]) / h0, d1 = (V[i + 1][c] - V[i][c]) / h1;
          if (d0 * d1 <= 0) { m[c] = 0; continue; }
          let mm = (d0 * h1 + d1 * h0) / (h0 + h1);
          const lim = 3 * Math.min(Math.abs(d0), Math.abs(d1));
          if (Math.abs(mm) > lim) mm = Math.sign(mm) * lim;
          m[c] = mm;
        }
        out.push(m);
      }
      return out;
    }
    function hermite(p0, p1, m0, m1, h, u) {
      const u2 = u * u, u3 = u2 * u;
      return (2 * u3 - 3 * u2 + 1) * p0 + (u3 - 2 * u2 + u) * h * m0 + (-2 * u3 + 3 * u2) * p1 + (u3 - u2) * h * m1;
    }

    // ---------- sample a plan at time t (ms) ----------
    function at(pl, t) {
      const { T, R, keys } = pl, n = T.length;
      const done = t >= pl.end;
      t = clamp(t, 0, pl.end);
      let i = 1; while (i < n - 1 && T[i] < t) i++;
      const h = Math.max(1e-6, T[i] - T[i - 1]), u = clamp((t - T[i - 1]) / h, 0, 1);
      const B = pl.BODY.map(() => 0);
      const P = { x: 0, y: 0, th: 0, nk: 0, aA: [0, 0], aB: [0, 0], lA: [0, 0, 0], lB: [0, 0, 0] };
      const bodyV = pl.BODY[0].map((_, c) => hermite(pl.BODY[i - 1][c], pl.BODY[i][c], pl.mB[i - 1][c], pl.mB[i][c], h, u));
      P.x = bodyV[0]; P.y = bodyV[1]; P.th = bodyV[2]; P.nk = bodyV[3];
      const N = neckOf(P);
      const contacts = { hA: null, hB: null, fA: null, fB: null };
      const holds = [];
      for (const Lm of pl.limbs) {
        const { L, V, m, seg } = Lm, s = seg[i];
        if (s.mode === 'hold' || s.mode === 'step') {
          let tgt;
          if (s.mode === 'hold') { tgt = s.a.pt; contacts[L.c] = R[i].c[L.c]; }
          else {
            const e = EASE[s.ease || 'inOut'](u);
            const toe = q => [q[0] + Math.cos(q[2]) * LEN.foot, q[1] + Math.sin(q[2]) * LEN.foot];
            const ta = L.arm ? null : toe(s.a.pt), tb = L.arm ? null : toe(s.b.pt);
            if (!L.arm && Math.hypot(ta[0] - tb[0], ta[1] - tb[1]) < 1.5) {
              // heel raise / lower: the toe stays, the foot pivots about it
              const fa = lerp(s.a.pt[2], s.b.pt[2], e);
              tgt = [ta[0] - Math.cos(fa) * LEN.foot, ta[1] - Math.sin(fa) * LEN.foot, fa];
              contacts[L.c] = R[i].c[L.c];
            } else {
              const dist = Math.hypot(s.b.pt[0] - s.a.pt[0], s.b.pt[1] - s.a.pt[1]);
              const lift = s.lift != null ? s.lift : clamp(3 + 0.1 * dist, 3, 12);
              tgt = [lerp(s.a.pt[0], s.b.pt[0], e), lerp(s.a.pt[1], s.b.pt[1], e) - lift * Math.sin(PI * e)];
              if (!L.arm) tgt.push(lerp(s.a.pt[2], s.b.pt[2], e));
            }
            if (u < 0.02) contacts[L.c] = R[i - 1].c[L.c]; else if (u > 0.98) contacts[L.c] = R[i].c[L.c];
          }
          holds.push({ L, tgt, side: s.b.side });
        } else {
          let val;
          if (s.ease) { const e = EASE[s.ease](u); val = V[i - 1].map((v0, c) => lerp(v0, V[i][c], e)); }
          else val = V[i - 1].map((v0, c) => hermite(v0, V[i][c], m[i - 1][c], m[i][c], h, u));
          P[L.P] = L.arm ? val : ankleClamp(val);
          if (u > 0.995 && R[i].c[L.c]) contacts[L.c] = R[i].c[L.c];
        }
      }
      // held / stepping limbs: IK from the current shoulder / hip. A planted foot whose ankle would bend past the
      // rig's limits pivots about its toe instead (the heel lifts when the knee goes far forward, drops when it can)
      for (const H of holds) {
        if (H.L.arm) {
          const ik = armIK(N[0], N[1], H.tgt[0], H.tgt[1], H.side);
          P[H.L.P] = armRel(P.th, ik.up, ik.fore);
        } else {
          P[H.L.P] = footIK(P, H.tgt, H.side);
        }
      }
      // a free foot about to plant comes down onto its spot from above; one that just left lifts straight off it
      for (const Lm of pl.limbs) {
        const L = Lm.L;
        if (L.arm || Lm.seg[i].mode !== 'free') continue;
        const to = R[i].plant[L.c], from = R[i - 1].plant[L.c];
        let tgt = null, w = 0;
        const off = (c, k) => c === 'face' ? [-k, 0] : [0, -k];      // come in / leave away from the surface
        if (to && !from) { w = EASE.smooth((u - 0.45) / 0.55); const o = off(R[i].c[L.c], 12 * (1 - w)); if (w > 0) tgt = [to.pt[0] + o[0], to.pt[1] + o[1], to.pt[2]]; }
        else if (from && !to) {
          const cf = R[i - 1].c[L.c];
          if (cf === 'face') { w = 1 - EASE.smooth(u / 0.45); const o = off(cf, 10 * (1 - w)); if (w > 0) tgt = [from.pt[0] + o[0], from.pt[1] + o[1], from.pt[2]]; }
          else if (pl.keys[i].air || h < 110) {
            // leaving the ground into a flight (or in a quick move): the heel is already up, the toe goes with the leg at once
            w = 1 - EASE.smooth(u / 0.3);
            if (w > 0) tgt = from.pt.slice();
          } else {
            // toe-off: the heel rolls up about the toe first, then the toe leaves the surface
            w = 1 - EASE.smooth((u - 0.3) / 0.5);
            if (w > 0) {
              const fa = from.pt[2] + (Math.max(from.pt[2], 62 * D2R) - from.pt[2]) * EASE.smooth(u / 0.35);
              const tx0 = from.pt[0] + Math.cos(from.pt[2]) * LEN.foot, ty0 = from.pt[1] + Math.sin(from.pt[2]) * LEN.foot - 8 * EASE.smooth((u - 0.25) / 0.5);
              tgt = [tx0 - Math.cos(fa) * LEN.foot, ty0 - Math.sin(fa) * LEN.foot, fa];
            }
          }
        }
        if (!tgt) continue;
        const q = points(P), ai = L.pt, fk = [q[ai][0], q[ai][1], ang(q[ai], q[ai + 1])];
        const d = [lerp(fk[0], tgt[0], w), lerp(fk[1], tgt[1], w), fk[2] + wrapTo(tgt[2] - fk[2], -PI) * w];
        const ik = legIK(P.x, P.y, d[0], d[1], 1);
        P[L.P] = ankleClamp(legRel(P.th, ik.th, ik.sh, d[2]));
      }
      let pts = points(P);
      // flight: keep the centre of mass on the ballistic arc
      let inAir = null;
      for (const a of pl.air) if (i > a.i0 && i <= a.i1) inAir = a;
      if (inAir) {
        const tau = (t - T[inAir.i0]) / 1000;
        const cx = inAir.cA[0] + inAir.vA[0] * tau, cy = inAir.cA[1] + inAir.vA[1] * tau + 0.5 * G * tau * tau;
        const c0 = com(pts), dx = cx - c0[0], dy = cy - c0[1];
        for (const p of pts) { p[0] += dx; p[1] += dy; }
      }
      // safety: a free hand / foot that would end up inside the terrain is pushed out and its limb solved again
      const fixes = [];
      for (const Lm of pl.limbs) {
        const L = Lm.L;
        if (contacts[L.c]) continue;
        const pi = L.pt, r = RIG.RAD[pi];
        const cl = clearance(pts[pi][0], pts[pi][1], r, pl.rects);
        if (cl < -0.5) {
          const q = pushOut(pts[pi][0], pts[pi][1], r, pl.rects);
          fixes.push(L.c);
          if (L.arm) {
            const ik = armIK(pts[1][0], pts[1][1], q[0], q[1], 1);
            const ex = pts[1][0] + Math.cos(ik.up) * LEN.upper, ey = pts[1][1] + Math.sin(ik.up) * LEN.upper;
            pts[pi - 1] = [ex, ey]; pts[pi] = [ex + Math.cos(ik.fore) * LEN.fore, ey + Math.sin(ik.fore) * LEN.fore];
          } else {
            const rel0 = ang(pts[pi], pts[pi + 1]) - ang(pts[pi - 1], pts[pi]);
            const ik = legIK(pts[2][0], pts[2][1], q[0], q[1], 1);
            const kx = pts[2][0] + Math.cos(ik.th) * LEN.thigh, ky = pts[2][1] + Math.sin(ik.th) * LEN.thigh;
            const ax = kx + Math.cos(ik.sh) * LEN.shin, ay = ky + Math.sin(ik.sh) * LEN.shin;
            const ft = ik.sh + rel0;
            pts[pi - 1] = [kx, ky]; pts[pi] = [ax, ay]; pts[pi + 1] = [ax + Math.cos(ft) * LEN.foot, ay + Math.sin(ft) * LEN.foot];
          }
        }
        // toe: turn the foot (the smaller way that clears, preferring a legal ankle) until it is out of the terrain
        if (!L.arm) {
          const ti = pi + 1, ft0 = ang(pts[pi], pts[ti]);
          if (clearance(pts[ti][0], pts[ti][1], 2, pl.rects) < -0.5) {
            const sh = ang(pts[pi - 1], pts[pi]);
            let best = null;
            for (let k = 1; k <= 18 && !best; k++) for (const sg of [-1, 1]) {
              const ft = ft0 + sg * k * 5 * D2R;
              const q = [pts[pi][0] + Math.cos(ft) * LEN.foot, pts[pi][1] + Math.sin(ft) * LEN.foot];
              const rel = wrapTo(ft - sh, JR.an);
              if (clearance(q[0], q[1], 2, pl.rects) >= -0.5 && rel >= ANK[0] - 0.05 && rel <= ANK[1] + 0.05) { best = q; break; }
            }
            if (!best) for (let k = 1; k <= 18 && !best; k++) for (const sg of [-1, 1]) {
              const ft = ft0 + sg * k * 5 * D2R;
              const q = [pts[pi][0] + Math.cos(ft) * LEN.foot, pts[pi][1] + Math.sin(ft) * LEN.foot];
              if (clearance(q[0], q[1], 2, pl.rects) >= -0.5) { best = q; break; }
            }
            if (best) { pts[ti] = best; fixes.push(L.c + 'toe'); }
          }
        }
      }
      // phase name
      let ph = 'start', pu = 0;
      for (const p of pl.phases) if (t >= p.t0 && t <= p.t1) { ph = p.name; pu = (t - p.t0) / Math.max(1e-6, p.t1 - p.t0); }
      return { t, done, phase: ph, u: pu, key: i, pts, pose: P, contacts, air: !!inAir, fixes,
        neck: pts[1], pel: pts[2], torso: P.th, head: P.th + P.nk };
    }

    // leg joint angles for a hip at (P.x, P.y) and a planted foot target [ankleX, ankleY, footAng]; keeps the ankle
    // inside ANK (rad) by pivoting the foot about its toe (heel up / down), so the toe never slides
    const ANK = [-112 * D2R, -37 * D2R];
    function footIK(P, tgt, side) {
      const toe = [tgt[0] + Math.cos(tgt[2]) * LEN.foot, tgt[1] + Math.sin(tgt[2]) * LEN.foot];
      let fa = tgt[2], ax = tgt[0], ay = tgt[1], ik = null;
      for (let it = 0; it < 4; it++) {
        ik = legIK(P.x, P.y, ax, ay, side);
        const rel = wrapTo(fa - ik.sh, JR.an);
        let nf = fa;
        if (rel < ANK[0]) nf = fa + (ANK[0] - rel);          // too dorsiflexed: heel up
        else if (rel > ANK[1] && fa > tgt[2] + 1e-6) nf = Math.max(tgt[2], fa - (rel - ANK[1]));  // undo a lift
        if (Math.abs(nf - fa) < 1e-4) break;
        fa = nf; ax = toe[0] - Math.cos(fa) * LEN.foot; ay = toe[1] - Math.sin(fa) * LEN.foot;
      }
      return legRel(P.th, ik.th, ik.sh, fa);
    }
    // free legs keep their ankle inside the same range
    function ankleClamp(l) { l[2] = clamp(l[2], ANK[0], ANK[1]); return l; }

    // velocities of all 13 points (px/s) by a central difference
    function vel(pl, t) {
      const a = at(pl, Math.max(0, t - 2)).pts, b = at(pl, Math.min(pl.end, t + 2)).pts;
      const dt = (Math.min(pl.end, t + 2) - Math.max(0, t - 2)) / 1000 || 1;
      return a.map((p, i) => [(b[i][0] - p[0]) / dt, (b[i][1] - p[1]) / dt]);
    }
    // obstacle frame -> world (game.js coordinates)
    function toWorld(p, faceX, top, face) { return [faceX + face * p[0], -top + p[1]]; }
    function fromWorld(p, faceX, top, face) { return [(p[0] - faceX) * face, p[1] + top]; }

    // ---------- reference poses (for previews and as defaults; the engine passes the live pose) ----------
    // all in the frame of the move; sy = the surface y under his feet
    function standPose(x, sy, opt) {
      opt = opt || {};
      const P = { x, y: sy - (opt.h || 83), th: opt.th != null ? opt.th : 0.03, nk: 0, aA: [0, 0], aB: [0, 0], lA: [0, 0, 0], lB: [0, 0, 0] };
      const pts0 = points(P);
      const foot = (dx, k) => { const ik = legIK(P.x, P.y, x + dx, sy - 4, 1); return legRel(P.th, ik.th, ik.sh, 7 * D2R); };
      P.lA = foot(opt.fa != null ? opt.fa : 5); P.lB = foot(opt.fb != null ? opt.fb : -6);
      P.aA = armRel(P.th, 86 * D2R, 72 * D2R); P.aB = armRel(P.th, 93 * D2R, 78 * D2R);
      void pts0;
      return P;
    }
    // a walking pose: near foot pushing off behind, far foot flat under him, arms swinging against the legs
    function walkPose(x, sy) {
      const P = { x, y: sy - 81, th: 0.08, nk: -0.02, aA: [0, 0], aB: [0, 0], lA: [0, 0, 0], lB: [0, 0, 0] };
      let ik = legIK(P.x, P.y, x - 30, sy - 11, 1); P.lA = legRel(P.th, ik.th, ik.sh, 34 * D2R);
      ik = legIK(P.x, P.y, x + 9, sy - 4, 1); P.lB = legRel(P.th, ik.th, ik.sh, 8 * D2R);
      P.aA = armRel(P.th, 68 * D2R, 40 * D2R); P.aB = armRel(P.th, 112 * D2R, 92 * D2R);
      return P;
    }
    // a running pose (mid-stance on the far foot, near leg swinging through behind, arms pumping)
    function runPose(x, sy) {
      const P = { x, y: sy - 78, th: 0.3, nk: -0.1, aA: [0, 0], aB: [0, 0], lA: [0, 0, 0], lB: [0, 0, 0] };
      P.lA = legRel(P.th, 118 * D2R, 220 * D2R, 175 * D2R);
      const ik = legIK(P.x, P.y, x + 8, sy - 4, 1); P.lB = legRel(P.th, ik.th, ik.sh, 6 * D2R);
      P.aA = armRel(P.th, 52 * D2R, -40 * D2R); P.aB = armRel(P.th, 128 * D2R, 48 * D2R);
      return P;
    }
    function defaultStart(ctx, M) {
      const s = M.preview || {};
      const sy = s.sy != null ? rv(s.sy, 'y', ctx) : ctx.rise;
      const x = s.x != null ? rv(s.x, 'x', ctx) : -60;
      if (s.pose === 'run') return runPose(x, sy);
      if (s.pose === 'walk') return walkPose(x, sy);
      if (s.pose === 'hang') return plan(MOVES.jumpGrab, { rise: ctx.rise, depth: ctx.depth }).R.slice(-1)[0].P;
      if (s.pose === 'move') return endPose(s.move, ctx);
      return standPose(x, sy);
    }
    function endPose(name, ctx) {
      const pl = plan(MOVES[name], { rise: ctx.rise, depth: ctx.depth, farRise: ctx.farRise, speed: ctx.v });
      return at(pl, pl.end).pose;
    }

    // =====================================================================================================
    //                                              MOVES
    // =====================================================================================================
    // Key fields (all optional except t):
    //   t        ms at the move's reference speed / rise (see 'ts', 'air'); key 0 is always the live start pose
    //   ph       phase name of the segment arriving at this key ('start' on key 0)
    //   pel      [x, y] pelvis; torso, head: radians (absolute, from vertical, + = toward +x)
    //   hA, hB   hand point (HA / HB) target [x, y] in the frame; 'P' = keep the previous key's, 'S' = the start pose's
    //   fA, fB   ankle (AA / AB) target [x, y, footDeg] (footDeg = absolute ankle->toe direction); 'P' / 'S' as for hands
    //   armA/B   [upperDeg, foreDeg] absolute;  jArmA/B [shoulderDeg, elbowFlexDeg] relative (used when no hA/hB)
    //   legA/B   [thighDeg, shinDeg, footDeg] absolute; jLegA/B [hipDeg, kneeFlexDeg, ankleDeg] relative
    //   sA, sB   elbow side (+1 default = anatomical), kA, kB knee side (+1 default)
    //   c        contacts at this key: { hA: 'top'|'face'|'floor'|'farFloor', fA: ..., ... }. A limb with the same
    //            contact and target in two consecutive keys is HELD there (planted); same contact, new target = a step
    //   e        { hA: 'out2', ..., limbs: 'inOut' } ease of the segment arriving here for those limbs (default: spline)
    //   lift     { fA: px } foot lift of a step segment
    //   ts       'run' = this segment's duration scales with vRef / speed
    //   air      segment is airborne: the COM follows a parabola (g = 1100) from the phase's first key to its last;
    //            the last air key may set apex (COM apex px above the higher end), or vx (horizontal speed factor of
    //            the approach speed) to derive the flight time; otherwise the authored time is kept
    //   v        [vx, vy] pelvis velocity px/s at this key (tangent override); stop: true = at rest here
    //   ev       event name fired at this key (for sound / dust / HUD): 'plant', 'takeoff', 'land', 'grab', ...
    // Move fields: band (rise / depth it is for), ref (the obstacle and speed it is authored for), vRef, trigger,
    //   start (where it may start, pelvis x in the frame), end ({ on, v: [vx, vy] }), terrain, adapt(ctx) (computes $vars)
    const SIDE_NOTE = 'all keys use the anatomical bend (+1) for both elbows and knees unless sA/sB/kA/kB say otherwise';

    // ---- shared sub-poses ----
    // the cat hang under a top edge: near-straight arms (elbows clear of the wall), hips back, knees toward the wall,
    // balls of the feet on the face, the near foot higher (T-anchored; below ~175 the low foot ends up on the floor)
    const HANG = {
      pel: [-52.4, 95.5], torso: 0.5, head: 0.1,
      hA: [4, -3], hB: [2, -3],
      fA: [-16, { r: [150, 175], v: ['F-30', 128] }, -35],
      fB: [-17, { r: [150, 175], v: ['F-4', 152] }, { r: [150, 175], v: [7, -20] }],
      c: { hA: 'top', hB: 'top', fA: 'face', fB: 'face' },
    };
    // standing at a 52..155 obstacle with both hands on its top (feet far enough back that the knees clear the face)
    const BRACE_KEY = {
      pel: [{ r: [52, 80], v: ['N-44', 'N-38'] }, { r: [52, 80, 100, 130, 155], v: ['F-70', 'F-80', 'F-82', 'F-82', 'F-83'] }],
      torso: { r: [52, 80, 100, 130, 155], v: [0.98, 0.62, 0.36, 0.12, 0.0] },
      head: { r: [52, 80, 100, 130, 155], v: [0.6, 0.36, 0.16, -0.06, -0.16] },
      hA: [{ r: [52, 100, 130, 155], v: [14, 16, 18, 12] }, 'T-3'], hB: [{ r: [52, 100, 130, 155], v: [10, 12, 14, 8] }, 'T-3'],
      fA: [{ r: [52, 80], v: ['N-34', 'N-31'] }, 'F-4', 7], fB: [{ r: [52, 80], v: ['N-46', 'N-42'] }, 'F-4', 7],
      c: { hA: 'top', hB: 'top', fA: 'floor', fB: 'floor' },
    };
    // the last part of every climb onto a top: weight onto the far foot (planted on the top at x ~5), hands push off,
    // the near leg folds up behind with its knee at the edge, then drives forward over the top and steps down beside
    const STAND_UP = (t0, bx) => [
      // (motion pass: the hips rise first with the near knee coming up the face, so it goes over the top edge, not
      // through the corner)
      { t: t0 - 70, ph: 'drive', pel: [bx - 14, -46], torso: 0.95, head: 0.55, fB: 'P', c: { fB: 'top' },
        armA: [52, 22], armB: [64, 36], legA: [95, 150, 110] },
      { t: t0, ph: 'drive', pel: [bx + 1, -56], torso: 0.46, head: 0.28, fB: 'P', c: { fB: 'top' },
        armA: [20, -16], armB: [36, 0], legA: [32, 156, 104] },
      { t: t0 + 120, ph: 'swing', pel: [bx + 8, -70], torso: 0.2, head: 0.1, fB: 'P', c: { fB: 'top' },
        armA: [60, 30], armB: [76, 46], legA: [26, 150, 54] },
      { t: t0 + 280, ph: 'stand', pel: [bx + 15, -83], torso: 0.04, head: 0.02, stop: true, fB: 'P',
        fA: [bx + 27, -4, 7], c: { fA: 'top', fB: 'top' }, armA: [86, 72], armB: [93, 78], ev: 'stand' },
    ];

    const MOVES = {};

    // ------------------------------------------------------------------ stepUp
    MOVES.stepUp = {
      name: 'stepUp', title: 'STEP UP',
      band: { rise: [18, 52] }, ref: { rise: 40, depth: 160, speed: 200 }, vRef: 200, tsClamp: [0.55, 1.6], kS: [0.4, 1.6],
      trigger: 'automatic: walking/running into an obstacle with rise 18..52. Start it as the near (A) foot leaves the floor ' +
        '(toe-off) with the pelvis 60..95 px before the face (swapLegs when the far foot is the one swinging).',
      start: { x: [-95, -60] }, end: { on: 'top', v: [200, 0], vScale: true },
      preview: { pose: 'walk', x: -78 },
      keys: [
        { t: 0, ph: 'start' },
        // swing foot rises high (hip and knee flex) so the toe passes 6 px over the corner; the stance heel peels
        { t: 150, ph: 'lift', ts: 'run', pel: ['N-48', 'F-80'], torso: 0.12, head: 0.06,
          fA: [-20, { r: [18, 52], v: [-10, -15] }, 30], fB: { toe: 'S', ang: 25 }, c: { fB: 'floor' },
          armA: [92, 66], armB: [88, 56] },
        // lead foot lands flat on the top; the trailing foot is on its toes, still pushing
        { t: 290, ph: 'plant', ts: 'run', pel: ['N-20', 'F-82'], torso: 0.14, head: 0.06,
          fA: [10, -4, 7], fB: { toe: 'S', ang: 48 }, c: { fA: 'top', fB: 'floor' }, armA: [108, 84], armB: [70, 36], ev: 'step' },
        // drive up over the lead foot; the trailing foot leaves the floor and folds up to pass the edge
        { t: 460, ph: 'drive', ts: 'run', pel: [14, { r: [18, 52], v: ['T-80', 'T-74'] }], torso: 0.1, head: 0.04,
          fA: 'P', c: { fA: 'top' }, fB: [-4, -16, 30], armA: [86, 60], armB: [96, 70] },
        // trailing foot lands a stride ahead: back to walking on the top
        { t: 620, ph: 'land', ts: 'run', pel: [46, 'T-81'], torso: 0.08, head: 0.04,
          fA: 'P', fB: [74, -4, 7], c: { fA: 'top', fB: 'top' }, armA: [70, 40], armB: [110, 90], ev: 'step' },
      ],
    };

    // ------------------------------------------------------------------ stepDown (terrain 'edge')
    MOVES.stepDown = {
      name: 'stepDown', title: 'STEP DOWN', terrain: 'edge',
      band: { rise: [18, 52] }, ref: { rise: 40, depth: 0, speed: 200 }, vRef: 200, tsClamp: [0.55, 1.6], kS: [0.4, 1.6],
      trigger: 'automatic: walking off an edge with a drop of 18..52. Frame: origin = the edge he steps off (platform x <= 0, ' +
        'its top y = 0; lower floor y = +rise). Start at toe-off of the near foot with the far (stance) foot\'s toe at the edge ' +
        '(pelvis ~20..40 px before the edge).',
      start: { x: [-40, -20] }, end: { on: 'floor', v: [200, 0], vScale: true },
      preview: { pose: 'walk', x: -30, sy: 0 },
      keys: [
        { t: 0, ph: 'start' },
        // lead leg swings out past the edge and reaches down, toes pointed; the stance leg starts to give
        { t: 170, ph: 'reach', ts: 'run', pel: [-4, -74], torso: 0.08, head: 0.16,
          fA: [16, { r: [18, 52], v: [-8, 14] }, 50], fB: 'S', c: { fB: 'top' }, armA: [98, 74], armB: [78, 44] },
        // ball of the lead foot touches the lower floor; stance knee bent, its heel peeling
        { t: 300, ph: 'touch', ts: 'run', pel: [-6, 'F-95'], torso: 0.1, head: 0.18,
          fA: { toe: [18, 'F-2'], ang: 45 }, fB: { toe: 'S', ang: 45 }, c: { fA: 'floor', fB: 'top' },
          armA: [90, 64], armB: [84, 52], ev: 'step' },
        // heel down, weight onto the lower foot, a little give; the trailing foot leaves the edge folded
        { t: 400, ph: 'absorb', ts: 'run', pel: [12, 'F-80'], torso: 0.1, head: 0.1,
          fA: { toe: 'P', ang: 10 }, c: { fA: 'floor' }, fB: [8, { r: [18, 52], v: ['F-26', 'F-18'] }, 60], armA: [80, 52], armB: [100, 80] },
        { t: 620, ph: 'step', ts: 'run', pel: [52, 'F-81'], torso: 0.08, head: 0.04,
          fA: 'P', fB: [78, 'F-4', 7], c: { fA: 'floor', fB: 'floor' }, armA: [112, 90], armB: [68, 40], ev: 'step' },
      ],
    };

    // ------------------------------------------------------------------ brace (stop at a 52..155 obstacle, hands on top)
    MOVES.brace = {
      name: 'brace', title: '', band: { rise: [52, 155] }, ref: { rise: 110, depth: 120, speed: 160 }, vRef: 160,
      trigger: 'walking into an obstacle of rise 52..155 (not running fast enough for a kong): he stops at it and puts his ' +
        'hands on the top. Start with the pelvis 60..100 px before the face. Ends in a hold; stick UP from the middle = mantle.',
      start: { x: [-100, -60] }, end: { on: 'floor', v: [0, 0], hold: true },
      preview: { pose: 'walk', x: -84 },
      keys: [
        { t: 0, ph: 'start' },
        // last step: the near foot plants at its spot, he brakes, arms come up toward the top
        { t: 280, ph: 'stop', ts: 'run', pel: ['N-44', 'F-80'], torso: 0.04, head: 0.04,
          fA: [{ r: [52, 80], v: ['N-34', 'N-31'] }, 'F-4', 7], fB: 'P', c: { fA: 'floor', fB: 'floor' },
          armA: [30, -16], armB: [40, -6] },
        // the far foot steps up beside it and both hands land on the top
        Object.assign({ t: 520, ph: 'hands', stop: true, ev: 'hands', e: { hA: 'out2', hB: 'out2' } }, BRACE_KEY),
      ],
    };

    // ------------------------------------------------------------------ mantleLow (52..100)
    MOVES.mantleLow = {
      name: 'mantleLow', title: 'MANTLE', band: { rise: [52, 100] }, ref: { rise: 80, depth: 120, speed: 0 },
      trigger: 'stick UP from the middle at an obstacle of rise 52..100 (braced, or walking into it within ~50 px).',
      start: { x: [-60, -30] }, end: { on: 'top', v: [0, 0] },
      preview: { pose: 'move', move: 'brace' },
      keys: [
        { t: 0, ph: 'start' },
        Object.assign({ t: 120, ph: 'set' }, BRACE_KEY),
        // dip: knees load, hips sink back, chest over the hands, heels up
        { t: 270, ph: 'dip', pel: [{ r: [52, 80], v: ['N-47', 'N-41'] }, { r: [52, 80, 100], v: ['F-60', 'F-68', 'F-72'] }],
          torso: { r: [52, 80, 100], v: [1.06, 0.72, 0.46] }, head: { r: [52, 80, 100], v: [0.66, 0.44, 0.24] },
          hA: 'P', hB: 'P', fA: { toe: 'P', ang: 22 }, fB: { toe: 'P', ang: 22 },
          c: { hA: 'top', hB: 'top', fA: 'floor', fB: 'floor' } },
        // pop: legs explode (toes last), arms press, hips shoot up to the top's level
        { t: 380, ph: 'pop', pel: [{ r: [52, 80], v: ['N-42', 'N-38'] }, { r: [52, 80, 100], v: ['T-20', 'T-4', 'T+6'] }],
          torso: { r: [52, 80, 100], v: [1.0, 0.84, 0.7] }, head: { r: [52, 80, 100], v: [0.6, 0.5, 0.4] },
          hA: 'P', hB: 'P', fA: { toe: 'P', ang: 66 }, fB: { toe: 'P', ang: 66 },
          c: { hA: 'top', hB: 'top', fA: 'floor', fB: 'floor' }, ev: 'pop' },
        // tuck: hips high and back, shoulders far over the hands; the far knee comes up the face to the corner
        { t: 470, ph: 'tuck', pel: ['N-34', { r: [52, 80, 100], v: ['T-34', 'T-30', 'T-28'] }], torso: 1.15, head: 0.75,
          hA: 'P', hB: 'P', legB: [45, 150, 100], legA: [94, 130, 100], c: { hA: 'top', hB: 'top' } },
        // far foot lands on the top beside the hands; shoulders ahead of the hands, arms locked
        { t: 560, ph: 'foot', pel: ['N-18', { r: [52, 80, 100], v: ['T-30', 'T-26', 'T-25'] }], torso: 0.98, head: 0.6,
          hA: 'P', hB: 'P', fB: [5, -4, 7], legA: [80, 150, 110],
          c: { hA: 'top', hB: 'top', fB: 'top' }, e: { fB: 'out2' }, ev: 'foot' },
        ...STAND_UP(740, 5),
      ],
    };

    // ------------------------------------------------------------------ mantleHigh (100..155)
    MOVES.mantleHigh = {
      name: 'mantleHigh', title: 'MANTLE', band: { rise: [100, 155] }, ref: { rise: 130, depth: 120, speed: 0 },
      trigger: 'stick UP from the middle at an obstacle of rise 100..155 (braced, or walking into it within ~50 px).',
      start: { x: [-60, -30] }, end: { on: 'top', v: [0, 0] },
      preview: { pose: 'move', move: 'brace' },
      keys: [
        { t: 0, ph: 'start' },
        Object.assign({ t: 120, ph: 'set' }, BRACE_KEY),
        // dip: knees bend, arms lengthen, eyes on the top
        { t: 280, ph: 'dip', pel: ['N-40', 'F-68'], torso: { r: [100, 130, 155], v: [0.42, 0.2, 0.06] },
          head: { r: [100, 130, 155], v: [0.2, -0.04, -0.14] }, hA: 'P', hB: 'P', fA: { toe: 'P', ang: 22 }, fB: { toe: 'P', ang: 22 },
          c: { hA: 'top', hB: 'top', fA: 'floor', fB: 'floor' } },
        // jump + pull: feet leave the floor, the chest comes up past the hands, elbows go down then back (the transition)
        { t: 440, ph: 'pull', pel: ['N-34', { r: [100, 130, 155], v: ['T+4', 'T+18', 'T+26'] }], torso: 0.34, head: 0.12,
          hA: 'P', hB: 'P', legA: [95, 140, 105], legB: [90, 145, 108], c: { hA: 'top', hB: 'top' }, ev: 'pull' },
        // press + tuck: arms lock out, shoulders far over the top, hips high and back; the far knee comes up the face
        { t: 590, ph: 'tuck', pel: ['N-34', -30], torso: 1.15, head: 0.72, hA: 'P', hB: 'P',
          legB: [45, 150, 100], legA: [86, 148, 110], c: { hA: 'top', hB: 'top' } },
        { t: 700, ph: 'foot', pel: ['N-15', -24], torso: 1.0, head: 0.62, hA: 'P', hB: 'P', fB: [6, -4, 7],
          legA: [80, 150, 110], c: { hA: 'top', hB: 'top', fB: 'top' }, e: { fB: 'out2' }, ev: 'foot' },
        ...STAND_UP(900, 6),
      ],
    };

    // ------------------------------------------------------------------ kong (monkey) vault
    function kongAdapt(ctx) {
      // hands go on the near half of the top (the landing slides with his speed, so the far edge is always cleared)
      ctx.vars.plant = clamp(ctx.depth * 0.4, 12, 40);
      ctx.vars.plantB = ctx.vars.plant - 4;
    }
    // (motion pass: momentum kept through the whole vault - the hips travel at about his run speed from the gather to the
    // landing, rising smoothly through the hand plant to the release instead of dropping onto the box; hands on it for
    // ~80 ms; a short flight with the legs opening early for the landing)
    const KONG_IN = [
      { t: 0, ph: 'start' },
      // gather: a long last step into a two-foot take-off, hips low and forward, arms drawn back
      { t: 105, ph: 'gather', ts: 'run', pel: ['N-150', 'F-72'], torso: 0.88, head: 0.5,
        fA: ['N-145', 'F-4', 8], fB: ['N-157', 'F-4', 8], c: { fA: 'floor', fB: 'floor' },
        armA: [140, 98], armB: [150, 108], ev: 'plantFeet' },
      // take-off: legs drive, toes push last, arms swing through, the body pitches into the dive
      { t: 185, ph: 'takeoff', pel: ['N-119', 'F-88'], torso: 1.12, head: 0.72,
        fA: { toe: 'P', ang: 62 }, fB: { toe: 'P', ang: 62 }, c: { fA: 'floor', fB: 'floor' },
        armA: [36, 8], armB: [44, 14], ev: 'takeoff' },
      // dive: long and flat, the legs trailing, arms reaching for the top
      { t: 250, ph: 'dive', air: true, pel: ['N-88', 'F-122'], torso: 1.5, head: 1.06,
        legA: [146, 192, 158], legB: [152, 188, 154], armA: [10, 2], armB: [16, 8] },
      // hands slap down a hand-width apart: body flat, hips a little above the shoulders, legs trailing
      { t: 310, ph: 'dive', air: true, vx: 1.0, pel: ['$plant-64', -46], torso: 1.7, head: 1.22,
        hA: ['$plant', -3], hB: ['$plantB', -3], c: { hA: 'top', hB: 'top' },
        legA: [160, 212, 174], legB: [166, 206, 168], ev: 'plant' },
      // block: the shoulders pass over the hands, the arms push, the knees snap to the chest between the arms (the hips
      // still rising and moving on)
      { t: 390, ph: 'block', pel: ['$plant-38', -52], torso: 1.5, head: 0.95, hA: 'P', hB: 'P',
        jLegA: [42, 138, -84], jLegB: [46, 136, -86], c: { hA: 'top', hB: 'top' } },
    ];
    MOVES.kong = {
      name: 'kong', title: 'KONG VAULT', band: { rise: [60, 115], depth: [16, 140] }, ref: { rise: 90, depth: 100, speed: 400 },
      vRef: 400, vMin: 240, tsClamp: [0.8, 1.35], kS: [0.6, 1.15], w0: 4,
      trigger: 'automatic: running (|vx| >= 0.6 VMAX) at an obstacle of rise 60..115 and depth <= 140. Start the move ' +
        'when the pelvis is 150 + 0.11 * speed px before the face (~194 px at 400 px/s): the last step is part of the move.',
      start: { x: [-215, -165] }, end: { on: 'farFloor', v: [375, 0], vScale: true },
      preview: { pose: 'run', x: -194 },
      adapt: kongAdapt,
      keys: [
        ...KONG_IN,
        // release: the push sends him on, chest coming up, the hips swing through between the arms, heels under the seat
        { t: 440, ph: 'flight', air: true, pel: ['$plant-4', -58], torso: 1.15, head: 0.7,
          jLegA: [38, 140, -96], jLegB: [42, 138, -96], armA: [36, 0], armB: [50, 10], ev: 'release' },
        // over the far edge still tucked, then the legs open at once: the lead leg reaches down for the floor, the trail
        // heel stays under him
        { t: 490, ph: 'flight', air: true, pel: ['R-8', -55], torso: 0.86, head: 0.5,
          jLegA: [38, 140, -90], jLegB: [42, 138, -92], armA: [48, -4], armB: [80, 34] },
        { t: 535, ph: 'flight', air: true, pel: ['R+14', -40], torso: 0.52, head: 0.3,
          legA: [54, 98, 26], legB: [62, 186, 132], armA: [58, 2], armB: [106, 70] },
        { t: 580, ph: 'flight', air: true, apex: 8, slide: [-4, 150], vx: 0.95, pel: ['R+32', 'G-86'], torso: 0.44, head: 0.26,
          fA: ['R+50', 'G-4', 7], legB: [88, 200, 156], c: { fA: 'farFloor' }, armA: [68, 16], armB: [118, 92], ev: 'land' },
        // absorb on the lead leg and run out: the trail leg swings through
        { t: 660, ph: 'land', pel: ['R+60', 'G-77'], torso: 0.38, head: 0.22, fA: 'P',
          c: { fA: 'farFloor' }, legB: [62, 140, 60], armA: [116, 52], armB: [54, -30] },
        { t: 750, ph: 'run', pel: ['R+94', 'G-80'], torso: 0.3, head: 0.16, legA: [90, 204, 146],
          fB: ['R+104', 'G-4', 7], c: { fB: 'farFloor' }, armA: [52, -40], armB: [128, 48] },
      ],
    };

    // ------------------------------------------------------------------ kongUp (deep box: land on top and keep running)
    MOVES.kongUp = {
      name: 'kongUp', title: 'KONG UP', band: { rise: [60, 115], depth: [140, 1e5] }, ref: { rise: 90, depth: 240, speed: 400 },
      vRef: 400, vMin: 240, tsClamp: [0.8, 1.35], kS: [0.6, 1.15], w0: 4,
      trigger: 'automatic: running (|vx| >= 0.6 VMAX) at an obstacle of rise 60..115 deeper than 140. Start like the kong.',
      start: { x: [-215, -165] }, end: { on: 'top', v: [360, 0], vScale: true },
      preview: { pose: 'run', x: -194 },
      adapt(ctx) { ctx.vars.plant = 14; ctx.vars.plantB = 10; },
      keys: [
        ...KONG_IN,
        // short hop forward onto the top: feet come through between the hands and reach for the surface
        { t: 450, ph: 'hop', air: true, pel: ['$plant+8', -60], torso: 0.7, head: 0.4,
          jLegA: [56, 124, -66], jLegB: [60, 120, -68], armA: [24, -16], armB: [42, -4], ev: 'release' },
        { t: 520, ph: 'hop', air: true, apex: 4, slide: [-4, 80], vx: 0.92, pel: ['$plant+42', -56], torso: 0.52, head: 0.3,
          fA: ['$plant+58', -4, 7], legB: [104, 210, 166], c: { fA: 'top' }, armA: [60, 10], armB: [104, 72], ev: 'land' },
        { t: 600, ph: 'land', pel: ['$plant+72', -73], torso: 0.4, head: 0.22, fA: 'P',
          c: { fA: 'top' }, legB: [60, 140, 60], armA: [116, 52], armB: [54, -30] },
        { t: 690, ph: 'run', pel: ['$plant+106', -79], torso: 0.3, head: 0.16, legA: [90, 204, 146],
          fB: ['$plant+116', -4, 6], c: { fB: 'top' }, armA: [52, -40], armB: [128, 48] },
      ],
    };

    // ------------------------------------------------------------------ jumpGrab -> hang
    MOVES.jumpGrab = {
      name: 'jumpGrab', title: 'JUMP + GRAB', band: { rise: [155, 290] }, ref: { rise: 240, depth: 200, speed: 0 },
      vRef: 120, kS: [0, 1.5],
      trigger: 'jump flick standing or walking (|vx| < ~150) with the pelvis within ~110 px of the face of a 155..290 ' +
        'obstacle, when his hands can get within ~25 px of the top (reach ~195 standing + the jump rise). Ends in the hang.',
      start: { x: [-110, -20] }, end: { on: 'hang', v: [0, 0], hold: true },
      preview: { pose: 'stand', x: -58 },
      keys: [
        { t: 0, ph: 'start' },
        // counter-movement: dip, arms swing back, eyes up on the edge
        { t: 130, ph: 'load', pel: ['S+10', 'F-62'], torso: 0.36, head: 0.0, fA: 'P', fB: 'P',
          c: { fA: 'floor', fB: 'floor' }, armA: [130, 96], armB: [124, 90] },
        // push: legs and arms drive together, toes last
        { t: 230, ph: 'push', pel: ['S+20', 'F-90'], torso: 0.12, head: -0.08,
          fA: { toe: 'P', ang: 60 }, fB: { toe: 'P', ang: 60 }, c: { fA: 'floor', fB: 'floor' },
          armA: [-50, -66], armB: [-44, -60], ev: 'takeoff' },
        // flight: long body, hands come up over the edge first
        { t: 330, ph: 'fly', air: true, pel: ['N-30', 'T+112'], torso: 0.1, head: -0.06,
          hA: [-1, -14], hB: [-4, -12], legA: [86, 96, 60], legB: [94, 104, 66] },
        // grab while still rising: hands hook the edge, arms long, shoulders well back from the wall
        { t: 420, ph: 'fly', air: true, apex: 1, rising: true, pel: ['N-40.5', 'T+100.5'], torso: 0.3, head: 0.02,
          hA: [4, -3], hB: [2, -3], c: { hA: 'top', hB: 'top' }, legA: [80, 98, 56], legB: [90, 104, 64], ev: 'grab' },
        // the body swings under the hands: hips go back, legs hang
        { t: 540, ph: 'swing', pel: [-49, 97], torso: 0.45, head: 0.06, hA: 'P', hB: 'P',
          legA: [70, 102, 52], legB: [80, 106, 58], c: { hA: 'top', hB: 'top' } },
        // catch: knees come up and the balls of the feet find the wall (cat hang)
        Object.assign({ t: 700, ph: 'catch', stop: true, ev: 'feetOnWall', e: { fA: 'out2', fB: 'out2' } }, HANG),
      ],
    };

    // ------------------------------------------------------------------ catLeap (running arm jump to a wall) -> hang
    MOVES.catLeap = {
      name: 'catLeap', title: 'CAT LEAP', band: { rise: [155, 290] }, ref: { rise: 220, depth: 200, speed: 380 },
      vRef: 380, vMin: 200, kS: [0.5, 1.2],
      trigger: 'running jump flick with the pelvis 100..330 px from the face of a 155..290 obstacle, when the flight can bring ' +
        'his hands within ~25 px of the top as he reaches the wall. Ends in the hang.',
      start: { x: [-330, -100] }, end: { on: 'hang', v: [0, 0], hold: true },
      preview: { pose: 'run', x: -220 },
      // (motion pass: a committed launch leaning into it, a quicker flatter arc with both knees coming up, the feet find
      // the wall a moment before the hands catch the edge, then a firm absorb that sinks a little past the hang and settles)
      keys: [
        { t: 0, ph: 'start' },
        // one-foot take-off: far foot pushes off its toes leaning in, near knee drives up, arms swing forward
        { t: 100, ph: 'takeoff', ts: 'run', pel: ['S+50', 'F-80'], torso: 0.45, head: 0.18,
          fB: { toe: 'P', ang: 46 }, c: { fB: 'floor' }, legA: [-4, 84, 44], armA: [-6, -28], armB: [4, -18], ev: 'takeoff' },
        // flight: both knees come up toward the wall, the arms reach up for the edge
        { t: 240, ph: 'fly', air: true, pel: ['N-92', 'T+78'], torso: 0.3, head: 0.08,
          legA: [-18, 76, 36], legB: [24, 104, 56], armA: [-46, -58], armB: [-40, -52] },
        // the balls of the feet land on the wall first (knees bent deep), the hands still coming over the top
        { t: 330, ph: 'fly', air: true, vx: 1.12, v: [110, 10], pel: [-46, 92], torso: 0.2, head: 0.04,
          fA: [-16, { r: [150, 175], v: ['F-30', 128] }, -35],
          fB: [-17, { r: [150, 175], v: ['F-4', 152] }, { r: [150, 175], v: [7, -20] }],
          c: { fA: 'face', fB: 'face' }, armA: [-62, -70], armB: [-58, -66], ev: 'wallContact' },
        // ...then the hands hook the edge
        { t: 372, ph: 'catch', pel: [-47, 94], torso: 0.32, head: 0.06, hA: [4, -3], hB: [2, -3], fA: 'P', fB: 'P',
          c: { hA: 'top', hB: 'top', fA: 'face', fB: 'face' }, e: { hA: 'out2', hB: 'out2' }, ev: 'grab' },
        // absorb: knees and arms give, the hips sink a little past the hang, then settle into it
        { t: 450, ph: 'settle', pel: [-49, 98.5], torso: 0.6, head: 0.14, hA: 'P', hB: 'P', fA: 'P', fB: 'P',
          c: { hA: 'top', hB: 'top', fA: 'face', fB: 'face' } },
        Object.assign({ t: 600, ph: 'settle', stop: true }, HANG),
      ],
    };

    // ------------------------------------------------------------------ hang (hold) - sampled by hangPose()
    MOVES.hang = {
      name: 'hang', title: '', band: { rise: [155, 290] }, ref: { rise: 240, depth: 200 },
      trigger: 'the end of jumpGrab / catLeap / wallRun. Hold: hangPose(t). LEFT stick UP from the middle = climbUp, DOWN = drop.',
      end: { on: 'hang', v: [0, 0], hold: true }, preview: { pose: 'hang' },
      keys: [{ t: 0, ph: 'start' }, Object.assign({ t: 400, ph: 'hang', stop: true }, HANG)],
    };

    // ------------------------------------------------------------------ climbUp (from the hang)
    MOVES.climbUp = {
      name: 'climbUp', title: 'CLIMB UP', band: { rise: [155, 330] }, ref: { rise: 240, depth: 200, speed: 0 },
      trigger: 'hanging: LEFT stick UP from the middle.',
      start: { x: [-60, -40] }, end: { on: 'top', v: [0, 0] },
      preview: { pose: 'hang' },
      keys: [
        { t: 0, ph: 'start' },
        // load: knees compress against the wall, hips come in
        { t: 150, ph: 'load', pel: [-48, 96], torso: 0.44, head: 0.06, hA: 'P', hB: 'P', fA: 'P', fB: 'P',
          c: { hA: 'top', hB: 'top', fA: 'face', fB: 'face' } },
        // kick + pull: upper foot drives into the wall, lats fire (elbows down the wall), the lower leg kicks back
        { t: 330, ph: 'pull', pel: [-49.5, 67.5], torso: 0.3, head: 0.0, hA: 'P', hB: 'P', fA: 'P',
          legB: [100, 160, 120], c: { hA: 'top', hB: 'top', fA: 'face' }, ev: 'kick' },
        // chest to the edge: elbows tucked at the ribs (the transition); the lower leg circles forward and up
        { t: 460, ph: 'pull', pel: [-40.7, 42], torso: 0.38, head: 0.14, hA: 'P', hB: 'P',
          legA: [88, 132, 100], legB: [70, 150, 100], c: { hA: 'top', hB: 'top' } },
        // over: the chest goes over the edge and the arms press to lock-out; hips high and back, far knee up the face
        { t: 640, ph: 'press', pel: [-34, -30], torso: 1.15, head: 0.7, hA: 'P', hB: 'P',
          legA: [86, 148, 110], legB: [45, 150, 100], c: { hA: 'top', hB: 'top' }, ev: 'press' },
        // far foot on the top beside the hands
        { t: 760, ph: 'foot', pel: [-18, -20], torso: 1.0, head: 0.62, hA: 'P', hB: 'P', fB: [6, -4, 7],
          legA: [80, 150, 110], c: { hA: 'top', hB: 'top', fB: 'top' }, e: { fB: 'out2' }, ev: 'foot' },
        ...STAND_UP(960, 6),
      ],
    };

    // ------------------------------------------------------------------ drop (from the hang)
    MOVES.drop = {
      name: 'drop', title: 'DROP', band: { rise: [155, 330] }, ref: { rise: 240, depth: 200, speed: 0 },
      trigger: 'hanging: LEFT stick DOWN (y <= -0.5). He lowers to straight arms, lets go and lands facing the wall.',
      start: { x: [-60, -40] }, end: { on: 'floor', v: [0, 0] },
      preview: { pose: 'hang' },
      keys: [
        { t: 0, ph: 'start' },
        // lower: feet peel off the wall, legs reach down, the body swings in under the hands on long arms
        { t: 120, ph: 'lower', pel: [-40, 101], torso: 0.32, head: 0.1, hA: 'P', hB: 'P',
          legA: [76, 104, 60], legB: [86, 104, 66], c: { hA: 'top', hB: 'top' } },
        { t: 230, ph: 'lower', pel: [-28, 106], torso: 0.18, head: 0.1, hA: 'P', hB: 'P',
          legA: [86, 94, 72], legB: [96, 100, 78], c: { hA: 'top', hB: 'top' } },
        // let go: a light push off the edge, eyes down on the landing
        { t: 300, ph: 'release', v: [-90, 0], pel: [-32, 110], torso: 0.06, head: 0.3, legA: [86, 96, 74], legB: [94, 100, 78],
          armA: [-80, -86], armB: [-74, -82], ev: 'release' },
        // fall: drifting back off the wall, arms come down to the front, legs ready on the balls of the feet
        { t: 420, ph: 'fall', air: true, pel: [-46, 'F-110'], torso: 0.1, head: 0.34,
          legA: [80, 98, 56], legB: [88, 104, 60], armA: [-40, -60], armB: [-20, -40] },
        { t: 520, ph: 'fall', air: true, apex: 0, pel: [-58, 'F-80'], torso: 0.2, head: 0.34,
          fA: [-50, 'F-4', 7], fB: [-62, 'F-4', 7], c: { fA: 'floor', fB: 'floor' }, armA: [60, 20], armB: [70, 34], ev: 'land' },
        // absorb: deep knees, chest over the knees, arms forward-down (precision landing); deeper after a longer fall
        { t: 650, ph: 'absorb', pel: [-62, { r: [155, 240, 330], v: ['F-70', 'F-54', 'F-46'] }], torso: 0.55, head: 0.4,
          fA: 'P', fB: 'P', c: { fA: 'floor', fB: 'floor' }, armA: [80, 50], armB: [86, 60] },
        { t: 1000, ph: 'stand', pel: [-56, 'F-83'], torso: 0.04, head: 0.02, stop: true,
          fA: 'P', fB: 'P', c: { fA: 'floor', fB: 'floor' }, armA: [86, 72], armB: [93, 78] },
      ],
    };

    // ------------------------------------------------------------------ precision onto a thin wall
    MOVES.precision = {
      name: 'precision', title: 'PRECISION', band: { rise: [70, 150], depth: [8, 24] }, ref: { rise: 100, depth: 16, speed: 0 },
      vRef: 200, kS: [0, 1.4],
      trigger: 'jump flick with the pelvis within ~130 px of a THIN wall (depth <= 24, rise 70..150) and no sideways push. ' +
        'Lands with the balls of both feet on the top, then hold balance (balancePose).',
      start: { x: [-130, -40] }, end: { on: 'top', v: [0, 0], hold: true },
      preview: { pose: 'stand', x: -100 },
      adapt(ctx) { ctx.vars.toe = clamp(ctx.depth * 0.5 + 3, 5, ctx.depth - 2); },
      keys: [
        { t: 0, ph: 'start' },
        // load: hips back and down, arms swing back hard, eyes on the target
        { t: 160, ph: 'load', pel: ['S+4', 'F-58'], torso: 0.56, head: 0.3, fA: 'P', fB: 'P',
          c: { fA: 'floor', fB: 'floor' }, armA: [134, 102], armB: [128, 96] },
        // push: arms swing through to the front, hips extend, toes last
        { t: 260, ph: 'push', pel: ['S+16', 'F-90'], torso: 0.28, head: 0.16,
          fA: { toe: 'P', ang: 62 }, fB: { toe: 'P', ang: 62 }, c: { fA: 'floor', fB: 'floor' },
          armA: [-20, -40], armB: [-14, -34], ev: 'takeoff' },
        // flight: knees come up so the feet clear the edge, arms forward for the stick
        { t: 420, ph: 'fly', air: true, pel: ['N-40', -72], torso: 0.32, head: 0.24,
          jLegA: [60, 128, -76], jLegB: [64, 124, -78], armA: [-14, -30], armB: [-6, -22] },
        // land: balls of both feet on the top, heels hanging off, knees and hips fold, arms forward (counterweight)
        { t: 560, ph: 'fly', air: true, apex: 5, pel: ['N-10', -58], torso: 0.58, head: 0.36,
          fA: { toe: ['$toe', -2], ang: -10 }, fB: { toe: ['$toe-2', -2], ang: -10 }, c: { fA: 'top', fB: 'top' },
          armA: [-4, -18], armB: [4, -10], ev: 'land' },
        { t: 680, ph: 'absorb', pel: ['N-12', -50], torso: 0.7, head: 0.42, fA: 'P', fB: 'P',
          c: { fA: 'top', fB: 'top' }, armA: [6, -10], armB: [14, -2] },
        // stick it: rise to a balanced crouch, near arm forward, far arm back (balance)
        { t: 980, ph: 'balance', pel: ['N-7', -70], torso: 0.3, head: 0.12, stop: true, fA: 'P', fB: 'P',
          c: { fA: 'top', fB: 'top' }, armA: [-6, -26], armB: [176, 156], ev: 'stuck' },
      ],
    };

    // ------------------------------------------------------------------ vaultOver (speed vault over a thin wall)
    MOVES.vaultOver = {
      name: 'vaultOver', title: 'SPEED VAULT', band: { rise: [70, 150], depth: [8, 24] }, ref: { rise: 100, depth: 16, speed: 120 },
      vRef: 200, kS: [0, 1.5],
      trigger: 'jump flick + sideways push toward the wall (read().jump.side) within ~130 px of a THIN wall. The knees tuck ' +
        'past the top, the legs shoot out over it while the near hand plants behind the hips and pushes; lands on the far side.',
      start: { x: [-130, -40] }, end: { on: 'farFloor', v: [230, 0] },
      preview: { pose: 'walk', x: -96 },
      adapt(ctx) { ctx.vars.hand = clamp(ctx.depth * 0.5, 4, ctx.depth - 3); },
      // (motion pass: a speed vault that flows - the knees come up and through, the hips pass low over the wall still
      // moving on while the near hand plants and pushes, the legs together reach out over the far side and down for the
      // landing; no pause sitting over the wall)
      keys: [
        { t: 0, ph: 'start' },
        { t: 130, ph: 'load', pel: ['S+12', 'F-66'], torso: 0.46, head: 0.22, fA: 'P', fB: 'P',
          c: { fA: 'floor', fB: 'floor' }, armA: [130, 96], armB: [124, 92] },
        // take-off: legs drive, near arm swings forward toward the top, the body starts to lean back
        { t: 225, ph: 'takeoff', pel: ['S+30', 'F-92'], torso: 0.12, head: 0.1,
          fA: { toe: 'P', ang: 62 }, fB: { toe: 'P', ang: 62 }, c: { fA: 'floor', fB: 'floor' },
          armA: [0, -20], armB: [-14, -28], ev: 'takeoff' },
        // knees up tight while the feet pass the top, the near hand reaching for it
        { t: 330, ph: 'tuck', air: true, pel: ['N-30', -24], torso: 0.04, head: 0.04,
          jLegA: [48, 136, -60], jLegB: [52, 132, -62], armA: [44, 26], armB: [12, -10] },
        // over: the hips pass over the wall moving on, the legs open out over the far side, he leans back
        { t: 405, ph: 'over', air: true, pel: ['R+2', -24], torso: -0.56, head: -0.16,
          legA: [-10, -4, -40], legB: [-2, 4, -34], armA: [70, 46], armB: [26, 4] },
        // the near hand plants behind the hips, the legs reaching down past the far side
        { t: 450, ph: 'over', air: true, apex: 12, pel: ['R+8', -6], torso: -0.62, head: -0.16,
          hA: ['$hand', -3], c: { hA: 'top' }, legA: [6, 16, -26], legB: [12, 22, -20], armB: [34, 12], ev: 'plant' },
        // push off the top: the hand drives, the torso comes up, the legs reach down for the landing
        { t: 515, ph: 'push', pel: ['R+24', 2], torso: -0.1, head: 0.04, hA: 'P',
          legA: [48, 64, 4], legB: [58, 78, 14], c: { hA: 'top' }, armB: [42, 16] },
        { t: 590, ph: 'drop', air: true, pel: ['R+50', 'G-88'], torso: 0.14, head: 0.12,
          legA: [62, 104, 36], legB: [74, 118, 46], armA: [60, 10], armB: [36, 0], ev: 'release' },
        { t: 670, ph: 'drop', air: true, apex: 0, pel: ['R+62', 'G-80'], torso: 0.22, head: 0.16,
          fA: ['R+74', 'G-4', 10], fB: ['R+60', 'G-4', 10], c: { fA: 'farFloor', fB: 'farFloor' },
          armA: [50, 0], armB: [30, -10], ev: 'land' },
        { t: 760, ph: 'land', pel: ['R+74', 'G-70'], torso: 0.36, head: 0.24, fA: 'P', fB: 'P',
          c: { fA: 'farFloor', fB: 'farFloor' }, armA: [40, -6], armB: [60, 10] },
        { t: 880, ph: 'run', pel: ['R+98', 'G-80'], torso: 0.22, head: 0.1, fA: 'P',
          c: { fA: 'farFloor' }, legB: [90, 204, 146], armA: [116, 52], armB: [54, -30] },
      ],
    };

    // ------------------------------------------------------------------ roll (parkour roll after a big drop; 'flat')
    // Seen from the side a parkour (shoulder) roll reads as a forward roll. The rig has a straight 56 px trunk and the
    // head always points past the neck, so the head would go into the floor if the shoulders touched while inverted:
    // the hands take the weight while the hips go over (neck ~30 px up), the upper back lands as the trunk passes
    // ~250 deg (head tucked = up), he rocks along the back onto the seat, plants the feet and drives up running.
    MOVES.roll = {
      name: 'roll', title: 'ROLL', terrain: 'flat', band: { rise: [0, 1] }, ref: { rise: 0, depth: 0, speed: 320 },
      vRef: 320, tsClamp: [0.75, 1.4], kS: [0.5, 1.3],
      trigger: 'landing from a drop of more than ~170 px while moving (|vx| >= ~100): instead of the hard landing. Frame: ' +
        'origin = where the feet touch down, y = 0 on the landing surface. Start it ~60 ms before touchdown.',
      start: { x: [-30, 0] }, end: { on: 'floor', v: [300, 0], vScale: true },
      preview: { pose: 'air' },
      defaultStart(ctx) {
        // falling, legs reaching for the floor, ~ 60 ms before touchdown
        const P = { x: -22, y: -100, th: 0.24, nk: 0.06, aA: [0, 0], aB: [0, 0], lA: [0, 0, 0], lB: [0, 0, 0] };
        P.lA = legRel(P.th, 64 * D2R, 104 * D2R, 40 * D2R); P.lB = legRel(P.th, 76 * D2R, 116 * D2R, 50 * D2R);
        P.aA = armRel(P.th, -20 * D2R, -40 * D2R); P.aB = armRel(P.th, 0, -20 * D2R);
        return P;
      },
      // (motion pass: a real shoulder roll that keeps his speed - he dives forward and down, the leading hand and forearm
      // then the shoulder meet the floor, the head is tucked in against the chest (never on the floor), the knees stay
      // at the chest and the body rolls round its back as one ball onto the seat and the feet, straight up into the run.
      // The hips stay low: the inverted moment is short and compact, not a headstand)
      keys: [
        { t: 0, ph: 'start' },
        { t: 60, ph: 'touch', pel: [-8, -70], torso: 0.5, head: 0.32, fA: [6, -9, 26], fB: [-4, -9, 26],
          c: { fA: 'floor', fB: 'floor' }, armA: [22, -8], armB: [38, 6], ev: 'land' },
        // absorb and dive: hips sink and go forward, the chest over the knees, both arms reaching for the floor ahead
        { t: 128, ph: 'dive', ts: 'run', pel: [20, -46], torso: 1.12, head: 1.2, fA: { toe: 'P', ang: 40 }, fB: { toe: 'P', ang: 40 },
          c: { fA: 'floor', fB: 'floor' }, armA: [62, 34], armB: [70, 42] },
        // the leading hand and forearm meet the floor ahead, the head tucks, the feet push off
        { t: 184, ph: 'hands', ts: 'run', pel: [42, -45], torso: 1.62, head: 3.12, hA: [84, -3], hB: [78, -3],
          fA: { toe: 'P', ang: 72 }, fB: { toe: 'P', ang: 72 }, c: { hA: 'floor', hB: 'floor', fA: 'floor', fB: 'floor' }, ev: 'hands' },
        // the shoulder comes down past the hands, the knees come to the chest, the arms fold in
        { t: 244, ph: 'over', ts: 'run', pel: [62, -55], torso: 2.4, head: 2.4 + 2.4,
          jLegA: [44, 136, -66], jLegB: [48, 132, -68], jArmA: [128, 118], jArmB: [122, 112] },
        // over the shoulder blade: a tight ball, the hips only a little above it, the head folded in
        { t: 318, ph: 'over', ts: 'run', pel: [86, -61], torso: PI, head: PI + 2.25,
          jLegA: [32, 142, -70], jLegB: [36, 138, -72], jArmA: [124, 116], jArmB: [118, 110], ev: 'back' },
        // round the back toward the opposite hip
        { t: 386, ph: 'back', ts: 'run', pel: [108, -44], torso: 4.15, head: 4.15 + 1.9,
          jLegA: [34, 140, -68], jLegB: [38, 136, -70], jArmA: [120, 112], jArmB: [114, 106] },
        // onto the seat: the feet come down under him, the arms reach forward for the get-up
        { t: 480, ph: 'seat', ts: 'run', pel: [138, -13], torso: 5.62, head: 5.62 + 0.7, fA: [160, -4, 7], fB: [154, -4, 7],
          c: { fA: 'floor', fB: 'floor' }, armA: [34, 4], armB: [46, 14], ev: 'feet' },
        // up: hips leave the floor over the feet, chest forward, driving into the run
        { t: 570, ph: 'up', ts: 'run', pel: [162, -40], torso: TAU + 0.72, head: TAU + 0.5, fA: 'P', fB: 'P',
          c: { fA: 'floor', fB: 'floor' }, armA: [22, -18], armB: [42, -4] },
        { t: 670, ph: 'run', ts: 'run', pel: [194, -76], torso: TAU + 0.32, head: TAU + 0.2, fA: 'P',
          c: { fA: 'floor' }, legB: [90, 204, 146], armA: [116, 52], armB: [54, -30] },
      ],
    };

    // ------------------------------------------------------------------ wallRun (run up a high wall, grab) -> hang
    MOVES.wallRun = {
      name: 'wallRun', title: 'WALL RUN', band: { rise: [200, 330] }, ref: { rise: 300, depth: 200, speed: 400 },
      vRef: 400, vMin: 220, kS: [0.6, 1.15], tsClamp: [0.8, 1.4],
      trigger: 'running (|vx| >= ~0.55 VMAX) jump flick with the pelvis 110..160 px from the face of a 200..330 wall ' +
        '(the only way up 290..330; below ~200 use jumpGrab / catLeap). One step on the wall (two above ~270), then grab.',
      start: { x: [-160, -110] }, end: { on: 'hang', v: [0, 0], hold: true },
      adapt(ctx) { ctx.vars.two = ctx.rise > 270 ? 1 : 0; },
      preview: { pose: 'run', x: -130 },
      keys: [
        { t: 0, ph: 'start' },
        // last ground step about a stride from the wall: far foot pushes off its toes, near knee drives at the wall
        { t: 90, ph: 'takeoff', ts: 'run', pel: ['S+36', 'F-86'], torso: 0.1, head: -0.06,
          fB: { toe: 'P', ang: 40 }, c: { fB: 'floor' }, legA: [10, 90, 40], armA: [-30, -50], armB: [100, 60], ev: 'takeoff' },
        // first wall step: ball of the near foot on the wall about hip-high, body upright (does not lean in)
        { t: 200, ph: 'wallStep', air: true, vx: 0.85, pel: ['N-52', 'F-104'], torso: 0.0, head: -0.2,
          fA: [-15, 'F-80', -36], c: { fA: 'face' }, legB: [100, 170, 130], armA: [-50, -60], armB: [-60, -70], ev: 'wallStep' },
        // drive up off that foot: knee extends, the other knee and both arms drive up
        { t: 300, ph: 'push', pel: ['N-48', { r: [200, 270, 271], v: ['F-100', 'F-150', 'F-148'] }], torso: -0.04, head: -0.24,
          fA: 'P', c: { fA: 'face' }, legB: [20, 110, 50], armA: [-84, -88], armB: [-80, -86] },
        // high walls: a second, quicker step on the way up
        { t: 370, when: 'two', ph: 'wallStep', air: true, apex: 50, rising: true, pel: ['N-52', 'F-160'], torso: -0.02, head: -0.22,
          fB: [-15, 'F-136', -34], c: { fB: 'face' }, legA: [90, 150, 100], armA: [-84, -90], armB: [-80, -88], ev: 'wallStep' },
        { t: 450, when: 'two', ph: 'push', pel: ['N-47', 'F-194'], torso: 0.0, head: -0.22, fB: 'P', c: { fB: 'face' },
          legA: [60, 120, 70], armA: [-86, -90], armB: [-82, -88] },
        // reach the edge at the top of the run, shoulders back (elbows clear of the wall)
        { t: 540, ph: 'grab', air: true, apex: 3, rising: true, v: [-50, 20], pel: ['N-42', 'T+100.5'], torso: 0.3, head: 0.02,
          hA: [4, -3], hB: [2, -3], c: { hA: 'top', hB: 'top' }, legA: [80, 98, 56], legB: [90, 104, 64], ev: 'grab' },
        { t: 660, ph: 'swing', pel: [-49, 97], torso: 0.45, head: 0.06, hA: 'P', hB: 'P',
          legA: [70, 102, 52], legB: [80, 106, 58], c: { hA: 'top', hB: 'top' } },
        Object.assign({ t: 820, ph: 'catch', stop: true, ev: 'feetOnWall', e: { fA: 'out2', fB: 'out2' } }, HANG),
      ],
    };

    // ------------------------------------------------------------------ balance (hold on a thin wall top)
    MOVES.balance = {
      name: 'balance', title: '', band: { rise: [70, 150], depth: [8, 24] }, ref: { rise: 100, depth: 16 },
      trigger: 'the end of precision (or of a mantle onto a thin wall). Hold: balancePose(t, tilt).',
      end: { on: 'top', hold: true }, preview: { pose: 'move', move: 'precision' },
      keys: [{ t: 0, ph: 'start' }, { t: 300, ph: 'balance', stop: true, fA: 'P', fB: 'P', c: { fA: 'top', fB: 'top' } }],
    };

    // ---------- hold poses ----------
    // the cat hang with a slow breath / sway; t in ms, rise / depth of the wall
    function hangPose(t, o) {
      o = o || {};
      const pl = plan(MOVES.hang, { rise: o.rise || 240, depth: o.depth || 200 });
      const P = clonePose(pl.R[pl.R.length - 1].P);
      const s = Math.sin(t / 1000 * 2 * PI * 0.45), c = Math.cos(t / 1000 * 2 * PI * 0.45);
      P.x += 1.5 * s; P.y += 1.2 * c; P.th += 0.02 * s; P.nk += 0.03 * c;
      const N = neckOf(P);
      for (const [hk, Pk] of [['hA', 'aA'], ['hB', 'aB']]) {
        const tg = pl.R[pl.R.length - 1].plant[hk].pt, ik = armIK(N[0], N[1], tg[0], tg[1], 1);
        P[Pk] = armRel(P.th, ik.up, ik.fore);
      }
      for (const [fk, Pk] of [['fA', 'lA'], ['fB', 'lB']]) {
        const tg = pl.R[pl.R.length - 1].plant[fk].pt, ik = legIK(P.x, P.y, tg[0], tg[1], 1);
        P[Pk] = legRel(P.th, ik.th, ik.sh, tg[2]);
      }
      return { pose: P, pts: points(P), contacts: { hA: 'top', hB: 'top', fA: 'face', fB: 'face' } };
    }
    // standing on a thin wall top; tilt -1..1 (+ = toward +x: the stick lean plus a wobble the engine adds);
    // the body pivots about the balls of the feet, hips go the other way, arms counter-swing (near arm forward /
    // far arm back, like a tightrope walker seen from the side). |tilt| > 0.85 = past saving: step / drop off.
    function balancePose(t, tilt, o) {
      o = o || {};
      const depth = o.depth || 16, rise = o.rise || 100;
      const toe = clamp(depth * 0.5 + 3, 6, depth - 3);
      const w = Math.sin(t / 1000 * 2 * PI * 0.7) * 0.06 + Math.sin(t / 1000 * 2 * PI * 1.9) * 0.025;
      const k = clamp(tilt + w, -1, 1);
      const lean = 0.26 * k;
      const P = { x: toe - 14 - 10 * k, y: -76 + 6 * Math.abs(k), th: 0.12 + lean * 1.6, nk: -0.08 - lean, aA: [0, 0], aB: [0, 0], lA: [0, 0, 0], lB: [0, 0, 0] };
      P.aA = armRel(P.th, (-12 + 40 * k) * D2R, (-30 + 30 * k) * D2R);
      P.aB = armRel(P.th, (192 + 40 * k) * D2R, (206 + 30 * k) * D2R);
      for (const [Pk, dx] of [['lA', 0], ['lB', -2]]) {
        const ax = toe - 15.8 + dx, ay = 0.8;
        const ik = legIK(P.x, P.y, ax, ay, 1);
        P[Pk] = legRel(P.th, ik.th, ik.sh, -10 * D2R);
      }
      void rise;
      return { pose: P, pts: points(P), contacts: { fA: 'top', fB: 'top' }, fall: Math.abs(k) > 0.85 ? Math.sign(k) : 0 };
    }

    // ---------- convenience ----------
    // sample a move by name at time t (ms) for an obstacle: builds and caches the plan
    const cache = new Map();
    function sample(name, tMs, opts) {
      const key = name + JSON.stringify(opts || {});
      let pl = cache.get(key);
      if (!pl) { pl = plan(MOVES[name], opts || {}); if (cache.size > 64) cache.clear(); cache.set(key, pl); }
      return at(pl, tMs);
    }
    function duration(name, opts) { return plan(MOVES[name], opts || {}).end; }

    return { RIG, IDX, LEN, MOVES, EASE, SIDE_NOTE, plan, at, vel, sample, duration, points, fromPoints, com, armIK, legIK,
      toWorld, fromWorld, standPose, walkPose, runPose, hangPose, balancePose, clearance, terrain, rv,
      _: { armRel, legRel, neckOf, clonePose, wrapTo, JR } };
  })();
  // ---- end PkPose ----

  // ---------- terrain (v5): walls, edges ----------
  const STOP_GAP = 30;       // his hips stop this far from a face he can't step onto (toes ~6 px off it)
  const BRAKE = 900;         // px/s^2 he slows at for one
  // the nearest face ahead (the way dir points) that he can't step onto, within range px of his hips
  function faceAhead(dir, range) {
    let best = null;
    for (const o of obstacles()) {
      const fx = dir > 0 ? o.x0 : o.x1, d = (fx - px[PELV]) * dir;
      if (d < -6 || d > range || o.top - supS <= STEP_MAX) continue;
      if (dir > 0 ? o.x1 < px[PELV] : o.x0 > px[PELV]) continue;
      if (!best || d < best.dist) best = { o, x: fx, dist: d, top: o.top, rise: o.top - supS, dir, depth: o.x1 - o.x0 };
    }
    return best;
  }
  function wallBrake(on) {
    wallAt = null;
    if (!on || !obstacles().length) return;
    const dir = Math.abs(vCmd) > 1 ? sgn(vCmd) : des ? sgn(des) : face;
    const w = faceAhead(dir, 260);
    if (!w) return;
    wallAt = w;
    if (kongable(w)) return;           // running at a box he can vault: the kong takes it
    const room = Math.max(0, w.dist - STOP_GAP);
    const vMax = Math.min(Math.sqrt(2 * BRAKE * room), 5 * room);
    if (Math.abs(vCmd) > vMax && sgn(vCmd) === dir) vCmd = dir * vMax;
  }
  // Walking (or running) out over a drop deeper than a step: the v3 flight from here, no take-off push
  // running fast enough at a box he can monkey-vault (no brake: the kong takes it)
  function kongable(w) {
    return mode === 'walk' && Math.abs(vAct) >= KONG_V && Math.abs(vCmd) >= 0.9 * KONG_V && w.rise >= KONG_MIN && w.rise <= KONG_MAX &&
      w.o.kind !== 'ledge' && w.dist < 400;
  }

  // ---------- parkour moves (v5) ----------
  // A move is the motion design's plan (PkPose.plan) for one obstacle, made from his live pose and speed when it
  // starts, sampled every physics step (PkPose.at) into muscle targets in its obstacle frame (x along his facing from
  // the obstacle's near face, y down from its top). The hips are held on the path by strong springs and the limbs
  // follow theirs, planted hands and feet held where they were put, the world keeping everything out of the blocks.
  // Holds: brace (hands on a wall's top), hang (from an edge), balance (on a thin wall's top).
  const PK_KP = 2600, PK_KD = 100;       // hips on the path
  const PK_LIMB = 1.8, PK_LIMBD = 1.35;  // the limbs: this much stronger than on foot (fast, big motions)
  let pkWarned = false;
  // the obstacle frame of a block: x along his facing from its near face, y down from its top (or from a surface)
  function pkFrameOf(o, dir) { return { fx: dir > 0 ? o.x0 : o.x1, top: o.top, o }; }
  // the obstacle he would be climbing, as World.ahead sees it: the nearest face ahead that rises from his surface
  function faceInfo(dir, range, from) {
    let best = null, bd = 0;
    for (const o of obstacles()) {
      const d = ((dir > 0 ? o.x0 : o.x1) - px[PELV]) * dir;
      if (d < -8 || d > range || o.top - from <= STEP_MAX || (dir > 0 ? o.x1 <= px[PELV] : o.x0 >= px[PELV])) continue;
      if (!best || d < bd) { best = o; bd = d; }
    }
    if (!best) return null;
    // what is beyond its far face (the floor, a lower roof, a higher wall...) as a rise below its top
    const farX = dir > 0 ? best.x1 : best.x0, gFar = groundAt(farX + dir * 70, 50);
    return { o: best, dist: bd, rise: best.top - from, depth: best.x1 - best.x0, farRise: Math.max(0, best.top - gFar), thin: best.x1 - best.x0 <= THIN_D };
  }
  function pkBegin(name, frame, opts) {
    const M = typeof name === 'object' ? name : PkPose.MOVES[name];
    if (!M) return false;
    name = M.name || name;
    const start = [];
    for (let i = 0; i < N; i++) start.push([(px[i] - frame.fx) * face, py[i] + frame.top]);
    const vel = [(px[PELV] - ox[PELV]) / DT * face, (py[PELV] - oy[PELV]) / DT];
    let pl;
    try { pl = PkPose.plan(M, Object.assign({ start, vel, speed: Math.abs(vAct) }, opts)); }
    catch (e) { if (!pkWarned) { pkWarned = true; console.warn('parkour move ' + name + ' failed', e); } return false; }
    pk = { name, pl, t: 0, fx: frame.fx, top: frame.top, face, o: frame.o || null, rise: opts.rise, depth: opts.depth,
      farRise: opts.farRise !== undefined ? opts.farRise : opts.rise, from: supS, phase: 'start', hold: null, contacts: {},
      off: 0, offT: 0, ground: undefined, on: frame.o ? frame.o.id : null, camH: undefined, done: false, ev: 0 };
    // out of the gait / flight
    jst = 0; jT = 0; jQueue = 0; landC = 0; landHold = 0; hardT = 0; landJudgeT = 0; stopState = 0; stopT = 0; skidAmt = 0;
    stumbleAmt = 0; catchT = 0; catchCount = 0; blendT = 0; stepMv = null; overT = 0; tuck = 0; reach = 0;
    phase = 'up'; strength = 1;
    pkSample(0);
    for (let i = 0; i < N; i++) { ptx[i] = tx[i]; pty[i] = ty[i]; }
    return true;
  }
  // frame points -> world targets
  function pkPut(pts) { for (let i = 0; i < N; i++) { tx[i] = pk.fx + pk.face * pts[i][0]; ty[i] = -pk.top + pts[i][1]; } }
  function pkSample(tMs) {
    let s;
    if (pk.hold === 'hang') s = PkPose.hangPose(tMs - pk.holdT, { rise: pk.rise, depth: pk.depth });
    else if (pk.hold === 'balance') s = PkPose.balancePose(tMs - pk.holdT, pk.tilt || 0, { rise: pk.rise, depth: pk.depth });
    else if (pk.hold === 'brace') {
      // hands on the top, breathing; the hips sway a touch
      const b = Math.sin((tMs - pk.holdT) / 1000 * TAU * 0.3);
      s = { pts: pk.holdPts.map((p, i) => i === NECK || i === HEAD ? [p[0], p[1] + 0.8 * b] : p), contacts: pk.contacts, phase: 'hold' };
    } else s = PkPose.at(pk.pl, tMs);
    let pts = s.pts;
    if (pk.holdFrom && pk.hold) {
      // into a hold: from where the move left him
      const k = smooth((tMs - pk.holdT) / 260);
      if (k >= 1) pk.holdFrom = null;
      else pts = pts.map((p, i) => [lerp(pk.holdFrom[i][0], p[0], k), lerp(pk.holdFrom[i][1], p[1], k)]);
    }
    pkPut(pts);
    pk.contacts = s.contacts || {};
    pk.phase = pk.hold ? (pk.hold === 'brace' ? 'hold' : pk.hold) : s.phase;
    pk.last = s;
    pk.lastPts = pts;
    return s;
  }
  // the move turns into a hold (its last pose blends into the hold's)
  function pkHold(kind) {
    pk.holdFrom = pk.lastPts ? pk.lastPts.map(p => p.slice()) : null;
    pk.hold = kind; pk.holdT = pk.t * 1000; pk.tilt = 0; pk.tiltV = 0;
    if (kind === 'brace') pk.holdPts = pk.lastPts.map(p => p.slice());
    pk.name = kind === 'brace' ? 'brace' : kind;
  }
  // a finished move: its record, then on into the next state
  function pkEnd() {
    const M = pk.pl.M, name = pk.name, on = M.end && M.end.on;
    if (name !== 'brace') pkDone(name, true);
    if (on === 'hang') { pkHold('hang'); return; }
    if ((name === 'precision' || (M.end && M.end.hold && on === 'top')) && (pk.realDepth || pk.depth) <= 40) { pkHold('balance'); return; }
    if (name === 'brace') { pkHold('brace'); return; }
    const v = M.end && M.end.v ? M.end.v[0] * (M.end.vScale ? pk.pl.ctx.kS : 1) : 0;
    pkToGait(pk.face * v);
  }
  // back to the gait (standing or running on) from the end of a move
  function pkToGait(vx) {
    const s = pk.last || {}, c = s.contacts || {};
    const g = groundUnder(px[PELV], Math.max(py[AA], py[AB]), 12);
    pk = null;
    phase = 'up'; strength = 1; jst = 0;
    supS = supT = g; pkLevel = g; ftLo[0] = ftLo[1] = g; ftSw[0] = ftSw[1] = 0;
    // run on at the stick's speed if it asks for one his way (a move's exit speed otherwise)
    const want = targetSpeed(input.mx);
    if (Math.abs(vx) > 30 && want * vx > 0) vx = sgn(vx) * Math.max(Math.abs(vx) * 0.85, Math.min(Math.abs(want), Math.abs(vx)));
    else if (!input.mx) vx *= 0.6;
    vCmd = vx; vAct = vx; aCmd = 0; des = want;
    const spd = Math.abs(vx), sp = spd / VMAX;
    gaitAmt = clamp(spd / 25, 0, 1); runB = smooth((sp - 0.2) / 0.8); sprintB = smooth((sp - 0.65) / 0.35);
    shiftX = bodyShift(); base = px[PELV] - shiftX;
    // the gait picks up where the move's legs are: the planted foot (the front one if both are down) is that far
    // through its stance, the other one swinging
    const fiDown = c.fA && c.fB ? ((px[AA] - px[AB]) * face >= 0 ? 0 : 1) : c.fB ? 1 : c.fA ? 0 : -1;
    if (fiDown < 0) phi = 0.08;
    else {
      const D = contactD, L = clamp(spd / Math.max(cad, 0.3) * D, -60, 160);
      const xr = ((fiDown ? px[AB] : px[AA]) - base) * face;
      const u = L > 8 ? clamp((tdX(L, runB) - xr) / L, 0, 0.8) : 0.1;
      phi = (u * D + (fiDown ? 0.5 : 0)) % 1;
    }
    // the hips settle to the gait's height on the landing spring, the planted feet stay put for a moment
    jT = 0; lh = -py[PELV] - g; lv = -(py[PELV] - oy[PELV]) / DT; jst = 4; landJudgeT = 0; jCool = 0.12;
    landHold = 1; holdX[0] = px[AA]; holdX[1] = px[AB]; landHoldDur = spd > 60 ? 0.08 : 0.25;
    holdW[0] = fiDown < 0 || c.fA ? 1 : 0; holdW[1] = fiDown < 0 || c.fB ? 1 : 0;
    graceT = GRACE; leanArmed = false; overT = 0; catchT = 0; catchCount = 0;
    startBlend(0.12);
  }
  // let go into the air from a hold or a move (v3 flight and landing rules from here)
  function pkToAir(vx, vy) {
    const g = supS;
    pk = null;
    phase = 'up'; strength = 1;
    for (let i = 0; i < N; i++) { ox[i] = px[i] - vx * DT; oy[i] = py[i] - vy * DT; }
    supS = g; startDrop(); jDrop = false;   // (off a hold the arms keep the plain flight pose)
  }
  // whatever went wrong (blocked, knocked off the path): he goes limp from here
  function pkAbort() {
    const v = (px[PELV] - ox[PELV]) / DT;
    pk = null; phase = 'up';
    fall(torsoAngle() * face > 0 ? 'forward' : 'back', v);
  }

  // the physics step of a move: the targets from the plan, the muscles, the world
  // (returns false when the move handed over to the gait / the air / a fall this step: the caller runs that step then,
  // so the body never stands still for a step at a hand-over)
  function moveStep(dt) {
    pk.t += dt;
    pkInputs(dt);
    if (!pk) return false;
    const s = pkSample(pk.t * 1000);
    if (!pk.hold && s.done) { pkEnd(); if (!pk || phase !== 'up' || jst === 3) return false; }
    else if (!pk.hold && pk.depth <= THIN_D && (pk.name === 'mantleLow' || pk.name === 'mantleHigh') && s.phase === 'drive') {
      pkDone(pk.name, true); pkHold('balance');
    }
    applyBlend(dt);
    const c = pk.contacts || {};
    for (let i = 0; i < N; i++) {
      const vxi = (px[i] - ox[i]) / dt, vyi = (py[i] - oy[i]) / dt;
      const vtx = clamp((tx[i] - ptx[i]) / dt, -3200, 3200), vty = clamp((ty[i] - pty[i]) / dt, -3200, 3200);
      let kp = i === PELV ? PK_KP : GAIN[i][0] * PK_LIMB, kd = i === PELV ? PK_KD : GAIN[i][1] * PK_LIMBD;
      // a planted hand / foot (toe first) is pinned where it was put
      if (((i === HA || i === EA) && c.hA) || ((i === HB || i === EB) && c.hB)) { kp = Math.max(kp, i === HA || i === HB ? 2400 : 1200); kd = Math.max(kd, 90); }
      else if (((i === TA || i === AA) && c.fA) || ((i === TB || i === AB) && c.fB)) { kp = Math.max(kp, i === TA || i === TB ? 3600 : 3000); kd = Math.max(kd, 105); }
      fx[i] = kp * (tx[i] - px[i]) + kd * (vtx - vxi);
      fy[i] = kp * (ty[i] - py[i]) + kd * (vty - vyi);   // gravity is carried by the muscles, as on foot
      ptx[i] = tx[i]; pty[i] = ty[i];
    }
    const damp = 0.9995;
    for (let i = 0; i < N; i++) {
      const nx = px[i] + (px[i] - ox[i]) * damp + fx[i] * dt * dt;
      const ny = py[i] + (py[i] - oy[i]) * damp + fy[i] * dt * dt;
      ox[i] = px[i]; oy[i] = py[i]; px[i] = nx; py[i] = ny;
    }
    contact.fill(0);
    const obs = nearObs.length > 0;
    for (let it = 0; it < ITER; it++) {
      for (const [a, b, len] of CONS) {
        const dx = px[b] - px[a], dy = py[b] - py[a];
        const d = Math.hypot(dx, dy) || 1e-6;
        const diff = (d - len) / d, w = invM[a] + invM[b];
        const wa = invM[a] / w, wb = invM[b] / w;
        px[a] += dx * diff * wa; py[a] += dy * diff * wa;
        px[b] -= dx * diff * wb; py[b] -= dy * diff * wb;
      }
      if (obs) worldContacts();
      else for (let i = 0; i < N; i++) if (py[i] > -RAD[i]) { py[i] = -RAD[i]; if (oy[i] < py[i]) oy[i] = py[i] + (oy[i] - py[i]) * -0.15; contact[i] = 1; }
    }
    if (obs) worldFriction(i => FRIC[i]);
    else for (let i = 0; i < N; i++) if (contact[i]) { const v = px[i] - ox[i]; ox[i] = px[i] - v * (1 - FRIC[i]); }
    for (let i = 0; i < N; i++) if (!Number.isFinite(px[i]) || !Number.isFinite(py[i]) || Math.abs(px[i] - px[PELV]) > 400) {
      const x0 = Number.isFinite(px[PELV]) ? px[PELV] : 0;
      pk = null; resetPose(x0); vCmd = 0; vAct = 0; aCmd = 0; phase = 'up'; strength = 1; fallDir = null; jst = 0; return true;
    }
    // knocked well off the path for a while: he lets go
    const off = Math.hypot(px[PELV] - tx[PELV], py[PELV] - ty[PELV]);
    pk.offT = off > 45 ? pk.offT + dt : Math.max(0, pk.offT - dt * 2);
    if (pk.offT > 0.25) { pkAbort(); return true; }
    const vx = (px[PELV] - ox[PELV]) / dt;
    vAct += (vx - vAct) * Math.min(1, dt * 10);
    vCmd = vAct; aCmd = 0;                  // (the HUD's speed is his real speed during a move)
    const gH = pkGround();
    hipLP += (-py[PELV] - gH - hipLP) * Math.min(1, dt * 5);
    comBodyLP += (0 - comBodyLP) * Math.min(1, dt * 6);
    faceS = approach(faceS, face, dt / 0.15);
    const bal = pk.hold === 'balance' ? clamp(Math.abs(pk.tilt || 0) / 0.85, 0, 1) : 0.2;
    balance += (bal - balance) * Math.min(1, dt * 10);
    pkEvents();
    return true;
  }
  // dust where a hand or foot is planted as a move puts it down
  function pkEvents() {
    const c = pk.contacts || {};
    for (const [k, i] of [['fA', AA], ['fB', AB], ['hA', HA], ['hB', HB]]) {
      const was = pk.prevC && pk.prevC[k];
      if (c[k] && !was && (c[k] === 'top' || c[k] === 'floor' || c[k] === 'farFloor') && pk.t > 0.05) {
        const sp = Math.hypot(px[i] - ox[i], py[i] - oy[i]) / DT;
        if (sp > 60) dust(px[i], Math.round(3 + sp / 120), 40 + sp * 0.12, 14 + sp * 0.03, 4 + sp / 200, 0);
      }
    }
    pk.prevC = Object.assign({}, c);
  }

  // ---- what the sticks do during a move / hold ----
  function pkInputs(dt) {
    if (!pk.hold) {
      // stick up while he is stepping up to a wall to brace (or pushed just before): straight into the climb
      if (pk.name === 'brace' && (upNew || upPend > 0)) { upPend = 0; pkMantle(); return; }
      // the sideways push of a jump next to a thin wall can come just after the flick: over it, not onto it
      if (pk.name === 'precision' && !pk.side && pk.t < 0.36 && input.js * pk.face > 0 && pk.depth <= THIN_D && pk.rise >= STEP_MAX) {
        if (pk.t < 0.2) pkFrom('vaultOver');
        else pkFrom(lateVault());
        if (pk) { pk.side = true; pk.name = 'vaultOver'; }
      }
      return;
    }
    if (pk.hold === 'hang') {
      if (upNew) { pkFrom('climbUp'); return; }
      if (input.cy <= -0.5) { pkFrom('drop'); dropGuard = 0.2; return; }
      return;
    }
    if (pk.hold === 'brace') {
      if (upNew) { pkMantle(); return; }
      // the stick pulls away (or he leans back off it): hands off, he stands at the wall again
      const toward = input.mx * pk.face;
      if (toward < -0.15) { pkToGait(0); return; }
      return;
    }
    if (pk.hold === 'balance') {
      // standing on a thin wall: the stick lean tips him (with a wobble); past saving he drops off that side;
      // walking steps off forward or back
      const lean = clamp(input.cx * pk.face, -1, 1);
      const goal = 0.9 * lean;
      pk.tiltV += (6 * (goal - pk.tilt) - 3 * pk.tiltV + 2.2 * pk.tilt) * dt;
      pk.tilt += pk.tiltV * dt;
      const fall = Math.abs(pk.tilt) > 0.85 ? sgn(pk.tilt) : 0;
      if (fall || Math.abs(input.mx) > 0.25) {
        const dir = fall ? fall : sgn(input.mx * pk.face);
        // off that side: a little hop out clear of the top, then the drop (facing the way he goes)
        // (tipping off, the hop is a little bigger so the feet clear the narrow top instead of catching on it)
        const vx = pk.face * dir * (fall ? 190 : 170 + 60 * Math.min(1, Math.abs(input.mx)));
        if (dir < 0) { face = -face; flipT = 0.3; }
        pkDone('balance', !fall);
        thinGrace = 0.5;
        pkToAir(vx, fall ? -200 : -140);
      }
    }
  }
  // a jump flick during a move or a hold: off the thin wall he balances on; at a braced wall, over / onto a thin one
  // or up a solid one; ignored mid-move
  function pkJumpInput(p) {
    if (!pk || (!pk.hold && pk.name !== 'brace')) return;
    if (pk.hold === 'balance') {
      pkDone('balance', true);
      pkToGait(0); jst = 0; jCool = 0;
      startJump(p);
      return;
    }
    if (pk.name === 'brace') {
      if (pk.depth <= THIN_D) { const side = input.js * pk.face > 0; pkFrom(side ? 'vaultOver' : 'precision'); if (pk) pk.side = side; }
      else pkMantle();
    }
  }
  // came down on a thin wall's top: balance there (v5)
  let thinGrace = 0;          // s after stepping off a thin top: coming down by it isn't landing on it again
  function pkLandThin(g) {
    if (thinGrace > 0) return false;
    let o = null;
    for (const i of [TA, TB, AA, AB]) { const q = obstacleAt(px[i]); if (q && q.x1 - q.x0 <= THIN_D && Math.abs(q.top - g) <= 3) { o = q; break; } }
    if (!o || mode !== 'walk') return false;
    const fr = pkFrameOf(o, face), under = groundAt((face > 0 ? o.x0 : o.x1) - face * 40, 30);
    jst = 0; landC = 0; landHold = 0;
    return pkBegin('balance', fr, { rise: o.top - under, depth: o.x1 - o.x0, farRise: Math.max(0, o.top - groundAt((face > 0 ? o.x1 : o.x0) + face * 40, 30)) });
  }
  // the vault from the air (the push came after the take-off): its keys from the flight over the wall on
  let lateVaultM = null;
  function lateVault() {
    if (!lateVaultM) {
      const M = PkPose.MOVES.vaultOver, i = M.keys.findIndex(k => k.ph === 'takeoff') + 1, t0 = M.keys[i - 1].t;
      lateVaultM = Object.assign({}, M, { name: 'vaultOver', keys: [M.keys[0]].concat(M.keys.slice(i).map(k => Object.assign({}, k, { t: k.t - t0 }))) });
    }
    return lateVaultM;
  }
  // the next move from where this one / this hold has him (same obstacle frame)
  function pkFrom(name) {
    const fr = { fx: pk.fx, top: pk.top, o: pk.o };
    const opts = { rise: pk.rise, depth: pk.depth, farRise: pk.farRise };
    const was = pk;
    if (!pkBegin(name, fr, opts)) pk = was;
  }
  // stick up from the middle at a wall he can climb: the mantle (low or high), from a brace or walking up to it
  function pkMantle() {
    const from = pk ? pk.rise : null;
    const f = pk ? { o: pk.o, rise: pk.rise, depth: pk.depth, farRise: pk.farRise, thin: pk.depth <= THIN_D } : faceInfo(face, 70, supS);
    if (!f || f.rise > MANTLE_MAX || f.rise <= STEP_MAX) return false;
    if (!pk && (f.dist > 62 || Math.abs(vAct) > 170)) return false;
    void from;
    const frame = pkFrameOf(f.o, face);
    return pkBegin(f.rise > 100 ? 'mantleHigh' : 'mantleLow', frame, { rise: f.rise, depth: f.depth, farRise: f.farRise });
  }

  // ---- triggers ----
  // on foot every step: a new stick-up, walking into a wall (brace), running at a box (kong)
  let upNew = false;          // the left stick was pushed up from the middle this step
  let upPend = 0;             // ...while still walking up to a wall he can climb: s it is kept for
  // after letting go of a hang with the stick pulled down, bringing it back up is not a jump (that would grab the wall
  // again): flicks are ignored until the stick has been out of the bottom this long (s)
  let dropGuard = 0;
  function pkTriggers() {
    upNew = input.upc !== null && upLast !== null && input.upc > upLast;
    if (input.upc !== null) upLast = input.upc;
    if (mode !== 'walk' || phase !== 'up' || (jst !== 0 && jst !== 4) || pk) { if (!pk) upPend = 0; return; }
    if (upNew && pkMantle()) return;
    if (upNew) { const f = faceInfo(face, 220, supS); upPend = f && f.rise <= MANTLE_MAX ? 1.6 : 0; }
    if (upPend > 0) { upPend -= DT; if (pkMantle()) { upPend = 0; return; } }
    if (jst !== 0) return;
    if (catPending(DT)) return;
    const w = wallAt;
    if (!w) return;
    const o = w.o, sp = Math.abs(vAct), toward = sgn(vCmd || des || face) === w.dir;
    if (w.dir !== face) return;
    // running at a box: the monkey vault takes off a stride and a half out
    if (kongable(w) && toward) {
      const at = 150 + 0.11 * sp;
      if (w.dist <= at + 6 && w.dist >= at - 40) {
        const f = faceInfo(face, 400, supS);
        if (f && f.o === o) {
          const deep = f.depth > KONG_CLEAR;
          // a kong lands on the far side: it has to be clear (no wall right behind)
          if (deep || f.farRise >= 0) pkBegin(deep ? 'kongUp' : 'kong', pkFrameOf(o, face), { rise: f.rise, depth: f.depth, farRise: deep ? f.rise : f.farRise });
        }
      }
      return;
    }
    // walking into a wall he could climb: he stops at it with his hands on the top
    if (w.rise > STEP_MAX && w.rise <= MANTLE_MAX && w.dist <= 100 && (toward && Math.abs(input.mx) > 0.05 || w.dist <= STOP_GAP + 6) && sp < KONG_V + 20) {
      const f = faceInfo(face, 120, supS);
      if (f && f.o === o) pkBegin('brace', pkFrameOf(o, face), { rise: f.rise, depth: f.depth, farRise: f.farRise });
    }
  }
  // a jump flick next to a wall or onto / over a thin one: the move instead of the plain jump (false = jump)
  function pkJump(p) {
    if (mode !== 'walk') return false;
    if (catNo > 0) { catNo = 0; return false; }
    const f = faceInfo(face, 340, supS), n = narrowAhead(face, 145);
    // a narrow top within a jump (a thin wall, a pillar): precision onto it, or over a thin wall with the sideways push
    if (n && (!f || f.o === n.o || f.dist > n.dist)) {
      const side = n.thin && n.rise >= STEP_MAX && input.js * face > 0;
      // onto a tall one the flick has to carry him (hip rise ~ rise - 18): a weak one next to it climbs it instead
      if (!side && n.rise - 18 > jumpRise(p) * 1.3 + 10) {
        if (n.dist <= 62 && n.rise > STEP_MAX) return pkBegin(n.rise > 100 ? 'mantleHigh' : 'mantleLow', pkFrameOf(n.o, face), { rise: n.rise, depth: n.depth, farRise: n.farRise });
        return false;
      }
      // (the precision is authored for a thin wall's top: a wider one is aimed at as a thin top in its middle)
      const fr = pkFrameOf(n.o, face), wide = !side && n.depth > THIN_D;
      if (wide) fr.fx += face * (n.depth / 2 - 7);
      if (!pkBegin(side ? 'vaultOver' : 'precision', fr, { rise: n.rise, depth: wide ? 14 : n.depth, farRise: n.farRise })) return false;
      pk.side = side; pk.realDepth = n.depth;
      return true;
    }
    if (!f) return false;
    const sp = Math.abs(vAct), frame = pkFrameOf(f.o, face), opts = { rise: f.rise, depth: f.depth, farRise: f.farRise };
    if (f.rise > MANTLE_MAX && f.rise <= 330) {
      // his reach at the top of this jump: hands ~195 px above his surface standing, plus the jump
      const reachH = 195 + lerp(H_MIN, H_MAX, (clamp(p, 0.25, 1) - 0.25) / 0.75) + 25;
      // running at a wall 200..330 high, a stride out: a step or two up its face (the only way up 290..330)
      if (f.rise >= 200 && sp >= 0.55 * VMAX && f.dist >= 100 && f.dist <= 165) return pkBegin('wallRun', frame, Object.assign(opts, { swapLegs: catSwap() }));
      if (f.rise > REACH_MAX || reachH < f.rise) return false;
      if (sp >= 150) {
        // running: the cat leap flies ~0.4 s to the wall; flicked early he runs on to that distance first
        const at = catLeapAt(sp);
        if (f.dist > at + 15 && f.dist <= at + 140) { catPend = { o: f.o, t: 0, p }; return true; }
        if (f.dist >= Math.max(95, at - 70) && f.dist <= at + 15) return catLeapGo(frame, opts, p);
      }
      if (f.dist <= 125) return pkBegin('jumpGrab', frame, opts);
    }
    return false;
  }
  // the nearest narrow top ahead he could jump onto (depth <= 40: thin walls, pillars), not the one he is on
  function narrowAhead(dir, range) {
    let best = null, bd = 0;
    for (const o of obstacles()) {
      const depth = o.x1 - o.x0, d = ((dir > 0 ? o.x0 : o.x1) - px[PELV]) * dir, rise = o.top - supS;
      // narrow (pillars, thin walls), or a small platform about level with him (across a gap)
      if (!(depth <= 40 || (depth <= 80 && Math.abs(rise) <= 20 && supS > 1))) continue;
      if (d < 4 || d > range + (Math.abs(rise) <= 20 ? 30 : 0) || rise < -45 || rise > MANTLE_MAX - 5) continue;
      if (!best || d < bd) { best = o; bd = d; }
    }
    if (!best) return null;
    const farX = dir > 0 ? best.x1 : best.x0, depth = best.x1 - best.x0;
    return { o: best, dist: bd, rise: best.top - supS, depth, farRise: Math.max(0, best.top - groundAt(farX + dir * 70, 50)), thin: depth <= THIN_D };
  }
  // the cat leap takes off this far (hips to the wall) at speed v: ~0.38 s of flight
  function catLeapAt(v) { return 40 + 0.38 * v + 36 * Math.min(1.2, v / 380); }
  let catPend = null;          // a cat leap flicked early: { o, t }, taking off at its distance
  function catPending(dt) {
    if (!catPend) return false;
    catPend.t += dt;
    const sp = Math.abs(vAct);
    if (mode !== 'walk' || phase !== 'up' || jst !== 0 || pk || catPend.t > 0.9 || sp < 120 || sgn(vAct) !== face) { catPend = null; return false; }
    const f = faceInfo(face, 400, supS);
    if (!f || f.o !== catPend.o) { catPend = null; return false; }
    if (f.dist > catLeapAt(sp) + 4) return false;
    const p = catPend.p;
    catPend = null;
    if (!catLeapGo(pkFrameOf(f.o, face), { rise: f.rise, depth: f.depth, farRise: f.farRise }, p)) { jQueue = 0.05; jQueuePow = p; catNo = 0.3; }
    return !!pk;
  }
  // the planned leap needs a launch the flick can give (its v3 jump speed, a little to spare), else a plain jump
  let catNo = 0;              // s: the cat leap was refused, this flick is a plain jump
  function catLeapGo(frame, opts, p) {
    if (!pkBegin('catLeap', frame, Object.assign(opts, { swapLegs: catSwap() }))) return false;
    const a = pk.pl.air && pk.pl.air[0], q = (clamp(p, 0.25, 1) - 0.25) / 0.75, sp = clamp(Math.abs(vAct) / VMAX, 0, 1.12);
    const v0 = 1.04 * Math.sqrt(2 * G * lerp(H_MIN, H_MAX, q) * (1 + 0.12 * sp * q));
    if (a && -a.vA[1] > v0 * 1.12) { pk = null; return false; }
    return true;
  }
  // the hip rise a flick of power p plans for (v3)
  function jumpRise(p) { const q = (clamp(p, 0.25, 1) - 0.25) / 0.75; return lerp(H_MIN, H_MAX, q) * (1 + 0.12 * clamp(Math.abs(vAct) / VMAX, 0, 1.12) * q); }
  // In the air: a drop of more than ~170 px while moving rolls out of the landing (from ~60 ms before touch-down);
  // a hand within ~25 px of the top edge of a wall in front (one to hang from, not a top to land on) grabs it
  function pkAirMoves(cx, cy, vx, vU, gB) {
    if (mode !== 'walk' || airT < 0.08) return false;
    const drop = airTop - gB - STAND_H;
    if (vU < 0 && drop > 170 && Math.abs(vx) >= 100 && airTL < 0.07 && Math.abs(wrapPi(airRot)) < 0.9) {
      const dir = sgn(vx);
      if (dir !== face) { face = dir; flipT = 0.3; }
      const tx_ = (px[AA] + px[AB]) / 2 + vx * airTL;
      if (pkBegin('roll', { fx: tx_, top: gB, o: null }, { rise: 0, depth: 0, farRise: 0 })) { pk.camH = undefined; return true; }
    }
    if (airT < 0.12) return false;
    for (const o of nearObs) {
      const fx = face > 0 ? o.x0 : o.x1, under = groundUnder(fx - face * 30, Math.max(py[AA], py[AB]), 20);
      const rise = o.top - under;
      if (rise < 150 || rise > 340) continue;
      for (const h of [HA, HB]) {
        const dx = (px[h] - fx) * face, dy = py[h] + o.top;
        // the hand at the edge: just in front of the face or over its corner, within 25 px of the top
        if (dx > -26 && dx < 12 && Math.abs(dy) < 25) {
          const f = pkFrameOf(o, face);
          if (pkBegin('hang', f, { rise, depth: o.x1 - o.x0, farRise: Math.max(0, o.top - groundAt((face > 0 ? o.x1 : o.x0) + face * 70, 50)) })) {
            pk.name = 'grab';
            return true;
          }
        }
      }
    }
    return false;
  }
  // the cat leap takes off from the far foot: swap if the near one is the one down
  function catSwap() { return py[AA] > py[AB] + 2; }

  // ---------- parkour (v5): moves, state ----------
  let pk = null;               // the keyed move under way, or null
  let stepMv = null;           // a step up / down the gait is taking: { name, t, from, to }
  let pkLast = null, pkCount = 0, pkLevel = 0;
  let upLast = null;           // the last StickInput up count acted on (left stick pushed up from the middle)
  // the names the HUD and the contract use (the motion design's plans have their own); a brace is a stance, not a move
  const PK_NAME = { mantleLow: 'mantle', mantleHigh: 'mantle', jumpGrab: 'grab', brace: null };
  const pkName = n => (n in PK_NAME ? PK_NAME[n] : n);
  function pkDone(name, ok) { pkCount++; pkLast = { move: pkName(name), t: performance.now() / 1000, ok: ok !== false }; }
  // the gait's steps up and down (rise 18..52) as moves: from when the hips start to rise / sink to when they are there
  function trackSteps(dt) {
    const onFoot = phase === 'up' && jst === 0 && !pk && mode === 'walk';
    if (!onFoot) { stepMv = null; pkLevel = supS; return; }
    if (stepMv) {
      stepMv.t += dt;
      if (Math.abs(supS - stepMv.to) < Math.max(1.5, 0.15 * Math.abs(stepMv.to - stepMv.from))) { pkDone(stepMv.name, true); pkLevel = stepMv.to; stepMv = null; }
      else if (Math.abs(supT - stepMv.from) < 1 && Math.abs(supS - stepMv.from) < 3) { pkLevel = stepMv.from; stepMv = null; }   // turned back
      return;
    }
    if (Math.abs(supS - supT) < 0.5) { pkLevel = supT; return; }
    const dir = Math.abs(vCmd) > 5 ? sgn(vCmd) : face, ahead = gaitG(px[PELV] + dir * 50, 2, supS);
    if (Math.abs(ahead - pkLevel) >= STEP_MIN && Math.abs(supT - pkLevel) > 2) {
      stepMv = { name: ahead > pkLevel ? 'stepUp' : 'stepDown', t: 0, from: pkLevel, to: ahead };
    }
  }
  // what he could do with the obstacle ahead (the HUD's hint)
  function canDo(o, rise, dist) {
    const fast = Math.abs(vAct) >= KONG_V;
    if (rise < STEP_MIN) return 'none';
    if (rise <= STEP_MAX) return 'step';
    if (o.x1 - o.x0 <= THIN_D) return fast && rise <= KONG_MAX ? 'kong' : rise <= MANTLE_MAX ? 'precision' : rise <= REACH_MAX ? 'jumpGrab' : 'none';
    if (rise <= MANTLE_MAX) return fast && rise >= KONG_MIN && rise <= KONG_MAX && o.kind !== 'ledge' ? 'kong' : 'mantle';
    if (rise <= REACH_MAX) return 'jumpGrab';
    return 'none';
  }
  function nearInfo() {
    if (mode !== 'walk' || phase !== 'up') return null;
    const L = obstacles();
    if (!L.length) return null;
    const dir = face, x = px[PELV], from = pk && Number.isFinite(pk.from) ? pk.from : supS;
    let best = null, bd = 0;
    for (const o of L) {
      const d = ((dir > 0 ? o.x0 : o.x1) - x) * dir;
      if (d < -4 || d > 400 || o.top - from < STEP_MIN || (dir > 0 ? o.x1 <= x : o.x0 >= x)) continue;
      if (!best || d < bd) { best = o; bd = d; }
    }
    if (!best) return null;
    const rise = best.top - from;
    return { id: best.id, kind: best.kind, rise: Math.round(rise), dist: Math.max(0, Math.round(bd)), can: canDo(best, rise, bd) };
  }
  // the surface under his feet, and the obstacle he stands or hangs on
  function pkGround() {
    if (pk) {
      const c = pk.contacts || {}, f = c.fA || c.fB;
      if (pk.hold === 'hang' || f === 'face') pk.ground = pk.top - pk.rise;
      else if (f === 'top') pk.ground = pk.top;
      else if (f === 'floor') pk.ground = pk.pl && pk.pl.M.terrain === 'flat' ? pk.top : pk.top - pk.rise;
      else if (f === 'farFloor') pk.ground = pk.top - pk.farRise;
      if (!Number.isFinite(pk.ground)) pk.ground = pk.from;
      return Math.max(0, pk.ground);
    }
    if (phase === 'up' && jst !== 3) {
      // on foot: the surface a planted foot stands on (nearest the hips' support), else that support
      let g = supT, best = Infinity;
      for (const k of [0, 1]) if (!ftSw[k] && Math.abs(ftLo[k] - supS) < best) { best = Math.abs(ftLo[k] - supS); g = ftLo[k]; }
      return nearObs.length ? g : 0;
    }
    return groundUnder(px[PELV], Math.max(py[AA], py[AB]), 10);
  }
  function pkOn() {
    if (pk) { const c = pk.contacts || {}; return pk.o && (pk.hold === 'hang' || c.hA === 'top' || c.fA === 'top' || c.fB === 'top') ? pk.o.id : null; }
    const g = pkGround();
    if (g < 1) return null;
    for (const o of obstacles()) if (Math.abs(o.top - g) < 2 && o.x1 >= px[PELV] - 12 && o.x0 <= px[PELV] + 12) return o.id;
    return null;
  }
  function parkourState() {
    const g = pkGround();
    const mv = pk ? pkName(pk.name) : stepMv ? stepMv.name : null;
    return {
      move: mv,
      phase: mv && pk ? pk.phase : mv && stepMv ? (stepMv.name === 'stepUp' ? 'rise' : 'sink') : null,
      t: mv && pk ? pk.t : mv && stepMv ? stepMv.t : 0,
      ground: Math.round(g * 10) / 10, on: pkOn(), near: nearInfo(),
      last: pkLast ? Object.assign({}, pkLast) : null, count: pkCount,
    };
  }
  // tests: stand him at world x on whatever surface is there, still, in walk mode
  function teleport(x) {
    x = Number(x);
    if (!Number.isFinite(x)) return getState();
    if (mode === 'fight') leaveFight();
    fightW = 0; sceneMix = 0; mode = 'walk'; modeT = 0;
    pk = null; stepMv = null; jst = 0; jT = 0; jQueue = 0; jCool = 0; landC = 0; landHold = 0; hardT = 0; landJudgeT = 0;
    phase = 'up'; phaseT = 0; strength = 1; fallDir = null; flipT = 0; lieT = 0; riseStage = 0; kneelAmt = 0; slipT = 0; fallToneT = 0;
    stopState = 0; stopT = 0; skidAmt = 0; stumbleAmt = 0; catchT = 0; catchCount = 0; catchCool = 0; overT = 0; graceT = GRACE; leanArmed = false;
    tuck = 0; reach = 0; airW = 0; spinL = 0; blendT = 0; wallAt = null;
    vCmd = 0; vAct = 0; aCmd = 0; des = 0;
    jLastCount = input.jc; upLast = input.upc;
    resetPose(x);
    pkLevel = supS;
    camX = x; camB = supS; camY = supS; parts.length = 0; trail.length = 0;
    return getState();
  }
  function startDrop() {
    jst = 3; jT = 0; jPow = 0.25; jGoalH = 0; jV0 = 0; jSwing = -1; jQueue = 0; jDrop = true;
    catchT = 0; catchCount = 0; stopState = 0; stopT = 0; hardT = 0; landC = 0; landHold = 0;
    const [, cyc, vcx] = comVel();
    jVx = vcx; jComOff = -cyc + py[PELV];
    airT = 0; airMaxH = -py[PELV] - supS - STAND_H; airR = 0; airW = 0; spinL = 0; tuck = 0; reach = 0;
    flipHeld = false; flipTried = false; flipLock = true;   // a lean he was running with doesn't flip him
    airSp = clamp(Math.abs(jVx) / VMAX, 0, 1.12); airLeanP = 0.02;
    airTorsoPrev = torsoAngle(); airTorso = airTorsoPrev; airTh0 = 0;
    airR = airRot = -face * (airTorsoPrev - face * airLeanP);
    takeX = (px[TA] + px[TB]) / 2; jG0 = supS; airTop = -py[PELV];
    vAct = vcx;
    startBlend(0.15);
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
    // back outdoors: if the stance took him into a block's span, he stands just clear of it (v5)
    const o = obstacles().find(q => q.x1 > px[PELV] - 22 && q.x0 < px[PELV] + 22);
    if (o) {
      const dx = (px[PELV] - (o.x0 + o.x1) / 2 < 0 ? o.x0 - 24 : o.x1 + 24) - px[PELV];
      for (let i = 0; i < N; i++) { px[i] += dx; ox[i] += dx; }
    }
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
    const ready = phase === 'up' && jst === 0 && modeT >= 0.25 && !pk && supS < 1 && (!nearObs.length || groundAt(px[PELV], 24) < 1);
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
  // friction of point i on the ground (much stronger for a limp body sliding on the ground)
  function groundFr(i) {
    if (phase !== 'fallen') return FRIC[i];
    if (slipT > 0 && i >= AA && i <= TB && i !== KB) return 0.02;   // feet sliding out
    return Math.max(FRIC[i], 0.2);
  }
  function step(dt) {
    // hit-stop: the whole sim (bag included) holds still for a beat after a landed punch
    if (hitStop > 0) { hitStop = Math.max(0, hitStop - dt); return; }
    recordFists(fightW > 0 && phase === 'up');
    simTime += dt;
    phaseT += dt;
    updateNear();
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
        if (input.jc > jLastCount && dropGuard > 0) { /* the stick coming back up after a drop: not a jump */ }
        else if (input.jc > jLastCount && pk) pkJumpInput(input.jp);   // v5: a move / hold decides
        else if (input.jc > jLastCount && up && (jst === 0 || jst === 4)) { jQueue = 0.4; jQueuePow = input.jp; }
        // a flick just before touchdown (late in the descent) is kept and fires after the landing
        else if (input.jc > jLastCount && up && jst === 3 && airT > jV0 / G && airTL < 0.3) { jQueue = airTL + 0.45; jQueuePow = input.jp; }
        jLastCount = input.jc;
      }
    }
    jQueue = Math.max(0, jQueue - dt);
    if (pk) jQueue = 0;
    if (jQueue > 0 && up && (jst === 0 || (jst === 4 && jT > 0.12)) && jCool <= 0 && strength > 0.9) { jQueue = 0; startJump(jQueuePow); }
    // ---- parkour (v5): a move or a hold drives the body; on foot, its triggers ----
    if (dropGuard > 0) dropGuard = input.cy <= -0.35 ? 0.2 : dropGuard - dt;
    thinGrace = Math.max(0, thinGrace - dt); catNo = Math.max(0, catNo - dt);
    pkTriggers();
    if (pk && moveStep(dt)) return;
    if (jst === 1 || jst === 2) {
      jT += dt;
      // (the push starts from the hip height above the surface he stands on: a jump off a box top isn't yanked upward)
      if (jst === 1 && jT >= jLoadDur) { jst = 2; jT = 0; jH0 = -py[PELV] - supS; jPushLean0 = torsoAngle() * face; startBlend(0.03); }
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
    // a face he can't step onto: he slows to a stop in front of it (v5)
    wallBrake(up && !fAny && (jst === 0 || jst === 4));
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
    cad = (0.6 + 0.75 * Math.pow(s, 0.7) + 0.33 * runB * runB * (1 - 0.6 * sprintB)) * (1 - 0.14 * relG) / strideK * (1 + 0.25 * stumbleAmt) * (1 - 0.8 * skidAmt);
    contactD = clamp(lerp(0.62, 0.36, smooth(runB / 0.7)) - 0.085 * sprintB + 0.05 * backG - 0.03 * fwdG, 0.24, 0.68);
    lift = lerp(6 + 22 * s, 28, runB) * (1 + 0.3 * sprintB) * (1 + 0.25 * fwdG - 0.3 * backG) * (1 - 0.3 * crouch);
    if (gaitAmt > 0.02) phi = (phi + cad * dt) % 1;

    // ---- muscle strength, lying, getting up ----
    let sT = 1;
    if (phase === 'fallen') {
      sT = 0;
      // the lying time starts once he is actually down and nearly still
      if (-py[PELV] - groundUnder(px[PELV], py[PELV], 14) < 42 && Math.abs(vx) < 40) lieT += dt;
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
        // he gets up on whatever he is lying on
        supS = supT = groundUnder(px[PELV], py[PELV], 14); ftLo[0] = ftLo[1] = supS;
        riseStage = 0; riseStageT = 0; riseLean = clamp(ta, -PI, PI); riseH = Math.max(-py[PELV] - supS, 8);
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
    // ---- terrain: the surface carrying him (a step up / down raises / lowers the hips as he goes) ----
    if (up && (jst === 0 || jst === 4) && !fAny) {
      supT = supportTarget();
      supS += (supT - supS) * Math.min(1, dt * 14);
    }
    trackSteps(dt);
    gaitCommit = true;
    computeTargets();
    gaitCommit = false;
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
    const obs = nearObs.length > 0;        // blocks nearby: the world's collisions, else just the floor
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
      if (obs) worldContacts();
      else for (let i = 0; i < N; i++) {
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
    if (obs) worldFriction(groundFr);
    else for (let i = 0; i < N; i++) {
      if (!contact[i] && py[i] < -RAD[i] - 0.5) continue;
      const fr = groundFr(i);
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

    hipLP += (-py[PELV] - supS - hipLP) * Math.min(1, dt * 5);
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
      else if (Math.abs(ta) > 1.4 || -py[PELV] - supS < Math.max(12, hipTarget() - 44)) fall(ta * face > 0 ? 'forward' : 'back');
      balance += (clamp(show, 0, 1) - balance) * Math.min(1, dt * 12);
    } else {
      balance = phase === 'fallen' ? 1 : balance + (0 - balance) * Math.min(1, dt * 4);
    }
    // walked out over a drop deeper than a step: he goes over the edge (v3 flight and landing rules)
    if (phase === 'up' && (jst === 0 || jst === 4) && mode === 'walk' && supS > 1 && nearObs.length && !pk) {
      const dir = Math.abs(vCmd) > 5 ? sgn(vCmd) : face;
      if (gndNear(px[PELV], 3) < supS - STEP_MAX && gndNear(px[PELV] - dir * 10, 2) < supS - STEP_MAX) startDrop();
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
    const ref = STAND_H - gaitAmt * (runB * 2 + (1 - runB) * 1.1);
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
      // v5 parkour
      parkour: parkourState(),
    };
  }

  // ---------- rendering ----------
  // Drawing only: reads the sim, never changes it. Each frame shows the body INTERPOLATED between the last two
  // 120 Hz physics states (rpx/rpy = before the last step, kept by frame(); px/py = after it), so motion is even
  // at 60, 90, 120 or 144 Hz. Static art (sky, parallax layers, ground, the obstacle faces in world.js) is
  // pre-rendered into offscreen canvases at the backing-store resolution and blitted unscaled at whole device
  // pixels: nearly free even for a CPU rasterizer, where big gradient fills and scaled or sub-pixel blits are what
  // cost. The backing-store resolution steps down when frames run long and back up when there is headroom.
  const canvas = document.getElementById('stage');
  const ctx = canvas ? canvas.getContext('2d', { alpha: false }) : null;
  let W = 0, H = 0, dpr = 1, camX = 0, camY = 0, camB = 0;
  const rpx = new Float64Array(N), rpy = new Float64Array(N);   // the state before the last physics step
  const ipx = new Float64Array(N), ipy = new Float64Array(N);   // the pose drawn this frame
  // the height the view is based on (world px above the floor): the surface he is on; a move or a hang by his hips;
  // in the air it only comes down (after him, off a ledge), never up with a jump
  function camBaseGoal() {
    if (mode !== 'walk') return 0;
    if (pk) return Math.max(0, Number.isFinite(pk.camH) ? pk.camH : -py[PELV] - STAND_H);
    if (jst === 3) {
      const gB = groundUnder(px[PELV] + vAct * 0.3, Math.max(py[AA], py[AB]), 14);
      return -(py[PELV] - oy[PELV]) / DT < -50 ? Math.min(camB, gB) : Math.min(camB, Math.max(gB, -py[PELV] - STAND_H));
    }
    if (phase !== 'up') return groundUnder(px[PELV], py[PELV], 14);
    return supS;
  }
  const trail = [];             // ghost silhouettes while flying fast: { x, y, age }
  let trailT = 0, lastRender = 0;
  const motionMQ = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const reduceMotion = () => !!(motionMQ && motionMQ.matches);
  const urlQ = (() => { try { return new URLSearchParams(location.search); } catch (e) { return null; } })();

  // ---- resolution: backing store = CSS size x dpr. levels[0] is the device's own ratio, at most 2 (a 3x store
  // costs 2.25x the pixels of 2x for little visible gain); lower levels trade sharpness for speed. ?rs=1.5 pins one.
  const rsPin = urlQ && Number(urlQ.get('rs')) >= 0.3 ? Math.min(Number(urlQ.get('rs')), 4) : 0;
  let levels = [1], lvl = 0;
  function setLevels() {
    const d = rsPin || clamp(window.devicePixelRatio || 1, 0.5, 2);
    levels = [d];
    if (!rsPin) for (const r of [1.75, 1.5, 1.25, 1, 0.85, 0.7]) if (r < d - 0.06) levels.push(r);
    lvl = Math.min(lvl, levels.length - 1);
  }
  function resize() {
    if (!canvas) return;
    const r = canvas.parentElement.getBoundingClientRect();
    setLevels();
    dpr = levels[lvl];
    W = Math.max(1, Math.round(r.width)); H = Math.max(1, Math.round(r.height));
    const bw = Math.max(1, Math.round(W * dpr)), bh = Math.max(1, Math.round(H * dpr));
    if (canvas.width !== bw) canvas.width = bw;
    if (canvas.height !== bh) canvas.height = bh;
    canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
  }

  // ---- frame pacing: stats for the FPS readout, and the resolution controller. It judges whole one-second windows
  // (never the frames right after a switch): under ~56 fps it steps the resolution down (far under: straight to about
  // the scale the shortfall suggests), and after a few windows at 58+ fps it tries one step up (a try that fails
  // doubles the wait before the next one). A switch is prepared over a few frames (setLevel / ensureGfx), no hitch.
  const perf = { fps: 0, ms: 0, js: 0, t: 0, n: 0, hist: new Float32Array(96), hi: 0 };
  const QC = { wt: 0, wn: 0, good: 0, wait: 3, phase: 0, before: 0, hold: 0, quiet: 0, probeT: -1e9, upTo: -1 };
  const bootMs = performance.now();
  function pace(nowMs, dtMs, jsMs) {
    perf.hist[perf.hi] = dtMs; perf.hi = (perf.hi + 1) % perf.hist.length;
    perf.js += (jsMs - perf.js) * 0.05;
    perf.t += dtMs; perf.n++;
    if (perf.t >= 500) { perf.fps = perf.n * 1000 / perf.t; perf.ms = perf.t / perf.n; perf.t = 0; perf.n = 0; }
    if (rsPin || !(dtMs > 0) || dtMs > 250 || nowMs - bootMs < 1500 || stage || nowMs < QC.quiet) { QC.wt = 0; QC.wn = 0; return; }
    QC.wt += dtMs; QC.wn++;
    if (QC.wt < 1000) return;
    const fps = QC.wn * 1000 / QC.wt;
    QC.wt = 0; QC.wn = 0;
    if (QC.phase === 1) {                       // the first window after a step down
      QC.phase = 0;
      // no gain at all, with rock-steady frames: a display slower than ~56 Hz, not a slow device; go back up
      if (fps < QC.before * 1.03 && lvl > 0 && steadyFrames()) { QC.hold = nowMs + 30000; setLevel(lvl - 1); return; }
    }
    if (fps < 56.5) {
      QC.good = 0;
      if (lvl < levels.length - 1 && nowMs > QC.hold) {
        if (nowMs - QC.probeT < 15000) QC.wait = Math.min(QC.wait * 2, 32);   // the last step up didn't hold
        QC.phase = 1; QC.before = fps;
        let to = lvl + 1;              // far too slow: straight to about the scale the shortfall suggests
        if (fps < 38) { const want = levels[lvl] * Math.sqrt(Math.max(fps, 5) / 60); while (to < levels.length - 1 && levels[to] > want) to++; }
        setLevel(to);
      }
    } else {
      if (QC.phase === 2) QC.phase = 0;
      if (lvl === QC.upTo && nowMs - QC.probeT > 20000) { QC.wait = 3; QC.upTo = -1; }   // the last step up has held
      QC.good = fps >= 58.5 ? QC.good + 1 : 0;
      if (QC.good >= QC.wait && lvl > 0) { QC.good = 0; QC.phase = 2; QC.probeT = nowMs; QC.upTo = lvl - 1; setLevel(lvl - 1); }
    }
  }
  function steadyFrames() {    // the last ~96 frame intervals all about the same length
    const a = Array.from(perf.hist).filter(v => v > 0).sort((x, y) => x - y);
    return a.length > 40 && a[Math.floor(a.length * 0.9)] - a[Math.floor(a.length * 0.1)] < 2.5;
  }
  function setLevel(i) {
    i = clamp(i, 0, levels.length - 1);
    if (i === lvl || !canvas) { stage = null; return; }
    const G0 = Math.round(H * 0.7), bs = clamp((G0 * 0.6) / 170, 0.5, 2.4), T = {};
    stage = { lvl: i, size: `${W}x${H}`, T, jobs: gfxJobs(T, levels[i], G0, bs) };
  }

  // FPS readout: backtick toggles it, ?fps starts with it on
  let showFps = !!(urlQ && urlQ.has('fps'));
  addEventListener('keydown', (e) => {
    if (e.code !== 'Backquote' && e.key !== '`') return;
    const t = e.target, tag = t && t.tagName ? String(t.tagName).toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable)) return;
    if (!e.repeat) showFps = !showFps;
  });
  function drawFps() {
    const txt = `${Math.round(perf.fps)} fps · ${perf.ms.toFixed(1)} ms · js ${perf.js.toFixed(1)} · ×${+dpr.toFixed(2)}${rsPin ? ' pin' : ''}`;
    ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    const tw = Math.ceil(ctx.measureText(txt).width), gw = 96, bw = tw + gw + 18, x = W - bw - 4, y = 4;
    ctx.fillStyle = 'rgba(10,14,20,0.78)'; ctx.fillRect(x, y, bw, 18);
    ctx.fillStyle = '#dfe7ee'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(txt, x + 6, y + 9.5);
    // the last 96 frame intervals (bar height: 0..50 ms), with the 60 fps line
    const gx = x + tw + 12, n = perf.hist.length;
    ctx.fillStyle = 'rgba(255,255,255,0.25)'; ctx.fillRect(gx, y + 16 - 16.7 * 0.28, gw, 1);
    ctx.beginPath();
    for (let k = 0; k < n; k++) {
      const v = Math.min(50, perf.hist[(perf.hi + k) % n]), hgt = Math.max(1, v * 0.28);
      ctx.rect(gx + k, y + 16 - hgt, 1, hgt);
    }
    ctx.fillStyle = '#7ee0a0'; ctx.fill();
  }

  const hash = i => { const s = Math.sin(i * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
  const FONT = '"Bricolage Grotesque", system-ui, sans-serif';
  function rng(seed) {        // small seeded PRNG (mulberry32) for the generated scenery
    let a = seed >>> 0;
    return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  function mkCanvas(w, h) { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; }

  // ---- outdoor scenery, cached. One sun at the upper right lights everything (world.js lights the blocks from
  // there too). Back to front: sky + sun, clouds, far hills, a skyline, nearer blocks, the park; each layer lighter
  // and bluer with distance and hazier toward its base, so the course and the dark runner read on top.
  const HORIZON = '#c8e9f8';
  const LAYERS = [
    { p: 0.05, back: true, top: 0.08, kind: 'clouds', seed: 11 },
    { p: 0.05, back: true, kind: 'hills', seed: 23, col: '#b8dff3', amp: 40, base: 14, haze: 0.25 },
    { p: 0.05, back: true, kind: 'skyline', seed: 37, col: '#a9d4ed', win: 'rgba(226,243,252,0.4)', hMin: 40, hMax: 132, haze: 0.42 },
    { p: 0.16, kind: 'blocks', seed: 51, col: '#93c5e5', win: 'rgba(66,128,176,0.16)', hMin: 30, hMax: 92, haze: 0.4 },
    { p: 0.36, kind: 'park', seed: 67, col: '#74b0d7', hi: '#88bfe2', lo: '#67a3cd', trunk: '#5f99c3', haze: 0.34 },
  ];
  const GFX = { key: '', back: null, backTop: 0, ground: null, tiles: [], blob: null, puff: null, labels: new Map(), TW: 0, buildMs: 0 };
  // a vertical gradient painted as a one-pixel column stretched sideways (a big gradient fill rasterizes ~8x slower)
  function vGrad(g, x, y, w, h, stops) {
    h = Math.max(1, Math.round(h));
    const col = mkCanvas(1, h), cg = col.getContext('2d'), gr = cg.createLinearGradient(0, 0, 0, h);
    for (const [t, c] of stops) gr.addColorStop(t, c);
    cg.fillStyle = gr; cg.fillRect(0, 0, 1, h);
    g.drawImage(col, 0, 0, 1, h, x, y, w, h);
  }
  function wrapDraw(tw, x, w, fn) { fn(x); if (x + w > tw) fn(x - tw); if (x < 0) fn(x + tw); }
  function circ(g, x, y, r) { g.moveTo(x + r, y); g.arc(x, y, r, 0, TAU); }
  function hazeOver(g, tw, th, k, amt, from) {
    g.globalCompositeOperation = 'source-atop';
    const y0 = Math.max(0, Math.floor(th - from * k));
    vGrad(g, 0, y0, tw, th - y0, [[0, 'rgba(200,233,248,0)'], [1, `rgba(200,233,248,${amt})`]]);
    g.globalCompositeOperation = 'source-over';
  }
  // one seamless tile of a layer, in device px (k = device px per world px at the base scale); the base line is the
  // tile's bottom edge. Returns { cv, foot } (foot: the colour below the base, for when the view rises)
  function buildTile(L, tw, k, skyH) {
    const r = rng(L.seed);
    if (L.kind === 'clouds') {
      const th = Math.round(skyH * 0.5), cv = mkCanvas(tw, th), g = cv.getContext('2d');
      const n = Math.max(3, Math.round(tw / (260 * k)));
      for (let i = 0; i < n; i++) {
        const cx = (i + 0.15 + r() * 0.7) * tw / n, cy = th * (0.2 + r() * 0.65);
        if (r() < 0.4) {                                  // a long thin streak
          const len = (70 + r() * 110) * k, hh = (3 + r() * 3) * k;
          wrapDraw(tw, cx - len / 2, len, (X) => {
            g.fillStyle = 'rgba(255,255,255,0.5)'; g.beginPath();
            g.moveTo(X - len / 2 + hh, cy - hh); g.lineTo(X + len / 2 - hh, cy - hh); g.arc(X + len / 2 - hh, cy, hh, -PI / 2, PI / 2);
            g.lineTo(X - len / 2 + hh, cy + hh); g.arc(X - len / 2 + hh, cy, hh, PI / 2, PI * 1.5); g.fill();
          });
          continue;
        }
        const s = (0.42 + r() * 0.4) * k, bw = (70 + r() * 50) * s, pf = [];
        for (let j = 0, m = 2 + Math.floor(r() * 3); j < m; j++) pf.push([(-0.5 + (j + 0.5) / m) * bw * 0.8 + (r() - 0.5) * 8 * s, (11 + r() * 13) * s]);
        const draw = (X) => {
          for (const [col, dy] of [['rgba(214,236,250,0.95)', 2.4 * s], ['rgba(255,255,255,0.96)', 0]]) {
            g.fillStyle = col; g.beginPath();
            const x0 = X - bw / 2, by = cy + dy, rr = 6 * s;
            g.moveTo(x0 + rr, by + rr); g.arc(x0 + rr, by, rr, PI / 2, PI * 1.5); g.lineTo(x0 + bw - rr, by - rr); g.arc(x0 + bw - rr, by, rr, -PI / 2, PI / 2); g.closePath();
            for (const [ox, pr] of pf) circ(g, X + ox, by - rr * 0.4, pr);
            g.fill();
          }
        };
        wrapDraw(tw, cx - bw / 2 - 30 * s, bw + 60 * s, X => draw(X + bw / 2 + 30 * s));
      }
      return { cv, foot: null };
    }
    if (L.kind === 'hills') {
      const th = Math.round((L.base + L.amp * 1.3 + 8) * k), cv = mkCanvas(tw, th), g = cv.getContext('2d');
      const K = [1, 2, 3, 5, 8].map(n => [n, r() * TAU, (0.4 + r() * 0.6) / Math.sqrt(n)]);
      g.fillStyle = L.col; g.beginPath(); g.moveTo(0, th);
      const stp = Math.max(2, Math.round(3 * k));
      for (let x = 0; x <= tw + stp; x += stp) {
        let y = 0; for (const [n, ph, a] of K) y += Math.sin((Math.min(x, tw) / tw) * TAU * n + ph) * a;
        g.lineTo(Math.min(x, tw), th - (L.base + L.amp * clamp(0.55 + 0.4 * y, 0, 1.25)) * k);
      }
      g.lineTo(tw, th); g.closePath(); g.fill();
      hazeOver(g, tw, th, k, L.haze, L.base + L.amp);
      return { cv, foot: HORIZON };
    }
    if (L.kind === 'skyline' || L.kind === 'blocks') {
      const near = L.kind === 'blocks';
      const th = Math.round((L.hMax + 30) * k), cv = mkCanvas(tw, th), g = cv.getContext('2d');
      const B = [];
      for (let x = 0; x < tw;) {
        const w = ((near ? 44 : 22) + r() * (near ? 70 : 44)) * k;
        const h = (L.hMin + Math.pow(r(), near ? 1.3 : 1.7) * (L.hMax - L.hMin)) * k;
        B.push({ x, w, h, v: r(), v2: r(), v3: r() });
        x += w + (r() < (near ? 0.45 : 0.25) ? (3 + r() * (near ? 26 : 8)) * k : 0);
      }
      for (const b of B) wrapDraw(tw, b.x, b.w, (X) => {
        const top = th - b.h;
        g.fillStyle = L.col;
        g.fillRect(Math.round(X), Math.round(top), Math.round(b.w), th);
        if (!near) {
          if (b.v < 0.18) g.fillRect(Math.round(X + b.w * (0.3 + 0.4 * b.v2)), Math.round(top - (14 + 20 * b.v3) * k), Math.max(1, Math.round(1.6 * k)), Math.round((14 + 20 * b.v3) * k));
          else if (b.v < 0.36) g.fillRect(Math.round(X + b.w * 0.18), Math.round(top - (6 + 12 * b.v2) * k), Math.round(b.w * 0.64), Math.round((6 + 12 * b.v2) * k) + 1);
          else if (b.v < 0.46) { g.beginPath(); g.moveTo(X, top + 1); g.lineTo(X + b.w / 2, top - (10 + 16 * b.v2) * k); g.lineTo(X + b.w, top + 1); g.fill(); }
        } else {
          // rooftop kit: a water tank on legs, or AC boxes, or a parapet
          if (b.v < 0.3 && b.w > 50 * k) {
            const tx0 = X + b.w * (0.2 + 0.4 * b.v2), tw0 = 16 * k, tl = 8 * k, ttop = top - tl - 20 * k;
            g.fillRect(Math.round(tx0 + 2 * k), Math.round(top - tl), Math.max(1, Math.round(1.6 * k)), Math.round(tl));
            g.fillRect(Math.round(tx0 + tw0 - 3.6 * k), Math.round(top - tl), Math.max(1, Math.round(1.6 * k)), Math.round(tl));
            g.fillRect(Math.round(tx0), Math.round(ttop), Math.round(tw0), Math.round(20 * k));
            g.beginPath(); g.moveTo(tx0 - 1.5 * k, ttop + 1); g.lineTo(tx0 + tw0 / 2, ttop - 7 * k); g.lineTo(tx0 + tw0 + 1.5 * k, ttop + 1); g.fill();
          } else if (b.v < 0.6) {
            for (let j = 0, m = 1 + Math.floor(b.v2 * 3); j < m; j++) g.fillRect(Math.round(X + b.w * (0.12 + 0.28 * j)), Math.round(top - 7 * k), Math.round(11 * k), Math.round(7 * k) + 1);
          } else g.fillRect(Math.round(X - 1.5 * k), Math.round(top - 3 * k), Math.round(b.w + 3 * k), Math.round(3 * k) + 1);
        }
        // windows: a quiet grid (lit ones lighter on the skyline, darker panes on the near blocks)
        if (b.w > 20 * k && b.h > 30 * k && (near || b.v2 > 0.6)) {
          g.fillStyle = L.win;
          const cw = (near ? 9 : 6) * k, ch = (near ? 11 : 7) * k, ww = (near ? 4.6 : 2.4) * k, wh = (near ? 6 : 3) * k;
          const cols = Math.floor((b.w - 6 * k) / cw), rows = Math.floor((b.h - 14 * k) / ch);
          const x0 = X + (b.w - cols * cw) / 2 + (cw - ww) / 2;
          g.beginPath();
          for (let row = 0; row < rows; row++) for (let c = 0; c < cols; c++) {
            if (hash(b.x * 0.013 + row * 7.1 + c * 3.3 + L.seed) < (near ? 0.25 : 0.55)) continue;
            g.rect(Math.round(x0 + c * cw), Math.round(th - b.h + 8 * k + row * ch), Math.max(1, Math.round(ww)), Math.max(1, Math.round(wh)));
          }
          g.fill();
        }
        if (near) {   // the sun side of each block a touch lighter
          g.fillStyle = 'rgba(255,255,255,0.10)';
          g.fillRect(Math.round(X + b.w - Math.max(2, 5 * k)), Math.round(top), Math.max(2, Math.round(5 * k)), th);
        }
      });
      hazeOver(g, tw, th, k, L.haze, L.hMax * 0.8);
      return { cv, foot: near ? '#a4cfea' : '#b6dcf1' };
    }
    // the park: trees (round crowns and tall poplars), bushes, lamp posts; lit from the upper right
    const th = Math.round(96 * k), cv = mkCanvas(tw, th), g = cv.getContext('2d');
    const T = [];
    for (let x = 0; x < tw;) {
      const kind = r() < 0.1 ? 'lamp' : r() < 0.3 ? 'poplar' : 'tree';
      const s = 0.8 + r() * 0.4;
      T.push({ x, kind, s, v: r(), v2: r() });
      x += (kind === 'lamp' ? 36 : 44 + r() * 70) * s * k;
    }
    g.fillStyle = L.lo; g.beginPath();                 // a hedge along the base
    for (let x = 0; x < tw; x += 22 * k) {
      const rr = (6 + 5 * hash(x * 0.37 + 3)) * k;
      wrapDraw(tw, x - rr, rr * 2, X => circ(g, X + rr, th - rr * 0.3, rr));
    }
    g.fill();
    for (const t of T) {
      const s = t.s * k;
      if (t.kind === 'lamp') {
        wrapDraw(tw, t.x - 8 * s, 16 * s, (X) => {
          g.fillStyle = L.trunk;
          g.fillRect(Math.round(X - 1.1 * s), Math.round(th - 56 * s), Math.max(1, Math.round(2.2 * s)), Math.round(56 * s));
          g.fillRect(Math.round(X - 3.6 * s), Math.round(th - 59 * s), Math.round(7.2 * s), Math.round(3.4 * s));
        });
        continue;
      }
      const tall = t.kind === 'poplar';
      const cw = (tall ? 9 + 4 * t.v2 : 15 + 10 * t.v2) * s, ch = (tall ? 34 + 14 * t.v : cw * 1.7 / s) * (tall ? s : 1);
      const trunkH = (tall ? 10 : 12 + 6 * t.v2) * s, cy = th - trunkH - ch / 2;
      const crown = (X) => {
        g.beginPath();
        if (tall) { g.moveTo(X + cw, cy); g.ellipse(X, cy, cw, ch / 2, 0, 0, TAU); }
        else for (const [ox, oy, pr] of [[0, -0.25, 0.78], [-0.5, 0.12, 0.62], [0.5, 0.1, 0.64], [0, 0.3, 0.7]]) circ(g, X + ox * cw, cy + oy * ch * 0.7, pr * cw);
      };
      wrapDraw(tw, t.x - cw - 4, cw * 2 + 8, (X) => {
        g.fillStyle = L.trunk;
        g.beginPath(); g.moveTo(X - 2 * s, th); g.lineTo(X - 1.1 * s, th - trunkH - 4 * s); g.lineTo(X + 1.1 * s, th - trunkH - 4 * s); g.lineTo(X + 2 * s, th); g.fill();
        g.fillStyle = L.col; crown(X); g.fill();
        g.globalCompositeOperation = 'source-atop';     // light and shade only where the crown is
        g.fillStyle = L.hi; g.beginPath(); circ(g, X + cw * 0.55, cy - ch * 0.34, cw * 0.95); g.fill();
        g.fillStyle = L.lo; g.beginPath(); circ(g, X - cw * 0.6, cy + ch * 0.5, cw * 0.95); g.fill();
        g.globalCompositeOperation = 'source-over';
      });
    }
    hazeOver(g, tw, th, k, L.haze, 70);
    return { cv, foot: '#8cc1e2' };
  }
  // the far backdrop: sky, sun, clouds, hills and the skyline in ONE opaque tile (one slow parallax), so the whole
  // distance costs a single opaque blit per frame. Rows above row `top` are margin for the view rising. Built in
  // steps (jobs) so a resolution change can spread the work over frames.
  function backdropJobs(T, tw, bh, g0, k, top) {
    const h = bh + top + Math.round(30 * k), gy = g0 + top;   // gy: the horizon row
    const jobs = [() => {
      const cv = mkCanvas(tw, h), g = cv.getContext('2d', { alpha: false });
      vGrad(g, 0, 0, tw, gy, [[0, '#2680cc'], [0.4, '#40a6e4'], [0.8, '#8acdf0'], [1, HORIZON]]);
      g.fillStyle = HORIZON; g.fillRect(0, gy, tw, h - gy);
      T.back = cv;
    }];
    for (const L of LAYERS) {
      if (!L.back) continue;
      jobs.push(() => {
        const g = T.back.getContext('2d'), t = buildTile(L, tw, k, g0);
        g.drawImage(t.cv, 0, L.kind === 'clouds' ? Math.round(top + L.top * g0) : gy - t.cv.height);
        if (t.foot) { g.fillStyle = t.foot; g.fillRect(0, gy, tw, h - gy); }
      });
    }
    return jobs;
  }
  function buildGround(bw, hd, k) {
    const cv = mkCanvas(bw, hd), g = cv.getContext('2d', { alpha: false });
    vGrad(g, 0, 0, bw, hd, [[0, '#243342'], [0.5, '#1a2531'], [1, '#131b24']]);
    // the path's edge: a lit lip, its face and the shade under it
    const lip = Math.max(2, Math.round(2.4 * k));
    g.fillStyle = '#eef4f8'; g.fillRect(0, 0, bw, lip);
    g.fillStyle = '#8ea3b6'; g.fillRect(0, lip, bw, Math.max(1, Math.round(1.2 * k)));
    vGrad(g, 0, lip, bw, 9 * k, [[0, 'rgba(0,0,0,0.32)'], [1, 'rgba(0,0,0,0)']]);
    return cv;
  }
  // the sun with its glow, drawn at a fixed place on screen (at infinity: no parallax), upper right
  function buildSun(k) {
    const R = Math.max(6, 20 * k), G = Math.ceil(R * 4.2), cv = mkCanvas(2 * G, 2 * G), g = cv.getContext('2d');
    const rg = g.createRadialGradient(G, G, R * 0.6, G, G, G);
    rg.addColorStop(0, 'rgba(255,248,226,0.62)'); rg.addColorStop(0.4, 'rgba(255,246,222,0.18)'); rg.addColorStop(1, 'rgba(255,246,222,0)');
    g.fillStyle = rg; g.fillRect(0, 0, 2 * G, 2 * G);
    g.fillStyle = '#fffbec'; g.beginPath(); g.arc(G, G, R, 0, TAU); g.fill();
    return cv;
  }
  // soft round sprites: a contact-shadow blob and a dust puff (drawn scaled; both small on screen)
  function blobSprite(rgb, a) {
    const cv = mkCanvas(64, 64), g = cv.getContext('2d');
    const rg = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    rg.addColorStop(0, `rgba(${rgb},${a})`); rg.addColorStop(0.55, `rgba(${rgb},${a * 0.55})`); rg.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = rg; g.fillRect(0, 0, 64, 64);
    return cv;
  }
  // the jobs that build every cached piece for resolution d into target (one job = one piece)
  function gfxJobs(T, d, G0, bs) {
    const bw = Math.round(W * d), bh = Math.round(H * d), k = bs * d;
    T.TW = Math.round(Math.max(W + 64, 1500 * bs) * d);
    T.backTop = Math.round(60 * k);
    T.tiles = LAYERS.map(() => null);
    const jobs = backdropJobs(T, T.TW, bh, Math.round(G0 * d), k, T.backTop);
    LAYERS.forEach((L, i) => { if (!L.back) jobs.push(() => { T.tiles[i] = buildTile(L, T.TW, k, G0 * d); }); });
    jobs.push(() => { T.ground = buildGround(bw, Math.max(4, Math.ceil((H - G0) * d) + 2), k); T.sun = buildSun(k); });
    return jobs;
  }
  let stage = null;            // a resolution change being prepared: { lvl, size, T, jobs }
  function ensureGfx(G0, bs) {
    const size = `${W}x${H}`;
    if (stage && stage.size !== size) stage = null;
    if (stage) {
      if (stage.jobs.length) stage.jobs.shift()();          // one piece per frame: no hitch
      else {                                                // all built: switch the canvas and the caches together
        lvl = stage.lvl; resize();
        Object.assign(GFX, stage.T); GFX.key = `${size}@${dpr}`; GFX.labels.clear(); stage = null;
        QC.quiet = performance.now() + 700; QC.wt = 0; QC.wn = 0;
      }
    }
    const key = `${size}@${dpr}`;
    if (GFX.key === key) return;
    // first frame or a new size: everything now
    const t0 = performance.now();
    for (const j of gfxJobs(GFX, dpr, G0, bs)) j();
    GFX.key = key; GFX.labels.clear();
    if (!GFX.blob) { GFX.blob = blobSprite('8,14,22', 0.5); GFX.puff = blobSprite('236,240,243', 0.9); }
    GFX.buildMs = performance.now() - t0;
  }
  // a ground label (distance marker), cached as a sprite at the current resolution
  function labelSprite(text, big, fs) {
    const key = text + (big ? '!' : '') + fs;
    let s = GFX.labels.get(key);
    if (s) return s;
    if (GFX.labels.size > 120) GFX.labels.clear();
    const font = `${big ? 800 : 600} ${Math.round(fs * dpr)}px ${FONT}`;
    const m = (GFX.mctx || (GFX.mctx = mkCanvas(4, 4).getContext('2d')));
    m.font = font;
    const tw = Math.ceil(m.measureText(text).width) + 2, th = Math.ceil(fs * dpr * 1.3) + 2;
    const cv = mkCanvas(tw, th), g = cv.getContext('2d');
    g.font = font; g.textAlign = 'center'; g.textBaseline = 'top';
    g.fillStyle = big ? ACCENT : 'rgba(214,226,236,0.62)';
    g.fillText(text, tw / 2, 1);
    s = { cv, w: tw, h: th };
    GFX.labels.set(key, s);
    return s;
  }

  // integer device-pixel origin of this frame: world x = 0 and the floor line (so cached art lands on whole pixels)
  let devOX = 0, devGY = 0;
  function drawBackground(S, gY, G0, bs, shx, shy) {
    const bw = Math.round(W * dpr), bh = Math.round(H * dpr);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const lift = gY - G0;                 // how far the floor line has slid down (the view rose with him)
    const skyRows = Math.min(bh, Math.max(1, Math.round((gY + shy) * dpr) + 2));
    const TW = GFX.TW, B = GFX.back;
    {
      const off = camX * 0.05 * bs * dpr - shx * dpr, x0 = -(((Math.round(off) % TW) + TW) % TW);
      const sy = clamp(GFX.backTop - Math.round((lift * 0.07 + shy) * dpr), 0, B.height - skyRows);
      for (let x = x0; x < bw; x += TW) {
        const sx0 = x < 0 ? -x : 0, w = Math.min(TW - sx0, bw - Math.max(x, 0));
        if (w > 0) ctx.drawImage(B, sx0, sy, w, skyRows, Math.max(x, 0), 0, w, skyRows);
      }
      const sun = GFX.sun;
      if (sun) ctx.drawImage(sun, Math.round((W * 0.8 + shx) * dpr - sun.width / 2), Math.round((G0 * 0.2 + shy) * dpr - sun.height / 2));
    }
    for (let i = 0; i < LAYERS.length; i++) {
      const L = LAYERS[i], T = GFX.tiles[i];
      if (!T) continue;
      const off = camX * L.p * bs * dpr - shx * dpr;
      const x0 = -(((Math.round(off) % TW) + TW) % TW);
      const y = Math.round((G0 + lift * L.p * 1.4 + shy) * dpr) - T.cv.height;
      if (y > bh) continue;
      for (let x = x0; x < bw; x += TW) ctx.drawImage(T.cv, x, y);
      if (T.foot && y + T.cv.height < skyRows) {   // the view rose above the layer's base: carry it down
        ctx.fillStyle = T.foot; ctx.fillRect(0, y + T.cv.height, bw, skyRows - y - T.cv.height);
      }
    }
    ctx.restore();
  }

  function drawGround(S, gY) {
    const bw = Math.round(W * dpr), bh = Math.round(H * dpr);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (devGY < bh) {
      ctx.drawImage(GFX.ground, 0, devGY);
      const below = devGY + GFX.ground.height;
      if (below < bh) { ctx.fillStyle = '#131b24'; ctx.fillRect(0, below, bw, bh - below); }
    }
    ctx.restore();
    if (gY > H) return;
    const left = camX - W / 2 / S, right = camX + W / 2 / S;
    // speckle (world-fixed: it streams past at speed)
    ctx.fillStyle = 'rgba(200,220,236,0.07)';
    ctx.beginPath();
    for (let i = Math.floor(left / 23) - 1; i <= right / 23 + 1; i++) {
      const sx = (i * 23 - camX) * S + W / 2;
      ctx.rect(sx, gY + (9 + hash(i) * 46) * S, 2 * S, 2 * S);
      if (hash(i + 0.5) > 0.6) ctx.rect(sx + 9 * S, gY + (14 + hash(i + 7) * 60) * S, 3 * S, 1.5 * S);
    }
    ctx.fill();
    // distance markers every 100 world px (1 m), the big ones every 5 m
    const fs = Math.round(clamp(11 * S, 10, 15));
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    for (let m = Math.floor(left / 100) * 100; m <= right + 100; m += 100) {
      const sx = Math.round(m * S * dpr + devOX);
      const big = m % 500 === 0;
      const tl = Math.round((big ? 15 : 8) * S * dpr), tw = Math.max(1, Math.round(1.6 * dpr));
      ctx.fillStyle = big ? ACCENT : 'rgba(214,226,236,0.42)';
      ctx.fillRect(sx - (tw >> 1), devGY + Math.round(3 * S * dpr), tw, tl);
      const lab = labelSprite(String(m / 100), big, fs);
      ctx.drawImage(lab.cv, sx - (lab.w >> 1), devGY + Math.round((big ? 20 : 13) * S * dpr));
    }
    ctx.restore();
  }

  // ---- the runner: an athletic silhouette around the 13 sim points. Tapered limbs with rounded joints, a torso
  // with chest, back and hips that turns with his facing, neck, hands, shoes; the far limbs a lighter slate for depth.
  const INK = '#14181d', INK_FAR = '#3d4652', INK_EDGE = '#2c343e';
  const SHOE_FAR = '#b4471d', SOLE = '#f3eee6', SOLE_FAR = '#a29b92';
  // torso outline along the spine (t: 0 pelvis .. 1 neck): [t, front, back] half-widths, world px
  const TORSO = [[-0.08, 6.4, 7.0], [0.06, 8.0, 9.8], [0.24, 7.4, 8.4], [0.42, 7.4, 7.2], [0.6, 9.4, 7.9], [0.76, 10.6, 9.0], [0.9, 9.6, 9.0], [1.0, 5.8, 6.2]];
  const SX = new Float64Array(N), SY = new Float64Array(N);
  const tPts = new Float64Array(TORSO.length * 4);
  // capsule from (x0,y0,r0) to (x1,y1,r1); every shape is wound clockwise so one fill() unites them
  function capsule(c, x0, y0, r0, x1, y1, r1) {
    const dx = x1 - x0, dy = y1 - y0, d = Math.hypot(dx, dy);
    if (d <= Math.abs(r0 - r1) + 0.01) { const big = r0 >= r1; circ(c, big ? x0 : x1, big ? y0 : y1, Math.max(r0, r1)); return; }
    const a = Math.atan2(dy, dx), t = Math.acos(clamp((r0 - r1) / d, -1, 1));
    c.moveTo(x0 + r0 * Math.cos(a + t), y0 + r0 * Math.sin(a + t));
    c.arc(x0, y0, r0, a + t, a + TAU - t);
    c.arc(x1, y1, r1, a - t, a + t);
    c.closePath();
  }
  // a limb segment with its sides bowed out (muscle): bP on the +normal side, bN on the -normal side, fullest at u
  function limb(c, x0, y0, r0, x1, y1, r1, bP, bN, u) {
    let dx = x1 - x0, dy = y1 - y0;
    const d = Math.hypot(dx, dy);
    if (d < 0.5) { circ(c, x0, y0, Math.max(r0, r1)); return; }
    dx /= d; dy /= d;
    const nx = -dy, ny = dx, a = Math.atan2(dy, dx);
    const rm = r0 + (r1 - r0) * u, mx = x0 + dx * d * u, my = y0 + dy * d * u;
    c.moveTo(x0 + nx * r0, y0 + ny * r0);
    c.arc(x0, y0, r0, a + PI / 2, a + PI * 1.5);
    c.quadraticCurveTo(mx - nx * (rm + 2 * bN), my - ny * (rm + 2 * bN), x1 - nx * r1, y1 - ny * r1);
    c.arc(x1, y1, r1, a - PI / 2, a + PI / 2);
    c.quadraticCurveTo(mx + nx * (rm + 2 * bP), my + ny * (rm + 2 * bP), x0 + nx * r0, y0 + ny * r0);
    c.closePath();
  }
  // which side of segment a->b (screen) the point (qx, qy) is on: +1 = the +normal side
  const sideOf = (ax, ay, bx, by, qx, qy) => ((-(by - ay)) * (qx - ax) + (bx - ax) * (qy - ay)) >= 0 ? 1 : -1;
  function legPath(c, k, a, tt, s) {
    // thigh (quads in front, hamstring behind) and shin (calf behind); front = the toe's side
    const fT = sideOf(SX[PELV], SY[PELV], SX[k], SY[k], SX[tt], SY[tt]);
    limb(c, SX[PELV], SY[PELV], 8.0 * s, SX[k], SY[k], 5.2 * s, (fT > 0 ? 1.6 : 0.9) * s, (fT > 0 ? 0.9 : 1.6) * s, 0.36);
    const fS = sideOf(SX[k], SY[k], SX[a], SY[a], SX[tt], SY[tt]);
    limb(c, SX[k], SY[k], 5.1 * s, SX[a], SY[a], 3.1 * s, (fS > 0 ? 0.3 : 2.1) * s, (fS > 0 ? 2.1 : 0.3) * s, 0.3);
  }
  function armPath(c, e, h, s, hand) {
    const shx = SX[NECK] + (SX[PELV] - SX[NECK]) * 0.075, shy = SY[NECK] + (SY[PELV] - SY[NECK]) * 0.075;
    limb(c, shx, shy, 5.4 * s, SX[e], SY[e], 3.8 * s, 0.9 * s, 0.9 * s, 0.38);
    limb(c, SX[e], SY[e], 3.9 * s, SX[h], SY[h], 2.7 * s, 0.75 * s, 0.6 * s, 0.25);
    if (hand) {   // a loose fist, a little longer than wide, along the forearm
      const dx = SX[h] - SX[e], dy = SY[h] - SY[e], d = Math.hypot(dx, dy) || 1, hx = SX[h] + dx / d * 2.6 * s, hy = SY[h] + dy / d * 2.6 * s;
      c.moveTo(hx + dx / d * 4.4 * s, hy + dy / d * 4.4 * s); c.ellipse(hx, hy, 4.4 * s, 3.5 * s, Math.atan2(dy, dx), 0, TAU);
    }
  }
  function torsoPath(c, s) {
    let ux = SX[NECK] - SX[PELV], uy = SY[NECK] - SY[PELV];
    const L = Math.hypot(ux, uy) || 1;
    ux /= L; uy /= L;
    const sg = faceS >= 0 ? 1 : -1, a = Math.min(1, Math.abs(faceS) * 1.15);
    const nx = -uy * sg, ny = ux * sg;            // toward his front
    const n = TORSO.length;
    for (let i = 0; i < n; i++) {
      const [t, f, b] = TORSO[i], m = (f + b) / 2, ff = (m + (f - m) * a) * s, bb = (m + (b - m) * a) * s;
      const cx = SX[PELV] + ux * L * t, cy = SY[PELV] + uy * L * t;
      tPts[4 * i] = cx + nx * ff; tPts[4 * i + 1] = cy + ny * ff; tPts[4 * i + 2] = cx - nx * bb; tPts[4 * i + 3] = cy - ny * bb;
    }
    // closed smooth outline through the points (midpoint quadratics), wound clockwise on screen
    const P = (j) => { j = ((j % (2 * n)) + 2 * n) % (2 * n); return j < n ? j * 4 : (2 * n - 1 - j) * 4 + 2; };   // front up, back down
    const cw = sg < 0;               // facing right, "front up, back down" runs counter-clockwise: walk it backwards
    const at = (j) => P(cw ? j : -j);
    const m = 2 * n;
    let i0 = at(0), i1 = at(1);
    c.moveTo((tPts[i0] + tPts[i1]) / 2, (tPts[i0 + 1] + tPts[i1 + 1]) / 2);
    for (let j = 1; j <= m; j++) {
      const p = at(j), q = at(j + 1);
      c.quadraticCurveTo(tPts[p], tPts[p + 1], (tPts[p] + tPts[q]) / 2, (tPts[p + 1] + tPts[q + 1]) / 2);
    }
    c.closePath();
  }
  // head: cranium plus a jaw toward his front; returns the eye position
  function headPath(c, s) {
    let vx = SX[HEAD] - SX[NECK], vy = SY[HEAD] - SY[NECK];
    const d = Math.hypot(vx, vy) || 1;
    vx /= d; vy /= d;
    const fx = -vy * faceS, fy = vx * faceS;     // his front, shrinking to nothing mid-turn
    capsule(c, SX[NECK], SY[NECK], 5.6 * s, SX[HEAD] - vx * 6 * s - fx * 1.2 * s, SY[HEAD] - vy * 6 * s - fy * 1.2 * s, 4.8 * s);
    circ(c, SX[HEAD] + vx * 0.8 * s - fx * 0.8 * s, SY[HEAD] + vy * 0.8 * s - fy * 0.8 * s, 9.9 * s);
    const jx = SX[HEAD] - vx * 4.4 * s + fx * 3.6 * s, jy = SY[HEAD] - vy * 4.4 * s + fy * 3.6 * s;
    circ(c, jx, jy, 6.4 * s);
    return [SX[HEAD] + vx * 1.6 * s + fx * 5.6 * s, SY[HEAD] + vy * 1.6 * s + fy * 5.6 * s];
  }
  // shoe on ankle a / toe t (foot frame: d along the foot, n toward the shin); sole first, then the upper
  const SHOE = [[-4.6, -4.3], [-5.5, 1.2], [-3.2, 5.2], [2.6, 4.9], [9.4, 3.5], [16.6, 1.3], [18.9, -0.7], [17.0, -2.1], [5.0, -3.6]];
  function shoe(a, t, k, s, up, sole) {
    let dx = SX[t] - SX[a], dy = SY[t] - SY[a];
    const d = Math.hypot(dx, dy) || 1;
    dx /= d; dy /= d;
    let nx = -dy, ny = dx;
    if ((SX[k] - SX[a]) * nx + (SY[k] - SY[a]) * ny < 0) { nx = -nx; ny = -ny; }
    const L = d / (16 * s);          // the foot is 16 world px long; keep the shoe on it if it stretches
    const pt = (i, lift) => [SX[a] + (dx * SHOE[i][0] * L + nx * (SHOE[i][1] + lift)) * s, SY[a] + (dy * SHOE[i][0] * L + ny * (SHOE[i][1] + lift)) * s];
    for (const [col, lift] of [[sole, 0], [up, 1.7]]) {
      ctx.fillStyle = col; ctx.beginPath();
      const n = SHOE.length;
      for (let j = 0; j <= n; j++) {
        const p = pt(j % n, lift && (j % n === 0 || j % n >= 7) ? lift : 0), q = pt((j + 1) % n, lift && ((j + 1) % n === 0 || (j + 1) % n >= 7) ? lift : 0);
        const mx = (p[0] + q[0]) / 2, my = (p[1] + q[1]) / 2;
        if (j === 0) ctx.moveTo(mx, my); else ctx.quadraticCurveTo(p[0], p[1], mx, my);
      }
      ctx.closePath(); ctx.fill();
    }
  }

  // ---- render-side juice (real time, frame-rate independent): scarf tail, dust puffs, speed streaks, limb smears
  const SC_N = 7, SC_L = 6.4;
  const scx = new Float64Array(SC_N), scy = new Float64Array(SC_N), sox = new Float64Array(SC_N), soy = new Float64Array(SC_N);
  let scOk = false, scT = 0, scFx = 1, scFy = 0, scUx = 0, scUy = -1;   // his front and his spine (unit, world)
  function scarfStep(ax, ay, dt, calm) {
    if (!scOk || Math.hypot(ax - scx[0], ay - scy[0]) > 80) {
      for (let i = 0; i < SC_N; i++) { scx[i] = sox[i] = ax - face * i * 2; scy[i] = soy[i] = ay + i * SC_L; }
      scOk = true;
    }
    const n = Math.min(6, Math.ceil(dt / (1 / 240)) || 0), h = n ? dt / n : 0;
    for (let s = 0; s < n; s++) {
      scT += h;
      sox[0] = scx[0]; soy[0] = scy[0]; scx[0] = ax; scy[0] = ay;
      for (let i = 1; i < SC_N; i++) {
        let vx = (scx[i] - sox[i]) / h, vy = (scy[i] - soy[i]) / h;
        const sp = Math.hypot(vx, vy);
        // quadratic air drag (it trails at a run, hangs at a walk), light gravity, a flutter across the flow
        let axx = -0.0045 * vx * sp - 2.6 * vx, ayy = 390 - 0.0045 * vy * sp - 2.6 * vy;
        const q = calm ? 0 : Math.min(1, sp / 420), fl = Math.sin(scT * 21 - i * 1.1) * q * q * 260 * (i / SC_N);
        if (sp > 1) { axx += -vy / sp * fl; ayy += vx / sp * fl; }
        sox[i] = scx[i]; soy[i] = scy[i];
        scx[i] += vx * h + axx * h * h; scy[i] += vy * h + ayy * h * h;
      }
      // keep the tail on his back side of the neck (it can't swing through his head)
      for (let i = 1; i < SC_N; i++) {
        const dx = scx[i] - scx[0], dy = scy[i] - scy[0], f = dx * scFx + dy * scFy, up = dx * scUx + dy * scUy;
        if (f > 0 && up > 0) { scx[i] -= scFx * f * 0.5; scy[i] -= scFy * f * 0.5; }
      }
      for (let it = 0; it < 3; it++) for (let i = 1; i < SC_N; i++) {
        const dx = scx[i] - scx[i - 1], dy = scy[i] - scy[i - 1], dd = Math.hypot(dx, dy) || 1, e = (dd - SC_L) / dd;
        if (i === 1) { scx[i] -= dx * e; scy[i] -= dy * e; }
        else { scx[i] -= dx * e * 0.5; scy[i] -= dy * e * 0.5; scx[i - 1] += dx * e * 0.5; scy[i - 1] += dy * e * 0.5; }
      }
    }
  }
  function drawScarfTail(S, gY) {
    // a tapered ribbon through the chain
    const X = i => (scx[i] - camX) * S + W / 2, Y = i => gY + scy[i] * S;
    const lx = [], ly = [], rx = [], ry = [];
    for (let i = 0; i < SC_N; i++) {
      const a = Math.max(0, i - 1), b = Math.min(SC_N - 1, i + 1);
      let tx = X(b) - X(a), ty = Y(b) - Y(a);
      const tl = Math.hypot(tx, ty) || 1;
      tx /= tl; ty /= tl;
      const w = (3.4 - 1.7 * i / (SC_N - 1)) * S;
      lx.push(X(i) - ty * w); ly.push(Y(i) + tx * w); rx.push(X(i) + ty * w); ry.push(Y(i) - tx * w);
    }
    ctx.fillStyle = ACCENT; ctx.beginPath();
    ctx.moveTo(lx[0], ly[0]);
    for (let i = 1; i < SC_N; i++) ctx.quadraticCurveTo(lx[i - 1], ly[i - 1], (lx[i - 1] + lx[i]) / 2, (ly[i - 1] + ly[i]) / 2);
    ctx.lineTo(lx[SC_N - 1], ly[SC_N - 1]); ctx.lineTo(rx[SC_N - 1], ry[SC_N - 1]);
    for (let i = SC_N - 2; i >= 0; i--) ctx.quadraticCurveTo(rx[i + 1], ry[i + 1], (rx[i + 1] + rx[i]) / 2, (ry[i + 1] + ry[i]) / 2);
    ctx.lineTo(rx[0], ry[0]); ctx.closePath(); ctx.fill();
    // the fold along it
    ctx.strokeStyle = 'rgba(150,40,8,0.45)'; ctx.lineWidth = Math.max(0.8, 1.1 * S); ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(X(0), Y(0));
    for (let i = 1; i < SC_N - 1; i++) ctx.lineTo(X(i), Y(i));
    ctx.stroke();
  }
  const puffs = [];             // render-side dust: { x, y, vx, vy, r, t, max }
  const streaks = [];           // speed lines: { x, y, dx, dy, len, t, max, a }
  const footWas = [0, 0], footAir = [0, 0];
  let streakAcc = 0;
  const smearH = [];            // recent world positions of the extremities (and the hips, last): [t, x0, y0, x1, y1, ...]
  const SMEAR_PTS = [HA, HB, TA, TB, HEAD, PELV];
  let lastHipX = NaN, lastHipY = NaN;
  function resetFx() {
    puffs.length = 0; streaks.length = 0; smearH.length = 0; trail.length = 0; scOk = false;
    footWas[0] = footWas[1] = 0; footAir[0] = footAir[1] = 0;
  }
  function puff(x, y, vx, vy, r, max) { if (puffs.length < 60) puffs.push({ x, y, vx, vy, r, t: 0, max, gy: y }); }
  function fxStep(dt, now) {
    const calm = reduceMotion();
    // footfalls and push-offs at speed kick up a little dust (render-side; the sim's own puffs come too)
    const sp = Math.abs(vAct), dir = vAct >= 0 ? 1 : -1;
    if (mode === 'walk' && phase === 'up' && !calm) {
      for (let f = 0; f < 2; f++) {
        const a = f ? AB : AA, t = f ? TB : TA;
        const g = groundUnder(ipx[t], Math.max(ipy[a], ipy[t]), 3);
        const hgt = Math.min(-ipy[t] - 2, -ipy[a] - 4) - g;
        const down = hgt < 1.6;
        if (down && footAir[f] > 0.06 && sp > 200) {
          const n = sp > 330 ? 2 : 1;
          for (let j = 0; j < n; j++) puff(ipx[t] - dir * (2 + j * 5), -g - 2, -dir * (30 + 50 * Math.random()), -(10 + 25 * Math.random()), 3 + 2.5 * Math.random() + sp / 160, 0.32 + 0.2 * Math.random());
        }
        if (!down && footWas[f] && sp > 260) puff(ipx[t] - dir * 4, -g - 2, -dir * (60 + 60 * Math.random()), -(18 + 30 * Math.random()), 2.6 + sp / 200, 0.28 + 0.15 * Math.random());
        footAir[f] = down ? 0 : footAir[f] + dt;
        footWas[f] = down ? 1 : 0;
      }
    }
    for (let k = puffs.length - 1; k >= 0; k--) {
      const q = puffs[k];
      q.t += dt;
      if (q.t >= q.max) { puffs.splice(k, 1); continue; }
      const dr = Math.exp(-dt * 4.5);
      q.vx *= dr; q.vy = q.vy * dr + 18 * dt;
      q.x += q.vx * dt; q.y = Math.min(q.y + q.vy * dt, q.gy);
    }
    // speed streaks: air rushing past at a sprint or in a fast flight
    const vx = (px[PELV] - rpx[PELV]) / DT, vy = (py[PELV] - rpy[PELV]) / DT, v = Math.hypot(vx, vy);
    const fast = calm || mode !== 'walk' ? 0 : clamp((Math.max(sp, v * 0.9) - 0.66 * VMAX) / (0.4 * VMAX), 0, 1);
    streakAcc += fast * dt * 16;
    while (streakAcc >= 1) {
      streakAcc -= 1;
      const ux = v > 1 ? vx / v : dir, uy = v > 1 ? vy / v : 0;
      const yy = lerp(Math.min(ipy[HEAD], ipy[HA], ipy[HB]) - 14, Math.max(ipy[AA], ipy[AB]) - 6, Math.random());
      streaks.push({ x: ipx[PELV] + ux * (-30 + 70 * Math.random()), y: yy, dx: ux, dy: uy, len: (40 + 60 * Math.random()) * (0.6 + 0.4 * fast), t: 0, max: 0.22 + 0.12 * Math.random(), a: 0.3 + 0.3 * fast });
      if (streaks.length > 24) streaks.shift();
    }
    for (let k = streaks.length - 1; k >= 0; k--) { streaks[k].t += dt; if (streaks[k].t >= streaks[k].max) streaks.splice(k, 1); }
    // extremity history for the smear (last ~70 ms)
    const rec = [now];
    for (const i of SMEAR_PTS) rec.push(ipx[i], ipy[i]);
    smearH.push(rec);
    while (smearH.length > 2 && now - smearH[0][0] > 0.075) smearH.shift();
  }
  function drawStreaks(S, gY) {
    if (!streaks.length) return;
    ctx.lineCap = 'round';
    for (const q of streaks) {
      const u = q.t / q.max, a = q.a * Math.sin(PI * clamp(u, 0, 1));
      const x1 = (q.x - camX) * S + W / 2, y1 = gY + q.y * S, l = q.len * S;
      ctx.strokeStyle = `rgba(255,255,255,${a.toFixed(3)})`; ctx.lineWidth = Math.max(1, 1.4 * S);
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x1 - q.dx * l, y1 - q.dy * l); ctx.stroke();
    }
  }
  function drawSmears(S, gY, gloves) {
    if (smearH.length < 3 || reduceMotion()) return;
    const A = smearH[0], B = smearH[smearH.length - 1], dt = B[0] - A[0];
    if (dt < 0.02) return;
    const m = SMEAR_PTS.length - 1, pdx = B[1 + 2 * m] - A[1 + 2 * m], pdy = B[2 + 2 * m] - A[2 + 2 * m];
    for (let k = 0; k < m; k++) {
      const i = SMEAR_PTS[k];
      if (gloves > 0 && (i === HA || i === HB)) continue;
      const ax = A[1 + 2 * k], ay = A[2 + 2 * k], bx = B[1 + 2 * k], by = B[2 + 2 * k];
      const v = Math.hypot(bx - ax, by - ay) / dt, rel = Math.hypot(bx - ax - pdx, by - ay - pdy) / dt;
      const k1 = clamp((v - 750) / 700, 0, 1) * clamp((rel - 450) / 450, 0, 1);
      if (k1 <= 0.03) continue;
      const far = i === HB || i === TB;
      const r = (i === HEAD ? 8 : i === TA || i === TB ? 4.2 : 3.4) * S;
      const x0 = (ax - camX) * S + W / 2, y0 = gY + ay * S, x1 = (bx - camX) * S + W / 2, y1 = gY + by * S;
      ctx.fillStyle = far ? `rgba(61,70,82,${(0.13 * k1).toFixed(3)})` : `rgba(20,24,29,${(0.13 * k1).toFixed(3)})`;
      ctx.beginPath(); capsule(ctx, x0, y0, r * 0.25, x1, y1, r); ctx.fill();
    }
  }

  function drawFigure(S, gY, gloves) {
    for (let i = 0; i < N; i++) { SX[i] = (ipx[i] - camX) * S + W / 2; SY[i] = gY + ipy[i] * S; }
    const c = ctx;
    // far side: arm, leg, shoe (lighter slate: further from us)
    c.fillStyle = INK_FAR; c.beginPath();
    armPath(c, EB, HB, S, gloves < 0.5);
    legPath(c, KB, AB, TB, S);
    c.fill();
    shoe(AB, TB, KB, S, SHOE_FAR, SOLE_FAR);
    if (scOk) drawScarfTail(S, gY);          // behind him: what streams out past his back shows
    // near side: torso and leg, then (in fight mode) the lead glove, then head and near arm. Each gets a thin rim
    // of light on the side the light comes from (the sun at the upper right; the gym's window at the upper left)
    const mixL = smooth(sceneMix), rimX = lerp(0.9, -1.1, mixL) * S, rimY = -1.0 * S;
    const rimCol = mixL < 0.5 ? 'rgba(255,236,206,0.5)' : 'rgba(176,196,214,0.55)';
    const rim = (P) => { c.save(); c.translate(rimX, rimY); c.fillStyle = rimCol; c.fill(P); c.restore(); c.fillStyle = INK; c.fill(P); };
    const pBody = new Path2D();
    torsoPath(pBody, S);
    legPath(pBody, KA, AA, TA, S);
    rim(pBody);
    shoe(AA, TA, KA, S, ACCENT, SOLE);
    const X = i => SX[i], Y = i => SY[i];
    if (gloves > 0) { drawSmear(HB, S, gY, true, gloves); drawGlove(X, Y, EB, HB, S, true, gloves); }
    const pHead = new Path2D();
    const eye = headPath(pHead, S);
    rim(pHead);
    // scarf wrap round the neck
    {
      let vx = SX[HEAD] - SX[NECK], vy = SY[HEAD] - SY[NECK];
      const d = Math.hypot(vx, vy) || 1; vx /= d; vy /= d;
      c.fillStyle = ACCENT; c.beginPath();
      capsule(c, SX[NECK] + vx * 1.6 * S - (-vy * faceS) * 1.0 * S, SY[NECK] + vy * 1.6 * S - (vx * faceS) * 1.0 * S, 5.9 * S, SX[NECK] + vx * 5.6 * S, SY[NECK] + vy * 5.6 * S, 5.5 * S);
      c.fill();
      c.fillStyle = 'rgba(150,40,8,0.35)';
      c.beginPath(); capsule(c, SX[NECK] + vx * 1.2 * S, SY[NECK] + vy * 1.2 * S, 2.2 * S, SX[NECK] + vx * 2.6 * S, SY[NECK] + vy * 2.6 * S, 2.0 * S); c.fill();
    }
    // eye shows the facing direction
    c.fillStyle = '#ffffff';
    c.beginPath(); c.ellipse(eye[0], eye[1], 2.1 * S, 2.5 * S, Math.atan2(SY[HEAD] - SY[NECK], SX[HEAD] - SX[NECK]) + PI / 2, 0, TAU); c.fill();
    // near arm: a thin edge keeps it readable across the torso
    const pArm = new Path2D();
    armPath(pArm, EA, HA, S, gloves < 0.5);
    c.strokeStyle = INK_EDGE; c.lineWidth = 2.2 * S; c.lineJoin = 'round'; c.stroke(pArm);
    rim(pArm);
    if (gloves > 0) { drawSmear(HA, S, gY, false, gloves); drawGlove(X, Y, EA, HA, S, false, gloves); }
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
    for (let i = 0; i < N; i++) { SX[i] = (g.x[i] - camX) * scale + W / 2; SY[i] = groundY + g.y[i] * scale; }
    ctx.fillStyle = `rgba(27,31,36,${alpha.toFixed(3)})`;
    ctx.beginPath();
    torsoPath(ctx, scale); legPath(ctx, KA, AA, TA, scale); legPath(ctx, KB, AB, TB, scale);
    armPath(ctx, EA, HA, scale, true); armPath(ctx, EB, HB, scale, true); headPath(ctx, scale);
    ctx.fill();
  }

  // dust: the sim's puffs (landings, take-offs, moves) and the footfall puffs, as soft sprites
  function drawDust(scale, groundY) {
    const P = GFX.puff;
    if (!P || (!parts.length && !puffs.length)) return;
    const a0 = ctx.globalAlpha;
    for (const q of parts) {
      const u = q.life / q.max, r = q.r * (1 + 1.6 * u) * scale * 1.5;
      ctx.globalAlpha = a0 * 0.7 * (1 - u) * (1 - u);
      ctx.drawImage(P, (q.x - camX) * scale + W / 2 - r, groundY + q.y * scale - r * 1.25, r * 2, r * 2);
    }
    for (const q of puffs) {
      const u = q.t / q.max, r = q.r * (1 + 1.3 * u) * scale * 1.5;
      ctx.globalAlpha = a0 * 0.5 * (1 - u) * (1 - u * 0.5);
      ctx.drawImage(P, (q.x - camX) * scale + W / 2 - r, groundY + q.y * scale - r * 1.2, r * 2, r * 2);
    }
    ctx.globalAlpha = a0;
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

  // one world.js layer, isolated like the arena's: World may be missing, and a failing layer is skipped from then on
  function drawWorld(name, view, alpha) {
    const Wd = worldObj();
    if (!Wd || typeof Wd[name] !== 'function' || layerFailed['World.' + name]) return;
    ctx.save();
    if (alpha !== undefined && alpha < 1) ctx.globalAlpha *= alpha;
    try { Wd[name](ctx, view); } catch (e) { layerFailed['World.' + name] = true; console.warn('World.' + name + ' failed', e); }
    ctx.restore();
  }

  // ---- camera: follows his interpolated hips with a velocity lookahead (eased in and out), eases up and down
  // with the surface he is on, pulls back a touch at a sprint; shakes only for hard landings and big punches
  let camLook = 0, camLookV = 0, camBV = 0, camYV = 0, zoom = 1, zoomV = 0, zoomSettled = true;
  function spring(x, v, goal, w, dt) {           // critically damped, exact for a fixed goal: [x, v]
    const e = Math.exp(-w * dt), d = x - goal, b = (v + w * d) * dt;
    return [goal + (d + b) * e, (v - w * b) * e];
  }
  let hudFailed = false;
  function render(alpha, fdt) {
    if (!ctx || W < 2) return;
    const now = performance.now();
    fdt = clamp(Number.isFinite(fdt) ? fdt : 0, 0, 0.05);
    alpha = clamp(Number.isFinite(alpha) ? alpha : 1, 0, 1);
    // the pose between the last two physics states (a jump of more than a hand's width in one step is a teleport)
    if (Math.abs(px[PELV] - rpx[PELV]) + Math.abs(py[PELV] - rpy[PELV]) > 60) { rpx.set(px); rpy.set(py); }
    for (let i = 0; i < N; i++) { ipx[i] = rpx[i] + (px[i] - rpx[i]) * alpha; ipy[i] = rpy[i] + (py[i] - rpy[i]) * alpha; }
    // teleported (tests, a reset): drop the trails and the camera's momentum
    if (!(Math.abs(ipx[PELV] - lastHipX) + Math.abs(ipy[PELV] - lastHipY) < 150)) { resetFx(); camLookV = 0; camBV = 0; camYV = 0; camLook = 0; zoomV = 0; }
    lastHipX = ipx[PELV]; lastHipY = ipy[PELV];
    // The HUD uses the top-left corner and the bottom ~28% (both corners). Ground line at 70% keeps his feet above
    // that band; he stays near the middle so the corners stay clear.
    const groundY = Math.round(H * 0.7);
    const bs = clamp((groundY * 0.6) / 170, 0.5, 2.4);
    ensureGfx(groundY, bs);
    const calm = reduceMotion();
    // pull back a little at a sprint (top quality only: zooming blits the cached block faces scaled)
    const zGoal = mode === 'walk' && phase === 'up' && lvl === 0 && !calm ? 1 - 0.055 * smooth((Math.abs(vAct) / VMAX - 0.62) / 0.38) : 1;
    [zoom, zoomV] = spring(zoom, zoomV, zGoal, 1.8, fdt);
    zoomSettled = Math.abs(zoom - zGoal) < 0.0006 && Math.abs(zoomV) < 0.002;
    if (zoomSettled) { zoom = zGoal; zoomV = 0; }
    const scale = bs * zoom;
    // look ahead of him in the direction he moves (eased: no lurch when he turns or stops)
    const lookGoal = mode === 'walk' ? clamp(vAct * 0.42, -W * 0.2 / scale, W * 0.2 / scale) : 0;
    [camLook, camLookV] = spring(camLook, camLookV, lookGoal, 2.4, fdt);
    // in the gym the camera frames him and the bag together (same floor line)
    const mix = smooth(sceneMix);
    const hipX = ipx[PELV];
    let bagAt = 0;
    if (mix > 0) {      // frame the bag's mount, not its swing: the view holds still while he works the bag
      const st = aCall('state'), mx = st && st.mount && Number.isFinite(st.mount.x) && st.active !== false ? st.mount.x : NaN;
      bagAt = Number.isFinite(mx) ? mx : bagNowX();
    }
    const camGoalX = mix > 0 ? lerp(hipX + camLook, (hipX + bagAt) / 2, mix) : hipX + camLook;
    camX += (camGoalX - camX) * (1 - Math.exp(-fdt * 10));
    // high jumps: the camera rises a little so his head stays in view (the ground slides down,
    // never more than ~13% of the view, so it stays on screen)
    let top = 0;
    for (let i = 0; i < N; i++) top = Math.max(top, -ipy[i] + RAD[i]);
    // v5: the view rises with the surface he is on (platforms, a hang, a climb) and comes down after him
    const bGoal = camBaseGoal();
    [camB, camBV] = spring(camB, camBV, bGoal, bGoal > camB ? 4.2 : 5.6, fdt);
    if (Math.abs(bGoal - camB) < 0.05 && Math.abs(camBV) < 0.5) { camB = bGoal; camBV = 0; }
    const camGoal = camB + clamp(top - camB + H * 0.13 / scale - groundY / scale, 0, H * 0.13 / scale);
    [camY, camYV] = spring(camY, camYV, camGoal, camGoal > camY ? 9 : camGoal < camY - 40 ? 6.5 : 4.6, fdt);
    const gY = groundY + camY * scale;
    const fdtR = lastRender ? Math.min(0.1, (now - lastRender) / 1000) : 0;
    lastRender = now;
    let shx = 0, shy = 0;
    if (shakeT > 0 && !calm) {
      const a = 2.6 * (shakeT / 0.15);
      shx = Math.sin(now * 0.09) * a; shy = Math.cos(now * 0.13) * a * 0.7;
    }
    // a big punch on the bag: a short, sharp shake (in real time, so it plays through the hit-stop)
    fShakeT = Math.max(0, fShakeT - fdtR);
    if (fShakeT > 0 && !calm) {
      const a = fShakeA * (fShakeT / 0.16) * (fShakeT / 0.16);
      shx += Math.sin(now * 0.11) * a; shy += Math.cos(now * 0.157) * a * 0.6;
    }
    // whole device pixels for the shake and the world origin, so every cached layer lands on the pixel grid
    shx = Math.round(shx * dpr) / dpr; shy = Math.round(shy * dpr) / dpr;
    devOX = (W / 2 - camX * scale + shx) * dpr;
    devGY = Math.round((gY + shy) * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.save();
    ctx.translate(shx, shy);
    const view = { w: W, h: H, scale, camX, groundY: gY, t: now / 1000, rs: dpr, devX: devOX, devGY, ox: shx, oy: shy, zooming: !zoomSettled };
    const A = arena();
    // gym <-> outdoors: the gym underneath, the sky and road fading out over it
    if (mix > 0 && A && typeof A.drawBackground === 'function') drawLayer(A, 'drawBackground', view, 1);
    if (mix < 1) {
      if (mix > 0) { ctx.save(); ctx.globalAlpha = 1 - mix; }
      drawBackground(scale, gY, groundY, bs, shx, shy);
      drawGround(scale, gY);
      drawWorld('draw', view);           // v5: the obstacle course, behind him
      if (mix > 0) ctx.restore();
    }
    if (mix > 0 && A && typeof A.drawBag === 'function') drawLayer(A, 'drawBag', view, mix);
    // render-side juice, in real time (the scarf hangs and trails with reduced motion too, just no flutter)
    {
      if (fdt > 0) {
        const hvx = ipx[HEAD] - ipx[NECK], hvy = ipy[HEAD] - ipy[NECK], hl = Math.hypot(hvx, hvy) || 1;
        const tvx = ipx[NECK] - ipx[PELV], tvy = ipy[NECK] - ipy[PELV], tl = Math.hypot(tvx, tvy) || 1, fsg = faceS >= 0 ? 1 : -1;
        scUx = tvx / tl; scUy = tvy / tl; scFx = -scUy * fsg; scFy = scUx * fsg;    // his spine and his front
        scarfStep(ipx[NECK] + hvx / hl * 3 - (-hvy / hl) * faceS * 6, ipy[NECK] + hvy / hl * 3 - (hvx / hl) * faceS * 6, fdt, calm);
      }
      if (!calm) fxStep(fdt, now / 1000); else { puffs.length = 0; streaks.length = 0; }
    }
    // contact shadow: on the surface below him; shrinks and fades as he leaves it
    {
      const gSh = groundUnder(ipx[PELV], Math.max(ipy[AA], ipy[AB]), 6);
      const up = Math.max(0, Math.min(-ipy[AA], -ipy[AB], -ipy[PELV] + 10) - gSh - 4);
      const sk = 1 / (1 + up / 110);
      const shW = (30 + clamp(-ipy[PELV] - gSh, 0, 90) * 0.1) * (0.45 + 0.55 * sk) * scale;
      const shH = 7 * scale * (0.6 + 0.4 * sk);
      const a0 = ctx.globalAlpha;
      ctx.globalAlpha = a0 * (0.75 * (0.35 + 0.65 * sk));
      ctx.drawImage(GFX.blob, (ipx[PELV] + (ipx[AA] + ipx[AB] - 2 * ipx[PELV]) * 0.25 - camX) * scale + W / 2 - shW, gY - gSh * scale - shH * 0.5 + 1.5 * scale, shW * 2, shH * 1.6);
      ctx.globalAlpha = a0;
    }
    drawStreaks(scale, gY);
    // ghost trail while flying fast (or spinning), sampled in real time
    for (const g of trail) g.age += fdtR;
    while (trail.length && trail[0].age > 0.12) trail.shift();
    const [, , cvx, cvy] = jst === 3 ? comVel() : [0, 0, 0, 0];
    trailT += fdtR;
    if (jst === 3 && !calm && (Math.hypot(cvx, cvy) > 330 || Math.abs(airW) > 6)) {
      if (trailT >= 1 / 60) { trailT = 0; trail.push({ x: Float64Array.from(ipx), y: Float64Array.from(ipy), age: 0 }); if (trail.length > 3) trail.shift(); }
    }
    for (const g of trail) drawGhost(g, scale, gY, 0.1 * (1 - g.age / 0.12));
    const gloves = fightW > 0 && phase !== 'fallen' ? smooth(clamp(fightW * 2.5, 0, 1)) : 0;
    drawSmears(scale, gY, gloves);
    drawFigure(scale, gY, gloves);
    drawDust(scale, gY);
    if (mix < 1) drawWorld('drawFront', view, 1 - mix);   // anything of the course that covers him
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
    if (showFps) drawFps();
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
      // v5: left stick pushed up from the middle (climb), and the last jump's sideways push (-1 / 0 / 1, world)
      const upI = r.up && typeof r.up === 'object' ? r.up : null;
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
        upc: upI && Number.isFinite(upI.count) ? upI.count : null,
        js: j && (j.side === 1 || j.side === -1) ? j.side : 0, jsa: j && Number.isFinite(j.sideAgo) ? j.sideAgo : -1,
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
  rpx.set(px); rpy.set(py);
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
    const t0 = performance.now();
    let n = 0;
    // fixed 120 Hz physics; the state before each step is kept (rpx/rpy) so drawing can interpolate between the last two
    while (acc >= DT) { rpx.set(px); rpy.set(py); step(DT); acc -= DT; n++; }
    render(acc / DT, dt);
    pace(now, dt * 1000, performance.now() - t0);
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
    // v5 tests: stand him at world x on whatever surface is there (velocity 0, walk mode)
    teleport,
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
