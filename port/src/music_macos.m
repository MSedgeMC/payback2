/* music_macos.m - native macOS host bridge for ANDROID_startMusic/stopMusic.
 * Mirrors wasm_translator/music_bridge.mjs + PaybackActivity.java:2068-2077:
 * track -2 bundled -> music.m4a looping volume 1.0; track 0 host playlist
 * "Payback music" -> same file looping volume 0.2; track < -2 stop+rewind;
 * track -1 / >0 unsupported (Android MediaStore), warn once.
 * Env: PB_AUDIO=0 disables playback (no load/play, request still logged);
 * PB_MUSIC_MUTE=1 hardware-mutes; PB_HEADLESS=1 hardware-mutes by default
 * unless PB_MUSIC_HEADLESS_MUTE=0; PB_MUSIC_HEADLESS_MUTE=1 mutes anyway;
 * PB_MUSIC_PATH overrides the file path. Entry points are synchronous and
 * serialised so headless runs (no NSApp runloop) still report a real
 * AVAudioPlayer in the playing/advancing state without speaker output.
 */
#import <AVFoundation/AVFoundation.h>
#import <Foundation/Foundation.h>
#include <mach-o/dyld.h>
#include <unistd.h>
#include <string.h>
#include <stdlib.h>
#include "pb.h"

static AVAudioPlayer *g_player;
static int g_desired_track;    /* last bundled track, -999 = stopped */
static double g_target_volume; /* Java volume for g_desired_track */
static int g_disabled = -1;
static int g_muted = -1;
static int g_stop_logged;
static int g_shutdown_done;
static char g_player_path[4096];
static NSObject *g_lock;

static int env_is_zero(const char *name) { const char *v = getenv(name); return v && v[0] == '0'; }
static int env_is_one(const char *name) { const char *v = getenv(name); return v && v[0] == '1'; }

static void resolve_flags(void) {
    if (g_disabled < 0) g_disabled = env_is_zero("PB_AUDIO");
    if (g_muted < 0)
        g_muted = env_is_one("PB_MUSIC_MUTE") || env_is_one("PB_MUSIC_HEADLESS_MUTE") ||
                  (getenv("PB_HEADLESS") != NULL && !env_is_zero("PB_MUSIC_HEADLESS_MUTE"));
}

static int file_exists(const char *p) { return p && access(p, F_OK) == 0; }

/* PB_MUSIC_PATH, else <PB_ASSETS>/../audio/music.m4a (PB_ASSETS is normally
 * <root>/web/assets), else web/audio/music.m4a (cwd = repo root), else
 * ../web/audio/music.m4a (cwd = port/), else relative to the executable. */
static const char *resolve_music_path(void) {
    static char buf[4096];
    const char *env = getenv("PB_MUSIC_PATH");
    if (env && *env) { snprintf(buf, sizeof buf, "%s", env); return buf; }
    const char *assets = getenv("PB_ASSETS");
    if (assets && *assets) {
        snprintf(buf, sizeof buf, "%s/../audio/music.m4a", assets);
        if (file_exists(buf)) return buf;
    }
    if (file_exists("web/audio/music.m4a")) { snprintf(buf, sizeof buf, "web/audio/music.m4a"); return buf; }
    if (file_exists("../web/audio/music.m4a")) { snprintf(buf, sizeof buf, "../web/audio/music.m4a"); return buf; }
    char exe[4096]; uint32_t size = sizeof exe;
    if (_NSGetExecutablePath(exe, &size) == 0) {
        char *slash = strrchr(exe, '/');
        if (slash) { *slash = 0; snprintf(buf, sizeof buf, "%s/../web/audio/music.m4a", exe);
            if (file_exists(buf)) return buf; }
    }
    if (assets && *assets) { snprintf(buf, sizeof buf, "%s/../audio/music.m4a", assets); return buf; }
    snprintf(buf, sizeof buf, "web/audio/music.m4a");
    return buf;
}

static double hardware_volume(double target) { return g_muted ? 0.0 : target; }

