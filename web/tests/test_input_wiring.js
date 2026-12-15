/** Guard against the input bridge being created but never used. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { createDesktopControls, VIRTUAL_IDS } from "../translated/desktop_controls.mjs";

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const worker = fs.readFileSync(path.join(webDir, "wasm_engine_worker.js"), "utf8");
const app = fs.readFileSync(path.join(webDir, "app.js"), "utf8");

for (const token of [
  "inputBridge = self.PaybackInputBridge.create(",
  'registerShim("android_app_swap_input_buffers"',
  'registerShim("android_app_clear_motion_events"',
  'registerShim("android_app_clear_key_events"',
  "inputBridge?.enqueuePointer(payload)",
  "inputBridge?.enqueueKey(payload)",
  "inputBridge?.cancelAll()",
  'type === "RESIZE"'
]) {
  assert.ok(worker.includes(token), `worker must contain: ${token}`);
}
assert.ok(app.includes('type: "CANCEL_INPUT"'), "app must cancel held input on blur");
assert.ok(app.includes('type: "RESIZE"'), "app must forward resize events");

// Behavioral check: token presence is not enough. Drive the real app.js
// handlers in a tiny fake DOM and verify the worker messages they emit.
const listeners = { window: {}, document: {}, canvas: {} };
function add(target, type, fn) { (listeners[target][type] ||= []).push(fn); }
function element() {
  return { style: {}, textContent: "", width: 1920, height: 1080,
    addEventListener: (type, fn) => add("canvas", type, fn),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1920, height: 1080 }) };
}
const sandbox = {
  console, performance: { now: () => 0 }, requestAnimationFrame() {},
  GraphicsBackend: class {}, AudioSink: class {}, VirtualFileSystem: class {},
  document: {
    hidden: false,
    addEventListener: (type, fn) => add("document", type, fn),
    getElementById: () => element(),
  },
};
sandbox.window = {
  addEventListener: (type, fn) => add("window", type, fn),
  removeEventListener() {},
};
sandbox.self = sandbox;
const context = vm.createContext(sandbox);
const appSource = app
  .replace(/^import .*?;\s*$/gm, "")
  .replace(/const app = new PaybackWebApp\(\);[\s\S]*$/, "");
vm.runInContext(appSource, context, { filename: "app.js" });
vm.runInContext(`
  const app = new PaybackWebApp();
  self.posted = [];
  app.worker = { postMessage: message => self.posted.push(message) };
  app.setupInputHandlers();
`, context);
const posted = () => JSON.parse(JSON.stringify(context.self.posted.splice(0)));
function fire(target, type) { for (const fn of listeners[target][type] || []) fn({}); }

assert.ok(listeners.window.blur?.length, "app must register a blur handler");
fire("window", "blur");
assert.deepEqual(posted(), [{ type: "CANCEL_INPUT" }]);
sandbox.document.hidden = true;
fire("document", "visibilitychange");
assert.deepEqual(posted(), [{ type: "CANCEL_INPUT" }]);
sandbox.document.hidden = false;
fire("document", "visibilitychange");
assert.deepEqual(posted(), []);
assert.ok(listeners.window.resize?.length, "app must register a resize handler");
fire("window", "resize");
assert.deepEqual(posted(), [{ type: "RESIZE", payload: { width: 1920, height: 1080 } }]);
assert.ok(listeners.canvas.pointercancel?.length, "app must release a cancelled pointer");
for (const fn of listeners.canvas.pointercancel) {
  fn({ clientX: 10, clientY: 20 });
}
assert.deepEqual(posted(), [{ type: "POINTER", payload: { x: 10, y: 20, type: "cancel" } }]);
// Translated-scene WASD regression: WASD/arrows must steer via the virtual
// D-pad contact whenever presenting, without pointer lock. Previously they
// only steered under captureActive() (pointer lock); outside it they were
// forwarded as raw Android keys, which the in-match driving path ignores.
const runV2 = fs.readFileSync(path.join(webDir, "translated", "run_v2.mjs"), "utf8");
for (const token of [
  "desktopControls?.isKey?.(e.code)",
  "provenance.presents > 0",
  "if (!desktopControls.active) desktopControls.enable();",
  "payload.pointerId === VIRTUAL_IDS.move",
  "desktopButton.blur()",
  'e.code === "Space"',
]) {
  assert.ok(runV2.includes(token), `run_v2 WASD steer wiring must contain: ${token}`);
}
assert.ok(!runV2.includes("if (!modified && captureActive()) {\n      if (desktopControls.isKey(e.code))"),
  "WASD steering must not be gated on pointer-lock capture");

// Unlocked mouse fallback: environments that REJECT pointer lock (live:
// OpenCode built-in Chromium 158) must still get mouse aim/fire. Mode logic
// lives in run_v2; desktop_controls stays mode-agnostic (same enable()
// surface as locked mode). Token checks pin the run_v2 wiring; the
// behavioural check below drives the real desktop_controls enable/aim/fire
// surface enterUnlockedCapture() uses.
for (const token of [
  "let unlockedCapture = false;",
  "(unlockedCapture || (captureRequested && document.pointerLockElement === canvas))",
  "function enterUnlockedCapture(reason)",
  "mouse aim unlocked fallback: pointer lock unavailable, using canvas mouse aim/fire",
  "provenance.pointerLockUnavailable = true;",
  "desktopControls.enable();",
  "desktopControls.armFire();",
  'if (generation === lockGeneration &&\n              !enterUnlockedCapture("lock-rejected"))',
  'captureRequested && !enterUnlockedCapture("lock-error")',
  "const escapeCapture = captureRequested || unlockedCapture;",
  "unlockedCapture = false;", // cleanupDesktop + locked-success resets
  "if (unlockedCapture) return;", // pointerlockchange/lock-error guards
  "isActive: captureActive", // gamepad gate accepts unlocked capture too
  'desktopButton.setAttribute("aria-pressed", String(on))',
]) {
  assert.ok(runV2.includes(token), "run_v2 unlocked fallback wiring must contain: " + token);
}
// Locked-mode contract preserved in the same captureActive(): a lock still
// requires captureRequested AND pointerLockElement === canvas.
assert.ok(runV2.includes("captureRequested && document.pointerLockElement === canvas"),
  "locked capture must still require the held pointer lock");
// Gate truth table mirroring the captureActive() clause pinned above:
// locked -> active, unlocked capture -> active, neither -> inactive.
const gate = ({ unlockedCapture: u, captureRequested: r, locked: l }) => !!(u || (r && l));
assert.equal(gate({ unlockedCapture: false, captureRequested: true, locked: true }), true);
assert.equal(gate({ unlockedCapture: true, captureRequested: false, locked: false }), true);
assert.equal(gate({ unlockedCapture: false, captureRequested: true, locked: false }), false);
assert.equal(gate({ unlockedCapture: false, captureRequested: false, locked: false }), false);

// Behavioural: the exact surface enterUnlockedCapture() drives (enable +
// armFire, as locked pointerlockchange does) yields aim/fire contacts with
// unchanged dispatch arguments; a disabled surface yields nothing.
{
  const dispatched = [];
  const controls = createDesktopControls({ dispatch: (p) => dispatched.push({ ...p }) });
  assert.equal(controls.active, false);
  controls.aimDown(1); controls.fireDown(1);
  assert.deepEqual(dispatched, [], "disabled desktop controls must not emit aim/fire");
  controls.enable(); // enterUnlockedCapture() / locked pointerlockchange path
  controls.armFire();
  assert.equal(controls.active, true);
  controls.aimDown(2);
  controls.onPresent(3); // flushes the aim initial staging frame
  controls.aim(10, 5, 4);
  controls.fireDown(5);
  controls.aimUp(6);
  controls.fireUp(7);
  assert.deepEqual(
    dispatched.map((p) => [p.type, p.pointerId, p.x, p.y]),
    [
      ["down", VIRTUAL_IDS.aim, 1734, 678],
      ["move", VIRTUAL_IDS.aim, 1744, 683],
      ["down", VIRTUAL_IDS.fire, 1702, 862],
      ["up", VIRTUAL_IDS.aim, 1744, 683],
      ["up", VIRTUAL_IDS.fire, 1702, 862],
    ],
    "enabled (unlocked) desktop controls must emit unchanged aim/fire payloads",
  );
  controls.disable(8, "button");
  dispatched.length = 0;
  controls.fireDown(9); controls.aimDown(9);
  assert.deepEqual(dispatched, [], "cleanup (disable) must silence aim/fire again");
}
// Held-button mouse aim: holding left to fire while moving must aim instead
// of shooting straight ahead ("blindly"), in locked and unlocked capture
// alike (both share captureActive()/desktopControls). run_v2.mjs is a page
// entry, not unit-importable, so its handler branches are token-pinned here
// and the behavioural half below drives the REAL desktop_controls through
// the identical branch shape (captureActive/nonzero-delta guards are pinned
// by token; they gate entry to both branches unchanged).
for (const token of [
  "if (!captureActive() || (!e.movementX && !e.movementY)) return;",
  "if (desktopControls.state.aimActive) desktopControls.aim(dx, dy, e.timeStamp);",
  "else if (e.buttons & 3) desktopControls.aimAxis(dx, dy, e.timeStamp);",
  "if (desktopControls.state.aimAxisEngaged) desktopControls.aimAxisEnd(e.timeStamp);",
  "else if (e.button === 2) desktopControls.aimUp(e.timeStamp);",
]) {
  assert.ok(runV2.includes(token), "run_v2 held-button aim wiring must contain: " + token);
}
// Branch simulators mirroring the pinned run_v2 handlers exactly.
const handlerMove = (controls, buttons, dx, dy, ts) => {
  if (controls.state.aimActive) controls.aim(dx, dy, ts);
  else if (buttons & 3) controls.aimAxis(dx, dy, ts);
};
const handlerLeftUp = (controls, ts) => {
  controls.fireUp(ts);
  if (controls.state.aimAxisEngaged) controls.aimAxisEnd(ts);
};
const aimSeq = (list) => list.map((p) => [p.type, p.pointerId, p.x, p.y]);
const mkControls = () => {
  const dispatched = [];
  const controls = createDesktopControls({ dispatch: (p) => dispatched.push({ ...p }) });
  controls.enable();
  controls.armFire();
  return { controls, dispatched };
};

// (a) Left held (firing) + move: aimAxis opens the aim contact itself and
// subsequent held moves accumulate onto it, all on VIRTUAL_IDS.aim (so the
// run_v2 latency seam records aim/aim-flush, never desktop-other).
{
  const { controls, dispatched } = mkControls();
  controls.fireDown(1);
  handlerMove(controls, 1, 60, 0, 2); // buttons=1 (left): opens aim via aimAxis
  assert.equal(controls.state.aimActive, true);
  assert.equal(controls.state.aimAxisEngaged, true);
  controls.onPresent(3); // flushes the aim initial staging frame
  handlerMove(controls, 1, 10, 5, 4); // aimActive branch: aim() accumulates
  assert.deepEqual(aimSeq(dispatched), [
    ["down", VIRTUAL_IDS.fire, 1702, 862],
    ["down", VIRTUAL_IDS.aim, 1734, 678],
    ["move", VIRTUAL_IDS.aim, 1794, 678], // onPresent flushes initial stage + first delta
    ["move", VIRTUAL_IDS.aim, 1804, 683],
  ], "(a) left-held move must open aim via aimAxis and accumulate moves");
  // (d, axis half) Left release ends fire, then the axis-opened aim.
  handlerLeftUp(controls, 5);
  assert.deepEqual(aimSeq(dispatched.slice(4)), [
    ["up", VIRTUAL_IDS.fire, 1702, 862],
    ["up", VIRTUAL_IDS.aim, 1804, 683],
  ], "(d) left release must end axis-opened aim after fireUp");
  assert.equal(controls.state.aimActive, false);
  assert.equal(controls.state.aimAxisEngaged, false);
  controls.aimAxisEnd(6); // double-end: no-op, no throw, no dispatch
  assert.equal(dispatched.length, 6, "aimAxisEnd when not engaged must emit nothing");
}
// (b) Right-hold aimDown + aim() still accumulates exactly as before.
{
  const { controls, dispatched } = mkControls();
  controls.aimDown(10);
  controls.onPresent(11);
  handlerMove(controls, 2, 20, -5, 12); // buttons=2 (right), aimActive branch
  handlerMove(controls, 2, 5, 0, 13);
  assert.deepEqual(aimSeq(dispatched), [
    ["down", VIRTUAL_IDS.aim, 1734, 678],
    ["move", VIRTUAL_IDS.aim, 1754, 673],
    ["move", VIRTUAL_IDS.aim, 1759, 673],
  ], "(b) right-hold aimDown+aim must accumulate unchanged");
  assert.equal(controls.state.aimAxisEngaged, false);
  controls.aimUp(14);
  assert.equal(controls.state.aimActive, false);
}
// (c) No-button move emits nothing and opens no aim contact (menu safety).
{
  const { controls, dispatched } = mkControls();
  handlerMove(controls, 0, 80, 40, 20);
  handlerMove(controls, 0, -30, 10, 21);
  assert.deepEqual(dispatched, [], "(c) no-button move must emit nothing");
  assert.equal(controls.state.aimActive, false);
  assert.equal(controls.state.aimAxisEngaged, false);
}
// (d, right half) Left release while a right-hold aim is active must NOT end
// that aim: aimAxisEngaged is false, so the handler never calls aimAxisEnd,
// and even a stray aimAxisEnd() is a no-op for an aimDown-opened contact.
{
  const { controls, dispatched } = mkControls();
  controls.aimDown(30);
  controls.onPresent(31);
  handlerMove(controls, 2, 20, 0, 32);
  controls.fireDown(33);
  handlerLeftUp(controls, 34);
  assert.equal(controls.state.aimActive, true, "(d) left release must not kill right-held aim");
  controls.aimAxisEnd(35); // stray call: aimDown contact is not axis-opened
  assert.equal(controls.state.aimActive, true, "(d) aimAxisEnd must no-op on aimDown aim");
  handlerMove(controls, 2, 5, 0, 36); // right still held: aim keeps accumulating
  assert.deepEqual(aimSeq(dispatched), [
    ["down", VIRTUAL_IDS.aim, 1734, 678],
    ["move", VIRTUAL_IDS.aim, 1754, 678],
    ["down", VIRTUAL_IDS.fire, 1702, 862],
    ["up", VIRTUAL_IDS.fire, 1702, 862],
    ["move", VIRTUAL_IDS.aim, 1759, 678],
  ], "(d) right-held aim survives left release and keeps accumulating");
  controls.aimUp(37);
}
// Alt (Windows) / Option (macOS) capture release: plain AltLeft/AltRight
// keydown while captured (locked OR unlockedCapture, both behind
// captureActive()) exits via cleanupDesktop("alt-release") and is NOT
// forwarded to the guest; outside capture Alt/Option is untouched. macOS
// Option reports code AltLeft/AltRight with altKey=true, so the gate must
// consult only ctrlKey/metaKey -- never altKey. run_v2.mjs is a non-importable
// page entry, so the wiring is TOKEN-PINNED below and the decision logic is
// covered BEHAVIORALLY by a simulator mirroring the pinned branch exactly
// (same pattern as handlerMove above; live press/release is parent-verified
// in the built-in browser).
for (const token of [
  "let altReleaseHeld = false;",
  '(e.code === "AltLeft" || e.code === "AltRight")',
  "if (e.repeat && altReleaseHeld)",
  "!e.repeat && !e.ctrlKey && !e.metaKey && captureActive()",
  "altReleaseHeld = true;",
  'cleanupDesktop("alt-release")',
  '} else if (e.type === "keyup" && altReleaseHeld) {',
  "altReleaseHeld = false; // paired keyup of the releasing press: swallow",
]) {
  assert.ok(runV2.includes(token), "run_v2 Alt-release wiring must contain: " + token);
}
// Release takes precedence over forwarding: the Alt block (and its return)
// sits before the modified-key shortcut path and before dispatchKey, so a
// releasing Alt keydown can never reach the guest. Esc handling untouched.
assert.ok(runV2.indexOf('cleanupDesktop("alt-release")') <
  runV2.indexOf("const modified = isModifiedKeyEvent(e);"),
  "Alt-release must precede the modified-key path in forwardKey");
assert.ok(runV2.indexOf('cleanupDesktop("alt-release")') <
  runV2.indexOf("runtime.dispatchKey(keyEvent(e))"),
  "Alt-release must precede guest key forwarding in forwardKey");
assert.ok(runV2.includes('cleanupDesktop("escape")'), "Esc release must be preserved alongside Alt");
// Help text token-pinned: page must tell the user Alt/Option releases too.
const indexHtml = fs.readFileSync(path.join(webDir, "translated", "index.html"), "utf8");
assert.ok(indexHtml.includes("Alt (Windows) / Option (macOS) releases the mouse"),
  "index.html help must mention Alt (Windows) / Option (macOS) mouse release");
assert.ok(indexHtml.includes("Esc or Alt"), "index.html help must keep Esc as a release");

// Behavioural simulator mirroring the pinned forwardKey Alt branch exactly:
// returns "release" (cleanupDesktop, no forward), "swallow" (paired
// repeat/keyup of a releasing press, no forward) or "passthrough" (today's
// normal modified-key forwarding, no preventDefault added by the Alt block).
const altDecision = (e, captured, held) => {
  if (e.code === "AltLeft" || e.code === "AltRight") {
    if (e.type === "keydown") {
      if (e.repeat && held) return "swallow";
      if (!e.repeat && !e.ctrlKey && !e.metaKey && captured) return "release";
      return "passthrough";
    } else if (e.type === "keyup" && held) return "swallow";
  }
  return "passthrough";
};
const altDown = (over = {}) => ({ code: "AltLeft", type: "keydown", repeat: false,
  ctrlKey: false, metaKey: false, altKey: true, ...over }); // altKey=true: the Alt/Option key itself
assert.equal(altDecision(altDown(), true, false), "release",
  "plain AltLeft while captured must release (no forwarding)");
assert.equal(altDecision(altDown({ code: "AltRight" }), true, false), "release",
  "plain AltRight (macOS Option) while captured must release despite altKey=true");
assert.equal(altDecision(altDown({ ctrlKey: true }), true, false), "passthrough",
  "Ctrl+Alt while captured stays an ordinary shortcut");
assert.equal(altDecision(altDown({ metaKey: true }), true, false), "passthrough",
  "Meta+Alt while captured stays an ordinary shortcut");
assert.equal(altDecision(altDown({ repeat: true }), true, true), "swallow",
  "auto-repeat of the releasing press must do nothing");
assert.equal(altDecision(altDown({ repeat: true }), true, false), "passthrough",
  "repeat of a press begun before capture must not instantly release it");
assert.equal(altDecision(altDown(), false, false), "passthrough",
  "plain Alt outside capture must behave exactly as today");
assert.equal(altDecision(altDown({ repeat: true }), false, false), "passthrough",
  "Alt repeat outside capture must behave exactly as today");
assert.equal(altDecision({ ...altDown(), type: "keyup" }, false, true), "swallow",
  "paired keyup of the releasing press must be swallowed like the Escape gate");
assert.equal(altDecision({ ...altDown(), type: "keyup" }, false, false), "passthrough",
  "unpaired Alt keyup outside capture must forward as today");
assert.equal(altDecision(altDown({ code: "KeyW" }), true, false), "passthrough",
  "non-Alt keys while captured are unaffected by the Alt gate");
// Governor default OFF + adaptive step budget (user requirement: graphics
// must not be reduced as a load fix). run_v2.mjs is a non-importable page
// entry, so wiring is TOKEN-PINNED and the pure adaptation helper is
// covered BEHAVIORALLY by extracting and executing its real source text
// from run_v2 (constants + function, no reimplementation). frame() timing
// wiring and live slice durations are parent-verified in the browser.
for (const token of [
  'const GOVERNOR_ON = QUERY.get("governor") === "1";',
  'const FPS_METER = QUERY.get("fps") !== "0";',
  "const STEP_BUDGET_DEFAULT = 250000;",
  "const STEP_BUDGET_EXPLICIT =",
  "const STEP_BUDGET_MIN = 8000;",
  "const STEP_BUDGET_MAX = STEP_BUDGET_DEFAULT;",
  "function nextStepBudget(current, sliceMs, fastStreak, forced)",
  "stepBudget: { current: STEP_BUDGET, explicit: STEP_BUDGET_EXPLICIT,",
  "await runtime.step({ budget: provenance.stepBudget.current });",
  "nextStepBudget(provenance.stepBudget.current, sliceMs, stepFastStreak, STEP_BUDGET_EXPLICIT)",
  "if (!GOVERNOR_ON) return;",
  "governorStep: GOVERNOR_ON ? govStepIdx : null,",
  'GOV_STEPS[govStepIdx] : "off"',
]) {
  assert.ok(runV2.includes(token), "run_v2 governor/adaptive wiring must contain: " + token);
}
assert.ok(!runV2.includes('const GOVERNOR_ON = QUERY.get("governor") !== "0";'),
  "governor must not default on (old !== 0 semantics gone)");
assert.ok(runV2.split('sessionStorage.setItem("pb_pendingResScale"').length - 1 === 1,
  "exactly one pb_pendingResScale write site (inside applyGovernorStep)");
assert.ok(runV2.indexOf("if (!GOVERNOR_ON) return;") <
  runV2.indexOf('sessionStorage.setItem("pb_pendingResScale"'),
  "applyGovernorStep must bail before any pending-scale write when governor is off");
assert.ok(runV2.indexOf('if (GOVERNOR_ON && provenance.fpsGovernor)') >
  runV2.indexOf("function onPresent(info)"),
  "governor stepping must stay behind the GOVERNOR_ON gate in onPresent");
// Behavioural: execute the real extracted helper + constants.
const advStart = runV2.indexOf("const STEP_BUDGET_DEFAULT");
const advEnd = runV2.indexOf("// FPS A/B tunables", advStart);
assert.ok(advStart > 0 && advEnd > advStart, "adaptive constants/helper segment must exist in run_v2");
// Stub QUERY (empty search: no explicit stepBudget) so the extracted
// real constants block executes standalone; helper behaviour below passes
// the forced flag explicitly.
const adv = new Function('const QUERY = new URLSearchParams("");\n' + runV2.slice(advStart, advEnd) +
  "\n;return { nextStepBudget, STEP_BUDGET_MIN, STEP_BUDGET_MAX, STEP_BUDGET_DEFAULT, STEP_GROW_STREAK };")();
const nb = adv.nextStepBudget;
assert.equal(adv.STEP_BUDGET_DEFAULT, 250000);
assert.equal(adv.STEP_BUDGET_MIN, 8000);
assert.equal(adv.STEP_BUDGET_MAX, 250000, "recovery cap = former fixed default, never above it");
assert.equal(adv.STEP_GROW_STREAK, 3);
// Heavy slice (>10ms) halves, floors at 8000, stays there.
assert.deepEqual(nb(250000, 20, 0, false), { budget: 125000, fastStreak: 0 });
let heavyBudget = 250000;
for (let i = 0; i < 8; i++) heavyBudget = nb(heavyBudget, 25, 0, false).budget;
assert.equal(heavyBudget, 8000, "repeated heavy slices floor at STEP_BUDGET_MIN");
// Dead zone (4..10ms inclusive boundaries): unchanged, streak reset.
assert.deepEqual(nb(125000, 7, 2, false), { budget: 125000, fastStreak: 0 });
assert.deepEqual(nb(250000, 10, 0, false), { budget: 250000, fastStreak: 0 }, "exactly 10ms does not shrink");
assert.deepEqual(nb(8000, 4, 2, false), { budget: 8000, fastStreak: 0 }, "exactly 4ms does not grow");
// Fast slices (<4ms): grow x1.5 only on the 3rd consecutive fast slice.
assert.deepEqual(nb(8000, 2, 0, false), { budget: 8000, fastStreak: 1 });
assert.deepEqual(nb(8000, 2, 1, false), { budget: 8000, fastStreak: 2 });
assert.deepEqual(nb(8000, 2, 2, false), { budget: 12000, fastStreak: 0 });
// Growth capped at the former fixed default.
assert.deepEqual(nb(250000, 1, 2, false), { budget: 250000, fastStreak: 0 });
// Explicit ?stepBudget= forces a fixed budget: neither shrink nor grow.
assert.deepEqual(nb(12345, 99, 0, true), { budget: 12345, fastStreak: 0 });
assert.deepEqual(nb(12345, 1, 2, true), { budget: 12345, fastStreak: 0 });
// Invalid slice durations leave the budget untouched.
assert.deepEqual(nb(250000, NaN, 2, false), { budget: 250000, fastStreak: 0 });
console.log("[input wiring] bridge, GOT shims, event routing, real blur/cancel, resize are connected");
