// End-to-end test for the ragdoll walker with a faked RadioMaster TX12.
// Usage: node tests/run.js   (exits non-zero if any check fails)
'use strict';
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');

const URL = 'file://' + path.resolve(__dirname, '..', 'index.html');
const SHOTS = process.env.SHOT_DIR || '/tmp/claude-0/s/750860698131/scratchpad/e2e';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const f = (n) => (typeof n === 'number' ? n.toFixed(2) : String(n));

// Runs in the page before any page script.
function fakeTx12(opts) {
  try { localStorage.clear(); } catch (e) {}
  if (!opts.gamepad) {
    navigator.getGamepads = function () { return []; };
    window.__setAxis = function () {};
    return;
  }
  const axes = [0, 0, -1, 0, 0, 0, 0, 0];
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
  // Fire both early and after load so listeners registered at any point see it.
  setTimeout(fire, 0);
  window.addEventListener('load', () => setTimeout(fire, 50));
}

async function snapshot(page) {
  return page.evaluate(() => {
    const s = window.__game && window.__game.state ? window.__game.state() : null;
    const i = window.StickInput && window.StickInput.read ? window.StickInput.read() : null;
    return { s, i, t: performance.now() };
  });
}

function hasNaN(obj) {
  if (!obj) return false;
  return Object.values(obj).some((v) => typeof v === 'number' && !Number.isFinite(v));
}

// Hold stick at value for holdMs, sampling the second half; returns measurements.
async function hold(page, axisVal, holdMs = 1800) {
  await page.evaluate((v) => window.__setAxis(0, v), axisVal);
  const t0 = Date.now();
  const samples = [];
  while (Date.now() - t0 < holdMs) {
    await sleep(100);
    const snap = await snapshot(page);
    if (Date.now() - t0 > holdMs / 2) samples.push(snap);
  }
  return summarize(samples);
}

// Centre already set by caller; wait until standing (not fallen) and |velX| < 20.
async function settle(page, maxMs) {
  const t0 = Date.now();
  let minVel = Infinity, maxVel = -Infinity, everFallen = false, last = null, stillFor = 0;
  while (Date.now() - t0 < maxMs) {
    await sleep(100);
    const { s } = await snapshot(page);
    last = s;
    minVel = Math.min(minVel, s.velX); maxVel = Math.max(maxVel, s.velX);
    everFallen = everFallen || s.fallen;
    stillFor = (!s.fallen && Math.abs(s.velX) < 20) ? stillFor + 1 : 0;
    if (stillFor >= 5) return { settled: true, ms: Date.now() - t0, minVel, maxVel, maxAbsVel: Math.max(-minVel, maxVel), everFallen, last };
  }
  return { settled: false, ms: Date.now() - t0, minVel, maxVel, maxAbsVel: Math.max(-minVel, maxVel), everFallen, last };
}

function summarize(samples) {
  const last = samples[samples.length - 1];
  const first = samples[0];
  const vels = samples.map((x) => x.s && x.s.velX).filter((v) => typeof v === 'number').sort((a, b) => a - b);
  const medVel = vels.length ? vels[Math.floor(vels.length / 2)] : NaN;
  const dt = (last.t - first.t) / 1000;
  const hipRate = dt > 0 && first.s && last.s ? (last.s.hipX - first.s.hipX) / dt : NaN;
  const anyNaN = samples.some((x) => hasNaN(x.s) || hasNaN(x.i));
  const anyFallen = samples.some((x) => x.s && x.s.fallen);
  return { last, medVel, hipRate, anyNaN, anyFallen, firstHip: first.s && first.s.hipX, lastHip: last.s && last.s.hipX };
}

function desc(m) {
  return `game.mode=${m.last.s && m.last.s.mode} input.mode=${m.last.i && m.last.i.mode} x=${f(m.last.i && m.last.i.x)} ` +
    `velX(median)=${f(m.medVel)} hipX rate=${f(m.hipRate)} px/s hipX ${f(m.firstHip)}->${f(m.lastHip)} fallen=${m.anyFallen}`;
}

