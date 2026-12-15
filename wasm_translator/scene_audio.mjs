/** scene_audio.mjs — WebAudio sink for the static Payback 2 port.
 *
 * The engine mixes OpenSL ES PCM blocks in guest memory and hands them to
 * `SLAndroidSimpleBufferQueueItf.Enqueue`.  scene_opensl.mjs copies those bytes
 * and forwards them here through `onPcm`; this module is the only place that
 * talks to WebAudio.
 *
 * Design constraints (all deliberate):
 *  - No external file and no network: the AudioWorklet processor source is
 *    registered from a Blob URL created at runtime.
 *  - No-op construction when `AudioContext` / `AudioWorklet` are absent, so the
 *    strict Node validator and unit tests can install the same object model.
 *  - Nothing starts before a user gesture: `resume()` is the only entry point
 *    that creates an AudioContext, and the page calls it from the first
 *    `pointerdown` / `keydown`.
 *  - Bytes always land in a real ring buffer first (so the ring is the single
 *    producer/consumer boundary and PCM is never silently discarded), and are
 *    drained into the worklet only while the context is running.
 *
 * Telemetry is deliberately plain JSON (state, frames, underruns, dropped
 * frames) so a probe can read it without touching BigInts or AudioNodes.
 *
 * Browser-safe: no node: imports and no filesystem access.
 */

/** Sink lifecycle states (also reported verbatim in telemetry). */
export const AUDIO_STATE = Object.freeze({
  OFF: "off",                 // disabled by ?audio=0 or opts.enabled === false
  UNAVAILABLE: "unavailable", // no AudioContext/AudioWorklet in this realm (Node)
  IDLE: "idle",               // sink built, no AudioContext yet (needs a gesture)
  STARTING: "starting",       // resume() in flight
  SUSPENDED: "suspended",     // AudioContext exists but is suspended
  RUNNING: "running",         // AudioContext running and draining the ring
  FAILED: "failed",           // construction/addModule failed; ring still records
  CLOSED: "closed",
});

/** AudioWorklet processor.  Kept as a string: no external module file, and the
 *  Blob URL has the page origin so `audioWorklet.addModule` accepts it. */
export const WORKLET_SOURCE = `
class PBSinkProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.channels = o.channels || 2;
    this.maxChunks = o.maxChunks || 4;
    this.queue = [];
    this.offset = 0;
    this.underruns = 0;
    this.droppedFrames = 0;
    this.framesOut = 0;
    this.reportEvery = (o.reportEvery || 16384) | 0;
    this.nextReport = this.reportEvery;
    this.port.onmessage = (event) => {
      const msg = event.data || {};
      if (msg.type === "pcm" && msg.data) {
        this.queue.push(msg.data);
        while (this.queue.length > this.maxChunks) {
          const gone = this.queue.shift();
          this.droppedFrames += (gone.length / this.channels) | 0;
        }
      } else if (msg.type === "flush") {
        this.queue.length = 0;
        this.offset = 0;
      }
    };
  }
  process(inputs, outputs) {
    const out = outputs[0] || [];
    const frames = out[0] ? out[0].length : 0;
    const ch = this.channels;
    for (let c = 0; c < out.length; c++) out[c].fill(0);
    let done = 0;
    while (done < frames && this.queue.length) {
      const chunk = this.queue[0];
      const left = (chunk.length - this.offset) / ch;
      const n = Math.min(frames - done, left);
      for (let c = 0; c < ch; c++) {
        const dst = out[c];
        if (!dst) continue;
        for (let i = 0; i < n; i++) dst[done + i] += chunk[this.offset + i * ch + c];
      }
      this.offset += n * ch;
      done += n;
      if (this.offset >= chunk.length) { this.queue.shift(); this.offset = 0; }
    }
    if (done < frames) this.underruns++;
    this.framesOut += frames;
    if (this.framesOut >= this.nextReport) {
      this.nextReport += this.reportEvery;
      this.port.postMessage({ type: "stats", underruns: this.underruns,
        queuedChunks: this.queue.length, framesOut: this.framesOut,
        droppedFrames: this.droppedFrames });
    }
    return true;
  }
}
registerProcessor("pb-audio-sink", PBSinkProcessor);
`;

