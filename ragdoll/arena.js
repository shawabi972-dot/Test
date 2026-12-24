// arena.js — fight mode: a boxing gym and a realistic hanging heavy bag (window.Arena).
// Plain script, no libraries, no assets. See CONTRACT.md "v4: Fight mode".
//
// Coordinates (same as game.js): world x px to the right, world y px DOWN, floor at y = 0, ~97 px = 1 m.
// Screen: sx = (x - view.camX) * view.scale + view.w / 2 ; sy = view.groundY + y * view.scale.
// view = { w, h, scale, camX, groundY, t } in CSS px (t = performance.now() / 1000); missing fields get defaults.
//
// API (contract)
//   Arena.BAG                       constants at rest: { length, radius, mass, bottomY, topY, ...extras }
//   Arena.enter({ x, face })        hang the bag with its centre line at world x; face +1 = the fighter faces right
//                                   (bag to his right). Again while active at the same x: only face changes and the
//                                   bag keeps swinging; another x re-hangs it at rest.
//   Arena.exit(), Arena.isActive()
//   Arena.step(dt)                  advance by dt s (game.js: once per 1/120 s; 8 RK4 substeps each). Also ages the FX
//                                   and dents, so a hit-stop that skips step() freezes them too.
//   Arena.contact(p, v, r, m, kind) -> null | { nx, ny, depth, vx, vy, impulse, speed, power, newtons, ...extras }
//       Circle (p, r) against the bag (a cylinder with rounded edges, current pose), APPLYING the exchange to the bag.
//       nx, ny   unit push-out normal, from the bag toward the point
//       depth    how far to move the point along n. A fist may sit in its dent: depth is measured to the dented
//                leather (often 0 right at impact); anything pressing on a dent holds it in until it lets go.
//       vx, vy   the bag's surface velocity at the contact after the exchange (px/s)
//       impulse  impulse given to the point (kg*px/s) along (ix, iy); the bag got the opposite. (ix, iy) = n for a
//                straight hit, tilted up to ~17 deg toward a glove's travel (a glove digs into the soft bag).
//       speed    closing speed before the exchange (px/s)
//       power    0..1 = newtons / 4600: weak tap ~0.1, jab ~0.45, cross ~0.75, full 3 kg haymaker at ~1000 px/s ~1
//       newtons  peak force of a half-sine pulse, pi/2 * impulse / contact time (8..22 ms, shorter when faster):
//                jab ~2000, cross ~3400, haymaker ~4200-4800, soft ceiling ~6000
//       kind 'fist': restitution 0.15, friction 0.45, and a new hit (closing >= 140 px/s with the fist itself moving
//       in >= 100 px/s, not the same press continuing) makes a dent, dust, ring, streaks (power > 0.5) and sound.
//       kind 'body': inelastic, friction 0.6, never FX/sound/hit.
//   Arena.drawBackground(ctx, view) the whole gym, replacing sky + ground: ceiling beam, wall, window light, ring, floor
//   Arena.drawBag(ctx, view)        floor shadow, ceiling plate, chain, swivel, straps, bag with dents; before the fighter
//   Arena.drawFx(ctx, view)         impact dust, rings, streaks; after the fighter. Draws save/restore ctx and keep the
//                                   caller's globalAlpha.
//   Arena.state() -> { active, x, y, angle, angVel, swingDeg, hits, lastHit: { power, newtons, t } | null, ...extras }
//       x, y = bag centre; angle = ceiling eye -> bag centre from vertical (rad, + = swung toward +x); angVel rad/s;
//       swingDeg = amplitude of the big swing right now (deg, smooth); hits = punches registered since enter();
//       lastHit.t in performance.now() / 1000.
//   Arena.enableSound() -> Promise<bool>  call from a click; synthesised WebAudio (thud + chain rattle), no files.
//   Arena.soundOn                   true while sound plays; set false to mute, true to unmute.
//
// Extras (read-only unless noted)
//   BAG: centreY, cornerRadius, strap (swivel -> bag top), chain (ceiling eye -> swivel), swivelY, mountY,
//        beamY (underside of the I-beam), beamTopY, chainMass, period (s, small swings ~2.08)
//   contact(): ix, iy; jt (friction impulse along (-iy, ix)); outVx, outVy (the point's velocity after the exchange:
//        set the point's velocity to this for a momentum-conserving bounce); px, py (contact point on the leather);
//        h (0 = bag bottom .. 1 = top); bagMass (the bag's effective mass there, kg); hit (this call registered a new
//        punch); kind
//   state(): face, tilt (bag axis from vertical, rad), chainAngle (rad), bend (tilt - chainAngle), slack (chain
//        slack), tension (chain tension / total weight), energy (J), dent (deepest dent now, px),
//        mount / swivel / top / bottom ({ x, y }), lastHit.{ ago (s), x, y, speed, h, part: 'top'|'middle'|'bottom' }
//   Arena.disableSound()            same as soundOn = false
(function () {
  'use strict';

  // ---------------------------------------------------------------- constants
  const PI = Math.PI, TAU = PI * 2;
  const G = 1100;                 // gravity, px/s^2 (game.js)
  const PX_M = 97;                // px per metre
  const BAG_LEN = 115, BAG_R = 17.5, BAG_CORNER = 8, BAG_MASS = 35;
  const BOTTOM_Y = -63;
  const STRAP = 14;               // swivel -> top of the bag (strap pyramid)
  const CHAIN = 39;               // ceiling eye -> swivel (rigid in tension)
  const SWIVEL_MASS = 1.2;        // chain + swivel lumped at the swivel, kg
  const SWIVEL_Y = BOTTOM_Y - BAG_LEN - STRAP;   // -192
  const MOUNT_Y = SWIVEL_Y - CHAIN;              // -231
  const BEAM_Y = MOUNT_Y - 5;                    // underside of the I-beam
  const BEAM_H = 26;
  const TOP_Y = BOTTOM_Y - BAG_LEN;              // -178
  const D = STRAP + BAG_LEN / 2;                 // swivel -> bag centre
  const IC = BAG_MASS * (BAG_LEN * BAG_LEN / 12 + BAG_R * BAG_R / 4);  // solid cylinder about its centre
  const MT = BAG_MASS + SWIVEL_MASS;
  const DEN = IC + BAG_MASS * D * D * SWIVEL_MASS / MT;              // Schur complement of the mass matrix
  // small-swing normal modes in (chain angle, bag tilt): 1 = the big swing (~2.1 s), 2 = the swivel wobble (~2.1 Hz)
  const MODES = (function () {
    const m11 = MT * CHAIN * CHAIN, m12 = BAG_MASS * CHAIN * D, m22 = BAG_MASS * D * D + IC;
    const k11 = MT * G * CHAIN, k22 = BAG_MASS * G * D;
    const det = m11 * m22 - m12 * m12, b = k11 * m22 + k22 * m11, c = k11 * k22;
    const sq = Math.sqrt(b * b - 4 * det * c);
    const l1 = (b - sq) / (2 * det), l2 = (b + sq) / (2 * det);
    const v1 = [l1 * m12, k11 - l1 * m11], v2 = [l2 * m12, k11 - l2 * m11];
    const n1 = Math.hypot(v1[0], v1[1]), n2 = Math.hypot(v2[0], v2[1]);
    const a = v1[0] / n1, cc = v1[1] / n1, bb = v2[0] / n2, dd = v2[1] / n2, id = 1 / (a * dd - bb * cc);
    return {
      w1: Math.sqrt(l1), w2: Math.sqrt(l2),
      inv: [dd * id, -bb * id, -cc * id, a * id],                          // theta -> modal coordinates
      com1: Math.abs(CHAIN * a + D * cc) / (CHAIN + D),                    // mode 1 -> bag-centre swing angle
    };
  })();
  const OMEGA1 = MODES.w1;

  // damping (tuned: a big hit settles in ~6-10 s, the swivel wobble dies in ~1 s)
  const B_MOUNT = 70000, C_MOUNT = 42000;        // ceiling eye: viscous + dry friction (kg px^2/s, kg px^2/s^2)
  const B_SWIVEL = 26000, C_SWIVEL = 9000;       // swivel / strap ring
  const DRAG_LIN = 3.5, DRAG_QUAD = 0.22;        // air + filling slosh on the bag centre (kg/s, kg/px)
  const ROT_DRAG = 9000;                         // bag rotation drag
  const W_EPS = 0.03;                            // dry-friction smoothing (rad/s)
  const KP = 900, KD = 60;                       // chain length stabilisation
  const SUB_H = 1 / 960;                         // substep

  // contact
  const REST_FIST = 0.15, MU_FIST = 0.45, MU_BODY = 0.6;
  const DIG = 0.3;                               // how much a glove's travel tilts the push it feels (soft bag)
  const HIT_CLOSE = 140, HIT_FIST_IN = 100;      // px/s needed for a punch to count as a hit
  const NEWTON_FULL = 4600;                      // power = newtons / this
  const N_KNEE = 4200, N_SPAN = 1800;            // soft ceiling on the force readout

  // scene
  const EYE = 110;                               // camera eye height (px) for the background perspective
  const KW = 0.7;                                // wall depth factor (1 = the fighter/bag plane)
  const WALL_H = 410;
  const KR_F = 0.86, KR_B = 0.725;               // ring front / back depth
  const RING_H = 95;
  const INK = '#1b1f24', ACCENT = '#ff5a1f';
  const FONT = '"Bricolage Grotesque", system-ui, -apple-system, "Segoe UI", sans-serif';

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const fin = (v) => typeof v === 'number' && isFinite(v);
  const hash = (i) => { const s = Math.sin(i * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
  const nowS = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) / 1000;
  let errCount = 0;
  const report = (where, e) => { if (errCount++ < 5 && typeof console !== 'undefined') console.error('Arena.' + where + ' failed', e); };
  let rmCache = false, rmAt = -10;
  function reducedMotion() {
    const t = nowS();
    if (t - rmAt > 1) {
      rmAt = t;
      try { rmCache = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { rmCache = false; }
    }
    return rmCache;
  }

  // ---------------------------------------------------------------- physics state
  // Generalised coordinates q = (sx, sy, th): swivel position and bag angle (th = 0 hanging straight down,
  // + = bottom swung toward +x); the bag hangs rigidly from the swivel on its straps, the chain is a tension-only
  // link from the ceiling eye to the swivel. Bag axis u = (sin th, cos th), across p = (cos th, -sin th).
  let active = false, everEntered = false, face = 1, mountX = 0, simT = 0;
  const q = new Float64Array(6);              // sx, sy, th, vx, vy, w
  let taut = true, tension = MT * G, slackAmt = 0;
  let hits = 0, lastHit = null, lastHitSim = -10, lastHitX = 0, lastHitY = 0, lastFistContact = -10;

  const A3 = new Float64Array(3), B3 = new Float64Array(3);
  const K1 = new Float64Array(6), K2 = new Float64Array(6), K3 = new Float64Array(6), K4 = new Float64Array(6), TMP = new Float64Array(6);

  // M(q)^-1 * (f1, f2, f3); (px, py) = bag 'across' axis
  function solveM(f1, f2, f3, px, py, o) {
    const ax = BAG_MASS * D * px, ay = BAG_MASS * D * py;
    const wdd = (f3 - (ax * f1 + ay * f2) / MT) / DEN;
    o[0] = (f1 - ax * wdd) / MT; o[1] = (f2 - ay * wdd) / MT; o[2] = wdd;
  }

  // accelerations for state y; returns the chain tension used (kg px/s^2)
  function deriv(y, out) {
    const sx = y[0], sy = y[1], th = y[2], vx = y[3], vy = y[4], w = y[5];
    const ux = Math.sin(th), uy = Math.cos(th), px = uy, py = -ux;
    let fx = BAG_MASS * D * w * w * ux, fy = MT * G + BAG_MASS * D * w * w * uy, ft = -BAG_MASS * G * D * ux;
    const dx = sx - mountX, dy = sy - MOUNT_Y, L = Math.sqrt(dx * dx + dy * dy) || 1e-9;
    const cx = dx / L, cy = dy / L, tx = cy, ty = -cx;
    const vr = vx * cx + vy * cy, vt = vx * tx + vy * ty, w1 = vt / L;
    // friction at the ceiling eye (chain vs ceiling) and at the swivel (bag vs chain)
    let tau1 = -B_MOUNT * w1 - C_MOUNT * Math.tanh(w1 / W_EPS);
    const wr = w - w1, taus = -B_SWIVEL * wr - C_SWIVEL * Math.tanh(wr / W_EPS);
    ft += taus; tau1 -= taus;
    fx += (tau1 / L) * tx; fy += (tau1 / L) * ty;
    // drag on the bag (at its centre) and on its rotation
    const cvx = vx + w * D * px, cvy = vy + w * D * py, cs = Math.sqrt(cvx * cvx + cvy * cvy);
    const k = DRAG_LIN + DRAG_QUAD * cs, dfx = -k * cvx, dfy = -k * cvy;
    fx += dfx; fy += dfy; ft += (dfx * px + dfy * py) * D - ROT_DRAG * w;
    solveM(fx, fy, ft, px, py, A3);
    let l = 0;
    if (taut) {
      solveM(-cx, -cy, 0, px, py, B3);
      const cB = cx * B3[0] + cy * B3[1];
      const tgt = -(vt * vt) / L - KP * (L - CHAIN) - KD * vr;
      l = (tgt - (cx * A3[0] + cy * A3[1])) / cB;
      A3[0] += l * B3[0]; A3[1] += l * B3[1]; A3[2] += l * B3[2];
    }
    out[0] = vx; out[1] = vy; out[2] = w; out[3] = A3[0]; out[4] = A3[1]; out[5] = A3[2];
    return l;
  }

  // the slack chain snaps tight: inelastic jerk along the chain
  function catchChain(cx, cy, vr) {
    q[0] = mountX + cx * CHAIN; q[1] = MOUNT_Y + cy * CHAIN;
    const px = Math.cos(q[2]), py = -Math.sin(q[2]);
    solveM(cx, cy, 0, px, py, B3);
    const K = cx * B3[0] + cy * B3[1];
    if (K > 0 && vr > 0) {
      const l = vr / K;
      q[3] -= l * B3[0]; q[4] -= l * B3[1]; q[5] -= l * B3[2];
      if (vr > 10) { rattle(clamp(vr / 90, 0.1, 1)); soundChain(clamp(vr / 120, 0.1, 0.8)); }
    }
  }

  function substep(h) {
    if (taut) {
      tension = deriv(q, K1);
      if (tension < 0) { taut = false; tension = 0; deriv(q, K1); }
    } else {
      const dx = q[0] - mountX, dy = q[1] - MOUNT_Y, L = Math.sqrt(dx * dx + dy * dy) || 1e-9;
      const vr = (q[3] * dx + q[4] * dy) / L;
      slackAmt = Math.max(0, CHAIN - L);
      if (L >= CHAIN && vr >= 0) { catchChain(dx / L, dy / L, vr); taut = true; slackAmt = 0; tension = deriv(q, K1); }
      else { tension = 0; deriv(q, K1); }
    }
    const h2 = h / 2;
    for (let i = 0; i < 6; i++) TMP[i] = q[i] + K1[i] * h2;
    deriv(TMP, K2);
    for (let i = 0; i < 6; i++) TMP[i] = q[i] + K2[i] * h2;
    deriv(TMP, K3);
    for (let i = 0; i < 6; i++) TMP[i] = q[i] + K3[i] * h;
    deriv(TMP, K4);
    for (let i = 0; i < 6; i++) q[i] += (h / 6) * (K1[i] + 2 * K2[i] + 2 * K3[i] + K4[i]);
  }

  function sane() {
    for (let i = 0; i < 6; i++) if (!fin(q[i])) return false;
    return Math.abs(q[2]) < 3 && Math.abs(q[5]) < 200 && Math.abs(q[3]) < 1e4 && Math.abs(q[4]) < 1e4;
  }

  function hangAtRest() {
    q[0] = mountX; q[1] = MOUNT_Y + CHAIN; q[2] = 0; q[3] = 0; q[4] = 0; q[5] = 0;
    taut = true; tension = MT * G; slackAmt = 0;
  }

  function step(dt) {
    try {
      if (!active) return;
      dt = fin(+dt) ? clamp(+dt, 0, 0.05) : 0;
      if (dt <= 0) return;
      const n = Math.max(1, Math.ceil(dt / SUB_H - 1e-9)), h = dt / n;
      for (let i = 0; i < n; i++) substep(h);
      if (!sane()) hangAtRest();
      simT += dt;
      stepFx(dt);
    } catch (e) { report('step', e); }
  }

  // ---------------------------------------------------------------- geometry helpers
  // Bag outline in the body frame (n across, s down from the swivel): a cylinder with rounded edges.
  const S_C = STRAP + BAG_LEN / 2, HS = BAG_LEN / 2, HN = BAG_R, RC = BAG_CORNER;
  const SD = { d: 0, gs: 0, gn: 0 }, SD2 = { d: 0, gs: 0, gn: 0 };
  function sdBag(s, n, o) {
    const as = s - S_C;
    const qs = Math.abs(as) - (HS - RC), qn = Math.abs(n) - (HN - RC);
    let d, gs, gn;
    if (qs > 0 && qn > 0) { const l = Math.sqrt(qs * qs + qn * qn); d = l - RC; gs = qs / l; gn = qn / l; }
    else if (qs > qn) { d = qs - RC; gs = 1; gn = 0; }
    else { d = qn - RC; gs = 0; gn = 1; }
    o.d = d; o.gs = as < 0 ? -gs : gs; o.gn = n < 0 ? -gn : gn;
  }

  function pose() {
    const th = q[2], ux = Math.sin(th), uy = Math.cos(th);
    return { sx: q[0], sy: q[1], th, ux, uy, px: uy, py: -ux };
  }

  // ---------------------------------------------------------------- contact
  function contact(p, v, r, m, kind) {
    try {
      if (!active || !p || typeof p !== 'object') return null;
      const X = +p.x, Y = +p.y;
      if (!fin(X) || !fin(Y)) return null;
      let VX = v && fin(+v.x) ? +v.x : 0, VY = v && fin(+v.y) ? +v.y : 0;
      VX = clamp(VX, -8000, 8000); VY = clamp(VY, -8000, 8000);
      const rad = fin(+r) && +r > 0 ? clamp(+r, 0.5, 80) : 8;
      const mass = fin(+m) && +m > 0 ? clamp(+m, 0.05, 500) : 3;
      const body = kind === 'body';
      const P = pose();
      // quick reject
      const ccx = P.sx + D * P.ux, ccy = P.sy + D * P.uy;
      const reach = Math.sqrt(HS * HS + HN * HN) + rad + 1;
      if ((X - ccx) * (X - ccx) + (Y - ccy) * (Y - ccy) > reach * reach) return null;
      // body coordinates
      const rx = X - P.sx, ry = Y - P.sy;
      const s = rx * P.ux + ry * P.uy, n = rx * P.px + ry * P.py;
      sdBag(s, n, SD);
      if (SD.d >= rad) return null;
      const w = q[5];
      let gS, gN, depth, cs, cn;
      if (SD.d > 0) { gS = SD.gs; gN = SD.gn; depth = rad - SD.d; cs = s - gS * SD.d; cn = n - gN * SD.d; }
      else {
        // the centre is inside the bag: back out the way it came in, else through the nearest face (fighter side)
        let found = false;
        const jx = s * P.px - n * P.ux, jy = s * P.py - n * P.uy;
        const rvx = VX - (q[3] + w * jx), rvy = VY - (q[4] + w * jy), rs = Math.sqrt(rvx * rvx + rvy * rvy);
        if (rs > 30) {
          const ds = -(rvx * P.ux + rvy * P.uy) / rs, dn = -(rvx * P.px + rvy * P.py) / rs;
          let ss = s, nn = n;
          for (let i = 0; i < 48; i++) {
            sdBag(ss, nn, SD2);
            if (SD2.d >= -0.02) { found = true; break; }
            const st = -SD2.d + 0.03; ss += ds * st; nn += dn * st;
          }
          if (found) {
            sdBag(ss, nn, SD2);
            gS = SD2.gs; gN = SD2.gn; cs = ss - gS * SD2.d; cn = nn - gN * SD2.d;
            depth = rad + ((cs - s) * gS + (cn - n) * gN);
          }
        }
        if (!found) {
          gS = SD.gs; gN = SD.gn;
          let dd = SD.d;
          const side = -face;
          if (gS === 0 && gN !== side && Math.abs(n) < HN * 0.85) { gN = side; dd = gN * n - HN; }
          depth = rad - dd; cs = s - gS * dd; cn = n - gN * dd;
        }
      }
      let nx = gS * P.ux + gN * P.px, ny = gS * P.uy + gN * P.py;
      const nl = Math.sqrt(nx * nx + ny * ny) || 1;
      nx /= nl; ny /= nl;
      if (!fin(depth)) depth = rad;
      depth = clamp(depth, 0, BAG_LEN + 2 * rad);
      const pcx = P.sx + cs * P.ux + cn * P.px, pcy = P.sy + cs * P.uy + cn * P.py;
      // Jacobian of the contact point: velocity = (vx, vy) + w * (jx, jy)
      const jx = cs * P.px - cn * P.ux, jy = cs * P.py - cn * P.uy;
      const bagVel = () => [q[3] + q[5] * jx, q[4] + q[5] * jy];
      let [bvx, bvy] = bagVel();
      // A glove digs into the soft bag: the push it feels tilts from the surface normal toward its own travel
      // (straight punches are unchanged; an uppercut or a looping haymaker lands more solidly)
      let inx = nx, iny = ny;
      if (!body) {
        const rvx = VX - bvx, rvy = VY - bvy, rs = Math.sqrt(rvx * rvx + rvy * rvy);
        if (rs > 1 && rvx * nx + rvy * ny < 0) {
          const bx = nx - DIG * rvx / rs, by = ny - DIG * rvy / rs, bl = Math.sqrt(bx * bx + by * by);
          if (bl > 1e-6) { inx = bx / bl; iny = by / bl; }
        }
      }
      const closing = -((VX - bvx) * inx + (VY - bvy) * iny);
      const tx = -iny, ty = inx;
      // effective inverse masses (free bag; the chain is handled in the loop)
      const gn3 = inx * jx + iny * jy, gt3 = tx * jx + ty * jy;
      const An = new Float64Array(3), At = new Float64Array(3), Ac = new Float64Array(3);
      solveM(inx, iny, gn3, P.px, P.py, An);
      solveM(tx, ty, gt3, P.px, P.py, At);
      const Kn = inx * An[0] + iny * An[1] + gn3 * An[2];
      const Kt = tx * At[0] + ty * At[1] + gt3 * At[2];
      const bagMass = Kn > 1e-9 ? 1 / Kn : 1e9;
      let fvx = VX, fvy = VY, jn = 0, jt = 0;
      if (closing > 0) {
        const e = body ? 0 : REST_FIST, mu = body ? MU_BODY : MU_FIST;
        const target = e * closing;
        const im = 1 / mass;
        // chain (only while taut): impulse on the swivel along -c
        const dx = q[0] - mountX, dy = q[1] - MOUNT_Y, L = Math.sqrt(dx * dx + dy * dy) || 1e-9;
        const ccx2 = dx / L, ccy2 = dy / L;
        solveM(ccx2, ccy2, 0, P.px, P.py, Ac);
        const Kc = ccx2 * Ac[0] + ccy2 * Ac[1];
        let jc = 0;
        for (let it = 0; it < 8; it++) {
          // normal
          [bvx, bvy] = bagVel();
          const vrn = (fvx - bvx) * inx + (fvy - bvy) * iny;
          let dj = (target - vrn) / (im + Kn);
          const jn1 = Math.max(0, jn + dj); dj = jn1 - jn; jn = jn1;
          fvx += inx * dj * im; fvy += iny * dj * im;
          q[3] -= An[0] * dj; q[4] -= An[1] * dj; q[5] -= An[2] * dj;
          // friction
          [bvx, bvy] = bagVel();
          const vrt = (fvx - bvx) * tx + (fvy - bvy) * ty;
          let djt = -vrt / (im + Kt);
          const jt1 = clamp(jt + djt, -mu * jn, mu * jn); djt = jt1 - jt; jt = jt1;
          fvx += tx * djt * im; fvy += ty * djt * im;
          q[3] -= At[0] * djt; q[4] -= At[1] * djt; q[5] -= At[2] * djt;
          // chain: tension only, keeps the swivel from moving away from the ceiling eye
          if (taut && Kc > 1e-12) {
            const vr = q[3] * ccx2 + q[4] * ccy2;
            const jc1 = Math.max(0, jc + vr / Kc), djc = jc1 - jc; jc = jc1;
            q[3] -= Ac[0] * djc; q[4] -= Ac[1] * djc; q[5] -= Ac[2] * djc;
          }
        }
        if (taut && jc === 0 && q[3] * ccx2 + q[4] * ccy2 < -3) taut = false;   // knocked upward: the chain goes slack
        if (!sane()) hangAtRest();
        [bvx, bvy] = bagVel();
      }
      const jmag = Math.sqrt(jn * jn + jt * jt);
      const sp = Math.max(0, closing);
      const tau = clamp(0.012 * Math.pow(Math.max(sp, 1) / 800, -0.25), 0.008, 0.022);  // glove-on-bag contact time
      let newtons = jmag > 0 ? (PI / 2) * (jmag / PX_M) / tau : 0;   // half-sine pulse: peak = pi/2 * J / tau
      if (newtons > N_KNEE) newtons = N_KNEE + N_SPAN * Math.tanh((newtons - N_KNEE) / N_SPAN);   // stays believable (< ~6 kN)
      const power = clamp(newtons / NEWTON_FULL, 0, 1);
      const hgt = clamp((STRAP + BAG_LEN - cs) / BAG_LEN, 0, 1);
      let hit = false, sink = 0;
      if (!body) {
        if (jn > 0) {
          const fistIn = -(VX * nx + VY * ny);
          const cont = simT - lastFistContact < 0.06 && Math.hypot(pcx - lastHitX, pcy - lastHitY) < 28;
          if (closing >= HIT_CLOSE && fistIn >= HIT_FIST_IN && !(cont && simT - lastHitSim < 0.25)) {
            hit = true;
            registerHit(pcx, pcy, cs, cn, nx, ny, power, newtons, closing, hgt, bvx, bvy);
          }
          lastFistContact = simT; lastHitX = pcx; lastHitY = pcy;
        }
      }
      sink = dentSink(cs, cn, depth, hit);
      return {
        nx, ny, depth: Math.max(0, depth - sink), vx: bvx, vy: bvy, impulse: jn, speed: sp, power, newtons,
        ix: inx, iy: iny, jt, outVx: fvx, outVy: fvy, px: pcx, py: pcy, h: hgt, bagMass: Math.min(bagMass, 1e6), hit, kind: body ? 'body' : 'fist',
      };
    } catch (e) { report('contact', e); return null; }
  }

  // ---------------------------------------------------------------- dents, wobble, FX
  // Outline samples in the body frame: [n, s, normal n, normal s], clockwise on screen, with arclength.
  const OL = (function buildOutline(stepLen) {
    const pts = [];
    const T = STRAP, B = STRAP + BAG_LEN, R = BAG_R, rc = BAG_CORNER;
    const seg = (n0, s0, n1, s1, nn, ns) => {
      const L = Math.hypot(n1 - n0, s1 - s0), k = Math.max(1, Math.round(L / stepLen));
      for (let i = 0; i < k; i++) { const f = i / k; pts.push([n0 + (n1 - n0) * f, s0 + (s1 - s0) * f, nn, ns]); }
    };
    const arc = (cn, cs, a0, a1) => {
      const k = Math.max(3, Math.round(rc * Math.abs(a1 - a0) / stepLen));
      for (let i = 0; i < k; i++) { const a = a0 + (a1 - a0) * i / k; pts.push([cn + Math.cos(a) * rc, cs + Math.sin(a) * rc, Math.cos(a), Math.sin(a)]); }
    };
    seg(-R + rc, T, R - rc, T, 0, -1);
    arc(R - rc, T + rc, -PI / 2, 0);
    seg(R, T + rc, R, B - rc, 1, 0);
    arc(R - rc, B - rc, 0, PI / 2);
    seg(R - rc, B, -R + rc, B, 0, 1);
    arc(-R + rc, B - rc, PI / 2, PI);
    seg(-R, B - rc, -R, T + rc, -1, 0);
    arc(-R + rc, T + rc, PI, PI * 1.5);
    const N = pts.length, a = new Float64Array(N), on = new Float64Array(N), os = new Float64Array(N),
      nn = new Float64Array(N), ns = new Float64Array(N);
    let acc = 0;
    for (let i = 0; i < N; i++) {
      on[i] = pts[i][0]; os[i] = pts[i][1]; nn[i] = pts[i][2]; ns[i] = pts[i][3];
      // a slightly domed top, as the straps pull the top rim up
      if (ns[i] < -0.9) os[i] -= 1.6 * (1 - Math.pow(on[i] / (R - rc), 2));
      a[i] = acc;
      const j = (i + 1) % N;
      acc += Math.hypot(pts[j][0] - pts[i][0], pts[j][1] - pts[i][1]);
    }
    return { N, a, on, os, nn, ns, per: acc };
  })(2.4);
  const DN = new Float64Array(OL.N), DSs = new Float64Array(OL.N);

  function nearestOutline(cs, cn) {
    let best = 0, bd = 1e18;
    for (let i = 0; i < OL.N; i++) {
      const dn = OL.on[i] - cn, ds = OL.os[i] - cs, d = dn * dn + ds * ds;
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  const dents = [];        // { i0, im, D, w, t0, hold, power }
  const parts = [];        // dust: { x, y, vx, vy, age, life, r, c }
  const rings = [];        // { x, y, t0, p, nx, ny }
  const streaks = [];      // { x, y, t0, p, ang[] }
  const flashes = [];      // { cs, cn, t0, p }
  let shudA = 0, shudT0 = -10, rattleA = 0, rattleT0 = -10;

  function rattle(p) {
    const a = 0.8 + 3.2 * p;
    const cur = rattleA * Math.exp(-(simT - rattleT0) / 0.28);
    if (a > cur) { rattleA = a; rattleT0 = simT; }
  }

  function registerHit(x, y, cs, cn, nx, ny, power, newtons, speed, hgt, bvx, bvy) {
    hits++;
    lastHitSim = simT;
    const part = hgt > 0.67 ? 'top' : hgt < 0.33 ? 'bottom' : 'middle';
    lastHit = { power, newtons, t: nowS(), x, y, speed, h: hgt, part };
    const calm = reducedMotion();
    // dent
    const i0 = nearestOutline(cs, cn), im = nearestOutline(cs, -cn);
    dents.push({ i0, im, D: Math.min(8.5, 1.4 + 6.6 * power), w: 9 + 5 * power, t0: simT, hold: simT, power });
    while (dents.length > 6) dents.shift();
    flashes.push({ cs, cn, t0: simT, p: power });
    while (flashes.length > 4) flashes.shift();
    // shudder + chain rattle
    const sa = 0.5 + 1.6 * power, curS = shudA * Math.exp(-(simT - shudT0) / 0.14);
    if (sa > curS) { shudA = sa; shudT0 = simT; }
    rattle(power);
    // dust off the leather
    const cnt = calm ? Math.round(2 + 4 * power) : Math.round(6 + 18 * power);
    const tx = -ny, ty = nx;
    for (let k = 0; k < cnt; k++) {
      const a = (Math.random() * 2 - 1) * 1.25, sp = (90 + 340 * power) * (0.3 + 0.7 * Math.random());
      const ca = Math.cos(a), sa2 = Math.sin(a);
      const dx = nx * ca + tx * sa2, dy = ny * ca + ty * sa2;
      const off = (Math.random() * 2 - 1) * 5;
      parts.push({
        x: x + nx * 1.5 + tx * off, y: y + ny * 1.5 + ty * off,
        vx: dx * sp + bvx * 0.5, vy: dy * sp + bvy * 0.5 - 25 * Math.random(),
        age: 0, life: 0.12 + 0.2 * Math.random(), r: 0.32 + Math.random() * 0.55 + power * 0.3,
        c: 0.55 + 0.45 * Math.random(),
      });
    }
    while (parts.length > 180) parts.shift();
    if (!calm) {
      rings.push({ x, y, t0: simT, p: power, nx, ny });
      while (rings.length > 4) rings.shift();
      if (power > 0.5) {
        const angs = [];
        const k = power > 0.8 ? 5 : 4;
        for (let i = 0; i < k; i++) angs.push((i / (k - 1) - 0.5) * 1.7 + (Math.random() - 0.5) * 0.18);
        streaks.push({ x, y, t0: simT, p: power, nx, ny, angs });
        while (streaks.length > 3) streaks.shift();
      }
    }
    soundThud(power);
    if (power > 0.45) soundChain(power);
  }

  // The leather gives under a glove: how deep a point may sit in the latest dent at (cs, cn). While something keeps
  // pressing on the dented surface the dent is held; once it lets go the dent springs back (and pushes it out).
  function dentSink(cs, cn, depth, fresh) {
    const d = dents[dents.length - 1];
    if (!d) return 0;
    const i = nearestOutline(cs, cn);
    let da = Math.abs(OL.a[i] - OL.a[d.i0]); da = Math.min(da, OL.per - da);
    if (da > 2.2 * d.w) return 0;
    const prof = Math.exp(-(da * da) / (d.w * d.w));
    const sink = (fresh || simT - d.t0 < 0.014 ? d.D : dentDepth(d)) * prof;
    if (depth - sink > -0.3 && simT - d.hold < 0.08) d.hold = simT;
    return Math.max(0, sink);
  }

  function dentNow() {
    let m = 0;
    for (const d of dents) m = Math.max(m, dentDepth(d));
    return m;
  }

  // dent depth at time t: quick press-in, held while pressed, then an underdamped spring back (~150 ms)
  function dentDepth(d) {
    const tin = 0.014;
    const age = simT - d.t0;
    if (age < tin) { const f = age / tin; return d.D * f * (2 - f); }
    const rel = Math.max(d.t0 + tin, d.hold + 1 / 120);
    if (simT < rel) return d.D;
    const t = simT - rel, g = 1 / 0.062, om = TAU / 0.34;
    return d.D * Math.exp(-g * t) * (Math.cos(om * t) + (g / om) * Math.sin(om * t));
  }

  function stepFx(dt) {
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.age += dt;
      if (p.age >= p.life) { parts.splice(i, 1); continue; }
      const dr = Math.exp(-7 * dt);
      p.vx *= dr; p.vy = p.vy * dr + 260 * dt;
      p.x += p.vx * dt; p.y += p.vy * dt;
      if (p.y > -0.5) { p.y = -0.5; p.vy *= -0.2; }
    }
    for (let i = dents.length - 1; i >= 0; i--) if (simT - dents[i].hold > 0.6) dents.splice(i, 1);
    for (let i = rings.length - 1; i >= 0; i--) if (simT - rings[i].t0 > 0.17) rings.splice(i, 1);
    for (let i = streaks.length - 1; i >= 0; i--) if (simT - streaks[i].t0 > 0.16) streaks.splice(i, 1);
    for (let i = flashes.length - 1; i >= 0; i--) if (simT - flashes[i].t0 > 0.12) flashes.splice(i, 1);
  }

  // deformed outline into DN / DSs (body frame); returns the deepest current dent (px)
  function deformOutline() {
    const N = OL.N;
    for (let i = 0; i < N; i++) { DN[i] = 0; DSs[i] = 0; }
    let deepest = 0;
    const calm = reducedMotion();
    for (const d of dents) {
      const dep = dentDepth(d);
      deepest = Math.max(deepest, dep);
      const age = simT - d.t0;
      const a0 = OL.a[d.i0], am = OL.a[d.im];
      const rippleA = calm ? 0 : 0.32 * d.D * Math.exp(-age / 0.1), front = 520 * age, lam = 24;
      for (let i = 0; i < N; i++) {
        let da = Math.abs(OL.a[i] - a0); da = Math.min(da, OL.per - da);
        let dm = Math.abs(OL.a[i] - am); dm = Math.min(dm, OL.per - dm);
        let disp = -dep * Math.exp(-(da * da) / (d.w * d.w)) + 0.26 * dep * Math.exp(-(dm * dm) / (2.9 * d.w * d.w));
        if (rippleA > 0.02 && da < front && da > d.w * 0.6) {
          const edge = Math.min(1, (front - da) / 10);
          disp += rippleA * edge * Math.sin(TAU * (da - front) / lam) * Math.exp(-da / 75);
        }
        DN[i] += disp;
      }
    }
    // shudder: a quick sideways quiver of the leather, strongest mid-bag
    const st = simT - shudT0, sa = calm ? 0 : shudA * Math.exp(-st / 0.14) * Math.sin(TAU * 12.5 * st);
    for (let i = 0; i < N; i++) {
      const disp = DN[i];
      const bump = Math.sin(PI * clamp((OL.os[i] - STRAP) / BAG_LEN, 0, 1));
      DSs[i] = OL.os[i] + OL.ns[i] * disp;
      DN[i] = OL.on[i] + OL.nn[i] * disp + sa * bump;
    }
    return deepest;
  }

  // ---------------------------------------------------------------- sound (WebAudio, synthesised)
  let actx = null, master = null, noiseBuf = null, soundWanted = false, lastSnd = 0;
  function soundReady() { return !!(soundWanted && actx && actx.state === 'running' && master); }

  function enableSound() {
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok) => { if (!done) { done = true; resolve(!!ok); } };
      try {
        const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
        if (!AC) { finish(false); return; }
        if (!actx) {
          actx = new AC();
          const comp = actx.createDynamicsCompressor();
          comp.threshold.value = -12; comp.knee.value = 8; comp.ratio.value = 5; comp.attack.value = 0.002; comp.release.value = 0.12;
          master = actx.createGain(); master.gain.value = 0.85;
          master.connect(comp); comp.connect(actx.destination);
          const len = Math.floor(actx.sampleRate * 0.6);
          noiseBuf = actx.createBuffer(1, len, actx.sampleRate);
          const d = noiseBuf.getChannelData(0);
          for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
        }
        soundWanted = true;
        const check = () => finish(actx.state === 'running');
        if (actx.state !== 'running' && actx.resume) {
          const pr = actx.resume();
          if (pr && pr.then) pr.then(check, () => finish(false)); else check();
          setTimeout(check, 1500);
        } else check();
      } catch (e) { report('enableSound', e); finish(false); }
    });
  }

  function env(g, t, peak, attack, decay) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }

  function soundThud(power) {
    try {
      if (!soundReady()) return;
      const now = actx.currentTime;
      if (now - lastSnd < 0.03) return;
      lastSnd = now;
      const p = clamp(power, 0.05, 1), t = now + 0.004;
      // body of the thud: a low sine dropping in pitch
      const o = actx.createOscillator(), og = actx.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(105 + 50 * p, t);
      o.frequency.exponentialRampToValueAtTime(46 + 6 * p, t + 0.14);
      env(og, t, 0.25 + 0.75 * p, 0.003, 0.16 + 0.16 * p);
      o.connect(og); og.connect(master); o.start(t); o.stop(t + 0.45);
      // the leather slap: low-passed noise burst
      const n = actx.createBufferSource(), lp = actx.createBiquadFilter(), ng = actx.createGain();
      n.buffer = noiseBuf;
      lp.type = 'lowpass'; lp.frequency.setValueAtTime(900 + 2600 * p, t); lp.frequency.exponentialRampToValueAtTime(260, t + 0.09); lp.Q.value = 0.9;
      env(ng, t, 0.22 + 0.6 * p, 0.0015, 0.05 + 0.07 * p);
      n.connect(lp); lp.connect(ng); ng.connect(master);
      n.start(t, Math.random() * 0.4); n.stop(t + 0.2);
      // a dull mid knock for the bigger ones
      if (p > 0.35) {
        const b = actx.createBufferSource(), bp = actx.createBiquadFilter(), bg = actx.createGain();
        b.buffer = noiseBuf; bp.type = 'bandpass'; bp.frequency.value = 340 + 160 * p; bp.Q.value = 2.2;
        env(bg, t, 0.5 * p, 0.002, 0.08);
        b.connect(bp); bp.connect(bg); bg.connect(master);
        b.start(t, Math.random() * 0.4); b.stop(t + 0.15);
      }
    } catch (e) { /* never throw from sound */ }
  }

  // a fist swung hard through the air: band-passed noise sweeping down, louder and brighter with power
  function soundWhoosh(power) {
    try {
      if (!soundReady()) return;
      const p = clamp(power, 0, 1), t = actx.currentTime + 0.003, dur = 0.09 + 0.08 * p;
      const n = actx.createBufferSource(), bp = actx.createBiquadFilter(), g = actx.createGain();
      n.buffer = noiseBuf;
      bp.type = 'bandpass'; bp.Q.value = 1.4;
      bp.frequency.setValueAtTime(1400 + 1800 * p, t);
      bp.frequency.exponentialRampToValueAtTime(380 + 220 * p, t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.05 + 0.16 * p, t + dur * 0.45);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      n.connect(bp); bp.connect(g); g.connect(master);
      n.start(t, Math.random() * 0.4); n.stop(t + dur + 0.02);
    } catch (e) { /* never throw from sound */ }
  }

  function soundChain(power) {
    try {
      if (!soundReady()) return;
      const p = clamp(power, 0, 1), now = actx.currentTime;
      const clicks = 3 + Math.round(4 * p);
      let t = now + 0.03 + Math.random() * 0.02;
      for (let i = 0; i < clicks; i++) {
        const amp = (0.06 + 0.12 * p) * Math.pow(0.8, i);
        const n = actx.createBufferSource(), bp = actx.createBiquadFilter(), g = actx.createGain();
        n.buffer = noiseBuf; bp.type = 'bandpass'; bp.frequency.value = 3000 + Math.random() * 3200; bp.Q.value = 9;
        env(g, t, amp, 0.0008, 0.025);
        n.connect(bp); bp.connect(g); g.connect(master);
        n.start(t, Math.random() * 0.5); n.stop(t + 0.05);
        const o = actx.createOscillator(), og = actx.createGain();
        o.type = 'triangle'; o.frequency.value = 2400 + Math.random() * 2600;
        env(og, t, amp * 0.35, 0.0006, 0.03);
        o.connect(og); og.connect(master); o.start(t); o.stop(t + 0.06);
        t += 0.028 + Math.random() * 0.06;
      }
    } catch (e) { /* never throw from sound */ }
  }

  // ---------------------------------------------------------------- view
  function readView(ctx, view) {
    if (!ctx || typeof ctx.fillRect !== 'function') return null;
    const v = view && typeof view === 'object' ? view : {};
    const cw = ctx.canvas ? (ctx.canvas.clientWidth || ctx.canvas.width || 300) : 300;
    const ch = ctx.canvas ? (ctx.canvas.clientHeight || ctx.canvas.height || 150) : 150;
    const w = Math.min(16384, fin(+v.w) && +v.w > 0 ? +v.w : cw);
    const h = Math.min(16384, fin(+v.h) && +v.h > 0 ? +v.h : ch);
    const scale = fin(+v.scale) && +v.scale > 0.01 ? Math.min(+v.scale, 50) : 1;
    const camX = fin(+v.camX) ? +v.camX : mountX;
    const groundY = fin(+v.groundY) ? +v.groundY : h * 0.7;
    const t = fin(+v.t) ? +v.t : nowS();
    return { w, h, scale, camX, groundY, t };
  }

  // ---------------------------------------------------------------- background
  function drawBackground(ctx, view) {
    const V = readView(ctx, view);
    if (!V) return;
    ctx.save();
    try { paintGymCached(ctx, V, view); } catch (e) { report('drawBackground', e); } finally { ctx.restore(); }
  }

  // Performance: the gym is static but for the dust motes and the clock's hands, so it is rendered once per view
  // (size, resolution, scale, camera on the device-pixel grid, floor line, facing, bag mount) into an opaque cache
  // and blitted unscaled at whole device pixels; the moving bits are drawn over it each frame. view.rs = device px
  // per CSS px, view.ox / view.oy = the CSS-px offset already applied to ctx (screen shake). Without a DOM, or with
  // an odd transform, it paints directly as before.
  let gymCv = null, gymKey = '';
  function paintGymCached(ctx, V, view) {
    const v = view && typeof view === 'object' ? view : {};
    const rs = fin(+v.rs) && +v.rs > 0.1 && +v.rs < 8 ? +v.rs : 0;
    if (!rs || typeof document === 'undefined' || !document.createElement) { paintGym(ctx, V); return; }
    const k = V.scale * rs, Vs = Object.assign({}, V, { camX: Math.round(V.camX * k) / k, groundY: Math.round(V.groundY * rs) / rs });
    const bw = Math.round(V.w * rs), bh = Math.round(V.h * rs);
    const key = [bw, bh, rs, V.scale, Vs.camX, Vs.groundY, face, mountX].join('|');
    if (key !== gymKey || !gymCv) {
      if (!gymCv) gymCv = document.createElement('canvas');
      if (gymCv.width !== bw || gymCv.height !== bh) { gymCv.width = bw; gymCv.height = bh; }
      const g = gymCv.getContext('2d', { alpha: false });
      g.setTransform(rs, 0, 0, rs, 0, 0);
      g.save(); paintGym(g, Vs, 'static'); g.restore();
      gymKey = key;
    }
    const ox = fin(+v.ox) ? Math.round(+v.ox * rs) : 0, oy = fin(+v.oy) ? Math.round(+v.oy * rs) : 0;
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(gymCv, ox, oy);
    ctx.restore();
    paintGym(ctx, Vs, 'anim');
  }

  // part: undefined = all, 'static' = all but the dust motes and the clock's hands, 'anim' = only those
  function paintGym(ctx, V, part) {
    const W = V.w, H = V.h, S = V.scale, CX = V.camX, GY = V.groundY, F = face;
    const HZ = GY - EYE * S;
    const lx = (x, k) => W / 2 + (x - CX) * S * k;
    const ly = (y, k) => HZ + (GY - HZ) * k + y * S * k;
    const AX = mountX;
    const wallBase = ly(0, KW), wallTop = ly(-WALL_H, KW);
    const xl = CX - W / (2 * S * KW) - 40, xr = CX + W / (2 * S * KW) + 40;   // visible wall x range
    if (part === 'anim') {
      for (const wd of windowsInView(AX, F, xl, xr)) drawMotes(ctx, wd, lx, ly, S, V);
      drawClock(ctx, lx(AX + 112 * F, KW), ly(-238, KW), 14.5 * S * KW, V, 'hands');
      return;
    }

    // ceiling and wall
    ctx.fillStyle = '#15191e';
    ctx.fillRect(0, 0, W, Math.max(0, wallTop + 1));
    if (wallTop > 0) {
      // ceiling deck: joists running along the wall, spreading out toward the camera
      ctx.fillStyle = '#1c2127';
      for (let j = 1; j < 12; j++) {
        const k = 400 / (400 / KW - j * 110);
        if (!(k > 0)) break;
        const y0 = ly(-WALL_H, k), y1 = ly(-WALL_H + 14, k);
        if (y1 < 0) break;
        ctx.fillRect(0, y0, W, Math.max(1, y1 - y0));
      }
      ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fillRect(0, wallTop - Math.max(1, 3 * S * KW), W, Math.max(1, 3 * S * KW));
    }
    ctx.fillStyle = '#2a333d';
    ctx.fillRect(0, wallTop, W, wallBase - wallTop + 1);

    // painted block wall: faint mortar lines (skipped when tiny)
    const bh = 20 * S * KW;
    if (bh > 5) {
      ctx.strokeStyle = 'rgba(10,14,18,0.16)'; ctx.lineWidth = 1;
      ctx.beginPath();
      let budget = 4000;
      for (let r = 0; budget > 0; r++) {
        const y0 = -100 - r * 20;
        if (y0 < -WALL_H) break;
        const sy = Math.round(ly(y0, KW)) + 0.5;
        if (sy < -2) break;
        ctx.moveTo(0, sy); ctx.lineTo(W, sy);
        const off = (r % 2) * 20;
        for (let x = Math.floor((xl - AX) / 40) * 40 + AX + off; x < xr && budget-- > 0; x += 40) {
          const sx = Math.round(lx(x, KW)) + 0.5;
          ctx.moveTo(sx, sy); ctx.lineTo(sx, Math.round(ly(y0 + 20, KW)) + 0.5);
        }
      }
      ctx.stroke();
    }

    // daylight glow on the wall around the windows
    const wins = windowsInView(AX, F, xl, xr);
    for (const wd of wins) {
      const gx = lx(wd.x, KW), gy = ly(-(wd.y0 + wd.y1) / 2, KW), rr = wd.w * S * KW * 1.15;
      const g = ctx.createRadialGradient(gx, gy, rr * 0.2, gx, gy, rr);
      g.addColorStop(0, 'rgba(214,226,236,0.10)'); g.addColorStop(1, 'rgba(214,226,236,0)');
      ctx.fillStyle = g; ctx.fillRect(gx - rr, gy - rr, rr * 2, rr * 2);
    }

    // lower wall band and trim
    const bandTop = ly(-104, KW);
    ctx.fillStyle = '#232b34'; ctx.fillRect(0, bandTop, W, wallBase - bandTop + 1);
    ctx.fillStyle = '#36414c'; ctx.fillRect(0, bandTop - Math.max(1, 2 * S * KW), W, Math.max(1, 2 * S * KW));

    // steel columns on the wall
    const ci0 = Math.floor((xl - AX - 600 * F) / 1400) - 1;
    for (let i = ci0; i <= Math.min(ci0 + 40, Math.ceil((xr - AX - 600 * F) / 1400) + 1); i++) {
      const x = AX + 600 * F + i * 1400;
      if (x < xl - 40 || x > xr + 40) continue;
      const a = lx(x - 9, KW), b = lx(x + 9, KW);
      ctx.fillStyle = '#20272f'; ctx.fillRect(a, wallTop, b - a, wallBase - wallTop);
      ctx.fillStyle = '#2d3640'; ctx.fillRect(a, wallTop, Math.max(1, 3 * S * KW), wallBase - wallTop);
      ctx.fillRect(b - Math.max(1, 3 * S * KW), wallTop, Math.max(1, 3 * S * KW), wallBase - wallTop);
    }

    for (const wd of wins) drawWindow(ctx, wd, lx, ly, S);
    drawPosters(ctx, AX, F, xl, xr, lx, ly, S);
    drawSpeedBag(ctx, AX - 470 * F, lx, ly, S, xl, xr);
    drawClock(ctx, lx(AX + 112 * F, KW), ly(-238, KW), 14.5 * S * KW, V, part === 'static' ? 'face' : null);

    // cove base where wall meets floor
    const cove = Math.max(1.5, 7 * S * KW);
    ctx.fillStyle = '#171c21'; ctx.fillRect(0, wallBase - cove, W, cove + 1);

    // floor: rubber tiles
    ctx.fillStyle = '#1d2329'; ctx.fillRect(0, wallBase, W, H - wallBase);
    const kBot = Math.max(KW + 0.01, (H - HZ) / Math.max(1e-6, GY - HZ));
    const Z0 = 400, TILE = 97;
    // training zone (a lighter mat), drawn under the seams
    {
      const x0 = AX - F * 215, x1 = AX + F * 95, kf = Z0 / (Z0 + 120), kn = Math.min(kBot, Z0 / (Z0 - 110));
      ctx.fillStyle = '#222a31';
      quad(ctx, lx(x0, kf), ly(0, kf), lx(x1, kf), ly(0, kf), lx(x1, kn), ly(0, kn), lx(x0, kn), ly(0, kn));
      ctx.strokeStyle = 'rgba(214,224,232,0.08)'; ctx.lineWidth = Math.max(1, 1.1 * S);
      ctx.beginPath();
      ctx.moveTo(lx(x0, kn), ly(0, kn)); ctx.lineTo(lx(x0, kf), ly(0, kf)); ctx.lineTo(lx(x1, kf), ly(0, kf)); ctx.lineTo(lx(x1, kn), ly(0, kn));
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(6,9,12,0.38)'; ctx.lineWidth = Math.max(1, 0.9 * S);
    ctx.beginPath();
    for (let j = -6; j <= 4; j++) {
      const z = Z0 + 48 + j * TILE;
      if (z <= 10) continue;
      const k = Z0 / z;
      if (k <= KW || k >= kBot) continue;
      const y = Math.round(ly(0, k)) + 0.5;
      ctx.moveTo(0, y); ctx.lineTo(W, y);
    }
    const xlB = CX - W / (2 * S * KW) - TILE, xrB = CX + W / (2 * S * KW) + TILE;
    for (let x = Math.floor((xlB - AX) / TILE) * TILE + AX + TILE / 2, n = 0; x < xrB && n < 600; x += TILE, n++) {
      ctx.moveTo(lx(x, KW), ly(0, KW)); ctx.lineTo(lx(x, kBot), ly(0, kBot));
    }
    ctx.stroke();

    drawBench(ctx, AX, F, lx, ly, S, xl, xr);

    // window light on the floor + soft shafts + dust motes
    for (const wd of wins) { drawDaylight(ctx, wd, lx, ly, S, V, kBot); if (part !== 'static') drawMotes(ctx, wd, lx, ly, S, V); }

    drawRing(ctx, AX, F, CX, lx, ly, S, W);

    // ceiling I-beam (at the bag's depth) spanning the top
    drawBeam(ctx, V, AX);
  }

  function quad(ctx, x0, y0, x1, y1, x2, y2, x3, y3) {
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.lineTo(x2, y2); ctx.lineTo(x3, y3); ctx.closePath(); ctx.fill();
  }

  // windows: the main one behind the fighter plus repeats far away (for wide pans)
  function windowsInView(AX, F, xl, xr) {
    const out = [];
    const base = AX - 190 * F, per = 1400;
    for (let i = Math.floor((xl - base) / per) - 1; i <= Math.ceil((xr - base) / per) + 1 && out.length < 12; i++) {
      const x = base + i * per;
      const w = 240;
      if (x + w < xl - 400 || x - w > xr + 400) continue;
      if (Math.abs(x - (AX + 650 * F)) < 260) continue;
      out.push({ x, w, y0: 160, y1: 300, cols: 6, rows: 4, seed: i });
    }
    return out;
  }

  const SUN_X = 0.42, SUN_Z = 0.62;     // daylight direction per px of drop: sideways (toward the bag) and toward the camera

  function drawWindow(ctx, wd, lx, ly, S) {
    const k = KW, x0 = lx(wd.x - wd.w / 2, k), x1 = lx(wd.x + wd.w / 2, k), yT = ly(-wd.y1, k), yB = ly(-wd.y0, k);
    const fr = Math.max(1.5, 4.5 * S * k), mul = Math.max(1, 2 * S * k);
    // recess and frame
    ctx.fillStyle = '#12171c'; ctx.fillRect(x0 - fr, yT - fr, x1 - x0 + fr * 2, yB - yT + fr * 2);
    const g = ctx.createLinearGradient(0, yT, 0, yB);
    g.addColorStop(0, '#d9e5ec'); g.addColorStop(0.6, '#b9ccd8'); g.addColorStop(1, '#a3b8c6');
    ctx.fillStyle = g; ctx.fillRect(x0, yT, x1 - x0, yB - yT);
    // a few panes a touch different (old glass), one tilted open
    const pw = (x1 - x0) / wd.cols, ph = (yB - yT) / wd.rows;
    for (let c = 0; c < wd.cols; c++) for (let r = 0; r < wd.rows; r++) {
      const hv = hash(c * 7.3 + r * 13.1 + wd.seed * 3.7);
      if (hv < 0.22) { ctx.fillStyle = 'rgba(120,145,162,0.22)'; ctx.fillRect(x0 + c * pw, yT + r * ph, pw, ph); }
      else if (hv > 0.93) { ctx.fillStyle = 'rgba(255,255,255,0.18)'; ctx.fillRect(x0 + c * pw, yT + r * ph, pw, ph); }
    }
    {
      const c = 4, r = 1;
      ctx.fillStyle = 'rgba(40,54,66,0.55)';
      ctx.fillRect(x0 + c * pw, yT + r * ph, pw, ph * 0.45);
    }
    // mullions
    ctx.fillStyle = '#141a20';
    for (let c = 1; c < wd.cols; c++) ctx.fillRect(x0 + c * pw - mul / 2, yT, mul, yB - yT);
    for (let r = 1; r < wd.rows; r++) ctx.fillRect(x0, yT + r * ph - mul / 2, x1 - x0, mul);
    // sill
    ctx.fillStyle = '#3a4550'; ctx.fillRect(x0 - fr * 1.6, yB + fr, x1 - x0 + fr * 3.2, Math.max(1, 3 * S * k));
  }

  // monotone-chain convex hull of [x, y] points
  function hull(pts) {
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [], up = [];
    for (const p of pts) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
    for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
    up.pop(); lo.pop();
    return lo.concat(up);
  }

  function drawDaylight(ctx, wd, lx, ly, S, V, kBot) {
    const F = face, Z0 = 400, Zw = Z0 / KW;
    // floor point lit through window point (x, height hgt)
    const fx = (x, hgt) => x + SUN_X * F * hgt;
    const fk = (hgt) => Z0 / Math.max(40, Zw - SUN_Z * hgt);
    const colW = wd.w / wd.cols, rowH = (wd.y1 - wd.y0) / wd.rows, gap = 2.2;
    // lit window grid on the floor
    ctx.fillStyle = 'rgba(255,240,214,0.075)';
    for (let c = 0; c < wd.cols; c++) {
      const xa = wd.x - wd.w / 2 + c * colW + gap / 2, xb = xa + colW - gap;
      for (let r = 0; r < wd.rows; r++) {
        if (c === 4 && r === 1) continue;
        const ha = wd.y0 + r * rowH + gap / 2, hb = ha + rowH - gap;
        const ka = fk(ha), kb = fk(hb);
        if (ka > kBot && kb > kBot) continue;
        quad(ctx, lx(fx(xa, ha), ka), ly(0, ka), lx(fx(xb, ha), ka), ly(0, ka), lx(fx(xb, hb), kb), ly(0, kb), lx(fx(xa, hb), kb), ly(0, kb));
      }
    }
    // shafts: one soft beam per pane column
    for (let c = 0; c < wd.cols; c++) {
      const xa = wd.x - wd.w / 2 + c * colW + gap / 2, xb = xa + colW - gap;
      const pts = [
        [lx(xa, KW), ly(-wd.y0, KW)], [lx(xb, KW), ly(-wd.y0, KW)], [lx(xa, KW), ly(-wd.y1, KW)], [lx(xb, KW), ly(-wd.y1, KW)],
        [lx(fx(xa, wd.y0), fk(wd.y0)), ly(0, fk(wd.y0))], [lx(fx(xb, wd.y0), fk(wd.y0)), ly(0, fk(wd.y0))],
        [lx(fx(xa, wd.y1), fk(wd.y1)), ly(0, fk(wd.y1))], [lx(fx(xb, wd.y1), fk(wd.y1)), ly(0, fk(wd.y1))],
      ];
      const hpts = hull(pts);
      if (hpts.length < 3) continue;
      const gx0 = lx(wd.x, KW), gy0 = ly(-(wd.y0 + wd.y1) / 2, KW);
      const gx1 = lx(fx(wd.x, (wd.y0 + wd.y1) / 2), fk((wd.y0 + wd.y1) / 2)), gy1 = ly(0, fk((wd.y0 + wd.y1) / 2));
      const g = ctx.createLinearGradient(gx0, gy0, gx1, gy1);
      const a = 0.035 + 0.02 * hash(c * 3.1 + wd.seed);
      g.addColorStop(0, `rgba(255,242,220,${a.toFixed(3)})`); g.addColorStop(1, 'rgba(255,242,220,0.006)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.moveTo(hpts[0][0], hpts[0][1]);
      for (let i = 1; i < hpts.length; i++) ctx.lineTo(hpts[i][0], hpts[i][1]);
      ctx.closePath(); ctx.fill();
    }
  }

  // dust motes drifting in the daylight shafts (animated: drawn over the cached gym)
  function drawMotes(ctx, wd, lx, ly, S, V) {
    const F = face, Z0 = 400, Zw = Z0 / KW;
    const calm = reducedMotion(), t = calm ? 0 : V.t;
    const nm = 16, ga = ctx.globalAlpha;
    ctx.fillStyle = 'rgba(255,246,228,0.5)';
    for (let i = 0; i < nm; i++) {
      const h1 = hash(i * 1.7 + wd.seed * 9.1), h2 = hash(i * 2.9 + 4.4), h3 = hash(i * 5.3 + 1.2);
      const hgt0 = wd.y0 + (wd.y1 - wd.y0) * h2;
      const xw = wd.x - wd.w / 2 + wd.w * h1;
      const f = (h3 + t * 0.012 * (0.5 + h1)) % 1;                    // how far along the beam
      const hgt = hgt0 * (1 - f);
      const x = xw + SUN_X * F * (hgt0 - hgt) + Math.sin(t * 0.7 + i) * 3;
      const k = Z0 / Math.max(40, Zw - SUN_Z * (hgt0 - hgt));
      const y = -hgt + Math.cos(t * 0.5 + i * 2) * 2;
      const tw = 0.35 + 0.65 * Math.abs(Math.sin(t * 1.3 + i * 1.7));
      const rr = Math.max(0.6, (0.6 + h2 * 0.7) * Math.min(2, S * k));
      ctx.globalAlpha = ga * tw * Math.sin(PI * f);
      ctx.beginPath(); ctx.arc(lx(x, k), ly(y, k), rr, 0, TAU); ctx.fill();
    }
    ctx.globalAlpha = ga;
  }

  function drawPosters(ctx, AX, F, xl, xr, lx, ly, S) {
    const k = KW;
    const list = [
      { x: AX + 258 * F, y: -172, w: 60, h: 84, kind: 0, rot: -0.025 },
      { x: AX - 540 * F, y: -176, w: 56, h: 80, kind: 1, rot: 0.02 },
      { x: AX + 1180 * F, y: -170, w: 58, h: 82, kind: 1, rot: -0.015 },
      { x: AX - 1420 * F, y: -172, w: 60, h: 84, kind: 0, rot: 0.02 },
    ];
    for (const p of list) {
      if (p.x < xl - 100 || p.x > xr + 100) continue;
      const cx = lx(p.x, k), cy = ly(p.y, k), sc = S * k;
      ctx.save();
      ctx.translate(cx, cy); ctx.rotate(p.rot); ctx.scale(sc, sc);
      const w = p.w, h = p.h;
      ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.fillRect(-w / 2 + 1.5, -h / 2 + 2, w, h);
      const big = sc * 13 >= 5;     // enough pixels for type
      if (p.kind === 0) {
        ctx.fillStyle = '#e3ddd0'; ctx.fillRect(-w / 2, -h / 2, w, h);
        ctx.fillStyle = INK; ctx.fillRect(-w / 2, -h / 2, w, 30);
        ctx.fillStyle = ACCENT; ctx.fillRect(-w / 2, -h / 2 + 30, w, 4);
        // two abstract gloves (circles), no people
        ctx.fillStyle = INK;
        ctx.beginPath(); ctx.arc(-9, 14, 8, 0, TAU); ctx.arc(9, 14, 8, 0, TAU); ctx.fill();
        ctx.fillStyle = ACCENT; ctx.beginPath(); ctx.arc(9, 14, 8, 0, TAU); ctx.fill();
        if (big) {
          ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
          ctx.fillStyle = '#ffffff'; ctx.font = `800 13px ${FONT}`; ctx.fillText('FIGHT', 0, -h / 2 + 14);
          ctx.fillStyle = ACCENT; ctx.fillText('NIGHT', 0, -h / 2 + 27);
          ctx.fillStyle = INK; ctx.font = `600 6px ${FONT}`; ctx.fillText('SAT  ·  9 PM', 0, -h / 2 + 44);
          ctx.font = `800 7px ${FONT}`; ctx.fillText('MAIN EVENT', 0, h / 2 - 6);
        } else {
          ctx.fillStyle = 'rgba(27,31,36,0.6)'; ctx.fillRect(-w / 2 + 8, -h / 2 + 40, w - 16, 3); ctx.fillRect(-w / 2 + 12, h / 2 - 9, w - 24, 3);
        }
      } else {
        ctx.fillStyle = '#16191d'; ctx.fillRect(-w / 2, -h / 2, w, h);
        ctx.fillStyle = ACCENT; ctx.fillRect(-w / 2 + 6, 6, w - 12, 3);
        if (big) {
          ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
          ctx.fillStyle = '#f2f4f6'; ctx.font = `800 14px ${FONT}`;
          ctx.fillText('TRAIN', 0, -12); ctx.fillText('HARD', 0, 2);
          ctx.fillStyle = '#9aa6b2'; ctx.font = `600 5.5px ${FONT}`; ctx.fillText('NO DAYS OFF', 0, 22);
        } else {
          ctx.fillStyle = 'rgba(242,244,246,0.7)'; ctx.fillRect(-w / 2 + 8, -22, w - 16, 5); ctx.fillRect(-w / 2 + 10, -10, w - 20, 5);
        }
      }
      // tape
      ctx.fillStyle = 'rgba(225,220,205,0.55)';
      ctx.fillRect(-w / 2 - 3, -h / 2 - 2, 9, 4); ctx.fillRect(w / 2 - 6, -h / 2 - 2, 9, 4);
      ctx.restore();
    }
  }

  // a speed-bag platform on the wall: bracket, board, swivel and the little teardrop bag
  function drawSpeedBag(ctx, x, lx, ly, S, xl, xr) {
    if (x < xl - 60 || x > xr + 60) return;
    const k = KW, sc = S * k;
    if (sc < 0.25) return;
    ctx.save();
    ctx.translate(lx(x, k), ly(-214, k)); ctx.scale(sc, sc);
    ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.fillRect(-26, 3, 52, 5);
    ctx.fillStyle = '#14181c'; ctx.fillRect(-3, 0, 6, 24); ctx.fillRect(-16, 18, 32, 3);   // bracket
    ctx.fillStyle = '#2f3842'; roundRect(ctx, -27, -5, 54, 7, 2); ctx.fill();                // board
    ctx.fillStyle = '#46525e'; ctx.fillRect(-27, -5, 54, 1.4);
    ctx.fillStyle = '#7b8792'; ctx.fillRect(-1.2, 2, 2.4, 4);                                // swivel
    ctx.fillStyle = '#7a1a1e';
    ctx.beginPath(); ctx.moveTo(0, 5);
    ctx.bezierCurveTo(6.5, 7, 7.5, 18, 4.5, 24); ctx.quadraticCurveTo(0, 28, -4.5, 24);
    ctx.bezierCurveTo(-7.5, 18, -6.5, 7, 0, 5); ctx.fill();
    ctx.fillStyle = 'rgba(255,205,195,0.16)'; ctx.fillRect(-3.4, 10, 1.6, 10);
    ctx.restore();
  }

  // a bench under the window, just in front of the wall, with a folded towel
  function drawBench(ctx, AX, F, lx, ly, S, xl, xr) {
    const k = 0.735, a = AX - 372 * F, b = AX - 236 * F, xa = Math.min(a, b), xb = Math.max(a, b);
    if (xb < xl - 40 || xa > xr + 40) return;
    const seat = 44, th = 6;
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    quad(ctx, lx(xa - 4, k), ly(0, k), lx(xb + 4, k), ly(0, k), lx(xb + 10, k * 1.04), ly(0, k * 1.04), lx(xa + 2, k * 1.04), ly(0, k * 1.04));
    ctx.fillStyle = '#121519';
    for (const x of [xa + 9, xb - 13]) ctx.fillRect(lx(x, k), ly(-seat, k), Math.max(1, 4 * S * k), ly(0, k) - ly(-seat, k));
    ctx.fillRect(lx(xa + 9, k), ly(-14, k), lx(xb - 9, k) - lx(xa + 9, k), Math.max(1, 3 * S * k));
    ctx.fillStyle = '#2f3842'; ctx.fillRect(lx(xa, k), ly(-seat - th, k), lx(xb, k) - lx(xa, k), ly(-seat, k) - ly(-seat - th, k));
    ctx.fillStyle = '#45515d'; ctx.fillRect(lx(xa, k), ly(-seat - th, k), lx(xb, k) - lx(xa, k), Math.max(1, 1.5 * S * k));
    const tx = F > 0 ? xa + 18 : xb - 48;
    ctx.fillStyle = '#d6d1c6'; ctx.fillRect(lx(tx, k), ly(-seat - th - 7, k), lx(tx + 30, k) - lx(tx, k), ly(-seat - th, k) - ly(-seat - th - 7, k));
    ctx.fillStyle = 'rgba(0,0,0,0.12)'; ctx.fillRect(lx(tx, k), ly(-seat - th - 3.5, k), lx(tx + 30, k) - lx(tx, k), Math.max(1, 1.2 * S * k));
    ctx.fillStyle = ACCENT; ctx.fillRect(lx(tx + 24, k), ly(-seat - th - 7, k), Math.max(1, 2 * S * k), ly(-seat - th, k) - ly(-seat - th - 7, k));
  }

  function drawClock(ctx, x, y, r, V, only) {
    if (r < 2) return;
    if (only !== 'hands') {
    ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.beginPath(); ctx.arc(x + r * 0.08, y + r * 0.12, r * 1.06, 0, TAU); ctx.fill();
    ctx.fillStyle = INK; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
    ctx.fillStyle = '#e3e8ec'; ctx.beginPath(); ctx.arc(x, y, r * 0.84, 0, TAU); ctx.fill();
    ctx.strokeStyle = INK; ctx.lineCap = 'round';
    for (let i = 0; i < 12; i++) {
      const a = i * TAU / 12, l = i % 3 === 0 ? 0.2 : 0.1;
      ctx.lineWidth = Math.max(0.6, r * (i % 3 === 0 ? 0.07 : 0.04));
      ctx.beginPath(); ctx.moveTo(x + Math.sin(a) * r * 0.78, y - Math.cos(a) * r * 0.78);
      ctx.lineTo(x + Math.sin(a) * r * (0.78 - l), y - Math.cos(a) * r * (0.78 - l)); ctx.stroke();
    }
    }
    if (only === 'face') return;
    let hh = 10, mm = 10, ss = 0;
    try { const d = new Date(); hh = d.getHours(); mm = d.getMinutes(); ss = d.getSeconds() + (reducedMotion() ? 0 : d.getMilliseconds() / 1000); } catch (e) { /* default */ }
    const hand = (a, len, wdt, col) => {
      ctx.strokeStyle = col; ctx.lineWidth = Math.max(0.6, wdt);
      ctx.beginPath(); ctx.moveTo(x - Math.sin(a) * len * 0.18, y + Math.cos(a) * len * 0.18);
      ctx.lineTo(x + Math.sin(a) * len, y - Math.cos(a) * len); ctx.stroke();
    };
    hand(((hh % 12) + mm / 60) * TAU / 12, r * 0.45, r * 0.11, INK);
    hand((mm + ss / 60) * TAU / 60, r * 0.66, r * 0.075, INK);
    hand(ss * TAU / 60, r * 0.7, r * 0.04, ACCENT);
    ctx.fillStyle = INK; ctx.beginPath(); ctx.arc(x, y, Math.max(0.8, r * 0.07), 0, TAU); ctx.fill();
  }

  function drawRing(ctx, AX, F, CX, lx, ly, S, W) {
    const xr = AX + 330 * F, far = xr + 700 * F;
    const kf = KR_F, kb = KR_B;
    // skip when fully off screen
    const sxa = lx(xr, kf), sxb = lx(far, kf);
    if (Math.max(sxa, sxb) < -20 && Math.max(lx(xr, kb), lx(far, kb)) < -20) return;
    if (Math.min(sxa, sxb) > W + 20 && Math.min(lx(xr, kb), lx(far, kb)) > W + 20) return;
    const ROPES = [28, 60, 92, 124], POST = 232;
    const ropeCol = (i) => (i === 3 ? ACCENT : '#cdd3d9');
    const sideVisible = (xr - CX) * F > 0;
    // back corner post (by the wall) and the side ropes running back to it
    const postW = 5;
    const drawPost = (k) => {
      const a = lx(xr - postW / 2, k), b = lx(xr + postW / 2, k);
      ctx.fillStyle = '#121519'; ctx.fillRect(a, ly(-POST, k), b - a, ly(-RING_H, k) - ly(-POST, k));
      ctx.fillStyle = '#4b5661'; ctx.fillRect(a, ly(-POST, k), b - a, Math.max(1, 2 * S * k));
    };
    drawPost(kb);
    // ring canvas top (seen just from above eye level) and the platform
    ctx.fillStyle = '#56626e';
    quad(ctx, lx(xr, kf), ly(-RING_H, kf), lx(far, kf), ly(-RING_H, kf), lx(far, kb), ly(-RING_H, kb), lx(xr, kb), ly(-RING_H, kb));
    if (sideVisible) {
      ctx.fillStyle = '#1e252c';
      quad(ctx, lx(xr, kf), ly(0, kf), lx(xr, kf), ly(-RING_H, kf), lx(xr, kb), ly(-RING_H, kb), lx(xr, kb), ly(0, kb));
      ctx.fillStyle = '#343f4a';
      quad(ctx, lx(xr, kf), ly(-RING_H, kf), lx(xr, kb), ly(-RING_H, kb), lx(xr, kb), ly(-RING_H + 6, kb), lx(xr, kf), ly(-RING_H + 6, kf));
    }
    ctx.lineCap = 'round';
    for (let i = 0; i < ROPES.length; i++) {
      const hgt = RING_H + ROPES[i];
      ctx.strokeStyle = ropeCol(i); ctx.lineWidth = Math.max(1, 2.3 * S * (kf + kb) / 2);
      ctx.beginPath(); ctx.moveTo(lx(xr, kf), ly(-hgt, kf));
      ctx.quadraticCurveTo(lx(xr, (kf + kb) / 2), ly(-hgt + 2.5, (kf + kb) / 2), lx(xr, kb), ly(-hgt, kb));
      ctx.stroke();
    }
    // front apron: padded edge, skirt with a few panel seams, shadow at the floor
    ctx.fillStyle = '#29323b';
    quad(ctx, lx(xr, kf), ly(0, kf), lx(far, kf), ly(0, kf), lx(far, kf), ly(-RING_H, kf), lx(xr, kf), ly(-RING_H, kf));
    const eh = Math.max(1, 7 * S * kf);
    ctx.fillStyle = '#3d4955';
    ctx.fillRect(Math.min(sxa, sxb), ly(-RING_H, kf), Math.abs(sxb - sxa), eh);
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    ctx.fillRect(Math.min(sxa, sxb), ly(-RING_H, kf), Math.abs(sxb - sxa), Math.max(1, S * kf));
    ctx.fillStyle = 'rgba(0,0,0,0.16)';
    for (let i = 1; i < 7; i++) { const x = lx(xr + F * i * 100, kf); ctx.fillRect(x, ly(-RING_H, kf) + eh, Math.max(1, S * kf), ly(0, kf) - ly(-RING_H, kf) - eh); }
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.fillRect(Math.min(sxa, sxb), ly(-8, kf), Math.abs(sxb - sxa), ly(0, kf) - ly(-8, kf));
    // front ropes along the near side
    for (let i = 0; i < ROPES.length; i++) {
      const hgt = RING_H + ROPES[i];
      ctx.strokeStyle = ropeCol(i); ctx.lineWidth = Math.max(1, 2.5 * S * kf);
      ctx.beginPath(); ctx.moveTo(lx(xr, kf), ly(-hgt, kf));
      ctx.quadraticCurveTo(lx((xr + far) / 2, kf), ly(-hgt + 6, kf), lx(far, kf), ly(-hgt, kf));
      ctx.stroke();
    }
    // front corner post + turnbuckle pad
    drawPost(kf);
    const pa = lx(xr - 5.5, kf), pb = lx(xr + 5.5, kf), pt = ly(-(RING_H + 134), kf), pbm = ly(-(RING_H + 18), kf);
    ctx.fillStyle = '#2b333c';
    roundRect(ctx, Math.min(pa, pb), pt, Math.abs(pb - pa), pbm - pt, Math.max(1, 3 * S * kf)); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(Math.min(pa, pb) + Math.abs(pb - pa) * 0.2, pt + 2, Math.max(1, Math.abs(pb - pa) * 0.18), pbm - pt - 4);
  }

  function roundRect(ctx, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h - r); ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h); ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r); ctx.arcTo(x, y, x + r, y, r); ctx.closePath();
  }

  function drawBeam(ctx, V, AX) {
    const S = V.scale, W = V.w;
    const SY = (y) => V.groundY + y * S, SX = (x) => (x - V.camX) * S + W / 2;
    const yb = SY(BEAM_Y), yt = SY(BEAM_Y - BEAM_H);
    if (yb < -2) return;
    const fl = Math.max(1.5, 3.5 * S);
    ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.fillRect(0, yb, W, Math.max(1, 3 * S));      // soft shadow under the flange
    ctx.fillStyle = '#20262d'; ctx.fillRect(0, yt, W, yb - yt);                          // web
    ctx.fillStyle = '#323b45'; ctx.fillRect(0, yt, W, fl);                               // top flange
    ctx.fillStyle = '#394450'; ctx.fillRect(0, yb - fl, W, fl);                          // bottom flange
    ctx.fillStyle = '#56636f'; ctx.fillRect(0, yb - Math.max(1, 0.9 * S), W, Math.max(1, 0.9 * S));
    ctx.fillStyle = 'rgba(0,0,0,0.3)'; ctx.fillRect(0, yt + fl, W, Math.max(1, 1.5 * S));
    const left = V.camX - W / (2 * S) - 60, right = V.camX + W / (2 * S) + 60;
    // web stiffeners
    ctx.fillStyle = '#2a323b';
    for (let x = Math.floor((left - AX) / 104) * 104 + AX + 52, n = 0; x < right && n < 400; x += 104, n++) ctx.fillRect(SX(x) - Math.max(1, S), yt + fl, Math.max(1, 2 * S), yb - yt - 2 * fl);
    // splice plates with bolts
    for (let x = Math.floor((left - AX) / 520) * 520 + AX + 260, n = 0; x < right && n < 100; x += 520, n++) {
      const a = SX(x - 15), b = SX(x + 15);
      ctx.fillStyle = '#2c353f'; ctx.fillRect(a, yt + fl + S, b - a, yb - yt - 2 * fl - 2 * S);
      ctx.fillStyle = '#6a7581';
      for (const dx of [-9, -3, 3, 9]) for (const dy of [0.33, 0.67]) {
        ctx.beginPath(); ctx.arc(SX(x + dx), yt + (yb - yt) * dy, Math.max(0.7, 1.2 * S), 0, TAU); ctx.fill();
      }
    }
    // bolts along the bottom flange
    for (let x = Math.floor((left - AX) / 52) * 52 + AX + 26, n = 0; x < right && n < 800; x += 52, n++) {
      ctx.fillStyle = '#6a7581'; ctx.beginPath(); ctx.arc(SX(x), yb - fl / 2, Math.max(0.7, 1.15 * S), 0, TAU); ctx.fill();
      ctx.fillStyle = '#1c2228'; ctx.beginPath(); ctx.arc(SX(x), yb - fl / 2, Math.max(0.3, 0.45 * S), 0, TAU); ctx.fill();
    }
  }

  // ---------------------------------------------------------------- bag
  function drawBag(ctx, view) {
    const V = readView(ctx, view);
    if (!V) return;
    ctx.save();
    try { paintBag(ctx, V); } catch (e) { report('drawBag', e); } finally { ctx.restore(); }
  }

  function paintBag(ctx, V) {
    const S = V.scale, W = V.w;
    const SX = (x) => (x - V.camX) * S + W / 2, SY = (y) => V.groundY + y * S;
    const P = pose(), F = face;
    const sw = { x: q[0], y: q[1] };
    const bot = { x: P.sx + (STRAP + BAG_LEN) * P.ux, y: P.sy + (STRAP + BAG_LEN) * P.uy };
    const ctr = { x: P.sx + D * P.ux, y: P.sy + D * P.uy };

    // floor shadow (soft), follows the swing
    {
      const hgt = Math.max(0, -bot.y);
      const sx = SX(bot.x * 0.6 + ctr.x * 0.4), sy = SY(3), rx = (27 + hgt * 0.06) * S, ry = 5.5 * S;
      const a = 0.55 * clamp(1 - hgt / 260, 0.3, 1);
      ctx.save(); ctx.translate(sx, sy); ctx.scale(1, ry / rx);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
      g.addColorStop(0, `rgba(0,0,0,${a.toFixed(3)})`); g.addColorStop(0.55, `rgba(0,0,0,${(a * 0.55).toFixed(3)})`); g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, rx, 0, TAU); ctx.fill();
      ctx.restore();
    }

    // ceiling plate + eye bolt
    const mx = SX(mountX), my = SY(MOUNT_Y);
    ctx.fillStyle = '#46515c'; ctx.fillRect(SX(mountX - 11), SY(BEAM_Y), 22 * S, 2.8 * S);
    ctx.fillStyle = '#5c6874'; ctx.fillRect(SX(mountX - 11), SY(BEAM_Y), 22 * S, Math.max(0.6, 0.7 * S));
    ctx.fillStyle = '#88939e';
    for (const dx of [-7.5, 7.5]) {
      const bx = SX(mountX + dx), by = SY(BEAM_Y + 1.4), br = Math.max(0.7, 1.35 * S);
      ctx.beginPath();
      for (let k = 0; k < 6; k++) { const a = k * PI / 3 + PI / 6; ctx.lineTo(bx + Math.cos(a) * br, by + Math.sin(a) * br); }
      ctx.closePath(); ctx.fill();
    }
    ctx.fillStyle = '#5a6570'; ctx.fillRect(mx - 0.8 * S, SY(BEAM_Y + 2.6), 1.6 * S, (MOUNT_Y - BEAM_Y - 2.6 - 1.2) * S);
    ctx.strokeStyle = '#8994a0'; ctx.lineWidth = Math.max(0.8, 1.2 * S);
    ctx.beginPath(); ctx.arc(mx, my - 0.2 * S, 1.9 * S, 0, TAU); ctx.stroke();

    // chain: links from the ceiling eye down to the swivel, with rattle and slack sag
    {
      const ex = mountX, ey = MOUNT_Y + 1.5, bx = sw.x - (sw.x - mountX) * (4 / CHAIN), by = sw.y - (sw.y - MOUNT_Y) * (4 / CHAIN);
      const dx = bx - ex, dy = by - ey, len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len, nx = -uy, ny = ux;
      const age = simT - rattleT0, ra = reducedMotion() ? 0 : rattleA * Math.exp(-age / 0.28);
      const sag = Math.sqrt(Math.max(0, 3 * CHAIN * slackAmt / 8)) * F;
      const nL = 8, pitch = len / nL;
      const off = (f) => sag * Math.sin(PI * f) + ra * (Math.sin(PI * f) * Math.sin(TAU * 16 * age) + 0.45 * Math.sin(TAU * f) * Math.sin(TAU * 27 * age + 1.3));
      for (let i = 0; i < nL; i++) {
        const f0 = i / nL, f1 = (i + 1) / nL, fm = (f0 + f1) / 2;
        const o0 = off(f0), o1 = off(f1), om = off(fm);
        const cx = ex + ux * pitch * (i + 0.5) + nx * om, cy = ey + uy * pitch * (i + 0.5) + ny * om;
        const ang = Math.atan2((uy * pitch + ny * (o1 - o0)), (ux * pitch + nx * (o1 - o0)));
        ctx.save(); ctx.translate(SX(cx), SY(cy)); ctx.rotate(ang);
        if (i % 2 === 0) {
          ctx.strokeStyle = '#8f9ba6'; ctx.lineWidth = Math.max(0.7, 1.15 * S);
          ctx.beginPath(); ctx.ellipse(0, 0, pitch * 0.68 * S, 1.75 * S, 0, 0, TAU); ctx.stroke();
        } else {
          ctx.fillStyle = '#65717c';
          roundRect(ctx, -pitch * 0.68 * S, -0.65 * S, pitch * 1.36 * S, 1.3 * S, 0.65 * S); ctx.fill();
        }
        ctx.restore();
      }
    }

    // swivel barrel (along the chain) and the strap ring
    {
      const dx = sw.x - mountX, dy = sw.y - MOUNT_Y, l = Math.hypot(dx, dy) || 1;
      const ang = Math.atan2(dy, dx);
      ctx.save(); ctx.translate(SX(sw.x - dx / l * 2.6), SY(sw.y - dy / l * 2.6)); ctx.rotate(ang);
      ctx.fillStyle = '#7b8792'; roundRect(ctx, -3.4 * S, -2.1 * S, 6.8 * S, 4.2 * S, 1.6 * S); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.22)'; ctx.fillRect(-2.6 * S, -1.5 * S, 5.2 * S, 0.8 * S);
      ctx.restore();
    }

    // the bag, drawn in its own frame (x = across, y = down from the swivel)
    ctx.save();
    ctx.translate(SX(P.sx), SY(P.sy)); ctx.scale(S, S); ctx.rotate(-P.th);
    // straps from the D-rings up to the ring
    const ringY = 1.6;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#15181c'; ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(-(BAG_R - 5), STRAP + 0.4); ctx.lineTo(-0.9, ringY + 1.2);
    ctx.moveTo(BAG_R - 5, STRAP + 0.4); ctx.lineTo(0.9, ringY + 1.2);
    ctx.stroke();
    ctx.strokeStyle = '#2a2f35'; ctx.lineWidth = 2.4;
    ctx.beginPath(); ctx.moveTo(-3.2 * F, STRAP + 0.2); ctx.lineTo(0, ringY + 1.2); ctx.stroke();
    ctx.strokeStyle = '#8f9ba6'; ctx.lineWidth = 1.1;
    ctx.beginPath(); ctx.arc(0, ringY, 1.9, 0, TAU); ctx.stroke();

    deformOutline();
    // silhouette
    ctx.beginPath(); ctx.moveTo(DN[0], DSs[0]);
    for (let i = 1; i < OL.N; i++) ctx.lineTo(DN[i], DSs[i]);
    ctx.closePath();
    ctx.fillStyle = '#7a1a1e'; ctx.fill();
    ctx.save(); ctx.clip();
    const T = STRAP, B = STRAP + BAG_LEN;
    // cylinder shading with one soft vertical sheen on the window side
    {
      const g = ctx.createLinearGradient(-BAG_R * F, 0, BAG_R * F, 0);
      g.addColorStop(0, 'rgba(30,4,6,0.35)');
      g.addColorStop(0.16, 'rgba(255,190,180,0.05)');
      g.addColorStop(0.3, 'rgba(255,205,195,0.17)');
      g.addColorStop(0.44, 'rgba(255,190,180,0.03)');
      g.addColorStop(0.75, 'rgba(20,0,2,0.12)');
      g.addColorStop(1, 'rgba(18,0,2,0.42)');
      ctx.fillStyle = g; ctx.fillRect(-BAG_R - 6, T - 6, BAG_R * 2 + 12, BAG_LEN + 12);
    }
    // darker top and bottom caps
    ctx.fillStyle = 'rgba(40,4,8,0.55)';
    ctx.fillRect(-BAG_R - 6, T - 6, BAG_R * 2 + 12, 16);
    ctx.fillRect(-BAG_R - 6, B - 9, BAG_R * 2 + 12, 15);
    // stitched seams: cap seams and two panel seams
    ctx.strokeStyle = 'rgba(20,2,4,0.55)'; ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(-BAG_R - 2, T + 10); ctx.lineTo(BAG_R + 2, T + 10);
    ctx.moveTo(-BAG_R - 2, B - 9); ctx.lineTo(BAG_R + 2, B - 9);
    const seamA = -0.52 * BAG_R * F, seamB = 0.42 * BAG_R * F;
    ctx.moveTo(seamA, T + 10); ctx.lineTo(seamA, B - 9);
    ctx.moveTo(seamB, T + 10); ctx.lineTo(seamB, B - 9);
    ctx.stroke();
    if (S * 0.9 > 0.9) {
      ctx.strokeStyle = 'rgba(255,214,200,0.28)'; ctx.lineWidth = 0.55; ctx.setLineDash([1.4, 1.6]);
      ctx.beginPath();
      ctx.moveTo(-BAG_R, T + 11.6); ctx.lineTo(BAG_R, T + 11.6);
      ctx.moveTo(-BAG_R, B - 10.6); ctx.lineTo(BAG_R, B - 10.6);
      ctx.moveTo(seamA + 1.3, T + 12); ctx.lineTo(seamA + 1.3, B - 11);
      ctx.moveTo(seamB + 1.3, T + 12); ctx.lineTo(seamB + 1.3, B - 11);
      ctx.stroke(); ctx.setLineDash([]);
    }
    // dents: a dark crease inside the notch and a lit lip below it
    for (const d of dents) {
      const dep = dentDepth(d);
      if (dep < 0.25) continue;
      const i = d.i0, n0 = OL.on[i], s0 = OL.os[i], nn = OL.nn[i], ns = OL.ns[i];
      const cx = n0 - nn * dep * 0.9, cy = s0 - ns * dep * 0.9;
      const a = clamp(dep / 8, 0, 1);
      ctx.save(); ctx.translate(cx, cy); ctx.rotate(Math.atan2(ns, nn));
      const rx = 2.2 + dep * 0.8, ry = d.w * 1.15;
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, ry);
      g.addColorStop(0, `rgba(18,0,2,${(0.55 * a).toFixed(3)})`); g.addColorStop(1, 'rgba(18,0,2,0)');
      ctx.scale(rx / ry, 1); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, ry, 0, TAU); ctx.fill();
      ctx.restore();
    }
    // brief light flash on the leather where the glove landed
    for (const f of flashes) {
      const age = simT - f.t0, u = age / 0.12;
      if (u >= 1) continue;
      const r = 6 + 10 * f.p;
      const g = ctx.createRadialGradient(f.cn, f.cs, 0, f.cn, f.cs, r);
      g.addColorStop(0, `rgba(255,236,226,${(0.32 * f.p * (1 - u) * (1 - u)).toFixed(3)})`); g.addColorStop(1, 'rgba(255,236,226,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(f.cn, f.cs, r, 0, TAU); ctx.fill();
    }
    ctx.restore();   // clip
    // D-rings on leather tabs riveted to the top rim
    for (const sgn of [-1, 1]) {
      ctx.fillStyle = '#3a0b0e'; roundRect(ctx, sgn * (BAG_R - 5) - 1.6, T - 0.4, 3.2, 5.2, 0.8); ctx.fill();
      ctx.fillStyle = '#a3aeb8'; ctx.beginPath(); ctx.arc(sgn * (BAG_R - 5), T + 3, 0.55, 0, TAU); ctx.fill();
      ctx.strokeStyle = '#a3aeb8'; ctx.lineWidth = 0.85;
      ctx.beginPath(); ctx.arc(sgn * (BAG_R - 5), T - 0.4, 1.45, PI, TAU); ctx.lineTo(sgn * (BAG_R - 5) + 1.45, T + 0.5); ctx.lineTo(sgn * (BAG_R - 5) - 1.45, T + 0.5); ctx.closePath(); ctx.stroke();
    }
    ctx.restore();   // bag frame
  }

  // ---------------------------------------------------------------- FX
  function drawFx(ctx, view) {
    const V = readView(ctx, view);
    if (!V) return;
    if (!parts.length && !rings.length && !streaks.length) return;
    ctx.save();
    try { paintFx(ctx, V); } catch (e) { report('drawFx', e); } finally { ctx.restore(); }
  }

  function paintFx(ctx, V) {
    const S = V.scale;
    const SX = (x) => (x - V.camX) * S + V.w / 2, SY = (y) => V.groundY + y * S;
    // impact rings
    for (const r of rings) {
      const u = (simT - r.t0) / 0.17;
      if (u >= 1 || u < 0) continue;
      const e = 1 - Math.pow(1 - u, 3);
      const rad = (4 + (7 + 17 * r.p) * e) * S;
      ctx.strokeStyle = `rgba(255,250,244,${(0.55 * Math.sqrt(r.p) * (1 - u) * (1 - u)).toFixed(3)})`;
      ctx.lineWidth = Math.max(0.6, (2.4 - 1.6 * u) * S);
      ctx.beginPath(); ctx.arc(SX(r.x), SY(r.y), rad, 0, TAU); ctx.stroke();
    }
    // thwack streaks for big hits
    ctx.lineCap = 'round';
    for (const s of streaks) {
      const u = (simT - s.t0) / 0.16;
      if (u >= 1 || u < 0) continue;
      const tx = -s.ny, ty = s.nx;
      for (const a of s.angs) {
        const dx = s.nx * Math.cos(a) + tx * Math.sin(a), dy = s.ny * Math.cos(a) + ty * Math.sin(a);
        const r0 = 10 + 16 * u, r1 = r0 + (8 + 14 * s.p) * (1 - u);
        ctx.strokeStyle = `rgba(255,255,255,${(0.85 * (1 - u)).toFixed(3)})`;
        ctx.lineWidth = Math.max(0.8, 1.9 * S * (1 - 0.5 * u));
        ctx.beginPath(); ctx.moveTo(SX(s.x + dx * r0), SY(s.y + dy * r0)); ctx.lineTo(SX(s.x + dx * r1), SY(s.y + dy * r1)); ctx.stroke();
      }
    }
    // fine dust / chalk off the leather
    for (const p of parts) {
      const u = p.age / p.life;
      const a = 0.9 * p.c * (1 - u) * (1 - u);
      ctx.fillStyle = `rgba(240,236,228,${a.toFixed(3)})`;
      ctx.beginPath(); ctx.arc(SX(p.x), SY(p.y), Math.max(0.45, p.r * (1 + 0.6 * u) * S), 0, TAU); ctx.fill();
    }
  }

  // ---------------------------------------------------------------- API
  function enter(opts) {
    try {
      const o = opts && typeof opts === 'object' ? opts : {};
      const x = fin(+o.x) ? +o.x : (everEntered ? mountX : 0);
      const f = +o.face < 0 ? -1 : 1;
      face = f;
      if (active && Math.abs(x - mountX) < 0.5) return;
      if (!active) { hits = 0; lastHit = null; dents.length = 0; parts.length = 0; rings.length = 0; streaks.length = 0; flashes.length = 0; }
      mountX = x; everEntered = true; active = true;
      hangAtRest();
    } catch (e) { report('enter', e); }
  }

  function exit() {
    active = false;
    parts.length = 0; rings.length = 0; streaks.length = 0; flashes.length = 0;
  }

  function state() {
    try {
      const P = pose();
      const cx = P.sx + D * P.ux, cy = P.sy + D * P.uy;
      const cvx = q[3] + q[5] * D * P.px, cvy = q[4] + q[5] * D * P.py;
      const rx = cx - mountX, ry = cy - MOUNT_Y, r2 = rx * rx + ry * ry || 1;
      const angle = Math.atan2(rx, ry);
      const angVel = (cvx * ry - cvy * rx) / r2;
      const dxs = q[0] - mountX, dys = q[1] - MOUNT_Y;
      const T = 0.5 * MT * (q[3] * q[3] + q[4] * q[4]) + BAG_MASS * D * q[5] * (q[3] * P.px + q[4] * P.py) + 0.5 * (IC + BAG_MASS * D * D) * q[5] * q[5];
      const Vp = -MT * G * (q[1] - (MOUNT_Y + CHAIN)) - BAG_MASS * G * D * (Math.cos(q[2]) - 1);
      // amplitude of the big swing (mode 1) and of the swivel wobble (mode 2), from modal coordinates
      const L1 = Math.sqrt(dxs * dxs + dys * dys) || 1, t1 = Math.atan2(dxs, dys), w1 = (q[3] * dys - q[4] * dxs) / (L1 * L1);
      const I = MODES.inv;
      const e1 = I[0] * t1 + I[1] * q[2], e1d = I[0] * w1 + I[1] * q[5];
      const swing = Math.sqrt(e1 * e1 + (e1d / MODES.w1) * (e1d / MODES.w1)) * MODES.com1 * 180 / PI;
      const bx = P.sx + (STRAP + BAG_LEN) * P.ux, by = P.sy + (STRAP + BAG_LEN) * P.uy;
      return {
        active, x: cx, y: cy, angle, angVel, swingDeg: swing, hits,
        lastHit: lastHit ? Object.assign({}, lastHit, { ago: Math.max(0, nowS() - lastHit.t) }) : null,
        face, tilt: q[2], chainAngle: Math.atan2(dxs, dys), slack: !taut, tension: taut ? Math.max(0, tension) / (MT * G) : 0,
        energy: (T + Vp) / (PX_M * PX_M), dent: dentNow(), bend: q[2] - t1,
        mount: { x: mountX, y: MOUNT_Y }, swivel: { x: q[0], y: q[1] },
        top: { x: P.sx + STRAP * P.ux, y: P.sy + STRAP * P.uy }, bottom: { x: bx, y: by },
      };
    } catch (e) {
      report('state', e);
      return { active: false, x: 0, y: 0, angle: 0, angVel: 0, swingDeg: 0, hits: 0, lastHit: null };
    }
  }

  const BAG = Object.freeze({
    length: BAG_LEN, radius: BAG_R, mass: BAG_MASS, bottomY: BOTTOM_Y, topY: TOP_Y,
    centreY: (BOTTOM_Y + TOP_Y) / 2, cornerRadius: BAG_CORNER, strap: STRAP, chain: CHAIN,
    swivelY: SWIVEL_Y, mountY: MOUNT_Y, beamY: BEAM_Y, beamTopY: BEAM_Y - BEAM_H, chainMass: SWIVEL_MASS, period: TAU / OMEGA1,
  });

  hangAtRest();

  const Arena = {
    BAG, enter, exit, isActive: () => active, step, contact,
    drawBackground, drawBag, drawFx, state, enableSound,
    disableSound() { soundWanted = false; },
    whoosh(power) { soundWhoosh(Number(power) || 0); },
  };
  Object.defineProperty(Arena, 'soundOn', {
    enumerable: true,
    get() { return soundReady(); },
    set(v) {
      soundWanted = !!v;
      try { if (soundWanted && actx && actx.state === 'suspended') actx.resume(); } catch (e) { /* ignore */ }
    },
  });
  window.Arena = Arena;
})();
