# Ragdoll walker — module contract (shared by all parts)

Files (all in /home/user/Test/ragdoll/, plain scripts, no build step, no modules, no external libs):
- index.html  — page shell (game agent). Loads `input.js` then `game.js` with plain <script src>.
- input.js    — TX12 stick reading (input agent).
- game.js     — ragdoll physics, walking/running, rendering (game agent).
- tests/run.js — Playwright test with a faked TX12 (test agent).

## The controller
RadioMaster TX12 plugged in by USB in "USB Joystick (HID)" mode. In browsers it is a gamepad with
`mapping: ""` (non-standard), an id like "RadioMaster TX12 Joystick (Vendor: 1209 Product: 4f54)",
usually 8 axes (channel order depends on the radio's model, often AETR: axis0 = aileron/right stick X,
axis1 = elevator, axis2 = throttle, axis3 = rudder/left stick X) and up to 24+ buttons (switches).
Axis values are -1..1; centre may not be exactly 0. Throttle may rest at -1, not 0.
The player steers with a JOYSTICK left/right, not buttons.

## input.js exposes a global `window.StickInput`
```
StickInput.init(mountEl)   // builds the small control panel UI inside mountEl (status, axis picker,
                           // "Detect stick" button, invert checkbox, live bar). Call once.
StickInput.read()          // call every frame; returns:
  {
    connected: bool,       // a gamepad (or keyboard fallback) is active
    source: "gamepad" | "keyboard" | "none",
    id: string,            // gamepad id or "Keyboard"
    axis: number,          // index of the axis in use (-1 for keyboard/none)
    x: number,             // -1..1 after centre calibration, deadzone, invert. Left negative, right positive.
    mode: "idle" | "walk" | "run",   // from |x|: < 0.12 idle, 0.12..0.8 walk, >= 0.8 run
    speed: number          // 0..1 signed-free magnitude actually wanted, = |x| (0 in idle)
  }
```
Thresholds are constants at the top of input.js: DEADZONE = 0.12, RUN_AT = 0.8.
Halfway pull => walk, full pull => run.

Keyboard fallback (when no gamepad): ArrowLeft/ArrowRight or A/D = walk (x = ±0.5),
hold Shift as well = run (x = ±1).

## game.js
Reads `StickInput.read()` every frame, never touches navigator.getGamepads itself.
Calls `StickInput.init(document.getElementById('controls'))` on load.
Exposes `window.__game = { state() }` for tests, where state() returns
`{ mode, x, hipX, hipY, velX, fallen }` (hip position in world px, velX world px/s,
fallen = ragdoll is lying down / lost balance).