async function openPage(browser, gamepad, errors) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console.error: ' + m.text()); });
  await page.addInitScript(fakeTx12, { gamepad });
  await page.goto(URL);
  await page.waitForTimeout(1200);
  return { ctx, page };
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  let nanSeen = false;
  try {
    // ---------- Gamepad page ----------
    const errors = [];
    const { page } = await openPage(browser, true, errors);
    const exists = await page.evaluate(() => ({
      stick: !!(window.StickInput && typeof window.StickInput.read === 'function'),
      game: !!(window.__game && typeof window.__game.state === 'function'),
    }));
    check('1. page loads, no errors, StickInput & __game exist',
      exists.stick && exists.game && errors.length === 0,
      `StickInput=${exists.stick} __game=${exists.game} errors=${JSON.stringify(errors)}`);
    if (!exists.stick || !exists.game) throw new Error('globals missing; cannot continue');

    // 2. centred
    const idle = await hold(page, 0, 2000);
    nanSeen = nanSeen || idle.anyNaN;
    await page.screenshot({ path: path.join(SHOTS, 'idle.png') });
    check('2. stick centred -> idle, |velX|<20, not fallen',
      idle.last.s.mode === 'idle' && idle.last.i.mode === 'idle' && Math.abs(idle.medVel) < 20 && !idle.last.s.fallen,
      desc(idle) + ` connected=${idle.last.i.connected} source=${idle.last.i.source} axis=${idle.last.i.axis}`);
    const idleInput = idle.last.i;

    // 3. half right
    const walkR = await hold(page, 0.5, 2000);
    nanSeen = nanSeen || walkR.anyNaN;
    await page.screenshot({ path: path.join(SHOTS, 'walk.png') });
    check('3. axis0=+0.5 -> walk right',
      walkR.last.s.mode === 'walk' && walkR.last.i.mode === 'walk' && Math.abs(walkR.last.i.x - 0.5) < 0.1 &&
        walkR.medVel > 30 && walkR.lastHip > walkR.firstHip && !walkR.anyFallen,
      desc(walkR));

    // 4. full right
    const runR = await hold(page, 1.0, 2000);
    nanSeen = nanSeen || runR.anyNaN;
    await page.screenshot({ path: path.join(SHOTS, 'run.png') });
    check('4. axis0=+1.0 -> run, velX >= 1.8x walk',
      runR.last.s.mode === 'run' && runR.last.i.mode === 'run' && runR.medVel >= 1.8 * walkR.medVel,
      desc(runR) + ` ratio=${f(runR.medVel / walkR.medVel)}`);

    // 11. Trip behaviour: stopping dead from a full run makes him trip (intended per page text).
    // Check the trip is sane: no fling faster than run speed, and he gets up again.
    await page.evaluate(() => window.__setAxis(0, 0));
    const trip = await settle(page, 8000);
    check('11a. hard stop from run: body not flung faster than max run speed (|velX| <= 1.3x run)',
      trip.maxAbsVel <= 1.3 * Math.abs(runR.medVel),
      `max|velX| during stop=${f(trip.maxAbsVel)} (run=${f(runR.medVel)}) min/max velX=${f(trip.minVel)}/${f(trip.maxVel)} tripped=${trip.everFallen}`);
    check('11b. hard stop from run: gets back up and stands still within 8 s',
      trip.settled, `settled after ${trip.ms} ms, final state=${JSON.stringify(trip.last)}`);

    // 5. half left
    const walkL = await hold(page, -0.5, 2000);
    nanSeen = nanSeen || walkL.anyNaN;
    await page.screenshot({ path: path.join(SHOTS, 'walk_left.png') });
    check('5. axis0=-0.5 -> walk left, velX < -30',
      walkL.last.s.mode === 'walk' && walkL.last.i.mode === 'walk' && walkL.medVel < -30 && !walkL.anyFallen,
      desc(walkL));

    // reset to standing before run-left (avoid measuring a trip)
    await page.evaluate(() => window.__setAxis(0, 0));
    await settle(page, 8000);
    // 6. full left
    const runL = await hold(page, -1.0, 2000);
    nanSeen = nanSeen || runL.anyNaN;
    await page.screenshot({ path: path.join(SHOTS, 'run_left.png') });
    check('6. axis0=-1.0 -> run left, faster than walk left',
      runL.last.s.mode === 'run' && runL.last.i.mode === 'run' && runL.medVel < walkL.medVel && Math.abs(runL.medVel) >= 1.8 * Math.abs(walkL.medVel),
      desc(runL) + ` ratio=${f(runL.medVel / walkL.medVel)}`);

    await page.evaluate(() => window.__setAxis(0, 0));
    await settle(page, 8000);
    // 7. small deflection
    const small = await hold(page, 0.05, 2000);
    nanSeen = nanSeen || small.anyNaN;
    check('7. axis0=0.05 -> idle',
      small.last.s.mode === 'idle' && small.last.i.mode === 'idle' && Math.abs(small.medVel) < 20,
      desc(small));

    // 8. throttle at -1 never moves him on its own
    const thr = await hold(page, 0, 1500);
    check('8. throttle axis2=-1 does not cause movement (axis in use is 0)',
      idleInput.axis === 0 && Math.abs(idleInput.x) < 0.05 && thr.last.i.mode === 'idle' && Math.abs(thr.medVel) < 20,
      `axis=${idleInput.axis} x(at idle)=${f(idleInput.x)} ` + desc(thr));

    const errsAfter = errors.slice();

    // ---------- Keyboard page ----------
    const kErrors = [];
    const { page: kp } = await openPage(browser, false, kErrors);
    await kp.mouse.click(5, 5).catch(() => {});
    await kp.evaluate(() => { try { document.body.focus(); } catch (e) {} });
    const kIdle = await summarize([await snapshot(kp)]);
    await kp.keyboard.down('ArrowRight');
    const kWalk = await (async () => {
      const t0 = Date.now(); const s = [];
      while (Date.now() - t0 < 1800) { await sleep(100); if (Date.now() - t0 > 900) s.push(await snapshot(kp)); }
      return summarize(s);
    })();
    await kp.keyboard.down('Shift');
    const kRun = await (async () => {
      const t0 = Date.now(); const s = [];
      while (Date.now() - t0 < 1800) { await sleep(100); if (Date.now() - t0 > 900) s.push(await snapshot(kp)); }
      return summarize(s);
    })();
    await kp.keyboard.up('Shift');
    await kp.keyboard.up('ArrowRight');
    nanSeen = nanSeen || kWalk.anyNaN || kRun.anyNaN;
    check('9a. keyboard: ArrowRight -> walk right',
      kWalk.last.i.source === 'keyboard' && kWalk.last.s.mode === 'walk' && kWalk.last.i.x > 0 && kWalk.medVel > 30,
      `source=${kWalk.last.i.source} id=${kWalk.last.i.id} ` + desc(kWalk) + ` (before key: source=${kIdle.last.i && kIdle.last.i.source})`);
    check('9b. keyboard: Shift+ArrowRight -> run',
      kRun.last.s.mode === 'run' && kRun.last.i.x > 0.9 && kRun.medVel > kWalk.medVel,
      desc(kRun) + ` ratio=${f(kRun.medVel / kWalk.medVel)}`);
    check('9c. keyboard page: no page/console errors', kErrors.length === 0, JSON.stringify(kErrors));

    check('10. no NaN/Infinity in state or input at any sample', !nanSeen);
    check('1b. no page/console errors during whole gamepad run', errsAfter.length === 0, JSON.stringify(errsAfter));
  } catch (e) {
    check('test harness', false, e && e.stack ? e.stack : String(e));
  } finally {
    await browser.close();
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed. Screenshots in ${SHOTS}`);
  process.exit(failed ? 1 : 0);
})();
