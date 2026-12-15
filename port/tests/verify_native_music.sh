#!/bin/bash
# verify_native_music.sh - prove native macOS music parity with the web bridge.
#
# The guest reaches the Android activity's music player through JNI
# (ANDROID_startMusic(I)V / ANDROID_stopMusic()V, CallVoidMethodV slot 62)
# and rebuilds its playlist list from ANDROID_getNumPlaylists /
# ANDROID_getPlaylistName / ANDROID_getPlaylistId /
# ANDROID_getPlaylistsUpdated / ANDROID_getReadPermissionProcessed and
# HW_IsPlaylistPermissionGranted.  Port jni_env.c used to answer all of
# these with the generic zero, so native macOS silently dropped every
# music call and the OPTIONS -> Music selector never showed the host
# playlist.  This gate fails that implementation and passes only when:
#
#   1. the host playlist is synthesised exactly as on web
#      (count=1, "Payback music", id=1, permission granted), so the guest
#      list is [stop, all device songs, "Payback music"];
#   2. a clean boot calls stopMusic once and never starts music;
#   3. real PB_TAP input drives OPTIONS -> Music playlist -> "Payback music"
#      (two right-arrow clicks: NONE -> ALL -> Payback music), proving the
#      guest cycled through the synthesised list: the ALL step logs the
#      unsupported track -1 warning, the Payback music step starts Java
#      track 0 at the Android playlist volume 0.20 (not the bundled
#      track -2 volume 1.0, PaybackActivity.java:2068-2077);
#   4. a real AVAudioPlayer loads web/audio/music.m4a, loops, reports
#      playing, and its position has advanced by shutdown;
#   5. headless runs are hardware-muted (target volume stays inspectable
#      in the logs, hardware_volume=0.000) so automated runs never make
#      noise on the user's speakers;
#   6. BIDIRECTIONAL: PB_AUDIO=0 keeps the request in the log
#      (target_volume=0.20, disabled=1) but loads/plays nothing, exactly
#      like the OpenSL shim's silent mode and the web bridge's
#      enabled:false.
#
# Every pbnative run is PB_HEADLESS=1: this script never opens a window.
# Usage: PB_HEADLESS=1 port/tests/verify_native_music.sh   (exit 0 = pass)
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PORT="$ROOT/port"
HOLD_ON="${PB_MUSIC_HOLD:-24}"
HOLD_OFF="${PB_MUSIC_HOLD_OFF:-20}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

say() { printf '\n== %s\n' "$*"; }
fail() { printf 'MUSIC-FAIL: %s\n' "$*"; exit 1; }

[ -f "$ROOT/web/audio/music.m4a" ] || fail "bundled track missing: $ROOT/web/audio/music.m4a"

say "build"
make -C "$PORT" -s pbnative || fail "build"

# Taps (1920x1080): dismiss the welcome screen, open OPTIONS from the main
# menu (1660,340), then click the Music playlist row's right arrow
# (1860,475) twice: NONE -> ALL device songs -> "Payback music".
TAPS="6:960:540,9:1660:340,12:1860:475,13:1860:475"

run_case() {             # $1 = label, $2 = hold, rest = extra env assignments
    local label="$1" hold="$2"; shift 2
    local log="$WORK/$label.log"
    mkdir -p "$WORK/data-$label"
    ( cd "$ROOT" && env -i PATH="$PATH" HOME="$HOME" \
        PB_HEADLESS=1 PB_ASSETS="$ROOT/web/assets" \
        PB_DATA_DIR="$WORK/data-$label" PB_HOLD="$hold" PB_TAP="$TAPS" \
        "$@" \
        timeout $((hold + 40)) ./port/pbnative web/engine/libpayback2.so engine \
        >"$log" 2>&1 )
    local rc=$?
    if [ $rc -ne 0 ]; then
        echo "--- $label exit $rc; tail of log ---"; tail -20 "$log"
    fi
    return $rc
}

check_no_crash() {
    grep -q "Segmentation fault\|Abort trap\|Bus error" "$1" \
        && fail "$2: crash in log"
}

