/** test_opensl_audio.mjs — unit tests for OpenSL format/PCM capture, the ring
 *  buffer, the WebAudio sink's no-op mode, pump pacing and fault policy.
 *
 * No ELF, no WASM, no browser and no audio device: a fake Unicorn-like engine
 * backs a plain ArrayBuffer, and the guest sequence is the one recovered from
 * the real image (img+0xeb544..0xeb774):
 *
 *   slCreateEngine -> Realize -> GetInterface(ENGINE) -> CreateOutputMix
 *   -> Realize -> CreateAudioPlayer(SLDataSource{locator,format})
 *   -> Realize -> GetInterface(PLAY) -> GetInterface(BQ)
 *   -> BQ.RegisterCallback(cb=0xeb500, ctx=0) -> PLAY.SetPlayState(3)
 *   -> BQ.Enqueue(buf, 4096)                     (once, at boot)
 *
 * The real guest callback at img+0xeb500 mixes a block and tail-calls
 * Enqueue(cell, 0x3b2590, 0x1000); the fake callback below does exactly that
 * through the same vtable dispatch, so firing it is what the runtime's
 * pumpAudio() does.
 *
 *   node wasm_translator/test_opensl_audio.mjs
 */
import {
  installSceneOpenSL, SL_RESULT, SL_VTBL, SL_IID_GOT, SL_LOCATOR,
  SL_FALLBACK_FORMAT,
} from "./scene_opensl.mjs";
import {
  createAudioSink, PcmRing, AUDIO_STATE, WORKLET_SOURCE,
} from "./scene_audio.mjs";
import { audioPumpDue, nextAudioDue, audioFaultPolicy } from "./scene_runtime.mjs";

