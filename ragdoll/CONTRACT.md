# Ragdoll walker v2 — module contract (shared by all parts)

Files (all in /home/user/Test/ragdoll/, plain scripts wrapped in IIFE / { } blocks, no build step,
no modules, no external libs). index.html loads, in order: input.js, hud.js, game.js.
- input.js     — TX12 stick reading + control panel UI          (owner: input agent)
- hud.js       — on-canvas HUD drawing, called by game.js        (owner: hud agent)
- game.js      — ragdoll physics, centre-of-mass control, gait  (owner: physics agent)
- index.html   — page shell + instructions                       (owner: physics agent)
- tests/run.js — Playwright end-to-end test with a fake TX12     (owner: test agent)

## The controller
RadioMaster TX12, USB "Joystick (HID)" mode, mapping "" (non-standard), id contains "RadioMaster"/"TX12"/"1209".
8 axes, -1..1. Mode 2 sticks with AETR channel order by default:
  axis0 = aileron  = RIGHT stick X  (self-centring)  -> MOVE (walk/run, left/right)
  axis1 = elevator = RIGHT stick Y  (self-centring)  -> unused for now
  axis2 = throttle = LEFT stick Y   (NO spring: stays where left; full down = -1) -> COM height
  axis3 = rudder   = LEFT stick X   (self-centring)  -> COM lean
The user's radio may differ, so every role's axis is pickable/detectable in the panel.

## Controls (what the player experiences)
- Right stick X = how fast he travels, CONTINUOUS (no 2-stage jump): tiny push = slow shuffle,
  half = brisk walk, full = sprint, with the gait blending smoothly walk -> jog -> run.
- Left stick = his centre of mass (a "dot"):
  * dot down  = crouch (hips lower, knees bend); dot up = stand tall / on toes. Throttle centre (0) = normal stance.
  * dot left/right = shift body mass that way. Relative to travel direction:
      lean INTO the direction of travel  -> body leans forward, accelerates harder, strides lengthen;
                                             too much lean without enough speed -> stumbles forward / faceplants.
      lean AWAY from travel direction     -> leans back, brakes, shorter steps; too much at speed -> falls on his back.
      standing still + lean               -> shifts weight over one foot; past the limit he takes a catch step or falls.
  * crouching lowers his top speed (deep crouch ~ 0.55x), standing tall slightly raises it.

## input.js exposes window.StickInput
Constants (also on StickInput): DEADZONE = 0.08, COM_DEADZONE = 0.05.
StickInput.init(mountEl)  // builds the panel: status; for each role (Move, Lean, Height) an axis <select>
                          // with live values, an Invert checkbox, and a "Detect" button (wiggle that stick);
                          // "Set centre" for Move + Lean; live mini-visuals. Persists to localStorage
                          // key "ragdoll-stick-v2" (try/catch); may migrate axis/invert/centre from "ragdoll-stick-v1".
StickInput.read() -> {
  connected: bool, source: "gamepad"|"keyboard"|"none", id: string,
  move: { axis, raw, x },          // x -1..1 after centre, deadzone REMAPPED so it is continuous:
                                   //   sign(v) * (|v|-DEADZONE)/(1-DEADZONE), 0 inside deadzone. Left negative.
  com:  { axisX, axisY, x, y },    // x -1..1 lean (left negative), y -1..1 height (down/crouch negative,
                                   //   0 = normal, up positive). y is NOT smoothed to 0 when idle: the throttle
                                   //   stays where the player leaves it.
  // back-compat fields mirroring move:
  axis, x, speed: |move.x|, mode: "idle" (|x|==0) | "walk" (|x|<0.6) | "run"   // labels only
}
Keyboard fallback (when no pad, or a key is held): ArrowLeft/ArrowRight = move x ±0.5, +Shift = ±1;
W/S = com.y +1/-1 (held), A/D = com.x -1/+1 (held). Ignore keys from form controls.