say "case 1: OPTIONS -> Music -> Payback music plays track 0 at 0.20, muted"
run_case on "$HOLD_ON" PB_MUSIC_HEADLESS_MUTE=1 || fail "enabled run did not exit 0"
LOG="$WORK/on.log"
check_no_crash "$LOG" "case1"

grep -q '\[music\] host playlist synthesized: count=1 name="Payback music" id=1 permission=granted' "$LOG" \
    || fail "host playlist was not synthesised (getNumPlaylists/getPlaylistName/Id surface)"
grep -q '\[music\] stopMusic: stopped+rewound' "$LOG" \
    || fail "clean boot never called stopMusic"
grep -q '\[music\] WARNING unsupported track -1 ' "$LOG" \
    || fail "first Music-row click did not cycle NONE -> ALL (track -1): guest list not built"
grep -q '\[music\] AVAudioPlayer loaded .*audio/music\.m4a (duration=.* loops=-1)' "$LOG" \
    || fail "AVAudioPlayer did not load web/audio/music.m4a looping"
grep -q '\[music\] startMusic track=0 target_volume=0\.20 hardware_volume=0\.000 muted=1 playing=1 ' "$LOG" \
    || fail "guest did not select host playlist: expected startMusic track=0 target_volume=0.20 muted playing=1"
grep -q '\[music\] startMusic track=0 .*target_volume=1\.00' "$LOG" \
    && fail "playlist track 0 played at the bundled-track volume 1.0 (the web +13.98 dB bug)"

python3 - "$LOG" <<'PY' || fail "shutdown/current_time/order assertions failed (see above)"
import re, sys
text = open(sys.argv[1]).read()
shutdown = re.findall(r"\[music\] shutdown track=(\S+) target_volume=(\S+) muted=(\S+) disabled=(\S+) playing=(\S+) current_time=([0-9.]+) duration=([0-9.]+)", text)
assert shutdown, "no [music] shutdown summary (pb_music_shutdown not called from pb_graceful_exit)"
track, vol, muted, disabled, playing, ct, dur = shutdown[-1]
assert track == "0", f"shutdown track={track}, expected 0 (host playlist)"
assert vol == "0.20", f"shutdown target_volume={vol}, expected 0.20"
assert muted == "1" and disabled == "0", f"shutdown muted={muted} disabled={disabled}, expected muted=1 disabled=0"
assert playing == "1", f"shutdown playing={playing}, expected 1"
assert float(ct) > 5.0, f"AVAudioPlayer position did not advance: current_time={ct}s"
assert float(dur) > 60.0, f"unexpected bundled duration {dur}s"
stop = text.index("[music] stopMusic")
start = text.index("[music] startMusic track=0")
assert stop < start, "boot stopMusic must precede the playlist startMusic"
print(f"PASS case1: track=0 target_volume=0.20 muted hardware, position advanced to {ct}s of {dur}s at shutdown")
PY

say "case 2: PB_AUDIO=0 logs the request but loads/plays nothing"
run_case off "$HOLD_OFF" PB_AUDIO=0 || fail "disabled run did not exit 0"
LOG="$WORK/off.log"
check_no_crash "$LOG" "case2"

grep -q '\[music\] host playlist synthesized' "$LOG" \
    || fail "disabled run: host playlist was not synthesised"
grep -q '\[music\] startMusic track=0 target_volume=0\.20 disabled=1 (PB_AUDIO=0): not loaded/played' "$LOG" \
    || fail "disabled run: startMusic track/vol was not logged as disabled"
grep -q 'AVAudioPlayer loaded' "$LOG" \
    && fail "disabled run: AVAudioPlayer was loaded despite PB_AUDIO=0"
grep -q '\[music\] startMusic track=0 .*playing=1' "$LOG" \
    && fail "disabled run: music played despite PB_AUDIO=0"
grep -q '\[music\] shutdown .*disabled=1 playing=0 current_time=0\.000' "$LOG" \
    || fail "disabled run: shutdown summary does not show a silent, never-loaded player"
echo "PASS case2: PB_AUDIO=0 kept track 0 at target_volume=0.20 in the log, loaded/played nothing"

printf '\nNATIVE-MUSIC PASS: playlist synthesised, boot stopMusic, OPTIONS->Payback music track 0 @ 0.20 muted+playing+advancing, PB_AUDIO=0 silent\n'