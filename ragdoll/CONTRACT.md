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
