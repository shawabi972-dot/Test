/* input.js — RadioMaster TX12 two-stick input for the ragdoll walker (contract v2).
 * Plain script, no libraries. Defines window.StickInput (see CONTRACT.md).
 *
 * Three roles, each on a pickable axis:
 *   Move   (default axis 0, right stick X, self-centring)  -> move.x, continuous travel speed
 *   Lean   (default axis 3, left stick X,  self-centring)  -> com.x, centre of mass left/right
 *   Height (default axis 2, throttle,      no spring)      -> com.y, crouch (-1) .. normal (0) .. tall (+1)
 */
(function () {
  'use strict';

  var DEADZONE = 0.08;       // move deadzone (remapped so output is continuous)
  var COM_DEADZONE = 0.05;   // lean deadzone (remapped the same way)
  var HEIGHT_SNAP = 0.03;    // |height| below this snaps to exactly 0
  var RUN_AT = 0.6;          // |move.x| at or above this => mode "run" (label only)
  var SMOOTH_MS = 40;        // light smoothing on the self-centring axes
  var STORE_KEY = 'ragdoll-stick-v2';
  var OLD_KEY = 'ragdoll-stick-v1';
  var DETECT_MS = 2000;
  var PREFERRED = /radiomaster|tx12|opentx|edgetx|1209/i;
  var ROLES = ['move', 'lean', 'height'];
  var ROLE_NAME = { move: 'Move', lean: 'Lean', height: 'Height' };
  var DEFAULTS = { move: 0, lean: 3, height: 2 };

  var settings = {
    padId: '',                  // '' = auto (the controller you last moved), else a gamepad id
    move: { axis: 0, invert: false, centre: 0 },
    lean: { axis: 3, invert: false, centre: 0 },
    height: { axis: 2, invert: false }
  };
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

  // ---------- persistence ----------
  function applyRole(role, s) {
    if (!s || typeof s !== 'object') return;
    var r = settings[role];
    if (validAxis(s.axis)) r.axis = Math.floor(s.axis);
    if (typeof s.invert === 'boolean') r.invert = s.invert;
    if (role !== 'height' && typeof s.centre === 'number' && isFinite(s.centre)) r.centre = clamp(s.centre, -0.5, 0.5);
  }
  function load() {
    var raw = null;
    try { raw = window.localStorage.getItem(STORE_KEY); } catch (e) { return; }
    try {
      if (raw) {
        var s = JSON.parse(raw);
        if (s && typeof s === 'object') {
          ROLES.forEach(function (r) { applyRole(r, s[r]); });
          if (typeof s.padId === 'string') settings.padId = s.padId.slice(0, 200);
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
      window.localStorage.setItem(STORE_KEY, JSON.stringify({
        v: 2,
        padId: settings.padId,
        move: { axis: settings.move.axis, invert: settings.move.invert, centre: settings.move.centre },
        lean: { axis: settings.lean.axis, invert: settings.lean.invert, centre: settings.lean.centre },
        height: { axis: settings.height.axis, invert: settings.height.invert }
      }));
    } catch (e) { /* ignore */ }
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

  // Axis actually read for a role (Move falls back to axis 0 like v1 if the saved axis is missing).
  function roleAxis(pad, role) {
    var ax = settings[role].axis;
    if (role === 'move' && pad && pad.axes && pad.axes.length && ax >= pad.axes.length) ax = 0;
    return ax;
  }

  // Centre-calibrate and rescale so each side still reaches +-1.
  function calibrate(raw, c, invert) {
    var v;
    if (raw >= c) v = (1 - c) > 1e-6 ? (raw - c) / (1 - c) : 0;
    else v = (1 + c) > 1e-6 ? (raw - c) / (1 + c) : 0;
    v = clamp(v, -1, 1);
    return invert ? -v : v;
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
  function onKey(e, down) {
    // Presses from form controls are ignored; releases are always honoured so a key never sticks.
    if (down && isFormTarget(e.target)) return;
    if (down && (e.ctrlKey || e.metaKey || e.altKey)) return;
    var c = e.code || '', k = e.key || '';
    var handled = true;
    if (c === 'ArrowLeft' || k === 'ArrowLeft') keys.left = down;
    else if (c === 'ArrowRight' || k === 'ArrowRight') keys.right = down;
    else if (c === 'KeyW' || (!c && (k === 'w' || k === 'W'))) keys.up = down;
    else if (c === 'KeyS' || (!c && (k === 's' || k === 'S'))) keys.down = down;
    else if (c === 'KeyA' || (!c && (k === 'a' || k === 'A'))) keys.leanL = down;
    else if (c === 'KeyD' || (!c && (k === 'd' || k === 'D'))) keys.leanR = down;
    else if (k === 'Shift') { keys.shift = down; handled = false; }
    else handled = false;
    if (typeof e.shiftKey === 'boolean' && k !== 'Shift') keys.shift = e.shiftKey;
    if (handled && down && (k === 'ArrowLeft' || k === 'ArrowRight') && e.preventDefault) e.preventDefault();
  }
  function clearKeys() {
    keys.left = keys.right = keys.shift = keys.up = keys.down = keys.leanL = keys.leanR = false;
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
      var mv = smoothed('move', calibrate(mRaw, m.centre, m.invert), 'pad:' + pad.index + ':' + mAx + ':' + m.invert);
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
      var lv = smoothed('lean', calibrate(axisValue(pad, lAx), l.centre, l.invert), 'pad:' + pad.index + ':' + lAx + ':' + l.invert);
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
      var hv = clamp(axisValue(pad, hAx), -1, 1);
      if (settings.height.invert) hv = -hv;
      if (Math.abs(hv) < HEIGHT_SNAP) hv = 0;
      out.com.axisY = hAx; out.com.y = hv;
    } else if (out.source === 'keyboard') {
      out.com.y = kbHeight();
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
    '.si-read b{font-weight:700}'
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
    invLabel.appendChild(document.createTextNode('Invert'));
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
    devSel.addEventListener('change', function () {
      settings.padId = devSel.value === '__auto' ? '' : devSel.value;
      save();
      resetSmooth('move', 0, 'none'); resetSmooth('lean', 0, 'none');
      flash(settings.padId ? 'Using the controller you picked.' : 'Auto: using whichever controller you move.');
    });

    var roles = {};

    // Move
    var gMove = el('div', 'si-group');
    groupHeader(gMove, 'Move', 'right stick left/right: speed');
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

    panel.appendChild(el('p', 'si-keys', 'No radio: \u2190/\u2192 move (Shift = faster), W/S up/crouch, A/D lean (Shift = harder)'));
    mount.appendChild(panel);

    return { panel: panel, status: status, hint: hint, note: noteEl, devSel: devSel, devSig: null, roles: roles, bar: bar, fill: fill,
      mode: modeEl, padBox: pad, dot: dot, readout: readout, axisCount: -1, mapping: null, lastOpts: 0 };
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

  function loop() {
    try { render(); } catch (e) { /* never let the panel break the game */ if (window.console) console.error(e); }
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
    init: init,
    read: read
  };
})();
