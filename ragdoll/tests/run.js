// End-to-end test for the ragdoll walker v2 (two-stick centre-of-mass control) with a faked RadioMaster TX12.
// Usage: node tests/run.js   (exits non-zero if any check fails)
// Default stick roles (CONTRACT.md): axis0 = MOVE (right stick X), axis3 = LEAN (left stick X),
// axis2 = HEIGHT (throttle, no spring). The fake leaves the throttle at 0 so he stands normally.
'use strict';
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');

const URL = 'file://' + path.resolve(__dirname, '..', 'index.html');
const SHOTS = process.env.SHOT_DIR || '/tmp/claude-0/s/750860698131/scratchpad/e2e2';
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
  try { localStorage.setItem('ragdoll-stick-v2', JSON.stringify({ v: 2, calibrated: true })); } catch (e) {}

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
        const bad = badPath(s, 'state', 0) || badPath(i, 'read', 0);
        window.__samples.push({ t: performance.now(), s: JSON.parse(JSON.stringify(s)), i: JSON.parse(JSON.stringify(i)), bad });
        if (window.__samples.length > 5000) window.__samples.splice(0, 1000);
      }
    } catch (e) { window.__sampleErr = String(e && e.stack || e); }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  window.__drain = () => { const a = window.__samples; window.__samples = []; return a; };

  if (!opts.gamepad) {
    navigator.getGamepads = function () { return []; };
    window.__setAxis = function () {};
    return;
  }
  const axes = [0, 0, 0, 0, 0, 0, 0, 0]; // throttle (axis2) in the middle = normal stance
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
      const ok = x.s && !x.s.fallen && x.s.phase === 'up' && Math.abs(x.s.velX) < 20;
      if (!ok) stillSince = null; else if (stillSince === null) stillSince = x.t;
    }
    if (stillSince !== null && a.length && a[a.length - 1].t - stillSince >= 500) return { settled: true, ms: Date.now() - t0, last };
  }
  console.log(`   (warning: did not settle after ${label} within ${maxMs} ms; last=${JSON.stringify(last)})`);
  return { settled: false, ms: Date.now() - t0, last };
}

async function shot(P, name) {
  await P.page.screenshot({ path: path.join(SHOTS, name + '.png') });
}

async function openPage(browser, gamepad, viewport = { width: 1280, height: 720 }) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const P = { ctx, page, errors: [], timeline: [] };
  // Keep the test hermetic: external requests (web fonts) get an empty 200 instead of a network error.
  await page.route(/^https?:/, (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  page.on('pageerror', (e) => P.errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') P.errors.push('console.error: ' + m.text()); });
  await page.addInitScript(fakeTx12, { gamepad });
  await page.goto(URL);
  await page.waitForTimeout(1500);
  await drain(P, 'load');
  return P;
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
    const ex = await P.page.evaluate(() => ({
      stick: !!(window.StickInput && typeof window.StickInput.read === 'function' && typeof window.StickInput.init === 'function'),
      hud: !!(window.Hud && typeof window.Hud.draw === 'function'),
      game: !!(window.__game && typeof window.__game.state === 'function'),
      read: window.StickInput && window.StickInput.read ? window.StickInput.read() : null,
      sampleErr: window.__sampleErr || null,
    }));
    check('1. loads; StickInput, Hud, __game exist; no page/console errors at load',
      ex.stick && ex.hud && ex.game && P.errors.length === 0,
      `StickInput=${ex.stick} Hud=${ex.hud} __game=${ex.game} errors=${JSON.stringify(P.errors)} sampleErr=${ex.sampleErr}`);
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

    // ---- 11. no fling in any fall of the gamepad run
    const FLOOR = 100; // px/s: reference speed floor for falls from (near) standstill
    const falls = analyseFalls(P.timeline);
    const flingBad = falls.filter((F) => F.durVel > 1.3 * Math.max(F.preVel, FLOOR) || F.durHip > 1.3 * Math.max(F.preHip, F.preVel, FLOOR));
    check(`11. no fling: in every fall max|velX| (and hip speed from hipX) <= 1.3x speed just before (floor ${FLOOR} px/s)`,
      flingBad.length === 0,
      `${falls.length} fall(s): ` + (falls.map((F) => `[${F.label} dir=${F.dir} ${F.durMs | 0}ms pre|velX|=${f(F.preVel, 0)} max|velX|=${f(F.durVel, 0)} ` +
        `preHip=${f(F.preHip, 0)} maxHip=${f(F.durHip, 0)}]`).join(' ') || 'none'));

    // ================= Keyboard page =================
    const K = await openPage(browser, false);
    allPages.push(K);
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

    // ================= 360 px wide page =================
    const M = await openPage(browser, true, { width: 360, height: 740 });
    allPages.push(M);
    await collect(M, 800, 'mobile');
    const sw = await M.page.evaluate(() => ({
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
    }));
    await shot(M, 'mobile-360');
    await M.page.screenshot({ path: path.join(SHOTS, 'mobile-360-full.png'), fullPage: true });
    check('14. width 360: no horizontal scroll', sw.sw <= sw.cw && sw.bsw <= sw.iw, JSON.stringify(sw));

    // ================= whole-run checks =================
    const bad = [];
    for (const Q of allPages) for (const x of Q.timeline) if (x.bad) bad.push(`${x.label}: ${x.bad}`);
    check('13. no NaN/Infinity in state() or read() at any sampled frame',
      bad.length === 0 && allPages.every((Q) => Q.timeline.length > 0),
      `frames sampled: ${allPages.map((Q) => Q.timeline.length).join('/')}; bad: ${JSON.stringify(bad.slice(0, 5))}${bad.length > 5 ? ' (+' + (bad.length - 5) + ')' : ''}`);
    const errs = [].concat(...allPages.map((Q) => Q.errors));
    check('1b. no page/console errors during the whole run (gamepad, keyboard and 360 px pages)', errs.length === 0, JSON.stringify(errs));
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
