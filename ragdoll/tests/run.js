// End-to-end test for the ragdoll walker (v2 two-stick control, v3 jumps, v4 fight mode, v5 parkour) with a faked RadioMaster TX12.
// Usage: node tests/run.js   (exits non-zero if any check fails)
// Default stick roles (CONTRACT.md): axis0 = MOVE / right stick X (fight: punch aim X), axis1 = right stick Y (fight: aim Y,
// up +), axis3 = LEAN (left stick X), axis2 = HEIGHT (throttle, no spring). The fake leaves the throttle at 0 so he stands
// normally. Fight pages add a 3-position switch on axis 5 (-1 = walk, +1 = fight).
// v5: the obstacle course (world.js) starts ~350 px right of the spawn. The v2-v4 checks measure walking, running, jumping
// and fighting on flat ground, so those pages first stand him on the clear ground east of the course (__game.teleport);
// the P-checks run on the course itself.
'use strict';
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');

const URL = 'file://' + path.resolve(__dirname, '..', 'index.html');
const SHOTS = process.env.SHOT_DIR || '/tmp/claude-0/s/750860698131/scratchpad/e2e4';
const AX = { move: 0, height: 2, lean: 3 };

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '\n        ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const f = (n, d = 2) => (typeof n === 'number' ? n.toFixed(d) : String(n));
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const median = (a) => {
  if (!a.length) return NaN;
  const b = a.slice().sort((x, y) => x - y), m = b.length >> 1;
  return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
};

// ---------------------------------------------------------------- in-page (runs before any page script)
function fakeTx12(opts) {
  try { localStorage.clear(); } catch (e) {}
  // Act as a player who already calibrated with the default TX12 layout, so the calibration panel doesn't open.
  // Fight pages pass opts.store with a fight switch configured as well.
  try { localStorage.setItem('ragdoll-stick-v2', JSON.stringify(opts.store || { v: 2, calibrated: true })); } catch (e) {}

  // Per-frame sampler of __game.state() + StickInput.read(), flags any NaN/Infinity before cloning.
  window.__samples = [];
  const badPath = (o, p, depth) => {
    if (typeof o === 'number') return Number.isFinite(o) ? null : p + '=' + o;
    if (!o || typeof o !== 'object' || depth > 4) return null;
    for (const k of Object.keys(o)) { const r = badPath(o[k], p + '.' + k, depth + 1); if (r) return r; }
    return null;
  };
  const tick = () => {
    try {
      if (window.__game && typeof window.__game.state === 'function') {
        const s = window.__game.state();
        const i = window.StickInput && typeof window.StickInput.read === 'function' ? window.StickInput.read() : null;
        const ar = window.Arena && typeof window.Arena.state === 'function' ? window.Arena.state() : null;
        const bad = badPath(s, 'state', 0) || badPath(i, 'read', 0) || badPath(ar, 'arena', 0);
        window.__samples.push({ t: performance.now(), s: JSON.parse(JSON.stringify(s)), i: JSON.parse(JSON.stringify(i)),
          a: ar ? JSON.parse(JSON.stringify(ar)) : null, bad });
        // v5 (P9): any body point more than 2.5 px inside an obstacle (World.collide with the radius less 2.5 px)
        const pen = window.__pen;
        if (pen && pen.on && window.World && typeof window.World.collide === 'function' && typeof window.__game.points === 'function') {
          const pts = window.__game.points(), R = [11, 4, 6, 4, 4, 2, 4, 4, 2, 3, 3, 3, 3];
          pen.frames++;
          for (let k = 0; k < pts.length; k++) {
            const c = window.World.collide(pts[k].x, pts[k].y, R[k] - 2.5);
            if (c && c.hit && c.obstacle) {
              pen.n++;
              if (c.depth > pen.max) { pen.max = c.depth; pen.info = `point ${k} ${c.depth.toFixed(1)} px into "${c.obstacle.name}" at (${pts[k].x.toFixed(0)}, ${pts[k].y.toFixed(0)}) during ${s.parkour && s.parkour.move}`; }
            }
          }
        }
        if (window.__samples.length > 5000) window.__samples.splice(0, 1000);
        // Jump screenshots: grab the canvas (world + HUD) on the exact frame of take-off / apex / rotation / landing.
        const c = window.__cap;
        if (c) {
          const cv = document.querySelector('canvas');
          const grab = (n) => {
            if (c.done[n] || !cv) return;
            c.done[n] = 1;
            try {
              const F = s.fight;
              c.imgs.push({ name: (c.names && c.names[n]) || (c.prefix + n), url: cv.toDataURL('image/png'),
                info: { airborne: s.airborne, air: s.air ? { t: s.air.t, height: s.air.height, rot: s.air.rot, flips: s.air.flips } : null,
                  hipY: s.hipY, fallen: s.fallen, phase: s.phase, lastJump: s.lastJump, mode: s.mode,
                  fight: F ? { punch: F.punch, lastPunch: F.lastPunch, duck: F.duck, bagDist: F.bagDist, charge: F.charge } : null,
                  arena: ar ? { angle: ar.angle, angVel: ar.angVel, swingDeg: ar.swingDeg, hits: ar.hits } : null } });
            } catch (e) { c.err = String(e); }
          };
          if (c.fight) {
            // Fight screenshots: punch at its impact frame (or the frame the bag registers the hit), bag at its first turnaround.
            const P = s.fight && s.fight.punch, now = performance.now(), hits = ar ? ar.hits : 0;
            if (c.hits0 == null) c.hits0 = hits;
            if (c.want.impact && ((P && P.phase === 'impact') || hits > c.hits0)) grab('impact');
            if (hits > c.hits0 && !c.hitT) c.hitT = now;
            if (c.want.swing && c.hitT && ar) {
              if (c.lastAV != null && now - c.hitT > 80 && Math.sign(ar.angVel) !== Math.sign(c.lastAV) && Math.abs(ar.angle) > 0.005) grab('swing');
              else if (now - c.hitT > 1200) grab('swing');
              c.lastAV = ar.angVel;
            }
          } else if (s.airborne) {
            c.airF = (c.airF || 0) + 1; c.was = true;
            if (c.airF === 3) grab('takeoff');
            const h = s.air ? s.air.height : null;
            if (h != null) c.maxH = Math.max(c.maxH || 0, h);
            if (h != null && c.airF > 8 && h < c.maxH - 1.5) grab('apex'); // first clear drop after the highest point
            const r = Math.abs((s.air && s.air.rot) || 0);
            if (c.flip) { if (r >= 1.5) grab('rot90'); if (r >= 3.0) grab('rot180'); }
          } else if (c.was) { c.landF = (c.landF || 0) + 1; if (c.landF === 4) grab('landing'); }
        }
      }
    } catch (e) { window.__sampleErr = String(e && e.stack || e); }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  window.__drain = () => { const a = window.__samples; window.__samples = []; return a; };
  // Timed stick sequence: steps = [[msFromStart, {axis: value, ...}], ...]; resolves with page timestamps of each step.
  window.__seq = (steps) => new Promise((res) => {
    const t0 = performance.now(), marks = [];
    let k = 0;
    const go = () => {
      while (k < steps.length && performance.now() - t0 >= steps[k][0]) {
        for (const a of Object.keys(steps[k][1])) window.__setAxis(+a, steps[k][1][a]);
        marks.push(performance.now()); k++;
      }
      if (k >= steps.length) res(marks); else setTimeout(go, 2);
    };
    go();
  });

  if (!opts.gamepad) {
    navigator.getGamepads = function () { return []; };
    window.__setAxis = function () {};
    return;
  }
  const axes = (opts.axes || [0, 0, 0, 0, 0, 0, 0, 0]).slice(); // throttle (axis2) in the middle = normal stance
  const buttons = [];
  for (let i = 0; i < 24; i++) buttons.push({ pressed: false, value: 0, touched: false });
  const pad = {
    index: 0,
    id: 'RadioMaster TX12 Joystick (Vendor: 1209 Product: 4f54)',
    mapping: '',
    connected: true,
    get timestamp() { return performance.now(); },
    axes,
    buttons,
    vibrationActuator: null,
  };
  navigator.getGamepads = function () { return [pad, null, null, null]; };
  window.__setAxis = function (i, v) { axes[i] = v; };
  const fire = () => {
    try {
      const ev = new Event('gamepadconnected');
      Object.defineProperty(ev, 'gamepad', { value: pad });
      window.dispatchEvent(ev);
    } catch (e) {}
  };
  setTimeout(fire, 0);
  window.addEventListener('load', () => setTimeout(fire, 50));
}

// ---------------------------------------------------------------- node-side helpers
// Each page gets a ctx: { page, errors, timeline: [{t,s,i,bad,label}] }
async function drain(P, label) {
  P.curLabel = label;
  const a = await P.page.evaluate(() => (window.__drain ? window.__drain() : []));
  for (const x of a) { x.label = label; P.timeline.push(x); }
  return a;
}

async function setAxes(P, vals) {
  await P.page.evaluate((v) => { for (const k of Object.keys(v)) window.__setAxis(+k, v[k]); }, vals);
}

// Collect samples for ms, draining every ~100 ms. onSample(sample) may return a promise (e.g. screenshot).
async function collect(P, ms, label, onSample) {
  const out = [];
  const t0 = Date.now();
  P.curLabel = label;
  while (Date.now() - t0 < ms) {
    await sleep(100);
    const a = await drain(P, label);
    for (const x of a) { out.push(x); if (onSample) await onSample(x); }
  }
  return out;
}

function stats(samples) {
  const S = samples.filter((x) => x.s);
  const g = (k) => S.map((x) => x.s[k]).filter((v) => typeof v === 'number');
  const velX = g('velX'), lean = g('lean'), crouch = g('crouch'), hipY = g('hipY'), hipX = g('hipX'), bal = g('balance');
  const first = S[0], last = S[S.length - 1];
  return {
    n: S.length,
    velX: mean(velX), maxAbsVel: Math.max(...velX.map(Math.abs)),
    lean: mean(lean), minLean: Math.min(...lean), maxLean: Math.max(...lean),
    crouch: mean(crouch), hipY: mean(hipY),
    hipX0: hipX[0], hipX1: hipX[hipX.length - 1], hipXmax: Math.max(...hipX), hipXmin: Math.min(...hipX),
    balance: mean(bal), maxBalance: Math.max(...bal),
    anyFallen: S.some((x) => x.s.fallen),
    fallDirs: [...new Set(S.filter((x) => x.s.fallen).map((x) => x.s.fallDir))],
    faces: [...new Set(S.map((x) => x.s.face))],
    face: last && last.s.face,
    modes: [...new Set(S.map((x) => x.s.mode))],
    last,
    first,
    inMove: last && last.i && last.i.move ? last.i.move.x : NaN,
    inComX: last && last.i && last.i.com ? last.i.com.x : NaN,
    inComY: last && last.i && last.i.com ? last.i.com.y : NaN,
    src: last && last.i ? last.i.source : '?',
  };
}

function desc(m) {
  return `n=${m.n} velX=${f(m.velX, 1)} (max|v| ${f(m.maxAbsVel, 1)}) lean=${f(m.lean, 3)} [${f(m.minLean, 3)}..${f(m.maxLean, 3)}] ` +
    `crouch=${f(m.crouch)} hipY=${f(m.hipY, 1)} hipX ${f(m.hipX0, 0)}->${f(m.hipX1, 0)} balance=${f(m.balance)} (max ${f(m.maxBalance)}) ` +
    `fallen=${m.anyFallen}${m.anyFallen ? ' dirs=' + JSON.stringify(m.fallDirs) : ''} face=${JSON.stringify(m.faces)} mode=${JSON.stringify(m.modes)} ` +
    `in.move.x=${f(m.inMove)} in.com=(${f(m.inComX)},${f(m.inComY)}) src=${m.src}`;
}

// Set the sticks, let it settle, then sample. Returns {settle, sample} stats.
async function hold(P, axes, label, settleMs = 1500, sampleMs = 1800, onSample) {
  if (axes) await setAxes(P, axes);
  const a = await collect(P, settleMs, label + ':settle', onSample);
  const b = await collect(P, sampleMs, label, onSample);
  return { settle: stats(a), sample: stats(b), all: stats(a.concat(b)) };
}

// Centre all sticks (throttle to 0) and wait until he is up and still for 0.5 s (max 10 s).
async function centre(P, label = 'centre', maxMs = 10000) {
  await setAxes(P, { 0: 0, 1: 0, 2: 0, 3: 0 });
  const t0 = Date.now();
  let stillSince = null, last = null;
  while (Date.now() - t0 < maxMs) {
    await sleep(100);
    const a = await drain(P, label);
    for (const x of a) {
      last = x.s;
      const ok = x.s && !x.s.fallen && x.s.phase === 'up' && !x.s.airborne && Math.abs(x.s.velX) < 20;
      if (!ok) stillSince = null; else if (stillSince === null) stillSince = x.t;
    }
    if (stillSince !== null && a.length && a[a.length - 1].t - stillSince >= 500) return { settled: true, ms: Date.now() - t0, last };
  }
  console.log(`   (warning: did not settle after ${label} within ${maxMs} ms; last=${JSON.stringify(last)})`);
  return { settled: false, ms: Date.now() - t0, last };
}

async function latest(Q, label) {
  const a = await collect(Q, 150, label);
  return a.length ? a[a.length - 1] : Q.timeline[Q.timeline.length - 1];
}

async function flick(Q, steps) {
  return Q.page.evaluate((st) => window.__seq(st), steps);
}

async function saveCaps(Q) {
  const c = await Q.page.evaluate(() => { const c = window.__cap; window.__cap = null; return c; });
  if (!c) return [];
  for (const im of c.imgs) fs.writeFileSync(path.join(SHOTS, im.name + '.png'), Buffer.from(im.url.split(',')[1], 'base64'));
  if (c.fight) {
    return c.imgs.map((im) => {
      const F = im.info.fight || {}, P = F.punch || {}, L = F.lastPunch || {}, A = im.info.arena || {};
      return `${im.name}.png[punch=${P.type || '-'}/${P.phase || '-'} lastPunch=${L.type || '-'} landed=${L.landed} N=${f(L.newtons, 0)} ` +
        `bag angle=${f(A.angle, 3)} angVel=${f(A.angVel, 3)} swingDeg=${f(A.swingDeg, 1)} hits=${A.hits}]`;
    }).concat(c.err ? ['capture error: ' + c.err] : []);
  }
  return c.imgs.map((im) => `${im.name}.png[air=${im.info.airborne} h=${f(im.info.air && im.info.air.height, 0)} rot=${f(im.info.air && im.info.air.rot)} ` +
    `fallen=${im.info.fallen}${im.info.lastJump && !im.info.airborne ? ' landing=' + im.info.lastJump.landing : ''}]`).concat(c.err ? ['capture error: ' + c.err] : []);
}

// One jump in a slice of samples: take-off = first airborne frame, landing = next grounded frame.
function analyseJump(samples, standHipY) {
  const S = samples.filter((x) => x.s);
  const lastS = S[S.length - 1];
  const r = { tookOff: false, jumps0: S[0] && S[0].s.jumps, jumps1: lastS && lastS.s.jumps, lastJump: lastS && lastS.s.lastJump,
    count0: S[0] && S[0].i && S[0].i.jump && S[0].i.jump.count, count1: lastS && lastS.i && lastS.i.jump && lastS.i.jump.count,
    power: lastS && lastS.i && lastS.i.jump && lastS.i.jump.power, airFrames: S.filter((x) => x.s.airborne).length,
    landed: false, after: [], dist: NaN, airTime: NaN, tB: NaN, maxRot: 0, maxFlips: 0, gameAirT: NaN };
  const a = S.findIndex((x) => x.s.airborne);
  if (a < 0) return Object.assign(r, { maxH: 0, maxRise: Math.max(...S.map((x) => x.s.hipY)) - standHipY, fellAny: S.some((x) => x.s.fallen) });
  const b = S.findIndex((x, k) => k > a && !x.s.airborne);
  const air = S.slice(a, b < 0 ? S.length : b);
  const num = (v) => (typeof v === 'number' ? v : -Infinity);
  return Object.assign(r, {
    tookOff: true, landed: b >= 0, tA: S[a].t, tB: b >= 0 ? S[b].t : NaN,
    airTime: b >= 0 ? (S[b].t - S[a].t) / 1000 : NaN,
    gameAirT: Math.max(...air.map((x) => num(x.s.air && x.s.air.t))),
    maxH: Math.max(...air.map((x) => num(x.s.air && x.s.air.maxHeight))),
    maxRise: Math.max(...air.map((x) => x.s.hipY)) - standHipY,
    dist: b >= 0 ? S[b].s.hipX - S[a].s.hipX : NaN,
    maxRot: Math.max(...air.map((x) => Math.abs(num(x.s.air && x.s.air.rot)))),
    maxFlips: Math.max(...air.map((x) => Math.abs(num(x.s.air && x.s.air.flips)))),
    fellAny: S.slice(a).some((x) => x.s.fallen),
    after: b >= 0 ? S.slice(b) : [],
  });
}
function jdesc(j) {
  if (!j.tookOff) return `NO take-off (airborne frames=${j.airFrames}) jumps ${j.jumps0}->${j.jumps1} count ${j.count0}->${j.count1} power=${f(j.power)} hip rise=${f(j.maxRise, 1)}`;
  const L = j.lastJump || {};
  return `air.maxHeight=${f(j.maxH, 1)} hip rise=${f(j.maxRise, 1)} airTime=${f(j.airTime)}s (game air.t ${f(j.gameAirT)}) hipX dist=${f(j.dist, 1)} ` +
    `maxRot=${f(j.maxRot)} flips=${j.maxFlips} fallen=${j.fellAny} power=${f(j.power)} jumps ${j.jumps0}->${j.jumps1} ` +
    `lastJump={h ${f(L.height, 1)}, dist ${f(L.distance, 1)}, air ${f(L.airTime)}, flips ${L.flips}, landing ${L.landing}, power ${f(L.power)}}`;
}

// Page width metrics (+ the elements that stick out past the viewport, if any).
const scrollMetrics = () => ({
  sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
  bsw: document.body.scrollWidth, iw: window.innerWidth,
  canvasW: (document.querySelector('canvas') || {}).clientWidth,
  overflow: [...document.querySelectorAll('body *')].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.right > document.documentElement.clientWidth + 0.5;
  }).slice(0, 8).map((el) => {
    const r = el.getBoundingClientRect();
    return `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : ''} right=${Math.round(r.right)} w=${Math.round(r.width)}`;
  }),
});

