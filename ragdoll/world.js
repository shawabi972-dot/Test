// world.js — the parkour obstacle course (CONTRACT.md "v5: Parkour"): window.World.
// Plain script, no libraries, no assets.
//
// Coordinates (same as game.js): world x px to the right, world y px DOWN, floor at y = 0, ~97 px = 1 m.
// Screen: sx = (x - view.camX) * view.scale + view.w / 2 ; sy = view.groundY + y * view.scale.
// view = { w, h, scale, camX, groundY, t } in CSS px (missing fields get defaults).
//
// API (contract)
//   World.OBSTACLES   frozen array of frozen { id, x0, x1, top, kind, name, look }, sorted by x0. id = index in the
//                     array, name = unique label ('kong box', 'chest wall', ...: use World.find(name) in tests),
//                     top = height above the floor (its top surface is at world y = -top). Blocks never overlap;
//                     neighbours may touch (x1 of one === x0 of the next: stairs, crate + wall, wall + roof).
//                     kind: 'step' | 'box' | 'wall' | 'thin' (depth <= 24) | 'ledge'. look = drawing style only.
//   World.groundAt(x, halfW = 0)   height (px, + up) of the highest top under [x - halfW, x + halfW]; 0 = floor.
//                     Edges are inclusive: x === x0 or x === x1 counts as on the block.
//   World.obstacleAt(x)            the obstacle whose [x0, x1] contains x (inclusive; where two touch, the higher), or null
//   World.ahead(x, dir, range, fromH = groundAt(x))
//                     the nearest obstacle whose near face (x0 for dir +1, x1 for dir -1) is at or ahead of x within
//                     range px, skipping ones whose top <= fromH + 2:
//                     null | { o, faceX, dist, top, rise, depth, farX }   (rise = top - fromH, depth = x1 - x0)
//   World.collide(x, y, r, prevX, prevY)
//                     push a circle (centre x, y; radius r) out of the blocks and the floor by the smallest move.
//                     Returns a NEW object { x, y, nx, ny, depth, hit, onTop, obstacle, wall }:
//                       x, y      the resolved centre (=== the input when hit is false)
//                       nx, ny    unit direction of the total push (0, -1 when nothing was hit)
//                       depth     length of the total push (0 when nothing was hit); hit = depth > 0 (strict, like the
//                                 old floor test py > -r: a centre resting exactly on a surface is not a hit)
//                       onTop     pushed up by a top surface or the floor (normal within 60 deg of straight up)
//                       obstacle  onTop: what it stands on (null = the floor); else the block that pushed it most
//                       wall      the block that pushed it sideways (a face, or a corner below 30 deg), or null (extra)
//                     Top corners are rounded (2 px, on top of the circle's own radius), so the push-out normal turns
//                     smoothly over an edge. Blocks reach down into the floor (no bottom faces).
//                     prevX, prevY (optional, recommended): where this point was at the start of the step, e.g. the
//                     Verlet old position. With them a point never tunnels: if its centre's path entered a block during
//                     this step (even right through a 10 px thin wall), it is put back on the face it came through
//                     (keeping its motion along that face). Without them a centre that ended inside a block leaves by
//                     the nearest of its top / left / right faces. A previous position more than 100 px away (a teleport)
//                     is ignored.
//   World.collideInto(out, x, y, r, prevX, prevY)   the same, written into `out` (no allocation); returns out (extra)
//   World.draw(ctx, view)          all obstacles in view: after the ground, BEFORE the figure
//   World.drawFront(ctx, view)     after the figure (a no-op for now)
// Extras
//   World.find(name)               the obstacle with that name, or null
//   World.BANDS                    the contract's height bands (px of rise), for hints
//   World.classify(rise, depth, kind) -> 'curb' | 'step' | 'mantle' | 'jumpGrab' | 'tooHigh' | 'none' (by height only)
(function () {
  'use strict';

  // ---------------------------------------------------------------- the course
  // [name, x0, x1, top, kind, look]. Run-up >= ~350 px before each tutorial obstacle; x in [-200, 250] stays clear.
  const COURSE = [
    // west of the spawn: a few easy ones
    ['west box', -1350, -1265, 85, 'box', 'concrete'],
    ['west step', -900, -820, 40, 'step', 'concrete'],
    ['west curb', -540, -390, 14, 'step', 'curb'],
    // 1. the tutorial run, one height band at a time
    ['curb', 350, 530, 12, 'step', 'curb'],                     // < 18: just walk over it
    ['knee step', 900, 1000, 42, 'step', 'concrete'],           // 18..52: steps up by itself
    ['kong box', 1400, 1480, 90, 'box', 'concrete'],            // run at it: monkey (kong) vault over
    ['chest wall', 1930, 2005, 128, 'wall', 'brick'],           // walk to it, left stick up: mantle onto it
    ['thin wall', 2400, 2414, 115, 'thin', 'thin'],             // jump = onto its top, jump + sideways = over
    ['high ledge', 2820, 3180, 215, 'ledge', 'building'],       // jump to grab the edge, up = climb; far end: roll
    ['long box', 3700, 3950, 90, 'box', 'concrete'],            // run at it: kong up onto it, keep running
    ['fence', 4400, 4411, 95, 'thin', 'fence'],                 // vault it
    ['stair 1', 4830, 4900, 40, 'step', 'stairs'],              // two knee steps up ...
    ['stair 2', 4900, 4980, 80, 'box', 'stairs'],
    ['gap box', 5100, 5170, 80, 'box', 'stairs'],               // ... a precision jump over a 120 px gap ...
    ['stair 3', 5170, 5240, 40, 'step', 'stairs'],              // ... and down again
    ['crate', 5650, 5740, 130, 'box', 'crate'],                 // the tall wall is too high from the floor:
    ['tall wall', 5740, 5820, 340, 'wall', 'brick'],            //   mantle the crate, then jump-grab the wall
    ['roof', 5820, 6060, 220, 'ledge', 'building'],             //   down onto the roof, roll off its far end
    // 2. it continues: a harder lap
    ['fence 2', 6560, 6571, 100, 'thin', 'fence'],
    ['fence 3', 6950, 6961, 100, 'thin', 'fence'],
    ['high kong box', 7400, 7500, 105, 'box', 'concrete'],
    ['tall mantle', 7950, 8035, 150, 'wall', 'brick'],
    ['pillar 1', 8450, 8486, 60, 'box', 'pillar'],              // precision jumps pillar to pillar
    ['pillar 2', 8586, 8622, 60, 'box', 'pillar'],
    ['pillar 3', 8722, 8758, 60, 'box', 'pillar'],
    ['high thin wall', 9200, 9216, 130, 'thin', 'thin'],
    ['big ledge', 9650, 9950, 260, 'ledge', 'building'],        // a full-power jump to reach it
    ['pyramid 1', 10450, 10510, 40, 'step', 'stairs'],
    ['pyramid 2', 10510, 10570, 80, 'box', 'stairs'],
    ['pyramid 3', 10570, 10630, 120, 'box', 'stairs'],
    ['pyramid 4', 10630, 10690, 80, 'box', 'stairs'],
    ['pyramid 5', 10690, 10750, 40, 'step', 'stairs'],
    ['end wall', 11200, 11380, 380, 'wall', 'end'],             // too high: the end of the course
  ];

  const list = COURSE.map(([name, x0, x1, top, kind, look]) => ({ name, x0, x1, top, kind, look }))
    .sort((a, b) => a.x0 - b.x0);
  const OB = Object.freeze(list.map((o, id) => Object.freeze({ id, x0: o.x0, x1: o.x1, top: o.top, kind: o.kind, name: o.name, look: o.look })));
  const N = OB.length;
  const X0 = new Float64Array(N), X1 = new Float64Array(N), YT = new Float64Array(N), RC = new Float64Array(N);
  const CORNER = 2;                 // extra rounding of the top corners (px)
  for (let i = 0; i < N; i++) {
    const o = OB[i];
    X0[i] = o.x0; X1[i] = o.x1; YT[i] = -o.top; RC[i] = Math.min(CORNER, (o.x1 - o.x0) / 4, o.top / 4);
    if (!(o.x1 > o.x0) || !(o.top > 0)) console.warn('World: bad obstacle', o);
    if (i > 0 && o.x0 < X1[i - 1]) console.warn('World: obstacles overlap', OB[i - 1].name, o.name);
    if (o.kind === 'thin' && o.x1 - o.x0 > 24) console.warn('World: thin obstacle deeper than 24 px', o.name);
  }
  const byName = new Map(OB.map(o => [o.name, o]));

  // ---------------------------------------------------------------- lookups (x1 is non-decreasing: no overlaps)
  function firstX1Ge(v) { let lo = 0, hi = N; while (lo < hi) { const m = (lo + hi) >> 1; if (X1[m] < v) lo = m + 1; else hi = m; } return lo; }
  function firstX1Gt(v) { let lo = 0, hi = N; while (lo < hi) { const m = (lo + hi) >> 1; if (X1[m] <= v) lo = m + 1; else hi = m; } return lo; }
  function firstX0Ge(v) { let lo = 0, hi = N; while (lo < hi) { const m = (lo + hi) >> 1; if (X0[m] < v) lo = m + 1; else hi = m; } return lo; }
  const fin = v => typeof v === 'number' && v === v && v !== Infinity && v !== -Infinity;

  function groundAt(x, halfW) {
    x = +x; if (!fin(x)) return 0;
    let hw = +halfW; if (!fin(hw) || hw < 0) hw = 0;
    const a = x - hw, b = x + hw;
    let h = 0;
    for (let i = firstX1Ge(a); i < N && X0[i] <= b; i++) if (-YT[i] > h) h = -YT[i];
    return h;
  }

  function obstacleAt(x) {
    x = +x; if (!fin(x)) return null;
    let best = null;
    for (let i = firstX1Ge(x); i < N && X0[i] <= x; i++) if (!best || OB[i].top > best.top) best = OB[i];
    return best;
  }

  function ahead(x, dir, range, fromH) {
    x = +x; if (!fin(x)) return null;
    const d = +dir < 0 ? -1 : 1;
    let rg = +range; if (!(rg >= 0)) rg = Infinity;
    let h = +fromH; if (!fin(h)) h = groundAt(x);
    if (d > 0) {
      for (let i = firstX0Ge(x); i < N && X0[i] - x <= rg; i++) if (-YT[i] > h + 2) return hitInfo(OB[i], X0[i], X0[i] - x, h, X1[i]);
    } else {
      for (let i = firstX1Gt(x) - 1; i >= 0 && x - X1[i] <= rg; i--) if (-YT[i] > h + 2) return hitInfo(OB[i], X1[i], x - X1[i], h, X0[i]);
    }
    return null;
  }
  function hitInfo(o, faceX, dist, fromH, farX) {
    return { o, faceX, dist, top: o.top, rise: o.top - fromH, depth: o.x1 - o.x0, farX };
  }

  // ---------------------------------------------------------------- collision (hot path: no allocation)
  // Each block is [x0, x1] x [-top, +inf) with its two top corners rounded by RC; the circle's centre is kept at
  // distance >= r from it (so the centre's shape is the block grown by r: round corners, continuous normals).
  const EPS = 1e-9;
  let sdx = 0, sdy = 0;                                  // scratch: outward normal of the last sdf() call
  // signed distance from (cx, cy) to block i (negative inside), normal in sdx, sdy
  function sdf(i, cx, cy) {
    const x0 = X0[i], x1 = X1[i], yT = YT[i], rc = RC[i];
    const ix0 = x0 + rc, ix1 = x1 - rc, iyT = yT + rc;
    let dx = 0, sx = 0;
    if (cx < ix0) { dx = ix0 - cx; sx = -1; } else if (cx > ix1) { dx = cx - ix1; sx = 1; }
    const dy = cy < iyT ? iyT - cy : 0;
    if (dx > 0 && dy > 0) {
      const L = Math.sqrt(dx * dx + dy * dy);
      sdx = sx * dx / L; sdy = -dy / L; return L - rc;
    }
    if (dx > 0) { sdx = sx; sdy = 0; return dx - rc; }
    if (dy > 0) { sdx = 0; sdy = -1; return dy - rc; }
    // deep inside: out through the nearest of top / left / right
    const dl = cx - x0, dr = x1 - cx, dt = cy - yT;
    if (dt <= dl && dt <= dr) { sdx = 0; sdy = -1; return -dt; }
    if (dl <= dr) { sdx = -1; sdy = 0; return -dl; }
    sdx = 1; sdy = 0; return -dr;
  }

  function collideInto(out, x, y, r, prevX, prevY) {
    x = +x; y = +y; r = +r;
    if (!(r >= 0) || r === Infinity) r = 0;
    if (!fin(x) || !fin(y)) { setOut(out, x, y, 0, -1, 0, false, false, null, null); return out; }
    // a previous position more than 100 px away is not one physics step (a teleport / reset): ignore it
    let sw = prevX !== undefined && prevY !== undefined && fin(prevX) && fin(prevY);
    if (sw && (prevX - x) * (prevX - x) + (prevY - y) * (prevY - y) > 1e4) sw = false;
    const px = sw ? +prevX : x, py = sw ? +prevY : y;
    let cx = x, cy = y;
    let onTop = false, sup = null, supPen = -1, wall = null, wallPen = -1, best = null, bestPen = -1;
    let moved = true;
    for (let pass = 0; pass < 4 && moved; pass++) {
      moved = false;
      let lo = cx - r - 3, hi = cx + r + 3;
      if (pass === 0 && sw) { if (px - r - 3 < lo) lo = px - r - 3; if (px + r + 3 > hi) hi = px + r + 3; }
      for (let i = firstX1Ge(lo); i < N && X0[i] <= hi; i++) {
        let pen = 0, nx = 0, ny = 0;
        // swept: the centre's path from the previous position entered this block during this step
        // -> back onto the face it came through (keeping its motion along that face)
        if (pass === 0 && sw) {
          const x0 = X0[i], x1 = X1[i], yT = YT[i];
          if (px < x0 || px > x1 || py < yT) {
            const ddx = cx - px, ddy = cy - py;
            let tE = -Infinity, tX = Infinity, side = false, ok = true;
            if (ddx !== 0) {
              let t1 = (x0 - px) / ddx, t2 = (x1 - px) / ddx;
              if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
              tE = t1; tX = t2; side = true;
            } else if (px < x0 || px > x1) ok = false;
            if (ok) {
              if (ddy > 0) { const t = (yT - py) / ddy; if (t > tE) { tE = t; side = false; } }
              else if (ddy < 0) { const t = (yT - py) / ddy; if (t < tX) tX = t; }
              else if (py < yT) ok = false;
            }
            if (ok && tE <= tX && tE >= 0 && tE <= 1) {
              if (side) { const tx = ddx > 0 ? x0 - r : x1 + r; nx = ddx > 0 ? -1 : 1; pen = Math.abs(tx - cx); cx = tx; }
              else { const ty = yT - r; ny = -1; pen = Math.abs(ty - cy); cy = ty; }
            }
          }
        }
        if (pen <= EPS) {
          const d = sdf(i, cx, cy);
          if (d < r - EPS) { pen = r - d; nx = sdx; ny = sdy; cx += nx * pen; cy += ny * pen; }
          else pen = 0;
        }
        if (pen > EPS) {
          moved = true;
          if (ny <= -0.5) { onTop = true; if (pen > supPen) { supPen = pen; sup = OB[i]; } }
          else if (nx * nx >= 0.75) { if (pen > wallPen) { wallPen = pen; wall = OB[i]; } }
          if (pen > bestPen) { bestPen = pen; best = OB[i]; }
        }
      }
      // the floor
      if (cy > -r + EPS) {
        const pen = cy + r;
        cy = -r; moved = true; onTop = true;
        if (pen > supPen) { supPen = pen; sup = null; }
        if (pen > bestPen) { bestPen = pen; best = null; }
      }
    }
    if (moved) {
      // still moving after 4 passes (wedged between blocks; not seen in the course): if anything really overlaps,
      // lift it above everything under it
      let h = 0, deep = false;
      for (let i = firstX1Ge(cx - r - 3); i < N && X0[i] <= cx + r + 3; i++) {
        if (sdf(i, cx, cy) < r - 1e-6) deep = true;
        if (X1[i] >= cx - r && X0[i] <= cx + r && -YT[i] > h) h = -YT[i];
      }
      if (deep) {
        cy = Math.min(cy, -h - r); onTop = true; sup = null;
        for (let i = firstX1Ge(cx - r); i < N && X0[i] <= cx + r; i++) if (-YT[i] === h) sup = OB[i];
      }
    }
    const ddx = cx - x, ddy = cy - y, dep = Math.sqrt(ddx * ddx + ddy * ddy);
    if (dep > EPS) setOut(out, cx, cy, ddx / dep, ddy / dep, dep, true, onTop, onTop ? sup : best, wall);
    else setOut(out, x, y, 0, -1, 0, false, false, null, null);
    return out;
  }
  function setOut(o, x, y, nx, ny, depth, hit, onTop, obstacle, wall) {
    o.x = x; o.y = y; o.nx = nx; o.ny = ny; o.depth = depth; o.hit = hit; o.onTop = onTop; o.obstacle = obstacle; o.wall = wall;
  }
  function collide(x, y, r, prevX, prevY) {
    return collideInto({ x: 0, y: 0, nx: 0, ny: -1, depth: 0, hit: false, onTop: false, obstacle: null, wall: null }, x, y, r, prevX, prevY);
  }

  // ---------------------------------------------------------------- bands (contract, px of rise)
  const BANDS = Object.freeze({ CURB: 18, STEP: 52, MANTLE: 155, REACH: 290, KONG_MIN: 60, KONG_MAX: 115, KONG_CLEAR: 140, THIN: 24 });
  function classify(rise, depth, kind) {
    rise = +rise;
    if (!(rise > 2)) return 'none';
    if (rise < BANDS.CURB) return 'curb';
    if (rise <= BANDS.STEP) return 'step';
    if (rise <= BANDS.MANTLE) return 'mantle';
    if (rise <= BANDS.REACH) return 'jumpGrab';
    return 'tooHigh';
  }

  // ---------------------------------------------------------------- drawing
  // Flat vector, the game's look: an urban parkour park. Every block is its exact cross-section (the silhouette is the
  // collision shape: crisp top edges, nothing drawn above a top), lit from the sun at the upper right, with a light
  // coping on top, ambient occlusion at the base and a soft contact shadow on the ground line.
  function nowS() { return (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) / 1000; }
  function readView(ctx, view) {
    if (!ctx || typeof ctx.fillRect !== 'function') return null;
    const v = view && typeof view === 'object' ? view : {};
    const cw = ctx.canvas ? (ctx.canvas.clientWidth || ctx.canvas.width || 300) : 300;
    const ch = ctx.canvas ? (ctx.canvas.clientHeight || ctx.canvas.height || 150) : 150;
    const w = Math.min(16384, fin(+v.w) && +v.w > 0 ? +v.w : cw);
    const h = Math.min(16384, fin(+v.h) && +v.h > 0 ? +v.h : ch);
    const scale = fin(+v.scale) && +v.scale > 0.01 ? Math.min(+v.scale, 50) : 1;
    const camX = fin(+v.camX) ? +v.camX : 0;
    const groundY = fin(+v.groundY) ? +v.groundY : h * 0.7;
    const t = fin(+v.t) ? +v.t : nowS();
    return { w, h, scale, camX, groundY, t };
  }
  let warned = false;
  function report(where, e) { if (!warned) { warned = true; try { console.warn('World.' + where + ' failed', e); } catch (_) { /* ignore */ } } }
  const hash = k => { const s = Math.sin(k * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
  const FONT = '"Bricolage Grotesque", system-ui, sans-serif';

  // palettes: body (mid), hi (top of the face), lo (base), cap (coping), edge (outline)
  const PAL = {
    concrete: { body: '#bcb5a9', hi: '#cbc5ba', lo: '#a29b8f', cap: '#eeeae2', edge: 'rgba(58,52,46,0.62)' },
    stairs: { body: '#b6b0a5', hi: '#c5bfb4', lo: '#9e988d', cap: '#ebe7de', edge: 'rgba(58,52,46,0.62)' },
    curb: { body: '#c4c8cc', hi: '#d2d6da', lo: '#acb2b8', cap: '#f1f3f5', edge: 'rgba(40,46,52,0.62)' },
    pillar: { body: '#a8b1b8', hi: '#b9c1c7', lo: '#929ba3', cap: '#e7ecef', edge: 'rgba(36,42,50,0.62)' },
    thin: { body: '#a2abb3', hi: '#b4bcc3', lo: '#8b949d', cap: '#e9eef1', edge: 'rgba(32,38,46,0.7)' },
    brick: { body: '#a85c45', hi: '#b4654d', lo: '#8f4b38', cap: '#e3dfd7', edge: 'rgba(62,28,20,0.68)' },
    crate: { body: '#c79459', hi: '#d1a066', lo: '#ad7c45', cap: '#e5ba83', edge: 'rgba(74,46,20,0.78)' },
    fence: { body: '#56616c', hi: '#8693a0', lo: '#3c454f', cap: '#a8b4bf', edge: 'rgba(16,20,26,0.85)' },
    end: { body: '#8f989f', hi: '#a0a8af', lo: '#79828a', cap: '#e3e7ea', edge: 'rgba(28,34,40,0.72)' },
  };
  const BUILDING = [
    { body: '#cdb99b', hi: '#d8c6aa', lo: '#b4a083', cap: '#efede8', edge: 'rgba(66,54,40,0.62)', trim: '#e9e1d2' },
    { body: '#a9bac4', hi: '#b8c7d0', lo: '#93a4ae', cap: '#eef2f4', edge: 'rgba(36,48,58,0.62)', trim: '#e4ebef' },
    { body: '#b9c2a5', hi: '#c6ceb3', lo: '#a2ab8e', cap: '#eff1ea', edge: 'rgba(48,56,38,0.62)', trim: '#e6eadc' },
  ];
  const BUILDING_OF = new Map();                        // buildings take the palettes in course order
  OB.forEach(o => { if (o.look === 'building') BUILDING_OF.set(o.id, BUILDING[BUILDING_OF.size % BUILDING.length]); });
  function palette(o) {
    if (o.look === 'building') return BUILDING_OF.get(o.id) || BUILDING[0];
    return PAL[o.look] || PAL.concrete;
  }

  function draw(ctx, view) {
    const V = readView(ctx, view);
    if (!V) return;
    ctx.save();
    try { paintCached(ctx, V, view); } catch (e) { report('draw', e); } finally { ctx.restore(); }
  }
  function drawFront(ctx, view) { /* nothing has to cover him (yet) */ }

  // ---- cached faces: each block is pre-rendered once (at the current scale and resolution) and blitted unscaled at
  // whole device pixels: one drawImage per block per frame instead of ~20 gradient fills and paths. Edges are rounded
  // on a world-anchored device grid, so touching blocks stay seamless and nothing shimmers while the view scrolls.
  // view.rs = device px per CSS px, view.devX = device x of world x = 0, view.devGY = device row of the floor line
  // (worked out from the view when missing). While view.zooming, a face cached at another scale is drawn scaled.
  const SPR = new Map();               // id -> { cv, S, rs, L0 (device x of x0 on the world grid), pad, gy, used }
  let frameNo = 0, rebuilds = 0;
  // a face for block o: the cached one if it is current; while zooming (stale) or past this frame's rebuild budget,
  // the cached one at another scale or resolution (drawn scaled); else a fresh one
  function spriteOf(o, i, S, rs, stale) {
    let e = SPR.get(o.id);
    if (e && ((e.S === S && e.rs === rs) || (stale && e.rs === rs) || rebuilds >= 2)) { e.used = frameNo; return e; }
    if (e) rebuilds++;
    const Sd = S * rs, pad = Math.ceil(8 * Sd) + 2, padTop = 2, padBot = Math.ceil(4 * Sd) + 2;
    const L0 = Math.round(o.x0 * Sd), R0 = Math.round(o.x1 * Sd), hT = Math.round(o.top * Sd);
    const w = R0 - L0 + 2 * pad, h = hT + padTop + padBot;
    if (w > 8192 || h > 8192 || w * h > 16e6) return null;
    let cv = e && e.cv;
    if (!cv) { cv = document.createElement('canvas'); }
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; } else cv.getContext('2d').clearRect(0, 0, w, h);
    const g = cv.getContext('2d');
    // a view in device px with x0 at column `pad` and the floor line at row padTop + hT
    const Vv = { w, h, scale: Sd, camX: (L0 - pad + w / 2) / Sd, groundY: padTop + hT, t: 0, px: rs };
    g.save();
    drawBlock(g, o, i, Vv, x => (x - Vv.camX) * Sd + w / 2);
    g.restore();
    e = { cv, S, rs, L0, pad, gy: padTop + hT, used: frameNo };
    SPR.set(o.id, e);
    if (SPR.size > 40) {                // forget the least recently used
      let old = null;
      for (const [k, v] of SPR) if (!old || v.used < old[1].used) old = [k, v];
      if (old) SPR.delete(old[0]);
    }
    return e;
  }
  function paintCached(ctx, V, view) {
    if (typeof document === 'undefined' || !document.createElement) { paint(ctx, V); return; }
    const S = V.scale, half = V.w / 2 / S;
    const left = V.camX - half - 30, right = V.camX + half + 30;
    const i0 = firstX1Ge(left);
    let i1 = i0;
    while (i1 < N && X0[i1] <= right) i1++;
    if (i1 === i0) return;
    const GY = V.groundY;
    if (GY > V.h + 4 * S && GY - 400 * S > V.h) return;
    const SX = x => (x - V.camX) * S + V.w / 2;
    ctx.lineCap = 'butt'; ctx.lineJoin = 'miter'; ctx.setLineDash && ctx.setLineDash([]);
    for (let i = i0; i < i1; i++) {     // soft contact shadows (small: drawn live)
      let j = i;
      while (j + 1 < i1 && X0[j + 1] === X1[j]) j++;
      contactShadow(ctx, SX(X0[i]), SX(X1[j]), GY, S);
      i = j;
    }
    const v = view && typeof view === 'object' ? view : {};
    let rs = +v.rs;
    if (!(fin(rs) && rs > 0.1 && rs < 8)) { try { rs = ctx.getTransform ? Math.abs(ctx.getTransform().a) || 1 : 1; } catch (_) { rs = 1; } }
    const devX = fin(+v.devX) ? +v.devX : (V.w / 2 - V.camX * S) * rs, ox = Math.round(devX);
    const devGY = fin(+v.devGY) ? Math.round(+v.devGY) : Math.round(GY * rs);
    const zooming = !!v.zooming;
    frameNo++; rebuilds = 0;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    for (let i = i0; i < i1; i++) {
      const o = OB[i], e = spriteOf(o, i, S, rs, zooming);
      if (!e) continue;
      if (e.S === S && e.rs === rs) ctx.drawImage(e.cv, e.L0 - e.pad + ox, devGY - e.gy);
      else {                            // a face cached at another scale or resolution, drawn scaled (zooming / catching up)
        const k = (S * rs) / (e.S * e.rs);
        ctx.drawImage(e.cv, o.x0 * S * rs + devX - e.pad * k, devGY - e.gy * k, e.cv.width * k, e.cv.height * k);
      }
    }
  }

  function paint(ctx, V) {
    const S = V.scale, half = V.w / 2 / S;
    const left = V.camX - half - 30, right = V.camX + half + 30;
    const i0 = firstX1Ge(left);
    let i1 = i0;
    while (i1 < N && X0[i1] <= right) i1++;
    if (i1 === i0) return;
    const SX = x => (x - V.camX) * S + V.w / 2;
    const GY = V.groundY;
    if (GY > V.h + 4 * S && GY - 400 * S > V.h) return;
    ctx.lineCap = 'butt'; ctx.lineJoin = 'miter'; ctx.setLineDash && ctx.setLineDash([]);
    // soft contact shadows on the ground line (under touching groups as one)
    for (let i = i0; i < i1; i++) {
      let j = i;
      while (j + 1 < i1 && X0[j + 1] === X1[j]) j++;
      contactShadow(ctx, SX(X0[i]), SX(X1[j]), GY, S);
      i = j;
    }
    for (let i = i0; i < i1; i++) drawBlock(ctx, OB[i], i, V, SX);
  }

  function contactShadow(ctx, a, b, GY, S) {
    const sp = Math.max(6, 24 * S), dh = Math.max(3, 9 * S);
    const g = ctx.createLinearGradient(0, GY, 0, GY + dh);
    g.addColorStop(0, 'rgba(8,14,22,0.62)'); g.addColorStop(0.45, 'rgba(8,14,22,0.28)'); g.addColorStop(1, 'rgba(8,14,22,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(a - sp, GY); ctx.lineTo(b + sp, GY);
    ctx.quadraticCurveTo(b + sp * 0.2, GY + dh * 0.2, b, GY + dh);
    ctx.lineTo(a, GY + dh);
    ctx.quadraticCurveTo(a - sp * 0.2, GY + dh * 0.2, a - sp, GY);
    ctx.closePath(); ctx.fill();
    // darker crease right at the base
    ctx.fillStyle = 'rgba(8,14,22,0.45)';
    ctx.fillRect(a - 3 * S, GY, b - a + 6 * S, Math.max(1, 1.6 * S));
  }

  function drawBlock(ctx, o, i, V, SX) {
    const S = V.scale, GY = V.groundY;
    const P = palette(o);
    const L = Math.round(SX(o.x0)), R = Math.round(SX(o.x1));
    const T = Math.round(GY - o.top * S), B = Math.round(GY);
    const w = R - L, h = B - T;
    if (w < 1 || h < 1 || B < 0 || T > V.h || R < 0 || L > V.w) return;
    const ln = i > 0 && X1[i - 1] === o.x0 ? OB[i - 1] : null;      // touching neighbours
    const rn = i < N - 1 && X0[i + 1] === o.x1 ? OB[i + 1] : null;
    const G = { L, R, T, B, w, h, S, GY, SX, P, o, i, V,
      // screen helpers for world coordinates on this block
      X: x => SX(x), Y: y => GY + y * S };
    ctx.save();
    ctx.beginPath(); ctx.rect(L, T, w, h); ctx.clip();
    // body: solid, a lighter band under the top (lit from above), darker toward the ground (one gradient each,
    // only as tall as needed: big faces stay cheap)
    ctx.fillStyle = P.body; ctx.fillRect(L, T, w, h);
    const hb = Math.min(h * 0.5, 60 * S);
    const g = ctx.createLinearGradient(0, T, 0, T + hb);
    g.addColorStop(0, P.hi); g.addColorStop(1, P.body);
    ctx.fillStyle = g; ctx.fillRect(L, T, w, hb);
    const lb = Math.min(h * 0.45, 70 * S);
    const g2 = ctx.createLinearGradient(0, B - lb, 0, B);
    g2.addColorStop(0, P.body); g2.addColorStop(1, P.lo);
    ctx.fillStyle = g2; ctx.fillRect(L, B - lb, w, lb);
    const deco = DECOR[o.look] || DECOR.concrete;
    deco(ctx, G);
    // sun from the upper right: a light rim on the right edge, ambient shade on the left
    if (w > 6) {
      const rim = Math.max(1, Math.round(1.6 * S));
      if (!rn || rn.top < o.top) { ctx.fillStyle = 'rgba(255,255,255,0.20)'; ctx.fillRect(R - rim, T, rim, rn ? Math.round(GY - rn.top * S) - T : h); }
      const sh = Math.max(2, Math.round(Math.min(w * 0.18, 7 * S)));
      const gs = ctx.createLinearGradient(L, 0, L + sh, 0);
      gs.addColorStop(0, 'rgba(20,24,30,0.16)'); gs.addColorStop(1, 'rgba(20,24,30,0)');
      ctx.fillStyle = gs; ctx.fillRect(L, T, sh, h);
    }
    // ambient occlusion at the base
    const ao = Math.max(3, Math.min(h * 0.35, 16 * S));
    const ga = ctx.createLinearGradient(0, B - ao, 0, B);
    ga.addColorStop(0, 'rgba(10,14,20,0)'); ga.addColorStop(1, 'rgba(10,14,20,0.22)');
    ctx.fillStyle = ga; ctx.fillRect(L, B - ao, w, ao);
    // coping: the crisp edge heights are judged from
    if (deco.cap !== false) coping(ctx, G);
    ctx.restore();
    if (deco.after) deco.after(ctx, G);
    outline(ctx, G, ln, rn);
  }

  function coping(ctx, G) {
    const { L, T, w, h, S, P } = G;
    const ch = Math.max(2, Math.round(Math.min(5.5 * S, h * 0.3)));
    ctx.fillStyle = P.cap; ctx.fillRect(L, T, w, ch);
    ctx.fillStyle = 'rgba(255,255,255,0.75)'; ctx.fillRect(L, T, w, Math.max(1, Math.round(0.8 * S)));
    ctx.fillStyle = 'rgba(0,0,0,0.20)'; ctx.fillRect(L, T + ch, w, Math.max(1, Math.round(0.9 * S)));
    // the coping's own drip shadow
    const gd = ctx.createLinearGradient(0, T + ch, 0, T + ch + 5 * S);
    gd.addColorStop(0, 'rgba(0,0,0,0.12)'); gd.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gd; ctx.fillRect(L, T + ch, w, 5 * S);
  }

  // Outline. Where a block of the same material touches (stairs), the faces merge: only the part above the
  // neighbour is drawn; different materials (crate against a wall) keep the crease.
  function outline(ctx, G, ln, rn) {
    const { L, R, T, B, S, GY, P, o } = G;
    const sideEnd = n => (!n ? B : n.look !== o.look ? B : n.top >= o.top ? T : Math.round(GY - n.top * S));
    const lb = sideEnd(ln), rb = sideEnd(rn);
    const lw = Math.max(1, Math.round(G.V && G.V.px > 0 ? G.V.px : 1)), hw = lw / 2;   // 1 CSS px (whole device px)
    ctx.strokeStyle = P.edge; ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(L + hw, lb); ctx.lineTo(L + hw, T + hw); ctx.lineTo(R - hw, T + hw); ctx.lineTo(R - hw, rb);
    ctx.stroke();
  }

  // ---- materials (drawn inside the block's clip) ----
  function tieHoles(ctx, G, step, inset) {
    const { o, S, X, Y } = G;
    if (step * S < 14) return;
    const d = o.x1 - o.x0, cols = Math.max(1, Math.floor((d - 2 * inset) / step) + 1);
    const x0 = o.x0 + (d - (cols - 1) * step) / 2;
    const r = Math.max(0.9, 1.3 * S);
    for (let pass = 0; pass < 2; pass++) {
      const ox = pass ? 0 : 0.6 * S, oy = pass ? 0 : 0.7 * S;
      ctx.fillStyle = pass ? 'rgba(62,56,50,0.42)' : 'rgba(255,255,255,0.22)';
      ctx.beginPath();
      for (let y = -o.top + 20; y < -8; y += step) {
        for (let c = 0; c < cols; c++) {
          const sx = X(x0 + c * step) + ox, sy = Y(y) + oy;
          ctx.moveTo(sx + r, sy); ctx.arc(sx, sy, r, 0, Math.PI * 2);
        }
      }
      ctx.fill();
    }
  }
  function speckle(ctx, G, n, alpha) {
    const { o, S, X, Y } = G;
    const d = o.x1 - o.x0, k0 = o.id * 97.3;
    const cnt = Math.min(140, Math.round(d * o.top / n));
    const sz = Math.max(1, 1.1 * S);
    for (let pass = 0; pass < 2; pass++) {
      ctx.fillStyle = pass ? `rgba(40,36,32,${alpha})` : `rgba(255,255,255,${alpha})`;
      ctx.beginPath();
      for (let k = 0; k < cnt; k++) {
        if ((hash(k0 + k) > 0.5) === !!pass) continue;
        ctx.rect(X(o.x0 + hash(k0 + k * 1.7) * d), Y(-o.top + hash(k0 + k * 3.1 + 11) * o.top), sz, sz);
      }
      ctx.fill();
    }
  }
  function streaks(ctx, G, n, alpha) {
    const { o, S, X, Y, T } = G;
    const d = o.x1 - o.x0;
    for (let k = 0; k < n; k++) {
      const u = hash(o.id * 13.7 + k * 5.3), len = (0.25 + 0.5 * hash(o.id * 7.1 + k)) * o.top, wd = (4 + 8 * hash(o.id + k * 2.9)) * S;
      const sx = X(o.x0 + 6 + u * Math.max(1, d - 12)) - wd / 2;
      const g = ctx.createLinearGradient(0, T, 0, T + len * S);
      g.addColorStop(0, `rgba(60,58,54,${alpha})`); g.addColorStop(1, 'rgba(60,58,54,0)');
      ctx.fillStyle = g; ctx.fillRect(sx, T, wd, len * S);
    }
  }

  const DECOR = {
    concrete(ctx, G) {
      const { o, S, X, Y, T, B } = G;
      // pour lines and panel seams
      ctx.fillStyle = 'rgba(0,0,0,0.06)';
      for (let y = -o.top + 45; y < -10; y += 45) ctx.fillRect(G.L, Math.round(Y(y)), G.w, 1);
      if (o.x1 - o.x0 > 130) for (let x = o.x0 + 120; x < o.x1 - 40; x += 120) ctx.fillRect(Math.round(X(x)), T, 1, B - T);
      streaks(ctx, G, Math.max(1, Math.round((o.x1 - o.x0) / 70)), 0.10);
      speckle(ctx, G, 160, 0.10);
      tieHoles(ctx, G, 30, 12);
    },
    stairs(ctx, G) {
      const { o, S, L, T, w } = G;
      speckle(ctx, G, 160, 0.09);
      streaks(ctx, G, 1, 0.08);
      // yellow anti-slip nosing along the step edge (below the coping)
      const ch = Math.max(2, Math.round(Math.min(5.5 * S, G.h * 0.3)));
      ctx.fillStyle = '#e7bf3a'; ctx.fillRect(L, T + ch + Math.max(1, Math.round(0.9 * S)), w, Math.max(1.5, Math.round(2.2 * S)));
    },
    curb(ctx, G) {
      const { L, T, w, h, S } = G;
      // painted hazard face: yellow / dark diagonal stripes under the top
      const ch = Math.max(2, Math.round(Math.min(5.5 * S, h * 0.3)));
      ctx.fillStyle = '#e7c13e'; ctx.fillRect(L, T + ch, w, h - ch);
      ctx.fillStyle = '#2f343b';
      const st = Math.max(6, 14 * S);
      ctx.beginPath();
      for (let x = L - h; x < L + w + h; x += st * 2) {
        ctx.moveTo(x, T + h); ctx.lineTo(x + st, T + h); ctx.lineTo(x + st + h, T + ch); ctx.lineTo(x + h, T + ch); ctx.closePath();
      }
      ctx.fill();
    },
    pillar(ctx, G) {
      const { L, R, T, B, S } = G;
      speckle(ctx, G, 140, 0.09);
      tieHoles(ctx, G, 30, 10);
      // chamfered edges
      ctx.fillStyle = 'rgba(255,255,255,0.16)'; ctx.fillRect(R - Math.max(2, 3 * S), T, Math.max(1, 1.2 * S), B - T);
      ctx.fillStyle = 'rgba(0,0,0,0.10)'; ctx.fillRect(L + Math.max(2, 3 * S), T, Math.max(1, 1.2 * S), B - T);
    },
    thin(ctx, G) {
      const { o, S, X, Y } = G;
      speckle(ctx, G, 120, 0.10);
      streaks(ctx, G, 1, 0.12);
      // a column of tie holes down the middle
      if (S * 30 >= 14) {
        const cx = X((o.x0 + o.x1) / 2), r = Math.max(0.9, 1.2 * S);
        for (let y = -o.top + 22; y < -10; y += 30) {
          ctx.fillStyle = 'rgba(255,255,255,0.22)'; ctx.beginPath(); ctx.arc(cx + 0.6 * S, Y(y) + 0.7 * S, r, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = 'rgba(52,58,64,0.45)'; ctx.beginPath(); ctx.arc(cx, Y(y), r, 0, Math.PI * 2); ctx.fill();
        }
      }
    },
    brick(ctx, G) {
      const { o, S, X, Y, L, w } = G;
      const bh = 10, bl = 24;
      if (bh * S < 4) { speckle(ctx, G, 120, 0.1); return; }
      const rows = Math.ceil(o.top / bh);
      // per-brick tint (two batched paths: lighter and darker bricks)
      for (let pass = 0; pass < 2; pass++) {
        ctx.fillStyle = pass ? 'rgba(40,10,0,0.10)' : 'rgba(255,220,200,0.10)';
        ctx.beginPath();
        for (let r = 0; r < rows; r++) {
          const y0 = -(r + 1) * bh, off = (r % 2) * (bl / 2);
          for (let x = o.x0 - off; x < o.x1; x += bl) {
            const k = hash(o.id * 31.7 + r * 7.3 + Math.round(x) * 0.37);
            if (k < 0.35 || (k > 0.8) === !!pass) continue;
            ctx.rect(X(x), Y(y0), bl * S, bh * S);
          }
        }
        ctx.fill();
      }
      // mortar (one path)
      ctx.fillStyle = 'rgba(238,214,198,0.30)';
      const mw = Math.max(1, Math.round(0.9 * S));
      ctx.beginPath();
      for (let r = 1; r <= rows; r++) ctx.rect(L, Math.round(Y(-r * bh)), w, mw);
      for (let r = 0; r < rows; r++) {
        const off = (r % 2) * (bl / 2), ya = Math.round(Y(-(r + 1) * bh)), yb = Math.round(Y(-r * bh));
        for (let x = o.x0 - off + bl; x < o.x1; x += bl) ctx.rect(Math.round(X(x)), ya, mw, yb - ya);
      }
      ctx.fill();
      streaks(ctx, G, Math.max(1, Math.round((o.x1 - o.x0) / 60)), 0.10);
    },
    building(ctx, G) {
      const { o, S, X, Y, P } = G;
      const d = o.x1 - o.x0;
      speckle(ctx, G, 220, 0.08);
      streaks(ctx, G, Math.max(2, Math.round(d / 90)), 0.09);
      // a band of high windows under the roof
      const wy0 = -o.top + 30, wh = 34, ww = 40, gap = 76;
      if (o.top > 150 && d > 160) {
        const n = Math.max(1, Math.floor((d - 70) / gap));
        const sx0 = o.x0 + (d - (n - 1) * gap) / 2 - 14;
        for (let k = 0; k < n; k++) {
          const x = sx0 + k * gap - ww / 2;
          ctx.fillStyle = P.trim; ctx.fillRect(X(x - 3), Y(wy0 - 3), (ww + 6) * S, (wh + 7) * S);
          ctx.fillStyle = '#34485a'; ctx.fillRect(X(x), Y(wy0), ww * S, wh * S);
          ctx.fillStyle = 'rgba(160,210,240,0.35)';
          ctx.beginPath(); ctx.moveTo(X(x + ww * 0.15), Y(wy0 + wh)); ctx.lineTo(X(x + ww * 0.55), Y(wy0)); ctx.lineTo(X(x + ww * 0.75), Y(wy0)); ctx.lineTo(X(x + ww * 0.35), Y(wy0 + wh)); ctx.fill();
          ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.fillRect(X(x - 3), Y(wy0 + wh + 4), (ww + 6) * S, Math.max(1, 1.5 * S));
          ctx.fillStyle = P.trim; ctx.fillRect(X(x + ww / 2) - Math.max(0.5, 0.8 * S), Y(wy0), Math.max(1, 1.6 * S), wh * S);
        }
      }
      // drainpipe down the right end, brackets every ~50 px
      if (o.top > 120 && d > 120) {
        const px = o.x1 - 16, pw = Math.max(2, 6 * S), x = X(px) - pw / 2;
        const g = ctx.createLinearGradient(x, 0, x + pw, 0);
        g.addColorStop(0, '#6f7880'); g.addColorStop(0.6, '#b9c1c7'); g.addColorStop(1, '#7c858d');
        ctx.fillStyle = g; ctx.fillRect(x, Y(-o.top + 8), pw, (o.top - 14) * S);
        ctx.fillRect(x - pw * 0.9, Y(-8), pw * 1.9, pw * 0.9);                       // shoe
        ctx.fillStyle = 'rgba(40,46,52,0.55)';
        for (let y = -o.top + 40; y < -20; y += 50) ctx.fillRect(x - 1.5 * S, Y(y), pw + 3 * S, Math.max(1, 2 * S));
      }
      // louvred vent low on the left
      if (d > 200 && o.top > 120) {
        const vx = o.x0 + 34, vy = -70, vw = 46, vh = 36;
        ctx.fillStyle = 'rgba(40,48,56,0.55)'; ctx.fillRect(X(vx), Y(vy), vw * S, vh * S);
        ctx.fillStyle = 'rgba(255,255,255,0.35)';
        for (let y = vy + 5; y < vy + vh - 2; y += 6) ctx.fillRect(X(vx + 3), Y(y), (vw - 6) * S, Math.max(1, 1.3 * S));
      }
    },
    crate(ctx, G) {
      const { o, S, X, Y, L, R, T, B, w, h } = G;
      const fb = Math.max(2, 9 * S);                 // frame board width
      // planks
      ctx.fillStyle = 'rgba(90,56,24,0.35)';
      for (let y = -16; y > -o.top + 4; y -= 16) ctx.fillRect(L, Math.round(Y(y)), w, Math.max(1, Math.round(0.9 * S)));
      // wood grain
      ctx.strokeStyle = 'rgba(110,70,30,0.18)'; ctx.lineWidth = Math.max(1, 0.8 * S);
      ctx.beginPath();
      for (let k = 0; k < 10; k++) {
        const y = Y(-o.top * hash(o.id * 3.3 + k)), x = X(o.x0 + (o.x1 - o.x0) * hash(o.id * 5.1 + k * 2.2));
        ctx.moveTo(x, y); ctx.lineTo(x + 22 * S, y + (hash(k) - 0.5) * 2 * S);
      }
      ctx.stroke();
      // diagonal brace inside the frame
      ctx.save();
      ctx.beginPath(); ctx.rect(L + fb, T + fb, w - 2 * fb, h - 2 * fb); ctx.clip();
      ctx.strokeStyle = '#a97a44'; ctx.lineWidth = fb * 0.95; ctx.lineCap = 'butt';
      ctx.beginPath(); ctx.moveTo(L + fb, B - fb); ctx.lineTo(R - fb, T + fb); ctx.stroke();
      ctx.strokeStyle = 'rgba(70,40,14,0.45)'; ctx.lineWidth = Math.max(1, 0.9 * S);
      const nx = (R - L - 2 * fb), ny = (B - T - 2 * fb), ll = Math.hypot(nx, ny) || 1, ox = (ny / ll) * fb * 0.47, oy = (nx / ll) * fb * 0.47;
      ctx.beginPath();
      ctx.moveTo(L + fb - ox, B - fb - oy); ctx.lineTo(R - fb - ox, T + fb - oy);
      ctx.moveTo(L + fb + ox, B - fb + oy); ctx.lineTo(R - fb + ox, T + fb + oy);
      ctx.stroke();
      ctx.restore();
      // frame boards
      ctx.fillStyle = '#b07f48';
      ctx.fillRect(L, T, w, fb); ctx.fillRect(L, B - fb, w, fb); ctx.fillRect(L, T, fb, h); ctx.fillRect(R - fb, T, fb, h);
      ctx.strokeStyle = 'rgba(70,40,14,0.5)'; ctx.lineWidth = Math.max(1, 0.9 * S);
      ctx.strokeRect(L + fb + 0.5, T + fb + 0.5, w - 2 * fb - 1, h - 2 * fb - 1);
      // nails
      ctx.fillStyle = 'rgba(50,40,30,0.7)';
      const nr = Math.max(0.8, 1.1 * S);
      for (const [x, y] of [[L + fb / 2, T + fb / 2], [R - fb / 2, T + fb / 2], [L + fb / 2, B - fb / 2], [R - fb / 2, B - fb / 2]]) {
        ctx.beginPath(); ctx.arc(x, y, nr, 0, Math.PI * 2); ctx.fill();
      }
    },
    fence(ctx, G) {
      const { o, S, X, Y, L, R, T, B, w, h } = G;
      // round steel post: dark edges, a bright stripe toward the sun
      const g = ctx.createLinearGradient(L, 0, R, 0);
      g.addColorStop(0, '#2f363e'); g.addColorStop(0.55, '#6b7783'); g.addColorStop(0.75, '#a3afba'); g.addColorStop(1, '#46505a');
      ctx.fillStyle = g; ctx.fillRect(L, T, w, h);
      // rails seen end-on
      const rr = Math.max(1.5, (o.x1 - o.x0) * 0.36 * S), cx = (L + R) / 2;
      for (const f of [0.34, 0.68]) {
        const cy = Y(-o.top * f);
        ctx.fillStyle = '#2c333a'; ctx.beginPath(); ctx.arc(cx, cy, rr + Math.max(1, S), 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#9aa6b1'; ctx.beginPath(); ctx.arc(cx, cy, rr, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#2c333a'; ctx.beginPath(); ctx.arc(cx, cy, rr * 0.45, 0, Math.PI * 2); ctx.fill();
      }
      // top rail cap
      const ch = Math.max(3, Math.round(6 * S));
      const gc = ctx.createLinearGradient(L, 0, R, 0);
      gc.addColorStop(0, '#5f6b77'); gc.addColorStop(0.7, '#d2dae1'); gc.addColorStop(1, '#7a8692');
      ctx.fillStyle = gc; ctx.fillRect(L, T, w, ch);
      ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fillRect(L, T + ch, w, Math.max(1, Math.round(S)));
    },
    end(ctx, G) {
      const { o, S, X, Y, L, R, T, B, w } = G;
      const d = o.x1 - o.x0;
      speckle(ctx, G, 200, 0.09);
      // concrete panels
      ctx.fillStyle = 'rgba(0,0,0,0.08)';
      for (let x = o.x0 + 60; x < o.x1 - 10; x += 60) ctx.fillRect(Math.round(X(x)), T, 1, B - T);
      for (let y = -60; y > -o.top + 10; y -= 60) ctx.fillRect(L, Math.round(Y(y)), w, 1);
      streaks(ctx, G, 4, 0.12);
      // chequered finish band + painted END (low enough to be seen from the floor with the default camera)
      const sq = 15, by = Math.max(-o.top + 20, -262);
      for (let r = 0; r < 2; r++) for (let c = 0; c * sq < d; c++) {
        ctx.fillStyle = (r + c) % 2 ? 'rgba(250,250,250,0.92)' : 'rgba(26,30,36,0.92)';
        ctx.fillRect(X(o.x0 + c * sq), Y(by + r * sq), sq * S + 0.5, sq * S + 0.5);
      }
      const fs = Math.round(Math.min(d * 0.36, 70) * S);
      if (fs >= 8) {
        ctx.font = `800 ${fs}px ${FONT}`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillStyle = 'rgba(20,24,30,0.35)'; ctx.fillText('END', X((o.x0 + o.x1) / 2) + 2 * S, Y(by + 2 * sq + 48) + 3 * S);
        ctx.fillStyle = '#ffffff'; ctx.fillText('END', X((o.x0 + o.x1) / 2), Y(by + 2 * sq + 48));
      }
    },
  };
  // the fence draws its own cap; it stands on a base plate
  DECOR.fence.cap = false;
  DECOR.fence.after = function (ctx, G) {
    const { L, R, B, S } = G;
    const pw = Math.max(2, Math.round(4 * S)), ph = Math.max(2, Math.round(3 * S));
    ctx.fillStyle = '#3a424b'; ctx.fillRect(L - pw, B - ph, R - L + 2 * pw, ph);
    ctx.fillStyle = 'rgba(255,255,255,0.25)'; ctx.fillRect(L - pw, B - ph, R - L + 2 * pw, 1);
  };

  window.World = {
    OBSTACLES: OB, groundAt, obstacleAt, ahead, collide, collideInto, draw, drawFront,
    find: name => byName.get(name) || null, BANDS, classify,
  };
})();
