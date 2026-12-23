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