static AVAudioPlayer *ensure_player(void) {
    if (g_player) return g_player;
    const char *path = resolve_music_path();
    snprintf(g_player_path, sizeof g_player_path, "%s", path);
    if (!file_exists(path)) {
        pb_log("[music] AVAudioPlayer load FAILED: %s not found (set PB_MUSIC_PATH)\n", path);
        return NULL;
    }
    NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path]];
    NSError *err = nil;
    AVAudioPlayer *p = [[AVAudioPlayer alloc] initWithContentsOfURL:url error:&err];
    if (!p || err) {
        pb_log("[music] AVAudioPlayer load FAILED for %s: %s\n", path,
               err ? [[err localizedDescription] UTF8String] : "unknown error");
        return NULL;
    }
    [p setNumberOfLoops:-1];
    g_player = p;
    pb_log("[music] AVAudioPlayer loaded %s (duration=%.3fs loops=-1)\n", path, (double)[p duration]);
    return g_player;
}

static void music_stop_locked(int rewind) {
    if (g_player) { [g_player stop]; if (rewind) [g_player setCurrentTime:0]; }
    g_desired_track = -999;
    g_target_volume = 0.0;
}

void pb_music_start(int track) {
    @autoreleasepool {
      @synchronized (g_lock ? g_lock : (g_lock = [[NSObject alloc] init])) {
        resolve_flags();
        if (track == -2 || track == 0) {
            double vol = (track == -2) ? 1.0 : 0.2;
            if (g_disabled) {
                pb_log("[music] startMusic track=%d target_volume=%.2f disabled=1 (PB_AUDIO=0): not loaded/played\n", track, vol);
                return;
            }
            int switching = (g_desired_track == -2 || g_desired_track == 0) && g_desired_track != track;
            int already = g_desired_track == track && g_player && [g_player isPlaying];
            g_desired_track = track; g_target_volume = vol; g_stop_logged = 0;
            AVAudioPlayer *p = ensure_player();
            if (!p) { pb_log("[music] startMusic track=%d target_volume=%.2f: no player\n", track, vol); return; }
            [p setVolume:(float)hardware_volume(vol)];
            if (!already || switching) {
                BOOL ok = [p play];
                pb_log("[music] startMusic track=%d target_volume=%.2f hardware_volume=%.3f muted=%d playing=%d current_time=%.3f duration=%.3f\n",
                       track, vol, hardware_volume(vol), g_muted, ok ? 1 : 0,
                       (double)[p currentTime], (double)[p duration]);
            }
            return;
        }
        if (track < -2) {
            pb_log("[music] startMusic track=%d (< -2 stop sentinel): stop+rewind\n", track);
            music_stop_locked(1); g_stop_logged = 1; return;
        }
        static int warned_minus1, warned_gt0;
        if (track == -1) {
            if (!warned_minus1) { warned_minus1 = 1;
                pb_log("[music] WARNING unsupported track -1 (all device songs needs the Android music library; only bundled -2 and host playlist 0 \"Payback music\" are supported)\n"); }
        } else if (!warned_gt0) { warned_gt0 = 1;
            pb_log("[music] WARNING unsupported track %d (device playlist needs the Android music library; only bundled -2 and host playlist 0 \"Payback music\" are supported)\n", track); }
      }
    }
}

void pb_music_stop(void) {
    @autoreleasepool {
      @synchronized (g_lock ? g_lock : (g_lock = [[NSObject alloc] init])) {
        resolve_flags();
        int was = (g_desired_track == -2 || g_desired_track == 0);
        music_stop_locked(1);
        if (was || !g_stop_logged) {
            pb_log("[music] stopMusic: stopped+rewound (disabled=%d)\n", g_disabled);
            g_stop_logged = 1;
        }
      }
    }
}

void pb_music_shutdown(void) {
    @autoreleasepool {
      @synchronized (g_lock ? g_lock : (g_lock = [[NSObject alloc] init])) {
        if (g_shutdown_done) return;
        g_shutdown_done = 1;
        resolve_flags();
        double ct = g_player ? (double)[g_player currentTime] : 0.0;
        double dur = g_player ? (double)[g_player duration] : 0.0;
        int playing = (g_player && [g_player isPlaying]) ? 1 : 0;
        pb_log("[music] shutdown track=%d target_volume=%.2f muted=%d disabled=%d playing=%d current_time=%.3f duration=%.3f path=%s\n",
               g_desired_track, g_target_volume, g_muted, g_disabled, playing, ct, dur,
               g_player_path[0] ? g_player_path : "(never loaded)");
        if (g_player) { [g_player stop]; g_player = nil; }
        g_desired_track = -999;
      }
    }
}