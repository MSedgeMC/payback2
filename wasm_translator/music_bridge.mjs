/** music_bridge.mjs - host bridge for the engine's Android music surface.
 *
 * The engine reaches the Android activity's music player through JNI
 * CallVoidMethod (measured at img+0xe6a9c: env vtable slot 62):
 *   ANDROID_startMusic(int)  and  ANDROID_stopMusic()
 * The Java implementation (jadx PaybackActivity.java:2068-2077) plays the
 * bundled res/raw/music.m4a looping at preferredMusicVol 1.0 for track -2
 * (MUSIC_TRACK_BUNDLED), all device songs for -1, and a device playlist for
 * track >= 0 at 0.2 -- including Java index 0, the single host playlist
 * ("Payback music").  The browser port ships only the bundled track: -2 and
 * host playlist 0 both play it, but at their distinct Java volumes (1.0 vs
 * 0.2), while -1 and other >= 0 indices are unsupported here and are
 * reported instead of being silently dropped.
 *
 * The bridge owns one HTMLAudioElement, created lazily.  Browsers only allow
 * playback after a user gesture, so a rejected play() is recorded and retried
 * on the next gesture (the bridge listens itself when given a gesture target,
 * and gesture() is also called by the runtime's resumeAudio()).  Without an
 * Audio constructor (Node, validators) the bridge is inert and only records
 * what the guest requested.
 *
 * Lifecycle (W1.3 / M3.5): the page calls pauseForBackground() when the tab
 * hides (visibilitychange) and resumeFromBackground() when it returns.
 * pauseForBackground() pauses the element *without rewinding* and remembers
 * whether it was actually playing; resumeFromBackground() restarts playback
 * only in that case (a stopped or never-started bridge stays silent, and a
 * play() blocked before hiding still waits for a real user gesture -- tab
 * visibility is not a gesture).  A guest stopMusic() while background-paused
 * wins over the remembered state, and a guest startMusic() while
 * background-paused is deferred until resume.  This is a host-element pause
 * only: it does not suspend the Web Audio sink (the page resumes that
 * separately via runtime.resumeAudio()).
 *
 * Browser-safe: no node: imports and no filesystem access.
 */

export const MUSIC_TRACK_BUNDLED = -2;
export const MUSIC_TRACK_DEVICE_ALL = -1;
/** Java playlist index of the single host playlist the port exposes. */
export const MUSIC_TRACK_HOST_PLAYLIST = 0;
/** PaybackActivity.startMusic (jadx PaybackActivity.java:2068-2077):
 *  track -2 (bundled) -> preferredMusicVol 1.0. */
export const MUSIC_VOLUME_BUNDLED = 1.0;
/** PaybackActivity.startMusic (jadx PaybackActivity.java:2068-2077):
 *  every else branch, i.e. playlists >= 0 incl. host playlist 0 -> 0.2. */
export const MUSIC_VOLUME_PLAYLIST = 0.2;

/** Target volume for a Java track per PaybackActivity.java:2068-2077:
 *  1.0 for MUSIC_TRACK_BUNDLED (-2), 0.2 for playlists >= 0 (incl. host
 *  playlist 0), null for tracks with no bundled-file volume (-1, < -2). */
export function volumeForTrack(track) {
  const t = Number(track);
  if (t === MUSIC_TRACK_BUNDLED) return MUSIC_VOLUME_BUNDLED;
  if (Number.isFinite(t) && t >= 0) return MUSIC_VOLUME_PLAYLIST;
  return null;
}

/** Guest tracks that all resolve to the bundled res/raw/music.m4a file. */
const BUNDLED_TRACKS = new Set([MUSIC_TRACK_BUNDLED, MUSIC_TRACK_HOST_PLAYLIST]);

/**
 * @param {object} [opts]
 * @param {string} [opts.src] served URL of the bundled track
 * @param {boolean} [opts.enabled=true] false -> ?audio=0 style no-op
 * @param {(src: string) => any} [opts.audioFactory] injected element factory
 *   (default: `new Audio(src)` when the realm has an Audio constructor)
 * @param {object|null} [opts.gestureTarget] addEventListener-capable target
 *   (browser window) used to retry a blocked play()
 * @param {(message: string) => void} [opts.onWarn] scoped warning sink
 */
