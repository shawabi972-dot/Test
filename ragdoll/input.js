/* input.js — RadioMaster TX12 stick input for the ragdoll walker (CONTRACT.md v2 walk + v3 jump + v4 fight).
 * Plain script, no libraries. Defines window.StickInput.
 *
 * Four stick roles, each on a pickable axis:
 *   Move   (default axis 0, right stick X, self-centring)  -> move.x (walk: travel speed; fight: punch back/forward)
 *   Aim    (default axis 1, right stick Y, self-centring)  -> fight.aim.y (punch path: down = uppercut, up = haymaker)
 *   Lean   (default axis 3, left stick X,  self-centring)  -> com.x, centre of mass left/right
 *   Height (default axis 2, throttle,      no spring)      -> com.y, crouch (-1) .. normal (0) .. tall (+1)
 * Fight mode: a switch the player picks in the calibration panel (an axis or a button), or the F key.
 */
(function () {
  'use strict';

  var DEADZONE = 0.08;       // move deadzone (remapped so output is continuous)
  var COM_DEADZONE = 0.05;   // lean deadzone (remapped the same way)
  var AIM_DEADZONE = 0.05;   // right stick in fight mode (fight.aim), remapped the same way
  var HEIGHT_SNAP = 0.03;    // |height| below this snaps to exactly 0
  var RUN_AT = 0.6;          // |move.x| at or above this => mode "run" (label only)
  var SMOOTH_MS = 40;        // light smoothing on the self-centring axes
  var STORE_KEY = 'ragdoll-stick-v2';
  var OLD_KEY = 'ragdoll-stick-v1';
  var DETECT_MS = 2000;
  var PREFERRED = /radiomaster|tx12|opentx|edgetx|1209/i;
  var ROLES = ['move', 'aimY', 'lean', 'height'];
  var ROLE_NAME = { move: 'Move', aimY: 'Punch aim', lean: 'Lean', height: 'Height' };
  var DEFAULTS = { move: 0, aimY: 1, lean: 3, height: 2 };

  var settings = {
    padId: '',                  // '' = auto (the controller you last moved), else a gamepad id
    calibrated: false,          // true once the calibration panel has been completed
    move: { axis: DEFAULTS.move, invert: false, centre: 0, min: -1, max: 1 },
    aimY: { axis: DEFAULTS.aimY, invert: false, centre: 0, min: -1, max: 1 },
    lean: { axis: DEFAULTS.lean, invert: false, centre: 0, min: -1, max: 1 },
    height: { axis: DEFAULTS.height, invert: false, min: -1, max: 1 },
    fight: noFight()            // the fight-mode switch: { kind: 'axis'|'button'|null, index, onValue, offValue }
  };
  function noFight() { return { kind: null, index: -1, onValue: 0, offValue: 0 }; }
  var calOpen = false;
  // Jump flick on the left stick's up/down: pull down (load), then snap up fast.
  var JUMP_LOAD_Y = -0.45;      // y at or below this "loads" a jump
  var JUMP_RISE = 0.6;          // must rise at least this much from the lowest point...
  var JUMP_TOP_Y = -0.15;       // ...to at least this height...
  var JUMP_WINDOW_MS = 150;     // ...within this long after leaving the bottom (a flick, not standing up)
  var JUMP_SETTLE_MS = 60;      // after crossing, keep watching this long for the top of the flick
  var JUMP_COOLDOWN_MS = 350;
  var JUMP_NEUTRAL_EPS = 0.15;  // after a jump the throttle reads as neutral until it moves this far
  var jg = { state: 'idle', minY: 0, lowT: 0, crossT: 0, peakY: 0, holdUntil: 0, count: 0, power: 0,
             lastT: -1e9, kbQueued: 0, holdY: null, side: 0, sideT: -1e9, pushT: [-1e9, -1e9] };
  // Up from the middle (v5 parkour: climb): the left stick resting in the middle, then pushed up.
  var UP_MID = 0.3;             // |y| <= this = the middle
  var UP_REST_MS = 80;          // ...rested there at least this long
  var UP_Y = 0.6;               // reaching y >= this...
  var UP_WINDOW_MS = 350;       // ...within this long after leaving the middle
  var UP_NOT_FLICK_MS = 500;    // and no jump load (y <= JUMP_LOAD_Y) this recently: that is a jump flick, not a climb
  var ug = { midSince: -1e9, midLast: -1e9, inMid: false, lowT: -1e9, armed: true, count: 0, lastT: -1e9 };
  // A jump with a sideways push (v5 parkour: vault over): the lean pushed this far, this close around the flick
  var SIDE_X = 0.5, SIDE_BEFORE_MS = 150, SIDE_AFTER_MS = 350;
  var kbFight = false;          // fight mode wanted from the F key (used when no switch is set or no radio is seen)
  var fightActive = false;      // fight.on from the last read()
  var calFightOn = false;       // fight.on frozen while the calibration panel is open
  var blocked = false;          // navigator.getGamepads threw (sandboxed iframe etc.)
  var keys = { left: false, right: false, shift: false, up: false, down: false, leanL: false, leanR: false };
  var smoothers = { move: { value: 0, t: 0, key: '' }, lean: { value: 0, t: 0, key: '' } };
  var detect = null;            // { role, start, first[], min[], max[] }
  var settle = null;            // { role, axis, start, last, stableSince }
  var lastPad = null;
  var activity = {};            // pad index -> { snap: string, at: ms } for "the one you're moving"
  var padList = [];             // connected pads seen on the last findPad()
  var ui = null;
  var note = '';                // transient message shown under the status line
  var noteUntil = 0;

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function now() { return (window.performance && performance.now) ? performance.now() : Date.now(); }
  function noNegZero(v) { return v === 0 ? 0 : v; }
  function validAxis(a) { return typeof a === 'number' && isFinite(a) && a >= 0 && a < 64; }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  // ---------- persistence ----------
  function applyRole(role, s) {
    if (!s || typeof s !== 'object') return;
    var r = settings[role];
    if (validAxis(s.axis)) r.axis = Math.floor(s.axis);
    if (typeof s.invert === 'boolean') r.invert = s.invert;
    if (role !== 'height' && typeof s.centre === 'number' && isFinite(s.centre)) r.centre = clamp(s.centre, -0.5, 0.5);
    if (typeof s.min === 'number' && typeof s.max === 'number' && isFinite(s.min) && isFinite(s.max) &&
        s.min >= -1.5 && s.max <= 1.5 && s.max - s.min >= 0.3) { r.min = s.min; r.max = s.max; }
  }
  // Fight switch from storage: an axis with two clearly different positions, or a button and the state that means FIGHT.
  function parseFight(f) {
    if (!f || typeof f !== 'object') return noFight();
    if (f.kind === 'axis' && validAxis(f.index) && isNum(f.onValue) && isNum(f.offValue) &&
        Math.abs(f.onValue) <= 1.5 && Math.abs(f.offValue) <= 1.5 && Math.abs(f.onValue - f.offValue) >= 0.2) {
      return { kind: 'axis', index: Math.floor(f.index), onValue: f.onValue, offValue: f.offValue };
    }
    if (f.kind === 'button' && isNum(f.index) && f.index >= 0 && f.index < 128) {
      var on = typeof f.onValue === 'boolean' ? f.onValue : true;
      return { kind: 'button', index: Math.floor(f.index), onValue: on, offValue: !on };
    }
    return noFight();
  }
  function resetRange(role) { settings[role].min = -1; settings[role].max = 1; }
  function load() {
    var raw = null;
    try { raw = window.localStorage.getItem(STORE_KEY); } catch (e) { return; }
    try {
      if (raw) {
        var s = JSON.parse(raw);
        if (s && typeof s === 'object') {
          ROLES.forEach(function (r) { applyRole(r, s[r]); });
          settings.fight = parseFight(s.fight);
          if (typeof s.padId === 'string') settings.padId = s.padId.slice(0, 200);
          if (s.calibrated === true) settings.calibrated = true;
        }
        return;
      }
      // One-time migration: v1 only knew one stick, which is today's Move role.
      var old = window.localStorage.getItem(OLD_KEY);
      if (!old) return;
      var o = JSON.parse(old);
      if (o && typeof o === 'object') { applyRole('move', o); save(); }
    } catch (e) { /* storage unavailable or corrupt: keep defaults */ }
  }
  function save() {
    try {
      var f = settings.fight;
      window.localStorage.setItem(STORE_KEY, JSON.stringify({
        v: 2,
        padId: settings.padId,
        calibrated: settings.calibrated,
        move: roleOut('move'), aimY: roleOut('aimY'), lean: roleOut('lean'), height: roleOut('height'),
        fight: { kind: f.kind, index: f.index, onValue: f.onValue, offValue: f.offValue }
      }));
    } catch (e) { /* ignore */ }
  }

  function roleOut(role) {
    var r = settings[role], o = { axis: r.axis, invert: r.invert, min: r.min, max: r.max };
    if (role !== 'height') o.centre = r.centre;
    return o;
  }

  // ---------- gamepad access ----------
  function findPad() {
    var pads;
    try {
      if (!navigator.getGamepads) { blocked = false; return null; }
      pads = navigator.getGamepads();
      blocked = false;
    } catch (e) {
      blocked = true;     // e.g. SecurityError inside a sandboxed iframe
      return null;
    }
    if (!pads) { padList = []; return null; }
    var list = [], t = now();
    for (var i = 0; i < pads.length; i++) {
      var p = pads[i];
      if (!p || p.connected === false) continue;
      list.push(p);
      noteActivity(p, t);
    }
    padList = list;
    if (!list.length) return null;
    // 1. The controller the player chose in the panel, if it is connected.
    if (settings.padId) {
      for (var j = 0; j < list.length; j++) if (list[j].id === settings.padId) return list[j];
    }
    // 2. Auto: whichever controller was moved most recently (so a phantom or idle device
    //    listed first can't hide the one in your hands).
    var best = null, bestAt = -1;
    for (var k = 0; k < list.length; k++) {
      var a = activity[list[k].index];
      if (a && a.at > bestAt) { best = list[k]; bestAt = a.at; }
    }
    if (best) return best;
    // 3. Nothing moved yet: a RadioMaster if present, else the first one.
    for (var m = 0; m < list.length; m++) if (PREFERRED.test(list[m].id || '')) return list[m];
    return list[0];
  }

  // Remember when each pad last changed (stick moved > 0.15 or a button changed).
  function noteActivity(p, t) {
    var axes = p.axes || [], btns = p.buttons || [];
    var a = activity[p.index];
    var snapA = [], snapB = '';
    for (var i = 0; i < axes.length; i++) snapA.push(Number(axes[i]) || 0);
    for (var j = 0; j < btns.length; j++) snapB += (btns[j] && btns[j].pressed) ? '1' : '0';
    if (!a || a.id !== p.id) { activity[p.index] = { id: p.id, axes: snapA, btns: snapB, at: -1 }; return; }
    var moved = a.btns !== snapB;
    for (var k = 0; !moved && k < snapA.length; k++) if (Math.abs(snapA[k] - (a.axes[k] || 0)) > 0.15) moved = true;
    if (moved) { a.axes = snapA; a.btns = snapB; a.at = t; }
  }

  function axisValue(pad, i) {
    if (!pad || !pad.axes || i < 0 || i >= pad.axes.length) return 0;
    var v = Number(pad.axes[i]);
    return isFinite(v) ? v : 0;
  }
  function buttonPressed(pad, i) {
    var b = pad && pad.buttons && i >= 0 ? pad.buttons[i] : null;
    if (b == null) return false;
    if (typeof b === 'object') return !!b.pressed || (typeof b.value === 'number' && b.value > 0.5);
    return Number(b) > 0.5;
  }

  // Is the fight switch in its FIGHT position? (CONTRACT v4: axis within min(0.35, half the gap) of onValue;
  // button: pressed === onValue.) A switch this controller doesn't have reads as WALK.
  function switchOn(pad, f) {
    if (!pad || !f) return false;
    if (f.kind === 'axis') {
      if (!pad.axes || f.index >= pad.axes.length) return false;
      var thr = Math.min(0.35, Math.abs(f.onValue - f.offValue) / 2);
      return Math.abs(axisValue(pad, f.index) - f.onValue) < thr;
    }
    if (f.kind === 'button') {
      if (!pad.buttons || f.index >= pad.buttons.length) return false;
      return buttonPressed(pad, f.index) === f.onValue;
    }
    return false;
  }
  function switchIsSet(f) { f = f || settings.fight; return f.kind === 'axis' || f.kind === 'button'; }
  function switchName(f) { return (f.kind === 'axis' ? 'axis ' : 'button ') + f.index; }
  function fightWanted() { return switchIsSet() && lastPad ? switchOn(lastPad, settings.fight) : kbFight; }

  // Axis actually read for a role (Move falls back to axis 0 like v1 if the saved axis is missing).
  function roleAxis(pad, role) {
    var ax = settings[role].axis;
    if (role === 'move' && pad && pad.axes && pad.axes.length && ax >= pad.axes.length) ax = 0;
    return ax;
  }

  // Centre-calibrate and rescale with the measured range so each side reaches exactly +-1.
  function calibrate(raw, r) {
    var c = r.centre || 0, lo = r.min, hi = r.max, v;
    if (!(hi - c > 0.05)) hi = 1;
    if (!(c - lo > 0.05)) lo = -1;
    v = raw >= c ? (raw - c) / (hi - c) : (raw - c) / (c - lo);
    v = clamp(v, -1, 1);
    return r.invert ? -v : v;
  }
  // Throttle (no spring): measured bottom -> -1, measured top -> +1, middle -> 0.
  function heightValue(raw, r) {
    var lo = r.min, hi = r.max, v;
    v = (hi - lo > 0.3) ? 2 * (raw - lo) / (hi - lo) - 1 : raw;
    v = clamp(v, -1, 1);
    if (r.invert) v = -v;
    return Math.abs(v) < HEIGHT_SNAP ? 0 : v;
  }

  // Continuous deadzone: 0 inside, then ramps from 0 at the edge to 1 at full throw.
  function remap(v, dz) {
    var a = Math.abs(v);
    if (a <= dz) return 0;
    return clamp((v < 0 ? -1 : 1) * (a - dz) / (1 - dz), -1, 1);
  }

  function modeOf(x) {
    var a = Math.abs(x);
    if (a === 0) return 'idle';
    return a < RUN_AT ? 'walk' : 'run';
  }

  function smoothed(role, target, key) {
    var s = smoothers[role];
    var t = now();
    var dt = t - s.t;
    if (key !== s.key || !(dt >= 0) || dt > 250) {
      s.value = target;                   // snap on source/axis change or long gap
    } else if (dt > 0) {
      var a = 1 - Math.exp(-dt / SMOOTH_MS);
      s.value += (target - s.value) * a;
      if (Math.abs(target - s.value) < 0.002) s.value = target;
    }
    s.t = t;
    s.key = key;
    return s.value;
  }
  function resetSmooth(role, v, key) { var s = smoothers[role]; s.value = v; s.t = now(); s.key = key; }

  // ---------- keyboard ----------
  function kbMove() {
    if (keys.left === keys.right) return 0;
    var mag = keys.shift ? 1 : 0.5;
    return keys.left ? -mag : mag;
  }
  function kbLean() { var m = keys.shift ? 1 : 0.6; return keys.leanL === keys.leanR ? 0 : (keys.leanL ? -m : m); }
  function kbHeight() { return keys.up === keys.down ? 0 : (keys.up ? 1 : -1); }
  function moveHeld() { return keys.left || keys.right; }
  function leanHeld() { return keys.leanL || keys.leanR; }
  function heightHeld() { return keys.up || keys.down; }

  function isFormTarget(t) {
    if (!t || !t.tagName) return false;
    var tag = t.tagName.toUpperCase();
    return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON' || !!t.isContentEditable;
  }
  function letter(c, k, L) { return c === 'Key' + L || (!c && (k === L || k === L.toLowerCase())); }
  function onKey(e, down) {
    // Presses from form controls are ignored; releases are always honoured so a key never sticks.
    if (down && isFormTarget(e.target)) return;
    if (down && (e.ctrlKey || e.metaKey || e.altKey)) return;
    var c = e.code || '', k = e.key || '';
    var handled = true;
    if (c === 'ArrowLeft' || k === 'ArrowLeft') keys.left = down;
    else if (c === 'ArrowRight' || k === 'ArrowRight') keys.right = down;
    else if (letter(c, k, 'W')) keys.up = down;
    else if (letter(c, k, 'S')) keys.down = down;
    else if (letter(c, k, 'A')) keys.leanL = down;
    else if (letter(c, k, 'D')) keys.leanR = down;
    else if (c === 'Space' || k === ' ') { if (down && !e.repeat) jg.kbQueued = e.shiftKey ? 1 : 0.75; }
    else if (letter(c, k, 'F')) { if (down && !e.repeat) toggleFightKey(); }
    else if (letter(c, k, 'J')) { if (down && !e.repeat) queuePunch('straight', !!e.shiftKey); }
    else if (letter(c, k, 'K')) { if (down && !e.repeat) queuePunch('uppercut', !!e.shiftKey); }
    else if (letter(c, k, 'L')) { if (down && !e.repeat) queuePunch('haymaker', !!e.shiftKey); }
    else if (k === 'Shift') { keys.shift = down; handled = false; }
    else handled = false;
    if (typeof e.shiftKey === 'boolean' && k !== 'Shift') keys.shift = e.shiftKey;
    if (handled && down && (k === 'ArrowLeft' || k === 'ArrowRight' || c === 'Space' || k === ' ') && e.preventDefault) e.preventDefault();
  }
  function clearKeys() {
    keys.left = keys.right = keys.shift = keys.up = keys.down = keys.leanL = keys.leanR = false;
  }
  // F: fight mode on/off, but only while the keyboard is in charge of it (no switch set, or no radio seen).
  function toggleFightKey() {
    if (calOpen) return;
    if (switchIsSet() && lastPad) { flash('Use your fight switch (' + switchName(settings.fight) + ') to change mode.'); return; }
    kbFight = !kbFight;
    flash(kbFight ? 'Fight mode (F). J/K/L punch; F again to walk.' : 'Walk mode (F).');
  }
  function queuePunch(type, full) {
    if (calOpen) return;
    if (!fightWanted()) {
      flash('Punches work in fight mode: ' + (switchIsSet() && lastPad ? 'flip your fight switch.' : 'press F first.'));
      return;
    }
    pg.kbQueued = { type: type, power: full ? 1 : 0.7 };
  }

  // ---------- public read ----------
  function read() {
    var pad = findPad();
    lastPad = pad;
    var anyKey = moveHeld() || leanHeld() || heightHeld();
    var out = {
      connected: false, source: 'none', id: '',
      move: { axis: -1, raw: 0, x: 0 },
      com: { axisX: -1, axisY: -1, x: 0, y: 0 }
    };

    if (!pad && !blocked) {
      // No radio: keyboard drives everything; released keys mean 0 (including height).
      out.connected = true; out.source = 'keyboard'; out.id = 'Keyboard';
    } else if (!pad && anyKey) {
      out.connected = true; out.source = 'keyboard'; out.id = 'Keyboard';
    } else if (pad) {
      out.connected = true;
      out.source = anyKey ? 'keyboard' : 'gamepad';
      out.id = anyKey ? 'Keyboard' : String(pad.id || 'Gamepad');
    }

    if (pad && !moveHeld()) {
      var mAx = roleAxis(pad, 'move'), m = settings.move;
      var mRaw = axisValue(pad, mAx);
      var mv = smoothed('move', calibrate(mRaw, m), 'pad:' + pad.index + ':' + mAx + ':' + m.invert);
      out.move.axis = mAx; out.move.raw = mRaw; out.move.x = remap(mv, DEADZONE);
    } else if (out.source === 'keyboard') {
      var kx = kbMove();
      resetSmooth('move', kx, 'kb');
      out.move.raw = kx; out.move.x = kx;
    } else {
      resetSmooth('move', 0, 'none');
    }

    if (pad && !leanHeld()) {
      var lAx = roleAxis(pad, 'lean'), l = settings.lean;
      var lv = smoothed('lean', calibrate(axisValue(pad, lAx), l), 'pad:' + pad.index + ':' + lAx + ':' + l.invert);
      out.com.axisX = lAx; out.com.x = remap(lv, COM_DEADZONE);
    } else if (out.source === 'keyboard') {
      var kl = kbLean();
      resetSmooth('lean', kl, 'kb');
      out.com.x = kl;
    } else {
      resetSmooth('lean', 0, 'none');
    }

    if (pad && !heightHeld()) {
      // Throttle has no spring: no smoothing back toward 0, no deadzone beyond a tiny snap.
      var hAx = roleAxis(pad, 'height');
      var hv = heightValue(axisValue(pad, hAx), settings.height);
      out.com.axisY = hAx; out.com.y = hv;
    } else if (out.source === 'keyboard') {
      out.com.y = kbHeight();
    }

    if (calOpen) { out.move.x = 0; out.com.x = 0; out.com.y = 0; jg.kbQueued = 0; }

    // ---- fight mode (v4): the switch (or F), the right stick as a punch pad ----
    var tNow = now();
    var swSet = switchIsSet();
    var fightOn, fsrc;
    if (swSet && pad) { fightOn = switchOn(pad, settings.fight); fsrc = 'switch'; }
    else { fightOn = kbFight; fsrc = kbFight ? 'keyboard' : 'none'; }
    if (calOpen) fightOn = calFightOn;          // no mode changes behind the calibration panel
    fightActive = fightOn;
    var aimX = 0, aimY = 0;
    if (pad && !calOpen) {
      // Unsmoothed on purpose: a punch flick lasts ~100 ms and every millisecond counts.
      aimX = remap(calibrate(axisValue(pad, roleAxis(pad, 'move')), settings.move), AIM_DEADZONE);
      aimY = remap(calibrate(axisValue(pad, roleAxis(pad, 'aimY')), settings.aimY), AIM_DEADZONE);
    }
    var punching = fightOn && !calOpen;
    var xr = aimX * pg.facing;
    punchStep(xr, aimY, tNow, punching);
    out.fight = {
      on: fightOn, source: fsrc, switchSet: swSet,
      aim: { x: noNegZero(aimX), y: noNegZero(aimY) },
      charge: punching ? Math.max(chargeOf(xr, aimY), heldLoad()) : 0,
      preview: punching ? punchPreview() : null,
      punch: { count: pg.count, type: pg.type, power: pg.power, windup: pg.windup, ms: pg.ms,
               ago: pg.count ? Math.round(tNow - pg.lastT) : -1, speed: pg.speed, ext: pg.ext },
      trail: trailStep(tNow, punching, aimX, aimY)
    };

    out.jump = jumpStep(clamp(out.com.y, -1, 1), fightOn, clamp(out.com.x, -1, 1));
    out.up = upStep(clamp(out.com.y, -1, 1), fightOn || calOpen);
    // The throttle has no spring and stays up after a flick: read that as normal stance until it moves again.
    var tn = now();
    if (jg.holdUntil && tn < jg.holdUntil) { jg.holdY = out.com.y; out.com.y = 0; }   // flick still settling
    else if (jg.holdUntil) {
      if (jg.holdY === null || Math.abs(out.com.y - jg.holdY) > JUMP_NEUTRAL_EPS || (out.source === 'keyboard' && heightHeld())) {
        jg.holdY = null; jg.holdUntil = 0;
      } else out.com.y = 0;
    }
    out.move.x = noNegZero(clamp(out.move.x, -1, 1));
    out.com.x = noNegZero(clamp(out.com.x, -1, 1));
    out.com.y = noNegZero(clamp(out.com.y, -1, 1));
    // Back-compat fields mirroring move.
    out.axis = out.move.axis;
    out.x = out.move.x;
    out.speed = Math.abs(out.move.x);
    out.mode = modeOf(out.move.x);
    return out;
  }

  // ---------- jump gesture ----------
  // Time-based and idempotent, so it is safe however often read() is called.
  // idle -> loaded (stick at/below LOAD_Y) -> rising (crossed TOP_Y fast enough) -> fire at the top of the flick.
  // In fight mode the same flick is a duck/bob: nothing fires and the detector stays idle.
  function jumpStep(y, suppress, x) {
    var t = now();
    // the lean pushed sideways: remembered for a jump fired just after, or taken as the last jump's side
    if (x >= SIDE_X) jg.pushT[1] = t;
    if (x <= -SIDE_X) jg.pushT[0] = t;
    if (jg.count && jg.side === 0 && t - jg.lastT <= SIDE_AFTER_MS && Math.abs(x || 0) >= SIDE_X) { jg.side = x > 0 ? 1 : -1; jg.sideT = t; }
    if (suppress) { jg.kbQueued = 0; jg.state = 'idle'; }
    else {
      if (jg.kbQueued) { fireJump(t, jg.kbQueued); jg.kbQueued = 0; }
      if (jg.state === 'rising') {
        if (y > jg.peakY) jg.peakY = y;
        // Fire once the stick stops climbing, or shortly after crossing, using the highest point reached.
        // Time-based only: read() can run several times per frame, so "same value as last call" means nothing.
        if (t - jg.crossT >= JUMP_SETTLE_MS || y < jg.peakY - 0.05) {
          var depth = clamp((-jg.minY - 0.45) / 0.5, 0, 1);               // -0.95 or lower = full depth
          var snap = clamp(1 - (jg.riseMs - 80) / 70, 0, 1);              // <= 80 ms = full snap, 150 ms = none
          var top = clamp((jg.peakY - JUMP_TOP_Y) / (0.85 - JUMP_TOP_Y), 0, 1); // +0.85 or higher = full
          fireJump(t, clamp(0.3 + 0.7 * (0.45 * depth + 0.35 * snap + 0.2 * top), 0.3, 1));
          jg.holdUntil = t + 250;                                          // read as neutral until moved
          jg.state = 'idle';
        }
      } else if (y <= JUMP_LOAD_Y) {
        if (jg.state !== 'loaded' || y <= jg.minY) jg.minY = y;
        jg.state = 'loaded';
        if (y <= jg.minY + 0.05) jg.lowT = t;                              // last moment at the bottom
      } else if (jg.state === 'loaded') {
        var dt = t - jg.lowT;
        if (dt > JUMP_WINDOW_MS) jg.state = 'idle';                        // stood up at a normal pace: no jump
        else if (y >= JUMP_TOP_Y && y - jg.minY >= JUMP_RISE) {
          jg.state = 'rising'; jg.crossT = t; jg.riseMs = dt; jg.peakY = y;
        }
      }
    }
    var load = y < -0.2 ? clamp((-y - 0.2) / 0.8, 0, 1) : 0;
    return { count: jg.count, power: jg.power, load: load, ago: jg.count ? t - jg.lastT : -1,
             side: jg.side, sideAgo: jg.side ? t - jg.sideT : -1 };
  }
  function fireJump(t, power) {
    if (t - jg.lastT < JUMP_COOLDOWN_MS) return;
    jg.count++; jg.power = power; jg.lastT = t;
    // a sideways push just before the flick counts for this jump (the latest one, if both)
    var r = jg.pushT[1], l = jg.pushT[0], recent = Math.max(r, l);
    if (t - recent <= SIDE_BEFORE_MS) { jg.side = r >= l ? 1 : -1; jg.sideT = t; }
    else { jg.side = 0; jg.sideT = -1e9; }
  }

  // ---------- up from the middle (parkour: climb) ----------
  // Time-based and idempotent like the jump: the left stick rests in the middle, then is pushed up quickly, and it
  // isn't the end of a jump flick. One count per push; it re-arms once the stick drops back below UP_Y - 0.15.
  function upStep(y, suppress) {
    var t = now();
    if (y <= JUMP_LOAD_Y) ug.lowT = t;
    if (Math.abs(y) <= UP_MID) {
      if (!ug.inMid) { ug.inMid = true; ug.midSince = t; }
      ug.midLast = t;
    } else ug.inMid = false;
    if (y < UP_Y - 0.15) ug.armed = true;
    if (!suppress && ug.armed && y >= UP_Y && t - ug.midLast <= UP_WINDOW_MS &&
        ug.midLast - ug.midSince >= UP_REST_MS && t - ug.lowT > UP_NOT_FLICK_MS) {
      ug.count++; ug.lastT = t; ug.armed = false;
    } else if (y >= UP_Y) ug.armed = false;   // got up some other way (slowly, or out of a flick): wait for the next one
    return { count: ug.count, ago: ug.count ? t - ug.lastT : -1 };
  }

  // ---------- punch gesture (right stick, fight mode) ----------
  // xr = aim.x * facing (forward +, back -), y = aim.y (up +). BACK zone xr <= -0.5, FORWARD zone xr >= 0.5.
  //   chamber in BACK -> throw starts when it leaves BACK -> fires when it reaches FORWARD, if the middle
  //   (BACK edge to FORWARD edge) took <= P_TRANSIT_MAX_MS; type from the path in between (dip = uppercut,
  //   rise = haymaker, bigger one wins, else straight). Jab: centre -> FORWARD fast (no wind-up).
  //   After any punch (or a drift into FORWARD) the stick must come back to xr < 0.3 to re-arm.
  // Time-based and idempotent: every crossing time is interpolated between the previous observation and
  // this one, so calling read() several times per frame changes nothing.
  var P_BACK = -0.5, P_FWD = 0.5, P_REARM = 0.3, P_DIP = -0.45, P_RISE = 0.45;
  var P_TRANSIT_MAX_MS = 200;   // BACK edge -> FORWARD edge slower than this = a drift, not a punch
  var P_TRANSIT_FULL_MS = 90;   // ...this fast or faster = full speed
  var P_JAB_FROM = 0.15;        // a jab starts when the stick leaves the centre (xr <= 0.15)...
  var P_JAB_MS = 75;            // ...and must reach FORWARD within this long (a centre->full flick of up to ~350 ms; slower ones fire weaker)
  var P_SNAP_MS = 60;           // a slow swing from the back still fires if it snaps from the centre to FORWARD this fast
  var P_SETTLE_MS = 45;         // after reaching FORWARD, wait at most this long for the full extension
  var P_GAP_MS = 200;           // no reads for this long (tab hidden): forget the gesture
  var P_TRAIL_MS = 600;
  // Throw speed is timed from the moment the fist leaves the wind-up (the deepest back point, or a held
  // bottom/top corner for an uppercut/haymaker) to the FORWARD edge, scaled to a full back-to-forward
  // distance, so arcs and straights, deep and shallow wind-ups are judged alike.
  var P_THROW_FULL_MS = 110;    // normalised time this fast or faster = full speed
  var P_THROW_MAX_MS = 380;     // slower than this = a drift, not a punch (lazy throws under it fire weak)
  var P_HOLD_MS = 80;           // the stick must rest in a corner this long for it to count as a held load
  var P_LINGER_MS = 700;        // stuck in the middle this long (not in a corner): forget the throw
  var P_CORNER_Y = 0.6, P_CORNER_X = 0.25; // holding the bottom/top here = a loaded uppercut/haymaker
  var pg = {
    state: 'idle', facing: 1, prev: null,
    restT: -1e9,                                        // armed: last moment at the centre
    minX: 0, depth: 0,                                  // chambered in BACK
    leaveT: 0, last: null, minY: 0, maxY: 0, jabT: -1e9, // throw in flight
    goT: 0, cornerT: -1e9, cornerX: 0,                   // left the wind-up / last moment in a held corner
    cIn: false, cAx: 0, cAy: 0, cAt: 0,                  // where/when the stick settled in the current corner
    kind: '', crossT: 0, sSpeed: 0, sWind: 0, sMs: 0, peakX: 0, peakR: 0, sMinY: 0, sMaxY: 0, // reached FORWARD
    count: 0, type: null, power: 0, windup: 0, ms: 0, speed: 0, ext: 0, lastT: -1e9,       // last punch thrown
    kbQueued: null, trail: [], justReached: false
  };

  function crossAt(a, c, X) {
    if (!a) return c.t;
    var dx = c.x - a.x;
    if (Math.abs(dx) < 1e-9) return c.t;
    return a.t + clamp((X - a.x) / dx, 0, 1) * (c.t - a.t);
  }
  // How far back the stick is pulled (0..1). Deep in the back half the radius counts, so a back-and-down
  // (or back-and-up) corner of the gate is a full wind-up too.
  function backDepth(x, y) {
    if (x >= 0) return 0;
    var r = Math.min(1, Math.sqrt(x * x + y * y));
    return -x + (r + x) * clamp((-x - 0.2) / 0.3, 0, 1);
  }
  function chargeOf(xr, y) { return clamp((backDepth(xr, y) - 0.05) / 0.9, 0, 1); }
  // A wind-up carried on into the bottom / top corner and held there is still a wind-up (an uppercut or
  // haymaker kept loaded): the wind-up it came from, once the stick has settled there P_HOLD_MS.
  function heldLoad() {
    return pg.state === 'throw' && pg.cIn && pg.cornerT >= pg.cAt + P_HOLD_MS ? clamp((pg.depth - 0.05) / 0.9, 0, 1) : 0;
  }
  function speedFromMs(ms) { return clamp((P_TRANSIT_MAX_MS - ms) / (P_TRANSIT_MAX_MS - P_TRANSIT_FULL_MS), 0, 1); }
  // Normalised throw time -> speed 0..1 on a log scale (110 ms = 1, ~200 ms = 0.58, ~280 ms = 0.34, 450 ms = 0).
  function speedFromNorm(ms) {
    if (!(ms > 0)) return 1;
    return clamp(1 - Math.log(ms / P_THROW_FULL_MS) / Math.log(P_THROW_MAX_MS / P_THROW_FULL_MS), 0, 1);
  }
  // Time from leaving the wind-up to the FORWARD edge, scaled to the full -1 -> +0.5 distance.
  function normThrowMs(dt, fromX) { return dt * 1.5 / Math.max(0.6, P_FWD - fromX); }
  function typeOf(minY, maxY) {
    var dip = minY <= P_DIP ? -minY : 0, rise = maxY >= P_RISE ? maxY : 0;
    return !dip && !rise ? 'straight' : (dip >= rise ? 'uppercut' : 'haymaker');
  }

  function chamber(c) { pg.state = 'back'; pg.minX = c.x; pg.depth = backDepth(c.x, c.y); pg.goT = c.t; pg.cornerT = -1e9; pg.cIn = false; }
  function reachForward(kind, ct, speed, wind, ms, c) {
    pg.state = 'settle'; pg.kind = kind; pg.justReached = true; pg.crossT = ct; pg.sSpeed = speed; pg.sWind = wind; pg.sMs = ms;
    pg.peakX = c.x; pg.peakR = Math.min(1, Math.sqrt(c.x * c.x + c.y * c.y));
    pg.sMinY = kind === 'jab' ? 0 : pg.minY; pg.sMaxY = kind === 'jab' ? 0 : pg.maxY;
  }
  // Reached FORWARD: wait for the peak (or at most P_SETTLE_MS), then throw it.
  function punchSettle(c, force) {
    if (!force) {
      if (c.x > pg.peakX) pg.peakX = c.x;
      var r = Math.min(1, Math.sqrt(c.x * c.x + c.y * c.y));
      if (c.x >= P_FWD && r > pg.peakR) pg.peakR = r;
    }
    if (force || c.x >= 0.95 || c.x < pg.peakX - 0.03 || c.t - pg.crossT >= P_SETTLE_MS) {
      var type = typeOf(pg.sMinY, pg.sMaxY);
      var E = clamp((Math.max(pg.peakX, 0.95 * pg.peakR) - P_FWD) / 0.45, 0, 1);
      var S = pg.sSpeed, W = pg.sWind;
      // Speed decides it: a snappy throw with a full wind-up and full extension = 1.0, a lazy one ~0.3-0.4.
      var power = 0.25 + 0.75 * Math.pow(S, 1.5) * (0.7 + 0.2 * W + 0.1 * E);
      firePunch(c.t, type, power, W, pg.sMs, S, E);
      pg.state = 'idle';
    }
  }
  function firePunch(t, type, power, windup, ms, speed, ext) {
    pg.count++; pg.type = type; pg.power = Math.round(clamp(power, 0.25, 1) * 1000) / 1000;
    pg.windup = Math.round(windup * 1000) / 1000; pg.ms = Math.round(ms); pg.lastT = t;
    pg.speed = Math.round(speed * 1000) / 1000; pg.ext = Math.round(ext * 1000) / 1000;
  }

  function punchStep(xr, y, t, active) {
    if (!active) { pg.state = 'idle'; pg.prev = null; pg.kbQueued = null; return; }
    if (pg.kbQueued) {
      var q = pg.kbQueued; pg.kbQueued = null;
      firePunch(t, q.type, q.power, q.power >= 1 ? 1 : 0.6, 0, q.power >= 1 ? 1 : 0.5, 1);
    }
    var p = pg.prev;
    var c = { t: t, x: xr, y: y };
    pg.justReached = false;
    if (p && t - p.t > P_GAP_MS) {            // no reads for a while (tab hidden): don't guess what happened
      if (pg.state === 'settle') punchSettle(c, true);   // it had already reached FORWARD: throw it
      if (pg.state !== 'armed') pg.state = 'idle';
      p = null;
    }
    if (pg.state === 'settle') punchSettle(c);
    if (pg.state === 'idle' && xr < P_REARM) { pg.state = 'armed'; pg.restT = -1e9; }
    if (pg.state === 'armed') {
      if (xr <= P_JAB_FROM) pg.restT = t;
      else if (p && p.x <= P_JAB_FROM) pg.restT = crossAt(p, c, P_JAB_FROM);
      if (xr <= P_BACK) chamber(c);
      else if (xr >= P_FWD) {
        var ct = crossAt(p && p.x < P_FWD ? p : null, c, P_FWD), jab = ct - pg.restT;
        if (jab <= P_JAB_MS) reachForward('jab', ct, speedFromNorm(normThrowMs(jab, P_JAB_FROM)), 0, jab, c);
        else pg.state = 'idle';            // drifted forward: no punch; come back to the centre to re-arm
      }
    }
    if (pg.state === 'back') {
      if (xr <= P_BACK) {
        var d = backDepth(xr, y);
        if (d > pg.depth) pg.depth = d;
        if (xr < pg.minX) pg.minX = xr;
        if (xr <= pg.minX + 0.05) pg.goT = t;   // still at the deepest point: the throw hasn't started
      } else {                              // left BACK: the throw starts at the (interpolated) edge
        var a = p && p.x <= P_BACK ? p : null;
        var f = a ? clamp((P_BACK - a.x) / ((xr - a.x) || 1e-9), 0, 1) : 1;
        var ly = a ? a.y + f * (y - a.y) : y;
        pg.state = 'throw'; pg.leaveT = a ? a.t + f * (t - a.t) : t; pg.cIn = false;
        pg.last = { t: pg.leaveT, x: P_BACK, y: ly }; pg.minY = ly; pg.maxY = ly; pg.jabT = -1e9;
      }
    }
    if (pg.state === 'throw') {
      var b = pg.last;
      if (xr <= P_BACK) chamber(c);         // pulled back again: wind up afresh
      else {
        if (xr <= P_JAB_FROM) pg.jabT = t;
        else if (b.x <= P_JAB_FROM) pg.jabT = crossAt(b, c, P_JAB_FROM);
        // Holding the bottom (or top) of the gate = a loaded uppercut (or haymaker): the clock restarts when it leaves.
        // Only a real pause counts: sweeping through the corner on the way round must not restart the clock.
        var inCorner = Math.abs(y) >= P_CORNER_Y && xr < P_CORNER_X;
        if (!inCorner) pg.cIn = false;
        else {
          if (!pg.cIn || Math.abs(xr - pg.cAx) + Math.abs(y - pg.cAy) > 0.12) { pg.cIn = true; pg.cAx = xr; pg.cAy = y; pg.cAt = t; }
          if (t - pg.cAt >= P_HOLD_MS) { pg.cornerT = t; pg.cornerX = xr; }
        }
        if (xr >= P_FWD) {
          var fr = b.x < P_FWD ? clamp((P_FWD - b.x) / ((xr - b.x) || 1e-9), 0, 1) : 0;
          var cy = b.y + fr * (y - b.y), cT = b.t + fr * (t - b.t);
          if (cy < pg.minY) pg.minY = cy;
          if (cy > pg.maxY) pg.maxY = cy;
          var fromCorner = pg.cornerT > pg.goT;
          var startT = fromCorner ? pg.cornerT : pg.goT, startX = fromCorner ? pg.cornerX : pg.minX;
          var dtN = normThrowMs(Math.max(1, cT - startT), startX), jabMs = cT - pg.jabT;
          var W = clamp((pg.depth - 0.5) / 0.45, 0, 1);
          if (dtN <= P_THROW_MAX_MS) reachForward('throw', cT, speedFromNorm(dtN), W, cT - startT, c);
          // Slow overall but snapped through at the end: still a throw, keeping its type and wind-up.
          else if (jabMs <= P_SNAP_MS) reachForward('throw', cT, speedFromNorm(normThrowMs(jabMs, P_JAB_FROM)), W, jabMs, c);
          else pg.state = 'idle';          // too slow: a drift, no punch
        } else {
          if (y < pg.minY) pg.minY = y;
          if (y > pg.maxY) pg.maxY = y;
          pg.last = c;
          if (!inCorner && t - Math.max(pg.goT, pg.cornerT) > P_LINGER_MS) {   // lingered in the middle: drop the throw
            if (xr < P_REARM) { pg.state = 'armed'; pg.restT = xr <= P_JAB_FROM ? t : pg.jabT; }
            else pg.state = 'idle';
          }
        }
      }
    }
    if (pg.state === 'settle' && pg.justReached) punchSettle(c);   // reached FORWARD on this very sample
    pg.justReached = false;
    pg.prev = c;
  }

  // Which punch is being formed right now (for the HUD): null when nothing is loaded or in flight.
  function punchPreview() {
    var c = pg.prev;
    if (!c) return null;
    if (pg.state === 'back') return typeOf(Math.min(c.y, 0), Math.max(c.y, 0));
    if (pg.state === 'throw') return typeOf(Math.min(pg.minY, c.y), Math.max(pg.maxY, c.y));
    if (pg.state === 'settle') return typeOf(pg.sMinY, pg.sMaxY);
    return null;
  }

  // Last ~600 ms of the right stick, for the HUD's gesture pad (x right +, y up +, age in ms).
  function trailStep(t, active, x, y) {
    var tr = pg.trail;
    if (!active) { if (tr.length) tr.length = 0; return []; }
    if (!tr.length || t - tr[tr.length - 1].t >= 12) tr.push({ t: t, x: x, y: y });
    while (tr.length && t - tr[0].t > P_TRAIL_MS) tr.shift();
    var outT = [];
    for (var i = 0; i < tr.length; i++) outT.push({ x: tr[i].x, y: tr[i].y, age: Math.round(t - tr[i].t) });
    return outT;
  }

  function setFacing(f) {
    var nf = Number(f) < 0 ? -1 : 1;
    if (nf !== pg.facing) { pg.facing = nf; pg.state = 'idle'; pg.prev = null; }
  }

  // ---------- calibration / detection ----------
  function setCentreFrom(pad, role, force) {
    var v = axisValue(pad, roleAxis(pad, role));
    if (force || Math.abs(v) < 0.3) { settings[role].centre = clamp(v, -0.3, 0.3); return true; }
    return false;
  }

  function usedBy(axis, exceptRole) {
    for (var i = 0; i < ROLES.length; i++) {
      var r = ROLES[i];
      if (r !== exceptRole && settings[r].axis === axis) return r;
    }
    return null;
  }

  function selectAxis(role, ax) {
    settings[role].axis = ax;
    resetRange(role);
    var pad = lastPad || findPad();
    if (role !== 'height' && pad) {
      if (!setCentreFrom(pad, role, false)) settings[role].centre = 0;
    }
    save();
    var other = usedBy(ax, role);
    var msg = ROLE_NAME[role] + ' uses axis ' + ax + '.';
    if (other) msg += ' Note: ' + ROLE_NAME[other] + ' uses it too.';
    else if (role !== 'height') msg += ' Leave that stick centred, or press Set centre.';
    flash(msg);
    syncControls();
  }

  function detectPrompt(role) {
    if (role === 'move') return 'wiggle the RIGHT stick all the way left and right';
    if (role === 'aimY') return 'wiggle the RIGHT stick all the way up and down';
    if (role === 'lean') return 'wiggle the LEFT stick all the way left and right';
    return 'push the LEFT stick (throttle) all the way up and down';
  }

  function startDetect(role) {
    var pad = lastPad || findPad();
    if (!pad || !pad.axes || !pad.axes.length) {
      flash(blocked ? 'Controller access is blocked here.' : 'No radio seen yet: move a stick on the TX12 first, then try again.');
      return;
    }
    var n = pad.axes.length, first = [], min = [], max = [];
    for (var i = 0; i < n; i++) { var v = axisValue(pad, i); first.push(v); min.push(v); max.push(v); }
    detect = { role: role, start: now(), first: first, min: min, max: max };
    settle = null;
    note = ''; noteUntil = 0;
  }

  function scoreAxis(role, j) {
    var range = detect.max[j] - detect.min[j];
    if (role === 'height') return range;   // throttle: biggest total travel wins
    var up = detect.max[j] - detect.first[j], down = detect.first[j] - detect.min[j];
    var atEnd = Math.abs(detect.first[j]) > 0.8;
    var twoWay = up > 0.15 && down > 0.15;
    // A self-centring stick moved both ways from rest is what we want; an axis resting at an
    // end (throttle at -1) that only moved one way is heavily penalised.
    return range * (twoWay ? 1 : (atEnd ? 0.1 : 0.5));
  }

  function detectStep(pad) {
    if (!detect || !pad) return;
    var n = Math.min(pad.axes ? pad.axes.length : 0, detect.first.length);
    for (var i = 0; i < n; i++) {
      var v = axisValue(pad, i);
      if (v < detect.min[i]) detect.min[i] = v;
      if (v > detect.max[i]) detect.max[i] = v;
    }
    if (now() - detect.start < DETECT_MS) return;
    var role = detect.role;
    var best = -1, bestScore = 0, anyBest = -1, anyScore = 0;
    for (var j = 0; j < n; j++) {
      var sc = scoreAxis(role, j);
      if (sc > anyScore) { anyScore = sc; anyBest = j; }
      if (usedBy(j, role)) continue;       // don't steal another role's axis...
      if (sc > bestScore) { bestScore = sc; best = j; }
    }
    var shared = false;
    if (best < 0 || bestScore < 0.3) {     // ...unless nothing else moved
      best = anyBest; bestScore = anyScore; shared = true;
    }
    detect = null;
    if (best < 0 || bestScore < 0.3) {
      flash('No movement seen. Click Detect, then ' + detectPrompt(role) + '.');
      return;
    }
    settings[role].axis = best;
    resetRange(role);
    var other = shared ? usedBy(best, role) : null;
    var extra = other ? ' (' + ROLE_NAME[other] + ' uses it too: nothing else moved.)' : '';
    if (role === 'height') {
      save();
      flash('Height uses axis ' + best + '.' + extra + ' Middle = normal stance, all the way down = deep crouch.', 6000);
    } else {
      settings[role].centre = 0;
      save();
      settle = { role: role, axis: best, start: now(), last: axisValue(pad, best), stableSince: now(), extra: extra };
      flash('Found ' + ROLE_NAME[role] + ' on axis ' + best + '.' + extra + ' Now let go of the stick so it can find the centre…', 4000);
    }
    syncControls();
  }

  function settleStep(pad) {
    if (!settle || !pad) return;
    var t = now(), v = axisValue(pad, settle.axis);
    if (Math.abs(v - settle.last) > 0.01) settle.stableSince = t;
    settle.last = v;
    if (Math.abs(v) < 0.3 && t - settle.stableSince >= 300) {
      var r = settings[settle.role];
      if (r.axis === settle.axis) {
        r.centre = clamp(v, -0.3, 0.3);
        save();
        flash(ROLE_NAME[settle.role] + ' set: axis ' + r.axis + ', centre ' + r.centre.toFixed(2) + '.' + (settle.extra || ''), settle.extra ? 8000 : 5000);
      }
      settle = null;
    } else if (t - settle.start > 6000) {
      flash('Could not see the ' + ROLE_NAME[settle.role] + ' stick at rest. Centre it and press Set centre.');
      settle = null;
    }
  }

  function flash(msg, ms) { note = msg; noteUntil = now() + (ms || 5000); }

  // ---------- UI ----------
  var CSS = [
    '.si-panel{font:16px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:inherit;',
    'border:1px solid rgba(128,128,128,.5);border-radius:10px;padding:10px 12px;max-width:100%;box-sizing:border-box;',
    'background:rgba(128,128,128,.08);min-width:0}',
    '.si-panel *{box-sizing:border-box}',
    '.si-status{font-weight:600;margin:0 0 2px;overflow-wrap:anywhere}',
    '.si-hint{font-size:14px;opacity:.85;margin:0 0 4px;overflow-wrap:anywhere}',
    '.si-note{font-size:14px;margin:0 0 4px;min-height:1.4em;overflow-wrap:anywhere}',
    '.si-keys{font-size:14px;opacity:.85;margin:8px 0 0;overflow-wrap:anywhere}',
    '.si-group{border-top:1px solid rgba(128,128,128,.35);padding:8px 0 2px;margin:0;min-width:0}',
    '.si-sub{padding:4px 0 0;margin:0;min-width:0}',
    '.si-gh{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 8px;margin:0 0 4px}',
    '.si-gt{font-weight:700;margin:0}',
    '.si-gs{font-size:14px;opacity:.8}',
    '.si-row{display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center;margin:0 0 6px;min-width:0}',
    '.si-row label{display:inline-flex;align-items:center;gap:6px;min-height:44px}',
    '.si-vh{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}',
    '.si-select,.si-btn{font:inherit;font-size:16px;min-height:44px;padding:8px 10px;border-radius:8px;',
    'border:1px solid rgba(128,128,128,.7);background:transparent;color:inherit}',
    '.si-select{min-width:0;flex:1 1 150px;max-width:100%}',
    '.si-select option{color:#111;background:#fff}',
    '.si-btn{cursor:pointer;flex:0 0 auto}',
    '.si-btn:hover{background:rgba(128,128,128,.18)}',
    '.si-btn[aria-pressed="true"]{background:rgba(128,128,128,.3)}',
    '.si-panel [hidden],.si-cal [hidden]{display:none !important}',
    '.si-check{width:24px;height:24px;margin:0;accent-color:currentColor}',
    '.si-select:focus-visible,.si-btn:focus-visible,.si-check:focus-visible{outline:3px solid currentColor;outline-offset:2px}',
    '.si-barwrap{display:flex;align-items:center;gap:10px;margin:0 0 6px}',
    '.si-bar{position:relative;flex:1 1 auto;min-width:0;height:22px;border-radius:6px;background:rgba(128,128,128,.25);overflow:hidden}',
    '.si-fill{position:absolute;top:0;bottom:0;left:50%;width:0;background:currentColor;opacity:.55}',
    '.si-mark{position:absolute;top:0;bottom:0;width:2px;margin-left:-1px;background:currentColor;opacity:.3}',
    '.si-mid{position:absolute;top:0;bottom:0;left:50%;width:2px;margin-left:-1px;background:currentColor;opacity:.8}',
    '.si-mode{min-width:6.5em;font-weight:700;text-align:right;font-variant-numeric:tabular-nums}',
    '.si-comrow{display:flex;align-items:center;gap:12px;margin:0 0 4px;min-width:0}',
    '.si-pad{position:relative;flex:0 0 auto;width:88px;height:88px;border-radius:8px;',
    'border:1px solid rgba(128,128,128,.7);background:rgba(128,128,128,.14);overflow:hidden}',
    '.si-padh,.si-padv{position:absolute;background:currentColor;opacity:.3}',
    '.si-padh{left:0;right:0;top:50%;height:1px}',
    '.si-padv{top:0;bottom:0;left:50%;width:1px}',
    '.si-dot{position:absolute;left:50%;top:50%;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;',
    'background:currentColor;box-shadow:0 0 0 2px rgba(128,128,128,.6)}',
    '.si-read{font-size:14px;min-width:0;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}',
    '.si-read b{font-weight:700}',
    '.si-modeline{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;margin:0 0 6px;min-width:0}',
    '.si-modeline b{font-weight:700}',
    '.si-pill{display:inline-block;min-width:4.6em;text-align:center;padding:2px 10px;border-radius:999px;',
    'border:2px solid currentColor;font-weight:800;letter-spacing:.05em;font-variant-numeric:tabular-nums}',
    '.si-pill.on{background:#c2410c;border-color:#c2410c;color:#fff}',
    '.si-swinfo{font-size:14px;opacity:.85;min-width:0;overflow-wrap:anywhere}',
    '.si-cal-open{background:#ff5a1f;color:#fff;border-color:#ff5a1f;font-weight:700}',
    '.si-cal-back{position:fixed;inset:0;z-index:1000;background:rgba(10,14,18,.72);display:flex;align-items:center;justify-content:center;padding:12px;overflow:auto}',
    '.si-cal{background:#1b1f24;color:#fff;border-radius:16px;width:min(560px,100%);max-height:calc(100vh - 24px);overflow:auto;padding:18px 18px 14px;box-shadow:0 20px 60px rgba(0,0,0,.5);font:16px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;box-sizing:border-box}',
    '.si-cal *{box-sizing:border-box;min-width:0}',
    '.si-cal-count{margin:0;color:#ff8a5c;font-size:13px;font-weight:700}',
    '.si-cal-title{margin:2px 0 10px;font-size:22px;line-height:1.15}',
    '.si-cal-art{display:block;width:100%;max-width:300px;height:auto;margin:0 auto 10px}',
    '.si-cal-say{font-size:19px;font-weight:700;margin:0 0 4px}',
    '.si-cal-sub{color:#b9c2cc;font-size:14px;margin:0 0 10px}',
    '.si-cal-live{margin:0 0 12px}',
    '.si-cal-row{display:grid;grid-template-columns:7.2em minmax(0,1fr) 3.6em;gap:8px;align-items:center;font-size:13px;color:#8a939d;padding:2px 0}',
    '.si-cal-row.on{color:#fff;font-weight:700}',
    '.si-cal-track{position:relative;height:12px;border-radius:6px;background:#2a3038;overflow:hidden}',
    '.si-cal-track::after{content:"";position:absolute;left:50%;top:0;bottom:0;width:1px;background:#4a535e}',
    '.si-cal-rng{position:absolute;top:0;bottom:0;background:rgba(255,90,31,.35)}',
    '.si-cal-mk{position:absolute;top:1px;width:10px;height:10px;margin-left:-5px;border-radius:50%;background:#8a939d}',
    '.si-cal-row.on .si-cal-mk{background:#ff5a1f}',
    '.si-cal-val{text-align:end;font-variant-numeric:tabular-nums}',
    '.si-cal-lab{margin:0 0 4px;font-size:13px;font-weight:700;color:#fff}',
    '.si-cal-h{margin:10px 0 4px;font-size:13px;font-weight:700;color:#b9c2cc}',
    '.si-cal-test{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:14px}',
    '.si-cal-speed{position:relative;height:18px;border-radius:9px;background:#2a3038;overflow:hidden;margin:0 0 4px}',
    '.si-cal-speed i{position:absolute;top:0;bottom:0;background:#ff5a1f}',
    '.si-cal-box{position:relative;width:130px;height:130px;border-radius:12px;background:#141a20;border:1px solid #3c444e;',
    'background-image:linear-gradient(#3c444e,#3c444e),linear-gradient(#3c444e,#3c444e);background-size:1px 100%,100% 1px;background-position:center;background-repeat:no-repeat}',
    '.si-cal-box b{position:absolute;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:#ff5a1f}',
    '.si-cal-flips{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0 0}',
    '.si-cal .si-cal-flips .si-btn[aria-pressed=true]{border-color:#ff5a1f;box-shadow:inset 0 0 0 1px #ff5a1f}',
    '.si-cal-btns{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end}',
    '.si-cal .si-btn{color:#fff;background:#2a3038;border:1px solid #4a535e}',
    '.si-cal .si-cal-go{background:#ff5a1f;border-color:#ff5a1f;font-weight:700;min-width:7em}',
    '.si-cal .si-btn:disabled{opacity:.45;cursor:default}',
    '.si-cal .si-btn:focus-visible{outline:3px solid #fff;outline-offset:2px}',
    '.si-cal-pillwrap{margin:0 0 10px;display:flex;align-items:center;gap:12px;flex-wrap:wrap}',
    '.si-cal-pill{display:inline-block;min-width:5em;text-align:center;font-size:26px;font-weight:800;letter-spacing:.06em;',
    'padding:4px 16px;border-radius:999px;border:2px solid #59626d;color:#d5dbe1;background:#2a3038}',
    '.si-cal-pill.on{background:#c2410c;border-color:#ff5a1f;color:#fff}',
    '.si-cal-pill.sm{font-size:15px;min-width:4.4em;padding:2px 10px}',
    '.si-cal-fl{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:12px 0 0}',
    '.si-cal-grid{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:3px}',
    '.si-cal-bt{height:22px;border-radius:4px;background:#2a3038;color:#8a939d;font-size:10px;line-height:22px;text-align:center;font-variant-numeric:tabular-nums}',
    '.si-cal-bt.on{background:#ff5a1f;color:#1b1f24;font-weight:800}',
    '.si-cal-bt.hit{box-shadow:inset 0 0 0 2px #fff;color:#fff}',
    '.si-cal-bt.on.hit{color:#1b1f24}',
    '@media (prefers-reduced-motion: no-preference){.si-cal-mk,.si-cal-box b{transition:left .05s linear,top .05s linear}}'
  ].join('');

  function injectStyle() {
    if (document.getElementById('si-style')) return;
    var s = document.createElement('style');
    s.id = 'si-style';
    s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // Controls for one role: axis select row, then Detect / Set centre / Invert row.
  function buildRoleControls(container, role, label) {
    var c = {};
    var row1 = el('div', 'si-row');
    var selLabel = el('label', 'si-vh', label + ' axis');
    selLabel.setAttribute('for', 'si-' + role + '-axis');
    var sel = el('select', 'si-select');
    sel.id = 'si-' + role + '-axis';
    row1.appendChild(selLabel); row1.appendChild(sel);

    var row2 = el('div', 'si-row');
    var detectBtn = el('button', 'si-btn', 'Detect');
    detectBtn.type = 'button';
    detectBtn.setAttribute('aria-label', 'Detect ' + label + ' stick');
    row2.appendChild(detectBtn);
    var centreBtn = null;
    if (role !== 'height') {
      centreBtn = el('button', 'si-btn', 'Set centre');
      centreBtn.type = 'button';
      centreBtn.setAttribute('aria-label', 'Set ' + label + ' centre');
      row2.appendChild(centreBtn);
    }
    var invLabel = el('label');
    var inv = el('input', 'si-check');
    inv.type = 'checkbox';
    inv.id = 'si-' + role + '-invert';
    inv.setAttribute('aria-label', 'Invert ' + label);
    invLabel.appendChild(inv);
    invLabel.appendChild(document.createTextNode(role === 'height' || role === 'aimY' ? 'Flip up/down' : role === 'lean' ? 'Flip left/right' : 'Flip direction'));
    row2.appendChild(invLabel);

    container.appendChild(row1); container.appendChild(row2);

    sel.addEventListener('change', function () {
      var v = parseInt(sel.value, 10);
      if (isFinite(v)) selectAxis(role, v);
    });
    detectBtn.addEventListener('click', function () { startDetect(role); });
    if (centreBtn) {
      centreBtn.addEventListener('click', function () {
        var pad = lastPad || findPad();
        if (!pad) { flash('No radio seen yet: move a stick on the TX12 first.'); return; }
        setCentreFrom(pad, role, true);
        save();
        flash(label + ' centre set to ' + settings[role].centre.toFixed(2) + ' on axis ' + settings[role].axis + '.');
      });
    }
    inv.addEventListener('change', function () { settings[role].invert = !!inv.checked; save(); });

    c.sel = sel; c.detectBtn = detectBtn; c.centreBtn = centreBtn; c.inv = inv;
    return c;
  }

  function groupHeader(container, title, sub, tag) {
    var h = el('div', 'si-gh');
    h.appendChild(el(tag || 'p', 'si-gt', title));
    if (sub) h.appendChild(el('span', 'si-gs', sub));
    container.appendChild(h);
  }

  function buildUI(mount) {
    injectStyle();
    var panel = el('div', 'si-panel');
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', 'Controller settings');

    var status = el('p', 'si-status');
    status.setAttribute('aria-live', 'polite');
    var hint = el('p', 'si-hint');
    var noteEl = el('p', 'si-note');
    noteEl.setAttribute('aria-live', 'polite');
    panel.appendChild(status); panel.appendChild(hint); panel.appendChild(noteEl);

    var devRow = el('div', 'si-row');
    var devLabel = el('label', 'si-gt', 'Controller');
    var devSel = document.createElement('select');
    devSel.id = 'si-device';
    devSel.className = 'si-select';
    devLabel.setAttribute('for', 'si-device');
    devRow.appendChild(devLabel); devRow.appendChild(devSel);
    panel.appendChild(devRow);

    var calRow = el('div', 'si-row');
    var calBtn = el('button', 'si-btn si-cal-open', 'Calibrate controller');
    calBtn.type = 'button';
    calBtn.addEventListener('click', function () { openCalibration(); });
    calRow.appendChild(calBtn);
    calRow.appendChild(el('span', 'si-gs', 'Step-by-step: tells the game which stick is which.'));
    panel.appendChild(calRow);
    devSel.addEventListener('change', function () {
      settings.padId = devSel.value === '__auto' ? '' : devSel.value;
      save();
      resetSmooth('move', 0, 'none'); resetSmooth('lean', 0, 'none');
      flash(settings.padId ? 'Using the controller you picked.' : 'Auto: using whichever controller you move.');
    });

    // Fight mode: live WALK/FIGHT line, set-up and clear buttons.
    var gFight = el('div', 'si-group');
    groupHeader(gFight, 'Fight mode', 'a switch on top of the radio flips walk / fight');
    var modeLine = el('div', 'si-modeline');
    modeLine.setAttribute('aria-live', 'polite');
    var modeLab = el('b', null, 'Mode:');
    var modePill = el('span', 'si-pill', 'WALK');
    var swInfo = el('span', 'si-swinfo', '');
    modeLine.appendChild(modeLab); modeLine.appendChild(modePill); modeLine.appendChild(swInfo);
    gFight.appendChild(modeLine);
    var fRow = el('div', 'si-row');
    var fightBtn = el('button', 'si-btn si-cal-open', 'Set up fight mode');
    fightBtn.type = 'button';
    fightBtn.id = 'si-fight-setup';
    fightBtn.addEventListener('click', function () { openCalibration({ steps: FIGHT_STEPS }); });
    var clearBtn = el('button', 'si-btn', 'Clear fight switch');
    clearBtn.type = 'button';
    clearBtn.id = 'si-fight-clear';
    clearBtn.addEventListener('click', function () {
      settings.fight = noFight();
      save();
      flash('Fight switch cleared. Press F to switch between walk and fight.');
    });
    fRow.appendChild(fightBtn); fRow.appendChild(clearBtn);
    gFight.appendChild(fRow);
    panel.appendChild(gFight);

    var roles = {};

    // Move (right stick left/right) + Punch aim (right stick up/down)
    var gMove = el('div', 'si-group');
    groupHeader(gMove, 'Move', 'right stick left/right: speed (fight: punch back/forward)');
    var bw = el('div', 'si-barwrap');
    var bar = el('div', 'si-bar');
    bar.setAttribute('role', 'meter');
    bar.setAttribute('aria-label', 'Move stick');
    bar.setAttribute('aria-valuemin', '-1');
    bar.setAttribute('aria-valuemax', '1');
    var fill = el('div', 'si-fill');
    bar.appendChild(fill);
    [-RUN_AT, RUN_AT].forEach(function (m) {
      var mk = el('div', 'si-mark');
      mk.style.left = ((m + 1) * 50) + '%';
      bar.appendChild(mk);
    });
    bar.appendChild(el('div', 'si-mid'));
    var modeEl = el('span', 'si-mode', 'Idle');
    bw.appendChild(bar); bw.appendChild(modeEl);
    gMove.appendChild(bw);
    roles.move = buildRoleControls(gMove, 'move', 'Move');
    var sAim = el('div', 'si-sub');
    groupHeader(sAim, 'Punch aim', 'right stick up/down (fight: down = uppercut, up = haymaker)');
    roles.aimY = buildRoleControls(sAim, 'aimY', 'Punch aim');
    gMove.appendChild(sAim);
    panel.appendChild(gMove);

    // Centre of mass: Lean + Height share one 2D visual.
    var gCom = el('div', 'si-group');
    groupHeader(gCom, 'Centre of mass', 'left stick');
    var comRow = el('div', 'si-comrow');
    var pad = el('div', 'si-pad');
    pad.setAttribute('role', 'img');
    pad.setAttribute('aria-label', 'Centre of mass dot');
    pad.appendChild(el('div', 'si-padh'));
    pad.appendChild(el('div', 'si-padv'));
    var dot = el('div', 'si-dot');
    pad.appendChild(dot);
    var readout = el('div', 'si-read');
    comRow.appendChild(pad); comRow.appendChild(readout);
    gCom.appendChild(comRow);

    var sLean = el('div', 'si-sub');
    groupHeader(sLean, 'Lean', 'left stick left/right');
    roles.lean = buildRoleControls(sLean, 'lean', 'Lean');
    gCom.appendChild(sLean);

    var sHeight = el('div', 'si-sub');
    groupHeader(sHeight, 'Height', 'left stick up/down (throttle): down = crouch');
    roles.height = buildRoleControls(sHeight, 'height', 'Height');
    gCom.appendChild(sHeight);
    panel.appendChild(gCom);

    panel.appendChild(el('p', 'si-keys', 'No radio: \u2190/\u2192 move (Shift = faster), W/S up/crouch, A/D lean (Shift = harder), Space jump (or S then W quickly). F fight mode; J/K/L = straight/uppercut/haymaker (Shift = full power).'));
    mount.appendChild(panel);

    return { panel: panel, status: status, hint: hint, note: noteEl, devSel: devSel, devSig: null, roles: roles, bar: bar, fill: fill,
      mode: modeEl, padBox: pad, dot: dot, readout: readout, axisCount: -1, mapping: null, lastOpts: 0,
      modePill: modePill, swInfo: swInfo, fightBtn: fightBtn, clearBtn: clearBtn };
  }

  function syncControls() {
    if (!ui) return;
    ROLES.forEach(function (role) {
      var c = ui.roles[role], s = settings[role];
      c.inv.checked = s.invert;
      var v = String(s.axis);
      for (var i = 0; i < c.sel.options.length; i++) {
        if (c.sel.options[i].value === v) { c.sel.value = v; break; }
      }
    });
  }

  function axisHint(j, standard) {
    if (standard) return j === 0 ? 'left stick X' : j === 1 ? 'left stick Y' : j === 2 ? 'right stick X' : j === 3 ? 'right stick Y' : '';
    return j === 0 ? 'often right stick X' : j === 1 ? 'often right stick Y' : j === 2 ? 'often throttle' : j === 3 ? 'often left stick X' : '';
  }

  function fillOptions(sel, n, role) {
    while (sel.firstChild) sel.removeChild(sel.firstChild);
    if (!n) {
      var o = el('option', null, 'Axis ' + settings[role].axis + ' (no radio yet)');
      o.value = String(settings[role].axis);
      sel.appendChild(o);
    } else {
      for (var i = 0; i < n; i++) { var op = el('option'); op.value = String(i); sel.appendChild(op); }
      if (settings[role].axis >= n) {   // keep a saved axis visible even if this pad lacks it
        var ex = el('option', null, 'Axis ' + settings[role].axis + ' (not on this radio)');
        ex.value = String(settings[role].axis);
        sel.appendChild(ex);
      }
    }
    sel.disabled = !n;
  }

  // Keep the Controller list in step with what the browser can see.
  function updateDevices() {
    var sig = settings.padId + '|' + padList.map(function (p) { return p.index + ':' + p.id; }).join('|');
    if (sig === ui.devSig) return;
    ui.devSig = sig;
    var sel = ui.devSel;
    while (sel.firstChild) sel.removeChild(sel.firstChild);
    var auto = el('option', null, padList.length ? 'Auto: the one you move (' + padList.length + ' seen)' : 'Auto: none seen yet — press a button on it');
    auto.value = '__auto';
    sel.appendChild(auto);
    var found = false;
    padList.forEach(function (p) {
      var o = el('option', null, String(p.id || ('Controller ' + p.index)));   // textContent: id is untrusted
      o.value = String(p.id || '');
      if (p.id === settings.padId) found = true;
      sel.appendChild(o);
    });
    if (settings.padId && !found) {
      var gone = el('option', null, 'Not connected: ' + settings.padId);
      gone.value = settings.padId;
      sel.appendChild(gone);
    }
    sel.value = settings.padId || '__auto';
  }

  function updateAxisOptions(pad, t) {
    var n = pad && pad.axes ? pad.axes.length : 0;
    var standard = !!(pad && pad.mapping === 'standard');
    if (n !== ui.axisCount || standard !== ui.mapping) {
      ROLES.forEach(function (role) { fillOptions(ui.roles[role].sel, n, role); });
      ui.axisCount = n;
      ui.mapping = standard;
      ui.lastOpts = 0;
      syncControls();
    }
    if (n && t - ui.lastOpts > 150) {
      ui.lastOpts = t;
      var texts = [];
      for (var j = 0; j < n; j++) {
        var v = axisValue(pad, j), h = axisHint(j, standard);
        texts.push('Axis ' + j + ': ' + (v >= 0 ? '+' : '') + v.toFixed(2) + (h ? ' (' + h + ')' : ''));
      }
      ROLES.forEach(function (role) {
        var sel = ui.roles[role].sel;
        for (var k = 0; k < n && k < sel.options.length; k++) {
          if (sel.options[k].textContent !== texts[k]) sel.options[k].textContent = texts[k];
        }
      });
    }
  }

  function heightWord(y) {
    if (y <= -0.66) return 'deep crouch';
    if (y <= -0.2) return 'crouch';
    if (y < 0.2) return 'normal';
    return 'tall';
  }
  function leanWord(x) {
    if (x === 0) return 'centred';
    return (Math.abs(x) < 0.5 ? 'slightly ' : '') + (x < 0 ? 'left' : 'right');
  }
  function fmt(v) { return (v >= 0 ? '+' : '\u2212') + Math.abs(v).toFixed(2); }

  function setText(node, txt) { if (node.textContent !== txt) node.textContent = txt; }

  function render() {
    var r = read();
    var pad = lastPad;
    var t = now();
    if (pad) { detectStep(pad); settleStep(pad); }
    updateAxisOptions(pad, t);
    updateDevices();
    if (cal) calStep();
    else if (pad && !settings.calibrated && !ui.autoOffered) { ui.autoOffered = true; openCalibration(); }

    var status, hint;
    if (blocked && r.source !== 'keyboard') {
      status = 'Controller access is blocked on this page.';
      hint = 'Open the game file directly in Chrome, Edge or Firefox (not inside a preview frame) so the browser lets it read the TX12.';
    } else if (blocked) {
      status = 'Keyboard: arrows move (Shift = faster), W/S up/crouch, A/D lean (Shift = harder).';
      hint = 'Controller access is blocked here. Open the file directly in Chrome, Edge or Firefox to use the TX12.';
    } else if (pad) {
      status = 'Controller connected: ' + String(pad.id || 'Gamepad');   // textContent below: id is untrusted
      if (padList.length > 1) status += '  (' + padList.length + ' controllers seen — pick one below if this is the wrong one)';
      if (r.source === 'keyboard') hint = 'A key is held, so the keyboard is steering right now.';
      else if (r.fight.on) hint = 'Fight mode: pull the right stick back, then swing it forward to punch (through the bottom = uppercut, over the top = haymaker). Left stick: lean, duck, stand tall.';
      else if (r.com.y <= -0.9) hint = 'Left stick (throttle) is all the way down = deep crouch. Push it to the middle to stand normally.';
      else hint = 'Right stick: push a little to shuffle, further to walk, all the way to sprint. Left stick: lean and crouch.';
    } else {
      status = 'No controller found yet — press a button or move a stick on it';
      hint = 'Browsers only show a controller after you press or move something on it, and only while this tab is in front. Check it is connected (Bluetooth or USB; the TX12 needs USB Joystick (HID) mode). Until then the keyboard steers.';
    }
    var noteTxt = '';
    if (detect) {
      var left = Math.max(0, Math.ceil((DETECT_MS - (t - detect.start)) / 1000));
      noteTxt = 'Detecting ' + ROLE_NAME[detect.role] + ': ' + detectPrompt(detect.role) + '… ' + left + 's';
    } else if (note && t < noteUntil) {
      noteTxt = note;
    }
    setText(ui.note, noteTxt);
    setText(ui.status, status);
    setText(ui.hint, hint);

    ROLES.forEach(function (role) {
      var b = ui.roles[role].detectBtn, active = !!(detect && detect.role === role);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
      setText(b, active ? 'Detecting…' : 'Detect');
    });

    // Fight mode line
    var fo = r.fight, sw = settings.fight;
    setText(ui.modePill, fo.on ? 'FIGHT' : 'WALK');
    ui.modePill.classList.toggle('on', !!fo.on);
    var info;
    if (fo.switchSet) info = 'Fight switch: ' + switchName(sw) + (pad ? ' — flip it to change mode' : ' (radio not seen: F toggles)');
    else info = 'No fight switch set — press F to toggle, or set one up';
    setText(ui.swInfo, info);
    ui.fightBtn.classList.toggle('si-cal-open', !fo.switchSet);
    ui.clearBtn.hidden = !fo.switchSet;

    var x = r.move.x;
    ui.fill.style.left = (x < 0 ? (1 + x) * 50 : 50) + '%';
    ui.fill.style.width = (Math.abs(x) * 50) + '%';
    ui.bar.setAttribute('aria-valuenow', x.toFixed(2));
    var a = Math.abs(x);
    var word = a === 0 ? 'Idle' : a < 0.3 ? 'Shuffle' : a < RUN_AT ? 'Walk' : a < 0.85 ? 'Jog' : 'Run';
    setText(ui.mode, word + ' ' + Math.round(a * 100) + '%');

    var cx = r.com.x, cy = r.com.y;
    // Keep the whole dot inside the square, even at the corners (7px = dot radius).
    ui.dot.style.left = 'calc(7px + ' + ((cx + 1) / 2).toFixed(4) + ' * (100% - 14px))';
    ui.dot.style.top = 'calc(7px + ' + ((1 - cy) / 2).toFixed(4) + ' * (100% - 14px))';
    ui.padBox.setAttribute('aria-label', 'Centre of mass: lean ' + leanWord(cx) + ', ' + heightWord(cy));
    var rd = 'Lean ' + fmt(cx) + ' ' + leanWord(cx) + '\nHeight ' + fmt(cy) + ' ' + heightWord(cy);
    if (ui.readout.getAttribute('data-t') !== rd) {
      ui.readout.setAttribute('data-t', rd);
      while (ui.readout.firstChild) ui.readout.removeChild(ui.readout.firstChild);
      var l1 = el('div'); l1.appendChild(el('b', null, 'Lean ')); l1.appendChild(document.createTextNode(fmt(cx) + ' ' + leanWord(cx)));
      var l2 = el('div'); l2.appendChild(el('b', null, 'Height ')); l2.appendChild(document.createTextNode(fmt(cy) + ' ' + heightWord(cy)));
      ui.readout.appendChild(l1); ui.readout.appendChild(l2);
    }
  }


  // ---------- calibration panel (step-by-step) ----------
  // Stick steps teach one role each (wiggle -> middle -> hold one way). The fight step learns a switch:
  // WALK position (held still) -> FIGHT position -> the axis or button that changed.
  var CAL_STEPS = [
    { key: 'intro' },
    { key: 'move', stick: 'right', axis: 'x', title: 'Right stick left/right: speed',
      wiggle: 'Move the RIGHT stick all the way LEFT and RIGHT a few times.', hold: 'Now hold the RIGHT stick all the way RIGHT.' },
    { key: 'aimY', stick: 'right', axis: 'y', title: 'Right stick up/down: punch aim',
      wiggle: 'Move the RIGHT stick all the way UP and DOWN a few times.', hold: 'Now hold the RIGHT stick all the way UP.' },
    { key: 'height', stick: 'left', axis: 'y', title: 'Left stick up/down: crouch and stand tall',
      wiggle: 'Move the LEFT stick all the way UP and DOWN a few times.', hold: 'Now hold the LEFT stick all the way UP.' },
    { key: 'lean', stick: 'left', axis: 'x', title: 'Left stick left/right: lean',
      wiggle: 'Move the LEFT stick all the way LEFT and RIGHT a few times.', hold: 'Now hold the LEFT stick all the way RIGHT.' },
    { key: 'fight', stick: 'switch', title: 'Fight switch' },
    { key: 'centre', title: 'Centre' },
    { key: 'test', title: 'Try it' }
  ];
  var FIGHT_STEPS = ['aimY', 'fight', 'centre', 'test'];   // "Set up fight mode": just what fight mode needs
  var cal = null;
  var SVGNS = 'http://www.w3.org/2000/svg';

  function copyRoles(src) {
    var o = {};
    ROLES.forEach(function (r) { o[r] = JSON.parse(JSON.stringify(src[r])); });
    o.fight = JSON.parse(JSON.stringify(src.fight));
    return o;
  }
  function isStickStep(st) { return ROLES.indexOf(st.key) >= 0; }
  function stepIndex(key) {
    for (var i = 0; i < cal.steps.length; i++) if (cal.steps[i].key === key) return i;
    return -1;
  }
  // A role is "known" once its step is behind us, or when this run doesn't teach it (kept from before).
  function roleKnown(key) { var si = stepIndex(key); return si < 0 || si < cal.i; }
  function takenAxes(role) {
    var out = [];
    ROLES.forEach(function (r) { if (r !== role && roleKnown(r)) out.push(cal.draft[r].axis); });
    return out;
  }
  function firstRealStep() {
    for (var i = 0; i < cal.steps.length; i++) if (cal.steps[i].key !== 'intro') return i;
    return 0;
  }

  // Two gimbals; the one to use is highlighted with arrows in the direction to move. The fight step
  // highlights the switches along the top instead.
  function stickArt(step) {
    var svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('viewBox', '0 0 240 110');
    svg.setAttribute('class', 'si-cal-art');
    svg.setAttribute('aria-hidden', 'true');
    function add(tag, at) { var e = document.createElementNS(SVGNS, tag); for (var k in at) e.setAttribute(k, at[k]); svg.appendChild(e); return e; }
    add('rect', { x: 4, y: 4, width: 232, height: 102, rx: 22, fill: '#2a3038', stroke: '#3c444e', 'stroke-width': 2 });
    var sw = step.key === 'fight';
    [24, 44, 196, 216].forEach(function (x) {
      add('rect', { x: x - 3, y: 7, width: 6, height: 13, rx: 3, fill: sw ? '#ff5a1f' : '#59626d' });
    });
    if (sw) {
      var st = add('text', { x: 120, y: 18, 'text-anchor': 'middle', fill: '#fff', 'font-size': 11, 'font-weight': 700 });
      st.textContent = 'SWITCHES';
    }
    var spots = { left: 66, right: 174 };
    ['left', 'right'].forEach(function (side) {
      var cx = spots[side], on = step.stick === side || step.key === 'centre' || step.key === 'test';
      add('rect', { x: cx - 32, y: 23, width: 64, height: 64, rx: 10, fill: '#141a20', stroke: on ? '#ff5a1f' : '#3c444e', 'stroke-width': on ? 3 : 2 });
      add('circle', { cx: cx, cy: 55, r: 10, fill: on ? '#ff5a1f' : '#59626d' });
      var t = add('text', { x: cx, y: 102, 'text-anchor': 'middle', fill: on ? '#fff' : '#8a939d', 'font-size': 11, 'font-weight': 700 });
      t.textContent = side === 'left' ? 'LEFT' : 'RIGHT';
      if (step.stick === side) {
        var pts = step.axis === 'x' ? [[cx - 20, 55, cx - 28, 55], [cx + 20, 55, cx + 28, 55]] : [[cx, 35, cx, 27], [cx, 75, cx, 83]];
        pts.forEach(function (q) {
          add('line', { x1: q[0], y1: q[1], x2: q[2], y2: q[3], stroke: '#fff', 'stroke-width': 3, 'stroke-linecap': 'round' });
        });
        var hx = step.axis === 'x' ? [[cx - 28, 55, -1, 0], [cx + 28, 55, 1, 0]] : [[cx, 27, 0, -1], [cx, 83, 0, 1]];
        hx.forEach(function (h) {
          var x = h[0], y = h[1], dx = h[2], dy = h[3];
          add('path', { d: 'M' + (x + dx * 4) + ' ' + (y + dy * 4) + ' L' + (x - dy * 5 - dx * 3) + ' ' + (y + dx * 5 - dy * 3) + ' L' + (x + dy * 5 - dx * 3) + ' ' + (y - dx * 5 - dy * 3) + ' Z', fill: '#fff' });
        });
      }
    });
    return svg;
  }

  // openCalibration()                 -> the full wizard
  // openCalibration({ steps: [...] }) -> only those steps (keys from CAL_STEPS), e.g. the fight set-up
  function openCalibration(opts) {
    if (!ui || cal) return;
    var want = opts && Array.isArray(opts.steps) ? opts.steps : null;
    var steps = [];
    if (want) {
      want.forEach(function (k) {
        for (var i = 0; i < CAL_STEPS.length; i++) if (CAL_STEPS[i].key === k && steps.indexOf(CAL_STEPS[i]) < 0) steps.push(CAL_STEPS[i]);
      });
    }
    if (!steps.length) { steps = CAL_STEPS.slice(); want = null; }
    var keysIn = steps.map(function (s) { return s.key; });
    calOpen = true;
    calFightOn = fightActive;
    detect = null; settle = null;
    var back = el('div', 'si-cal-back');
    var box = el('div', 'si-cal');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-labelledby', 'si-cal-title');
    var head = el('div', 'si-cal-head');
    var count = el('p', 'si-cal-count');
    var title = el('h2', 'si-cal-title'); title.id = 'si-cal-title';
    head.appendChild(count); head.appendChild(title);
    var artWrap = el('div', 'si-cal-artwrap');
    var say = el('p', 'si-cal-say'); say.setAttribute('aria-live', 'polite');
    var sub = el('p', 'si-cal-sub');
    var live = el('div', 'si-cal-live');
    var btns = el('div', 'si-cal-btns');
    var cancel = el('button', 'si-btn si-cal-ghost', 'Cancel'); cancel.type = 'button';
    var skip = el('button', 'si-btn si-cal-ghost', 'Skip this stick'); skip.type = 'button';
    var next = el('button', 'si-btn si-cal-go', 'Start'); next.type = 'button';
    btns.appendChild(cancel); btns.appendChild(skip); btns.appendChild(next);
    [head, artWrap, say, sub, live, btns].forEach(function (n) { box.appendChild(n); });
    back.appendChild(box);
    document.body.appendChild(back);

    cal = { back: back, box: box, count: count, title: title, artWrap: artWrap, say: say, sub: sub, live: live,
            next: next, skip: skip, cancel: cancel, i: 0, draft: copyRoles(settings), bars: null, liveKind: null,
            steps: steps, full: !want,
            walkCal: keysIn.indexOf('move') >= 0 && keysIn.indexOf('height') >= 0 && keysIn.indexOf('lean') >= 0,
            prevFocus: document.activeElement };
    cancel.addEventListener('click', function () { closeCalibration(false); });
    skip.addEventListener('click', function () {
      var st = cal.steps[cal.i];
      if (st.key === 'test') calGo(firstRealStep());
      else if (st.key === 'fight' && cal.phase === 'done') { cal.draft.fight = JSON.parse(JSON.stringify(settings.fight)); calGo(cal.i); }
      else calAdvance();
    });
    next.addEventListener('click', function () { calNext(); });
    back.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); closeCalibration(false); }
      if (e.key === 'Tab') {   // keep focus inside the panel (all its visible, enabled buttons)
        var f = Array.prototype.filter.call(box.querySelectorAll('button'), function (b) { return !b.hidden && !b.disabled; });
        if (!f.length) return;
        var first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
    calGo(0);
  }

  function closeCalibration(keep) {
    if (!cal) return;
    if (keep) {
      ROLES.forEach(function (r) { settings[r] = cal.draft[r]; });
      settings.fight = parseFight(cal.draft.fight);
      if (cal.walkCal) settings.calibrated = true;
      save();
      syncControls();
      if (cal.full) flash('Calibration saved.');
      else flash(switchIsSet() ? 'Fight mode set up: flip your switch (' + switchName(settings.fight) + ') to fight.' : 'Saved. No fight switch: press F to switch between walk and fight.', 7000);
    }
    var pf = cal.prevFocus;
    cal.back.parentNode && cal.back.parentNode.removeChild(cal.back);
    cal = null;
    calOpen = false;
    resetSmooth('move', 0, 'none'); resetSmooth('lean', 0, 'none');
    if (pf && pf.focus) try { pf.focus(); } catch (e) { /* ignore */ }
  }

  function calGo(i) {
    if (!cal) return;
    cal.i = clamp(i, 0, cal.steps.length - 1);
    var st = cal.steps[cal.i];
    cal.phase = st.key === 'fight' ? 'walkpos' : 'wiggle';
    cal.rec = null; cal.found = -1; cal.holdSince = 0; cal.foundAt = 0;
    cal.stable = null;
    cal.sw = null; cal.swBase = null; cal.swWait = now();
    cal.liveKind = null;
    var real = cal.steps.filter(function (s) { return s.key !== 'intro'; }).length;
    var idx = cal.i - firstRealStep() + 1;
    cal.count.textContent = st.key === 'intro' ? 'Controller calibration' : (cal.full ? '' : 'Fight mode set-up \u00b7 ') + 'Step ' + idx + ' of ' + real;
    cal.title.textContent = st.key === 'intro' ? 'Teach the game your sticks' : st.title;
    while (cal.artWrap.firstChild) cal.artWrap.removeChild(cal.artWrap.firstChild);
    cal.artWrap.appendChild(stickArt(st));
    cal.skip.hidden = !(isStickStep(st) || st.key === 'fight' || st.key === 'test');
    cal.skip.textContent = st.key === 'test' ? 'Start over' : st.key === 'fight' ? 'Skip (use the F key)' : 'Skip this stick';
    cal.next.hidden = false; cal.next.disabled = false;
    if (st.key === 'intro') { cal.next.textContent = 'Start'; }
    else if (st.key === 'test') { cal.next.textContent = 'Save'; }
    else if (st.key === 'centre') { cal.next.textContent = 'Use these centres'; cal.next.disabled = true; }
    else { cal.next.textContent = 'Next'; cal.next.disabled = true; }
    try { (cal.next.disabled ? cal.cancel : cal.next).focus(); } catch (e) { /* ignore */ }
  }
  function calAdvance() {
    if (!cal) return;
    if (cal.i >= cal.steps.length - 1) closeCalibration(true);
    else calGo(cal.i + 1);
  }

  function calNext() {
    if (!cal) return;
    var st = cal.steps[cal.i];
    if (st.key === 'test') { closeCalibration(true); return; }
    if (st.key === 'intro') { calAdvance(); return; }
    if (st.key === 'centre') { calCommitCentre(); return; }
    if (cal.phase === 'done') calAdvance();
  }

  function calCommitCentre() {
    var p = lastPad;
    ['move', 'aimY', 'lean'].forEach(function (r) {
      var d = cal.draft[r];
      if (p) d.centre = clamp(axisValue(p, d.axis), -0.3, 0.3);
    });
    calAdvance();
  }

  function clearLive() { while (cal.live.firstChild) cal.live.removeChild(cal.live.firstChild); }

  function axisTag(j) {
    var tag = '';
    ROLES.forEach(function (r) { if (cal.draft[r].axis === j && roleKnown(r)) tag = ROLE_NAME[r]; });
    var f = cal.draft.fight;
    if (!tag && f.kind === 'axis' && f.index === j && roleKnown('fight')) tag = 'Fight switch';
    return tag;
  }

  // Live bars for every axis; the one being taught is highlighted with its recorded range.
  function calBars(pad, hi) {
    var n = pad && pad.axes ? pad.axes.length : 0;
    if (cal.liveKind !== 'bars' + n) {
      cal.liveKind = 'bars' + n;
      clearLive();
      cal.bars = [];
      if (!n) { cal.live.appendChild(el('p', 'si-cal-sub', 'No controller seen yet: press a button or move a stick on it.')); }
      for (var i = 0; i < n; i++) {
        var row = el('div', 'si-cal-row');
        var lab = el('span', 'si-cal-lab', 'Axis ' + i);
        var tr = el('span', 'si-cal-track');
        var rng = el('i', 'si-cal-rng'), mk = el('b', 'si-cal-mk');
        tr.appendChild(rng); tr.appendChild(mk);
        var val = el('span', 'si-cal-val', '');
        row.appendChild(lab); row.appendChild(tr); row.appendChild(val);
        cal.live.appendChild(row);
        cal.bars.push({ row: row, lab: lab, rng: rng, mk: mk, val: val });
      }
    }
    for (var j = 0; j < n; j++) {
      var b = cal.bars[j], v = clamp(axisValue(pad, j), -1, 1);
      b.mk.style.left = ((v + 1) * 50) + '%';
      setText(b.val, (v >= 0 ? '+' : '\u2212') + Math.abs(v).toFixed(2));
      var tag = axisTag(j);
      setText(b.lab, 'Axis ' + j + (tag ? ' \u00b7 ' + tag : ''));
      var on = j === hi;
      b.row.classList.toggle('on', on);
      if (on && cal.rec) {
        var lo = clamp(cal.rec.min[j], -1, 1), up = clamp(cal.rec.max[j], -1, 1);
        b.rng.style.left = ((lo + 1) * 50) + '%'; b.rng.style.width = ((up - lo) * 50) + '%';
      } else { b.rng.style.width = '0'; }
    }
  }

  function calStep() {
    if (!cal) return;
    var pad = lastPad, st = cal.steps[cal.i], t = now();
    var hi = -1;
    if (st.key === 'intro') {
      setText(cal.say, pad ? 'Found: ' + String(pad.id || 'controller') : 'Press a button or move a stick on your controller.');
      setText(cal.sub, 'You will move each stick and flip your fight switch when asked. Takes about a minute. The ragdoll stands still meanwhile.');
      cal.next.disabled = !pad;
    } else if (isStickStep(st)) {
      if (!pad) { setText(cal.say, 'Controller not seen: press a button on it.'); calBars(null, -1); return; }
      var n = pad.axes ? pad.axes.length : 0;
      if (!cal.rec || cal.rec.min.length !== n) {
        cal.rec = { min: [], max: [], start: t };
        for (var i = 0; i < n; i++) { var v0 = axisValue(pad, i); cal.rec.min.push(v0); cal.rec.max.push(v0); }
      }
      for (var k = 0; k < n; k++) {
        var v = axisValue(pad, k);
        if (v < cal.rec.min[k]) cal.rec.min[k] = v;
        if (v > cal.rec.max[k]) cal.rec.max[k] = v;
      }
      var taken = takenAxes(st.key);
      var best = -1, bestR = 0;
      for (var a = 0; a < n; a++) {
        if (taken.indexOf(a) >= 0) continue;
        var r = cal.rec.max[a] - cal.rec.min[a];
        if (r > bestR) { bestR = r; best = a; }
      }
      hi = best;
      if (cal.phase === 'wiggle') {
        setText(cal.say, st.wiggle);
        setText(cal.sub, bestR > 0.4 ? 'Seeing it on axis ' + best + '\u2026 keep going, all the way to both ends.' : 'Waiting for movement\u2026');
        if (bestR >= 1.2) {
          if (!cal.foundAt || cal.found !== best) { cal.found = best; cal.foundAt = t; }
          if (t - cal.foundAt > 700) { cal.phase = 'tomid'; cal.holdSince = 0; }
        }
      } else if (cal.phase === 'tomid') {
        // Ask for the middle first, so a stick resting at one end can't be mistaken for the held direction.
        hi = cal.found;
        var lo0 = cal.rec.min[hi], up0 = cal.rec.max[hi], mid0 = (lo0 + up0) / 2, half0 = (up0 - lo0) / 2;
        var cur0 = axisValue(pad, hi);
        setText(cal.say, st.stick === 'left' && st.axis === 'y' ? 'Put the LEFT stick in the MIDDLE.' : 'Let the ' + st.stick.toUpperCase() + ' stick go back to the middle.');
        setText(cal.sub, 'Next you will push it one way so the game learns which way is which.');
        if (Math.abs(cur0 - mid0) < half0 * 0.35) {
          if (!cal.holdSince) cal.holdSince = t;
          if (t - cal.holdSince > 300) { cal.phase = 'hold'; cal.holdSince = 0; }
        } else cal.holdSince = 0;
      } else if (cal.phase === 'hold') {
        hi = cal.found;
        var lo = cal.rec.min[hi], up = cal.rec.max[hi], mid = (lo + up) / 2, half = (up - lo) / 2;
        var cur = axisValue(pad, hi);
        setText(cal.say, st.hold);
        setText(cal.sub, 'So the game knows which way is which.');
        if (Math.abs(cur - mid) > half * 0.7) {
          if (!cal.holdSince) cal.holdSince = t;
          if (t - cal.holdSince > 400) {
            var d = cal.draft[st.key];
            d.axis = hi; d.min = lo; d.max = up;
            d.invert = cur < mid;          // held RIGHT/UP should read positive
            if (st.key !== 'height') d.centre = 0;
            cal.phase = 'done';
            cal.next.disabled = false;
            try { cal.next.focus(); } catch (e) { /* ignore */ }
          }
        } else cal.holdSince = 0;
      } else {
        hi = cal.draft[st.key].axis;
        setText(cal.say, 'Got it: axis ' + hi + (cal.draft[st.key].invert ? ' (reversed)' : '') + '.');
        setText(cal.sub, 'Press Next.');
      }
    } else if (st.key === 'fight') {
      calSwitchStep(pad, t);
      return;
    } else if (st.key === 'centre') {
      setText(cal.say, 'Let go of both sticks. Leave the left stick\'s up/down wherever it is.');
      if (pad) {
        var ax = [cal.draft.move.axis, cal.draft.aimY.axis, cal.draft.lean.axis];
        var vals = ax.map(function (q) { return axisValue(pad, q); });
        if (!cal.stable) cal.stable = { vals: vals, since: t };
        var moved = vals.some(function (q, ii) { return Math.abs(q - cal.stable.vals[ii]) > 0.01; });
        if (moved) { cal.stable.vals = vals; cal.stable.since = t; }
        var still = t - cal.stable.since;
        var near = vals.every(function (q) { return Math.abs(q) < 0.3; });
        setText(cal.sub, !near ? 'A stick is still pushed: let it spring back to the middle.' : still > 600 ? 'Sticks are still. Saving the middle positions\u2026' : 'Hold still\u2026');
        cal.next.disabled = !near;
        if (near && still > 900) { calCommitCentre(); return; }
      }
    } else if (st.key === 'test') {
      setText(cal.say, 'Try it: the dots follow the sticks (up = up, right = right).');
      setText(cal.sub, 'Something going the wrong way? Press its Flip button below. Save keeps it; Cancel keeps your old settings.');
      calPreview(pad);
      return;
    }
    calBars(pad, hi);
  }

  // ---- fight switch step ----
  function stickAxes() { return [cal.draft.move.axis, cal.draft.aimY.axis, cal.draft.lean.axis, cal.draft.height.axis]; }
  function swSnapshot(pad) {
    var n = pad && pad.axes ? pad.axes.length : 0, sticks = stickAxes(), axes = [], a = [], b = [];
    for (var i = 0; i < n; i++) if (sticks.indexOf(i) < 0) { axes.push(i); a.push(axisValue(pad, i)); }
    var nb = pad && pad.buttons ? pad.buttons.length : 0;
    for (var j = 0; j < nb; j++) b.push(buttonPressed(pad, j));
    return { axes: axes, a: a, b: b };
  }
  function swSame(s1, s2, tol) {
    if (!s1 || !s2 || s1.a.length !== s2.a.length || s1.b.length !== s2.b.length) return false;
    for (var i = 0; i < s1.a.length; i++) if (Math.abs(s1.a[i] - s2.a[i]) > tol) return false;
    for (var j = 0; j < s1.b.length; j++) if (s1.b[j] !== s2.b[j]) return false;
    return true;
  }
  // What changed since the WALK snapshot: the axis with the biggest jump (>= 0.5), and the buttons that flipped.
  function swDiff(base, cur) {
    var d = { axis: -1, delta: 0, buttons: [] };
    if (!base || !cur || base.a.length !== cur.a.length) return d;
    for (var i = 0; i < cur.a.length; i++) {
      var dd = Math.abs(cur.a[i] - base.a[i]);
      if (dd >= 0.5 && dd > d.delta) { d.delta = dd; d.axis = cur.axes[i]; }
    }
    for (var j = 0; j < Math.min(base.b.length, cur.b.length); j++) if (base.b[j] !== cur.b[j]) d.buttons.push(j);
    return d;
  }
  function r3(v) { return Math.round(v * 1000) / 1000; }

  function calSwitchStep(pad, t) {
    if (!pad) {
      setText(cal.say, 'Controller not seen: press a button on it.');
      setText(cal.sub, '');
      calSwitchLive(null, null, null);
      return;
    }
    var snap = swSnapshot(pad), diff = null;
    if (cal.phase === 'walkpos') {
      setText(cal.say, 'Put the switch you want for fight mode in its WALK position.');
      setText(cal.sub, 'Any switch on top of the radio. Leave it there for a moment\u2026');
      if (!cal.sw || !swSame(cal.sw.snap, snap, 0.05)) cal.sw = { snap: snap, since: t };
      else if (t - cal.sw.since >= 400) { cal.swBase = snap; cal.phase = 'fightpos'; cal.sw = null; cal.swWait = t; }
    } else if (cal.phase === 'fightpos') {
      setText(cal.say, 'Now flip it to the FIGHT position.');
      diff = swDiff(cal.swBase, snap);
      if (diff.axis >= 0 || diff.buttons.length) {
        setText(cal.sub, 'Seen it\u2026 leave it there.');
        if (!cal.sw || !swSame(cal.sw.snap, snap, 0.05)) cal.sw = { snap: snap, since: t };
        else if (t - cal.sw.since >= 300) {
          var f;
          if (diff.axis >= 0) {
            var k = cal.swBase.axes.indexOf(diff.axis);
            f = { kind: 'axis', index: diff.axis, onValue: r3(snap.a[k]), offValue: r3(cal.swBase.a[k]) };
          } else {
            var pick = -1;
            diff.buttons.forEach(function (j) { if (pick < 0 && snap.b[j]) pick = j; });   // prefer the one now pressed
            if (pick < 0) pick = diff.buttons[0];
            f = { kind: 'button', index: pick, onValue: snap.b[pick], offValue: !snap.b[pick] };
          }
          cal.draft.fight = f;
          cal.phase = 'done';
          cal.next.disabled = false;
          try { cal.next.focus(); } catch (e) { /* ignore */ }
        }
      } else {
        cal.sw = null;
        setText(cal.sub, t - cal.swWait > 5000
          ? 'Nothing has changed yet. Flip it all the way, or try another switch. If nothing below reacts, the radio isn\u2019t sending that switch over USB: press Skip and use the F key.'
          : 'Waiting for a switch to change\u2026');
      }
    } else {
      var fd = cal.draft.fight;
      setText(cal.say, 'Got it: switch on ' + switchName(fd) + '.');
      setText(cal.sub, 'Flip it back and forth to test, then press Next. Wrong switch? Press Redo.');
    }
    setText(cal.skip, cal.phase === 'done' ? 'Redo' : 'Skip (use the F key)');
    calSwitchLive(pad, snap, diff);
  }

  // Live view for the switch step: the non-stick axes as bars, the buttons as a grid, and (once found)
  // a big WALK / FIGHT indicator.
  function calSwitchLive(pad, snap, diff) {
    var nAx = snap ? snap.axes.length : 0, nb = snap ? snap.b.length : 0;
    var kind = 'switch:' + (snap ? snap.axes.join(',') : 'none') + ':' + nb;
    if (cal.liveKind !== kind) {
      cal.liveKind = kind;
      clearLive();
      var pillWrap = el('div', 'si-cal-pillwrap');
      var pill = el('span', 'si-cal-pill', 'WALK');
      pillWrap.appendChild(pill);
      var pillTxt = el('span', 'si-cal-sub', '');
      pillTxt.style.margin = '0';
      pillWrap.appendChild(pillTxt);
      cal.live.appendChild(pillWrap);
      var rows = [], cells = [];
      if (!snap) cal.live.appendChild(el('p', 'si-cal-sub', 'No controller seen yet: press a button or move a stick on it.'));
      if (nAx) {
        cal.live.appendChild(el('p', 'si-cal-h', 'Switches and knobs that show up as axes'));
        snap.axes.forEach(function (ai) {
          var row = el('div', 'si-cal-row');
          var lab = el('span', 'si-cal-lab', 'Axis ' + ai);
          var tr = el('span', 'si-cal-track');
          var mk = el('b', 'si-cal-mk');
          tr.appendChild(mk);
          var val = el('span', 'si-cal-val', '');
          row.appendChild(lab); row.appendChild(tr); row.appendChild(val);
          cal.live.appendChild(row);
          rows.push({ ai: ai, row: row, lab: lab, mk: mk, val: val });
        });
      }
      if (nb) {
        cal.live.appendChild(el('p', 'si-cal-h', 'Buttons (lit = on)'));
        var grid = el('div', 'si-cal-grid');
        for (var j = 0; j < nb; j++) { var cell = el('span', 'si-cal-bt', String(j)); grid.appendChild(cell); cells.push(cell); }
        cal.live.appendChild(grid);
      }
      if (snap && !nAx && !nb) cal.live.appendChild(el('p', 'si-cal-sub', 'This controller shows no axes or buttons apart from the sticks. Press Skip and use the F key.'));
      cal.sl = { pillWrap: pillWrap, pill: pill, pillTxt: pillTxt, rows: rows, cells: cells };
    }
    var sl = cal.sl, f = cal.draft.fight, done = cal.phase === 'done';
    sl.pillWrap.hidden = !done;
    if (done && pad) {
      var on = switchOn(pad, f);
      setText(sl.pill, on ? 'FIGHT' : 'WALK');
      sl.pill.classList.toggle('on', on);
      setText(sl.pillTxt, 'Live: flip the switch and watch this change.');
    }
    if (!snap) return;
    sl.rows.forEach(function (rw, k) {
      var v = clamp(snap.a[k], -1, 1);
      rw.mk.style.left = ((v + 1) * 50) + '%';
      setText(rw.val, (v >= 0 ? '+' : '\u2212') + Math.abs(v).toFixed(2));
      var chosen = done ? (f.kind === 'axis' && f.index === rw.ai) : !!(diff && diff.axis === rw.ai);
      rw.row.classList.toggle('on', chosen);
      setText(rw.lab, 'Axis ' + rw.ai + (done && chosen ? ' \u00b7 fight' : ''));
    });
    sl.cells.forEach(function (cell, j) {
      cell.classList.toggle('on', !!snap.b[j]);
      var hit = done ? (f.kind === 'button' && f.index === j) : !!(diff && diff.axis < 0 && diff.buttons.indexOf(j) >= 0);
      cell.classList.toggle('hit', hit);
    });
  }

  function calPreview(pad) {
    if (cal.liveKind !== 'test') {
      cal.liveKind = 'test';
      clearLive();
      var wrap = el('div', 'si-cal-test');
      var sp = el('div', 'si-cal-speed'), spf = el('i'); sp.appendChild(spf);
      var spl = el('p', 'si-cal-sub', '');
      var rbox = el('div', 'si-cal-box'), rdot = el('b');
      rbox.appendChild(rdot);
      var box = el('div', 'si-cal-box'), dot = el('b');
      box.appendChild(dot);
      var col = el('div');
      col.appendChild(el('p', 'si-cal-lab', 'Right stick: speed \u2194, punch aim \u2195'));
      col.appendChild(sp); col.appendChild(spl); col.appendChild(rbox);
      var col2 = el('div'); col2.appendChild(el('p', 'si-cal-lab', 'Left stick: centre of mass')); col2.appendChild(box);
      wrap.appendChild(col); wrap.appendChild(col2);
      cal.live.appendChild(wrap);
      var fl = el('p', 'si-cal-sub si-cal-fl');
      var fpill = el('span', 'si-cal-pill sm', 'WALK');
      var ftxt = el('span', null, '');
      fl.appendChild(fpill); fl.appendChild(ftxt);
      cal.live.appendChild(fl);
      var flips = el('div', 'si-cal-flips');
      [['move', 'Flip speed direction'], ['aimY', 'Flip punch up/down'], ['height', 'Flip crouch up/down'], ['lean', 'Flip lean left/right']].forEach(function (fp) {
        var fb = el('button', 'si-btn', fp[1]);
        fb.type = 'button';
        var paint = function () {
          var on = !!cal.draft[fp[0]].invert;
          fb.setAttribute('aria-pressed', on ? 'true' : 'false');
          fb.textContent = fp[1] + (on ? ' \u2713' : '');
        };
        paint();
        fb.addEventListener('click', function () { cal.draft[fp[0]].invert = !cal.draft[fp[0]].invert; paint(); });
        flips.appendChild(fb);
      });
      cal.live.appendChild(flips);
      cal.prev = { fill: spf, txt: spl, dot: dot, rdot: rdot, fpill: fpill, ftxt: ftxt };
    }
    var d = cal.draft, mx = 0, ay = 0, lx = 0, hy = 0;
    if (pad) {
      mx = remap(calibrate(axisValue(pad, d.move.axis), d.move), DEADZONE);
      ay = remap(calibrate(axisValue(pad, d.aimY.axis), d.aimY), AIM_DEADZONE);
      lx = remap(calibrate(axisValue(pad, d.lean.axis), d.lean), COM_DEADZONE);
      hy = heightValue(axisValue(pad, d.height.axis), d.height);
    }
    cal.prev.fill.style.left = (mx < 0 ? (1 + mx) * 50 : 50) + '%';
    cal.prev.fill.style.width = Math.abs(mx) * 50 + '%';
    setText(cal.prev.txt, (mx === 0 ? 'Standing' : (mx < 0 ? '\u2190 ' : '\u2192 ') + Math.round(Math.abs(mx) * 100) + '%'));
    cal.prev.rdot.style.left = 'calc(9px + ' + ((mx + 1) / 2).toFixed(4) + ' * (100% - 18px))';
    cal.prev.rdot.style.top = 'calc(9px + ' + ((1 - ay) / 2).toFixed(4) + ' * (100% - 18px))';
    cal.prev.dot.style.left = 'calc(9px + ' + ((lx + 1) / 2).toFixed(4) + ' * (100% - 18px))';
    cal.prev.dot.style.top = 'calc(9px + ' + ((1 - hy) / 2).toFixed(4) + ' * (100% - 18px))';
    var fset = switchIsSet(d.fight), fon = fset && pad ? switchOn(pad, d.fight) : false;
    cal.prev.fpill.hidden = !fset;
    setText(cal.prev.fpill, fon ? 'FIGHT' : 'WALK');
    cal.prev.fpill.classList.toggle('on', fon);
    setText(cal.prev.ftxt, fset ? 'Fight switch (' + switchName(d.fight) + ')' : 'No fight switch: the F key switches walk / fight.');
  }

  // The panel's live readouts don't need the game's frame rate: ~20 Hz is plenty and leaves slow devices more
  // time to draw the game. Full rate while calibrating or detecting an axis, which sample the sticks here.
  var lastPanelT = -1e9;
  function loop(ts) {
    var t = typeof ts === 'number' ? ts : now();
    if (cal || detect || !(t - lastPanelT < 48)) {
      lastPanelT = t;
      try { render(); } catch (e) { /* never let the panel break the game */ if (window.console) console.error(e); }
    }
    window.requestAnimationFrame(loop);
  }

  var loaded = false, inited = false;
  function ensureLoaded() {
    if (loaded) return;
    loaded = true;
    load();
    window.addEventListener('keydown', function (e) { onKey(e, true); });
    window.addEventListener('keyup', function (e) { onKey(e, false); });
    window.addEventListener('blur', clearKeys);
    window.addEventListener('gamepadconnected', function () { flash('Radio detected.'); });
  }
  function init(mountEl) {
    ensureLoaded();
    if (inited) return;
    if (mountEl && mountEl.appendChild) {
      inited = true;
      ui = buildUI(mountEl);
      syncControls();
      window.requestAnimationFrame(loop);
    }
  }

  // Settings and keys work even if read() is called before init().
  ensureLoaded();

  window.StickInput = {
    DEADZONE: DEADZONE,
    COM_DEADZONE: COM_DEADZONE,
    RUN_AT: RUN_AT,
    JUMP: { LOAD_Y: JUMP_LOAD_Y, RISE: JUMP_RISE, TOP_Y: JUMP_TOP_Y, WINDOW_MS: JUMP_WINDOW_MS },
    PUNCH: { BACK: P_BACK, FWD: P_FWD, REARM: P_REARM, DIP: P_DIP, RISE: P_RISE, TRANSIT_MAX_MS: P_TRANSIT_MAX_MS,
             TRANSIT_FULL_MS: P_TRANSIT_FULL_MS, JAB_FROM: P_JAB_FROM, JAB_MS: P_JAB_MS, SETTLE_MS: P_SETTLE_MS,
             THROW_FULL_MS: P_THROW_FULL_MS, THROW_MAX_MS: P_THROW_MAX_MS, CORNER_Y: P_CORNER_Y, HOLD_MS: P_HOLD_MS },
    init: init,
    read: read,
    setFacing: setFacing,
    // calibrate() opens the full wizard; calibrate({ steps: ['aimY', 'fight', 'centre', 'test'] }) only those steps.
    calibrate: function (opts) { openCalibration(opts && Array.isArray(opts.steps) ? opts : undefined); }
  };
})();
