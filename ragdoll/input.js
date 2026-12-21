/* input.js — RadioMaster TX12 stick input for the ragdoll walker.
 * Plain script, no libraries. Defines window.StickInput (see CONTRACT.md).
 */
(function () {
  'use strict';

  var DEADZONE = 0.12;   // |x| below this => idle
  var RUN_AT = 0.8;      // |x| at or above this => run
  var SMOOTH_MS = 40;    // exponential smoothing time constant
  var STORE_KEY = 'ragdoll-stick-v1';
  var DETECT_MS = 2000;
  var PREFERRED = /radiomaster|tx12|opentx|edgetx|1209/i;

  var settings = { axis: 0, invert: false, centre: 0 };
  var blocked = false;          // navigator.getGamepads threw (sandboxed iframe etc.)
  var keys = { left: false, right: false, shift: false };
  var smooth = { value: 0, t: 0, key: '' };
  var detect = null;            // { start, first[], min[], max[] }
  var settle = null;            // { axis, start, last, stableSince }
  var lastPad = null;
  var ui = null;
  var note = '';                // transient message shown under the status line
  var noteUntil = 0;

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function now() { return (window.performance && performance.now) ? performance.now() : Date.now(); }

  // ---------- persistence ----------
  function load() {
    try {
      var raw = window.localStorage.getItem(STORE_KEY);
      if (!raw) return;
      var s = JSON.parse(raw);
      if (s && typeof s === 'object') {
        if (typeof s.axis === 'number' && s.axis >= 0 && s.axis < 64) settings.axis = Math.floor(s.axis);
        if (typeof s.invert === 'boolean') settings.invert = s.invert;
        if (typeof s.centre === 'number' && isFinite(s.centre)) settings.centre = clamp(s.centre, -0.5, 0.5);
      }
    } catch (e) { /* storage unavailable or corrupt: keep defaults */ }
  }
  function save() {
    try { window.localStorage.setItem(STORE_KEY, JSON.stringify(settings)); } catch (e) { /* ignore */ }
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
    if (!pads) return null;
    var first = null;
    for (var i = 0; i < pads.length; i++) {
      var p = pads[i];
      if (!p || p.connected === false) continue;
      if (PREFERRED.test(p.id || '')) return p;
      if (!first) first = p;
    }
    return first;
  }

  function axisValue(pad, i) {
    if (!pad || !pad.axes || i < 0 || i >= pad.axes.length) return 0;
    var v = Number(pad.axes[i]);
    return isFinite(v) ? v : 0;
  }

  // Centre-calibrate and rescale so each side still reaches +-1.
  function calibrate(raw) {
    var c = settings.centre;
    var v;
    if (raw >= c) v = (1 - c) > 1e-6 ? (raw - c) / (1 - c) : 0;
    else v = (1 + c) > 1e-6 ? (raw - c) / (1 + c) : 0;
    v = clamp(v, -1, 1);
    return settings.invert ? -v : v;
  }

  function applyDeadzone(v) { return Math.abs(v) < DEADZONE ? 0 : v; }
  function modeOf(x) {
    var a = Math.abs(x);
    if (a < DEADZONE) return 'idle';
    return a >= RUN_AT ? 'run' : 'walk';
  }

  function smoothed(target, key) {
    var t = now();
    var dt = t - smooth.t;
    if (key !== smooth.key || !(dt >= 0) || dt > 250) {
      smooth.value = target;              // snap on source/axis change or long gap
    } else if (dt > 0) {
      var a = 1 - Math.exp(-dt / SMOOTH_MS);
      smooth.value += (target - smooth.value) * a;
      if (Math.abs(target - smooth.value) < 0.002) smooth.value = target;
    }
    smooth.t = t;
    smooth.key = key;
    return smooth.value;
  }

  function keyX() {
    if (keys.left === keys.right) return 0;
    var mag = keys.shift ? 1 : 0.5;
    return keys.left ? -mag : mag;
  }
  function keyHeld() { return keys.left || keys.right; }

  // ---------- public read ----------
  function read() {
    var pad = findPad();
    lastPad = pad;
    var out;
    if (keyHeld() || (!pad && !blocked)) {
      var kx = keyX();
      smooth.key = 'kb'; smooth.value = kx; smooth.t = now();
      out = { connected: true, source: 'keyboard', id: 'Keyboard', axis: -1, x: kx };
    } else if (!pad) {
      smooth.key = 'none'; smooth.value = 0; smooth.t = now();
      out = { connected: false, source: 'none', id: '', axis: -1, x: 0 };
    } else {
      var ax = settings.axis;
      if (pad.axes && pad.axes.length && ax >= pad.axes.length) ax = 0;
      var v = smoothed(calibrate(axisValue(pad, ax)), 'pad:' + pad.index + ':' + ax + ':' + settings.invert);
      out = { connected: true, source: 'gamepad', id: String(pad.id || 'Gamepad'), axis: ax, x: applyDeadzone(v) };
    }
    out.x = clamp(out.x, -1, 1);
    if (out.x === 0) out.x = 0;   // no -0
    out.mode = modeOf(out.x);
    out.speed = out.mode === 'idle' ? 0 : Math.abs(out.x);
    return out;
  }

  // ---------- keyboard ----------
  function isFormTarget(t) {
    if (!t || !t.tagName) return false;
    var tag = t.tagName.toUpperCase();
    return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON' || t.isContentEditable;
  }
  function onKey(e, down) {
    if (isFormTarget(e.target)) return;
    var c = e.code, k = e.key;
    var handled = true;
    if (c === 'ArrowLeft' || c === 'KeyA' || k === 'ArrowLeft' || k === 'a' || k === 'A') keys.left = down;
    else if (c === 'ArrowRight' || c === 'KeyD' || k === 'ArrowRight' || k === 'd' || k === 'D') keys.right = down;
    else if (k === 'Shift') { keys.shift = down; handled = false; }
    else handled = false;
    if (typeof e.shiftKey === 'boolean' && k !== 'Shift') keys.shift = e.shiftKey;
    if (handled && (k === 'ArrowLeft' || k === 'ArrowRight') && e.preventDefault) e.preventDefault();
  }
  function clearKeys() { keys.left = keys.right = keys.shift = false; }

  // ---------- calibration / detection ----------
  function setCentreFrom(pad, ax, force) {
    var v = axisValue(pad, ax);
    if (force || Math.abs(v) < 0.3) { settings.centre = clamp(v, -0.3, 0.3); return true; }
    return false;
  }

  function selectAxis(ax, fromUser) {
    settings.axis = ax;
    var pad = lastPad || findPad();
    if (pad) {
      if (!setCentreFrom(pad, ax, false)) settings.centre = 0;
    }
    save();
    if (fromUser) flash('Using axis ' + ax + '. Leave the stick centred, or press Set centre.');
    syncControls();
  }

  function startDetect() {
    var pad = lastPad || findPad();
    if (!pad || !pad.axes || !pad.axes.length) {
      flash(blocked ? 'Controller access is blocked here.' : 'No radio seen yet: move a stick on the TX12 first, then try again.');
      return;
    }
    var n = pad.axes.length, first = [], min = [], max = [];
    for (var i = 0; i < n; i++) { var v = axisValue(pad, i); first.push(v); min.push(v); max.push(v); }
    detect = { start: now(), first: first, min: min, max: max };
    settle = null;
  }

  function detectStep(pad) {
    if (!detect || !pad) return;
    var n = Math.min(pad.axes.length, detect.first.length);
    for (var i = 0; i < n; i++) {
      var v = axisValue(pad, i);
      if (v < detect.min[i]) detect.min[i] = v;
      if (v > detect.max[i]) detect.max[i] = v;
    }
    if (now() - detect.start < DETECT_MS) return;
    var best = -1, bestScore = 0;
    for (var j = 0; j < n; j++) {
      var range = detect.max[j] - detect.min[j];
      var up = detect.max[j] - detect.first[j], down = detect.first[j] - detect.min[j];
      var atEnd = Math.abs(detect.first[j]) > 0.8;
      var twoWay = up > 0.15 && down > 0.15;
      // A self-centring stick moved left AND right is what we want; an axis resting at an end
      // (throttle at -1) that only moved one way is heavily penalised.
      var score = range * (twoWay ? 1 : (atEnd ? 0.1 : 0.5));
      if (score > bestScore) { bestScore = score; best = j; }
    }
    detect = null;
    if (best < 0 || bestScore < 0.3) {
      flash('No left/right movement seen. Click Detect stick, then wiggle the stick all the way left and right.');
      return;
    }
    settings.axis = best;
    settings.centre = 0;
    save();
    settle = { axis: best, start: now(), last: axisValue(pad, best), stableSince: now() };
    flash('Found axis ' + best + '. Now let go of the stick so it can find the centre…', 4000);
    syncControls();
  }

  function settleStep(pad) {
    if (!settle || !pad) return;
    var t = now(), v = axisValue(pad, settle.axis);
    if (Math.abs(v - settle.last) > 0.01) settle.stableSince = t;
    settle.last = v;
    if (Math.abs(v) < 0.3 && t - settle.stableSince >= 300) {
      settings.centre = clamp(v, -0.3, 0.3);
      save();
      settle = null;
      flash('Stick set: axis ' + settings.axis + ', centre ' + settings.centre.toFixed(2) + '.');
    } else if (t - settle.start > 6000) {
      settle = null;
      flash('Could not see the stick at rest. Centre it and press Set centre.');
    }
  }

  function flash(msg, ms) { note = msg; noteUntil = now() + (ms || 5000); }

  // ---------- UI ----------
  var CSS = [
    '.si-panel{font:16px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:inherit;',
    'border:1px solid rgba(128,128,128,.5);border-radius:10px;padding:12px;max-width:100%;box-sizing:border-box;',
    'background:rgba(128,128,128,.08)}',
    '.si-panel *{box-sizing:border-box}',
    '.si-status{font-weight:600;margin:0 0 4px;overflow-wrap:anywhere}',
    '.si-hint{font-size:14px;opacity:.8;margin:0 0 8px;overflow-wrap:anywhere}',
    '.si-note{font-size:14px;margin:0 0 8px;min-height:1.4em;overflow-wrap:anywhere}',
    '.si-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 10px}',
    '.si-row label{display:inline-flex;align-items:center;gap:6px;min-height:44px}',
    '.si-select,.si-btn{font:inherit;font-size:16px;min-height:44px;padding:8px 12px;border-radius:8px;',
    'border:1px solid rgba(128,128,128,.7);background:transparent;color:inherit}',
    '.si-select{min-width:0;flex:1 1 180px;max-width:100%}',
    '.si-select option{color:#111;background:#fff}',
    '.si-btn{cursor:pointer;flex:0 0 auto}',
    '.si-btn:hover{background:rgba(128,128,128,.18)}',
    '.si-btn[aria-pressed="true"]{background:rgba(128,128,128,.3)}',
    '.si-check{width:24px;height:24px;margin:0;accent-color:currentColor}',
    '.si-select:focus-visible,.si-btn:focus-visible,.si-check:focus-visible{outline:3px solid currentColor;outline-offset:2px}',
    '.si-barwrap{display:flex;align-items:center;gap:10px}',
    '.si-bar{position:relative;flex:1 1 auto;height:24px;border-radius:6px;background:rgba(128,128,128,.25);overflow:hidden}',
    '.si-fill{position:absolute;top:0;bottom:0;left:50%;width:0;background:currentColor;opacity:.55}',
    '.si-mark{position:absolute;top:0;bottom:0;width:2px;margin-left:-1px;background:currentColor;opacity:.35}',
    '.si-mark.si-run{opacity:.7}',
    '.si-mid{position:absolute;top:0;bottom:0;left:50%;width:2px;margin-left:-1px;background:currentColor;opacity:.8}',
    '.si-mode{min-width:3.5em;font-weight:700;text-align:right}'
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

    var row1 = el('div', 'si-row');
    var selLabel = el('label', 'si-label', 'Stick axis');
    selLabel.setAttribute('for', 'si-axis');
    var sel = el('select', 'si-select');
    sel.id = 'si-axis';
    var detectBtn = el('button', 'si-btn', 'Detect stick');
    detectBtn.type = 'button';
    row1.appendChild(selLabel); row1.appendChild(sel); row1.appendChild(detectBtn);

    var row2 = el('div', 'si-row');
    var centreBtn = el('button', 'si-btn', 'Set centre');
    centreBtn.type = 'button';
    var invLabel = el('label');
    var inv = el('input', 'si-check');
    inv.type = 'checkbox';
    invLabel.appendChild(inv);
    invLabel.appendChild(document.createTextNode('Invert'));
    row2.appendChild(centreBtn); row2.appendChild(invLabel);

    var barWrap = el('div', 'si-barwrap');
    var bar = el('div', 'si-bar');
    bar.setAttribute('role', 'meter');
    bar.setAttribute('aria-label', 'Stick position');
    bar.setAttribute('aria-valuemin', '-1');
    bar.setAttribute('aria-valuemax', '1');
    var fill = el('div', 'si-fill');
    bar.appendChild(fill);
    [-RUN_AT, -DEADZONE, DEADZONE, RUN_AT].forEach(function (m) {
      var mk = el('div', 'si-mark' + (Math.abs(m) === RUN_AT ? ' si-run' : ''));
      mk.style.left = ((m + 1) * 50) + '%';
      bar.appendChild(mk);
    });
    bar.appendChild(el('div', 'si-mid'));
    var modeEl = el('span', 'si-mode', 'Idle');
    barWrap.appendChild(bar); barWrap.appendChild(modeEl);

    panel.appendChild(status); panel.appendChild(hint); panel.appendChild(noteEl);
    panel.appendChild(row1); panel.appendChild(row2); panel.appendChild(barWrap);
    mount.appendChild(panel);

    sel.addEventListener('change', function () {
      var v = parseInt(sel.value, 10);
      if (isFinite(v)) selectAxis(v, true);
    });
    detectBtn.addEventListener('click', function () { startDetect(); });
    centreBtn.addEventListener('click', function () {
      var pad = lastPad || findPad();
      if (!pad) { flash('No radio seen yet: move a stick on the TX12 first.'); return; }
      setCentreFrom(pad, settings.axis, true);
      save();
      flash('Centre set to ' + settings.centre.toFixed(2) + ' on axis ' + settings.axis + '.');
    });
    inv.addEventListener('change', function () { settings.invert = !!inv.checked; save(); });

    return { panel: panel, status: status, hint: hint, note: noteEl, sel: sel, detectBtn: detectBtn,
      centreBtn: centreBtn, inv: inv, bar: bar, fill: fill, mode: modeEl, axisCount: -1, lastOpts: 0 };
  }

  function syncControls() {
    if (!ui) return;
    ui.inv.checked = settings.invert;
    if (ui.sel.options.length > settings.axis) ui.sel.value = String(settings.axis);
  }

  function updateAxisOptions(pad, t) {
    var n = pad && pad.axes ? pad.axes.length : 0;
    if (n !== ui.axisCount) {
      while (ui.sel.firstChild) ui.sel.removeChild(ui.sel.firstChild);
      if (!n) {
        var o = el('option', null, 'Axis ' + settings.axis + ' (no radio yet)');
        o.value = String(settings.axis);
        ui.sel.appendChild(o);
      } else {
        for (var i = 0; i < n; i++) { var op = el('option'); op.value = String(i); ui.sel.appendChild(op); }
      }
      ui.axisCount = n;
      ui.sel.disabled = !n;
      ui.lastOpts = 0;
      syncControls();
    }
    if (n && t - ui.lastOpts > 150) {
      ui.lastOpts = t;
      for (var j = 0; j < n; j++) {
        var v = axisValue(pad, j);
        var txt = 'Axis ' + j + ': ' + (v >= 0 ? '+' : '') + v.toFixed(2) + (j === 0 ? ' (often right stick X)' : j === 3 ? ' (often left stick X)' : '');
        if (ui.sel.options[j].textContent !== txt) ui.sel.options[j].textContent = txt;
      }
    }
  }

  function render() {
    var r = read();
    var pad = lastPad;
    var t = now();
    if (pad) { detectStep(pad); settleStep(pad); }
    updateAxisOptions(pad, t);

    var status, hint;
    if (blocked && r.source !== 'keyboard') {
      status = 'Controller access is blocked on this page.';
      hint = 'Open the game file directly in Chrome, Edge or Firefox (not inside a preview frame) so the browser lets it read the TX12.';
    } else if (blocked) {
      status = 'Keyboard: arrows or A/D walk, add Shift to run.';
      hint = 'Controller access is blocked here. Open the file directly in Chrome, Edge or Firefox to use the TX12.';
    } else if (pad) {
      status = 'TX12 connected: ' + String(pad.id || 'Gamepad');   // textContent below: id is untrusted
      hint = r.source === 'keyboard' ? 'A key is held, so the keyboard is steering right now.'
        : 'Steer with the stick: halfway = walk, all the way = run.';
    } else {
      status = 'No radio found — plug the TX12 in by USB, pick USB Joystick (HID) on the radio, then move a stick';
      hint = 'Browsers only show a controller after you move a stick or flick a switch on it. Until then: keyboard mode, arrows or A/D walk, hold Shift to run.';
    }
    if (detect) {
      var left = Math.max(0, Math.ceil((DETECT_MS - (t - detect.start)) / 1000));
      ui.note.textContent = 'Detecting: wiggle the steering stick all the way left and right… ' + left + 's';
    } else if (note && t < noteUntil) {
      ui.note.textContent = note;
    } else {
      ui.note.textContent = '';
    }
    if (ui.status.textContent !== status) ui.status.textContent = status;
    if (ui.hint.textContent !== hint) ui.hint.textContent = hint;
    ui.detectBtn.setAttribute('aria-pressed', detect ? 'true' : 'false');
    ui.detectBtn.textContent = detect ? 'Detecting…' : 'Detect stick';

    var x = r.x;
    ui.fill.style.left = (x < 0 ? (1 + x) * 50 : 50) + '%';
    ui.fill.style.width = (Math.abs(x) * 50) + '%';
    ui.bar.setAttribute('aria-valuenow', x.toFixed(2));
    var label = r.mode === 'run' ? 'Run' : r.mode === 'walk' ? 'Walk' : 'Idle';
    if (ui.mode.textContent !== label) ui.mode.textContent = label;
  }

  function loop() {
    try { render(); } catch (e) { /* never let the panel break the game */ if (window.console) console.error(e); }
    window.requestAnimationFrame(loop);
  }

  var inited = false;
  function init(mountEl) {
    if (inited) return;
    inited = true;
    load();
    window.addEventListener('keydown', function (e) { onKey(e, true); });
    window.addEventListener('keyup', function (e) { onKey(e, false); });
    window.addEventListener('blur', clearKeys);
    window.addEventListener('gamepadconnected', function () { flash('Radio detected.'); });
    if (mountEl && mountEl.appendChild) {
      ui = buildUI(mountEl);
      syncControls();
      window.requestAnimationFrame(loop);
    }
  }

  window.StickInput = {
    DEADZONE: DEADZONE,
    RUN_AT: RUN_AT,
    init: init,
    read: read
  };
})();