// ---------------------------------------------------------------- v4 fight helpers
// Fight switch: a 3-position switch on axis 5, -1 = walk position, +1 = fight position (stored as the input agent's
// settings.fight; see FIGHT_STORE). 
const SW = 5;
const FIGHT_STORE = { v: 2, calibrated: true, fight: { kind: 'axis', index: SW, onValue: 1, offValue: -1 } };

// Optionally flip the switch (axisVal), then poll every frame until mode === want and Arena.isActive() matches.
async function switchMode(Q, axisVal, want, timeoutMs = 3000) {
  return Q.page.evaluate(([v, want, sw, timeoutMs]) => new Promise((res) => {
    if (v !== null) window.__setAxis(sw, v);
    const t0 = performance.now();
    const loop = () => {
      const s = window.__game.state();
      const act = !!(window.Arena && typeof window.Arena.isActive === 'function' && window.Arena.isActive());
      const r = window.StickInput.read();
      const done = s.mode === want && act === (want === 'fight');
      const el = performance.now() - t0;
      if (done || el > timeoutMs) {
        res({ ms: done ? Math.round(el) : null, mode: s.mode, arena: act, fightObj: s.fight === null ? 'null' : typeof s.fight,
          on: r.fight && r.fight.on, source: r.fight && r.fight.source, switchSet: r.fight && r.fight.switchSet, face: s.face, modeT: s.modeT });
        return;
      }
      requestAnimationFrame(loop);
    };
    loop();
  }), [axisVal, want, SW, timeoutMs]);
}
function mdesc(m) {
  return `${m.ms === null ? 'NOT reached' : m.ms + ' ms'} (mode=${m.mode} Arena.isActive=${m.arena} state.fight=${m.fightObj} ` +
    `read.fight.on=${m.on} source=${m.source} switchSet=${m.switchSet} face=${m.face})`;
}

// Right-stick punch paths, relative to facing (face +1: back = stick left). ySign maps "up" to the raw axis1 sign.
// Back: neutral -> full back in 100 ms. Throw: after holdMs at the back, an eased path to full forward over T ms
// (straight: along y = 0; uppercut: dips through the bottom; haymaker: arcs over the top), then back to neutral to re-arm.
function backSteps(face) {
  return [[0, { 0: 0, 1: 0 }], [50, { 0: -0.5 * face, 1: 0 }], [100, { 0: -1 * face, 1: 0 }]];
}
function throwSteps(kind, face, ySign, t0, T) {
  const steps = [], N = 12, A = kind === 'uppercut' ? -0.95 : kind === 'haymaker' ? 0.95 : 0;
  for (let k = 1; k <= N; k++) {
    const u = 0.5 - 0.5 * Math.cos(Math.PI * (k / N)); // eased progress
    steps.push([t0 + (T * k) / N, { 0: -Math.cos(Math.PI * u) * face, 1: A * Math.sin(Math.PI * u) * ySign }]);
  }
  steps.push([t0 + T + 150, { 0: 0.4 * face, 1: 0 }]);
  steps.push([t0 + T + 230, { 0: 0, 1: 0 }]);
  return steps;
}
const fightOf = (x) => (x && x.s && x.s.fight) || null;
const punchIn = (x) => (x && x.i && x.i.fight && x.i.fight.punch) || null;