## hud.js exposes window.Hud
Hud.draw(ctx, w, h, input, state)  // called by game.js every frame AFTER the world is drawn, in CSS pixels
                                   // (ctx already scaled for devicePixelRatio). Draws: speed gauge for move.x
                                   // (continuous, labelled shuffle/walk/jog/run zones), a 2D "centre of mass" pad
                                   // showing the left-stick dot AND his actual body COM offset, a balance meter
                                   // (how close to falling, from state.balance), and the status word.
                                   // Must fit at w=360. Pure drawing, no DOM, no physics.

## game.js
Reads only StickInput.read(); never touches navigator.getGamepads. Calls StickInput.init(#controls) on load,
and Hud.draw(...) each frame if window.Hud exists (falls back to a minimal label otherwise).
window.__game.state() returns:
  { mode, x, hipX, hipY, velX, fallen, phase: "up"|"fallen"|"rising", face: 1|-1,
    speed: |velX| target fraction 0..1,
    com: { x, y },            // the input the body is following
    lean: number,             // actual torso angle from vertical, radians, + = leaning toward +x (right)
    crouch: number,           // 0 = normal hip height, 1 = deepest crouch, negative = standing tall
    balance: number,          // 0 = perfectly balanced .. 1 = about to fall
    fallDir: "forward"|"back"|null }   // set when fallen
hipY is hip height above ground in world px (positive up), ~78-80 standing normally.

## v3: Jump (added on top of v2; everything above still holds)
Gesture (input.js, done): pull the LEFT stick down (height y <= -0.45) and snap it up (rise >= 0.8 to y >= -0.15)
within 300 ms of leaving the bottom => one jump. Slowly standing up does NOT jump. Keyboard: Space (0.75, Shift+Space 1.0),
or S then W quickly. Cooldown 350 ms. No jumps while the calibration panel is open.
StickInput.read().jump = {
  count: int,     // increments once per jump gesture; game.js keeps the last count it acted on
  power: 0.25..1, // strength of the LAST gesture (deeper crouch + faster snap + higher top = more)
  load: 0..1,     // live: how far the stick is pulled down right now (for a "charge" meter)
  ago: ms         // time since the last gesture, -1 if none yet
}
Note: the throttle has no spring, so after a jump the stick usually stays up (he stands tall); that's fine.

game.js adds to __game.state():
  airborne: bool,          // feet off the ground in a jump (not during a fall)
  air: { t, height, maxHeight, flips, rot } | null   // while airborne: time in air (s), current hip height above
                                                      //   normal stance (px), max so far, completed flips (+ back, - front), body rotation (rad)
  lastJump: { height, distance, airTime, flips, landing: "clean"|"stuck"|"hard"|"bail", power } | null
  jumps: int               // number of take-offs so far
  jumpLoad: 0..1           // mirrors input jump.load while grounded (crouch charge)

## v4: Fight mode (added on top of v2 + v3; everything above still holds in walk mode)

### The idea (user's words, condensed)
A 3-position switch on the top of the TX12 (calibrated by the player: which switch, which position) flips the game
into FIGHT MODE: a different scene (a gym) with a realistic hanging heavy bag to hit.
- RIGHT stick = punches. Facing right: pull the stick LEFT = the fist goes back (wind-up, visible live); swing it back
  RIGHT = throw. Arms alternate every throw. Paths: back -> forward = straight punch (jab/cross);
  back -> DOWN -> forward = UPPERCUT; back -> UP -> forward = HAYMAKER (big looping overhand).
- LEFT stick = body position, not walking: left/right = lean toward / away from the bag (past ~0.6 he shuffles a
  little in that direction, boxer footwork), down = crouch / duck (dodge), up = stand tall.
- No jumping in fight mode (the left-stick down/up flick is a duck/bob there).

### Files and owners (v4)
- input.js  : fight switch + right-stick-Y role + calibration steps + punch gesture recognizer  (input agent)
- arena.js  : NEW. Gym scene, heavy bag physics, impacts/FX, optional sound                    (bag agent)
- game.js, index.html : fighter (stance, guard, punches, duck, footwork, gloves, mode switch,
                        camera, hit-stop, Arena integration)                                    (fighter agent)
- hud.js    : fight HUD                                                                          (HUD agent)
- tests/run.js : fight checks                                                                    (test agent)
index.html script order: input.js, hud.js, arena.js, game.js.

### Coordinates (same as game.js)
World x px to the right; world y px DOWN with the floor at y = 0 (a point 100 px above the floor has y = -100).
Figure ~175 px tall, so 1 m ~ 97 px. Gravity G = 1100 px/s^2. Physics steps at 120 Hz (DT = 1/120).
Screen mapping: sx = (x - view.camX) * view.scale + view.w / 2 ; sy = view.groundY + y * view.scale.
view = { w, h, scale, camX, groundY, t }  (w, h CSS px; groundY = screen y of the floor; t = performance.now()/1000).
Body points (game.js): HEAD 0, NECK 1 (arms hang from NECK = shoulder), PELV 2, knees 3/6, ankles 4/7, toes 5/8,
elbows EA 9 / EB 11, hands HA 10 / HB 12. LEN: neck 18, torso 56, thigh 42, shin 42, foot 16, upper arm 30, forearm 28.

### input.js additions
Settings gain: aimY role (right stick up/down; default axis 1; invert/centre/min/max like move/lean) and
fight = { kind: 'axis'|'button'|null, index, onValue, offValue } (axis: fight when |v - onValue| < min(0.35, |onValue-offValue|/2);
button: fight when pressed === onValue (boolean)). Saved in 'ragdoll-stick-v2' (keep old keys working).
read().fight = {
  on: bool,                 // fight mode wanted (switch in its fight position, or keyboard F toggle)
  source: 'switch'|'keyboard'|'none', switchSet: bool,
  aim: { x, y },            // right stick: x = calibrated move axis, y = calibrated aimY axis; -1..1, right +x, UP +y
  charge: 0..1,             // live wind-up: how far the right stick is held BACK (opposite to the facing set below),
                            //   or the wind-up a load held in the bottom / top corner came from (it stays loaded)
  preview: null|'straight'|'uppercut'|'haymaker', // the type the punch being loaded/thrown would be right now
  punch: { count, type: 'straight'|'uppercut'|'haymaker', power: 0.25..1, windup: 0..1, ms }, // count +1 per throw
  trail: [ { x, y, age } ]  // last ~600 ms of aim samples (age in ms) for the HUD gesture pad
}
StickInput.setFacing(f)     // game.js calls this every frame in fight mode (f = +1 facing right, -1 left)
Gesture (relative xr = aim.x * facing): BACK zone xr <= -0.5, FORWARD zone xr >= 0.5. In BACK = chambered (charge
from depth). Leaving BACK starts a throw; reaching FORWARD fires it; type from the path between:
dipped to y <= -0.45 => uppercut, rose to y >= +0.45 => haymaker (if both, the bigger excursion), else straight.
Throw speed is timed from leaving the wind-up (or from a bottom/top corner held >= 80 ms, which keeps the
uppercut/haymaker type through a pause) to FORWARD, scaled to a full back->forward distance: <= 110 ms = full
speed, slower falls off on a log scale, > 380 ms = a drift (no punch), unless its last part snaps from the centre to
FORWARD within 60 ms. Power = 0.25 + 0.75 * speed^1.5 *
(0.7 + 0.2 * windup + 0.1 * extension). Must come back to xr < 0.3 to re-arm.
Quick jab: centre (xr <= 0.15) to FORWARD within 75 ms (a centre->full flick up to ~350 ms) = straight with
windup 0, weaker the slower it is. Slower = a drift, no punch.
While fight.on: jumps are suppressed (jump.count does not change). move/com are still reported normally.
Keyboard: F toggles fight mode (only when no switch is set or no pad is connected); J straight, K uppercut, L haymaker
(Shift = full power, else 0.7).
Calibration: the wizard gains steps "Right stick up/down" (after right stick left/right) and "Fight switch"
(put it in the WALK position -> flip to the FIGHT position -> detects the changed axis or button, ignoring the stick
axes -> live test). The panel gets a "Set up fight mode" button that runs only the right-stick-up/down + fight-switch
(+ centre) steps, highlighted while no fight switch is set.

### arena.js: window.Arena
Arena.BAG = { length, radius, mass, bottomY, topY, ... }   // constants the fighter can read (bag at rest)
Arena.enter({ x, face })   // hang the bag with its centre line at world x; face = direction the fighter faces it (+1: bag is to his right)
                           // (motion design: put the bag's FRONT surface ~64 px in front of the guard NECK so straights land near full extension)
Arena.exit(); Arena.isActive()
Arena.step(dt)             // advance the bag; game.js calls it once per 120 Hz physics step while in fight mode
Arena.contact(p, v, r, m, kind) -> null | { nx, ny, depth, vx, vy, impulse, speed, power, newtons }
   p {x,y} world point, v {x,y} its velocity px/s, r its radius px, m its effective mass (fist ~3, body point ~8-12),
   kind 'fist' | 'body'. If the circle overlaps the bag: returns the unit push-out normal (from bag toward the point),
   the overlap depth, the bag's surface velocity at the contact (vx, vy), and APPLIES the exchanged impulse to the bag
   (fist: full punch transfer + dent + FX + sound; body: gentle push, no FX). speed = closing speed px/s,
   power 0..1 normalised hit strength, newtons = a believable force number for display.
   The caller moves its point out by depth along the normal and fixes its own velocity.
Arena.drawBackground(ctx, view)  // full gym scene behind everything (replaces sky + ground in fight mode)
Arena.drawBag(ctx, view)         // ceiling mount, chain, bag (with dent), floor shadow; drawn BEFORE the fighter
Arena.drawFx(ctx, view)          // hit particles / rings; drawn AFTER the fighter
Arena.state() -> { active, x, y, angle, angVel, swingDeg, hits, lastHit: { power, newtons, t } | null }
Arena.enableSound() -> Promise<bool>  // call from a click handler; synthesised WebAudio thuds, no files. Arena.soundOn
Arena.whoosh(power)              // a fist swung through the air (game.js calls it as a punch of power >= 0.4 starts its extension); silent while sound is off
Realism: ~35 kg leather heavy bag, ~1.2 m long (~115 px), ~0.36 m wide (~35 px), bottom ~0.65 m (~63 px) above the floor,
hanging on short straps + chain from a swivel on a ceiling beam; compound pendulum (chain and bag can bend at the swivel),
air/swivel damping, dents and wobble on impact.

### game.js additions to __game.state()
mode: 'walk' | 'fight', modeT (s since the last switch)
fight: {
  stance: 0..1, duck: 0..1, lean: -1..1 (relative to facing, + toward the bag), nextArm: 'lead'|'rear',
  punch: { type, arm, phase: 'chamber'|'extend'|'impact'|'retract', t, power } | null,
  lastPunch: { type, arm, power, landed, newtons, t } | null,
  thrown, landed, combo (landed punches less than 1.2 s apart), charge: 0..1, bagDist (px from his lead shoulder to the bag surface),
  hitBy: { t, speed } | null      // the swinging bag bumped him
} | null (null in walk mode)
Mode switches happen when he is on his feet (not airborne / fallen); a jump or fall finishes first.

## v5: Parkour (added on top of v2 + v3 + v4; everything above still holds)

### The idea (user's words, condensed)
Climbing and parkour in walk mode, decided by how high the obstacle is compared with HIS body:
- Up to knee height: walking into it, he simply STEPS UP onto it (and steps down off it).
- Above the knee / around the waist and higher: to climb onto or over it you do NOT use the jump flick. From the
  middle, push the LEFT stick UP and he CLIMBS up onto the top (mantle) and stands there.
- Higher than he can reach standing: walk or run up and JUMP (the v3 down-up flick) and he raises his hands and
  GRABS the top edge (hangs). Then from the middle push UP again: he climbs up and stands on top.
- A THIN wall: he can stand on it or go over it. Down-up (jump) next to it = he lands and STANDS ON TOP of the wall.
  Down-up-then-sideways (toward the wall) = he JUMPS OVER it (fence vault).
- Running at an obstacle about waist height (a little above or at the waist): a MONKEY (kong) VAULT: dives forward,
  both hands plant on the top, the legs come up from behind and tuck through between the arms, he pushes off with
  the hands and lands on the far side, still running.
- More real parkour techniques where they fit (researched): e.g. climb-up from a hang, drop from a hang, cat leap,
  precision landing with balance, parkour roll after a big drop, tic-tac / wall-run up to a higher ledge, speed vault.
  "Very cool and realistic."

### His body (standing, heights above the surface under his feet, px; 1 m ~ 97 px)
knee ~45 | hips/waist ~80 (STAND_H 83 = pelvis) | chest ~115 | shoulders (NECK) ~138 | top of head ~170 |
hands straight up ~195 | hands up at the top of a full-power jump ~290 (v3 H_MAX = 95 px hip rise).

### Height bands (rise = obstacle top above the surface he stands on)
- rise < 18:           curb: the gait walks onto / off it (foot lifts a little), no move.
- 18..52 (<= knee+):   STEP UP / STEP DOWN, automatic while walking or running into it (no input).
- 52..155:             walking into it he stops at it (hands come up onto it). LEFT stick UP from the middle
                       (StickInput.read().up, below) = MANTLE: hands on top, push up, knee onto the top, stand up.
                       Lower ones (<= ~100) are quick (hands + knee), higher ones a full chest-over mantle.
  * running (|velX| >= ~0.6 VMAX) at one with rise 60..115: KONG (monkey) VAULT, automatic. Shallow enough to clear
    (depth <= ~140): over it, landing running on the far side. Deeper: kong up onto it and keep running on top.
- 155..290:            out of reach standing: JUMP (flick) at / near it; if his hands get within ~25 px of the top edge
                       he GRABS it and HANGS (feet against the wall = cat hang). From the hang: LEFT stick UP from the
                       middle = CLIMB UP onto the top; stick DOWN (y <= -0.5) = let go, DROP. A running jump at it from
                       ~1-2 body lengths away = CAT LEAP (flies to the wall, hands on the top, feet land on the wall).
                       Optional: running at it + jump at the wall = TIC-TAC / WALL RUN (one or two steps up the wall)
                       to reach ledges up to ~330.
- > 290 (or > 330):    out of reach: he stops at it.
THIN walls (kind 'thin': depth <= 24, rise 70..150):
- JUMP flick within ~130 px of it = PRECISION onto the top: lands with both feet on the narrow top, arms out,
  balance wobble, can stand there (left stick lean tips him; too far = he steps / drops off that side).
  From on top: walking (right stick) steps off forward / back and drops; a jump flick jumps off.
- JUMP flick + SIDEWAYS (read().jump.side toward the wall, below) = VAULT OVER (clears it, lands on the far side).
  A sideways push that means "vault over" must not start a v3 air flip.
- Running at it with rise <= 115 = kong vault (as for boxes). Stick UP from the middle at it = mantle onto it.
General:
- Walking off any edge: he drops (v3 air state) and lands with the v3 landing rules on whatever is below.
  A drop of more than ~170 px while moving = PARKOUR ROLL (forward roll over the shoulder) instead of a hard landing.
- v3 jumps (power, flips, landing grades) still work everywhere and land on obstacle tops too.
- Fight mode only engages on the floor (surface height 0) and not during a parkour move; otherwise it waits.
- Obstacles are solid: no part of him passes through one (the body, arms and legs collide with them).

### Files and owners (v5)
- world.js   : NEW. The obstacle course, geometry queries, collision, drawing                (world agent)
- hud.js     : parkour move card + context hints (only the parkour parts)                  (world agent)
- game.js, index.html, tests/run.js : terrain (collisions, gait on uneven ground, edges, landings), the parkour
               moves and their triggers, state().parkour, How-to-play, P-checks             (parkour engine agent)
- motion design : research + keyframes for the moves, delivered as data + notes in the scratchpad
               (/tmp/claude-0/s/750860698131/scratchpad/parkour/) for the engine agent to port  (motion agent)
- input.js   : read().up and read().jump.side (below)                                       (lead)
index.html script order: input.js, hud.js, arena.js, world.js, game.js.
Only append notes to CONTRACT.md under a "### v5 notes (<role>)" heading of your own.

### world.js: window.World
Coordinates as in v4: world x px right, world y px DOWN, the floor at y = 0. An obstacle is an axis-aligned block
standing on the floor: { id, x0, x1, top, kind, name } with x0 < x1 (world x), top = its height in px ABOVE the floor
(positive), so its top surface is at world y = -top. kind: 'step' (low block), 'box', 'wall' (thick), 'thin'
(thin wall / fence, depth <= 24), 'ledge' (a high wall with a platform behind its edge).
World.OBSTACLES                 // frozen array sorted by x0 (the course; see below)
World.groundAt(x, halfW = 0)    // height (px, positive up) of the highest surface under [x - halfW, x + halfW]; 0 = floor
World.obstacleAt(x)             // the obstacle whose [x0, x1] contains x, or null
World.ahead(x, dir, range, fromH = groundAt(x))
    // the nearest obstacle whose near face lies ahead of x in direction dir (+1 / -1) within range px, skipping ones
    // whose top is not above fromH + 2: null | { o, faceX (x of its near face), dist (|faceX - x|), top,
    //   rise (top - fromH), depth (x1 - x0), farX (x of its far face) }
World.collide(x, y, r)          // push a circle (centre x, y world, radius r) out of the obstacles and the floor by the
    // smallest move: { x, y, nx, ny, depth, hit: bool, onTop: bool (resting on a top surface or the floor),
    //   obstacle: the obstacle or null (null = floor) }. Corners round off (the push-out normal is continuous).
World.draw(ctx, view)           // all obstacles, drawn after the ground and BEFORE the figure (view as in v4)
World.drawFront(ctx, view)      // optional: anything that must cover him (may be a no-op)
The course: obstacles start ~350 px right of the spawn (x = 0; keep x in [-200, 250] clear) and cover every band
above in a sensible order (a tutorial run): curb, knee step, waist box for a kong, chest wall to mantle, thin wall
(precision / vault over), a high wall with a platform to jump-grab and climb, a drop back down (roll), a long waist
box (kong up onto it), a fence, a too-high wall ... spaced so he can run up to each one (>= ~350 px of run-up).
It repeats (or continues) further right; to the left of the spawn keep a few easy ones.

### input.js additions (read())
up = { count, ago }        // LEFT stick height pushed UP from the middle: having rested at |y| <= 0.3 for >= 80 ms it
                           // reaches y >= 0.6 within 350 ms, and it is NOT the end of a jump flick (no y <= -0.45 in the
                           // 500 ms before). +1 per push; ago = ms since the last one (-1 if none). Keyboard: W from neutral.
jump.side: -1 | 0 | 1      // for the LAST jump gesture: the left stick X (lean) pushed |x| >= 0.5 from 150 ms before the
jump.sideAgo: ms | -1      // jump fired until 350 ms after it (the first push wins); 0 / -1 while none (yet).

### game.js additions to __game.state()
parkour: {
  move: null | 'stepUp' | 'stepDown' | 'mantle' | 'kong' | 'grab' | 'hang' | 'climbUp' | 'drop' | 'catLeap'
        | 'precision' | 'balance' | 'vaultOver' | 'roll' | 'wallRun' | (other researched moves, camelCase),
  phase: string | null, t: s in the move,
  ground: px, height of the surface under his feet (positive up; 0 = floor),
  on: obstacle id he stands or hangs on, or null,
  near: null | { id, kind, rise, dist, can: 'step' | 'mantle' | 'kong' | 'jumpGrab' | 'precision' | 'vault' | 'none' },
  last: null | { move, t, ok },   // the last finished move (for the HUD card)
  count: int                      // parkour moves finished so far
}
hipY stays "hip height above the floor" (world); parkour.ground gives the surface under him.
__game.teleport(x)  // tests: put him standing at world x on whatever surface is there (velocity 0, walk mode)

### hud.js additions
- A MOVE CARD when parkour.last changes (like the landing card): the move's name ("KONG VAULT", "CLIMB UP", ...).
- A context HINT for parkour.near / the current move, e.g. "push left stick up to climb", "jump to grab the edge",
  "jump = onto the wall · jump + sideways = over", "run at it = monkey vault", hanging: "up = climb · down = let go".
  Small, out of the way, fits at w = 360, nothing in fight mode.

### Tests (tests/run.js, P-checks, fake TX12 like the rest)
P1 walks into a knee-high step and steps up onto it (ground > 0 after) and off it again.
P2 stops at a chest-high wall; up-from-middle = mantle, ends standing on top.
P3 jump at a high wall = grab + hang; up = climb up onto the top; P4 from a hang, down = drop to the floor.
P5 thin wall: flick = standing on its top; P6 thin wall: flick + sideways = lands on the far side.
P7 running at the waist box = kong vault, lands on the far side still on his feet.
P8 walking off a platform edge drops and lands (roll from the high one); P9 nothing passes through an obstacle.
All earlier checks still pass.

### v5 notes (world)
- World.collide(x, y, r, prevX, prevY): returns a NEW object per call. Extra optional prevX, prevY = the point's position at
  the start of the step (Verlet old position): with them a fast point never tunnels through the thin walls (its centre goes
  back onto the face its path entered through; a prev more than 100 px away is ignored). hit is strict (depth > 0). onTop: pushed up by a top or the floor (normal
  within 60 deg of up); obstacle = the support when onTop (null = floor), else the block that pushed most. Extra field
  wall = the block that pushed it sideways, or null. Top corners rounded 2 px beyond r. No allocation:
  World.collideInto(out, x, y, r, prevX, prevY).
- Extras: World.find(name), World.BANDS, World.classify(rise). Obstacles also carry look (drawing style only).
- Course names (tests may use World.find): west box, west step, west curb, curb, knee step, kong box, chest wall,
  thin wall, high ledge, long box, fence, stair 1, stair 2, gap box, stair 3, crate, tall wall, roof, fence 2, fence 3,
  high kong box, tall mantle, pillar 1-3, high thin wall, big ledge, pyramid 1-5, end wall (too high, the end).

### v5 notes (engine)
- Moves are the motion design's keyframes (its pkpose.js plan/sample, ported verbatim into game.js as PkPose), started
  from his live pose and speed in the obstacle's frame and driven like the fight keys: hips held on the path by strong
  springs, limbs following, planted hands / feet held, World.collideInto (with prev positions) keeping every point out.
- state().parkour.move names: stepUp, stepDown (the gait itself, rise 18..52), mantle (both heights; phases set, dip,
  pull or pop, press, foot, drive, swing, stand), kong, kongUp (extra: a box deeper than 140, lands on top running),
  grab (the jump to an edge, or an edge caught in any flight), hang (hold; phase 'hang'), climbUp, drop, catLeap,
  precision, balance (hold on a narrow top), vaultOver, roll, wallRun (walls 255..330, running). Standing braced at a
  52..155 wall with his hands on its top is a stance, not a move: move is null there and near is that wall (can 'mantle').
- near = the next obstacle ahead (his facing) within 400 px rising >= 18 above the surface he is on; can = step | mantle |
  kong (moving >= 0.6 VMAX at a 60..115 box) | precision (thin) | jumpGrab | none. ground = the surface under his feet
  (during a move from the planted feet; hanging: the floor below the wall). last.t = performance.now() / 1000.
- Also precision (no input change): a jump within ~135 px of a narrow top (<= 40 px: pillars) or of a small platform
  (<= 80 px) about level with him (the gap box); a jump that lands on a thin wall's top goes into balance.
- Holds: brace (stick pulled away = let go), hang (up = climbUp, down = drop), balance (lean tips him: past ~0.85 he drops
  off that side; walking steps off; a jump jumps off). After a drop the stick coming back up is not a jump.
- Fight mode engages only standing on the floor (ground 0) and not in a move or hold; in the gym the course is ignored.
- __game.teleport(x): standing at world x on whatever surface is there, still, walk mode. The v2-v4 checks in
  tests/run.js teleport to x 13000 (clear ground east of the course) so they still measure flat-ground behaviour.