const U = (v) => BigInt.asUintN(64, BigInt(v || 0));
const H = (v) => "0x" + U(v).toString(16);
let pass = 0, fail = 0;
const check = (name, ok, detail = "") => {
  if (ok) pass++; else { fail++; process.exitCode = 1; }
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ": " + detail : ""}`);
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

// ---------------------------------------------------------------------------
// Fake guest engine (same shape the runtime hands to every shim)
// ---------------------------------------------------------------------------
function makeEnv(size = 0x00800000) {
  const buffer = new ArrayBuffer(size);
  const u8 = new Uint8Array(buffer);
  const dv = new DataView(buffer);
  const regs = Array.from({ length: 32 }, () => 0n);
  const e = {
    buffer, u8, dv,
    mem_read(addr, n) {
      addr = Number(addr); n = Number(n);
      if (!Number.isSafeInteger(addr) || addr < 0 || addr + n > size) return new Uint8Array(0);
      return u8.slice(addr, addr + n);
    },
    mem_write(addr, bytes) {
      const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      if (addr >= 0 && addr + b.length <= size) u8.set(b, addr);
    },
    reg_read_i64(r) { return regs[r] ?? 0n; },
    reg_write_i64(r, v) { regs[r] = BigInt.asIntN(64, BigInt(v)); },
  };
  let bump = 0x00100000;
  const alloc = (n) => {
    const p = bump;
    bump = (p + Math.max(16, (n + 15) & ~15)) & ~15;
    return p;
  };
  const put64 = (addr, v) => dv.setBigUint64(Number(addr), U(v), true);
  const put32 = (addr, v) => dv.setUint32(Number(addr), v >>> 0, true);
  const get64 = (addr) => Number(dv.getBigUint64(Number(addr), true));
  const get32 = (addr) => dv.getUint32(Number(addr), true);
  const registered = new Map();
  const byAddress = new Map();
  let nextTarget = 0x70000000;
  const register = (name, fn) => { registered.set(name, fn); return true; };
  const bindTarget = (name, fn) => {
    if (!byAddress.has(name)) {
      byAddress.set(name, { addr: nextTarget, fn });
      nextTarget += 8;
    }
    return byAddress.get(name).addr;
  };
  const PLT = new Map([[0x378910, "slCreateEngine"]]);
  // Extra host-callable guest addresses (0xeb500 = the engine's own callback).
  const guest = new Map();
  function hostCall(addr, ...args) {
    const a = Number(U(addr));
    for (let i = 0; i < 8; i++) regs[i] = U(args[i] ?? 0);
    if (guest.has(a)) return U(guest.get(a)(...args));
    const name = PLT.get(a) ||
      [...byAddress.values()].find((v) => v.addr === a)?.name;
    const fn = [...byAddress.values()].find((v) => v.addr === a)?.fn ||
      registered.get(name);
    if (!fn) throw new Error(`unbound host target ${H(a)} (${name || "?"})`);
    const result = U(fn(e));
    regs[0] = BigInt.asIntN(64, result);
    return result;
  }
  const call = (self, offset, ...args) =>
    hostCall(get64(get64(self) + offset), self, ...args);
  return { e, dv, put64, put32, get64, get32, alloc, register, bindTarget,
    hostCall, call, guest, registered, byAddress };
}

/** Build the engine's real SLDataLocator_AndroidSimpleBufferQueue + PCM format
 *  in guest memory and return the SLDataSource pointer. */
function makeDataSource(env, {
  locatorType = SL_LOCATOR.ANDROIDSIMPLEBUFFERQUEUE, numBuffers = 2,
  formatType = 2, channels = 2, milliHz = 44100000, bits = 16,
  container = 16, mask = 3, endian = 2,
} = {}) {
  const { alloc, put32 } = env;
  const locator = alloc(16);
  put32(locator, locatorType);
  put32(locator + 4, numBuffers);
  const format = alloc(32);
  put32(format, formatType);
  put32(format + 4, channels);
  put32(format + 8, milliHz);
  put32(format + 12, bits);
  put32(format + 16, container);
  put32(format + 20, mask);
  put32(format + 24, endian);
  const src = alloc(16);
  env.put64(src, locator);
  env.put64(src + 8, format);
  return src;
}

/** Install the shim and recreate the full guest OpenSL sequence.
 *  Returns everything a test needs. */
function bootOpenSL({ source, sourceOptions, onPcm, readGuest } = {}) {
  const env = makeEnv();
  const SRC = source === "null" ? 0
    : (source || makeDataSource(env, sourceOptions || {}));
  const freed = [];
  const events = [];
  const sl = installSceneOpenSL({
    engine: env.e,
    alloc: env.alloc,
    free: (a) => freed.push(Number(a)),
    register: env.register,
    bindTarget: env.bindTarget,
    onEvent: (v) => events.push(v),
    onPcm,
    readGuest,
    interfaceIds: {
      SL_IID_ENGINE: 0x00130000,
      SL_IID_PLAY: 0x00130010,
      SL_IID_ANDROIDSIMPLEBUFFERQUEUE: 0x00130020,
    },
  });
  // The engine's own guest callback (img+0xeb500): mix one 4096-byte block
  // into the static buffer, then tail-call Enqueue(cell, buffer, 4096).
  const BUF = 0x00400000;
  const SIZE = 4096;
  env.guest.set(0xeb500, () => {
    env.call(env.get64(BUF + 0x1000), SL_VTBL.BufferQueue.Enqueue, BUF, SIZE);
    return 0n;
  });
  // Boot sequence, argument for argument like img+0xeb544..0xeb744.
  const pEngineOut = 0x00200000, pMixOut = 0x00200010, pPlayerOut = 0x00200020;
  const pPlayOut = 0x00200030, pBqOut = 0x00200040;
  const pSinkLocator = 0x00200050, pSink = 0x00200060;
  env.put64(pSinkLocator, SL_LOCATOR.OUTPUTMIX);
  env.put32(pSinkLocator + 4, 0);
  env.put64(pSinkLocator + 8, 0);
  env.put64(pSink, pSinkLocator);
  env.put64(pSink + 8, 0);
  env.hostCall(0x378910, pEngineOut, 0, 0, 0, 0, 0);            // slCreateEngine
  const engine = env.get64(pEngineOut);
  env.call(engine, SL_VTBL.Object.Realize, 0);
  env.call(engine, SL_VTBL.Object.GetInterface, 0x00130000, pEngineOut + 8);
  const engineCell = env.get64(pEngineOut + 8);
  env.call(engineCell, SL_VTBL.Engine.CreateOutputMix, pMixOut, 0, 0, 0);
  env.call(env.get64(pMixOut), SL_VTBL.Object.Realize, 0);
  const playerOut = pPlayerOut;
  env.call(engineCell, SL_VTBL.Engine.CreateAudioPlayer,
    playerOut, SRC, pSink, 1, 0x00200100, 0x00200110);
  const player = env.get64(playerOut);
  env.call(player, SL_VTBL.Object.Realize, 0);
  env.call(player, SL_VTBL.Object.GetInterface, 0x00130010, pPlayOut);
  env.call(player, SL_VTBL.Object.GetInterface, 0x00130020, pBqOut);
  const playCell = env.get64(pPlayOut), bqCell = env.get64(pBqOut);
  env.call(bqCell, SL_VTBL.BufferQueue.RegisterCallback, 0xeb500, 0);
  env.call(playCell, SL_VTBL.Play.SetPlayState, 3);
  // Buffer-queue cell + buffer pointers live in the engine's static area.
  env.put64(BUF + 0x1000, bqCell);
  env.call(bqCell, SL_VTBL.BufferQueue.Enqueue, BUF, SIZE);                // boot enqueue
  return { env, sl, engine, player, playCell, bqCell, BUF, SIZE, freed, events, SRC };
}

const silence = (n) => new Uint8Array(n);
const ramp = (samples) => {
  const b = new Uint8Array(samples * 2);
  const dv = new DataView(b.buffer);
  for (let i = 0; i < samples; i++) dv.setInt16(i * 2, ((i % 400) - 200) * 101, true);
  return b;
};

// ---------------------------------------------------------------------------
// 1. Format capture from the engine's own SLDataSource
// ---------------------------------------------------------------------------
{
  const captured = [];
  const { sl, env, BUF, SIZE } = bootOpenSL({ onPcm: (bytes, fmt) => captured.push({ bytes, fmt }) });
  const q = sl.queueState();
  check("SLDataFormat_PCM parsed: 2 ch / 44 100 000 milliHz / 16 bits",
    q.format.numChannels === 2 && q.format.samplesPerSec === 44100 &&
    q.format.samplesPerSecMilliHz === 44100000 && q.format.bitsPerSample === 16,
    JSON.stringify(q.format));
  check("SLDataLocator_AndroidSimpleBufferQueue parsed: type 0x800007bd, numBuffers 2",
    q.format.locatorType === SL_LOCATOR.ANDROIDSIMPLEBUFFERQUEUE &&
    q.format.numBuffers === 2 &&
    q.format.formatType === 2 && q.format.containerSize === 16 &&
    q.format.channelMask === undefined && q.format.containerChannelMask === 3,
    JSON.stringify({ t: q.format.locatorType, n: q.format.numBuffers }));
  check("formatSource says 'parsed' and the queue identity is the real cell",
    q.formatSource === "parsed" && q.callback === U(0xeb500) &&
    q.callbackRegistered === true && q.cell === U(env.get64(BUF + 0x1000)),
    `cb=${H(q.callback)} registered=${q.callbackRegistered}`);
  check("buffer duration derives from size/format: 4096 B = 1024 frames = 23.22 ms",
    q.framesPerBuffer === 1024 && near(q.bufferDurationMs, 1024 / 44.1, 1e-6),
    `${q.framesPerBuffer} frames / ${q.bufferDurationMs.toFixed(3)} ms`);
  check("boot Enqueue captured one block through onPcm",
    captured.length === 1 && captured[0].bytes.length === SIZE &&
    captured[0].fmt.bitsPerSample === 16,
    `${captured.length} blocks, ${captured[0]?.bytes.length} bytes`);
  check("BQ RegisterCallback recorded cb/ctx and the player ignored them",
    env.get64(sl.queue.cell) !== 0 && q.context === U(0));
}

// ---- fallback when the data source is unparseable -------------------------
{
  const { sl } = bootOpenSL({ source: "null", onPcm: () => {} });
  const q = sl.queueState();
  check("NULL SLDataSource -> documented fallback (44100/16/stereo) and says so",
    q.formatSource.startsWith("fallback") &&
    q.format.samplesPerSec === SL_FALLBACK_FORMAT.samplesPerSec &&
    q.format.numChannels === SL_FALLBACK_FORMAT.numChannels &&
    q.format.bitsPerSample === SL_FALLBACK_FORMAT.bitsPerSample,
    q.formatSource);
  check("fallback still derives the real duration from the enqueued size",
    q.framesPerBuffer === 1024 && near(q.bufferDurationMs, 1024 / 44.1, 1e-6),
    `${q.bufferDurationMs.toFixed(3)} ms`);
}
{
  const { sl } = bootOpenSL({ sourceOptions: { channels: 0 } });
  check("implausible SLDataFormat_PCM (0 channels) is rejected, not believed",
    sl.queueState().formatSource.startsWith("fallback"),
    sl.queueState().formatSource);
}
{
  // mono / 48 kHz / 8-bit: duration must follow the *real* format
  const { sl, BUF, env } = bootOpenSL({
    sourceOptions: { channels: 1, milliHz: 48000000, bits: 8, container: 8, mask: 4 },
    onPcm: () => {},
  });
  env.call(env.get64(BUF + 0x1000), SL_VTBL.BufferQueue.Enqueue, BUF, 4096);
  const q = sl.queueState();
  check("mono/48 kHz/8-bit format parsed and paced from its own rate",
    q.format.numChannels === 1 && q.format.samplesPerSec === 48000 &&
    q.format.bitsPerSample === 8 && q.framesPerBuffer === 4096 &&
    near(q.bufferDurationMs, 4096 / 48, 1e-6),
    `${q.framesPerBuffer} frames / ${q.bufferDurationMs.toFixed(3)} ms`);
}

// ---------------------------------------------------------------------------
// 2. PCM copy + telemetry (bytes are read out of guest memory)
// ---------------------------------------------------------------------------
{
  const captured = [];
  const { env, sl, BUF, SIZE } = bootOpenSL({ onPcm: (b) => captured.push(new Uint8Array(b)) });
  const pcm = ramp(SIZE / 2);
  env.e.mem_write(BUF, pcm);
  env.call(env.get64(BUF + 0x1000), SL_VTBL.BufferQueue.Enqueue, BUF, SIZE);
  const copy = captured.at(-1);
  let identical = copy && copy.length === pcm.length;
  for (let i = 0; identical && i < pcm.length; i++) if (copy[i] !== pcm[i]) identical = false;
  check("Enqueue copies the guest block byte-for-byte into the sink", !!identical,
    `${copy?.length} bytes`);
  // Independent reference measurement of the same bytes.
  let nonzero = 0, sumSq = 0, n = 0;
  const dv = new DataView(pcm.buffer);
  for (let i = 0; i < pcm.length / 2; i++) {
    const v = dv.getInt16(i * 2, true) / 32768;
    if (v !== 0) nonzero++;
    sumSq += v * v;
    n++;
  }
  const refRms = Math.sqrt(sumSq / n), refRatio = nonzero / n;
  check("telemetry RMS / nonzero ratio match an independent measurement",
    near(sl.stats.pcmLastRms, refRms, 1e-12) &&
    near(sl.stats.pcmLastNonzeroRatio, refRatio, 1e-12) &&
    sl.stats.pcmSamples === 2 * n && sl.stats.pcmBytes === 4096 * 2,
    `rms=${sl.stats.pcmLastRms.toFixed(6)} ref=${refRms.toFixed(6)} ratio=${sl.stats.pcmLastNonzeroRatio.toFixed(3)}`);
  check("telemetry counts blocks, frames and keeps the buffer identity",
    sl.stats.pcmBlocks === 2 && sl.stats.pcmLastFrames === 1024 &&
    sl.queue.bufferPtr === BUF && sl.queue.bufferSize === SIZE,
    `blocks=${sl.stats.pcmBlocks} ptr=${H(sl.queue.bufferPtr)}`);
}
{
  const captured = [];
  const { env, sl, BUF, SIZE } = bootOpenSL({ onPcm: (b) => captured.push(b) });
  env.e.mem_write(BUF, silence(SIZE));
  env.call(env.get64(BUF + 0x1000), SL_VTBL.BufferQueue.Enqueue, BUF, SIZE);
  check("all-zero block reports rms 0 and nonzero ratio 0 (honest silence)",
    sl.stats.pcmLastRms === 0 && sl.stats.pcmLastNonzeroRatio === 0,
    `rms=${sl.stats.pcmLastRms}`);
}
{
  const captured = [];
  const { env, sl, BUF } = bootOpenSL({ onPcm: (b) => captured.push(b) });
  const before = captured.length;
  env.call(env.get64(BUF + 0x1000), SL_VTBL.BufferQueue.Enqueue, 0x7ffffff0, 4096); // outside memory
  check("unreadable buffer increments pcmReadFailures instead of throwing",
    sl.stats.pcmReadFailures === 1 && captured.length === before,
    `failures=${sl.stats.pcmReadFailures}`);
}

// ---------------------------------------------------------------------------
// 3. Ring buffer math
// ---------------------------------------------------------------------------
{
  const ring = new PcmRing({ channels: 2, capacityFrames: 1024 });
  const samples = new Int16Array([100, -100, 32767, -32768]);
  const frames = ring.write(new Uint8Array(samples.buffer));
  const out = ring.read(2);
  check("ring writes/reads interleaved stereo and converts to float32",
    frames === 2 && ring.availableFrames === 0 && out.length === 4 &&
    near(out[0], 100 / 32768, 1e-9) && near(out[1], -100 / 32768, 1e-9) &&
    near(out[2], 32767 / 32768, 1e-9) && near(out[3], -1, 1e-9),
    Array.from(out).join(","));
}
{
  const ring = new PcmRing({ channels: 1, capacityFrames: 100 });
  const rampFrames = (start, count) => {
    const b = new Uint8Array(count * 2);
    const dv = new DataView(b.buffer);
    for (let i = 0; i < count; i++) dv.setInt16(i * 2, start + i, true);
    return b;
  };
  ring.write(rampFrames(0, 150));
  const first = ring.read(1)[0] * 32768;
  check("ring overflow drops the oldest frames, keeps the newest",
    ring.availableFrames === 99,
    `available=${ring.availableFrames} dropped=${ring.droppedFrames}`);
  check("oldest surviving frame is frame 50 after a 150-frame overflow",
    Math.round(first) === 50 && ring.droppedFrames === 50,
    `first=${Math.round(first)} dropped=${ring.droppedFrames}`);
}
{
  const ring = new PcmRing({ channels: 1, capacityFrames: 16 });
  ring.write(new Uint8Array([255, 128, 0]), 8);
  const out = ring.read(3);
  check("8-bit PCM path converts unsigned bytes around 128",
    near(out[0], 127 / 128, 1e-9) && near(out[1], 0, 1e-12) && near(out[2], -1, 1e-9),
    Array.from(out).map((v) => v.toFixed(4)).join(","));
}

// ---------------------------------------------------------------------------
// 4. Sink is a construct-on-anywhere no-op without WebAudio
// ---------------------------------------------------------------------------
{
  const sink = createAudioSink({ sampleRate: 44100, channels: 2 });
  check("sink without AudioContext is inert but reports honestly",
    sink.state === AUDIO_STATE.UNAVAILABLE && sink.stats.reason === "no AudioContext in this realm",
    sink.state);
  const frames = sink.push(ramp(2048));
  const t = sink.telemetry();
  check("inert sink still records PCM in its ring (bytes/frames telemetry)",
    frames === 1024 && t.bytesFed === 4096 && t.framesFed === 1024 &&
    t.ringAvailableFrames === 1024 && t.state === AUDIO_STATE.UNAVAILABLE,
    `frames=${frames} bytes=${t.bytesFed}`);
  const ok = await sink.resume({ fromGesture: true });
  check("resume() on an inert sink resolves false and does not throw", ok === false);
  sink.close();
}
{
  const sink = createAudioSink({ enabled: false });
  const frames = sink.push(ramp(2048));
  check("?audio=0 style disabled sink is a hard no-op",
    sink.state === AUDIO_STATE.OFF && frames === 0 &&
    sink.telemetry().bytesFed === 0, sink.state);
}
{
  // ScriptProcessor fallback with a fake AudioContext: exercises the same
  // postChunk counter the AudioWorklet path uses (a transferred ArrayBuffer
  // is detached on the sender side, which used to zero that counter).
  class FakeCtx {
    constructor() {
      this.state = "running"; this.sampleRate = 44100; this.currentTime = 0;
      this.destination = {}; this.processors = [];
    }
    async resume() { this.state = "running"; }
    createScriptProcessor(quantum, inCh, outCh) {
      const proc = { quantum, inCh, outCh, connect() {}, disconnect() {},
        onaudioprocess: null };
      this.processors.push(proc);
      return proc;
    }
    close() { this.state = "closed"; }
  }
  const ctx = new FakeCtx();
  const sink = createAudioSink({ sampleRate: 44100, channels: 2,
    audioContextCtor: function () { return ctx; } });
  const resumed = await sink.resume({ fromGesture: true });
  const frames = sink.push(ramp(2048));
  const t = sink.telemetry();
  check("scriptprocessor fallback counts posted frames (transfer-safe counter)",
    resumed === true && frames === 1024 && t.worklet === "scriptprocessor" &&
    t.framesPosted === 1024 && t.bufferedFrames === 1024,
    `posted=${t.framesPosted} buffered=${t.bufferedFrames}`);
  sink.close();
  check("closed sink stops accepting new audio",
    sink.state === AUDIO_STATE.CLOSED && sink.push(ramp(2048)) === 0);
}

{
  // AudioContext interruption recovery (GOAL §10 L2): a running context is
  // interrupted by the OS/browser, PCM keeps arriving while it is down, and
  // the return to "running" must flush every stale backlog instead of
  // replaying it. Driven through the ScriptProcessor fallback so the exact
  // samples that would be heard are observable.
  class FakeCtx2 {
    constructor() {
      this.state = "suspended"; this.sampleRate = 44100; this.currentTime = 0;
      this.destination = {}; this.processors = []; this.onstatechange = null;
    }
    setState(s) { this.state = s; if (this.onstatechange) this.onstatechange(); }
    async resume() { this.setState("running"); }
    createScriptProcessor(quantum, inCh, outCh) {
      const proc = { quantum, inCh, outCh, connect() {}, disconnect() {},
        onaudioprocess: null };
      this.processors.push(proc);
      return proc;
    }
    close() { this.state = "closed"; }
  }
  const constPcm = (v, n = 1024) => {
    const b = new Uint8Array(n * 4); const dv = new DataView(b.buffer);
    for (let i = 0; i < n * 2; i++) dv.setInt16(i * 2, v, true);
    return b;
  };
  const driveScript = (proc, frames = 2048) => {
    const chans = [new Float32Array(frames), new Float32Array(frames)];
    proc.onaudioprocess({ outputBuffer: { numberOfChannels: 2, length: frames,
      getChannelData: (c) => chans[c] } });
    return chans;
  };
  const allZero = (ch) => ch.every((v) => v === 0);
  const ctx = new FakeCtx2();
  const sink = createAudioSink({ sampleRate: 44100, channels: 2,
    audioContextCtor: function () { return ctx; } });
  const resumed = await sink.resume({ fromGesture: true });
  const proc = ctx.processors[0];
  check("interruption fixture starts running via ScriptProcessor fallback",
    resumed === true && sink.state === AUDIO_STATE.RUNNING &&
    sink.telemetry().worklet === "scriptprocessor" && !!proc);
  sink.push(constPcm(1000)); // A: drained into the script fifo
  let t = sink.telemetry();
  check("pre-interruption PCM posts normally",
    t.framesPosted === 1024 && t.bufferedFrames === 1024, `posted=${t.framesPosted}`);
  ctx.setState("interrupted"); // OS interruption while RUNNING
  t = sink.telemetry();
  check("interruption leaves RUNNING, is counted and names the ctx state",
    sink.state === AUDIO_STATE.SUSPENDED && !sink.running &&
    t.state !== "running" && t.interruptions === 1 &&
    t.contextState === "interrupted" && t.lastStateChange === "interrupted",
    JSON.stringify({ state: t.state, interruptions: t.interruptions,
      contextState: t.contextState }));
  const pushedWhileDown = sink.push(constPcm(2000)); // B: producer never throws
  t = sink.telemetry();
  check("PCM pushed while interrupted is accepted into the ring, not posted",
    pushedWhileDown === 1024 && t.framesPosted === 1024 &&
    t.ringAvailableFrames === 1024 && t.bufferedFrames >= 0,
    `ring=${t.ringAvailableFrames} buffered=${t.bufferedFrames}`);
  ctx.setState("running"); // browser-driven return: statechange recovery
  t = sink.telemetry();
  check("return to running recovers once and clears the stale backlog",
    sink.state === AUDIO_STATE.RUNNING && t.recoveries === 1 &&
    t.interruptions === 1 && t.ringAvailableFrames === 0 && t.bufferedFrames === 0,
    JSON.stringify({ recoveries: t.recoveries, buffered: t.bufferedFrames }));
  check("stale pre-/during-interruption PCM is not played after recovery",
    allZero(driveScript(proc)[0]));
  sink.push(constPcm(3000)); // C: first fresh audio after recovery
  const fresh = driveScript(proc)[0];
  check("fresh PCM posts and plays correctly after recovery",
    near(fresh[0], 3000 / 32768, 1e-9) && near(fresh[1023], 3000 / 32768, 1e-9) &&
    sink.telemetry().framesPosted === 2048 && sink.bufferedFrames() >= 0,
    `first=${fresh[0]} posted=${sink.telemetry().framesPosted}`);
  // Second episode, this time driven back by resume() from a gesture
  // (a no-gesture call would now defer without calling ctx.resume()).
  ctx.setState("suspended");
  t = sink.telemetry();
  check("second interruption is counted separately",
    t.interruptions === 2 && sink.state === AUDIO_STATE.SUSPENDED);
  sink.push(constPcm(4000)); // D
  ctx.currentTime = 5; // wall clock jumps while suspended: pacing must stay sane
  const resumed2 = await sink.resume({ fromGesture: true });
  t = sink.telemetry();
  check("resume()-driven return recovers without double-flush artefacts",
    resumed2 === true && sink.state === AUDIO_STATE.RUNNING &&
    t.recoveries === 2 && t.ringAvailableFrames === 0 && t.bufferedFrames >= 0,
    JSON.stringify({ recoveries: t.recoveries, buffered: t.bufferedFrames }));
  check("PCM queued during the interruption is discarded by resume() recovery",
    allZero(driveScript(proc)[0]));
  sink.push(constPcm(5000)); // E
  const fresh2 = driveScript(proc)[0];
  t = sink.telemetry();
  check("audio dwells correctly again after resume() recovery",
    near(fresh2[0], 5000 / 32768, 1e-9) && t.framesPosted === 3072 &&
    t.bufferedFrames >= 0 && t.lastStateChange === "running",
    `posted=${t.framesPosted} buffered=${t.bufferedFrames}`);
  sink.close();
  check("interrupted-then-closed sink stays closed and inert",
    sink.state === AUDIO_STATE.CLOSED && sink.push(constPcm(6000)) === 0 &&
    sink.telemetry().interruptions === 2);
}
{
  // Chromium coalescing wedge, Wave-15 (live Chrome 158 evidence supersedes
  // the Wave-14 re-drive assumption): ctx.resume() with no activation
  // returns a promise pending forever, and later calls during activation
  // return that SAME pending promise (activation ignored).  A fresh
  // resume() with _activation === true at call time (and no pending
  // promise) transitions to running.  The sink must therefore NEVER call
  // ctx.resume() without a gesture.  FakeCtx4 emulates exactly that.
  class FakeCtx4 {
    constructor() {
      this.state = 'suspended'; this.sampleRate = 44100; this.currentTime = 0;
      this.destination = {}; this.processors = []; this.onstatechange = null;
      this._activation = false; this._pending = null; this.resumeCalls = 0;
    }
    setState(s) { this.state = s; if (this.onstatechange) this.onstatechange(); }
    resume() {
      this.resumeCalls++;
      if (this._pending) return this._pending; // coalesced: activation ignored
      if (this._activation) { this.setState('running'); return Promise.resolve(); }
      this._pending = new Promise(() => {});
      return this._pending;
    }
    createScriptProcessor(quantum, inCh, outCh) {
      const proc = { quantum, inCh, outCh, connect() {}, disconnect() {},
        onaudioprocess: null };
      this.processors.push(proc);
      return proc;
    }
    close() { this.state = 'closed'; }
  }
  const pcm4 = (v, n = 1024) => {
    const b = new Uint8Array(n * 4); const dv = new DataView(b.buffer);
    for (let i = 0; i < n * 2; i++) dv.setInt16(i * 2, v, true);
    return b;
  };
  const drive4 = (proc, frames = 2048) => {
    const chans = [new Float32Array(frames), new Float32Array(frames)];
    proc.onaudioprocess({ outputBuffer: { numberOfChannels: 2, length: frames,
      getChannelData: (c) => chans[c] } });
    return chans;
  };
  // Fixture self-check: a bare no-activation resume() parks, and a second
  // call made WITH activation still returns the same pending promise.
  {
    const bare = new FakeCtx4();
    const pa = bare.resume();
    bare._activation = true;
    const pb = bare.resume();
    let bareSettled = false;
    pa.then(() => { bareSettled = true; });
    await Promise.resolve(); await Promise.resolve();
    check('Chromium-fake coalescing: later activation call returns same pending promise',
      pa === pb && !bareSettled && bare.state === 'suspended' && bare.resumeCalls === 2);
  }
  let activation4 = false;
  let constructions4 = 0;
  let ctx4 = null;
  const sink4 = createAudioSink({ sampleRate: 44100, channels: 2,
    audioContextCtor: function () {
      constructions4++; ctx4 = new FakeCtx4(); ctx4._activation = activation4;
      return ctx4;
    } });
  // (c) Creation without a gesture: no context is created, false promptly.
  const r0 = await sink4.resume({ fromGesture: false });
  let t4 = sink4.telemetry();
  check('creation without gesture creates no context (idle, deferred, false)',
    r0 === false && constructions4 === 0 && ctx4 === null &&
    sink4.state === AUDIO_STATE.IDLE && t4.contextState === null &&
    t4.resumeDeferredNoGesture === 1 && t4.pendingGestureResume === true,
    'state=' + sink4.state + ' constructions=' + constructions4);
  // Creation from a gesture: existing flow, incl. driveContextResume.
  activation4 = true;
  const r1 = await sink4.resume({ fromGesture: true });
  t4 = sink4.telemetry();
  check('creation from gesture creates ctx and runs',
    r1 === true && constructions4 === 1 && !!ctx4 &&
    sink4.state === AUDIO_STATE.RUNNING && ctx4.state === 'running' &&
    ctx4.resumeCalls === 1 && t4.pendingGestureResume === false,
    'state=' + sink4.state + ' calls=' + (ctx4 && ctx4.resumeCalls));
  const proc4 = ctx4.processors[0];
  sink4.push(pcm4(1000)); // A: posted to the script fifo
  ctx4.setState('suspended'); // interruption while RUNNING
  sink4.push(pcm4(2000)); // B: stale PCM accumulated while down
  activation4 = false; ctx4._activation = false;
  const callsBefore4 = ctx4.resumeCalls;
  // (a) No-gesture resume after interruption: ctx.resume NOT called at all,
  // resolves false promptly (awaiting it here proves it is not pending),
  // sink stays suspended, nothing flushed, deferred counted per call.
  const rDef = await sink4.resume({ fromGesture: false });
  const rDef2 = await sink4.resume(); // default is also NOT from gesture
  t4 = sink4.telemetry();
  check('(a) interruption + no-gesture resume: ctx.resume not called, deferred, no flush',
    rDef === false && rDef2 === false && ctx4.resumeCalls === callsBefore4 &&
    sink4.state === AUDIO_STATE.SUSPENDED && ctx4.state === 'suspended' &&
    t4.interruptions === 1 && t4.recoveries === 0 &&
    t4.resumeDeferredNoGesture === 3 && t4.pendingGestureResume === true &&
    t4.ringAvailableFrames === 1024 && t4.framesPosted === 1024,
    'calls=' + ctx4.resumeCalls + ' deferred=' + t4.resumeDeferredNoGesture +
    ' ring=' + t4.ringAvailableFrames);
  // (b) The next gesture: exactly one ctx.resume(), recovery exactly once.
  ctx4._activation = true; activation4 = true;
  const r2 = await sink4.resume({ fromGesture: true });
  t4 = sink4.telemetry();
  check('(b) gesture resume after deferral recovers exactly once',
    r2 === true && ctx4.resumeCalls === callsBefore4 + 1 &&
    sink4.state === AUDIO_STATE.RUNNING && ctx4.state === 'running' &&
    t4.interruptions === 1 && t4.recoveries === 1 &&
    t4.pendingGestureResume === false &&
    t4.ringAvailableFrames === 0 && t4.bufferedFrames === 0,
    'calls=' + ctx4.resumeCalls + ' recoveries=' + t4.recoveries);
  check('stale PCM flushed on deferred recovery, nothing stale is played',
    drive4(proc4)[0].every((v) => v === 0));
  sink4.push(pcm4(3000)); // fresh PCM after recovery
  const fresh4 = drive4(proc4)[0];
  check('fresh PCM plays after deferred recovery',
    near(fresh4[0], 3000 / 32768, 1e-9) && near(fresh4[1023], 3000 / 32768, 1e-9) &&
    sink4.telemetry().framesPosted === 2048,
    'posted=' + sink4.telemetry().framesPosted);
  // (d) Already-running gesture resume stays a true no-op.
  sink4.push(pcm4(4000));
  const okAgain4 = await sink4.resume({ fromGesture: true });
  const played4 = drive4(proc4)[0];
  t4 = sink4.telemetry();
  check('(d) already-running gesture resume is a no-op (true, no ctx.resume, no flush)',
    okAgain4 === true && ctx4.resumeCalls === callsBefore4 + 1 &&
    t4.recoveries === 1 && near(played4[0], 4000 / 32768, 1e-9) &&
    t4.framesPosted === 3072,
    'calls=' + ctx4.resumeCalls + ' posted=' + t4.framesPosted);
  sink4.close();
}
{
  // Wedged-promise recovery (live Chromium evidence): the context DOES
  // transition to "running" on a gesture resume, but the coalesced
  // resume() promise never resolves and onstatechange for the running
  // transition does not fire.  driveContextResume must therefore race
  // ctx.resume() against polling ctx.state, bounded by a timeout.
  // FakeCtx5.resume() NEVER settles; _simulateBrowserResume() flips the
  // state with NO onstatechange and NO promise resolution, exactly the
  // observed browser behaviour.
  class FakeCtx5 {
    constructor() {
      this.state = "suspended"; this.sampleRate = 44100; this.currentTime = 0;
      this.destination = {}; this.processors = []; this.onstatechange = null;
      this.resumeCalls = 0;
    }
    setState(s) { this.state = s; if (this.onstatechange) this.onstatechange(); }
    resume() { this.resumeCalls++; return new Promise(() => {}); }
    _simulateBrowserResume() { this.state = "running"; }
    createScriptProcessor(quantum, inCh, outCh) {
      const proc = { quantum, inCh, outCh, connect() {}, disconnect() {},
        onaudioprocess: null };
      this.processors.push(proc);
      return proc;
    }
    close() { this.state = "closed"; }
  }
  const pcm5 = (v, n = 1024) => {
    const b = new Uint8Array(n * 4); const dv = new DataView(b.buffer);
    for (let i = 0; i < n * 2; i++) dv.setInt16(i * 2, v, true);
    return b;
  };
  const drive5 = (proc, frames = 2048) => {
    const chans = [new Float32Array(frames), new Float32Array(frames)];
    proc.onaudioprocess({ outputBuffer: { numberOfChannels: 2, length: frames,
      getChannelData: (c) => chans[c] } });
    return chans;
  };
  const sleep5 = (ms) => new Promise((r) => setTimeout(r, ms));
  // Fixture self-check: resume() parks forever, state flips silently.
  {
    const bare5 = new FakeCtx5();
    let settled5 = false;
    bare5.resume().then(() => { settled5 = true; }, () => { settled5 = true; });
    await sleep5(20);
    const parked5 = !settled5 && bare5.state === "suspended";
    bare5._simulateBrowserResume();
    await sleep5(20);
    check('wedged fake: resume() never settles, simulate flips state silently',
      parked5 && !settled5 && bare5.state === "running");
  }
  let ctx5 = null;
  const sink5 = createAudioSink({ sampleRate: 44100, channels: 2,
    resumePollMs: 10, resumeTimeoutMs: 150,
    audioContextCtor: function () { ctx5 = new FakeCtx5(); return ctx5; } });
  const waitResumeCalls5 = async (n) => {
    for (let i = 0; i < 500 && (!ctx5 || ctx5.resumeCalls < n); i++) await sleep5(1);
  };
  // Creation gesture: poll (not the wedged promise) drives RUNNING.
  const pStart5 = sink5.resume({ fromGesture: true });
  await waitResumeCalls5(1);
  ctx5._simulateBrowserResume();
  const rStart5 = await pStart5;
  let t5 = sink5.telemetry();
  check('creation recovers via ctx.state poll despite never-settling resume()',
    rStart5 === true && sink5.state === AUDIO_STATE.RUNNING &&
    ctx5.state === "running" && t5.recoveries === 0 &&
    t5.lastStateChange === "suspended" && t5.resumeTimeouts === 0 &&
    t5.resumePollMs === 10 && t5.resumeTimeoutMs === 150,
    JSON.stringify({ state: t5.state, last: t5.lastStateChange }));
  const proc5 = ctx5.processors[0];
  sink5.push(pcm5(1000)); // A: posted
  ctx5.setState("suspended"); // interruption while RUNNING (event fires)
  sink5.push(pcm5(2000)); // B: stale, ring only
  // Gesture recovery: simulate the silent browser transition ~poll later.
  const pRec5 = sink5.resume({ fromGesture: true });
  await waitResumeCalls5(2);
  const simAt5 = Date.now();
  ctx5._simulateBrowserResume(); // NO onstatechange, promise still wedged
  const rRec5 = await pRec5;
  const recElapsed5 = Date.now() - simAt5;
  t5 = sink5.telemetry();
  check('gesture resume recovers via poll within ~200ms (no event, wedged promise)',
    rRec5 === true && recElapsed5 <= 200 && sink5.state === AUDIO_STATE.RUNNING &&
    ctx5.state === "running" && t5.interruptions === 1 && t5.recoveries === 1 &&
    t5.pendingGestureResume === false && t5.ringAvailableFrames === 0 &&
    t5.framesPosted === 1024 && t5.lastStateChange === "suspended" &&
    t5.resumeTimeouts === 0,
    'elapsed=' + recElapsed5 + 'ms recoveries=' + t5.recoveries);
  check('stale PCM flushed by poll-driven recovery, nothing stale played',
    drive5(proc5)[0].every((v) => v === 0));
  sink5.push(pcm5(3000)); // C: fresh PCM after recovery
  const fresh5 = drive5(proc5)[0];
  check('fresh PCM plays and framesPosted advances after poll recovery',
    near(fresh5[0], 3000 / 32768, 1e-9) && near(fresh5[1023], 3000 / 32768, 1e-9) &&
    sink5.telemetry().framesPosted === 2048,
    'posted=' + sink5.telemetry().framesPosted);
  // Timeout path: ctx never transitions.  Bounded false + SUSPENDED +
  // pendingGestureResume; a later gesture re-drives successfully.
  ctx5.setState("suspended"); // second interruption
  sink5.push(pcm5(4000)); // D: stale, ring only
  const t0to5 = Date.now();
  const rTimeout5 = await sink5.resume({ fromGesture: true });
  const timeoutElapsed5 = Date.now() - t0to5;
  t5 = sink5.telemetry();
  check('resume timeout: bounded false, SUSPENDED, pendingGestureResume, no flush',
    rTimeout5 === false && timeoutElapsed5 >= 100 && timeoutElapsed5 < 2000 &&
    sink5.state === AUDIO_STATE.SUSPENDED && ctx5.state === "suspended" &&
    t5.pendingGestureResume === true && t5.interruptions === 2 &&
    t5.recoveries === 1 && t5.resumeTimeouts === 1 &&
    t5.ringAvailableFrames === 1024 && t5.framesPosted === 2048,
    'elapsed=' + timeoutElapsed5 + 'ms timeouts=' + t5.resumeTimeouts);
  const pAgain5 = sink5.resume({ fromGesture: true });
  await waitResumeCalls5(4);
  ctx5._simulateBrowserResume();
  const rAgain5 = await pAgain5;
  t5 = sink5.telemetry();
  check('later gesture re-drives after timeout and recovers exactly once more',
    rAgain5 === true && sink5.state === AUDIO_STATE.RUNNING &&
    t5.recoveries === 2 && t5.pendingGestureResume === false &&
    t5.ringAvailableFrames === 0 && t5.resumeTimeouts === 1,
    'recoveries=' + t5.recoveries);
  sink5.push(pcm5(5000)); // E: fresh PCM after re-drive
  const freshAgain5 = drive5(proc5)[0];
  check('fresh PCM plays after post-timeout re-drive recovery',
    near(freshAgain5[0], 5000 / 32768, 1e-9) &&
    sink5.telemetry().framesPosted === 3072,
    'posted=' + sink5.telemetry().framesPosted);
  sink5.close();
}
{
  // A ctx.resume() rejection must still win the race and land in FAILED
  // (the poll must not swallow it into a hang or a timeout).
  class FakeCtxReject {
    constructor() {
      this.state = "suspended"; this.sampleRate = 44100; this.currentTime = 0;
      this.destination = {}; this.processors = []; this.onstatechange = null;
    }
    resume() { return Promise.reject(new Error("resume denied")); }
    createScriptProcessor() {
      const proc = { connect() {}, disconnect() {}, onaudioprocess: null };
      this.processors.push(proc);
      return proc;
    }
    close() { this.state = "closed"; }
  }
  const ctxR = new FakeCtxReject();
  const sinkR = createAudioSink({ sampleRate: 44100, channels: 2,
    resumePollMs: 10, resumeTimeoutMs: 150,
    audioContextCtor: function () { return ctxR; } });
  const t0R = Date.now();
  const rR = await sinkR.resume({ fromGesture: true });
  const elapsedR = Date.now() - t0R;
  const tR = sinkR.telemetry();
  check('ctx.resume() rejection propagates through race to FAILED (no hang)',
    rR === false && elapsedR < 2000 && sinkR.state === AUDIO_STATE.FAILED &&
    /resume denied/.test(tR.error || "") && tR.resumeTimeouts === 0,
    'state=' + tR.state + ' error=' + tR.error);
  sinkR.close();
}
{
  // A context whose onstatechange is not assignable (frozen fake) must not
  // crash resume(): the handler install is best-effort by design.
  let fst = "running";
  const fctx = Object.freeze({
    sampleRate: 44100, currentTime: 0, destination: {},
    get state() { return fst; },
    async resume() { fst = "running"; },
    createScriptProcessor() { return { connect() {}, disconnect() {}, onaudioprocess: null }; },
    close() {},
  });
  const sink = createAudioSink({ sampleRate: 44100, channels: 2,
    audioContextCtor: function () { return fctx; } });
  const ok = await sink.resume({ fromGesture: true });
  check("frozen ctx (unassignable onstatechange) still resumes and accepts PCM",
    ok === true && sink.state === AUDIO_STATE.RUNNING && sink.push(ramp(2048)) === 1024,
    sink.state);
  sink.close();
}
{
  check("worklet source registers a processor and never touches the network",
    /registerProcessor\(\s*["']pb-audio-sink["']/.test(WORKLET_SOURCE) &&
    !/import\s|fetch\(|https?:/.test(WORKLET_SOURCE));
}
{
  // AudioWorklet addModule hang/rejection fallback (live bug in OpenCode's
  // built-in Chromium: addModule(blobUrl) never settles while
  // createScriptProcessor works).  A timeout or rejection must degrade to
  // ScriptProcessorNode instead of pinning resume() in STARTING / FAILED.
  const pcmConst = (v, n = 1024) => {
    const b = new Uint8Array(n * 4); const dv = new DataView(b.buffer);
    for (let i = 0; i < n * 2; i++) dv.setInt16(i * 2, v, true);
    return b;
  };
  const driveScript2 = (proc, frames = 2048) => {
    const chans = [new Float32Array(frames), new Float32Array(frames)];
    proc.onaudioprocess({ outputBuffer: { numberOfChannels: 2, length: frames,
      getChannelData: (c) => chans[c] } });
    return chans;
  };
  class FakeWorkletCtx {
    constructor(addModule) {
      this.state = "suspended"; this.sampleRate = 44100; this.currentTime = 0;
      this.destination = {}; this.processors = []; this.onstatechange = null;
      this.audioWorklet = { addModule };
    }
    setState(s) { this.state = s; if (this.onstatechange) this.onstatechange(); }
    async resume() { this.setState("running"); }
    createScriptProcessor(quantum, inCh, outCh) {
      const proc = { quantum, inCh, outCh, connect() {}, disconnect() {},
        onaudioprocess: null };
      this.processors.push(proc);
      return proc;
    }
    close() { this.state = "closed"; }
  }
  // (a) addModule never settles (exact OpenCode WebView hang reproduction).
  {
    const ctx = new FakeWorkletCtx(() => new Promise(() => {}));
    const sink = createAudioSink({ sampleRate: 44100, channels: 2,
      workletTimeoutMs: 25, audioContextCtor: function () { return ctx; } });
    const startedAt = Date.now();
    const resumed = await sink.resume({ fromGesture: true });
    const elapsed = Date.now() - startedAt;
    const proc = ctx.processors[0];
    let t = sink.telemetry();
    check("hanging addModule times out and falls back to scriptprocessor",
      resumed === true && elapsed < 2000 && sink.state === AUDIO_STATE.RUNNING &&
      t.worklet === "scriptprocessor" && !!proc &&
      /timed out/i.test(t.workletFallbackReason || ""),
      "elapsed=" + elapsed + "ms reason=" + t.workletFallbackReason);
    sink.push(pcmConst(1000));
    const played = driveScript2(proc)[0];
    t = sink.telemetry();
    check("fallback sink posts and plays PCM frames",
      near(played[0], 1000 / 32768, 1e-9) && t.framesPosted === 1024,
      "posted=" + t.framesPosted);
    // L2 interruption/recovery must survive the fallback path too.
    ctx.setState("interrupted");
    sink.push(pcmConst(2000)); // lands in the ring while down
    ctx.setState("running");
    t = sink.telemetry();
    check("fallback sink still recovers from interruption (L2)",
      sink.state === AUDIO_STATE.RUNNING && t.interruptions === 1 &&
      t.recoveries === 1 && t.ringAvailableFrames === 0 &&
      t.worklet === "scriptprocessor",
      JSON.stringify({ interruptions: t.interruptions, recoveries: t.recoveries }));
    check("stale PCM is not played after fallback recovery",
      driveScript2(proc)[0].every((v) => v === 0));
    sink.push(pcmConst(3000));
    const fresh = driveScript2(proc)[0];
    check("fresh PCM plays after fallback recovery",
      near(fresh[0], 3000 / 32768, 1e-9) &&
      sink.telemetry().framesPosted === 2048,
      "posted=" + sink.telemetry().framesPosted);
    sink.close();
  }
  // (b) addModule rejects immediately (strict CSP blocking blob:).
  {
    const ctx = new FakeWorkletCtx(() =>
      Promise.reject(new Error("CSP blocked blob: module")));
    const sink = createAudioSink({ sampleRate: 44100, channels: 2,
      audioContextCtor: function () { return ctx; } });
    const resumed = await sink.resume({ fromGesture: true });
    const proc = ctx.processors[0];
    const t = sink.telemetry();
    check("rejected addModule falls back to scriptprocessor, not FAILED",
      resumed === true && sink.state === AUDIO_STATE.RUNNING &&
      sink.state !== AUDIO_STATE.FAILED && t.worklet === "scriptprocessor" &&
      /CSP/.test(t.workletFallbackReason || "") && !!proc,
      "state=" + t.state + " reason=" + t.workletFallbackReason);
    sink.push(pcmConst(4000));
    check("CSP-fallback sink posts and plays PCM",
      near(driveScript2(proc)[0][0], 4000 / 32768, 1e-9) &&
      sink.telemetry().framesPosted === 1024);
    sink.close();
  }
  // (c) addModule resolves and AudioWorkletNode exists: worklet path stands.
  {
    const prevAWN = globalThis.AudioWorkletNode;
    const posted = [];
    globalThis.AudioWorkletNode = class FakeWorkletNode {
      constructor(c, name, opts) {
        this.ctxArg = c; this.name = name; this.opts = opts;
        this.port = { onmessage: null,
          postMessage: (m) => posted.push(m) };
      }
      connect() {}
      disconnect() {}
    };
    try {
      const ctx = new FakeWorkletCtx(async () => {});
      const sink = createAudioSink({ sampleRate: 44100, channels: 2,
        audioContextCtor: function () { return ctx; } });
      const resumed = await sink.resume({ fromGesture: true });
      let t = sink.telemetry();
      check("resolving addModule still uses audioworklet (no fallback)",
        resumed === true && sink.state === AUDIO_STATE.RUNNING &&
        t.worklet === "audioworklet" && t.workletFallbackReason === null &&
        ctx.processors.length === 0 &&
        sink.stats.workletFallbackReason === null,
        "worklet=" + t.worklet + " reason=" + t.workletFallbackReason);
      sink.push(pcmConst(7000));
      t = sink.telemetry();
      const pcmMsgs = posted.filter((m) => m.type === "pcm");
      check("worklet sink posts PCM through the worklet port",
        pcmMsgs.length === 1 && pcmMsgs[0].data.length === 2048 &&
        t.framesPosted === 1024,
        "pcmMsgs=" + pcmMsgs.length + " allMsgs=" + posted.length);
      sink.close();
    } finally {
      if (prevAWN === undefined) delete globalThis.AudioWorkletNode;
      else globalThis.AudioWorkletNode = prevAWN;
    }
  }
}

// ---------------------------------------------------------------------------
// 5. Callback cadence (the real pacing helpers the pump uses)
// ---------------------------------------------------------------------------
{
  const durMs = 4096 / 4 / 44.1;               // 23.22 ms per 4096-byte block
  let now = 0, nextDue = 0, pumps = 0, minGap = Infinity, last = -Infinity;
  const frameMs = 1000 / 55;                   // ~55 fps rAF loop
  for (let t = 0; t < 1000; t += frameMs) {
    now = t;
    if (!audioPumpDue({ now, nextDue, durationMs: durMs })) continue;
    nextDue = nextAudioDue({ now, nextDue, durationMs: durMs });
    pumps++;
    if (last >= 0) minGap = Math.min(minGap, now - last);
    last = now;
  }
  check("wall-clock pacing yields ~43 callbacks per second at 23.22 ms/buffer",
    pumps >= 41 && pumps <= 44, `${pumps} pumps in 1000 simulated ms`);
  check("no two callbacks are closer than half a buffer (never a burst)",
    minGap >= durMs * 0.5 - 0.5, `min gap ${minGap.toFixed(2)} ms`);
  check("a long stall does not trigger catch-up burst",
    nextAudioDue({ now: 5000, nextDue: 100, durationMs: durMs }) >= 5000 + durMs * 0.5);
}
{
  const due = (bufferedFrames) => audioPumpDue({ sinkRunning: true, bufferedFrames,
    targetFrames: 2 * 1024, now: 1e9, nextDue: 1e9, durationMs: 23.22 });
  check("a running sink is fed by playback depth, not by wall clock",
    due(0) === true && due(2047) === true && due(2048) === false, "target 2048 frames");
}

// ---------------------------------------------------------------------------
// 6. Fault auto-disable policy
// ---------------------------------------------------------------------------
{
  const trap = new WebAssembly.RuntimeError("unreachable executed");
  const p1 = audioFaultPolicy(trap, 1);
  check("a guest trap disables the pump on the first occurrence",
    p1.disable === true && p1.fault === true, p1.reason);
  const p2 = audioFaultPolicy({ message: "oob", trap_pc: 0xeb510n }, 1);
  check("an error carrying trap_pc counts as a guest fault", p2.disable === true);
  const p3 = audioFaultPolicy(new Error("callback timed out"), 1);
  const p4 = audioFaultPolicy(new Error("callback timed out"), 2);
  const p5 = audioFaultPolicy(new Error("callback timed out"), 3);
  check("ordinary errors need 3 consecutive failures before disabling",
    !p3.disable && !p4.disable && p5.disable, JSON.stringify([p3, p4, p5]));
  const p6 = audioFaultPolicy(new Error("guest callback 0xeb500 (f_eb500) is not exported"), 1);
  check("a missing translated callback disables immediately (never a silent no-op)",
    p6.disable === true && p6.fault === true);
}

// ---------------------------------------------------------------------------
// 7. End-to-end: firing the guest callback grows enqueues and produces PCM
// ---------------------------------------------------------------------------
{
  const captured = [];
  const { env, sl, BUF, SIZE, bqCell } = bootOpenSL({
    onPcm: (b) => captured.push(new Uint8Array(b)),
  });
  const pcm = ramp(SIZE / 2);
  env.e.mem_write(BUF, pcm);
  const before = sl.stats.enqueues;
  // What runtime.pumpAudio() does: call the registered guest callback address.
  for (let i = 0; i < 5; i++) env.hostCall(Number(sl.queueState().callback), U(bqCell), U(0));
  check("five pumped callbacks produce five fresh Enqueues (queue keeps refilling)",
    sl.stats.enqueues === before + 5,
    `${before} -> ${sl.stats.enqueues}`);
  check("every pumped block reached the sink with real PCM",
    captured.length >= 6 && sl.stats.pcmBytes === captured.length * SIZE &&
    sl.stats.pcmLastRms > 0.01,
    `${captured.length} blocks, rms=${sl.stats.pcmLastRms.toFixed(4)}`);
  sl.noteCallbackFired();
  check("noteCallbackFired() is the only callback counter (model stays passive)",
    sl.stats.callbacksFired === 1);
  check("queueState() exposes everything the pump needs",
    ["callback", "context", "cell", "bufferDurationMs", "framesPerBuffer", "format"]
      .every((k) => k in sl.queueState()));
}

console.log(`\n${pass} PASS, ${fail} FAIL — scene_opensl/scene_audio audio capture`);