// One punch gesture (or any action) and what came of it: input punch count/type/power, the game's lastPunch, bag hit.
async function punch(Q, label, kind, face, ySign, opts = {}) {
  const pre = await latest(Q, label + ':pre');
  const T = opts.T || (kind === 'straight' ? 90 : 120);
  let marks;
  if (opts.action) marks = await opts.action();
  else if (opts.chamberShot) {
    await flick(Q, backSteps(face));
    await sleep(opts.chamberMs || 450);
    await shot(Q, opts.chamberShot);
    marks = await flick(Q, throwSteps(kind, face, ySign, 0, T));
  } else if (opts.slow) {
    // slow drift: back, then a straight line through neutral to forward over opts.slow ms
    const st = backSteps(face);
    for (let k = 1; k <= 30; k++) st.push([400 + (opts.slow * k) / 30, { 0: (-1 + (2 * k) / 30) * face, 1: 0 }]);
    st.push([400 + opts.slow + 300, { 0: 0, 1: 0 }]);
    marks = await flick(Q, st);
  } else marks = await flick(Q, backSteps(face).concat(throwSteps(kind, face, ySign, 100 + (opts.chamberMs || 350), T)));
  await collect(Q, opts.waitMs || 1000, label);
  const W = Q.timeline.filter((x) => x.t >= pre.t);
  const last = W[W.length - 1];
  const p0 = punchIn(pre) || {}, p1 = punchIn(last) || {};
  const F0 = fightOf(pre) || {}, F1 = fightOf(last) || {};
  const hit = W.find((x) => x.a && pre.a && x.a.hits > pre.a.hits);
  return {
    pre, last, W, marks, hitT: hit ? hit.t : null,
    dCount: (p1.count || 0) - (p0.count || 0), type: p1.type, power: p1.power, windup: p1.windup, ms: p1.ms,
    thrown: (F1.thrown || 0) - (F0.thrown || 0), lastPunch: F1.lastPunch || null,
    hits: last.a && pre.a ? last.a.hits - pre.a.hits : NaN, lastHit: last.a && last.a.lastHit,
    phases: [...new Set(W.map((x) => fightOf(x) && fightOf(x).punch && fightOf(x).punch.phase).filter(Boolean))],
    modes: [...new Set(W.map((x) => x.s && x.s.mode))],
  };
}
function pdesc(p) {
  const L = p.lastPunch || {};
  return `input: count +${p.dCount} type=${p.type} power=${f(p.power)} windup=${f(p.windup)} ms=${f(p.ms, 0)}; ` +
    `game: thrown +${p.thrown} lastPunch={${L.type}, arm ${L.arm}, power ${f(L.power)}, landed ${L.landed}, ${f(L.newtons, 0)} N} ` +
    `phases ${p.phases.join('>') || '-'}; bag hits +${p.hits}`;
}
// Fight-mode body stats over a window.
function fstats(W) {
  const S = W.filter((x) => x.s && x.s.fight);
  const g = (fn) => S.map(fn).filter((v) => typeof v === 'number' && Number.isFinite(v));
  const face = S.length ? S[0].s.face || 1 : 1;
  const hx = g((x) => x.s.hipX);
  return {
    n: S.length, face,
    duck: mean(g((x) => x.s.fight.duck)), lean: mean(g((x) => x.s.fight.lean)), stance: mean(g((x) => x.s.fight.stance)),
    hipY: mean(g((x) => x.s.hipY)), hipX0: hx[0], hipX1: hx[hx.length - 1],
    towardMax: Math.max(...hx.map((v) => (v - hx[0]) * face)), towardMin: Math.min(...hx.map((v) => (v - hx[0]) * face)),
    bagDist: mean(g((x) => x.s.fight.bagDist)), minBagDist: Math.min(...g((x) => x.s.fight.bagDist)),
    minGap: Math.min(...S.filter((x) => x.a && typeof x.a.x === 'number').map((x) => (x.a.x - x.s.hipX) * face)),
    modes: [...new Set(W.map((x) => x.s && x.s.mode))], fallen: S.some((x) => x.s.fallen),
  };
}
function fdesc(m) {
  return `n=${m.n} duck=${f(m.duck)} lean=${f(m.lean)} stance=${f(m.stance)} hipY=${f(m.hipY, 1)} hipX ${f(m.hipX0, 1)}->${f(m.hipX1, 1)} ` +
    `(toward bag: max ${f(m.towardMax, 1)} min ${f(m.towardMin, 1)}) bagDist=${f(m.bagDist, 1)} (min ${f(m.minBagDist, 1)}) ` +
    `hip-to-bag-centre min=${f(m.minGap, 1)} modes=${JSON.stringify(m.modes)} fallen=${m.fallen}`;
}

async function shot(P, name) {
  await P.page.screenshot({ path: path.join(SHOTS, name + '.png') });
}