export function createMusicBridge({
  src = "web/audio/music.m4a",
  enabled = true,
  audioFactory,
  gestureTarget = null,
  onWarn,
} = {}) {
  const factory = audioFactory ||
    (typeof Audio === "function" ? (url) => new Audio(url) : null);
  let el = null;
  let desired = null;      // last requested track, e.g. -2
  let pendingPlay = false; // a play() was requested but has not succeeded yet
  let backgroundPaused = false;   // pauseForBackground() seen, not yet resumed
  let backgroundWasPlaying = false; // element was playing when hidden/deferred
  let gestureOff = null;
  const warned = new Set();
  const stats = {
    requested: [], playCalls: 0, played: 0, blocked: 0, pauseCalls: 0,
    unsupported: 0, gestures: 0, createErrors: 0,
    backgroundPauses: 0, backgroundResumes: 0, backgroundSkips: 0,
  };

  function warn(key, message) {
    if (warned.has(key)) return;
    warned.add(key);
    try { onWarn?.(message); } catch { /* a sink must never break playback */ }
  }

  /** Apply a track's Java volume to the element (no-op before it exists;
   *  ensureElement()/tryPlay() re-apply on creation/retry/resume). */
  function applyVolume(track) {
    const v = volumeForTrack(track);
    if (el && v !== null) {
      try { el.volume = v; } catch { /* immutable in a fake */ }
    }
    return v;
  }

  function ensureElement() {
    if (el || !factory) return el;
    try {
      el = factory(src);
    } catch (e) {
      stats.createErrors++;
      warn("create", `audio element creation failed: ${e?.message || e}`);
      el = null;
      return null;
    }
    if (el) {
      // Bundled file: looping; volume follows the requested track's Java
      // volume (-2: 1.0, host playlist 0: 0.2; default bundled 1.0 before
      // any track is requested) -- PaybackActivity.java:2068-2077.
      try { el.loop = true; } catch { /* immutable in a fake */ }
      try { el.volume = volumeForTrack(desired) ?? MUSIC_VOLUME_BUNDLED; }
      catch { /* immutable in a fake */ }
      try { el.preload = "auto"; } catch { /* optional */ }
      try {
        el.addEventListener?.("error", () => warn("media-error",
          `music element error (${el.error?.code ?? "?"}) for ${src}`));
      } catch { /* optional */ }
    }
    return el;
  }

  function disarmGesture() {
    if (!gestureOff) return;
    try { gestureOff(); } catch { /* listener already gone */ }
    gestureOff = null;
  }

  function armGesture() {
    if (gestureOff || !gestureTarget ||
        typeof gestureTarget.addEventListener !== "function") return;
    const handler = () => onGesture();
    gestureTarget.addEventListener("pointerdown", handler, true);
    gestureTarget.addEventListener("keydown", handler, true);
    gestureOff = () => {
      gestureTarget.removeEventListener("pointerdown", handler, true);
      gestureTarget.removeEventListener("keydown", handler, true);
    };
  }

  function tryPlay() {
    if (!pendingPlay) return false;
    const a = ensureElement();
    if (!a) { pendingPlay = false; return false; }
    applyVolume(desired);
    // Optimistic clear: two gesture listeners must not start two play() calls
    // for the same request.  A rejection restores it.
    pendingPlay = false;
    stats.playCalls++;
    let result;
    try {
      result = a.play();
    } catch (e) {
      result = Promise.reject(e);
    }
    if (result && typeof result.then === "function") {
      result.then(() => {
        stats.played++;
        warned.delete("blocked");
        disarmGesture();
      }, (e) => {
        stats.blocked++;
        pendingPlay = true;
        warn("blocked", `playback blocked (${e?.name || e?.message || e}); ` +
          "will retry on the next user gesture");
        armGesture();
      });
    } else {
      stats.played++;
      disarmGesture();
    }
    return true;
  }

  function onGesture() {
    stats.gestures++;
    // A gesture cannot happen in a hidden tab, but resumeAudio() also calls
    // gesture(): while background-paused the deferred/pending play must wait
    // for resumeFromBackground() (was-playing case) or a real later gesture.
    if (backgroundPaused) return;
    if (pendingPlay) tryPlay();
    else disarmGesture();
  }

  /** ANDROID_startMusic(int).  Mirrors PaybackActivity.startMusic: -2 is the
   *  bundled looping track, index 0 is the one host playlist (also the bundled
   *  file), < -2 releases the player (the engine uses -3 as its stop
   *  sentinel), -1 and other >= 0 indices need the Android MediaStore. */
  function startMusic(track) {
    const t = Number(track);
    if (!Number.isFinite(t)) return false;
    stats.requested.push(t);
    if (stats.requested.length > 32) stats.requested.shift();
    if (!enabled) return false;
    if (BUNDLED_TRACKS.has(t)) {
      // Volume follows the newly requested track on every path below --
      // fresh start, live -2 <-> 0 switch (no restart), and a switch while
      // background-paused/blocked -- per PaybackActivity.java:2068-2077.
      applyVolume(t);
      if (backgroundPaused) {
        // Tab hidden: record the guest intent but do not start audible
        // playback in the background.  resumeFromBackground() plays it at
        // this track's volume (applied above; re-applied by tryPlay()).
        desired = t;
        pendingPlay = true;
        backgroundWasPlaying = true;
        return true;
      }
      // ANDROID_startMusic returns early when the same track is already
      // playing; do the same instead of restarting the track every frame.
      // -2 and playlist 0 share one file, so switching between them must not
      // restart it (no play()/rewind above; only el.volume changed).  While
      // a play() is blocked, keep waiting for a gesture rather than retrying
      // on every guest request.
      if (desired !== null && BUNDLED_TRACKS.has(desired)) {
        desired = t;
        if (pendingPlay) return true;
        if (el && !el.paused) return true;
      }
      desired = t;
      pendingPlay = true;
      tryPlay();
      return true;
    }
    if (t < MUSIC_TRACK_BUNDLED) {
      stopMusic();
      return true;
    }
    stats.unsupported++;
    warn(`track:${t}`, `track ${t} needs the Android device music library; ` +
      `the browser port only plays the bundled track (${MUSIC_TRACK_BUNDLED})`);
    return false;
  }

  /** ANDROID_stopMusic().  Pauses (and rewinds) the element; the Java side
   *  releases its MediaPlayer. */
  function stopMusic() {
    desired = null;
    pendingPlay = false;
    // A guest stop always wins over a remembered background pause: a later
    // resumeFromBackground() must not resurrect stopped music.
    backgroundPaused = false;
    backgroundWasPlaying = false;
    disarmGesture();
    if (!el) return;
    try {
      el.pause();
      stats.pauseCalls++;
    } catch (e) {
      warn("pause", `pause failed: ${e?.message || e}`);
    }
    try { el.currentTime = 0; } catch { /* not seekable yet */ }
  }

  /** Tab hidden (visibilitychange).  Pauses a playing element in place
   *  (no rewind, unlike stopMusic) and remembers that it was playing.
   *  Idempotent; a stopped/idle/never-started bridge records only that it
   *  was not playing, so resume will not start anything.  A play() blocked
   *  before hiding stays pending for the next real gesture. */
  function pauseForBackground() {
    if (backgroundPaused) {
      return { paused: false, wasPlaying: backgroundWasPlaying, already: true };
    }
    backgroundPaused = true;
    backgroundWasPlaying = !!(enabled && desired !== null && !pendingPlay &&
      el && !el.paused);
    if (!backgroundWasPlaying) return { paused: false, wasPlaying: false };
    try {
      el.pause();
      stats.pauseCalls++;
      stats.backgroundPauses++;
    } catch (e) {
      backgroundWasPlaying = false;
      warn("pause-background", `background pause failed: ${e?.message || e}`);
      return { paused: false, wasPlaying: false };
    }
    return { paused: true, wasPlaying: true };
  }

  /** Tab visible again.  Restarts playback only when pauseForBackground()
   *  recorded a playing element (or a guest start deferred while hidden);
   *  otherwise a no-op that never starts music.  A rejected play() keeps
   *  the existing pending-gesture retry path. */
  function resumeFromBackground() {
    if (!backgroundPaused) return { resumed: false, wasPlaying: false };
    const wasPlaying = backgroundWasPlaying;
    backgroundPaused = false;
    backgroundWasPlaying = false;
    if (!wasPlaying || desired === null) {
      stats.backgroundSkips++;
      return { resumed: false, wasPlaying };
    }
    if (el && !el.paused && !pendingPlay) {
      return { resumed: false, wasPlaying: true, alreadyPlaying: true };
    }
    pendingPlay = true;
    const attempted = tryPlay();
    if (attempted) stats.backgroundResumes++;
    else stats.backgroundSkips++;
    return { resumed: attempted, wasPlaying: true };
  }

  function telemetry() {
    return {
      state: !enabled ? "off"
        : !factory ? "unavailable"
          : pendingPlay ? "pending-gesture"
            : backgroundPaused && backgroundWasPlaying ? "background-paused"
              : el && !el.paused ? "playing" : "idle",
      backgroundPaused,
      backgroundWasPlaying,
      src,
      track: desired,
      loop: el ? !!el.loop : false,
      volume: el && el.volume != null ? el.volume : null,
      targetVolume: desired !== null ? volumeForTrack(desired) : null,
      requested: stats.requested.slice(),
      playCalls: stats.playCalls,
      played: stats.played,
      blocked: stats.blocked,
      pauseCalls: stats.pauseCalls,
      unsupported: stats.unsupported,
      gestures: stats.gestures,
      createErrors: stats.createErrors,
      backgroundPauses: stats.backgroundPauses,
      backgroundResumes: stats.backgroundResumes,
      backgroundSkips: stats.backgroundSkips,
    };
  }

  function dispose() {
    desired = null;
    pendingPlay = false;
    backgroundPaused = false;
    backgroundWasPlaying = false;
    disarmGesture();
    if (el) {
      try { el.pause(); } catch { /* best effort */ }
    }
    el = null;
  }

  return {
    startMusic, stopMusic, gesture: onGesture, telemetry, dispose, stats,
    pauseForBackground, resumeFromBackground,
    get element() { return el; },
  };
}

export default createMusicBridge;
