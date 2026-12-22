// End-to-end test for the ragdoll walker v2 (two-stick centre-of-mass control) with a faked RadioMaster TX12.
// Usage: node tests/run.js   (exits non-zero if any check fails)
// Default stick roles (CONTRACT.md): axis0 = MOVE (right stick X), axis3 = LEAN (left stick X),
// axis2 = HEIGHT (throttle, no spring). The fake leaves the throttle at 0 so he stands normally.
'use strict';
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');

const URL = 'file://' + path.resolve(__dirname, '..', 'index.html');
const SHOTS = process.env.SHOT_DIR || '/tmp/claude-0/s/750860698131/scratchpad/e2e3';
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
        // Jump screenshots: grab the canvas (world + HUD) on the exact frame of take-off / apex / rotation / landing.
        const c = window.__cap;
        if (c) {
          const cv = document.querySelector('canvas');
          const grab = (n) => {
            if (c.done[n] || !cv) return;
            c.done[n] = 1;
            try {
              c.imgs.push({ name: c.prefix + n, url: cv.toDataURL('image/png'),
                info: { airborne: s.airborne, air: s.air ? { t: s.air.t, height: s.air.height, rot: s.air.rot, flips: s.air.flips } : null,
                  hipY: s.hipY, fallen: s.fallen, phase: s.phase, lastJump: s.lastJump } });
            } catch (e) { c.err = String(e); }
          };
          if (s.airborne) {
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
    const jBad = bad.filter((b) => /^J/.test(b));
    const jFrames = [].concat(...allPages.map((Q) => Q.timeline.filter((x) => /^J/.test(x.label)))).length;
    check('J7. jump phases: no NaN/Infinity and no page/console errors', jBad.length === 0 && errs.length === 0 && jFrames > 0,
      `jump-phase frames sampled: ${jFrames}; NaN: ${JSON.stringify(jBad.slice(0, 5))}; errors: ${errs.length}`);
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
