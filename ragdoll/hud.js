// Ragdoll walker HUD (v2 walk + v3 jump + v4 fight + v5 parkour): pure canvas drawing, called by game.js every frame (see CONTRACT.md).
// Hud.draw(ctx, w, h, input, state) draws in CSS pixels; ctx is already scaled for devicePixelRatio.
// Never throws, never touches the DOM, tolerates missing / partial / garbage input and state.
(function () {
  'use strict';

  const ACCENT = '#ff5a1f';
  const INK = '#1b1f24';
  const FONT = '"Bricolage Grotesque", system-ui, -apple-system, "Segoe UI", sans-serif';
  const TAU = Math.PI * 2;
  const LEAN_FULL = 0.6;               // fallback only: radians of torso lean drawn at the pad edge
  const GROUND_FRAC = 0.7;             // game.js draws the ground line at 70% of the stage height
  // Gait zones along speed fraction (0..1), shared by the gauge and the status word.
  const ZONES = [
    { to: 0.25, name: 'shuffle', short: 'shuf', letter: 'S' },
    { to: 0.5, name: 'walk', short: 'walk', letter: 'W' },
    { to: 0.75, name: 'jog', short: 'jog', letter: 'J' },
    { to: 1.0, name: 'run', short: 'run', letter: 'R' },
  ];

  // ---------- helpers ----------
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
  const obj = o => (o && typeof o === 'object' ? o : {});
  const lerp = (a, b, t) => a + (b - a) * t;

  let reduceMotion = false;
  try {
    const mq = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
    if (mq) {
      reduceMotion = !!mq.matches;
      const on = e => { reduceMotion = !!e.matches; };
      if (mq.addEventListener) mq.addEventListener('change', on);
      else if (mq.addListener) mq.addListener(on);
    }
  } catch (e) { /* ignore */ }

  // Smoothed values kept between frames.
  let needle = 0;                       // stick knob (eased only when motion is allowed)
  let actual = 0;                       // actual-speed marker (same easing rule)
  let bodyX = NaN, bodyY = NaN;         // low-passed body COM (data smoothing, always on)

  function rgb(c) { return `rgb(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])})`; }
  function mix(a, b, t) { return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]; }
  const C_WHITE = [255, 255, 255], C_ACCENT = [255, 90, 31], C_SAFE = [64, 214, 128], C_RED = [226, 24, 44];

  // 0 = safe green -> warm yellow -> 0.7 accent -> 1 red
  const BAL_STOPS = [[0, C_SAFE], [0.4, [255, 196, 64]], [0.7, C_ACCENT], [1, C_RED]];
  function balanceColor(b) {
    b = clamp(b, 0, 1);
    for (let i = 1; i < BAL_STOPS.length; i++) {
      const [t1, c1] = BAL_STOPS[i], [t0, c0] = BAL_STOPS[i - 1];
      if (b <= t1) return mix(c0, c1, (b - t0) / (t1 - t0));
    }
    return C_RED;
  }
  // speed 0 = white -> 1 = accent
  const speedColor = s => mix(C_WHITE, C_ACCENT, clamp(s, 0, 1));

  function rr(ctx, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // Near-opaque dark card so the ground ruler / hills don't show through.
  function panel(ctx, x, y, w, h, r, alpha) {
    ctx.fillStyle = `rgba(20,27,35,${alpha || 0.9})`;
    rr(ctx, x, y, w, h, r); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.16)'; ctx.lineWidth = 1;
    rr(ctx, x + 0.5, y + 0.5, w - 1, h - 1, r); ctx.stroke();
  }

  // White text with a soft offset shadow (v1 style).
  function shadowText(ctx, text, x, y, color, sh) {
    ctx.fillStyle = sh || 'rgba(10,30,50,0.35)';
    fT(ctx, text, x + 1.5, y + 2);
    ctx.fillStyle = color || '#ffffff';
    fT(ctx, text, x, y);
  }

  // ---------- text, cached (performance only: the same pixels) ----------
  // Switching ctx.font and laying out glyph runs are this HUD's main cost on slow devices, so fonts are only
  // recorded (setF), widths come from a cache (mW) and strings are drawn from per-string sprites (fT); the real
  // font is set only to measure or render a string the first time it is seen. hSave / hRestore keep the recorded
  // font in step with ctx.save() / ctx.restore().
  let wantFont = '10px sans-serif';
  const fontStack = [], normOf = new Map(), widthOf = new Map(), spriteOf = new Map();
  let spritePx = 0;                     // device pixels held by the text sprites (bounded)
  let canSprite = typeof document !== 'undefined' && !!document.createElement;
  function setF(ctx, f) { wantFont = f; }
  function hSave(ctx) { fontStack.push(wantFont); ctx.save(); }
  function hRestore(ctx) { if (fontStack.length) wantFont = fontStack.pop(); ctx.restore(); }
  function realFont(ctx) {
    const n = normOf.get(wantFont);
    if (n !== undefined && ctx.font === n) return;
    ctx.font = wantFont;
    if (normOf.size > 200) normOf.clear();
    normOf.set(wantFont, ctx.font);
  }
  function mW(ctx, text) {
    const k = wantFont + '\u0001' + text;
    let w = widthOf.get(k);
    if (w === undefined) {
      realFont(ctx); w = ctx.measureText(text).width;
      if (widthOf.size > 1500) widthOf.clear();
      widthOf.set(k, w);
    }
    return w;
  }
  function fT(ctx, text, x, y, maxW) {
    text = String(text);
    let m = null;
    try { m = canSprite && ctx.getTransform ? ctx.getTransform() : null; } catch (e) { m = null; }
    const fill = ctx.fillStyle;
    if (!m || m.b !== 0 || m.c !== 0 || !(m.a > 0) || m.a !== m.d || typeof fill !== 'string' || ctx.shadowBlur > 0) {
      realFont(ctx);
      if (maxW === undefined) ctx.fillText(text, x, y); else ctx.fillText(text, x, y, maxW);
      return;
    }
    const a = m.a, align = ctx.textAlign, base = ctx.textBaseline;
    const key = wantFont + '|' + fill + '|' + align + '|' + base + '|' + a + '|' + (maxW === undefined ? '' : maxW) + '|' + text;
    let sp = spriteOf.get(key);
    if (!sp) {
      const fm = /([0-9.]+)px/.exec(wantFont), fs = fm ? +fm[1] : 16;
      let tw = mW(ctx, text);
      if (maxW !== undefined && tw > maxW) tw = maxW;
      const pad = Math.ceil(fs * 0.35) + 2, wC = Math.ceil(tw) + 2 * pad, hC = Math.ceil(fs * 2) + 2 * pad;
      const ax = align === 'center' ? wC / 2 : (align === 'right' || align === 'end') ? wC - pad : pad;
      const ay = base === 'top' || base === 'hanging' ? pad : base === 'middle' ? hC / 2 : (base === 'bottom' || base === 'ideographic') ? hC - pad : pad + fs * 1.25;
      const cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.ceil(wC * a)); cv.height = Math.max(1, Math.ceil(hC * a));
      const g = cv.getContext('2d');
      g.setTransform(a, 0, 0, a, 0, 0);
      g.font = wantFont; g.fillStyle = fill; g.textAlign = align; g.textBaseline = base;
      if (maxW === undefined) g.fillText(text, ax, ay); else g.fillText(text, ax, ay, maxW);
      sp = { cv, ax, ay, w: cv.width / a, h: cv.height / a };
      if (spriteOf.size > 400 || spritePx > 3e6) { spriteOf.clear(); spritePx = 0; }
      spriteOf.set(key, sp); spritePx += cv.width * cv.height;
    }
    // on the device-pixel grid: unscaled sprite blits stay sharp and cheap
    const dx = Math.round((x - sp.ax) * a + m.e), dy = Math.round((y - sp.ay) * a + m.f);
    ctx.drawImage(sp.cv, (dx - m.e) / a, (dy - m.f) / a, sp.w, sp.h);
  }

  // Pick the longest candidate that fits in maxW with the current font.
  function fit(ctx, candidates, maxW) {
    for (const c of candidates) if (mW(ctx, c) <= maxW) return c;
    return candidates[candidates.length - 1];
  }

  function zoneIndex(s) {
    s = Math.abs(s);
    for (let i = 0; i < ZONES.length; i++) if (s <= ZONES[i].to) return i;
    return ZONES.length - 1;
  }

  // ---------- read + normalise ----------
  function readAll(input, state) {
    const I = obj(input), S = obj(state);
    const mv = obj(I.move), com = obj(I.com), scom = obj(S.com), cb = obj(S.comBody);
    const moveX = clamp(num(mv.x, num(I.x, 0)), -1, 1);
    const velX = num(S.velX, NaN);
    const hasSpeed = isFinite(num(S.speed, NaN));
    const speedFrac = Math.abs(clamp(num(S.speed, Math.abs(moveX)), -1, 1));
    const phase = S.phase === 'fallen' || S.phase === 'rising' ? S.phase
      : (S.fallen === true ? 'fallen' : 'up');
    const lean = num(S.lean, NaN);
    const crouch = num(S.crouch, NaN);
    const balance = num(S.balance, NaN);
    // stick dot: prefer the live input; fall back to what the body is following
    const comX = num(com.x, num(scom.x, NaN));
    const comY = num(com.y, num(scom.y, NaN));
    // body COM in stick units (y up positive): comBody if the game provides it, else derived
    let bX = num(cb.x, NaN), bY = num(cb.y, NaN);
    if (!isFinite(bX) && isFinite(lean)) bX = lean / LEAN_FULL;
    if (!isFinite(bY) && isFinite(crouch)) bY = -crouch;
    if (isFinite(bX) || isFinite(bY)) {
      if (!isFinite(bX)) bX = 0;
      if (!isFinite(bY)) bY = 0;
    }
    // travel direction: actual velocity first, then the stick
    let dir = 0;
    if (isFinite(velX) && Math.abs(velX) > 8) dir = Math.sign(velX);
    else if (Math.abs(moveX) > 0.02) dir = Math.sign(moveX);
    // signed actual speed for the gauge marker: |speed| with the sign of the motion
    const vCmd = num(S.vCmd, NaN);
    const sgn = isFinite(vCmd) && Math.abs(vCmd) > 1 ? Math.sign(vCmd)
      : (isFinite(velX) && Math.abs(velX) > 1 ? Math.sign(velX) : (Math.sign(moveX) || 1));
    const actualX = hasSpeed ? sgn * speedFrac : NaN;
    // v3 jump fields (all optional)
    const J = obj(I.jump), A = obj(S.air);
    const airborne = S.airborne === true && phase === 'up';
    const jumpLoad = clamp(num(J.load, num(S.jumpLoad, 0)), 0, 1);
    const air = airborne ? {
      t: num(A.t, NaN), height: num(A.height, NaN), maxHeight: num(A.maxHeight, NaN),
      flips: Math.trunc(num(A.flips, 0)),
    } : null;
    let lastJump = null;
    if (S.lastJump && typeof S.lastJump === 'object') {
      const LJ = S.lastJump;
      const landing = ['clean', 'stuck', 'hard', 'bail'].indexOf(LJ.landing) >= 0 ? LJ.landing : null;
      if (landing) {
        lastJump = {
          landing, height: num(LJ.height, NaN), distance: num(LJ.distance, NaN),
          airTime: num(LJ.airTime, NaN), flips: Math.trunc(num(LJ.flips, 0)), power: num(LJ.power, NaN),
        };
      }
    }
    return {
      moveX, velX, speedFrac, actualX, phase, lean, crouch, balance, comX, comY, bX, bY, dir,
      fallDir: S.fallDir === 'forward' || S.fallDir === 'back' ? S.fallDir : null,
      airborne, air, jumpLoad, lastJump, jumps: Math.trunc(num(S.jumps, -1)),
    };
  }

  // lean relative to travel: +1 into it, -1 back, 0 neutral / standing still
  function leanRelation(d) {
    if (!d.dir || d.phase !== 'up') return 0;
    // The player's lean stick, not the torso angle (which includes natural running/squat lean).
    let l = isFinite(d.comX) ? d.comX : (isFinite(d.lean) ? d.lean / LEAN_FULL : 0);
    l *= d.dir;
    if (l > 0.15) return 1;
    if (l < -0.15) return -1;
    return 0;
  }

  // ---------- status word (top-left) ----------
  function drawStatus(ctx, w, h, d, L, extra, hintSub) {
    let label, sub, color = '#ffffff';
    if (d.phase === 'fallen') {
      label = 'Whoops!'; color = ACCENT;
      sub = d.fallDir === 'forward' ? 'faceplant — getting up…'
        : d.fallDir === 'back' ? 'fell on his back — getting up…' : 'tripped — getting up…';
    } else if (d.phase === 'rising') {
      label = 'Getting up'; color = ACCENT; sub = 'hang on…';
    } else if (d.airborne) {
      const f = d.air ? d.air.flips : 0;
      label = f ? flipName(f) + '!' : 'Airborne';
      if (f) color = '#ffd84a';
      const a = d.air || {};
      const parts = [];
      if (isFinite(a.height)) parts.push(`${Math.max(0, Math.round(a.height))} px up`);
      if (isFinite(a.maxHeight) && a.maxHeight > 0) parts.push(`peak ${Math.round(a.maxHeight)}`);
      if (isFinite(a.t)) parts.push(`${a.t.toFixed(1)} s`);
      sub = parts.length ? parts.join(' · ') : 'in the air';
    } else {
      const s = d.speedFrac;
      const still = s < 0.03;
      if (isFinite(d.crouch) && d.crouch > 0.5) label = still ? 'Crouching' : 'Crouch-walking';
      else if (still) label = isFinite(d.crouch) && d.crouch < -0.5 ? 'Standing tall' : 'Standing';
      else if (s < 0.25) label = 'Shuffling';
      else if (s < 0.5) label = 'Walking';
      else if (s < 0.75) label = 'Jogging';
      else if (s < 0.93) label = 'Running';
      else label = 'Sprinting';
      const v = isFinite(d.velX) ? d.velX : 0;
      const arrow = v > 8 ? ' →' : v < -8 ? ' ←' : '';
      sub = isFinite(d.velX) ? `${Math.abs(d.velX).toFixed(0)} px/s${arrow}`
        : `stick ${d.moveX >= 0 ? '+' : ''}${d.moveX.toFixed(2)}${d.moveX > 0.02 ? ' →' : d.moveX < -0.02 ? ' ←' : ''}`;
      const rel = leanRelation(d);
      if (rel > 0) sub += ' · leaning in';
      else if (rel < 0) sub += ' · leaning back';
    }
    // v5: where he stands, when it is not the floor (longest that fits wins)
    if (extra && typeof sub === 'string' && d.phase === 'up' && !d.airborne) sub = [`${sub} · ${extra}`, sub];
    if (hintSub && d.phase === 'up' && !d.airborne) return drawTitleBlock(ctx, w, L, label, color, hintSub, 0.36, PK_BLUE);
    return drawTitleBlock(ctx, w, L, label, color, sub, 0.36);
  }

  // Big status word + sub-line on a subtle dark backing pill (readable over clouds, sun, gym walls).
  // sub may be a string or a list of candidates, longest first (the first that fits is used).
  function drawTitleBlock(ctx, w, L, label, color, sub, pillAlpha, subColor) {
    const big = clamp(w * 0.075, 24, 52);
    const small = clamp(big * 0.36, 12, 18);
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    setF(ctx, `800 ${big}px ${FONT}`);
    const lw = mW(ctx, label);
    setF(ctx, `600 ${small}px ${FONT}`);
    if (Array.isArray(sub)) sub = fit(ctx, sub, w - 2 * L.pad - 6);
    const sw = mW(ctx, sub);
    const bx = L.pad - 8, by = L.pad - 6;
    const bw = Math.min(w - 2 * bx, Math.max(lw, sw + 1) + 18);
    const bh = big * 1.05 + small * 1.25 + 12;
    ctx.fillStyle = `rgba(16,30,44,${pillAlpha})`;
    rr(ctx, bx, by, bw, bh, 12); ctx.fill();
    setF(ctx, `800 ${big}px ${FONT}`);
    shadowText(ctx, label, L.pad, L.pad, color, 'rgba(10,30,50,0.35)');
    setF(ctx, `600 ${small}px ${FONT}`);
    shadowText(ctx, sub, L.pad + 1, L.pad + big * 1.05, subColor || '#ffffff', 'rgba(5,15,25,0.7)');
    return { x: bx, y: by, w: bw, h: bh, titleW: lw, big };
  }

  // "Backflip", "Double frontflip", "4× backflip"... (+ = back, - = front)
  function flipName(f) {
    const n = Math.abs(f), kind = f > 0 ? 'backflip' : 'frontflip';
    if (n === 1) return kind[0].toUpperCase() + kind.slice(1);
    const pre = ['', '', 'Double', 'Triple', 'Quad'][n];
    return pre ? `${pre} ${kind}` : `${n}× ${kind}`;
  }

  // ---------- jump charge (above the COM panel, only while loading) ----------
  function drawJumpCharge(ctx, w, h, d, L, p, t) {
    if (d.airborne || d.phase !== 'up' || !(d.jumpLoad > 0.02)) return;
    const load = d.jumpLoad, ready = load >= 0.6;
    const { ip, lf } = L;
    const ch = lf + 12, cw = p.w;
    const cx0 = p.x, cy0 = p.y - 6 - ch;
    if (cy0 < 0) return;
    panel(ctx, cx0, cy0, cw, ch, ch / 2);
    setF(ctx, `800 ${lf}px ${FONT}`);
    const labW = Math.max(mW(ctx, 'Jump'), mW(ctx, 'flick up!'));
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    let a = 1;
    if (ready && !reduceMotion) a = 0.7 + 0.3 * (0.5 + 0.5 * Math.sin(t / 110));
    ctx.globalAlpha = a;
    ctx.fillStyle = ready ? '#ff9b73' : 'rgba(255,255,255,0.92)';
    fT(ctx, ready ? 'flick up!' : 'Jump', cx0 + ip + 2, cy0 + ch / 2 + 1);
    ctx.globalAlpha = 1;
    // charge bar
    const bx = cx0 + ip + 2 + labW + 8, bw = cx0 + cw - ip - 2 - bx, bh = Math.max(6, Math.round(ch * 0.32));
    const by = cy0 + (ch - bh) / 2;
    if (bw < 16) return;
    ctx.fillStyle = 'rgba(255,255,255,0.15)';
    rr(ctx, bx, by, bw, bh, bh / 2); ctx.fill();
    hSave(ctx);
    rr(ctx, bx, by, bw, bh, bh / 2); ctx.clip();
    ctx.fillStyle = rgb(mix(C_WHITE, C_ACCENT, clamp(load / 0.6, 0, 1)));
    ctx.fillRect(bx, by, bw * load, bh);
    hRestore(ctx);
    // "ready" tick at 60 %
    ctx.fillStyle = 'rgba(255,255,255,0.8)';
    ctx.fillRect(bx + bw * 0.6 - 0.75, by - 3, 1.5, bh + 6);
  }

  // ---------- landing callout (under the status word, ~1.6 s after each landing) ----------
  const CALLOUT_MS = 1600, FADE_MS = 450;
  const LANDING = {
    stuck: { word: 'Stuck it!', col: '#ffd84a' },
    clean: { word: 'Clean landing', col: '#5fe39a' },
    hard: { word: 'Hard landing', col: '#ff9b73' },
    bail: { word: 'Bail!', col: '#ff5a5f' },
  };
  let calloutKey = null, calloutAt = -1, calloutJump = null;
  function trackLanding(d, t) {
    const j = d.lastJump;
    // lastJump may be a fresh object every frame, so key it on its content + the jump count
    const key = j ? [d.jumps, j.landing, j.height, j.distance, j.airTime, j.flips].join('|') : null;
    if (key !== calloutKey) {
      calloutKey = key;
      if (j) { calloutAt = t; calloutJump = j; } else { calloutAt = -1; calloutJump = null; }
    }
    if (d.airborne) calloutAt = -1;   // a new take-off cancels the old callout
  }
  function drawLandingCallout(ctx, w, h, L, sb, t) {
    if (calloutAt < 0 || !calloutJump) return;
    const age = t - calloutAt;
    if (age > CALLOUT_MS || age < 0) return;
    let alpha = 1;
    if (age > CALLOUT_MS - FADE_MS) alpha = reduceMotion ? 1 : (CALLOUT_MS - age) / FADE_MS;
    const j = calloutJump, info = LANDING[j.landing];
    const big = clamp(w * 0.045, 18, 32), small = clamp(big * 0.5, 12, 16);
    const stats = [];
    if (isFinite(j.height)) stats.push(`${Math.round(j.height)} px high`);
    if (isFinite(j.distance)) stats.push(`${Math.round(Math.abs(j.distance))} px far`);
    if (isFinite(j.airTime)) stats.push(`${j.airTime.toFixed(1)} s air`);
    const flip = j.flips ? flipName(j.flips) : '';
    const x = L.pad, y = sb.y + sb.h + 8;
    ctx.globalAlpha = alpha;
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    setF(ctx, `800 ${big}px ${FONT}`);
    const ww = mW(ctx, info.word);
    setF(ctx, `700 ${small}px ${FONT}`);
    const fw = flip ? mW(ctx, '  ' + flip) : 0;
    let statText = stats.join(' · ');
    const maxW = w - 2 * L.pad - 16;
    if (mW(ctx, statText) > maxW) statText = stats.slice(0, 2).join(' · ');
    const sw = mW(ctx, statText);
    const bw = Math.min(maxW + 16, Math.max(ww + fw, sw) + 18);
    const bh = big * 1.1 + (statText ? small * 1.3 : 0) + 10;
    ctx.fillStyle = 'rgba(16,24,32,0.78)';
    rr(ctx, x - 8, y, bw, bh, 12); ctx.fill();
    ctx.fillStyle = info.col;
    rr(ctx, x - 8, y + 8, 4, bh - 16, 2); ctx.fill();
    setF(ctx, `800 ${big}px ${FONT}`);
    ctx.fillStyle = info.col;
    fT(ctx, info.word, x + 2, y + 5);
    if (flip) {
      setF(ctx, `700 ${small}px ${FONT}`);
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'alphabetic';
      fT(ctx, '  ' + flip, x + 2 + ww, y + 5 + big * 0.86);
      ctx.textBaseline = 'top';
    }
    if (statText) {
      setF(ctx, `600 ${small}px ${FONT}`);
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      fT(ctx, statText, x + 2, y + 5 + big * 1.1);
    }
    ctx.globalAlpha = 1;
    return y + bh;
  }

  // ---------- centre-of-mass / body pad + vertical meter (bottom-left) ----------
  // cfg switches labels and data; walkPanelCfg() is the walk-mode panel (centre of mass + balance).
  function walkPanelCfg(d) {
    return {
      label: 'Centre of mass', dir: d.dir, dirLabels: ['in', 'back'], arrow: d.dir, bottomLabel: 'crouch',
      bx: d.bX, by: d.bY,
      meter: { label: 'Balance', value: d.balance, color: balanceColor, warnAt: 0.85, best: NaN },
    };
  }

  function drawComPanel(ctx, w, h, d, L, t, cfg) {
    cfg = cfg || walkPanelCfg(d);
    const M = cfg.meter;
    const { pad, ip, lf } = L;
    const S = L.padSize;
    setF(ctx, `700 ${lf}px ${FONT}`);
    const colW = Math.max(L.barW, Math.ceil(mW(ctx, M.label)));
    // pad label: shrink a step if needed, then widen the gap so it never truncates
    const comLabel = cfg.label;
    let comFont = lf;
    setF(ctx, `700 ${comFont}px ${FONT}`);
    if (mW(ctx, comLabel) > S + L.gap + 4) { comFont = Math.max(10, lf - 1); setF(ctx, `700 ${comFont}px ${FONT}`); }
    const comW = Math.ceil(mW(ctx, comLabel));
    const gap = Math.max(L.gap, comW - S + 10);
    const pw = ip + S + gap + colW + ip;
    const ph = ip + S + 5 + lf + ip;
    const px0 = pad, py0 = h - pad - ph;
    panel(ctx, px0, py0, pw, ph, 10, cfg.panelAlpha);

    // --- pad square ---
    const sx = px0 + ip, sy = py0 + ip;
    const cx = sx + S / 2, cy = sy + S / 2;
    const dotR = Math.max(4, S * 0.065);
    const r = S / 2 - dotR - 2;              // travel radius for the dots
    ctx.fillStyle = 'rgba(255,255,255,0.07)';
    rr(ctx, sx, sy, S, S, 7); ctx.fill();

    const fallen = d.phase !== 'up';
    const cf = 11;                           // corner-label font (readable minimum)
    // the "lean in" half (travel direction in walk mode, toward the bag in fight mode) is tinted
    if (cfg.dir && !fallen) {
      const dir = cfg.dir;
      hSave(ctx);
      rr(ctx, sx, sy, S, S, 7); ctx.clip();
      ctx.fillStyle = 'rgba(255,90,31,0.18)';
      if (dir > 0) ctx.fillRect(cx, sy, S / 2, S); else ctx.fillRect(sx, sy, S / 2, S);
      hRestore(ctx);
      if (S >= 80) {
        setF(ctx, `700 ${cf}px ${FONT}`);
        ctx.textBaseline = 'top';
        ctx.fillStyle = 'rgba(255,255,255,0.7)';
        const inX = dir > 0 ? sx + S - 4 : sx + 4, backX = dir > 0 ? sx + 4 : sx + S - 4;
        ctx.textAlign = dir > 0 ? 'right' : 'left'; fT(ctx, cfg.dirLabels[0], inX, sy + 3);
        ctx.textAlign = dir > 0 ? 'left' : 'right'; fT(ctx, cfg.dirLabels[1], backX, sy + 3);
      }
    }
    // crosshair + rings
    ctx.strokeStyle = 'rgba(255,255,255,0.28)'; ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(sx + 4, cy + 0.5); ctx.lineTo(sx + S - 4, cy + 0.5);
    ctx.moveTo(cx + 0.5, sy + 4); ctx.lineTo(cx + 0.5, sy + S - 4);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.beginPath(); ctx.arc(cx, cy, r * 0.5, 0, TAU); ctx.stroke();
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, TAU); ctx.stroke();

    // positions (stick ring + low-passed body dot)
    const hasStick = isFinite(d.comX) && isFinite(d.comY);
    const stX = hasStick ? cx + clamp(d.comX, -1, 1) * r : 0;
    const stY = hasStick ? cy - clamp(d.comY, -1, 1) * r : 0;
    const hasBody = isFinite(cfg.bx) && isFinite(cfg.by);
    if (hasBody) {
      if (!isFinite(bodyX) || !isFinite(bodyY)) { bodyX = cfg.bx; bodyY = cfg.by; }
      bodyX += (cfg.bx - bodyX) * 0.3; bodyY += (cfg.by - bodyY) * 0.3;
    } else { bodyX = NaN; bodyY = NaN; }
    const bX = cx + clamp(bodyX, -1, 1) * r;
    const bY = cy - clamp(bodyY, -1, 1) * r;

    // "crouch" / "duck" axis label: bottom corner on the side away from both dots
    if (S >= 96) {
      setF(ctx, `700 ${cf}px ${FONT}`);
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = 'rgba(255,255,255,0.6)';
      const lean = (hasStick ? d.comX : 0) + (hasBody ? bodyX : 0);
      if (lean > 0.05) { ctx.textAlign = 'left'; fT(ctx, cfg.bottomLabel, sx + 4, sy + S - 3); }
      else { ctx.textAlign = 'right'; fT(ctx, cfg.bottomLabel, sx + S - 4, sy + S - 3); }
    }

    // direction arrow (faint), through the centre: travel (walk) or toward the bag (fight)
    if (cfg.arrow) {
      const dir = cfg.arrow;
      const len = r * 0.8, x0 = cx - dir * len * 0.15, x1 = cx + dir * len;
      const hw = Math.max(4, S * 0.06);
      ctx.strokeStyle = 'rgba(255,255,255,0.32)'; ctx.fillStyle = 'rgba(255,255,255,0.32)';
      ctx.lineWidth = Math.max(2, S * 0.025); ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(x0, cy); ctx.lineTo(x1 - dir * hw, cy); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x1, cy); ctx.lineTo(x1 - dir * hw * 1.6, cy - hw); ctx.lineTo(x1 - dir * hw * 1.6, cy + hw);
      ctx.closePath(); ctx.fill();
    }

    // tether: stick -> body
    if (hasStick && hasBody) {
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(stX, stY); ctx.lineTo(bX, bY); ctx.stroke();
      ctx.setLineDash([]);
    }
    // body: filled accent dot
    if (hasBody) {
      ctx.fillStyle = fallen ? 'rgba(255,255,255,0.45)' : ACCENT;
      ctx.beginPath(); ctx.arc(bX, bY, dotR, 0, TAU); ctx.fill();
      ctx.strokeStyle = INK; ctx.lineWidth = 1.5; ctx.stroke();
    }
    // stick dot: hollow ring
    if (hasStick) {
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(stX, stY, dotR + 2.5, 0, TAU); ctx.stroke();
    }

    // label under the pad
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    setF(ctx, `700 ${comFont}px ${FONT}`);
    fT(ctx, comLabel, Math.max(cx, sx + comW / 2), sy + S + 5);

    // --- vertical meter: Balance (walk) / Power (fight) ---
    const colX = sx + S + gap;
    const bx = colX + (colW - L.barW) / 2;
    const pctH = lf + 4;
    const by = sy + pctH, bh = S - pctH;
    const hasVal = isFinite(M.value);
    const val = hasVal ? clamp(M.value, 0, 1) : 0;
    const warn = hasVal && isFinite(M.warnAt) && val > M.warnAt;
    ctx.fillStyle = 'rgba(255,255,255,0.15)';
    rr(ctx, bx, by, L.barW, bh, L.barW / 2); ctx.fill();
    if (hasVal) {
      let alpha = 1;
      if (warn && !reduceMotion) alpha = 0.65 + 0.35 * (0.5 + 0.5 * Math.sin(t / 90));
      const fh = Math.max(L.barW, bh * val);
      hSave(ctx);
      rr(ctx, bx, by, L.barW, bh, L.barW / 2); ctx.clip();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = rgb(M.color(val));
      ctx.fillRect(bx, by + bh - fh, L.barW, fh);
      hRestore(ctx);
    }
    // danger tick (balance 85 %)
    if (isFinite(M.warnAt)) {
      ctx.fillStyle = 'rgba(255,255,255,0.7)';
      ctx.fillRect(bx - 3, by + bh * (1 - M.warnAt), L.barW + 6, 1.5);
    }
    // best-so-far tick (power)
    if (isFinite(M.best) && M.best > 0) {
      ctx.fillStyle = '#ffd84a';
      ctx.fillRect(bx - 3, by + bh * (1 - clamp(M.best, 0, 1)) - 1, L.barW + 6, 2);
    }
    // value above the bar
    setF(ctx, `700 ${lf}px ${FONT}`);
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ctx.fillStyle = warn ? rgb(mix(C_RED, C_WHITE, 0.35)) : 'rgba(255,255,255,0.92)';
    fT(ctx, hasVal ? `${Math.round(val * 100)}%` : '–', colX + colW / 2, sy);
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    fT(ctx, M.label, colX + colW / 2, sy + S + 5);

    return { x: px0, y: py0, w: pw, h: ph };
  }

  // ---------- speed gauge (bottom-right) ----------
  function drawGauge(ctx, w, h, d, L, leftEdge) {
    const { pad, ip, lf } = L;
    let gw = L.gaugeW;
    // never collide with the COM panel
    gw = Math.min(gw, w - pad - leftEdge - 10);
    if (gw < 110) return;
    const bh = L.barH;
    const knobR = bh * 0.75;
    const triH = Math.max(6, Math.round(bh * 0.6));   // actual-speed marker below the bar
    const gh = ip + lf + 6 + bh + 3 + triH + 4 + lf + ip;
    const gx = w - pad - gw, gy = h - pad - gh;
    panel(ctx, gx, gy, gw, gh, 10);

    const mx = gx + ip + knobR, mw = gw - 2 * (ip + knobR);
    const my = gy + ip + lf + 6;
    const cx = mx + mw / 2, half = mw / 2;
    const xAt = v => cx + clamp(v, -1, 1) * half;

    // eased needle + actual marker
    const ease = (cur, target) => {
      if (reduceMotion || !isFinite(cur)) return target;
      cur += (target - cur) * 0.45;
      return Math.abs(cur - target) < 0.002 ? target : cur;
    };
    needle = ease(needle, d.moveX);
    const hasActual = isFinite(d.actualX);
    actual = hasActual ? ease(actual, d.actualX) : 0;
    const x = needle, ax = Math.abs(x);

    // track with zone shading (darker -> accent toward the edges)
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    rr(ctx, mx, my, mw, bh, bh / 2); ctx.fill();
    hSave(ctx);
    rr(ctx, mx, my, mw, bh, bh / 2); ctx.clip();
    let prev = 0;
    ZONES.forEach((z, i) => {
      ctx.fillStyle = i === ZONES.length - 1 ? 'rgba(255,90,31,0.30)' : `rgba(255,255,255,${0.05 + i * 0.05})`;
      ctx.fillRect(xAt(prev), my, xAt(z.to) - xAt(prev), bh);
      ctx.fillRect(xAt(-z.to), my, xAt(-prev) - xAt(-z.to), bh);
      prev = z.to;
    });
    // continuous stick fill: gradient white (centre) -> accent (edges)
    if (ax > 0.001) {
      const g = ctx.createLinearGradient(cx, 0, xAt(Math.sign(x)), 0);
      g.addColorStop(0, 'rgba(255,255,255,0.95)');
      g.addColorStop(0.55, 'rgba(255,190,160,0.95)');
      g.addColorStop(1, ACCENT);
      ctx.fillStyle = g;
      const x0 = Math.min(cx, xAt(x)), x1 = Math.max(cx, xAt(x));
      ctx.fillRect(x0, my + 2, x1 - x0, bh - 4);
    }
    hRestore(ctx);

    // zone boundary ticks + centre
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    for (const z of ZONES.slice(0, -1)) {
      ctx.fillRect(xAt(z.to) - 0.5, my - 2, 1, bh + 4);
      ctx.fillRect(xAt(-z.to) - 0.5, my - 2, 1, bh + 4);
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(cx - 1, my - 4, 2, bh + 8);

    // zone labels above the bar (mirrored). Each zone gets the longest label that fits with
    // breathing room, so the two innermost ("shuffle | shuffle") never touch.
    const zf = Math.max(10, lf - 1);
    const zoneW = half / ZONES.length;
    const activeZi = zoneIndex(hasActual ? actual : x);
    const activeSide = Math.sign(hasActual ? actual : x);
    const activeOn = (hasActual ? Math.abs(actual) : ax) > 0.02;
    ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    prev = 0;
    ZONES.forEach((z, i) => {
      setF(ctx, `800 ${zf}px ${FONT}`);
      const room = zoneW - (i === 0 ? 8 : 3);
      const text = [z.name, z.short, z.letter].find(s => mW(ctx, s) <= room);
      const mid = (prev + z.to) / 2;
      prev = z.to;
      if (!text) return;
      for (const side of [-1, 1]) {
        const active = activeOn && i === activeZi && activeSide === side;
        setF(ctx, `${active ? 800 : 600} ${zf}px ${FONT}`);
        ctx.fillStyle = active ? (i === ZONES.length - 1 ? '#ffb08f' : '#ffffff') : 'rgba(255,255,255,0.55)';
        fT(ctx, text, xAt(side * mid), my - 4);
      }
    });

    // stick knob
    const nx = xAt(x);
    ctx.fillStyle = rgb(speedColor(ax));
    ctx.beginPath(); ctx.arc(nx, my + bh / 2, knobR, 0, TAU); ctx.fill();
    ctx.strokeStyle = INK; ctx.lineWidth = 2; ctx.stroke();

    // actual-speed marker: accent triangle under the bar pointing up at the real speed
    const ty = my + bh + 3;
    if (hasActual) {
      const axp = xAt(actual);
      ctx.fillStyle = ACCENT;
      ctx.beginPath();
      ctx.moveTo(axp, ty); ctx.lineTo(axp - triH * 0.8, ty + triH); ctx.lineTo(axp + triH * 0.8, ty + triH);
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 1; ctx.stroke();
    }

    // readout under the bar: stick vs actual speed
    ctx.textBaseline = 'top'; ctx.textAlign = 'center';
    setF(ctx, `700 ${lf}px ${FONT}`);
    const ry = ty + triH + 4;
    const sPct = Math.round(ax * 100), aPct = Math.round(Math.abs(actual) * 100);
    const arrow = x > 0.001 ? ' →' : x < -0.001 ? ' ←' : '';
    const cands = hasActual
      ? [`stick ${sPct}%${arrow}  ▲ speed ${aPct}%`, `stick ${sPct}%  ▲ ${aPct}%`, `${sPct}% ▲ ${aPct}%`]
      : [`stick ${sPct}%${arrow}`, `${sPct}%`];
    const readout = fit(ctx, cands, gw - 2 * ip - (gw >= 300 ? 90 : 0));
    // colour the "▲ speed" part in accent so it matches the marker
    const tri = readout.indexOf('▲');
    if (tri < 0) {
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      fT(ctx, readout, cx, ry);
    } else {
      const a = readout.slice(0, tri), b = readout.slice(tri);
      const wa = mW(ctx, a), wb = mW(ctx, b);
      const x0 = cx - (wa + wb) / 2;
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(255,255,255,0.92)'; fT(ctx, a, x0, ry);
      ctx.fillStyle = '#ff9b73'; fT(ctx, b, x0 + wa, ry);
    }
    if (gw >= 300) {
      setF(ctx, `600 ${Math.max(10, lf - 1)}px ${FONT}`);
      ctx.fillStyle = 'rgba(255,255,255,0.5)';
      ctx.textAlign = 'left'; fT(ctx, 'Speed', gx + ip, ry);
    }
  }

  // ======================= v4: fight mode =======================
  // Drawn instead of the walk HUD when state.mode === 'fight' and state.fight is an object.
  const PUNCH_TYPES = ['straight', 'uppercut', 'haymaker'];
  const TYPE_COL = { straight: '#7fd3ff', uppercut: '#ffd84a', haymaker: '#ff7a45' };
  const okType = v => (PUNCH_TYPES.indexOf(v) >= 0 ? v : null);
  const okArm = v => (v === 'lead' || v === 'rear' ? v : null);
  function punchName(type, arm) {
    if (type === 'straight') return arm === 'rear' ? 'Cross' : arm === 'lead' ? 'Jab' : 'Straight';
    if (type === 'uppercut') return 'Uppercut';
    if (type === 'haymaker') return 'Haymaker';
    return 'Punch';
  }
  const gestureName = type => type[0].toUpperCase() + type.slice(1);   // Straight / Uppercut / Haymaker
  // 3240 -> "3 240 N" (thin-space thousands)
  const fmtN = n => String(Math.round(Math.abs(n))).replace(/\B(?=(\d{3})+(?!\d))/g, '\u2009') + ' N';
  const FORCE_MAX = 5000;              // N at the top of the force meter
  // keep a stick point inside the round gate (visual only)
  function inGate(x, y) { const l = Math.hypot(x, y); return l > 1 ? [x / l, y / l] : [x, y]; }

  function readFight(input, state) {
    const I = obj(input), S = obj(state);
    if (S.mode !== 'fight' || !S.fight || typeof S.fight !== 'object') return null;
    const f = S.fight, fi = obj(I.fight), aim = obj(fi.aim);
    const P = obj(f.punch), LP = obj(f.lastPunch), HB = obj(f.hitBy), IP = obj(fi.punch);
    const punch = f.punch && typeof f.punch === 'object' ? {
      type: okType(P.type), arm: okArm(P.arm), phase: typeof P.phase === 'string' ? P.phase : null,
      power: num(P.power, NaN),
    } : null;
    const lastPunch = f.lastPunch && typeof f.lastPunch === 'object' && okType(LP.type) ? {
      type: LP.type, arm: okArm(LP.arm), power: num(LP.power, NaN), landed: LP.landed === true,
      newtons: num(LP.newtons, NaN), t: num(LP.t, NaN),
    } : null;
    const hitBy = f.hitBy && typeof f.hitBy === 'object' ? { t: num(HB.t, NaN), speed: num(HB.speed, NaN) } : null;
    const trail = [];
    if (Array.isArray(fi.trail)) {
      const src = fi.trail.length > 160 ? fi.trail.slice(-160) : fi.trail;
      for (const pt of src) {
        const q = obj(pt), x = num(q.x, NaN), y = num(q.y, NaN);
        if (isFinite(x) && isFinite(y)) trail.push({ x: clamp(x, -1, 1), y: clamp(y, -1, 1), age: num(q.age, NaN) });
      }
    }
    const ax = num(aim.x, NaN), ay = num(aim.y, NaN);
    const gesture = okType(IP.type)
      ? { key: ['i', IP.count, IP.type, IP.power, IP.ms].join('|'), type: IP.type } : null;
    return {
      face: num(S.face, 1) < 0 ? -1 : 1,
      duck: num(f.duck, NaN), lean: num(f.lean, NaN),
      punch, lastPunch, hitBy, trail, gesture,
      thrown: num(f.thrown, NaN), landed: num(f.landed, NaN),
      combo: Math.max(0, Math.floor(num(f.combo, 0))),
      charge: clamp(num(fi.charge, num(f.charge, 0)), 0, 1),
      preview: okType(fi.preview),                       // punch being formed right now (input.js), or null
      aim: isFinite(ax) && isFinite(ay) ? { x: clamp(ax, -1, 1), y: clamp(ay, -1, 1) } : null,
    };
  }

  // Event trackers. game.js may hand out fresh objects every frame, so events are detected by
  // content keys, never by object identity. Keys survive mode switches (no false re-triggers).
  const FT = {
    cardKey: null, cardAt: -1, cardLanded: false,
    bumpKey: null, bumpAt: -1,
    comboVal: 0, comboAt: -1, comboChangedAt: -1,
    ghostKey: null, ghostAt: -1, ghostType: null,
    bestPower: 0, bestForce: 0,
  };
  function trackFight(F, t) {
    const lp = F.lastPunch;
    const key = lp ? [lp.type, lp.arm, lp.power, lp.t].join('|') : null;
    if (key !== FT.cardKey) {
      FT.cardKey = key; FT.cardAt = lp ? t : -1; FT.cardLanded = lp ? lp.landed : false;
    } else if (lp && lp.landed && !FT.cardLanded) { FT.cardLanded = true; FT.cardAt = t; }
    if (lp && isFinite(lp.power)) FT.bestPower = Math.max(FT.bestPower, clamp(lp.power, 0, 1));
    if (lp && lp.landed && isFinite(lp.newtons)) FT.bestForce = Math.max(FT.bestForce, lp.newtons);
    const hb = F.hitBy, bk = hb ? [hb.t, hb.speed].join('|') : null;
    if (bk !== FT.bumpKey) { FT.bumpKey = bk; if (hb) FT.bumpAt = t; }
    const c = F.combo;
    if (c !== FT.comboVal) {
      if (c > FT.comboVal && c >= 2) FT.comboAt = t;
      FT.comboVal = c; FT.comboChangedAt = t;
    }
    const g = F.gesture || (lp ? { key: 'p|' + key, type: lp.type } : null);
    if (g && g.key !== FT.ghostKey) { FT.ghostKey = g.key; FT.ghostAt = t; FT.ghostType = g.type; }
  }

  const TITLE_PUNCH_MS = 600, BUMP_MS = 900;
  function titlePunch(F, t) {
    const p = F.punch;
    if (p && p.type && p.phase !== 'chamber') return p;
    if (F.lastPunch && FT.cardAt >= 0 && t - FT.cardAt < TITLE_PUNCH_MS) return F.lastPunch;
    return null;
  }

  function drawFightStatus(ctx, w, h, d, F, L, t) {
    let label = 'Fight mode', color = '#ffffff', sub = null;
    const tp = titlePunch(F, t);
    if (d.phase === 'fallen') { label = 'Whoops!'; color = ACCENT; sub = ['knocked down — getting up…', 'getting up…']; }
    else if (d.phase === 'rising') { label = 'Getting up'; color = ACCENT; sub = 'hang on…'; }
    else if (FT.bumpAt >= 0 && t - FT.bumpAt >= 0 && t - FT.bumpAt < BUMP_MS) {
      label = 'Bumped!'; color = '#ff6b6b';
      const sp = F.hitBy && isFinite(F.hitBy.speed) ? Math.round(Math.abs(F.hitBy.speed)) : NaN;
      sub = isFinite(sp) ? [`the bag swung into you · ${sp} px/s`, `bag hit you · ${sp} px/s`]
        : ['the bag swung into you', 'bag hit you'];
    } else if (tp) { label = punchName(tp.type, tp.arm); color = TYPE_COL[tp.type]; }
    else if (isFinite(F.duck) && F.duck > 0.5) label = 'Ducking';
    if (!sub) {
      const th = isFinite(F.thrown) ? Math.max(0, Math.round(F.thrown)) : 0;
      if (th > 0 && isFinite(F.landed)) {
        const ld = clamp(Math.round(F.landed), 0, th), acc = Math.round((100 * ld) / th);
        sub = [`${th} thrown · ${ld} landed · ${acc}% accuracy`, `${th} thrown · ${ld} landed · ${acc}%`,
          `${th} thrown · ${ld} hit · ${acc}%`];
      } else if (th > 0) sub = `${th} thrown`;
      else sub = ['pull the right stick back, then throw', 'right stick: back, then throw'];
    }
    return drawTitleBlock(ctx, w, L, label, color, sub, 0.62);
  }

  // "Combo ×4" chip right after the title word; pops when it goes up, fades ~2 s after the last change.
  const COMBO_HOLD = 2000, COMBO_FADE = 400;
  function drawComboBadge(ctx, w, L, sb, t) {
    const c = FT.comboVal;
    if (c < 2 || FT.comboChangedAt < 0) return;
    const since = t - FT.comboChangedAt;
    if (since < 0 || since > COMBO_HOLD + (reduceMotion ? 0 : COMBO_FADE)) return;
    const alpha = since > COMBO_HOLD ? 1 - (since - COMBO_HOLD) / COMBO_FADE : 1;
    const fs = Math.round(clamp(sb.big * 0.5, 14, 26));
    setF(ctx, `800 ${fs}px ${FONT}`);
    const x0 = L.pad + sb.titleW + 12;
    let text = `Combo ×${c}`;
    let tw = mW(ctx, text);
    if (x0 + tw + 20 > w - L.pad) { text = `×${c}`; tw = mW(ctx, text); }
    const bw = tw + 20, bh = fs + 12;
    if (x0 + bw > w - L.pad) return;
    const bx = x0, by = L.pad + sb.big * 0.55 - bh / 2;
    let s = 1;
    const k = (t - FT.comboAt) / 240;
    if (!reduceMotion && FT.comboAt >= 0 && k >= 0 && k < 1) s = 1 + 0.4 * (1 - k) * (1 - k);
    hSave(ctx);
    ctx.globalAlpha = clamp(alpha, 0, 1);
    ctx.translate(bx + bw / 2, by + bh / 2); ctx.scale(s, s); ctx.translate(-(bx + bw / 2), -(by + bh / 2));
    ctx.fillStyle = ACCENT;
    rr(ctx, bx, by, bw, bh, bh / 2); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 1.5;
    rr(ctx, bx, by, bw, bh, bh / 2); ctx.stroke();
    ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    fT(ctx, text, bx + bw / 2, by + bh / 2 + 1);
    hRestore(ctx);
  }

  // Punch card under the status block (like the landing card): name, power, landed + force / missed.
  const CARD_MS = 1600, CARD_FADE = 450;
  function drawPunchCard(ctx, w, L, F, y, t) {
    const lp = F.lastPunch;
    if (!lp || FT.cardAt < 0) return;
    const age = t - FT.cardAt;
    if (age < 0 || age > CARD_MS) return;
    let alpha = 1;
    if (age > CARD_MS - CARD_FADE && !reduceMotion) alpha = (CARD_MS - age) / CARD_FADE;
    const big = clamp(w * 0.045, 18, 32), small = clamp(big * 0.5, 12, 16);
    const name = punchName(lp.type, lp.arm), col = TYPE_COL[lp.type];
    const bits = [];
    if (lp.arm && lp.type !== 'straight') bits.push(lp.arm);
    if (isFinite(lp.power)) bits.push(`${Math.round(clamp(lp.power, 0, 1) * 100)}% power`);
    const extra = bits.join(' · ');
    const resA = lp.landed ? 'landed' : 'missed';
    const resB = lp.landed && isFinite(lp.newtons) && lp.newtons > 0 ? ` · ${fmtN(lp.newtons)}` : '';
    const x = L.pad;
    hSave(ctx);
    ctx.globalAlpha = clamp(alpha, 0, 1);
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    setF(ctx, `800 ${big}px ${FONT}`);
    const nw = mW(ctx, name);
    setF(ctx, `700 ${small}px ${FONT}`);
    const ew = extra ? mW(ctx, '  ' + extra) : 0;
    const rw = mW(ctx, resA + resB);
    const maxW = w - 2 * L.pad - 16;
    const bw = Math.min(maxW + 16, Math.max(nw + ew, rw) + 18);
    const bh = big * 1.1 + small * 1.3 + 10;
    ctx.fillStyle = 'rgba(16,24,32,0.8)';
    rr(ctx, x - 8, y, bw, bh, 12); ctx.fill();
    ctx.fillStyle = col;
    rr(ctx, x - 8, y + 8, 4, bh - 16, 2); ctx.fill();
    setF(ctx, `800 ${big}px ${FONT}`);
    fT(ctx, name, x + 2, y + 5);
    if (extra) {
      setF(ctx, `700 ${small}px ${FONT}`);
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'alphabetic';
      fT(ctx, '  ' + extra, x + 2 + nw, y + 5 + big * 0.86);
      ctx.textBaseline = 'top';
    }
    setF(ctx, `700 ${small}px ${FONT}`);
    ctx.fillStyle = lp.landed ? '#5fe39a' : 'rgba(255,255,255,0.6)';
    fT(ctx, resA, x + 2, y + 5 + big * 1.1);
    if (resB) {
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      fT(ctx, resB, x + 2 + mW(ctx, resA), y + 5 + big * 1.1);
    }
    hRestore(ctx);
  }

  // Body pad config for fight mode: lean (+ toward the bag) and duck from state.fight, live Wind-up meter.
  function fightPanelCfg(d, F) {
    let bx = d.bX, by = d.bY;
    if (isFinite(F.lean)) bx = clamp(F.lean, -1, 1) * F.face;
    if (isFinite(F.duck)) by = F.duck > 0.02 ? -clamp(F.duck, 0, 1) : Math.max(0, isFinite(d.bY) ? d.bY : 0);
    if (!isFinite(bx) && isFinite(by)) bx = 0;
    if (!isFinite(by) && isFinite(bx)) by = 0;
    return {
      label: 'Body', dir: F.face, dirLabels: ['bag', 'away'], arrow: F.face, bottomLabel: 'duck',
      bx, by, panelAlpha: 0.95,
      meter: { label: 'Wind-up', value: F.charge > 0.01 ? F.charge : 0, color: v => mix(C_WHITE, C_ACCENT, v), warnAt: NaN,
        best: NaN },
    };
  }

  // Ghost of the last recognised gesture (straight = through the middle, uppercut = under, haymaker = over).
  function drawGhost(ctx, type, X, Y, SP, a) {
    const cY = type === 'uppercut' ? -1.3 : type === 'haymaker' ? 1.3 : 0;
    const col = TYPE_COL[type];
    const x0 = -0.78, x2 = 0.72;
    hSave(ctx);
    ctx.globalAlpha = a;
    ctx.strokeStyle = col; ctx.fillStyle = col;
    ctx.lineWidth = Math.max(2, SP * 0.022); ctx.lineCap = 'round';
    ctx.setLineDash([5, 4]);
    ctx.beginPath(); ctx.moveTo(X(x0), Y(0)); ctx.quadraticCurveTo(X(0), Y(cY), X(x2), Y(0)); ctx.stroke();
    ctx.setLineDash([]);
    // arrow head along the end tangent
    const ex = X(x2), ey = Y(0), tx = ex - X(0), ty = ey - Y(cY);
    const tl = Math.hypot(tx, ty) || 1, ux = tx / tl, uy = ty / tl, px = -uy, py = ux;
    const hs = Math.max(5, SP * 0.06);
    ctx.beginPath();
    ctx.moveTo(ex + ux * hs * 0.6, ey + uy * hs * 0.6);
    ctx.lineTo(ex - ux * hs * 0.6 + px * hs * 0.55, ey - uy * hs * 0.6 + py * hs * 0.55);
    ctx.lineTo(ex - ux * hs * 0.6 - px * hs * 0.55, ey - uy * hs * 0.6 - py * hs * 0.55);
    ctx.closePath(); ctx.fill();
    // name chip on the path's apex (above the line for a straight)
    const ly = type === 'uppercut' ? -0.62 : type === 'haymaker' ? 0.62 : 0.42;
    const name = gestureName(type);
    setF(ctx, `800 11px ${FONT}`);
    const chW = mW(ctx, name) + 10, chH = 16;
    const lx = X(0), lyy = Y(ly);
    ctx.globalAlpha = Math.min(1, a + 0.15);
    ctx.fillStyle = 'rgba(16,22,30,0.88)';
    rr(ctx, lx - chW / 2, lyy - chH / 2, chW, chH, 8); ctx.fill();
    ctx.fillStyle = col; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    fT(ctx, name, lx, lyy + 0.5);
    hRestore(ctx);
  }

  // Bottom-right in fight mode: round "Right stick" punch pad (+ force meter when there is room).
  function drawPunchPad(ctx, w, h, F, L, leftEdge, t) {
    const { pad, ip, lf } = L;
    // Pad size: up to 150 px. It may rise a little above the floor line (36 % band) while the panel stays
    // in the right part of the screen; if it would reach toward the middle (narrow screens) it keeps
    // to the band below the floor line like the walk panels.
    const fitSize = band => Math.floor(Math.max(64, Math.min(150, band - 2 * ip - lf - 5)));
    let SP = fitSize(h * 0.36 - pad - 3);
    const sf = 11;                                   // side-label font
    setF(ctx, `800 ${sf}px ${FONT}`);
    let sideW = Math.ceil(Math.max(mW(ctx, 'back'), mW(ctx, 'throw'))) + 8;
    setF(ctx, `700 ${lf}px ${FONT}`);
    const colW = Math.ceil(Math.max(L.barW, mW(ctx, 'Force'), mW(ctx, '9.9 kN')));
    let useForce = w >= 480;
    const avail = w - pad - leftEdge - 10;
    const width = () => ip + 2 * sideW + SP + (useForce ? L.gap + colW : 0) + ip;
    if (width() > avail) useForce = false;
    if (w - pad - width() < w * 0.6) SP = fitSize(h * (1 - GROUND_FRAC) - pad - 3);
    if (width() > avail) SP = Math.floor(Math.max(56, avail - 2 * ip - 2 * sideW));
    if (width() > avail) sideW = 0;
    if (width() > avail) return;
    const pw = width(), ph = ip + SP + 5 + lf + ip;
    const px0 = w - pad - pw, py0 = h - pad - ph;
    panel(ctx, px0, py0, pw, ph, 10, 0.95);

    const sx = px0 + ip + sideW, sy = py0 + ip;
    const cx = sx + SP / 2, cy = sy + SP / 2;
    const R = SP / 2 - 7;                            // stick gate radius (room for the wind-up ring)
    const f = F.face;
    const X = xr => cx + xr * f * R;                 // facing-relative stick x -> screen
    const Y = y => cy - y * R;                       // stick y (up +) -> screen

    // gate with BACK / FORWARD zones (relative to facing)
    hSave(ctx);
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.clip();
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fillRect(cx - R, cy - R, 2 * R, 2 * R);
    const z = (a, b) => [Math.min(X(a), X(b)), Math.abs(X(b) - X(a))];
    const [bz, bzw] = z(-0.5, -1.05), [fz, fzw] = z(0.5, 1.05);
    ctx.fillStyle = 'rgba(255,255,255,0.14)'; ctx.fillRect(bz, cy - R, bzw, 2 * R);
    ctx.fillStyle = 'rgba(255,90,31,0.28)'; ctx.fillRect(fz, cy - R, fzw, 2 * R);
    ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - R, cy + 0.5); ctx.lineTo(cx + R, cy + 0.5);
    ctx.moveTo(cx + 0.5, cy - R); ctx.lineTo(cx + 0.5, cy + R);
    ctx.stroke();
    if (SP >= 100) {                                 // uppercut / haymaker thresholds (y = -/+0.45)
      ctx.strokeStyle = 'rgba(255,255,255,0.2)'; ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(X(-0.5), Y(0.45)); ctx.lineTo(X(0.5), Y(0.45));
      ctx.moveTo(X(-0.5), Y(-0.45)); ctx.lineTo(X(0.5), Y(-0.45));
      ctx.stroke(); ctx.setLineDash([]);
    }
    hRestore(ctx);
    ctx.strokeStyle = 'rgba(255,255,255,0.4)'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.stroke();

    // ghost of the punch being formed (live preview), else of the last recognised gesture: bright when
    // new, settling to a faint reminder
    if (F.preview) drawGhost(ctx, F.preview, X, Y, SP, 0.9);
    else if (FT.ghostType) {
      const a = reduceMotion ? 0.7 : clamp(1 - (t - FT.ghostAt) / 2200, 0.35, 0.95);
      drawGhost(ctx, FT.ghostType, X, Y, SP, a);
    }

    // live trail (last ~600 ms), fading with age
    const tr = F.trail;
    if (tr.length > 1) {
      hSave(ctx);
      ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(2, SP * 0.026);
      ctx.strokeStyle = '#ffffff';
      const n = tr.length, hasAge = tr.every(q => isFinite(q.age));
      for (let i = 1; i < n; i++) {
        const a = hasAge ? clamp(1 - Math.max(tr[i - 1].age, tr[i].age) / 650, 0, 1) : i / (n - 1);
        if (a <= 0.02) continue;
        const [x0, y0] = inGate(tr[i - 1].x, tr[i - 1].y), [x1, y1] = inGate(tr[i].x, tr[i].y);
        ctx.globalAlpha = a * 0.85;
        ctx.beginPath(); ctx.moveTo(cx + x0 * R, cy - y0 * R); ctx.lineTo(cx + x1 * R, cy - y1 * R); ctx.stroke();
      }
      hRestore(ctx);
    }

    // wind-up ring: fills from 12 o'clock toward the BACK side as the stick is held back
    const ch = F.charge;
    if (ch > 0.01) {
      const rr2 = R + 4;
      hSave(ctx);
      ctx.lineWidth = 3.5; ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.beginPath(); ctx.arc(cx, cy, rr2, 0, TAU); ctx.stroke();
      ctx.strokeStyle = rgb(mix(C_WHITE, C_ACCENT, clamp(ch / 0.8, 0, 1)));
      if (ch >= 0.8) { ctx.shadowColor = 'rgba(255,90,31,0.9)'; ctx.shadowBlur = 8; }
      const a0 = -Math.PI / 2, sweep = ch * TAU * 0.999;
      ctx.beginPath(); ctx.arc(cx, cy, rr2, a0, a0 - f * sweep, f > 0); ctx.stroke();
      hRestore(ctx);
    }

    // live aim dot (accent in the throw zone, ringed while chambered in the back zone)
    if (F.aim) {
      const [gx, gy] = inGate(F.aim.x, F.aim.y);
      const xr = F.aim.x * f;
      const ax = cx + gx * R, ay = cy - gy * R;
      const dr = Math.max(4.5, SP * 0.06);
      ctx.fillStyle = xr >= 0.5 ? ACCENT : '#ffffff';
      ctx.beginPath(); ctx.arc(ax, ay, dr, 0, TAU); ctx.fill();
      ctx.strokeStyle = INK; ctx.lineWidth = 1.5; ctx.stroke();
      if (xr <= -0.5) {
        ctx.strokeStyle = ACCENT; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(ax, ay, dr + 3, 0, TAU); ctx.stroke();
      }
    }

    // side labels: "back" beside the back zone, "throw" beside the forward zone
    if (sideW > 0) {
      setF(ctx, `800 ${sf}px ${FONT}`);
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const leftX = sx - sideW / 2, rightX = sx + SP + sideW / 2;
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      fT(ctx, 'back', f > 0 ? leftX : rightX, cy);
      ctx.fillStyle = '#ff9b73';
      fT(ctx, 'throw', f > 0 ? rightX : leftX, cy);
    }

    // caption: wind-up % while chambering, else the stick's name
    setF(ctx, `700 ${lf}px ${FONT}`);
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    if (ch > 0.05) { ctx.fillStyle = '#ff9b73'; fT(ctx, `wind-up ${Math.round(ch * 100)}%`, cx, sy + SP + 5); }
    else { ctx.fillStyle = 'rgba(255,255,255,0.92)'; fT(ctx, 'Right stick', cx, sy + SP + 5); }

    // force meter (last landed punch, N) with a best-so-far tick
    if (useForce) {
      const colX = sx + SP + sideW + L.gap;
      const bx = colX + (colW - L.barW) / 2, pctH = lf + 4, by = sy + pctH, bh = SP - pctH;
      const lp = F.lastPunch;
      const nN = lp && lp.landed && isFinite(lp.newtons) ? Math.max(0, lp.newtons) : NaN;
      ctx.fillStyle = 'rgba(255,255,255,0.15)';
      rr(ctx, bx, by, L.barW, bh, L.barW / 2); ctx.fill();
      if (isFinite(nN) && nN > 0) {
        const frac = clamp(nN / FORCE_MAX, 0, 1), fh = Math.max(L.barW, bh * frac);
        hSave(ctx);
        rr(ctx, bx, by, L.barW, bh, L.barW / 2); ctx.clip();
        ctx.fillStyle = rgb(mix([255, 190, 160], C_ACCENT, frac));
        ctx.fillRect(bx, by + bh - fh, L.barW, fh);
        hRestore(ctx);
      }
      if (FT.bestForce > 0) {
        ctx.fillStyle = '#ffd84a';
        ctx.fillRect(bx - 3, by + bh * (1 - clamp(FT.bestForce / FORCE_MAX, 0, 1)) - 1, L.barW + 6, 2);
      }
      setF(ctx, `700 ${lf}px ${FONT}`);
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      const txt = isFinite(nN) ? `${(nN / 1000).toFixed(1)} kN` : (lp && !lp.landed ? 'miss' : '–');
      ctx.fillStyle = isFinite(nN) ? 'rgba(255,255,255,0.92)' : 'rgba(255,255,255,0.55)';
      fT(ctx, txt, colX + colW / 2, sy);
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      fT(ctx, 'Force', colX + colW / 2, sy + SP + 5);
    }
  }

  function drawFightHud(ctx, w, h, d, F, L, t) {
    const sb = drawFightStatus(ctx, w, h, d, F, L, t);
    if (w >= 200 && h >= 150) {
      const p = drawComPanel(ctx, w, h, d, L, t, fightPanelCfg(d, F));
      drawPunchPad(ctx, w, h, F, L, p.x + p.w, t);
    }
    drawComboBadge(ctx, w, L, sb, t);
    drawPunchCard(ctx, w, L, F, sb.y + sb.h + 8, t);
  }

  // ======================= v5: parkour =======================
  // Walk mode only (never in fight mode). Everything reads state.parkour defensively (missing / partial is fine):
  // - the status word shows the move in progress ("Hanging", "Kong vault!") instead of "Standing";
  // - a small HINT pill under the status block from parkour.near / parkour.move ("push left stick up to climb");
  // - a MOVE CARD ("KONG VAULT", "CLIMB UP", ...) for ~1.2 s whenever parkour.last changes (content key, not identity),
  //   stacked under the jump landing card.
  const PK_BLUE = '#7fd3ff', PK_GOLD = '#ffd84a', PK_GREEN = '#5fe39a', PK_ORANGE = '#ff9b73', PK_PALE = '#d6e6f2';
  const PK_MOVES = {
    stepUp: { card: 'STEP UP', col: PK_PALE },
    stepDown: { card: 'STEP DOWN', col: PK_PALE },
    mantle: { card: 'MANTLE', title: 'Mantling', col: PK_BLUE, end: 'on', what: 'hands on top, push up' },
    kong: { card: 'KONG VAULT', title: 'Kong vault!', col: PK_GOLD, end: 'over', what: 'hands on, legs through' },
    grab: { card: 'GRAB', title: 'Grab!', col: PK_BLUE, what: 'caught the edge' },
    hang: { card: 'HANG', title: 'Hanging', col: PK_BLUE, what: 'feet on the wall' },
    climbUp: { card: 'CLIMB UP', title: 'Climbing up', col: PK_BLUE, end: 'on', what: 'pull up, step on top' },
    drop: { card: 'DROP', title: 'Dropping', col: PK_ORANGE, end: 'drop', what: 'let go' },
    catLeap: { card: 'CAT LEAP', title: 'Cat leap!', col: PK_GOLD, what: 'flying to the wall' },
    precision: { card: 'PRECISION', title: 'Precision', col: PK_GREEN, end: 'on', what: 'stick the landing' },
    balance: { card: 'BALANCE', title: 'Balancing', col: PK_GREEN, what: 'on the narrow top' },
    vaultOver: { card: 'VAULT', title: 'Vaulting', col: PK_GOLD, end: 'over', what: 'over the top' },
    roll: { card: 'ROLL', title: 'Rolling', col: PK_ORANGE, end: 'drop', what: 'over the shoulder' },
    wallRun: { card: 'WALL RUN', title: 'Wall run!', col: PK_GOLD, what: 'up the wall' },
  };
  // any other (researched) move: "speedVault" -> card "SPEED VAULT", title "Speed vault"
  function pkInfo(move) {
    const k = PK_MOVES[move];
    if (k) return k;
    const words = String(move).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
    if (!words) return null;
    return { card: words.toUpperCase().slice(0, 24), title: (words[0].toUpperCase() + words.slice(1)).slice(0, 24), col: PK_BLUE };
  }
  const PX_PER_M = 97;
  const metres = px => `${(Math.max(0, px) / PX_PER_M).toFixed(1)} m`;

  function readParkour(state) {
    const S = obj(state);
    if (!S.parkour || typeof S.parkour !== 'object') return null;
    const P = S.parkour, N = P.near && typeof P.near === 'object' ? P.near : null, LA = P.last && typeof P.last === 'object' ? P.last : null;
    const str = v => (typeof v === 'string' && v ? v : null);
    return {
      move: str(P.move), phase: str(P.phase), t: num(P.t, NaN), ground: num(P.ground, NaN),
      on: P.on === undefined ? null : P.on,
      near: N ? { id: N.id === undefined ? null : N.id, kind: str(N.kind), rise: num(N.rise, NaN), dist: num(N.dist, NaN), can: str(N.can) } : null,
      last: LA && str(LA.move) ? { move: LA.move, t: num(LA.t, NaN), ok: LA.ok !== false } : null,
      count: Math.trunc(num(P.count, -1)),
    };
  }
  // the obstacle an id refers to (window.World is optional)
  function pkObstacle(id) {
    if (id === null || id === undefined) return null;
    try {
      const W = window.World, list = W && W.OBSTACLES;
      if (!list || typeof list.length !== 'number') return null;
      if (typeof id === 'number' && list[id] && list[id].id === id) return list[id];
      for (let i = 0; i < list.length; i++) if (list[i] && (list[i].id === id || list[i].name === id)) return list[i];
    } catch (e) { /* ignore */ }
    return null;
  }
  const pkName = o => (o && typeof o.name === 'string' && o.name ? o.name : null);

  const PKT = { key: null, at: -1, card: null, hiGround: 0, hiAt: -1, lastNear: null };
  function trackParkour(K, d, t) {
    // remember what he dealt with: the last obstacle he was near, the highest surface of the last ~2 s
    if (K.near && K.near.id !== null) PKT.lastNear = K.near;
    const g = isFinite(K.ground) ? K.ground : 0;
    if (g >= PKT.hiGround || t - PKT.hiAt > 2000) { PKT.hiGround = g; PKT.hiAt = t; }
    const l = K.last;
    const key = l ? [K.count, l.move, l.t, l.ok].join('|') : null;
    if (key === PKT.key) return;
    PKT.key = key;
    const info = l ? pkInfo(l.move) : null;
    if (!info) { PKT.at = -1; PKT.card = null; return; }
    // the card's sub-line: onto what, over what, from how high
    let sub = null;
    if (!l.ok) sub = "didn't make it";
    else if (info.end === 'on') {
      const o = pkObstacle(K.on);
      if (pkName(o)) sub = `onto the ${pkName(o)} · ${metres(o.top)}`;
      else if (g > 2) sub = `${metres(g)} up`;
    } else if (info.end === 'over') {
      const o = pkObstacle(PKT.lastNear && PKT.lastNear.id);
      if (pkName(o)) sub = `over the ${pkName(o)}`;
    } else if (info.end === 'drop') {
      const h = PKT.hiGround - g;
      if (h > 20) sub = `from ${metres(h)}`;
    }
    PKT.at = t; PKT.card = { word: info.card, col: l.ok ? info.col : 'rgba(255,255,255,0.6)', sub, ok: l.ok };
  }

  // the status word while a move is in progress (stepping keeps the walk words)
  function drawParkourStatus(ctx, w, h, d, K, L, hintSub) {
    if (!K.move || d.phase !== 'up') return null;
    const info = pkInfo(K.move);
    if (!info || !info.title) return null;
    const o = pkObstacle(K.on), n = pkName(o);
    let sub;
    if (n) sub = [`on the ${n} · ${metres(o.top)}`, `on the ${n}`, metres(o.top)];
    else if (info.what) sub = info.what;
    else if (K.near && isFinite(K.near.rise) && K.near.rise > 2) sub = [`${metres(K.near.rise)} high`, ''];
    else sub = 'parkour';
    if (hintSub) return drawTitleBlock(ctx, w, L, info.title, info.col, hintSub, 0.36, PK_BLUE);
    return drawTitleBlock(ctx, w, L, info.title, info.col, sub, 0.36);
  }

  // what he stands on (for the walk status sub-line), when it is not the floor
  function standingOn(K) {
    if (K.move || !(K.ground > 2)) return null;
    const o = pkObstacle(K.on), n = pkName(o);
    return n ? `on the ${n} · ${metres(K.ground)}` : `${metres(K.ground)} up`;
  }

  // The hint for right now, or null. text = candidates, longest first; icon = the stick move it asks for.
  function parkourHint(K, d, input) {
    if (d.phase !== 'up') return null;
    const kb = obj(input).source === 'keyboard';
    const mv = K.move;
    if (mv === 'hang' || K.phase === 'hang') {
      return { icon: 'updown', text: kb ? ['W = climb up · S = let go', 'W climb · S drop']
        : ['left stick up = climb · down = let go', 'up = climb · down = let go', 'up climb · down drop'] };
    }
    if (mv === 'balance') {
      return { icon: 'lean', text: kb ? ['A / D to balance · walk or Space to get off', 'A / D to balance']
        : ['lean the left stick to balance · walk or jump off', 'lean to balance · walk or jump off', 'lean to balance'] };
    }
    if (mv || d.airborne) return null;                                   // busy
    const n = K.near;
    if (!n) return null;
    let can = n.can;
    if (!can && isFinite(n.rise)) {
      // no verdict from the game: decide from the height bands
      can = n.rise < 18 ? null : n.rise <= 52 ? 'step' : n.rise <= 155 ? (n.kind === 'thin' ? 'precision' : 'mantle')
        : n.rise <= 290 ? 'jumpGrab' : 'none';
    }
    const fade = isFinite(n.dist) ? clamp(1.35 - n.dist / 220, 0.55, 1) : 1;
    const thin = n.kind === 'thin';
    const kongable = isFinite(n.rise) && n.rise >= 60 && n.rise <= 115;
    let r = null;
    if (can === 'mantle') {
      const up = kb ? 'press W to climb' : 'push left stick up to climb';
      r = { icon: 'up', text: kongable ? [`${up} · run at it = monkey vault`, up, kb ? 'W = climb' : 'stick up = climb'] : [up, kb ? 'W = climb' : 'stick up = climb'] };
      if (thin) r.text.unshift(kb ? 'Space = onto it · Space + A/D = over · W = climb' : 'jump = onto the wall · jump + sideways = over');
    } else if (can === 'kong') r = { icon: 'run', text: ['keep running = monkey vault', 'run = monkey vault', 'run = kong'] };
    else if (can === 'jumpGrab') r = { icon: 'jump', text: kb ? ['Space to jump and grab the edge', 'Space = grab the edge'] : ['jump to grab the edge', 'jump = grab'] };
    else if (can === 'precision' || can === 'vault') {
      r = { icon: 'jump', text: kb ? ['Space = onto the wall · Space + A/D = over', 'Space = onto it · +A/D = over', 'Space · Space+A/D']
        : ['jump = onto the wall · jump + sideways = over', 'jump = onto it · + sideways = over', 'jump = on top · + side = over', 'jump · jump + sideways'] };
    } else if (can === 'none' && isFinite(n.rise) && n.rise > 155) r = { icon: 'stop', text: ['too high to climb', 'too high'] };
    if (r) r.alpha = fade;
    return r;
  }

  // narrow / short stages: the hint replaces the status sub-line (longest that fits in ~55 % of the width)
  function hintSubLine(ctx, w, L, hint) {
    const big = clamp(w * 0.075, 24, 52), small = clamp(big * 0.36, 12, 18);
    setF(ctx, `600 ${small}px ${FONT}`);
    return fit(ctx, hint.text, Math.max(120, w * 0.55 - L.pad));
  }

  // a tiny left-stick gate showing the motion the hint asks for
  function drawHintIcon(ctx, kind, cx, cy, R) {
    hSave(ctx);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(255,255,255,0.45)'; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.stroke();
    ctx.strokeStyle = PK_BLUE; ctx.fillStyle = PK_BLUE; ctx.lineWidth = Math.max(1.6, R * 0.22);
    const a = R * 0.62;
    const chev = (x, y, dx, dy) => {                 // chevron pointing along (dx, dy)
      ctx.beginPath(); ctx.moveTo(x - dy * a * 0.45 - dx * a * 0.35, y + dx * a * 0.45 - dy * a * 0.35);
      ctx.lineTo(x + dx * a * 0.25, y + dy * a * 0.25);
      ctx.lineTo(x + dy * a * 0.45 - dx * a * 0.35, y - dx * a * 0.45 - dy * a * 0.35); ctx.stroke();
    };
    if (kind === 'up') { chev(cx, cy - a * 0.35, 0, -1); ctx.beginPath(); ctx.arc(cx, cy + a * 0.35, R * 0.18, 0, TAU); ctx.fill(); }
    else if (kind === 'updown') { chev(cx, cy - a * 0.45, 0, -1); chev(cx, cy + a * 0.45, 0, 1); }
    else if (kind === 'jump') {
      // down, then flick up
      ctx.beginPath(); ctx.moveTo(cx - a * 0.55, cy - a * 0.1); ctx.lineTo(cx - a * 0.1, cy + a * 0.6); ctx.lineTo(cx + a * 0.45, cy - a * 0.55); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx + a * 0.45, cy - a * 0.55); ctx.lineTo(cx + a * 0.05, cy - a * 0.45); ctx.moveTo(cx + a * 0.45, cy - a * 0.55); ctx.lineTo(cx + a * 0.5, cy - a * 0.15); ctx.stroke();
    } else if (kind === 'run') { chev(cx - a * 0.3, cy, 1, 0); chev(cx + a * 0.25, cy, 1, 0); }
    else if (kind === 'lean') { chev(cx - a * 0.45, cy, -1, 0); chev(cx + a * 0.45, cy, 1, 0); }
    else { ctx.strokeStyle = PK_ORANGE; ctx.beginPath(); ctx.moveTo(cx - a * 0.5, cy); ctx.lineTo(cx + a * 0.5, cy); ctx.stroke(); }
    hRestore(ctx);
  }

  // the hint pill (left-aligned under the status block); returns its rect
  // He stands at 40..60 % of the width (the camera leads him a little), so the pill ends at 40 %.
  function drawHint(ctx, w, L, y, hint) {
    const fs = Math.round(clamp(w * 0.03, 12, 15));
    const R = Math.round(fs * 0.62);
    setF(ctx, `700 ${fs}px ${FONT}`);
    const x = L.pad - 8, padL = 8, gap = 7;
    const maxText = w * 0.4 - x - padL - 2 * R - gap - 12;
    const text = fit(ctx, hint.text, maxText);
    if (mW(ctx, text) > maxText) return null;
    const tw = mW(ctx, text);
    const bh = Math.max(fs + 12, 2 * R + 8), bw = padL + 2 * R + gap + tw + 12;
    hSave(ctx);
    ctx.globalAlpha = clamp(num(hint.alpha, 1), 0, 1);
    ctx.fillStyle = 'rgba(16,24,32,0.78)';
    rr(ctx, x, y, bw, bh, bh / 2); ctx.fill();
    ctx.strokeStyle = 'rgba(127,211,255,0.35)'; ctx.lineWidth = 1;
    rr(ctx, x + 0.5, y + 0.5, bw - 1, bh - 1, bh / 2); ctx.stroke();
    drawHintIcon(ctx, hint.icon, x + padL + R, y + bh / 2, R);
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    fT(ctx, text, x + padL + 2 * R + gap, y + bh / 2 + 1, maxText);
    hRestore(ctx);
    return { x, y, w: bw, h: bh };
  }

  // The move card (like the landing card: big name, a coloured bar, one sub-line), in the top-right corner: free sky
  // at every width, clear of the status / hint / landing card stack on the left and of him in the middle. Below the
  // "no controller" line game.js prints there. Pops in, fades out.
  const PK_CARD_MS = 1200, PK_CARD_FADE = 350;
  function drawMoveCard(ctx, w, L, sb, input, t) {
    const c = PKT.card;
    if (!c || PKT.at < 0) return;
    const age = t - PKT.at;
    if (age < 0 || age > PK_CARD_MS) return;
    let alpha = 1;
    if (age > PK_CARD_MS - PK_CARD_FADE && !reduceMotion) alpha = (PK_CARD_MS - age) / PK_CARD_FADE;
    const big = clamp(w * 0.045, 18, 32), small = clamp(big * 0.5, 12, 16);
    const maxW = Math.max(110, w * 0.4 - L.pad - 16);
    hSave(ctx);
    ctx.globalAlpha = clamp(alpha, 0, 1);
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    setF(ctx, `800 ${big}px ${FONT}`);
    const ww = Math.min(mW(ctx, c.word), maxW);
    setF(ctx, `600 ${small}px ${FONT}`);
    const sub = c.sub ? fit(ctx, [c.sub, c.sub.split(' · ')[0]], maxW) : '';
    const sw = sub ? Math.min(mW(ctx, sub), maxW) : 0;
    const bw = Math.max(ww, sw) + 18;
    const bh = big * 1.1 + (sub ? small * 1.3 : 0) + 10;
    const x = w - L.pad + 8 - bw + 10;               // text x (the card spans x - 10 .. w - pad + 8)
    let y = L.pad - 6;
    if (obj(input).connected !== true) y += Math.round(clamp(w * 0.03, 12, 15)) + 12;
    if (x - 10 < sb.x + sb.w + 10) y = Math.max(y, sb.y + sb.h + 8);
    // a quick pop as it appears (anchored at its right edge)
    if (!reduceMotion && age < 160) {
      const s = 1 + 0.12 * (1 - age / 160), ax = w - L.pad + 8;
      ctx.translate(ax, y + bh / 2); ctx.scale(s, s); ctx.translate(-ax, -(y + bh / 2));
    }
    ctx.fillStyle = 'rgba(16,24,32,0.8)';
    rr(ctx, x - 10, y, bw, bh, 12); ctx.fill();
    ctx.fillStyle = c.col;
    rr(ctx, x - 10, y + 8, 4, bh - 16, 2); ctx.fill();
    setF(ctx, `800 ${big}px ${FONT}`);
    fT(ctx, c.word, x + 2, y + 5, maxW);
    if (sub) {
      setF(ctx, `600 ${small}px ${FONT}`);
      ctx.fillStyle = c.ok ? 'rgba(255,255,255,0.92)' : 'rgba(255,255,255,0.6)';
      fT(ctx, sub, x + 2, y + 5 + big * 1.1, maxW);
    }
    hRestore(ctx);
  }

  // ---------- layout ----------
  function layout(w, h) {
    const pad = w < 480 ? 10 : 18;
    const lf = Math.round(clamp(w * 0.026, 10, 13));
    const ip = w < 480 ? 6 : 9;
    // Bottom panels should start at or below the ground line where space allows.
    const band = h * (1 - GROUND_FRAC) - pad - 3;
    let padSize = clamp(w * 0.13, 64, 128);
    padSize = Math.floor(Math.max(56, Math.min(padSize, band - 2 * ip - lf - 5)));
    const barW = Math.round(clamp(padSize * 0.12, 8, 13));
    const gap = w < 480 ? 6 : 10;
    const gaugeW = Math.round(clamp(w * 0.37, 150, 410));
    const barH = Math.round(clamp(w * 0.012, 10, 14));
    return { pad, lf, ip, padSize, barW, gap, gaugeW, barH };
  }

  function draw(ctx, w, h, input, state) {
    if (!ctx || typeof ctx.save !== 'function') return;
    w = num(w, 0); h = num(h, 0);
    if (w < 40 || h < 40) return;
    let saved = false;
    fontStack.length = 0; wantFont = '10px sans-serif';
    try {
      hSave(ctx); saved = true;
      ctx.setLineDash && ctx.setLineDash([]);
      ctx.globalAlpha = 1; ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';
      const d = readAll(input, state);
      const L = layout(w, h);
      const t = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      const F = readFight(input, state);
      if (F) {
        // fight mode: no jump charge / landing card / speed gauge
        trackFight(F, t);
        drawFightHud(ctx, w, h, d, F, L, t);
      } else {
        trackLanding(d, t);
        const K = readParkour(state);                       // v5 parkour (null until game.js provides it)
        if (K) trackParkour(K, d, t);
        const hint = K ? parkourHint(K, d, input) : null;
        // roomy: the hint is its own pill under the status; else it becomes the status sub-line
        const roomy = w >= 560 && h >= 330;
        const hintSub = hint && !roomy ? hintSubLine(ctx, w, L, hint) : null;
        const sb = (K && drawParkourStatus(ctx, w, h, d, K, L, hintSub))
          || drawStatus(ctx, w, h, d, L, K ? standingOn(K) : null, hintSub);
        if (w >= 200 && h >= 150) {
          const p = drawComPanel(ctx, w, h, d, L, t);
          drawGauge(ctx, w, h, d, L, p.x + p.w);
          drawJumpCharge(ctx, w, h, d, L, p, t);
        }
        // the parkour hint pill under the status block (the landing card moves below it); the move card top-right
        let top = sb;
        if (hint && roomy) {
          const hb = drawHint(ctx, w, L, sb.y + sb.h + 6, hint);
          if (hb) top = { x: sb.x, y: sb.y, w: sb.w, h: hb.y + hb.h - sb.y };
        }
        drawLandingCallout(ctx, w, h, L, top, t);
        if (K) drawMoveCard(ctx, w, L, sb, input, t);
      }
    } catch (e) {
      // never break the game loop
    } finally {
      if (saved) { try { hRestore(ctx); } catch (e) { /* ignore */ } }
    }
  }

  window.Hud = { draw, ZONES, LEAN_FULL };
})();
