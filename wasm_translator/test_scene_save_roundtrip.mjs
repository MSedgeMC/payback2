#!/usr/bin/env node
/** Durable Node regression gate for browser save write + reload round-trip.
 *
 * Exercises the real pinned scene.wasm + createSceneRuntime() + scene_libc
 * persistence backend:
 *   1. Clean boot -> runtime.saveState() (onSaveInstanceStateNative 0x31d0d8 ->
 *      APP_CMD_SAVE_STATE 0xc -> 0x1575b8 -> 0x210b58 -> 0x1da718 -> 0xef7ec)
 *      writes 26,744-byte Payback.ini and Backup.sav.
 *   2. Fresh runtime boot with the same persist store restores both files at
 *      boot (0x1eb340) and can saveState() again.
 *   3. Corrupt/short persisted bytes do not crash boot and are cleanly
 *      rewritten by saveState().
 *   4. saves: false opts out of persist loadAll/save completely.
 *   5. Exact 0x1eb2a4 checksum (GOAL §4 W1.1/§12 P6): every produced save has
 *      version 47 and LE32(save[4..8]) equal to the recovered checksum over
 *      the decrypted payload (key table at .so offset 0x73d98).
 *   6. Corruption/atomicity matrix (GOAL §12): truncated (100 B /
 *      26,743 B), missing, single-corrupt, both-corrupt, repeated-write
 *      (x3) and version-word-46 saves each boot fresh and rewrite valid
 *      v47 saves without a guest fault.
 *   7. Checksum enforcement is behavioural: the same mutated payload byte
 *      (playlist-index plaintext offset 0x40) with a stale header checksum
 *      logs "Invalid data checksum detected" and is rejected to clean
 *      defaults, while with a recomputed valid checksum it is accepted and
 *      preserved across boot() -> saveState().
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fetchAssetsFromManifest } from "./asset_vfs.mjs";
import { createSceneRuntime } from "./scene_runtime.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const TIMEOUT_MS = Number(process.env.PB_SCENE_BOOT_TIMEOUT_MS || 30000);
const EXPECTED_SAVE_BYTES = 26744;

if (!fs.existsSync(path.join(HERE, "symbol_map.json"))) {
  const gen = spawnSync("python3", ["make_symbol_map.py"], { cwd: HERE, encoding: "utf8" });
  if (gen.status !== 0) throw new Error(gen.stderr || gen.stdout || "make_symbol_map.py failed");
}
if (!fs.existsSync(path.join(HERE, "asset_manifest.json"))) {
  const gen = spawnSync("python3", ["assets_manifest.py"], { cwd: HERE, encoding: "utf8" });
  if (gen.status !== 0) throw new Error(gen.stderr || gen.stdout || "assets_manifest.py failed");
}

const symbolMap = JSON.parse(fs.readFileSync(path.join(HERE, "symbol_map.json"), "utf8"));
const aliasMap = JSON.parse(fs.readFileSync(path.join(HERE, "alias_map.json"), "utf8"));
const wasmBytes = fs.readFileSync(process.env.PB_SCENE_WASM || path.join(HERE, "scene.wasm"));
const elfBytes = fs.readFileSync(path.join(ROOT, "web/engine/libpayback2.so"));

// --- v47 save crypto (static recovery, GOAL §4 W1.1/§12 P6) -----------------
// Writer 0x1da718 / reader 0x1eb340 + helper 0x1eb2a4 in libpayback2.so:
// 26,744-byte save = 8-byte header + 0x6870-byte payload; LE32(save[0..4]) is
// the version (47); plaintext P[i] = save[8+i] ^ K[(0x2710+i) & 0x7fff] with
// K the 32 KiB table at file offset 0x73d98 (first PT_LOAD vaddr == offset);
// header checksum LE32(save[4..8]) =
//   (sum_i ((P[i] ^ K[i & 0x7fff]) << (8 * (i & 3)))) >>> 0.
const SAVE_VERSION = 47;
const SAVE_PAYLOAD_BYTES = 0x6870;
const SAVE_KEY_OFFSET = 0x73d98;
const SAVE_KEY = elfBytes.subarray(SAVE_KEY_OFFSET, SAVE_KEY_OFFSET + 0x8000);
// Low byte of the music playlist index (guest settings singleton via
// [0x38dad0]+0x1c0, docs/verification/P5_MUSIC_BRIDGE.md). Measured: writing
// 1/2 to that guest cell flips exactly this plaintext byte (0x40) on
// saveState(). Value 1 ("all device songs") is used below because a loaded
// 2 is normalised to 1 at load time; 1 must round-trip exactly.
const PLAYLIST_INDEX_PLAIN_OFFSET = 0x40;

function decryptSavePayload(save) {
  assert.equal(save.length, EXPECTED_SAVE_BYTES, "save byte length");
  const plain = new Uint8Array(SAVE_PAYLOAD_BYTES);
  for (let i = 0; i < SAVE_PAYLOAD_BYTES; i++) {
    plain[i] = save[8 + i] ^ SAVE_KEY[(0x2710 + i) & 0x7fff];
  }
  return plain;
}

function saveChecksum(plain) {
  let sum = 0;
  for (let i = 0; i < SAVE_PAYLOAD_BYTES; i++) {
    sum = (sum + (((plain[i] ^ SAVE_KEY[i & 0x7fff]) << (8 * (i & 3))) >>> 0)) >>> 0;
  }
  return sum >>> 0;
}

function assertValidSave(name, save) {
  const view = new DataView(save.buffer, save.byteOffset, save.byteLength);
  assert.equal(view.getUint32(0, true), SAVE_VERSION, name + ": version word");
  assert.equal(view.getUint32(4, true), saveChecksum(decryptSavePayload(save)),
    name + ": LE32 header checksum must match the 0x1eb2a4 formula");
}

function encryptSavePayload(template, plain, { recomputeChecksum = false } = {}) {
  const out = Uint8Array.from(template);
  for (let i = 0; i < SAVE_PAYLOAD_BYTES; i++) {
    out[8 + i] = plain[i] ^ SAVE_KEY[(0x2710 + i) & 0x7fff];
  }
  if (recomputeChecksum) {
    new DataView(out.buffer).setUint32(4, saveChecksum(plain), true);
  }
  return out;
}

const logTextOf = (l) => (typeof l === "string" ? l : String(l?.message || ""));
const assetManifest = JSON.parse(fs.readFileSync(path.join(HERE, "asset_manifest.json"), "utf8"));

const fetchImpl = async (url) => {
  const u = new URL(String(url), pathToFileURL(HERE + "/"));
  const p = u.protocol === "file:" ? fileURLToPath(u) : path.join(ROOT, u.pathname);
  return {
    ok: true,
    status: 200,
    text: () => Promise.resolve(fs.readFileSync(p, "utf8")),
    arrayBuffer: async () => {
      const bytes = fs.readFileSync(p);
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
  };
};

async function withDeadline(name, run) {
  let timer;
  try {
    return await Promise.race([
      run(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${name} timed out after ${TIMEOUT_MS} ms`)), TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function makePersistStore(seed = {}) {
  const files = new Map();
  for (const [k, v] of Object.entries(seed)) files.set(k, Uint8Array.from(v));
  const events = [];
  return {
    files,
    events,
    loadAll() {
      events.push({ op: "loadAll", keys: [...files.keys()] });
      return [...files.entries()].map(([k, v]) => [k, v.slice()]);
    },
    save(filePath, bytes) {
      const copy = Uint8Array.from(bytes);
      files.set(filePath, copy);
      events.push({ op: "save", path: filePath, bytes: copy.length });
    },
  };
}

function makeMockGl() {
  let nextObj = 1;
  const base = {
    canvas: { width: 1920, height: 1080 },
    drawingBufferWidth: 1920,
    drawingBufferHeight: 1080,
    getError: () => 0,
    checkFramebufferStatus: () => 0x8CD5,
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getShaderInfoLog: () => "",
    getProgramInfoLog: () => "",
    getString: () => "WebGL 2.0 Mock",
    getSupportedExtensions: () => [],
    getParameter: (p) => {
      if (p === 0x86A3) return []; // COMPRESSED_TEXTURE_FORMATS
      if (p === 0x86A2) return 0;  // NUM_COMPRESSED_TEXTURE_FORMATS
      if (p === 0x0D3A) return [4096, 4096]; // MAX_VIEWPORT_DIMS
      if (p === 0x0BA2 || p === 0x0C10) return [0, 0, 1920, 1080]; // VIEWPORT / SCISSOR_BOX
      if (p === 0x8869) return 16; // MAX_VERTEX_ATTRIBS
      if (p === 0x0D33) return 4096; // MAX_TEXTURE_SIZE
      if (p === 0x8872 || p === 0x8B4D) return 16; // MAX_TEXTURE_IMAGE_UNITS / COMBINED
      return 0;
    },
    getUniformLocation: () => ({ id: nextObj++ }),
    getAttribLocation: () => 0,
    createShader: () => ({ id: nextObj++ }),
    createProgram: () => ({ id: nextObj++ }),
    createBuffer: () => ({ id: nextObj++ }),
    createTexture: () => ({ id: nextObj++ }),
    createFramebuffer: () => ({ id: nextObj++ }),
    createRenderbuffer: () => ({ id: nextObj++ }),
    createVertexArray: () => ({ id: nextObj++ }),
    isContextLost: () => false,
  };
  return new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop === "string" && /^[A-Z0-9_]+$/.test(prop)) return 0;
      return () => 0;
    },
  });
}

async function bootRuntime(persist, extraOpts = {}) {
  const vfs = await fetchAssetsFromManifest(assetManifest, {
    fetchFn: fetchImpl,
    baseUrl: pathToFileURL(path.join(ROOT, "web/assets") + path.sep).href,
  });
  const runtime = await createSceneRuntime({
    wasmBytes,
    elfBytes,
    symbolMap,
    aliasMap,
    vfs,
    gl: makeMockGl(),
    onPresent: () => {},
    strict: true,
    fetchImpl,
    width: 1920,
    height: 1080,
    persist,
    ...(process.env.PB_ALLOW_INSTRUMENTED === "1" ? { allowInstrumented: true } : {}),
    ...extraOpts,
  });
  await withDeadline("boot", () => runtime.boot());
  await withDeadline("step", () => runtime.step());
  const stop = new AbortController();
  try {
    await withDeadline("menu-loop-ready", async () => {
      while (!stop.signal.aborted && !runtime.firstFailure() && runtime.stats.presents < 5) {
        await delay(20, undefined, { signal: stop.signal });
      }
    });
  } finally {
    stop.abort();
  }
  assert.equal(runtime.firstFailure(), null, "boot/step must have no failure");
  return runtime;
}

const checks = [];
function pass(name, detail = "") {
  checks.push(name);
  console.log(`PASS ${name}${detail ? ": " + detail : ""}`);
}

// 1. Clean boot + explicit saveState() write
const store = makePersistStore();
const rt1 = await bootRuntime(store);
try {
  const savesBefore = store.events.filter((e) => e.op === "save").length;
  const ret = await withDeadline("saveState-1", () => rt1.saveState());
  assert.equal(ret, 0n, "onSaveInstanceStateNative returns 0 in menu state");
  assert.equal(rt1.stats.saveStates, 1);
  assert.equal(rt1.firstFailure(), null);
  const savesAfter = store.events.filter((e) => e.op === "save");
  assert.ok(savesAfter.length > savesBefore, "saveState must invoke persist.save");
  for (const name of ["Payback.ini", "Backup.sav"]) {
    const buf = store.files.get(name);
    assert.ok(buf instanceof Uint8Array, `missing ${name}`);
    assert.equal(buf.length, EXPECTED_SAVE_BYTES, `${name} byte length`);
    assertValidSave(name, buf);
  }
  pass("clean boot + saveState writes 26744-byte Payback.ini and Backup.sav",
    `persist_saves=${savesAfter.length}`);
} finally {
  rt1.dispose();
}

// 2. Fresh runtime boot restores persisted saves and supports repeated saveState()
const rt2 = await bootRuntime(store);
try {
  const logText = (l) => (typeof l === "string" ? l : String(l?.message || ""));
  assert.ok(rt2.stats.logs.some((l) => logText(l).includes("persist restored Payback.ini (26744 bytes)")),
    "boot2 must restore Payback.ini");
  assert.ok(rt2.stats.logs.some((l) => logText(l).includes("persist restored Backup.sav (26744 bytes)")),
    "boot2 must restore Backup.sav");
  assert.ok(rt2.stats.logs.some((l) => logText(l).includes("fopen(") &&
    (logText(l).includes("Backup.sav") || logText(l).includes("Payback.ini")) &&
    logText(l).includes('"rb"')),
    "boot2 guest must open restored save file for reading");
  assert.ok(!rt2.stats.logs.some((l) => logText(l).includes("SETTINGS_ReadSaveBuffer")),
    "valid persisted save must deserialize without version error");
  const savesBefore = store.events.filter((e) => e.op === "save").length;
  await withDeadline("saveState-2", () => rt2.saveState());
  assert.equal(rt2.stats.saveStates, 1);
  assert.equal(rt2.firstFailure(), null);
  const savesAfter = store.events.filter((e) => e.op === "save").length;
  assert.ok(savesAfter > savesBefore, "second saveState must persist again");
  assert.equal(store.files.get("Payback.ini").length, EXPECTED_SAVE_BYTES);
  assert.equal(store.files.get("Backup.sav").length, EXPECTED_SAVE_BYTES);
  assertValidSave("Payback.ini (reload re-save)", store.files.get("Payback.ini"));
  assertValidSave("Backup.sav (reload re-save)", store.files.get("Backup.sav"));
  pass("reload restores persisted saves and repeated saveState succeeds",
    `persist_saves=${savesAfter}`);
} finally {
  rt2.dispose();
}

// 3. Corrupt/short persisted bytes do not crash boot and recover on saveState()
const corruptStore = makePersistStore({
  "Payback.ini": new Uint8Array(37).fill(0xa5),
  "Backup.sav": new Uint8Array(19).fill(0x5a),
});
const rtCorrupt = await bootRuntime(corruptStore);
try {
  await withDeadline("saveState-corrupt", () => rtCorrupt.saveState());
  assert.equal(rtCorrupt.firstFailure(), null);
  assert.equal(corruptStore.files.get("Payback.ini").length, EXPECTED_SAVE_BYTES);
  assert.equal(corruptStore.files.get("Backup.sav").length, EXPECTED_SAVE_BYTES);
  pass("corrupt persisted saves recover cleanly without guest fault");
} finally {
  rtCorrupt.dispose();
}

// 4. saves: false completely disables persist loadAll/save
const disabledStore = makePersistStore();
const rtDisabled = await bootRuntime(disabledStore, { saves: false });
try {
  await withDeadline("saveState-disabled", () => rtDisabled.saveState());
  assert.equal(disabledStore.events.length, 0, "saves:false must not touch persist");
  pass("saves:false opts out of persist loadAll and save");
} finally {
  rtDisabled.dispose();
}

// 5. Checksum enforcement: identical mutated payload, stale vs valid header.
// Payback.ini is deliberately absent in both boots so no legacy fallback can
// mask the outcome; only the header checksum differs between the variants.
const validSave = store.files.get("Backup.sav").slice();
assertValidSave("Backup.sav (mutation baseline)", validSave);
const mutatedPlain = decryptSavePayload(validSave);
assert.equal(mutatedPlain[PLAYLIST_INDEX_PLAIN_OFFSET], 0,
  "clean-boot playlist index plaintext byte is 0");
mutatedPlain[PLAYLIST_INDEX_PLAIN_OFFSET] = 1;
const staleSave = encryptSavePayload(validSave, mutatedPlain);
const fixedSave = encryptSavePayload(validSave, mutatedPlain, { recomputeChecksum: true });
assert.notEqual(new DataView(staleSave.buffer).getUint32(4, true), saveChecksum(mutatedPlain),
  "stale variant must carry a wrong header checksum");
assertValidSave("Backup.sav (recomputed-checksum variant)", fixedSave);

const badStore = makePersistStore({ "Backup.sav": staleSave });
const rtBad = await bootRuntime(badStore);
try {
  assert.ok(rtBad.stats.logs.some((l) =>
    logTextOf(l).includes("SETTINGS_ReadSaveBuffer:v47: Invalid data checksum detected")),
    "guest must log the v47 checksum rejection");
  await withDeadline("saveState-bad-checksum", () => rtBad.saveState());
  assert.equal(rtBad.firstFailure(), null);
  const out = badStore.files.get("Backup.sav");
  assertValidSave("Backup.sav (bad-checksum re-save)", out);
  assert.equal(decryptSavePayload(out)[PLAYLIST_INDEX_PLAIN_OFFSET], 0,
    "rejected mutated byte must revert to the clean default (0), not preserve 1");
  pass("bad-checksum Backup.sav rejected: log emitted, mutated byte reverts to clean default",
    "P[0x40] 1->0");
} finally {
  rtBad.dispose();
}

const goodStore = makePersistStore({ "Backup.sav": fixedSave });
const rtGood = await bootRuntime(goodStore);
try {
  assert.ok(!rtGood.stats.logs.some((l) => logTextOf(l).includes("Invalid data checksum")),
    "recomputed-checksum save must not log a checksum rejection");
  await withDeadline("saveState-good-checksum", () => rtGood.saveState());
  assert.equal(rtGood.firstFailure(), null);
  const out = goodStore.files.get("Backup.sav");
  assertValidSave("Backup.sav (good-checksum re-save)", out);
  assert.equal(decryptSavePayload(out)[PLAYLIST_INDEX_PLAIN_OFFSET], 1,
    "accepted mutated byte must be preserved across boot -> saveState");
  pass("recomputed-checksum Backup.sav accepted: mutated byte preserved",
    "P[0x40] 1->1");
} finally {
  rtGood.dispose();
}


// 6. Corruption / atomicity matrix (GOAL §12): truncated, missing, single-
//    corrupt, both-corrupt, repeated-write and old-version-word saves.
//    Each case boots a FRESH runtime against a controlled persist store.
//    Fixtures derive from §5: validSave = valid v47 P[0x40]=0 baseline,
//    fixedSave = same payload with P[0x40]=1 + recomputed checksum,
//    staleSave = P[0x40]=1 with the stale (pre-mutation) header checksum.
const matrixLogs = (rt) => rt.stats.logs.map(logTextOf).filter((l) =>
  l.includes("SETTINGS") || l.includes("Invalid data") ||
  (l.includes("fopen(") && (l.includes("Backup.sav") || l.includes("Payback.ini"))) ||
  l.includes("persist restored"));
async function bootAndResave(label, seed) {
  const s = makePersistStore(seed);
  const rt = await bootRuntime(s);
  try {
    const logs = matrixLogs(rt);
    const failure = rt.firstFailure();
    await withDeadline(label + " saveState", () => rt.saveState());
    assert.equal(rt.firstFailure(), null, label + ": no guest fault after saveState");
    return { store: s, logs, failureAtBoot: failure };
  } finally {
    rt.dispose();
  }
}
function rewrittenPlain(label, s) {
  for (const name of ["Payback.ini", "Backup.sav"]) {
    const buf = s.files.get(name);
    assert.ok(buf instanceof Uint8Array, label + ": rewritten " + name + " present");
    assert.equal(buf.length, EXPECTED_SAVE_BYTES, label + ": rewritten " + name + " exact size");
    assertValidSave(label + ": rewritten " + name, buf);
  }
  return decryptSavePayload(s.files.get("Backup.sav"));
}
// 6.1 Truncated Backup.sav only (100 B and 26,743 B), P[0x40]=1 payload cut.
for (const n of [100, EXPECTED_SAVE_BYTES - 1]) {
  const label = "truncated-" + n;
  const { store: s, logs, failureAtBoot } = await bootAndResave(label,
    { "Backup.sav": fixedSave.slice(0, n) });
  assert.equal(failureAtBoot, null, label + ": boot must not fault");
  assert.ok(logs.some((l) => l.includes("SETTINGS_ReadSaveBuffer:v47: Invalid data size detected")),
    label + ": guest must log the v47 size rejection");
  assert.ok(logs.some((l) => l.includes('fopen("/files/Payback.ini", "rb") -> NULL')),
    label + ": fallback Payback.ini is absent");
  const plain = rewrittenPlain(label, s);
  assert.equal(plain[PLAYLIST_INDEX_PLAIN_OFFSET], 0,
    label + ": truncated P[0x40]=1 payload must not be applied; clean default 0 restored");
  pass("matrix truncated Backup.sav " + n + "B: size rejection logged, defaults restored, valid rewrite",
    "P[0x40] 1->0");
}

// 6.2 Missing both saves (empty store): concise cross-check of §1.
{
  const { store: s, logs, failureAtBoot } = await bootAndResave("missing-both", {});
  assert.equal(failureAtBoot, null, "missing-both: boot must not fault");
  assert.ok(!logs.some((l) => l.includes("Invalid data")),
    "missing-both: absent saves must not log a rejection");
  assert.ok(logs.some((l) => l.includes('fopen("/files/Backup.sav", "rb") -> NULL')));
  assert.ok(logs.some((l) => l.includes('fopen("/files/Payback.ini", "rb") -> NULL')));
  const plain = rewrittenPlain("missing-both", s);
  assert.equal(plain[PLAYLIST_INDEX_PLAIN_OFFSET], 0,
    "missing-both: clean defaults expected");
  pass("matrix missing both saves: clean boot, valid v47 twins", "P[0x40]=0");
}

// 6.3 Corrupt Backup only (stale checksum, P[0x40]=1), valid Payback.ini
//     present. The ini carries the distinguishing P[0x40]=1 (fixedSave) so
//     its fallback value is separable from the clean default 0; the guest
//     logs the Backup checksum rejection before opening the ini, so a
//     rewritten 1 is attributable to the ini fallback, not the corrupt
//     primary (whose byte is never logged as accepted).
{
  const { store: s, logs, failureAtBoot } = await bootAndResave("corrupt-backup-only",
    { "Backup.sav": staleSave, "Payback.ini": fixedSave });
  assert.equal(failureAtBoot, null, "corrupt-backup-only: boot must not fault");
  const checksumAt = logs.findIndex((l) =>
    l.includes("SETTINGS_ReadSaveBuffer:v47: Invalid data checksum detected"));
  const iniOpenAt = logs.findIndex((l) => l.includes('fopen("/files/Payback.ini", "rb")'));
  assert.ok(checksumAt >= 0, "guest must log the v47 checksum rejection of Backup.sav");
  assert.ok(iniOpenAt > checksumAt,
    "guest must fall back to Payback.ini only after rejecting Backup.sav");
  const plain = rewrittenPlain("corrupt-backup-only", s);
  // Observed on this build: the rewritten byte is the ini fallback's
  // distinguishing 1, not the clean default 0. Attribution is chained:
  // §5 proves the identical stale Backup alone rewrites to 0, and here
  // the checksum rejection is logged BEFORE the ini is opened, so the
  // restored 1 can only have come from the Payback.ini fallback.
  assert.equal(plain[PLAYLIST_INDEX_PLAIN_OFFSET], 1,
    "corrupt-backup-only: corrupted Backup byte must not be applied; the valid Payback.ini fallback (P[0x40]=1) must be restored instead of the clean default 0");
  pass("matrix corrupt Backup + valid Payback.ini: checksum rejected, ini fallback applied",
    "P[0x40]=1 from ini (stale-alone control in §5 rewrites 0)");
}

// 6.4 Corrupt Payback.ini only (full-size garbage), valid Backup P[0x40]=1.
{
  const { store: s, logs, failureAtBoot } = await bootAndResave("corrupt-ini-only",
    { "Backup.sav": fixedSave, "Payback.ini": new Uint8Array(EXPECTED_SAVE_BYTES).fill(0xa5) });
  assert.equal(failureAtBoot, null, "corrupt-ini-only: boot must not fault");
  assert.ok(!logs.some((l) => l.includes("Invalid data")),
    "corrupt-ini-only: valid primary must not log a rejection");
  assert.ok(!logs.some((l) => l.includes('fopen("/files/Payback.ini", "rb")')),
    "corrupt-ini-only: guest must not consult Payback.ini when Backup.sav is valid");
  const plain = rewrittenPlain("corrupt-ini-only", s);
  assert.equal(plain[PLAYLIST_INDEX_PLAIN_OFFSET], 1,
    "corrupt-ini-only: valid Backup.sav P[0x40]=1 must win (primary wins)");
  pass("matrix corrupt Payback.ini + valid Backup: primary wins, ini never opened", "P[0x40]=1");
}

// 6.5 Both corrupt: stale-checksum Backup P[0x40]=1 + garbage Payback.ini.
{
  const { store: s, logs, failureAtBoot } = await bootAndResave("both-corrupt",
    { "Backup.sav": staleSave, "Payback.ini": new Uint8Array(EXPECTED_SAVE_BYTES).fill(0xa5) });
  assert.equal(failureAtBoot, null, "both-corrupt: boot must not fault");
  assert.ok(logs.some((l) => l.includes("SETTINGS_ReadSaveBuffer:v47: Invalid data checksum detected")),
    "both-corrupt: guest must log the v47 checksum rejection");
  assert.ok(logs.some((l) => l.includes('fopen("/files/Payback.ini", "rb")')),
    "both-corrupt: guest must attempt the Payback.ini fallback");
  const plain = rewrittenPlain("both-corrupt", s);
  assert.equal(plain[PLAYLIST_INDEX_PLAIN_OFFSET], 0,
    "both-corrupt: neither corrupt value may be applied; clean defaults expected");
  pass("matrix both corrupt: primary rejected, ini fallback fails, defaults restored", "P[0x40]=0");
}

// 6.6 Repeated writes x3 with a guest setting change between writes.
{
  const s = makePersistStore();
  const rt = await bootRuntime(s);
  try {
    const setPlaylistIndex = (v) => {
      const dv = new DataView(rt.memory.buffer);
      const settingsPtr = Number(dv.getBigUint64(0x38dad0, true));
      assert.ok(settingsPtr > 0, "settings singleton pointer must be installed");
      dv.setInt32(settingsPtr + 0x1c0, v, true);
    };
    const seq = [];
    for (const v of [0, 1, 0]) {
      setPlaylistIndex(v);
      const before = s.events.filter((e) => e.op === "save").length;
      await withDeadline("repeated-writes saveState", () => rt.saveState());
      assert.equal(rt.firstFailure(), null, "repeated-writes: no guest fault");
      const emitted = s.events.filter((e) => e.op === "save").slice(before);
      assert.ok(emitted.length > 0, "repeated-writes: each saveState persists");
      for (const e of emitted) assert.equal(e.bytes, EXPECTED_SAVE_BYTES,
        "repeated-writes: no torn/half-written save (exact 26744 every persist)");
      for (const name of ["Payback.ini", "Backup.sav"]) {
        assert.equal(s.files.get(name).length, EXPECTED_SAVE_BYTES, name + " exact size");
        assertValidSave(name + " (repeated write)", s.files.get(name));
      }
      seq.push(decryptSavePayload(s.files.get("Backup.sav"))[PLAYLIST_INDEX_PLAIN_OFFSET]);
    }
    assert.deepEqual(seq, [0, 1, 0],
      "repeated-writes: each saveState must persist the guest setting as last written");
    pass("matrix repeated writes x3: exact sizes + valid checksums, last write wins",
      "P[0x40] seq=" + JSON.stringify(seq));
  } finally {
    rt.dispose();
  }
}

// 6.7 Old-save version word 46 with otherwise valid-size payload P[0x40]=1.
{
  const v46 = Uint8Array.from(fixedSave);
  new DataView(v46.buffer).setUint32(0, 46, true);
  const { store: s, logs, failureAtBoot } = await bootAndResave("version-46",
    { "Backup.sav": v46 });
  assert.equal(failureAtBoot, null, "version-46: boot must not fault");
  assert.ok(logs.some((l) => l.includes("SETTINGS_ReadSaveBuffer:v46: Invalid data size detected")),
    "version-46: guest must reject the non-47 version word (surfaced as a size error)");
  const plain = rewrittenPlain("version-46", s);
  assert.equal(plain[PLAYLIST_INDEX_PLAIN_OFFSET], 0,
    "version-46: P[0x40]=1 payload must not be applied; clean default 0 restored");
  pass("matrix version-46 Backup.sav: rejected as size error, defaults restored, valid v47 rewrite",
    "P[0x40] 1->0");
}

console.log(`ALL SAVE ROUND-TRIP CHECKS PASSED (${checks.length}/${checks.length})`);
