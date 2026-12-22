// Ragdoll walker v2 HUD: pure canvas drawing, called by game.js every frame (see CONTRACT.md).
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
  function panel(ctx, x, y, w, h, r) {
    ctx.fillStyle = 'rgba(20,27,35,0.9)';
    rr(ctx, x, y, w, h, r); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.16)'; ctx.lineWidth = 1;
    rr(ctx, x + 0.5, y + 0.5, w - 1, h - 1, r); ctx.stroke();
  }

  // White text with a soft offset shadow (v1 style).
  function shadowText(ctx, text, x, y, color, sh) {
    ctx.fillStyle = sh || 'rgba(10,30,50,0.35)';
    ctx.fillText(text, x + 1.5, y + 2);
    ctx.fillStyle = color || '#ffffff';
    ctx.fillText(text, x, y);
  }

  // Pick the longest candidate that fits in maxW with the current font.
  function fit(ctx, candidates, maxW) {
    for (const c of candidates) if (ctx.measureText(c).width <= maxW) return c;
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
  function drawStatus(ctx, w, h, d, L) {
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
    const big = clamp(w * 0.075, 24, 52);
    const small = clamp(big * 0.36, 12, 18);
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    // subtle dark backing pill so the white text reads over clouds and the sun
    ctx.font = `800 ${big}px ${FONT}`;
    const lw = ctx.measureText(label).width;
    ctx.font = `600 ${small}px ${FONT}`;
    const sw = ctx.measureText(sub).width;
    const bx = L.pad - 8, by = L.pad - 6;
    const bw = Math.min(w - 2 * bx, Math.max(lw, sw + 1) + 18);
    const bh = big * 1.05 + small * 1.25 + 12;
    ctx.fillStyle = 'rgba(16,30,44,0.36)';
    rr(ctx, bx, by, bw, bh, 12); ctx.fill();
    ctx.font = `800 ${big}px ${FONT}`;
    shadowText(ctx, label, L.pad, L.pad, color, 'rgba(10,30,50,0.35)');
    ctx.font = `600 ${small}px ${FONT}`;
    shadowText(ctx, sub, L.pad + 1, L.pad + big * 1.05, '#ffffff', 'rgba(5,15,25,0.7)');
    return { x: bx, y: by, w: bw, h: bh };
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
    ctx.font = `800 ${lf}px ${FONT}`;
    const labW = Math.max(ctx.measureText('Jump').width, ctx.measureText('flick up!').width);
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    let a = 1;
    if (ready && !reduceMotion) a = 0.7 + 0.3 * (0.5 + 0.5 * Math.sin(t / 110));
    ctx.globalAlpha = a;
    ctx.fillStyle = ready ? '#ff9b73' : 'rgba(255,255,255,0.92)';
    ctx.fillText(ready ? 'flick up!' : 'Jump', cx0 + ip + 2, cy0 + ch / 2 + 1);
    ctx.globalAlpha = 1;
    // charge bar
    const bx = cx0 + ip + 2 + labW + 8, bw = cx0 + cw - ip - 2 - bx, bh = Math.max(6, Math.round(ch * 0.32));
    const by = cy0 + (ch - bh) / 2;
    if (bw < 16) return;
    ctx.fillStyle = 'rgba(255,255,255,0.15)';
    rr(ctx, bx, by, bw, bh, bh / 2); ctx.fill();
    ctx.save();
    rr(ctx, bx, by, bw, bh, bh / 2); ctx.clip();
    ctx.fillStyle = rgb(mix(C_WHITE, C_ACCENT, clamp(load / 0.6, 0, 1)));
    ctx.fillRect(bx, by, bw * load, bh);
    ctx.restore();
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
    ctx.font = `800 ${big}px ${FONT}`;
    const ww = ctx.measureText(info.word).width;
    ctx.font = `700 ${small}px ${FONT}`;
    const fw = flip ? ctx.measureText('  ' + flip).width : 0;
    let statText = stats.join(' · ');
    const maxW = w - 2 * L.pad - 16;
    if (ctx.measureText(statText).width > maxW) statText = stats.slice(0, 2).join(' · ');
    const sw = ctx.measureText(statText).width;
    const bw = Math.min(maxW + 16, Math.max(ww + fw, sw) + 18);
    const bh = big * 1.1 + (statText ? small * 1.3 : 0) + 10;
    ctx.fillStyle = 'rgba(16,24,32,0.78)';
    rr(ctx, x - 8, y, bw, bh, 12); ctx.fill();
    ctx.fillStyle = info.col;
    rr(ctx, x - 8, y + 8, 4, bh - 16, 2); ctx.fill();
    ctx.font = `800 ${big}px ${FONT}`;
    ctx.fillStyle = info.col;
    ctx.fillText(info.word, x + 2, y + 5);
    if (flip) {
      ctx.font = `700 ${small}px ${FONT}`;
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText('  ' + flip, x + 2 + ww, y + 5 + big * 0.86);
      ctx.textBaseline = 'top';
    }
    if (statText) {
      ctx.font = `600 ${small}px ${FONT}`;
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.fillText(statText, x + 2, y + 5 + big * 1.1);
    }
    ctx.globalAlpha = 1;
  }

  // ---------- centre-of-mass pad + balance meter (bottom-left) ----------
  function drawComPanel(ctx, w, h, d, L, t) {
    const { pad, ip, lf } = L;
    const S = L.padSize;
    ctx.font = `700 ${lf}px ${FONT}`;
    const balLabel = 'Balance';
    const colW = Math.max(L.barW, Math.ceil(ctx.measureText(balLabel).width));
    // "Centre of mass" label: shrink a step if needed, then widen the gap so it never truncates
    const comLabel = 'Centre of mass';
    let comFont = lf;
    ctx.font = `700 ${comFont}px ${FONT}`;
    if (ctx.measureText(comLabel).width > S + L.gap + 4) { comFont = Math.max(10, lf - 1); ctx.font = `700 ${comFont}px ${FONT}`; }
    const comW = Math.ceil(ctx.measureText(comLabel).width);
    const gap = Math.max(L.gap, comW - S + 10);
    const pw = ip + S + gap + colW + ip;
    const ph = ip + S + 5 + lf + ip;
    const px0 = pad, py0 = h - pad - ph;
    panel(ctx, px0, py0, pw, ph, 10);

    // --- pad square ---
    const sx = px0 + ip, sy = py0 + ip;
    const cx = sx + S / 2, cy = sy + S / 2;
    const dotR = Math.max(4, S * 0.065);
    const r = S / 2 - dotR - 2;              // travel radius for the dots
    ctx.fillStyle = 'rgba(255,255,255,0.07)';
    rr(ctx, sx, sy, S, S, 7); ctx.fill();

    const fallen = d.phase !== 'up';
    const cf = 11;                           // corner-label font (readable minimum)
    // travel-direction half: "lean in" side tinted
    if (d.dir && !fallen) {
      ctx.save();
      rr(ctx, sx, sy, S, S, 7); ctx.clip();
      ctx.fillStyle = 'rgba(255,90,31,0.18)';
      if (d.dir > 0) ctx.fillRect(cx, sy, S / 2, S); else ctx.fillRect(sx, sy, S / 2, S);
      ctx.restore();
      if (S >= 80) {
        ctx.font = `700 ${cf}px ${FONT}`;
        ctx.textBaseline = 'top';
        ctx.fillStyle = 'rgba(255,255,255,0.7)';
        const inX = d.dir > 0 ? sx + S - 4 : sx + 4, backX = d.dir > 0 ? sx + 4 : sx + S - 4;
        ctx.textAlign = d.dir > 0 ? 'right' : 'left'; ctx.fillText('in', inX, sy + 3);
        ctx.textAlign = d.dir > 0 ? 'left' : 'right'; ctx.fillText('back', backX, sy + 3);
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
    const hasBody = isFinite(d.bX) && isFinite(d.bY);
    if (hasBody) {
      if (!isFinite(bodyX) || !isFinite(bodyY)) { bodyX = d.bX; bodyY = d.bY; }
      bodyX += (d.bX - bodyX) * 0.3; bodyY += (d.bY - bodyY) * 0.3;
    } else { bodyX = NaN; bodyY = NaN; }
    const bX = cx + clamp(bodyX, -1, 1) * r;
    const bY = cy - clamp(bodyY, -1, 1) * r;

    // "crouch" axis label: bottom corner on the side away from both dots
    if (S >= 96) {
      ctx.font = `700 ${cf}px ${FONT}`;
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = 'rgba(255,255,255,0.6)';
      const lean = (hasStick ? d.comX : 0) + (hasBody ? bodyX : 0);
      if (lean > 0.05) { ctx.textAlign = 'left'; ctx.fillText('crouch', sx + 4, sy + S - 3); }
      else { ctx.textAlign = 'right'; ctx.fillText('crouch', sx + S - 4, sy + S - 3); }
    }

    // travel arrow (faint), through the centre
    if (d.dir) {
      const len = r * 0.8, x0 = cx - d.dir * len * 0.15, x1 = cx + d.dir * len;
      const hw = Math.max(4, S * 0.06);
      ctx.strokeStyle = 'rgba(255,255,255,0.32)'; ctx.fillStyle = 'rgba(255,255,255,0.32)';
      ctx.lineWidth = Math.max(2, S * 0.025); ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(x0, cy); ctx.lineTo(x1 - d.dir * hw, cy); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x1, cy); ctx.lineTo(x1 - d.dir * hw * 1.6, cy - hw); ctx.lineTo(x1 - d.dir * hw * 1.6, cy + hw);
      ctx.closePath(); ctx.fill();
    }

    // tether: stick -> body
    if (hasStick && hasBody) {
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(stX, stY); ctx.lineTo(bX, bY); ctx.stroke();
      ctx.setLineDash([]);
    }
    // body COM: filled accent dot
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
    ctx.font = `700 ${comFont}px ${FONT}`;
    ctx.fillText(comLabel, Math.max(cx, sx + comW / 2), sy + S + 5);

    // --- balance meter (vertical) ---
    const colX = sx + S + gap;
    const bx = colX + (colW - L.barW) / 2;
    const pctH = lf + 4;
    const by = sy + pctH, bh = S - pctH;
    const hasBal = isFinite(d.balance);
    const bal = hasBal ? clamp(d.balance, 0, 1) : 0;
    ctx.fillStyle = 'rgba(255,255,255,0.15)';
    rr(ctx, bx, by, L.barW, bh, L.barW / 2); ctx.fill();
    if (hasBal) {
      const col = balanceColor(bal);
      let alpha = 1;
      if (bal > 0.85 && !reduceMotion) alpha = 0.65 + 0.35 * (0.5 + 0.5 * Math.sin(t / 90));
      const fh = Math.max(L.barW, bh * bal);
      ctx.save();
      rr(ctx, bx, by, L.barW, bh, L.barW / 2); ctx.clip();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = rgb(col);
      ctx.fillRect(bx, by + bh - fh, L.barW, fh);
      ctx.restore();
    }
    // danger tick at 85 %
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.fillRect(bx - 3, by + bh * 0.15, L.barW + 6, 1.5);
    // value above the bar
    ctx.font = `700 ${lf}px ${FONT}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ctx.fillStyle = hasBal && bal > 0.85 ? rgb(mix(C_RED, C_WHITE, 0.35)) : 'rgba(255,255,255,0.92)';
    ctx.fillText(hasBal ? `${Math.round(bal * 100)}%` : '–', colX + colW / 2, sy);
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.fillText(balLabel, colX + colW / 2, sy + S + 5);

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
    ctx.save();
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
    ctx.restore();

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
      ctx.font = `800 ${zf}px ${FONT}`;
      const room = zoneW - (i === 0 ? 8 : 3);
      const text = [z.name, z.short, z.letter].find(s => ctx.measureText(s).width <= room);
      const mid = (prev + z.to) / 2;
      prev = z.to;
      if (!text) return;
      for (const side of [-1, 1]) {
        const active = activeOn && i === activeZi && activeSide === side;
        ctx.font = `${active ? 800 : 600} ${zf}px ${FONT}`;
        ctx.fillStyle = active ? (i === ZONES.length - 1 ? '#ffb08f' : '#ffffff') : 'rgba(255,255,255,0.55)';
        ctx.fillText(text, xAt(side * mid), my - 4);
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
    ctx.font = `700 ${lf}px ${FONT}`;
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
      ctx.fillText(readout, cx, ry);
    } else {
      const a = readout.slice(0, tri), b = readout.slice(tri);
      const wa = ctx.measureText(a).width, wb = ctx.measureText(b).width;
      const x0 = cx - (wa + wb) / 2;
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.fillText(a, x0, ry);
      ctx.fillStyle = '#ff9b73'; ctx.fillText(b, x0 + wa, ry);
    }
    if (gw >= 300) {
      ctx.font = `600 ${Math.max(10, lf - 1)}px ${FONT}`;
      ctx.fillStyle = 'rgba(255,255,255,0.5)';
      ctx.textAlign = 'left'; ctx.fillText('Speed', gx + ip, ry);
    }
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
    try {
      ctx.save(); saved = true;
      ctx.setLineDash && ctx.setLineDash([]);
      ctx.globalAlpha = 1; ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';
      const d = readAll(input, state);
      const L = layout(w, h);
      const t = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      trackLanding(d, t);
      const sb = drawStatus(ctx, w, h, d, L);
      if (w >= 200 && h >= 150) {
        const p = drawComPanel(ctx, w, h, d, L, t);
        drawGauge(ctx, w, h, d, L, p.x + p.w);
        drawJumpCharge(ctx, w, h, d, L, p, t);
      }
      drawLandingCallout(ctx, w, h, L, sb, t);
    } catch (e) {
      // never break the game loop
    } finally {
      if (saved) { try { ctx.restore(); } catch (e) { /* ignore */ } }
    }
  }

  window.Hud = { draw, ZONES, LEAN_FULL };
})();