async function openPage(browser, gamepad, viewport = { width: 1280, height: 720 }, extra = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const P = { ctx, page, errors: [], timeline: [], curLabel: 'load' };
  // Keep the test hermetic: external requests (web fonts) get an empty 200 instead of a network error.
  await page.route(/^https?:/, (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  // Each error is tagged with the test phase (label) in progress, e.g. "pageerror [F3uppercut]: ...".
  page.on('pageerror', (e) => P.errors.push(`pageerror [${P.curLabel}]: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') P.errors.push(`console.error [${P.curLabel}]: ${m.text()}`); });
  await page.addInitScript(fakeTx12, { gamepad, store: extra.store || null, axes: extra.axes || null });
  await page.goto(URL);
  await page.waitForTimeout(1500);
  await drain(P, 'load');
  return P;
}

// v5: stand him on the clear, flat ground east of the obstacle course (the course ends ~11400; nothing past it)
const CLEAR_X = 13000;
async function clearGround(Q, label) {
  await setAxes(Q, { 0: 0, 1: 0, 2: 0, 3: 0 });
  await Q.page.evaluate((x) => { if (window.__game && typeof window.__game.teleport === 'function') window.__game.teleport(x); }, CLEAR_X);
  await collect(Q, 400, label + ':teleport');
}

// Falls in a timeline: transitions to fallen; speed before = max |velX| over the 0.5 s before (not fallen);
// fall period lasts until he is up again. Also derives hip speed from hipX (over ~100 ms windows).
function analyseFalls(timeline) {
  const falls = [];
  let cur = null;
  for (let k = 0; k < timeline.length; k++) {
    const x = timeline[k];
    if (!x.s) continue;
    const down = x.s.fallen || x.s.phase !== 'up';
    if (!cur && x.s.fallen) {
      const pre = [];
      for (let j = k - 1; j >= 0 && x.t - timeline[j].t <= 500; j--) if (timeline[j].s && !timeline[j].s.fallen) pre.push(timeline[j]);
      cur = { label: x.label, t0: x.t, dir: x.s.fallDir, pre: pre.reverse(), during: [x] };
    } else if (cur) {
      if (down) cur.during.push(x);
      else { falls.push(cur); cur = null; }
    }
  }
  if (cur) falls.push(cur);
  const hipSpeeds = (arr) => {
    const v = [];
    for (let a = 0, b = 0; b < arr.length; b++) {
      while (arr[b].t - arr[a].t > 100) a++;
      if (arr[b].t - arr[a].t >= 60) v.push(Math.abs((arr[b].s.hipX - arr[a].s.hipX) / ((arr[b].t - arr[a].t) / 1000)));
    }
    return v;
  };
  return falls.map((F) => {
    const preVel = Math.max(0, ...F.pre.map((x) => Math.abs(x.s.velX)));
    const preHip = Math.max(0, ...hipSpeeds(F.pre));
    const durVel = Math.max(0, ...F.during.map((x) => Math.abs(x.s.velX)));
    const durHip = Math.max(0, ...hipSpeeds(F.during));
    return { label: F.label, dir: F.dir, durMs: F.during[F.during.length - 1].t - F.t0, preVel, preHip, durVel, durHip };
  });
}

// ---------------------------------------------------------------- the run
(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  const allPages = [];
  try {
    // ================= Gamepad page =================
    const P = await openPage(browser, true);
    allPages.push(P);
    const loadErrors = P.errors.slice();
    await clearGround(P, 'clear0');
    const ex = await P.page.evaluate(() => ({
      stick: !!(window.StickInput && typeof window.StickInput.read === 'function' && typeof window.StickInput.init === 'function'),
      hud: !!(window.Hud && typeof window.Hud.draw === 'function'),
      game: !!(window.__game && typeof window.__game.state === 'function'),
      read: window.StickInput && window.StickInput.read ? window.StickInput.read() : null,
      sampleErr: window.__sampleErr || null,
    }));
    check('1. loads; StickInput, Hud, __game exist; no page/console errors at load',
      ex.stick && ex.hud && ex.game && loadErrors.length === 0,
      `StickInput=${ex.stick} Hud=${ex.hud} __game=${ex.game} errors=${JSON.stringify(loadErrors)} sampleErr=${ex.sampleErr}`);
    if (!ex.stick || !ex.game) throw new Error('globals missing; cannot continue');
    const r = ex.read || {};
    check('1c. fake TX12 detected with default roles move=axis0 lean=axis3 height=axis2',
      r.connected && r.source === 'gamepad' && r.move && r.move.axis === AX.move && r.com && r.com.axisX === AX.lean && r.com.axisY === AX.height,
      `connected=${r.connected} source=${r.source} id=${r.id} move.axis=${r.move && r.move.axis} com.axisX=${r.com && r.com.axisX} com.axisY=${r.com && r.com.axisY}`);

    // ---- 2. idle
    const idle = (await hold(P, { 0: 0, 2: 0, 3: 0 }, 'idle', 1000, 1800)).sample;
    await shot(P, 'idle');
    check('2. idle: |velX|<20, not fallen, balance<0.3, |crouch|<0.2',
      Math.abs(idle.velX) < 20 && idle.maxAbsVel < 40 && !idle.anyFallen && idle.maxBalance < 0.3 && Math.abs(idle.crouch) < 0.2,
      desc(idle));
    const standHipY = idle.hipY;

    // ---- 3. continuous speed sweep to the right
    await clearGround(P, 'clear3');
    const levels = [0.15, 0.3, 0.45, 0.6, 0.75, 0.9, 1.0];
    const sweep = [];
    for (const v of levels) {
      const m = (await hold(P, { 0: v }, 'sweep' + v, 1300, 1600)).sample;
      sweep.push(m);
      if (v === 1.0) await shot(P, 'sprint');
    }
    const sv = sweep.map((m) => m.velX);
    const steps = sv.slice(1).map((v, k) => v - sv[k]);
    const incr = steps.every((d) => d > 0);
    const medStep = median(steps), maxStep = Math.max(...steps);
    const ratio = sv[levels.indexOf(1.0)] / sv[levels.indexOf(0.3)];
    const sweepFell = sweep.some((m) => m.anyFallen);
    check('3. continuous speed: velX strictly increasing over 0.15..1.0, no step > 2.2x median step, v(1.0) >= 2.5x v(0.3)',
      incr && maxStep <= 2.2 * medStep && ratio >= 2.5 && !sweepFell,
      `velX by level: ${levels.map((l, k) => `${l}:${f(sv[k], 1)}`).join('  ')}\n        ` +
      `steps: ${steps.map((d) => f(d, 1)).join(', ')}  median=${f(medStep, 1)} max=${f(maxStep, 1)} (${f(maxStep / medStep)}x)  ` +
      `v(1.0)/v(0.3)=${f(ratio)}  fell during sweep=${sweepFell}  move.x at levels: ${sweep.map((m) => f(m.inMove)).join(',')}`);
    const c3 = await centre(P, 'centre-after-sprint');

    // ---- 4. leftward
    const l5 = (await hold(P, { 0: -0.5 }, 'left0.5', 1500, 1600)).sample;
    const l10 = (await hold(P, { 0: -1.0 }, 'left1.0', 1300, 1600)).sample;
    check('4. leftward 0.5 / 1.0: velX negative, face -1 (and 1.0 faster)',
      l5.velX < -20 && l10.velX < -20 && l5.faces.join() === '-1' && l10.faces.join() === '-1' && l10.velX < l5.velX,
      `-0.5: ${desc(l5)}\n        -1.0: ${desc(l10)}`);
    await centre(P, 'centre-after-left');

    // ---- baselines: walk 0.6 right / left, no lean (walk 1.5 s, then same settle+sample as the lean tests)
    const base = async (mv, label) => {
      await setAxes(P, { 0: mv });
      await collect(P, 1500, label + ':pre');
      const m = (await hold(P, null, label, 1500, 1800)).sample;
      await centre(P, 'centre-after-' + label);
      return m;
    };
    const walkR = await base(0.6, 'walkR0.6');
    const walkL = await base(-0.6, 'walkL0.6');
    console.log(`   baseline walk +0.6: ${desc(walkR)}\n   baseline walk -0.6: ${desc(walkL)}`);

    // ---- 5. crouch
    const cr = (await hold(P, { 2: -1 }, 'crouch', 1500, 1800)).sample;
    await shot(P, 'crouch');
    const crW = (await hold(P, { 0: 0.6, 2: -1 }, 'crouchwalk', 3000, 1800)).sample;
    await shot(P, 'crouch-walk');
    check('5a. crouch (throttle -1, idle): crouch>0.6, hipY < 75% standing, not fallen',
      cr.crouch > 0.6 && cr.hipY < 0.75 * standHipY && !cr.anyFallen,
      `standing hipY=${f(standHipY, 1)} -> crouch hipY=${f(cr.hipY, 1)} (${f(cr.hipY / standHipY)}x)  ${desc(cr)}`);
    check('5b. crouch-walk at 0.6 is slower than standing walk at 0.6 (<= 0.8x)',
      crW.velX > 0 && crW.velX <= 0.8 * walkR.velX && !crW.anyFallen,
      `crouch-walk velX=${f(crW.velX, 1)} vs standing walk ${f(walkR.velX, 1)} -> ${f(crW.velX / walkR.velX)}x  ${desc(crW)}`);
    await centre(P, 'centre-after-crouch');

    // ---- 6. tall
    const tall = (await hold(P, { 2: 1 }, 'tall', 1500, 1800)).sample;
    check('6. tall (throttle +1): crouch < 0, hipY >= standing hipY',
      tall.crouch < 0 && tall.hipY >= standHipY && !tall.anyFallen,
      `standing hipY=${f(standHipY, 1)} tall hipY=${f(tall.hipY, 1)}  ${desc(tall)}`);
    await centre(P, 'centre-after-tall');

    // ---- 7/8. lean while walking (walk 1.5 s first, then add lean, settle, sample)
    const leanWalk = async (mv, ln, label, shotName) => {
      await setAxes(P, { 0: mv });
      const pre = await collect(P, 1500, label + ':pre');
      const h = await hold(P, { 0: mv, 3: ln }, label, 1500, 1800);
      if (shotName) await shot(P, shotName);
      await centre(P, 'centre-after-' + label);
      return { m: h.sample, lean: h.all, preFell: stats(pre).anyFallen };
    };
    const inR = await leanWalk(0.6, 0.5, 'leanInR', 'walk-lean-in');
    check('7a. lean into travel (move +0.6, lean +0.5): lean>0.1, not fallen, speed >= no-lean walk',
      inR.m.lean > 0.1 && !inR.lean.anyFallen && inR.m.velX >= walkR.velX,
      `velX ${f(inR.m.velX, 1)} vs no-lean ${f(walkR.velX, 1)} (${f(inR.m.velX / walkR.velX)}x); no-lean lean=${f(walkR.lean, 3)}  ${desc(inR.m)}`);
    const inL = await leanWalk(-0.6, -0.5, 'leanInL', null);
    check('7b. lean into travel left (move -0.6, lean -0.5): lean < -0.1, not fallen',
      inL.m.lean < -0.1 && !inL.lean.anyFallen,
      `velX ${f(inL.m.velX, 1)} vs no-lean ${f(walkL.velX, 1)}; no-lean lean=${f(walkL.lean, 3)}  ${desc(inL.m)}`);
    const back = await leanWalk(-0.6, 0.5, 'leanBackL', 'walk-lean-back');
    check('8. lean back (move -0.6, lean +0.5): lean > 0.05, velX < 0, slower than no-lean walk left',
      back.m.lean > 0.05 && back.m.velX < 0 && Math.abs(back.m.velX) < Math.abs(walkL.velX),
      `|velX| ${f(Math.abs(back.m.velX), 1)} vs no-lean ${f(Math.abs(walkL.velX), 1)} (${f(back.m.velX / walkL.velX)}x)  ${desc(back.m)}`);

    // ---- 9. extreme forward lean while standing (face right first, so +x lean is forward)
    await setAxes(P, { 0: 0.3 });
    await collect(P, 1200, 'faceRight');
    await centre(P, 'centre-before-9');
    const pre9 = stats(await collect(P, 300, 'pre9'));
    let shot9 = null;
    const h9 = await hold(P, { 3: 1 }, 'leanFwdStand', 0, 2500, async (x) => {
      if (!shot9 && x.s && x.s.fallen) shot9 = Date.now();
      if (shot9 && shot9 !== true && Date.now() - shot9 > 350) { shot9 = true; await shot(P, 'fall-forward'); }
    });
    if (shot9 !== true) await shot(P, 'fall-forward');
    const m9 = h9.sample;
    const startX = pre9.hipX1;
    const stepped = m9.hipXmax - startX > 20;
    const fellFwd = m9.fallDirs.includes('forward');
    check('9. extreme forward lean standing (lean +1, 2.5 s): catch step (hipX right >20px) or fall "forward"; balance > 0.7 at some point',
      (stepped || fellFwd) && m9.maxBalance > 0.7,
      `face before=${pre9.face} hipX start=${f(startX, 1)} max=${f(m9.hipXmax, 1)} (+${f(m9.hipXmax - startX, 1)}) fell=${m9.anyFallen} dirs=${JSON.stringify(m9.fallDirs)} ` +
      `maxBalance=${f(m9.maxBalance)} maxLean=${f(m9.maxLean, 3)}`);
    const c9 = await centre(P, 'centre-after-9');

    // ---- 10. extreme back lean while sprinting right
    await setAxes(P, { 0: 1 });
    const sprint10 = stats(await collect(P, 2500, 'sprint10'));
    let shot10 = null;
    const h10 = await hold(P, { 0: 1, 3: -1 }, 'leanBackSprint', 0, 2000, async (x) => {
      if (!shot10 && x.s && x.s.fallen) shot10 = Date.now();
      if (shot10 && shot10 !== true && Date.now() - shot10 > 350) { shot10 = true; await shot(P, 'fall-back'); }
    });
    if (shot10 !== true) await shot(P, 'fall-back');
    const m10 = h10.sample;
    const fellBack = m10.fallDirs.includes('back');
    await setAxes(P, { 0: 0, 3: 0 });
    const tRel = Date.now();
    let upAt = null, lastS = null;
    while (Date.now() - tRel < 6000 && upAt === null) {
      await sleep(100);
      for (const x of await drain(P, 'getup10')) {
        lastS = x.s;
        if (upAt === null && x.s && !x.s.fallen && x.s.phase === 'up') upAt = Date.now() - tRel;
      }
    }
    check('10. extreme back lean sprinting (move 1, lean -1, 2 s): falls "back", gets up within 6 s of release',
      fellBack && upAt !== null,
      `sprint velX before=${f(sprint10.velX, 1)} (fallen during sprint=${sprint10.anyFallen}); during lean: fell=${m10.anyFallen} dirs=${JSON.stringify(m10.fallDirs)} ` +
      `minLean=${f(m10.minLean, 3)} maxBalance=${f(m10.maxBalance)}; up after release: ${upAt === null ? 'NOT within 6 s, last=' + JSON.stringify(lastS) : upAt + ' ms'}`);
    await centre(P, 'centre-after-10');

    // ================= v3: jumps (labels start with "J") =================
    const jumpCaps = [];
    const since = (t) => P.timeline.filter((x) => x.t >= t);
    const nowT = async (label) => (await latest(P, label)).t;
    const faceRight = async () => {
      await setAxes(P, { 0: 0.3 });
      await collect(P, 1000, 'JfaceRight');
      await centre(P, 'Jcentre-face');
      return (await latest(P, 'Jface')).s.face;
    };

    // ---- J1. gesture: -1 for 0.4 s then up to +1 within ~50 ms -> exactly +1 count; slow 1.5 s rise -> none
    await clearGround(P, 'Jclear');
    await centre(P, 'Jcentre0');
    const j1pre = await latest(P, 'J1pre');
    await flick(P, [[0, { 2: -1 }], [400, { 2: -0.4 }], [416, { 2: 0.3 }], [432, { 2: 0.8 }], [448, { 2: 1 }]]);
    const j1post = await latest(P, 'J1post');
    await collect(P, 1500, 'J1land');
    await centre(P, 'Jcentre1');
    const j1slowPre = await latest(P, 'J1slowPre');
    const slowSteps = [[0, { 2: -1 }]];
    for (let k = 1; k <= 30; k++) slowSteps.push([400 + k * 50, { 2: -1 + (2 * k) / 30 }]);
    const tSlow = j1slowPre.t;
    await flick(P, slowSteps);
    await collect(P, 600, 'J1slow');
    const slowS = since(tSlow);
    const j1slowPost = slowS[slowS.length - 1];
    const dFast = j1post.i.jump.count - j1pre.i.jump.count;
    const dSlow = j1slowPost.i.jump.count - j1slowPre.i.jump.count;
    const slowAir = slowS.some((x) => x.s && x.s.airborne);
    check('J1. gesture: down 0.4 s + snap up (~50 ms) -> jump.count +1 exactly; slow 1.5 s rise -> no jump',
      dFast === 1 && dSlow === 0 && !slowAir && j1slowPost.s.jumps === j1slowPre.s.jumps,
      `flick: count ${j1pre.i.jump.count}->${j1post.i.jump.count} power=${f(j1post.i.jump.power)} (jumps ${j1pre.s.jumps}->${j1post.s.jumps}); ` +
      `slow rise: count ${j1slowPre.i.jump.count}->${j1slowPost.i.jump.count}, airborne seen=${slowAir}, jumps ${j1slowPre.s.jumps}->${j1slowPost.s.jumps}`);
    await centre(P, 'Jcentre1b');

    // ---- J2. weak hop vs max standing jump
    const doJump = async (label, steps, waitMs) => {
      const t0 = await nowT(label + ':pre');
      const marks = await flick(P, steps);
      await collect(P, waitMs, label);
      return { j: analyseJump(since(t0), standHipY), marks, t0 };
    };
    // -0.55 -> +0.3 (rise 0.85): the spec's -0.5 -> +0.3 is a rise of exactly 0.8, the gesture threshold, so it is too
    // close to the edge to be a reliable "weak hop" -- nudged down a little.
    const weak = (await doJump('J2weak', [[0, { 2: -0.55 }], [400, { 2: 0.3 }]], 2500)).j;
    await centre(P, 'Jcentre2a');
    const maxJ = (await doJump('J2max', [[0, { 2: -1 }], [500, { 2: 1 }]], 2500)).j;
    await centre(P, 'Jcentre2b');
    const goodLand = maxJ.lastJump && ['clean', 'stuck', 'hard'].includes(maxJ.lastJump.landing);
    check('J2. standing max jump: airborne, height clearly > weak hop, lands within 2 s, not fallen, landing clean/stuck/hard',
      maxJ.tookOff && maxJ.landed && maxJ.airTime <= 2 && maxJ.maxH >= 1.25 * Math.max(weak.maxH, 0) && maxJ.maxH - Math.max(weak.maxH, 0) >= 8 &&
        !maxJ.fellAny && goodLand,
      `max: ${jdesc(maxJ)}\n        weak hop: ${jdesc(weak)}\n        height ratio max/weak=${f(maxJ.maxH / weak.maxH)}`);

    // ---- J3. running jump at move 1.0
    await setAxes(P, { 0: 1 });
    const sprintJ = stats(await collect(P, 2500, 'J3sprint'));
    const runJ = (await doJump('J3run', [[0, { 2: -1 }], [450, { 2: 1 }]], 2500)).j;
    const afterLand = runJ.after.filter((x) => x.t - runJ.tB >= 300 && x.t - runJ.tB <= 1000);
    const afterVel = mean(afterLand.map((x) => x.s.velX));
    const fellAfter = runJ.after.filter((x) => x.t - runJ.tB <= 1000).some((x) => x.s.fallen);
    const standDist = Math.abs(maxJ.dist || 0);
    check('J3. running jump (move 1.0): distance > 2x standing jump, keeps moving after landing, not fallen',
      runJ.tookOff && runJ.landed && runJ.dist > 2 * standDist && runJ.dist > 40 && afterVel > 0.5 * sprintJ.velX && !runJ.fellAny,
      `${jdesc(runJ)}\n        distance ${f(runJ.dist, 1)} vs standing ${f(maxJ.dist, 1)}; sprint velX before=${f(sprintJ.velX, 1)}, ` +
      `velX 0.3-1.0 s after landing=${f(afterVel, 1)}, fallen within 1 s of landing=${fellAfter}`);
    await centre(P, 'Jcentre3');

    // ---- J4. backflip attempt: max jump, lean held back (relative to facing) through the air
    const face4 = await faceRight();
    const back4 = -(face4 || 1);
    const t4 = await nowT('J4pre');
    const m4 = await flick(P, [[0, { 2: -1 }], [500, { 2: 1, 3: back4 }]]);
    await collect(P, 2000, 'J4air');
    await setAxes(P, { 0: 0, 2: 0, 3: 0 });
    const tRel4 = Date.now();
    let up4 = null;
    while (Date.now() - tRel4 < 6000 && up4 === null) {
      await sleep(100);
      for (const x of await drain(P, 'J4getup')) if (up4 === null && x.s && !x.s.fallen && x.s.phase === 'up' && !x.s.airborne) up4 = Date.now() - tRel4;
    }
    const w4 = since(t4);
    const flip = analyseJump(w4, standHipY);
    const snap4 = m4[m4.length - 1];
    const pre4 = Math.max(0, ...w4.filter((x) => x.t <= snap4 && x.t >= snap4 - 500).map((x) => Math.abs(x.s.velX)));
    const post4 = w4.filter((x) => x.t > snap4);
    const dur4 = Math.max(0, ...post4.map((x) => Math.abs(x.s.velX)));
    const pk4 = post4.find((x) => Math.abs(x.s.velX) === dur4);
    const pk4s = pk4 ? `peak at +${Math.round(pk4.t - snap4)} ms after snap: velX=${f(pk4.s.velX, 0)} airborne=${pk4.s.airborne} phase=${pk4.s.phase} ` +
      `rot=${f(pk4.s.air && pk4.s.air.rot)} hipX=${f(pk4.s.hipX, 0)}` : '';
    const trace4 = post4.filter((x, k) => k % 6 === 0).slice(0, 30)
      .map((x) => `${Math.round(x.t - snap4)}:${f(x.s.velX, 0)}${x.s.airborne ? 'a' : ''}@${f(x.s.hipX, 0)}`).join(' ');
    const flips4 = Math.max(flip.maxFlips || 0, Math.abs((flip.lastJump && flip.lastJump.flips) || 0));
    const fell4 = w4.filter((x) => x.s.fallen).map((x) => x.s.fallDir);
    check('J4. backflip attempt (lean back in the air): rotation > 2 rad or >= 1 flip; no fling (max|velX| <= 1.3x before, floor 100); up within 6 s',
      flip.tookOff && (flip.maxRot > 2 || flips4 >= 1) && dur4 <= 1.3 * Math.max(pre4, 100) && up4 !== null,
      `face=${face4} lean axis3=${back4}; ${jdesc(flip)}\n        flips=${flips4} fell=${fell4.length > 0}${fell4.length ? ' dir=' + fell4[0] : ''}; ` +
      `pre max|velX|=${f(pre4, 0)} max|velX| after snap=${f(dur4, 0)} (limit ${f(1.3 * Math.max(pre4, 100), 0)}; ${pk4s})\n        velX trace (ms after snap:velX, a=airborne, @hipX): ${trace4}\n        up ${up4 === null ? 'NOT within 6 s' : up4 + ' ms after release'}`);
    await centre(P, 'Jcentre4');

    // ---- J5a. no jump while fallen
    await faceRight();
    await setAxes(P, { 0: 1 });
    await collect(P, 2000, 'J5sprint');
    await setAxes(P, { 0: 1, 3: -1 });
    let fallenAt = null;
    for (let k = 0; k < 40 && fallenAt === null; k++) {
      await sleep(100);
      for (const x of await drain(P, 'J5topple')) if (fallenAt === null && x.s && x.s.fallen) fallenAt = x;
    }
    await setAxes(P, { 0: 0, 3: 0 });
    let j5a = 'could not make him fall';
    let j5aOk = false;
    if (fallenAt) {
      const t5 = fallenAt.t;
      const m5 = await flick(P, [[0, { 2: -1 }], [300, { 2: 1 }]]);
      await centre(P, 'J5getup');
      await collect(P, 1500, 'J5after');
      const w5 = since(t5);
      const atSnap = w5.filter((x) => x.t >= m5[1]).slice(0, 2);
      const downAtSnap = atSnap.length > 0 && atSnap.every((x) => x.s.fallen || x.s.phase !== 'up');
      const dJumps = w5[w5.length - 1].s.jumps - fallenAt.s.jumps;
      const dCount = w5[w5.length - 1].i.jump.count - fallenAt.i.jump.count;
      const anyAir = w5.some((x) => x.s.airborne);
      j5aOk = downAtSnap && dCount >= 1 && dJumps === 0 && !anyAir;
      j5a = `gesture while ${atSnap.length ? atSnap[0].s.phase + '/fallen=' + atSnap[0].s.fallen : '?'}: input count +${dCount}, state.jumps +${dJumps}, airborne seen=${anyAir} (window: fall -> up + 1.5 s)`;
    }
    // ---- J5b. no double jump: second gesture mid-air
    await centre(P, 'Jcentre5');
    const t5b = await nowT('J5bpre');
    const mid = await P.page.evaluate(() => new Promise((res) => {
      window.__setAxis(2, -1);
      setTimeout(() => {
        window.__setAxis(2, 1);
        const t0 = performance.now();
        let phase = 0, t1 = 0, sawAir = false;
        const loop = () => {
          const s = window.__game.state(), now = performance.now();
          if (s.airborne) sawAir = true;
          if (phase === 0 && s.airborne && now - t0 >= 300) { window.__setAxis(2, -1); phase = 1; t1 = now; }
          else if (phase === 1 && now - t1 >= 60) {
            window.__setAxis(2, 1);
            res({ ok: true, secondAt: Math.round(now - t0), airborneAtSecond: s.airborne, airT: s.air && s.air.t }); return;
          } else if (sawAir && !s.airborne) { res({ ok: false, reason: 'landed before the second gesture', at: Math.round(now - t0) }); return; }
          if (now - t0 > 3000) { res({ ok: false, reason: 'timeout, never airborne' }); return; }
          requestAnimationFrame(loop);
        };
        requestAnimationFrame(loop);
      }, 450);
    }));
    await collect(P, 2500, 'J5bland');
    const w5b = since(t5b);
    const dJ5b = w5b[w5b.length - 1].s.jumps - w5b[0].s.jumps;
    const dC5b = w5b[w5b.length - 1].i.jump.count - w5b[0].i.jump.count;
    check('J5. no jump while fallen, no double jump from a second gesture mid-air (take-offs +1 only)',
      j5aOk && mid.ok && mid.airborneAtSecond && dC5b === 2 && dJ5b === 1,
      `fallen: ${j5a}\n        mid-air: ${JSON.stringify(mid)}; input count +${dC5b}, state.jumps +${dJ5b}`);
    await centre(P, 'Jcentre5b');

    // ---- jump screenshots (separate showcase jumps, so canvas grabs can't disturb the measured ones)
    await P.page.evaluate(() => { window.__cap = { prefix: 'jump-standing-', done: {}, imgs: [] }; });
    await flick(P, [[0, { 2: -1 }], [500, { 2: 1 }]]);
    await collect(P, 2200, 'JcapStand');
    jumpCaps.push(...await saveCaps(P));
    await centre(P, 'JcentreCap1');
    await setAxes(P, { 0: 1 });
    await collect(P, 2500, 'JcapSprint');
    await P.page.evaluate(() => { window.__cap = { prefix: 'jump-run-', done: {}, imgs: [] }; });
    await flick(P, [[0, { 2: -1 }], [450, { 2: 1 }]]);
    await collect(P, 2200, 'JcapRun');
    jumpCaps.push(...await saveCaps(P));
    await centre(P, 'JcentreCap2');
    const faceC = await faceRight();
    await P.page.evaluate(() => { window.__cap = { prefix: 'flip-', done: {}, imgs: [], flip: true }; });
    await flick(P, [[0, { 2: -1 }], [500, { 2: 1, 3: -(faceC || 1) }]]);
    await collect(P, 2000, 'JcapFlip');
    await setAxes(P, { 0: 0, 2: 0, 3: 0 });
    await collect(P, 500, 'JcapFlip2');
    jumpCaps.push(...await saveCaps(P));
    await centre(P, 'JcentreCap3');
    console.log('   jump screenshots: ' + jumpCaps.join(' '));

    // ---- 11. no fling in any fall of the gamepad run
    const FLOOR = 100; // px/s: reference speed floor for falls from (near) standstill
    const falls = analyseFalls(P.timeline);
    // Hip speed from hipX is only judged for non-jump falls: in a flip/bail the hip swings round the body's centre.
    const flingBad = falls.filter((F) => F.durVel > 1.3 * Math.max(F.preVel, FLOOR) ||
      (!/^J/.test(F.label) && F.durHip > 1.3 * Math.max(F.preHip, F.preVel, FLOOR)));
    check(`11. no fling: in every fall max|velX| (and, outside jumps, hip speed from hipX) <= 1.3x speed just before (floor ${FLOOR} px/s)`,
      flingBad.length === 0,
      `${falls.length} fall(s): ` + (falls.map((F) => `[${F.label} dir=${F.dir} ${F.durMs | 0}ms pre|velX|=${f(F.preVel, 0)} max|velX|=${f(F.durVel, 0)} ` +
        `preHip=${f(F.preHip, 0)} maxHip=${f(F.durHip, 0)}]`).join(' ') || 'none'));

    // ================= v4: fight mode (labels start with "F") =================
    // A separate gamepad page whose saved settings include a fight switch on axis 5; the switch starts in the walk position.
    const FP = await openPage(browser, true, { width: 1280, height: 720 }, { store: FIGHT_STORE, axes: [0, 0, 0, 0, 0, -1, 0, 0] });
    allPages.push(FP);
    await clearGround(FP, 'Fclear');
    const fsince = (t) => FP.timeline.filter((x) => x.t >= t);
    const armCap = (Q, names, want) => Q.page.evaluate(([names, want]) => { window.__cap = { fight: true, done: {}, imgs: [], want, names }; }, [names, want]);
    const fightCaps = [];

    // ---- F1. the switch
    const hasArena = await FP.page.evaluate(() => !!(window.Arena && typeof window.Arena.state === 'function' &&
      typeof window.Arena.isActive === 'function' && typeof window.Arena.enter === 'function'));
    const f1pre = await latest(FP, 'F1pre');
    const preArena = await FP.page.evaluate(() => !!(window.Arena && window.Arena.isActive && window.Arena.isActive()));
    const f1in = f1pre.i && f1pre.i.fight;
    const in1 = await switchMode(FP, 1, 'fight');
    await collect(FP, 1500, 'F1stance');
    await shot(FP, 'fight-stance');
    const out1 = await switchMode(FP, -1, 'walk');
    await collect(FP, 700, 'F1walk');
    await setAxes(FP, { [SW]: 0 });               // 3-position switch in the middle: not the fight position
    const midW = await collect(FP, 700, 'F1middle');
    const midModes = [...new Set(midW.map((x) => x.s && x.s.mode))];
    const in2 = await switchMode(FP, 1, 'fight');
    await collect(FP, 1500, 'F1stance2');
    const inFight = in2.ms !== null;
    check('F1. fight switch on axis 5: fight position -> mode "fight" + Arena active within 0.6 s; walk position -> "walk"',
      hasArena && f1pre.s.mode === 'walk' && f1in && f1in.switchSet === true && !f1in.on && !preArena &&
        in1.ms !== null && in1.ms <= 600 && out1.ms !== null && out1.ms <= 600 && inFight && in2.ms <= 600,
      `Arena API=${hasArena}; before: mode=${f1pre.s.mode} read.fight=${JSON.stringify(f1in && { on: f1in.on, source: f1in.source, switchSet: f1in.switchSet })} ` +
      `Arena.isActive=${preArena}\n        to fight: ${mdesc(in1)}\n        back to walk: ${mdesc(out1)}\n        ` +
      `middle position (axis5=0) modes: ${JSON.stringify(midModes)}\n        to fight again: ${mdesc(in2)}`);

    // facing and the right stick's up direction (contract: raw axis1 + = up = aim.y +)
    const face = (await latest(FP, 'Fface')).s.face || 1;
    await setAxes(FP, { 1: 0.9 });
    const yProbe = await latest(FP, 'Fprobe');
    await setAxes(FP, { 0: -0.9 * face, 1: 0 });   // probe x on the BACK side, so no quick jab is thrown
    const xProbe = await latest(FP, 'Fprobe');
    await setAxes(FP, { 0: 0, 1: 0 });
    await collect(FP, 600, 'Fprobe0');
    const aimY = yProbe.i && yProbe.i.fight && yProbe.i.fight.aim ? yProbe.i.fight.aim.y : NaN;
    const aimX = xProbe.i && xProbe.i.fight && xProbe.i.fight.aim ? xProbe.i.fight.aim.x : NaN;
    const ySign = aimY < 0 ? -1 : 1;
    const chargeBack = xProbe.i && xProbe.i.fight ? xProbe.i.fight.charge : NaN;
    console.log(`   fight probes: face=${face} raw axis1=+0.9 -> aim.y=${f(aimY)}; raw axis0=${-0.9 * face} -> aim.x=${f(aimX)} charge=${f(chargeBack)}`);

    // ---- F4. first punch from the default entry position lands; the bag swings, then settles
    const f4pre = await latest(FP, 'F4pre');
    await armCap(FP, { impact: 'punch-straight-impact', swing: 'bag-swinging' }, { impact: 1, swing: 1 });
    const p4 = await punch(FP, 'F4straight', 'straight', face, ySign, { waitMs: 8500 });
    fightCaps.push(...await saveCaps(FP));
    {
      const A = p4.W.filter((x) => x.a && typeof x.a.angle === 'number');
      const tH = p4.hitT;
      const before = A.filter((x) => tH === null || x.t < tH);
      const ang0 = mean(before.map((x) => x.a.angle));
      const dev = (x) => Math.abs(x.a.angle - ang0);
      const win = (a, b) => A.filter((x) => tH !== null && x.t >= tH + a && x.t <= tH + b);
      const maxOf = (arr, fn) => (arr.length ? Math.max(...arr.map(fn)) : NaN);
      const preAmp = maxOf(before, dev), prePeak = maxOf(before, (x) => Math.abs(x.a.angVel));
      const peakAV = maxOf(win(0, 1000), (x) => Math.abs(x.a.angVel));
      const amp1 = maxOf(win(300, 2800), dev), amp2 = maxOf(win(4300, 6800), dev);
      const sw1 = maxOf(win(300, 2800), (x) => Math.abs(x.a.swingDeg)), sw2 = maxOf(win(4300, 6800), (x) => Math.abs(x.a.swingDeg));
      // swing period from zero crossings of the angle (about its rest value) after the hit
      const zc = []; const post = win(0, 7000);
      for (let k = 1; k < post.length; k++) if (Math.sign(post[k].a.angle - ang0) !== Math.sign(post[k - 1].a.angle - ang0)) zc.push(post[k].t);
      const period = zc.length >= 3 ? (2 * (zc[zc.length - 1] - zc[0])) / (zc.length - 1) / 1000 : NaN;
      const L = p4.lastPunch || {};
      const LH = p4.lastHit || {};
      const bagBad = FP.timeline.filter((x) => x.bad && /arena/.test(x.bad)).length;
      const bd0 = fightOf(f4pre) ? fightOf(f4pre).bagDist : NaN;
      check('F4. straight from the default entry position lands (landed, newtons > 0); bag swings, then settles (amplitude decays); bag never NaN',
        p4.dCount === 1 && p4.type === 'straight' && L.landed === true && L.newtons > 0 && p4.hits >= 1 && tH !== null &&
          peakAV > Math.max(5 * prePeak, 0.02) && amp1 > Math.max(3 * preAmp, 0.003) && amp2 < 0.95 * amp1 && bagBad === 0,
        `bagDist at entry=${f(bd0, 1)} px; ${pdesc(p4)}; Arena.lastHit={power ${f(LH.power)}, ${f(LH.newtons, 0)} N}\n        ` +
        `bag: before hit max|dAngle|=${f(preAmp, 4)} rad max|angVel|=${f(prePeak, 3)}; peak |angVel| in 1 s after hit=${f(peakAV, 3)} rad/s; ` +
        `amplitude 0.3-2.8 s after=${f(amp1, 4)} rad (${f(sw1, 1)} deg) vs 4.3-6.8 s after=${f(amp2, 4)} rad (${f(sw2, 1)} deg) -> ${f(amp2 / amp1)}x; ` +
        `swing period ~${f(period)} s; arena NaN frames=${bagBad}`);
    }

    // ---- F3. punch gestures: straight, uppercut (through the bottom), haymaker (over the top); arms alternate; slow drift = nothing
    await armCap(FP, { impact: 'punch-straight2-impact' }, { impact: 1 });
    const g1 = await punch(FP, 'F3straight', 'straight', face, ySign, { chamberShot: 'fight-chamber', waitMs: 1100 });
    fightCaps.push(...await saveCaps(FP));
    await armCap(FP, { impact: 'punch-uppercut-impact' }, { impact: 1 });
    const g2 = await punch(FP, 'F3uppercut', 'uppercut', face, ySign, { waitMs: 1100 });
    fightCaps.push(...await saveCaps(FP));
    await armCap(FP, { impact: 'punch-haymaker-impact' }, { impact: 1 });
    const g3 = await punch(FP, 'F3haymaker', 'haymaker', face, ySign, { waitMs: 1100 });
    fightCaps.push(...await saveCaps(FP));
    const gs = await punch(FP, 'F3slow', 'straight', face, ySign, { slow: 1500, waitMs: 900 });
    const gOk = (g, t) => g.dCount === 1 && g.type === t && g.lastPunch && g.lastPunch.type === t && g.thrown === 1;
    const arms = [p4, g1, g2, g3].map((g) => g.lastPunch && g.lastPunch.arm);
    const alt = arms.every(Boolean) && arms[1] !== arms[2] && arms[2] !== arms[3];
    check('F3. gestures: back->forward = straight, back->bottom->forward = uppercut, back->top->forward = haymaker; arms alternate; slow 1.5 s drift = no punch',
      gOk(g1, 'straight') && gOk(g2, 'uppercut') && gOk(g3, 'haymaker') && alt && gs.dCount === 0 && gs.thrown === 0 && aimY > 0.5,
      `right stick up (raw axis1 +0.9) -> aim.y=${f(aimY)} (contract: up = +)\n        straight: ${pdesc(g1)}\n        uppercut: ${pdesc(g2)}\n        ` +
      `haymaker: ${pdesc(g3)}\n        arms (F4 straight, straight, uppercut, haymaker): ${arms.join(', ')}\n        slow drift: ${pdesc(gs)}`);

    // ---- F2. no jumping in fight mode
    const f2pre = await latest(FP, 'F2pre');
    await flick(FP, [[0, { 2: -1 }], [400, { 2: -0.4 }], [416, { 2: 0.3 }], [432, { 2: 0.8 }], [448, { 2: 1 }]]);
    await collect(FP, 1500, 'F2flick');
    const w2 = fsince(f2pre.t);
    const f2last = w2[w2.length - 1];
    await setAxes(FP, { 2: 0 });
    await collect(FP, 800, 'F2settle');
    const air2 = w2.some((x) => x.s && x.s.airborne);
    const maxDuck2 = Math.max(...w2.map((x) => (fightOf(x) ? fightOf(x).duck : 0)));
    check('F2. fight mode: a left-stick flick down/up bobs (duck > 0.2) but does not jump (jumps and jump.count unchanged, never airborne)',
      f2last.s.jumps === f2pre.s.jumps && f2last.i.jump.count === f2pre.i.jump.count && !air2 && w2.every((x) => x.s.mode === 'fight') && maxDuck2 > 0.2,
      `state.jumps ${f2pre.s.jumps}->${f2last.s.jumps}, read.jump.count ${f2pre.i.jump.count}->${f2last.i.jump.count}, airborne=${air2}, ` +
      `modes=${JSON.stringify([...new Set(w2.map((x) => x.s.mode))])}, max duck during the flick=${f(maxDuck2)}`);

    // ---- F5. body: duck, lean toward / away from the bag (re-enter first so the bag hangs still and he is at the entry spot)
    const out5 = await switchMode(FP, -1, 'walk');
    await collect(FP, 600, 'F5walk');
    const in5 = await switchMode(FP, 1, 'fight');
    await collect(FP, 1500, 'F5settle');
    const stance = fstats(await collect(FP, 1000, 'F5stance'));
    await setAxes(FP, { 2: -1 });
    await collect(FP, 1000, 'F5duck:settle');
    const duck = fstats(await collect(FP, 1000, 'F5duck'));
    await shot(FP, 'fight-duck');
    await setAxes(FP, { 2: 0 });
    await collect(FP, 1200, 'F5up');
    const face5 = stance.face;
    await setAxes(FP, { 3: 0.8 * face5 });
    const leanIn = fstats(await collect(FP, 1500, 'F5leanIn'));
    await shot(FP, 'fight-lean-in');
    await setAxes(FP, { 3: 0 });
    await collect(FP, 1200, 'F5centre');
    await setAxes(FP, { 3: -0.8 * face5 });
    const leanOut = fstats(await collect(FP, 1500, 'F5leanOut'));
    await setAxes(FP, { 3: 0 });
    await collect(FP, 1000, 'F5centre2');
    check('F5a. fight duck: left stick down -> fight.duck > 0.6 and hips clearly lower than the stance',
      duck.duck > 0.6 && duck.hipY < stance.hipY - 8 && !duck.fallen,
      `re-entered: ${mdesc(in5)}\n        stance: ${fdesc(stance)}\n        duck:   ${fdesc(duck)}\n        ` +
      `hip drop=${f(stance.hipY - duck.hipY, 1)} px (${f(duck.hipY / stance.hipY)}x)`);
    const lim = (m) => Math.max(Math.abs(m.towardMax), Math.abs(m.towardMin));
    check('F5b. fight lean 0.8 for 1.5 s: toward the bag he shuffles in a little (3..150 px) without passing into it (bagDist >= -2); away -> moves away',
      leanIn.towardMax >= 3 && lim(leanIn) < 150 && leanIn.minBagDist >= -2 && leanIn.minGap > 0 && leanIn.lean > 0.3 &&
        leanOut.towardMin <= -3 && lim(leanOut) < 150 && leanOut.lean < -0.3 && !leanIn.fallen && !leanOut.fallen,
      `toward: ${fdesc(leanIn)}\n        away:   ${fdesc(leanOut)}`);

    // ---- F6. back to walk mode: walking and jumping as before
    const out6 = await switchMode(FP, -1, 'walk');
    await collect(FP, 800, 'F6walk0');
    await setAxes(FP, { 0: 0.6 });
    await collect(FP, 1500, 'F6walk:pre');
    const w6 = stats(await collect(FP, 1500, 'F6walk'));
    await centre(FP, 'F6centre');
    const t6 = (await latest(FP, 'F6pre')).t;
    await flick(FP, [[0, { 2: -1 }], [500, { 2: 1 }]]);
    await collect(FP, 2500, 'F6jump');
    const j6 = analyseJump(fsince(t6), standHipY);
    await centre(FP, 'F6centre2');
    check('F6. switch back to walk mode: walks (velX at 0.6 >= 0.75x the earlier baseline) and jumps (+1 take-off, lands, not fallen)',
      out6.ms !== null && w6.velX >= 0.75 * walkR.velX && j6.tookOff && j6.landed && !j6.fellAny && j6.jumps1 - j6.jumps0 === 1,
      `to walk: ${mdesc(out6)}\n        walk 0.6: velX=${f(w6.velX, 1)} vs baseline ${f(walkR.velX, 1)} (${f(w6.velX / walkR.velX)}x) modes=${JSON.stringify(w6.modes)}\n        ` +
      `jump: ${jdesc(j6)}`);
    console.log('   fight screenshots: ' + fightCaps.join(' '));

    // ================= Keyboard page =================
    const K = await openPage(browser, false);
    allPages.push(K);
    await clearGround(K, 'kclear');
    await K.page.evaluate(() => { try { document.activeElement && document.activeElement.blur(); } catch (e) {} });
    const kb = K.page.keyboard;
    const kIdle = (await hold(K, null, 'kIdle', 500, 800)).sample;
    await kb.down('ArrowRight');
    const kWalk = (await hold(K, null, 'kWalk', 1500, 1600)).sample;
    await kb.up('ArrowRight');
    await kb.down('Shift');
    await kb.down('ArrowRight');
    const kRun = (await hold(K, null, 'kRun', 1500, 1600)).sample;
    await kb.up('ArrowRight');
    await kb.up('Shift');
    await centre(K, 'kCentre1');
    await kb.down('s');
    const kCrouch = (await hold(K, null, 'kCrouch', 1500, 1500)).sample;
    await kb.up('s');
    await centre(K, 'kCentre2');
    await kb.down('ArrowRight');
    await collect(K, 1200, 'kWalk2');
    await kb.down('d');
    // D is full lean (+1); at walk speed he may legitimately stumble, so judge lean on the upright frames of the first 1.2 s.
    const kLeanAll = await collect(K, 1200, 'kLean');
    const kLean = stats(kLeanAll.filter((x) => x.s && !x.s.fallen && x.s.phase === 'up'));
    const kLeanFell = stats(kLeanAll.concat(await collect(K, 800, 'kLean2'))).anyFallen;
    await kb.up('d');
    await kb.up('ArrowRight');
    await centre(K, 'kCentre3');
    check('12a. keyboard: ArrowRight walks right',
      kWalk.src === 'keyboard' && kWalk.inMove > 0 && kWalk.velX > 20,
      `(before keys source=${kIdle.src}) ${desc(kWalk)}`);
    check('12b. keyboard: Shift+ArrowRight is faster',
      kRun.inMove > 0.9 && kRun.velX > kWalk.velX * 1.2,
      `${f(kRun.velX, 1)} vs ${f(kWalk.velX, 1)} (${f(kRun.velX / kWalk.velX)}x)  ${desc(kRun)}`);
    check('12c. keyboard: holding S crouches (crouch > 0.5)', kCrouch.crouch > 0.5, desc(kCrouch));
    check('12d. keyboard: holding D while walking right leans right (lean > 0)', kLean.n > 0 && kLean.lean > 0,
      `upright frames: ${desc(kLean)}; fell within 2 s of holding D: ${kLeanFell}`);

    // ---- J6. keyboard Space jumps
    await centre(K, 'JkCentre');
    const kj0 = await latest(K, 'JkPre');
    await kb.press('Space');
    await collect(K, 2200, 'JkSpace');
    const kjW = K.timeline.filter((x) => x.t >= kj0.t);
    const kj = analyseJump(kjW, standHipY);
    const kjAfter = kjW[kjW.length - 1];
    check('J6. keyboard: Space makes him jump',
      kj.tookOff && kjAfter.s.jumps - kj0.s.jumps === 1 && kjAfter.i.jump.count - kj0.i.jump.count === 1,
      `${jdesc(kj)}; state.jumps ${kj0.s.jumps}->${kjAfter.s.jumps}, input count ${kj0.i.jump.count}->${kjAfter.i.jump.count}, ` +
      `page scrolled=${await K.page.evaluate(() => window.scrollY)}`);

    // ---- F7. keyboard fight mode: F toggles (no switch set, no pad), J/K/L punch
    await centre(K, 'FkCentre');
    await kb.press('f');
    const kIn = await switchMode(K, null, 'fight');
    await collect(K, 1200, 'FkStance');
    const kp = {};
    for (const [key, type] of [['j', 'straight'], ['k', 'uppercut'], ['l', 'haymaker']]) {
      kp[type] = await punch(K, 'Fk' + type, type, 1, 1, { action: async () => { await kb.press(key); return []; }, waitMs: 1100 });
    }
    await shot(K, 'fight-keyboard');
    await kb.press('f');
    const kOut = await switchMode(K, null, 'walk');
    const kOk = (g, t) => g.dCount === 1 && g.type === t && g.lastPunch && g.lastPunch.type === t && g.thrown === 1;
    check('F7. keyboard: F enters fight mode (no switch set), J/K/L throw straight/uppercut/haymaker, F leaves',
      kIn.ms !== null && kIn.on === true && kOk(kp.straight, 'straight') && kOk(kp.uppercut, 'uppercut') && kOk(kp.haymaker, 'haymaker') && kOut.ms !== null,
      `F: ${mdesc(kIn)}\n        J: ${pdesc(kp.straight)}\n        K: ${pdesc(kp.uppercut)}\n        L: ${pdesc(kp.haymaker)}\n        F again: ${mdesc(kOut)}`);

    // ================= v5: parkour on the course (labels start with "P") =================
    {
    const PK = await openPage(browser, true);
    allPages.push(PK);
    const CW = await PK.page.evaluate(() => {
      const Wd = window.World, f = (n) => { const o = Wd && typeof Wd.find === 'function' ? Wd.find(n) : null; return o ? { id: o.id, x0: o.x0, x1: o.x1, top: o.top, kind: o.kind } : null; };
      return { knee: f('knee step'), chest: f('chest wall'), kong: f('kong box'), thin: f('thin wall'), ledge: f('high ledge'), long: f('long box'),
        api: !!(Wd && typeof Wd.collide === 'function' && Array.isArray(Wd.OBSTACLES)), teleport: !!(window.__game && typeof window.__game.teleport === 'function') };
    });
    if (!CW.api || !CW.teleport || !CW.knee || !CW.chest || !CW.kong || !CW.thin || !CW.ledge || !CW.long) throw new Error('course / teleport missing: ' + JSON.stringify(CW));
    const psince = (t) => PK.timeline.filter((x) => x.t >= t);
    const pko = (x) => (x && x.s && x.s.parkour) || {};
    const movesIn = (arr) => [...new Set(arr.map((x) => pko(x).move).filter(Boolean))];
    const lastsIn = (arr) => [...new Set(arr.map((x) => pko(x).last && pko(x).last.move).filter(Boolean))];
    const tele = async (x, label) => {
      await setAxes(PK, { 0: 0, 1: 0, 2: 0, 3: 0 });
      await PK.page.evaluate((x) => window.__game.teleport(x), x);
      return (await latest(PK, label)).t;
    };
    const near = (a, b, tol) => typeof a === 'number' && Math.abs(a - b) <= tol;
    const pdesc5 = (W) => { const L = W[W.length - 1]; return `moves ${JSON.stringify(movesIn(W))} lasts ${JSON.stringify(lastsIn(W))}; end hipX=${f(L.s.hipX, 0)} ` +
      `hipY=${f(L.s.hipY, 0)} ground=${pko(L).ground} on=${pko(L).on} move=${pko(L).move} fallen-ever=${W.some((x) => x.s.fallen)} airborne-ever=${W.some((x) => x.s.airborne)}`; };
    await PK.page.evaluate(() => { window.__pen = { on: true, n: 0, max: 0, frames: 0, info: '' }; });
    const upPush = [[0, { 2: 0 }], [150, { 2: 0.35 }], [190, { 2: 1 }]];               // left stick up from the middle
    const jumpFlick = [[0, { 2: -1 }], [350, { 2: -0.4 }], [366, { 2: 0.3 }], [382, { 2: 0.8 }], [398, { 2: 1 }]];

    // ---- P1. knee-high step: steps up onto it and off it again, walking
    const t1 = await tele(CW.knee.x0 - 220, 'P1tele');
    await setAxes(PK, { 0: 0.5 });
    await collect(PK, 2700, 'P1walk');
    await setAxes(PK, { 0: 0 });
    await collect(PK, 700, 'P1stop');
    const w1 = psince(t1), l1 = w1[w1.length - 1];
    const onStep = w1.some((x) => near(pko(x).ground, CW.knee.top, 3) && pko(x).on === CW.knee.id);
    check(`P1. walking into the knee step (${CW.knee.top} px): steps up onto it (ground = its top) and down off it (ground 0 past it), no fall`,
      onStep && movesIn(w1).includes('stepUp') && movesIn(w1).includes('stepDown') && near(pko(l1).ground, 0, 1) && l1.s.hipX > CW.knee.x1 && !w1.some((x) => x.s.fallen),
      `on the step seen=${onStep}; ${pdesc5(w1)}`);

    // ---- P2. chest-high wall: he stops at it; up from the middle = mantle, standing on top
    const t2 = await tele(CW.chest.x0 - 230, 'P2tele');
    await setAxes(PK, { 0: 0.5 });
    await collect(PK, 2300, 'P2walk');
    const at2 = await latest(PK, 'P2at');
    await setAxes(PK, { 0: 0 });
    await collect(PK, 400, 'P2stop');
    await flick(PK, upPush);
    await collect(PK, 2600, 'P2mantle');
    await setAxes(PK, { 2: 0 });
    await collect(PK, 500, 'P2end');
    const w2 = psince(t2), l2 = w2[w2.length - 1], gap2 = CW.chest.x0 - at2.s.hipX;
    check(`P2. chest wall (${CW.chest.top} px): walking into it he stops at it (hips 15..50 px off it); stick up = mantle, ends standing on top`,
      gap2 >= 15 && gap2 <= 50 && Math.abs(at2.s.velX) < 40 && movesIn(w2).includes('mantle') && near(pko(l2).ground, CW.chest.top, 3) &&
        pko(l2).on === CW.chest.id && !l2.s.fallen && !w2.some((x) => x.s.fallen) && pko(l2).last && pko(l2).last.move === 'mantle',
      `stopped with hips ${f(gap2, 1)} px from the face at velX ${f(at2.s.velX, 0)}; ${pdesc5(w2)}`);

    // ---- P3. high ledge: jump = grab + hang; up from the middle = climb up onto the top
    const t3 = await tele(CW.ledge.x0 - 60, 'P3tele');
    await flick(PK, jumpFlick);
    await collect(PK, 1700, 'P3grab');
    const h3 = await latest(PK, 'P3hang');
    await setAxes(PK, { 2: 0 });
    await collect(PK, 400, 'P3mid');
    await flick(PK, upPush);
    await collect(PK, 2300, 'P3climb');
    await setAxes(PK, { 2: 0 });
    await collect(PK, 500, 'P3end');
    const w3 = psince(t3), l3 = w3[w3.length - 1];
    check(`P3. high ledge (${CW.ledge.top} px): jump next to it = grab + hang; up = climb up, standing on its top`,
      pko(h3).move === 'hang' && movesIn(w3).includes('grab') && movesIn(w3).includes('climbUp') && near(pko(l3).ground, CW.ledge.top, 3) &&
        pko(l3).on === CW.ledge.id && !w3.some((x) => x.s.fallen),
      `after the jump: move=${pko(h3).move} phase=${pko(h3).phase} hipY=${f(h3.s.hipY, 0)}; ${pdesc5(w3)}`);

    // ---- P4. from a hang, stick down = drop to the floor
    const t4 = await tele(CW.ledge.x0 - 60, 'P4tele');
    await flick(PK, jumpFlick);
    await collect(PK, 1700, 'P4grab');
    const h4 = await latest(PK, 'P4hang');
    await setAxes(PK, { 2: -1 });
    await collect(PK, 1900, 'P4drop');
    await setAxes(PK, { 2: 0 });
    await collect(PK, 600, 'P4end');
    const w4 = psince(t4), l4 = w4[w4.length - 1];
    check('P4. hanging, left stick down = drop: lets go and lands on the floor on his feet',
      pko(h4).move === 'hang' && movesIn(w4).includes('drop') && near(pko(l4).ground, 0, 1) && l4.s.hipY > 60 && !w4.some((x) => x.s.fallen) && l4.s.phase === 'up',
      `hanging=${pko(h4).move}; ${pdesc5(w4)}`);

    // ---- P5. thin wall: a jump next to it = precision onto its top, balancing there
    const t5 = await tele(CW.thin.x0 - 75, 'P5tele');
    await flick(PK, jumpFlick);
    await collect(PK, 2300, 'P5');
    await setAxes(PK, { 2: 0 });
    await collect(PK, 900, 'P5bal');
    const w5 = psince(t5), l5 = w5[w5.length - 1];
    check(`P5. thin wall (${CW.thin.top} px): jump next to it = precision, standing (balancing) on its top`,
      movesIn(w5).includes('precision') && pko(l5).move === 'balance' && near(pko(l5).ground, CW.thin.top, 3) && pko(l5).on === CW.thin.id && !w5.some((x) => x.s.fallen),
      pdesc5(w5));

    // ---- P6. thin wall: jump + sideways toward it = vault over, landing on the far side
    const t6 = await tele(CW.thin.x0 - 75, 'P6tele');
    await flick(PK, jumpFlick.concat([[440, { 3: 1 }], [760, { 3: 0 }]]));
    await collect(PK, 2400, 'P6');
    const w6 = psince(t6), l6 = w6[w6.length - 1];
    check('P6. thin wall: jump + sideways toward it = vault over: lands on the far side on his feet (no flip)',
      movesIn(w6).includes('vaultOver') && l6.s.hipX > CW.thin.x1 + 15 && near(pko(l6).ground, 0, 1) && !w6.some((x) => x.s.fallen) &&
        !w6.some((x) => x.s.air && Math.abs(x.s.air.rot) > 1.5),
      pdesc5(w6));

    // ---- P7. running at the waist box = kong vault over it, landing on the far side still on his feet
    const t7 = await tele(CW.kong.x0 - 380, 'P7tele');
    await setAxes(PK, { 0: 1 });
    await collect(PK, 2300, 'P7run');
    await setAxes(PK, { 0: 0 });
    await collect(PK, 900, 'P7stop');
    const w7 = psince(t7), l7 = w7[w7.length - 1];
    const topped7 = w7.some((x) => pko(x).on === CW.kong.id && pko(x).move !== 'kong');
    check(`P7. running at the kong box (${CW.kong.top} px): kong vault over it, lands on the far side on his feet`,
      movesIn(w7).includes('kong') && l7.s.hipX > CW.kong.x1 + 40 && near(pko(l7).ground, 0, 1) && !w7.some((x) => x.s.fallen) && !topped7,
      `stood on the box=${topped7}; ${pdesc5(w7)}`);

    // ---- P8. walking off a platform edge drops and lands: the high ledge (roll), the long box
    const t8 = await tele(CW.ledge.x1 - 120, 'P8tele');
    const s8 = await latest(PK, 'P8on');
    await setAxes(PK, { 0: 0.6 });
    await collect(PK, 2300, 'P8roll');
    await setAxes(PK, { 0: 0 });
    await collect(PK, 900, 'P8stop');
    const w8 = psince(t8), l8 = w8[w8.length - 1];
    const t8b = await tele(CW.long.x1 - 80, 'P8btele');
    const s8b = await latest(PK, 'P8bon');
    await setAxes(PK, { 0: 0.4 });
    await collect(PK, 1700, 'P8b');
    await setAxes(PK, { 0: 0 });
    await collect(PK, 900, 'P8bstop');
    const w8b = psince(t8b), l8b = w8b[w8b.length - 1];
    check(`P8. walking off a platform edge: off the high ledge (${CW.ledge.top} px) = drop + parkour roll, off the long box (${CW.long.top} px) = drop and land; on his feet`,
      near(pko(s8).ground, CW.ledge.top, 3) && w8.some((x) => x.s.airborne) && movesIn(w8).includes('roll') && near(pko(l8).ground, 0, 1) && !w8.some((x) => x.s.fallen) &&
        near(pko(s8b).ground, CW.long.top, 3) && w8b.some((x) => x.s.airborne) && near(pko(l8b).ground, 0, 1) && !w8b.some((x) => x.s.fallen),
      `ledge: ${pdesc5(w8)}\n        long box: ${pdesc5(w8b)}`);

    // ---- P9. no body point inside an obstacle, through every P run
    const pen = await PK.page.evaluate(() => window.__pen);
    check('P9. nothing passes through an obstacle: no body point more than 2.5 px inside a block in any frame of P1-P8',
      pen && pen.frames > 200 && pen.n === 0,
      `frames checked: ${pen && pen.frames}; points inside: ${pen && pen.n}; deepest: ${pen && pen.info ? pen.info : 'none'}`);
    await PK.page.evaluate(() => { window.__pen.on = false; });
    }

    // ================= 360 px wide page =================
    const M = await openPage(browser, true, { width: 360, height: 740 });
    allPages.push(M);
    await collect(M, 800, 'mobile');
    const sw = await M.page.evaluate(scrollMetrics);
    await shot(M, 'mobile-360');
    await M.page.screenshot({ path: path.join(SHOTS, 'mobile-360-full.png'), fullPage: true });
    check('14. width 360: no horizontal scroll', sw.sw <= sw.cw && sw.bsw <= sw.iw, JSON.stringify(sw));

    // ================= 360 px wide page in fight mode (switch already in the fight position) =================
    const M2 = await openPage(browser, true, { width: 360, height: 740 }, { store: FIGHT_STORE, axes: [0, 0, 0, 0, 0, 1, 0, 0] });
    allPages.push(M2);
    const m2 = await switchMode(M2, null, 'fight');
    await collect(M2, 1200, 'Fmobile');
    const sw2 = await M2.page.evaluate(scrollMetrics);
    await shot(M2, 'fight-360');
    await M2.page.screenshot({ path: path.join(SHOTS, 'fight-360-full.png'), fullPage: true });

    // ================= whole-run checks =================
    const bad = [];
    for (const Q of allPages) for (const x of Q.timeline) if (x.bad) bad.push(`${x.label}: ${x.bad}`);
    check('13. no NaN/Infinity in state(), read() or Arena.state() at any sampled frame',
      bad.length === 0 && allPages.every((Q) => Q.timeline.length > 0),
      `frames sampled: ${allPages.map((Q) => Q.timeline.length).join('/')}; bad: ${JSON.stringify(bad.slice(0, 5))}${bad.length > 5 ? ' (+' + (bad.length - 5) + ')' : ''}`);
    const errs = [].concat(...allPages.map((Q) => Q.errors));
    check('1b. no page/console errors during the whole run (gamepad, keyboard and 360 px pages)', errs.length === 0, JSON.stringify(errs));
    const jBad = bad.filter((b) => /^J/.test(b));
    const jFrames = [].concat(...allPages.map((Q) => Q.timeline.filter((x) => /^J/.test(x.label)))).length;
    const jErrs = errs.filter((e) => /\[J/.test(e));
    check('J7. jump phases: no NaN/Infinity and no page/console errors', jBad.length === 0 && jErrs.length === 0 && jFrames > 0,
      `jump-phase frames sampled: ${jFrames}; NaN: ${JSON.stringify(jBad.slice(0, 5))}; jump-phase errors: ${JSON.stringify(jErrs)}`);
    const fFrames = [].concat(...allPages.map((Q) => Q.timeline.filter((x) => /^F/.test(x.label) || Q === FP || Q === M2)));
    const fBad = fFrames.filter((x) => x.bad).map((x) => `${x.label}: ${x.bad}`);
    const fightFrames = fFrames.filter((x) => x.s && x.s.mode === 'fight').length;
    const fErrs = [].concat(FP.errors, M2.errors, K.errors.filter((e) => /\[F/.test(e)));
    check('F8. fight mode: no NaN/Infinity (state, read, Arena), no page/console errors; at 360 px in fight mode no horizontal scroll',
      fBad.length === 0 && fErrs.length === 0 && fightFrames > 0 && m2.ms !== null && sw2.sw <= sw2.cw && sw2.bsw <= sw2.iw,
      `fight-page frames: ${fFrames.length} (in fight mode: ${fightFrames}); NaN: ${JSON.stringify(fBad.slice(0, 5))}; fight errors: ${JSON.stringify(fErrs)}; ` +
      `360 px: ${mdesc(m2)} ${JSON.stringify(sw2)}`);
  } catch (e) {
    check('test harness', false, e && e.stack ? e.stack : String(e));
  } finally {
    await browser.close();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots in ${SHOTS}`);
  if (failed.length) console.log('Failed: ' + failed.map((r) => r.name.split(' ')[0]).join(' '));
  process.exit(failed.length ? 1 : 0);
})();