/** Interleaved float32 ring buffer.  Producers write interleaved PCM; the
 *  consumer drains whole frames.  Oldest frames are dropped on overflow (a
 *  live sink must never block or grow without bound), and that is counted. */
export class PcmRing {
  constructor({ channels = 2, capacityFrames = 8192 } = {}) {
    this.channels = Math.max(1, channels | 0);
    this.capacityFrames = Math.max(1, capacityFrames | 0);
    this.data = new Float32Array(this.capacityFrames * this.channels);
    this.writeFrame = 0;  // absolute frame counter (monotonic)
    this.readFrame = 0;
    this.droppedFrames = 0;
  }
  get availableFrames() { return this.writeFrame - this.readFrame; }
  clear() { this.readFrame = this.writeFrame; }

  /** Convert interleaved PCM bytes into floats and append them.
   *  @param {Uint8Array|Int16Array} pcm
   *  @param {number} bitsPerSample 8 or 16 (OpenSL SLDataFormat_PCM)
   *  @returns {number} frames appended (0 when the input holds none) */
  write(pcm, bitsPerSample = 16) {
    if (!pcm || !pcm.length) return 0;
    const ch = this.channels;
    let samples;
    let src;
    if (bitsPerSample === 8) {
      src = pcm instanceof Uint8Array ? pcm : new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
      samples = null;
    } else {
      let bytes;
      if (pcm instanceof Uint8Array) bytes = pcm;
      else if (pcm instanceof ArrayBuffer) bytes = new Uint8Array(pcm);
      else bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
      const count = Math.floor(bytes.length / 2);
      let view;
      if (bytes.byteOffset % 2 === 0) {
        view = new Int16Array(bytes.buffer, bytes.byteOffset, count);
      } else {
        view = new Int16Array(count);
        const dv = new DataView(bytes.buffer, bytes.byteOffset, count * 2);
        for (let i = 0; i < count; i++) view[i] = dv.getInt16(i * 2, true);
      }
      samples = view;
    }
    const sampleCount = samples ? samples.length : src.length;
    const frames = Math.floor(sampleCount / ch);
    if (!frames) return 0;
    // Drop oldest frames first so the newest audio always survives.
    const overflow = Math.max(0, (this.availableFrames + frames) - this.capacityFrames);
    if (overflow) {
      this.readFrame += overflow;
      this.droppedFrames += overflow;
    }
    let w = (this.writeFrame % this.capacityFrames) * ch;
    for (let f = 0; f < frames; f++) {
      for (let c = 0; c < ch; c++) {
        const i = f * ch + c;
        const v = samples ? samples[i] / 32768 : (src[i] - 128) / 128;
        this.data[w] = v;
        w++;
        if (w >= this.data.length) w = 0;
      }
    }
    this.writeFrame += frames;
    return frames;
  }

  /** Copy out up to `frames` frames of interleaved float32.  The returned
   *  array owns its memory so it can be transferred to an AudioWorklet. */
  read(frames) {
    const want = Math.min(Math.max(0, frames | 0), this.availableFrames);
    const ch = this.channels;
    const out = new Float32Array(want * ch);
    let r = (this.readFrame % this.capacityFrames) * ch;
    for (let i = 0; i < out.length; i++) {
      out[i] = this.data[r];
      r++;
      if (r >= this.data.length) r = 0;
    }
    this.readFrame += want;
    return out;
  }
}

const nowMs = (clock) => (typeof clock === "function"
  ? Number(clock())
  : (typeof performance !== "undefined" && performance.now
    ? performance.now() : Date.now()));

/**
 * Build a WebAudio sink.
 *
 * @param {object} [opts]
 * @param {boolean} [opts.enabled=true] false -> permanent no-op (state "off")
 * @param {number} [opts.sampleRate=44100] from the recovered SLDataFormat_PCM
 * @param {number} [opts.channels=2]
 * @param {number} [opts.bitsPerSample=16]
 * @param {number} [opts.ringMs=600] main-thread ring length
 * @param {Function} [opts.clock] monotonic ms clock (tests)
 * @param {object} [opts.audioContextCtor] injected ctor (tests)
 * @param {number} [opts.workletTimeoutMs=800] max wait for
 *   AudioWorklet addModule before falling back to ScriptProcessorNode
 *   (<= 0 disables the worklet path entirely)
 * @param {number} [opts.resumePollMs=50] poll interval for ctx.state while
 *   a ctx.resume() attempt is in flight (see driveContextResume)
 * @param {number} [opts.resumeTimeoutMs=5000] bound on that wait
 */
