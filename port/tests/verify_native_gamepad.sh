#!/bin/bash
# verify_native_gamepad.sh - prove native macOS GameController parity with
# the web gamepad layer (web/translated/gamepad_controls.mjs).
#
# The guest sees the exact same virtual contacts as on web: left stick +
# D-pad drive the move contact at [194,862] with radii x=189/y=207 behind
# the web radial deadzone (0.15, rescaled), the right stick feeds relative
# aim deltas at 1.2 px/ms, RT/R1/A/X fire at [1702,862], LT/L1 hold the aim
# contact, and Menu/Options send Android KEY_BACK (4). This gate drives a
# REAL synthetic GCExtendedGamepad (via +[GCController
# controllerWithExtendedGamepad], macOS 10.15+) through the deterministic
# PB_GAMEPAD_TEST script in gamepad_macos.m and fails unless:
#
#   1. the synthetic controller is created and polled (it is not returned
#      by +[GCController controllers], so polling must include it);
#   2. a 0.100 left-stick deflection stays inside the deadzone and emits
#      zero move-contact motion events;
#   3. stick (x=361), D-pad (x=383), right-stick aim (id=1), RT fire
#      (id=2 at [1702,862]), LT aim button and Menu KEY_BACK down/up all
#      reach the guest JNI input natives (PB_INPUT_LOG "-> 1");
#   4. a simulated disconnect while stick+fire are held releases both
#      pad-owned contacts and nothing reopens afterwards (no stuck pad);
#   5. a default run without PB_GAMEPAD_TEST creates zero synthetic
#      controllers and logs only the real-controller init line.
#
# Every pbnative run is PB_HEADLESS=1: this script never opens a window.
# Usage: PB_HEADLESS=1 port/tests/verify_native_gamepad.sh   (exit 0 = pass)
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PORT="$ROOT/port"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

say() { printf '\n== %s\n' "$*"; }
fail() { printf 'GAMEPAD-FAIL: %s\n' "$*"; exit 1; }
want() { grep -q "$1" "$2" || fail "expected pattern not in $2: $1"; }
want_re() { grep -Eq "$1" "$2" || fail "expected pattern not in $2: $1"; }

say "build"
make -C "$PORT" -s pbnative || fail "build"

run_case() {             # $1 = label, $2 = hold, rest = extra env assignments
    local label="$1" hold="$2"; shift 2
    local log="$WORK/$label.log"
    mkdir -p "$WORK/data-$label"
    ( cd "$ROOT" && env -i PATH="$PATH" HOME="$HOME" \
        PB_HEADLESS=1 PB_ASSETS="$ROOT/web/assets" \
        PB_DATA_DIR="$WORK/data-$label" PB_HOLD="$hold" \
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
    if grep -Eq "Segmentation fault|Abort trap|Bus error|GAMEPAD-FAIL" "$1"; then
        fail "crash marker in $1"
    fi
}

# ---- case 1: synthetic PB_GAMEPAD_TEST sequence ---------------------------
say "synthetic gamepad sequence (PB_GAMEPAD_TEST=1)"
run_case test 18 PB_GAMEPAD_TEST=1 PB_INPUT_LOG=1 \
    || fail "synthetic run exit code"
LOG="$WORK/test.log"
check_no_crash "$LOG"

want "synthetic controller created via controllerWithExtendedGamepad" "$LOG"
want "deadzone rejected mag=0.100" "$LOG"

# Between the step1 (deadzone) and step2 markers there must be no move
# contact (id=0) motion event at all.
awk '/TEST step1/{s=1} /TEST step2/{s=0} s && /\[input\] motion/ && /id=0 /{bad=1} END{exit bad}' "$LOG" \
    || fail "deadzone deflection emitted a move contact"

want "move stick x=0.882" "$LOG"
want_re "motion action=0 .*id=0 x=194\\.0 y=862\\.0 -> 1" "$LOG"
want_re "motion action=2 .*id=0 x=361\\.0 y=862\\.0 -> 1" "$LOG"
want "dpad(u=0 d=0 l=0 r=1)" "$LOG"
want_re "motion action=2 .*id=0 x=383\\.0 y=862\\.0 -> 1" "$LOG"

want "aim axis engaged" "$LOG"
want_re "motion action=0 .*id=1 x=1734\\.0 y=678\\.0 -> 1" "$LOG"

want "aim button (LT/L1) pressed" "$LOG"
want "fire pressed (rt=1.00" "$LOG"
want_re "motion action=.*id=2 x=1702\\.0 y=862\\.0 -> 1" "$LOG"

want "menu -> KEY_BACK(4) down" "$LOG"
want_re "\[input\] key action=0 code=4" "$LOG"
want_re "\[input\] key action=1 code=4" "$LOG"

# Guest JNI consumed the pad traffic (not dropped on a null native).
want_re "motion action=2 .* -> 1" "$LOG"

# Disconnect while stick (step7) + fire (A) are held: both pad-owned
# contacts come up, and no pad contact reopens afterwards.
want "released (synthetic-disconnect) stick=1 fire=1" "$LOG"
awk '/TEST step8/{s=1; next} s && /\[input\] motion/{print}' "$LOG" > "$WORK/after-disconnect.log"
want_re "motion action=6 .*id=0 " "$WORK/after-disconnect.log"
want_re "motion action=1 .*id=2 " "$WORK/after-disconnect.log"
if grep -Eq "motion action=(0|2) " "$WORK/after-disconnect.log"; then
    fail "pad contact reopened after disconnect (stuck contact)"
fi
want "TEST complete" "$LOG"

say "synthetic sequence PASS"

# ---- case 2: default run creates no synthetic controller ------------------
say "default run (no PB_GAMEPAD_TEST)"
run_case default 5 || fail "default run exit code"
LOG="$WORK/default.log"
check_no_crash "$LOG"
want_re "\[gamepad\] init controllers=[0-9]+ test=0" "$LOG"
if grep -q "synthetic controller created" "$LOG"; then
    fail "default run created a synthetic controller"
fi
if grep -q "TEST step" "$LOG"; then
    fail "default run executed synthetic test steps"
fi

say "default run PASS"
printf '\nGAMEPAD-PASS: native GameController mapping, deadzone, JNI delivery and disconnect release verified (headless, synthetic pad; no physical pad exercised)\n'