export function createAudioSink({
  enabled = true, sampleRate = 44100, channels = 2, bitsPerSample = 16,
  ringMs = 600, clock, audioContextCtor, workletSource, workletTimeoutMs = 800,
  resumePollMs = 50, resumeTimeoutMs = 5000,
} = {}) {
  // Normalized once so a bad/zero injected value can never spin or hang.
  const pollMs = (Number.isFinite(resumePollMs) && resumePollMs > 0) ? resumePollMs : 50;
  const resumeBoundMs = (Number.isFinite(resumeTimeoutMs) && resumeTimeoutMs > 0)
    ? resumeTimeoutMs : 5000;
  const AC = audioContextCtor ||
    (typeof AudioContext === "function" ? AudioContext
      : (typeof webkitAudioContext === "function" ? webkitAudioContext : null));
  const ring = new PcmRing({ channels, capacityFrames: Math.max(1024,
    Math.round((sampleRate || 44100) * ringMs / 1000)) });
  const state0 = !enabled ? AUDIO_STATE.OFF
    : (!AC || typeof AC !== "function" ? AUDIO_STATE.UNAVAILABLE : AUDIO_STATE.IDLE);
  const stats = {
    state: state0,
    reason: !enabled ? "disabled by caller" :
      (!AC ? "no AudioContext in this realm" : null),
    sampleRate, channels, bitsPerSample,
    bytesFed: 0, framesFed: 0, framesPosted: 0, framesConsumed: 0,
    droppedFrames: 0, underruns: 0, workletDroppedFrames: 0,
    workletQueuedChunks: 0, worklet: "none", workletFallbackReason: null,
    error: null,
    resumeCalls: 0, resumeOk: 0,
    resumeDeferredNoGesture: 0, pendingGestureResume: false, resumeTimeouts: 0,
    interruptions: 0, recoveries: 0, lastStateChange: null,
  };
  let ctx = null, node = null, scriptNode = null;
  let resumePromise = null;
  let framesAtStart = 0, startTime = 0;
  let interrupted = false;   // a running context left "running" (OS interruption)
  let flushGeneration = 0;   // bumped by every stale-audio flush (see below)
  const fifo = []; // ScriptProcessor fallback queue (interleaved float32)

  // flushStaleAudio() is the SINGLE owner of the stale-audio flush (ring +
  // fifo + worklet queue + pacing reset). Both recovery entry points call it
  // through recoverFromInterruption(): the onstatechange handler (browser
  // drove the transition back to running, possibly inside resume()'s await)
  // and resume() itself (when no event fired). resume() snapshots
  // flushGeneration at entry; if the handler already flushed during the
  // await, the generation moved and resume() must not flush a second time
  // (that would discard PCM pushed after the recovery flush).
  function flushStaleAudio() {
    ring.clear();
    ring.droppedFrames = 0; // pre-interruption overflow must not look like glitches
    fifo.length = 0;
    if (node && node.port) {
      try { node.port.postMessage({ type: "flush" }); } catch { /* closed/dead node */ }
    }
    framesAtStart = stats.framesPosted;
    startTime = ctx ? (ctx.currentTime || 0) : 0;
    flushGeneration++;
  }

  function recoverFromInterruption() {
    if (!interrupted) return false;
    interrupted = false;
    stats.pendingGestureResume = false;
    flushStaleAudio();
    stats.recoveries++;
    setState(AUDIO_STATE.RUNNING, null);
    return true;
  }

  // AudioContext interruption recovery (GOAL §10 L2): an OS/browser
  // interruption (Safari "interrupted", device change, ...) can suspend a
  // running context with no gesture involved. Without this listener the sink
  // kept reporting RUNNING on a frozen currentTime and its backlog went
  // stale. The handler only *records* the interruption and drops out of
  // RUNNING; the flush happens on the transition back to "running" via
  // recoverFromInterruption(). PCM keeps landing in the ring meanwhile
  // (push never throws / never blocks), and is discarded as stale at
  // recovery, exactly as resume() already discarded pre-gesture audio.
  function onContextStateChange(capturedCtx) {
    return () => {
      if (!ctx || ctx !== capturedCtx || stats.state === AUDIO_STATE.CLOSED) return;
      const s = capturedCtx.state;
      stats.lastStateChange = s ?? null;
      if (s === "running") {
        if (interrupted) recoverFromInterruption();
        return;
      }
      if (s === "suspended" || s === "interrupted") {
        if (stats.state === AUDIO_STATE.RUNNING && !interrupted) {
          interrupted = true;
          stats.interruptions++;
        }
        if (interrupted) setState(AUDIO_STATE.SUSPENDED, `AudioContext ${s}`);
        return;
      }
      // Any other non-running state (e.g. "closed" externally): never leave
      // a stale RUNNING claim behind.
      if (stats.state === AUDIO_STATE.RUNNING) {
        if (!interrupted) { interrupted = true; stats.interruptions++; }
        setState(AUDIO_STATE.SUSPENDED, `AudioContext ${s}`);
      }
    };
  }

  function attachStateHandler(c) {
    try {
      stats.lastStateChange = c.state ?? null;
      c.onstatechange = onContextStateChange(c);
    } catch { /* frozen/read-only fake context: resume() polling still recovers */ }
  }

  const setState = (s, reason) => {
    stats.state = s;
    if (reason !== undefined) stats.reason = reason;
  };

  /** Frames pushed to the sink but not yet played back (estimated from the
   *  AudioContext playback clock).  Used by the pump to pace itself. */
  function bufferedFrames() {
    if (!ctx) return ring.availableFrames;
    // A frozen currentTime (interrupted/suspended context) would make the
    // running estimate below lie, so fall back to the raw backlog whenever
    // the live context is not actually running.
    if (stats.state !== AUDIO_STATE.RUNNING || (ctx.state && ctx.state !== "running"))
      return ring.availableFrames + fifoFrames();
    const played = Math.max(0, (ctx.currentTime - startTime) * (ctx.sampleRate || sampleRate));
    return Math.max(0, (stats.framesPosted - framesAtStart) - played) + ring.availableFrames;
  }
  function fifoFrames() {
    let n = 0;
    for (const c of fifo) n += c.length / channels;
    return n;
  }

  function postChunk(f32) {
    if (!f32.length) return;
    // Measure *before* the transfer: a transferred ArrayBuffer is detached on
    // the sender side, so f32.length is 0 by the time the counter would read
    // it (this silently broke the "how much is already queued" estimate).
    const frames = f32.length / channels;
    if (node && node.port) {
      try { node.port.postMessage({ type: "pcm", data: f32 }, [f32.buffer]); }
      catch { /* a closed context rejects posts; the ring keeps recording */ }
    } else if (scriptNode) {
      fifo.push(f32);
      if (fifo.length > 32) fifo.shift();
    }
    stats.framesPosted += frames;
  }

  /** Move everything the ring holds into the live node. */
  function drain() {
    while (ring.availableFrames > 0) {
      const frames = Math.min(ring.availableFrames, 2048);
      postChunk(ring.read(frames));
    }
  }

  /** Producer entry point (scene_opensl onPcm).  Never throws. */
  function push(pcm, bits = bitsPerSample) {
    if (stats.state === AUDIO_STATE.OFF || stats.state === AUDIO_STATE.CLOSED) return 0;
    let frames = 0;
    try { frames = ring.write(pcm, bits || 16); }
    catch (e) { stats.error = `ring write: ${e.message || e}`; return 0; }
    stats.bytesFed += pcm && pcm.length ? pcm.length : 0;
    stats.framesFed += frames;
    stats.droppedFrames = ring.droppedFrames;
    if (stats.state === AUDIO_STATE.RUNNING) drain();
    return frames;
  }

  async function startWorkletOrScript() {
    const WorkletCtor = typeof Blob === "function" && typeof URL !== "undefined" &&
      typeof URL.createObjectURL === "function" && ctx.audioWorklet;
    if (WorkletCtor && workletTimeoutMs > 0) {
      try {
        const url = URL.createObjectURL(new Blob([workletSource || WORKLET_SOURCE],
          { type: "application/javascript" }));
        let timer = null;
        try {
          // Race addModule against a timeout: some WebViews (observed live
          // in OpenCode's built-in Chromium) leave the addModule promise
          // pending forever while ScriptProcessorNode works fine.  On
          // timeout/rejection we fall through to the script path below;
          // Promise.race ignores any late settlement of addModule, so it
          // can never resurrect a worklet node after the fallback won.
          await Promise.race([
            ctx.audioWorklet.addModule(url),
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(new Error(
                `AudioWorklet addModule timed out after ${workletTimeoutMs} ms`)),
                workletTimeoutMs);
            }),
          ]);
        } finally {
          if (timer !== null) clearTimeout(timer);
          try { URL.revokeObjectURL(url); } catch { /* nothing to revoke */ }
        }
        const n = new AudioWorkletNode(ctx, "pb-audio-sink", {
          numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [channels],
          processorOptions: { channels, maxChunks: 4 },
        });
        n.port.onmessage = (event) => {
          const msg = event.data || {};
          if (msg.type === "stats") {
            stats.underruns = msg.underruns | 0;
            stats.workletQueuedChunks = msg.queuedChunks | 0;
            if (msg.droppedFrames != null) stats.workletDroppedFrames = msg.droppedFrames | 0;
          }
        };
        n.connect(ctx.destination);
        node = n;
        stats.worklet = "audioworklet";
        stats.workletFallbackReason = null;
        return;
      } catch (err) {
        // addModule timeout/CSP rejection or AudioWorkletNode failure:
        // degrade to ScriptProcessorNode instead of failing the sink.
        stats.workletFallbackReason = String(err?.message || err);
        if (typeof ctx.createScriptProcessor !== "function") throw err;
      }
    }
    // Defensive fallback: ScriptProcessorNode exists in every engine that has
    // an AudioContext.  Same ring, bigger callbacks.
    const sp = ctx.createScriptProcessor(2048, 0, channels);
    sp.onaudioprocess = (event) => {
      const out = event.outputBuffer;
      const frames = out.length;
      for (let c = 0; c < out.numberOfChannels; c++) out.getChannelData(c).fill(0);
      let done = 0;
      while (done < frames && fifo.length) {
        const chunk = fifo[0];
        const left = chunk.length / channels;
        const n = Math.min(frames - done, left);
        for (let c = 0; c < out.numberOfChannels; c++) {
          const dst = out.getChannelData(c);
          for (let i = 0; i < n; i++) dst[done + i] += chunk[i * channels + c];
        }
        if (n >= left) { fifo.shift(); }
        else { fifo[0] = chunk.subarray(n * channels); }
        done += n;
      }
      if (done < frames) stats.underruns++;
    };
    sp.connect(ctx.destination);
    scriptNode = sp;
    stats.worklet = "scriptprocessor";
  }

  // Drive an existing context back to "running" and apply the recovery
  // flush exactly once.  Every concurrent attempt (the original resume()
  // body plus any re-drive spawned by a later resume() call, see below) runs
  // through here, so the flush-once invariant is unchanged: an interrupted
  // episode is consumed by recoverFromInterruption(), which clears
  // `interrupted` synchronously before flushing, and a plain first start is
  // guarded by the flushGeneration snapshot — whichever attempt wakes first
  // flushes (bumping the generation) and the rest skip their flush.
  async function driveContextResume(flushGenAtEntry) {
    try {
      if (ctx.state === "suspended" || ctx.state === "interrupted") {
        // Race ctx.resume() against a poll of ctx.state (bounded).
        // Live Chromium evidence: with coalesced pending resume promises
        // the context DOES transition to "running", but the awaited
        // resume() promise never resolves and onstatechange for that
        // transition may not fire — awaiting either alone wedges the sink
        // in STARTING forever (framesPosted frozen, ring drops).  The
        // poll resolves as soon as ctx.state === "running"; a resume
        // rejection still wins the race and propagates to the catch
        // below (FAILED).  If neither settles within resumeBoundMs the
        // poll resolves "timeout" and the not-running check below
        // applies unchanged (SUSPENDED, pendingGestureResume, false;
        // a later gesture re-drives).  Whichever wins, the existing
        // post-await recovery/flush logic runs untouched.  Promise.race
        // subscribes to the resume promise, so a late settlement after
        // the poll won is ignored, never an unhandled rejection.  Both
        // timers are cleared on every exit; the interval is unref'd
        // (Node) so it can never keep a process alive on its own — the
        // bounded timeout timer is deliberately left ref'd so the
        // timeout path itself always gets to resolve.
        const resumeCtx = ctx;
        let interval = null, timeoutTimer = null, finishPoll;
        const pollPromise = new Promise((resolve) => { finishPoll = resolve; });
        interval = setInterval(() => {
          if (resumeCtx.state === "running") finishPoll("running");
        }, pollMs);
        if (interval && typeof interval.unref === "function") interval.unref();
        timeoutTimer = setTimeout(() => finishPoll("timeout"), resumeBoundMs);
        try {
          const winner = await Promise.race([resumeCtx.resume(), pollPromise]);
          if (winner === "timeout" && resumeCtx.state !== "running")
            stats.resumeTimeouts++;
        } finally {
          if (interval !== null) clearInterval(interval);
          if (timeoutTimer !== null) clearTimeout(timeoutTimer);
        }
      }
      if (ctx.state !== "running") {
        stats.pendingGestureResume = true;
        setState(AUDIO_STATE.SUSPENDED, `AudioContext state ${ctx.state}`);
        return false;
      }
      if (interrupted) {
        // Browser never fired onstatechange for the return to running
        // (or fired nothing at all): recover through the same single
        // owner the handler uses.
        recoverFromInterruption();
      } else if (flushGeneration === flushGenAtEntry) {
        // Anything written before the gesture is stale: start at "now".
        // (Skipped only when the statechange handler already flushed
        // during the await above — see flushStaleAudio().)
        flushStaleAudio();
        setState(AUDIO_STATE.RUNNING, null);
      }
      stats.pendingGestureResume = false;
      stats.resumeOk++;
      drain();
      return true;
    } catch (e) {
      stats.pendingGestureResume = true;
      stats.error = `resume: ${e.message || e}`;
      setState(AUDIO_STATE.FAILED, stats.error);
      return false;
    }
  }

  function trackResumePromise(promise) {
    resumePromise = promise;
    // A settled resume must not pin later calls: after an interruption the
    // page's next resume() (gesture / visibility return) has to be able to
    // drive the context back to running.  The identity check keeps a stale
    // attempt that settles late from clearing a newer attempt's slot.
    promise.then(() => { if (resumePromise === promise) resumePromise = null; });
    return promise;
  }

  /** Create/resume the AudioContext.  NEVER call ctx.resume() without a
   *  user gesture (Wave-15, live Chromium 158 evidence, superseding the
   *  Wave-14 re-drive): Chromium coalesces resume() while a promise is
   *  pending, so a promise created without transient activation stays
   *  pending forever AND later gesture calls return that same pending
   *  promise (ignored), wedging recovery.  Therefore resume() defaults to
   *  { fromGesture: false } and NEVER calls ctx.resume() in that case: it
   *  records resumeDeferredNoGesture/pendingGestureResume and resolves
   *  false promptly, leaving state/reason and resumePromise untouched so
   *  the next gesture call can drive recovery exactly once.
   *  OS interruptions need no JS resume at all: the browser auto-resumes
   *  at browser level, onstatechange -> running fires
   *  recoverFromInterruption(), and no pending JS promise exists to wedge.
   *  Manual/visibility recovery waits for the next gesture, the same model
   *  as the music bridge blocked-play handling.  Creation is likewise
   *  gesture-gated: resume({ fromGesture: false }) on a fresh sink creates
   *  no AudioContext.  From a gesture the Wave-14 re-drive is retained
   *  (re-call ctx.resume() even if a prior gesture-originated attempt is
   *  pending; harmless where coalesced, correct for spec browsers). */
  function resume(opts) {
    const fromGesture = !!(opts && opts.fromGesture);
    if (stats.state === AUDIO_STATE.OFF || stats.state === AUDIO_STATE.UNAVAILABLE)
      return Promise.resolve(false);
    // Already happily running: preserve the historical no-op (in particular
    // do NOT flush fresh audio just because the page re-asserts resume()).
    // Checked before the in-flight slot so a settled-but-not-yet-cleared
    // attempt can never turn this into a flush either.
    if (stats.state === AUDIO_STATE.RUNNING && ctx && ctx.state === "running" && !interrupted)
      return Promise.resolve(true);
    if (!fromGesture) {
      // Covers both cases: no ctx yet (creation is gesture-gated) and an
      // existing suspended/interrupted ctx (including a gesture-originated
      // creation still in flight, whose owner keeps resumePromise).  Do not
      // call ctx.resume(), do not set STARTING, do not touch resumePromise:
      // deferred, promptly false, state and reason preserved.
      stats.resumeDeferredNoGesture++;
      stats.pendingGestureResume = true;
      return Promise.resolve(false);
    }
    stats.pendingGestureResume = false;
    // Re-drive retained for non-Chromium/spec browsers: when creation has
    // finished (node built) and an earlier gesture-originated attempt is
    // parked in ctx.resume(), a new gesture call drives ctx.resume() again
    // instead of sharing that promise.  We never wedge such a promise
    // ourselves anymore (no-activation calls never reach ctx.resume()),
    // and flush-once still holds via driveContextResume()'s
    // interrupted/flushGeneration guard.  While creation is still in
    // flight there is no node yet and sharing the single in-flight
    // promise remains correct.
    if (resumePromise && ctx && ctx.state !== "running" && (node || scriptNode)) {
      stats.resumeCalls++;
      setState(AUDIO_STATE.STARTING, null);
      return trackResumePromise(driveContextResume(flushGeneration));
    }
    if (resumePromise) return resumePromise;
    stats.resumeCalls++;
    setState(AUDIO_STATE.STARTING, null);
    const flushGenAtEntry = flushGeneration;
    return trackResumePromise((async () => {
      try {
        if (!ctx) {
          ctx = new AC({ sampleRate, latencyHint: "interactive" });
          attachStateHandler(ctx);
          await startWorkletOrScript();
        }
      } catch (e) {
        stats.error = `resume: ${e.message || e}`;
        setState(AUDIO_STATE.FAILED, stats.error);
        return false;
      }
      return driveContextResume(flushGenAtEntry);
    })());
  }

  function close() {
    try { if (ctx) ctx.onstatechange = null; } catch { /* read-only fake ctx */ }
    interrupted = false;
    try { node?.disconnect?.(); } catch { /* already detached */ }
    try { scriptNode?.disconnect?.(); } catch { /* already detached */ }
    try { ctx?.close?.(); } catch { /* already closed */ }
    node = null; scriptNode = null; ctx = null;
    resumePromise = null;
    stats.pendingGestureResume = false;
    setState(AUDIO_STATE.CLOSED, "closed by caller");
  }

  function telemetry() {
    return {
      state: stats.state,
      reason: stats.reason || null,
      worklet: stats.worklet,
      workletFallbackReason: stats.workletFallbackReason ?? null,
      sampleRate, channels, bitsPerSample,
      bytesFed: stats.bytesFed,
      framesFed: stats.framesFed,
      framesPosted: Math.round(stats.framesPosted),
      bufferedFrames: Math.round(bufferedFrames()),
      ringAvailableFrames: ring.availableFrames,
      droppedFrames: ring.droppedFrames + (stats.workletDroppedFrames | 0),
      underruns: stats.underruns,
      queuedChunks: stats.workletQueuedChunks | 0,
      contextState: ctx ? ctx.state : null,
      interruptions: stats.interruptions | 0,
      recoveries: stats.recoveries | 0,
      resumeDeferredNoGesture: stats.resumeDeferredNoGesture | 0,
      pendingGestureResume: !!stats.pendingGestureResume,
      resumeTimeouts: stats.resumeTimeouts | 0,
      resumePollMs: pollMs,
      resumeTimeoutMs: resumeBoundMs,
      lastStateChange: stats.lastStateChange ?? null,
      error: stats.error || null,
    };
  }

  return {
    states: AUDIO_STATE,
    ring,
    stats,
    push,
    drain,
    resume,
    close,
    telemetry,
    bufferedFrames,
    get state() { return stats.state; },
    get running() { return stats.state === AUDIO_STATE.RUNNING; },
    get clock() { return nowMs(clock); },
  };
}

export default createAudioSink;
