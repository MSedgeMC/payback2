/* gamepad_macos.m — native macOS gamepad input (GameController.framework).
 *
 * Native counterpart of web/translated/gamepad_controls.mjs, driving the
 * same virtual-contact model in main.c (which mirrors desktop_controls.mjs):
 *
 *   left stick + D-pad  -> move contact at [194,862], radii x=189 / y=207
 *                          (web TOUCH.move.center + MOVE_RADII)
 *   right stick         -> relative aim delta through the aim accumulator,
 *                          1.2 px/ms at full deflection, frame clamped to
 *                          64 ms (web PAD.AIM_SENSITIVITY / MAX_FRAME_MS)
 *   RT / R1 / A / X     -> fire contact at [1702,862] (web FIRE_BUTTONS are
 *                          RT+A at a 0.5 threshold; R1 and West/X added per
 *                          the native-gamepad brief)
 *   LT / L1             -> pad-owned aim button (opens the aim contact)
 *   Menu / Options      -> Android KEY_BACK (4) key down/up, the same code
 *                          window.m sends for Escape
 *
 * Stick vectors pass the web radial deadzone (PAD.DEADZONE = 0.15, with
 * rescaling of the remaining travel); D-pad directions add +-1 before the
 * vector is clamped to unit length, exactly like web leftVector(). Note the
 * brief said 0.18, but the web source of truth is 0.15 — web parity wins.
 *
 * Contact ownership lives in main.c (per-owner aim/fire masks, stick wins
 * over keys while deflected). This module only samples hardware (or the
 * synthetic test pad) once per guest present, via pb_gamepad_poll() from
 * main.c's eglSwapBuffers latency hook, so it works windowed and headless.
 *
 * Synthetic self-test: with PB_GAMEPAD_TEST set (any value except "0"),
 * init creates a real GCController via the macOS 10.15+
 * +[GCController controllerWithExtendedGamepad] factory and drives its
 * inputs with KVC setValue:forKey:@"value" (verified on the macOS 27 SDK:
 * thumbstick axes, dpad axes, triggers, shoulders, face buttons and Menu
 * are all mutable and read back, including derived dpad button states).
 * Synthetic controllers are NOT returned by +controllers, so the test pad
 * is polled explicitly. Without PB_GAMEPAD_TEST no synthetic controller is
 * ever created and only real connected controllers are polled.
 */
#import <Foundation/Foundation.h>
#import <GameController/GameController.h>
#include <math.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "pb.h"

enum { PB_KEY_BACK = 4 };  /* Android KEYCODE_BACK, matches main.c/window.m */

static const double PB_PAD_DEADZONE = 0.15;        /* web PAD.DEADZONE */
static const double PB_PAD_AIM_SENS = 1.2;         /* px/ms, web PAD.AIM_SENSITIVITY */
static const double PB_PAD_MAX_FRAME_MS = 64.0;    /* web PAD.MAX_FRAME_MS */
static const double PB_PAD_FIRE_THRESHOLD = 0.5;   /* web PAD.FIRE_THRESHOLD */
static const double PB_PAD_BUTTON_THRESHOLD = 0.5; /* web isPressed() default */

typedef struct {
    double lx, ly;   /* left thumbstick; GC yAxis: + = pushed up (forward) */
    double rx, ry;   /* right thumbstick; GC yAxis: + = pushed up */
    double lt, rt;   /* analog triggers */
    int a, b, x, y;  /* face buttons (South/East/West/North) */
    int lb, rb;      /* shoulders L1/R1 */
    int menu, options;
    int dup, ddown, dleft, dright;
    int extended;    /* 1 = GCExtendedGamepad profile, 0 = micro fallback */
} PbPadSnapshot;

static pthread_mutex_t g_pad_lock = PTHREAD_MUTEX_INITIALIZER;
static int g_inited;
static int g_test_mode;
static int g_pad_present;        /* a controller was seen on the last poll */
static double g_applied_sx, g_applied_sy;
static int g_applied_stick_active;
static int g_applied_fire, g_applied_aim_axis, g_applied_aim_btn, g_applied_menu;
static int g_reject_logged;
static long long g_last_poll_ms;
static int g_last_poll_valid;

/* Synthetic test pad (PB_GAMEPAD_TEST only). */
static GCController *g_synth;
static int g_synth_disconnected;
static long long g_test_t0_ms;
static int g_test_step = -1;

static long long pb_pad_mono_ms(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (long long)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

static double pb_pad_finite(double v) { return isfinite(v) ? v : 0; }

/* Web applyDeadzone(): radial, magnitude rescaled back to [0,1]. */
static void pb_pad_deadzone(double x, double y, double *ox, double *oy)
{
    x = pb_pad_finite(x);
    y = pb_pad_finite(y);
    double mag = hypot(x, y);
    if (mag <= PB_PAD_DEADZONE || mag == 0) { *ox = 0; *oy = 0; return; }
    double scaled = fmin(1.0, (mag - PB_PAD_DEADZONE) / (1.0 - PB_PAD_DEADZONE));
    *ox = (x / mag) * scaled;
    *oy = (y / mag) * scaled;
}

static int pb_pad_pressed(GCControllerButtonInput *btn, double threshold)
{
    return btn && pb_pad_finite(btn.value) >= threshold;
}

static void pb_pad_read_extended(GCExtendedGamepad *g, PbPadSnapshot *s)
{
    memset(s, 0, sizeof *s);
    s->extended = 1;
    s->lx = g.leftThumbstick.xAxis.value;
    s->ly = g.leftThumbstick.yAxis.value;
    s->rx = g.rightThumbstick.xAxis.value;
    s->ry = g.rightThumbstick.yAxis.value;
    s->lt = g.leftTrigger.value;
    s->rt = g.rightTrigger.value;
    s->a = pb_pad_pressed(g.buttonA, PB_PAD_BUTTON_THRESHOLD);
    s->b = pb_pad_pressed(g.buttonB, PB_PAD_BUTTON_THRESHOLD);
    s->x = pb_pad_pressed(g.buttonX, PB_PAD_BUTTON_THRESHOLD);
    s->y = pb_pad_pressed(g.buttonY, PB_PAD_BUTTON_THRESHOLD);
    s->lb = pb_pad_pressed(g.leftShoulder, PB_PAD_BUTTON_THRESHOLD);
    s->rb = pb_pad_pressed(g.rightShoulder, PB_PAD_BUTTON_THRESHOLD);
    s->menu = pb_pad_pressed(g.buttonMenu, PB_PAD_BUTTON_THRESHOLD);
    s->options = pb_pad_pressed(g.buttonOptions, PB_PAD_BUTTON_THRESHOLD);
    s->dup = pb_pad_pressed(g.dpad.up, PB_PAD_BUTTON_THRESHOLD);
    s->ddown = pb_pad_pressed(g.dpad.down, PB_PAD_BUTTON_THRESHOLD);
    s->dleft = pb_pad_pressed(g.dpad.left, PB_PAD_BUTTON_THRESHOLD);
    s->dright = pb_pad_pressed(g.dpad.right, PB_PAD_BUTTON_THRESHOLD);
}

/* Micro fallback: no sticks/triggers; D-pad axes feed the move vector,
 * A/X fire, Menu/Options pause. Digital dpad state derives from the axes. */
static void pb_pad_read_micro(GCMicroGamepad *m, PbPadSnapshot *s)
{
    memset(s, 0, sizeof *s);
    s->extended = 0;
    s->lx = m.dpad.xAxis.value;
    s->ly = m.dpad.yAxis.value;
    s->dup = pb_pad_pressed(m.dpad.up, PB_PAD_BUTTON_THRESHOLD);
    s->ddown = pb_pad_pressed(m.dpad.down, PB_PAD_BUTTON_THRESHOLD);
    s->dleft = pb_pad_pressed(m.dpad.left, PB_PAD_BUTTON_THRESHOLD);
    s->dright = pb_pad_pressed(m.dpad.right, PB_PAD_BUTTON_THRESHOLD);
    s->a = pb_pad_pressed(m.buttonA, PB_PAD_BUTTON_THRESHOLD);
    s->x = pb_pad_pressed(m.buttonX, PB_PAD_BUTTON_THRESHOLD);
    s->menu = pb_pad_pressed(m.buttonMenu, PB_PAD_BUTTON_THRESHOLD);
}

/* Release every pad-owned contact. Caller holds g_pad_lock. Idempotent:
 * main.c's per-owner masks make repeat calls harmless, and a held mouse
 * aim/fire contact survives a pad release. */
static void pb_pad_release(const char *reason)
{
    int had = g_applied_stick_active || g_applied_fire || g_applied_aim_axis ||
              g_applied_aim_btn || g_applied_menu;
    if (g_applied_menu) pb_input_key(1, PB_KEY_BACK);
    pb_gamepad_release_all();
    pb_log("[gamepad] released (%s) stick=%d fire=%d aimAxis=%d aimBtn=%d menu=%d\n",
           reason, g_applied_stick_active, g_applied_fire, g_applied_aim_axis,
           g_applied_aim_btn, g_applied_menu);
    g_applied_sx = g_applied_sy = 0;
    g_applied_stick_active = 0;
    g_applied_fire = 0;
    g_applied_aim_axis = 0;
    g_applied_aim_btn = 0;
    g_applied_menu = 0;
    g_last_poll_valid = 0;
    (void)had;
}

/* Apply one sampled snapshot. Caller holds g_pad_lock. */
static void pb_pad_apply(const PbPadSnapshot *s)
{
    /* Left stick + D-pad -> one vector, desktop convention (+y forward). */
    double raw_mag = hypot(pb_pad_finite(s->lx), pb_pad_finite(s->ly));
    double sx, sy;
    pb_pad_deadzone(s->lx, s->ly, &sx, &sy);
    double vx = sx + (s->dright ? 1 : 0) - (s->dleft ? 1 : 0);
    double vy = sy + (s->dup ? 1 : 0) - (s->ddown ? 1 : 0);
    double len = hypot(vx, vy);
    if (len > 1) { vx /= len; vy /= len; }
    int stick_active = (vx != 0 || vy != 0);
    int stick_changed = fabs(vx - g_applied_sx) > 1e-4 ||
                        fabs(vy - g_applied_sy) > 1e-4 ||
                        stick_active != g_applied_stick_active;
    if (stick_changed || stick_active) {
        pb_gamepad_set_stick(vx, vy);
        if (stick_changed)
            pb_log("[gamepad] move stick x=%.3f y=%.3f dpad(u=%d d=%d l=%d r=%d)\n",
                   vx, vy, s->dup, s->ddown, s->dleft, s->dright);
        g_applied_sx = vx;
        g_applied_sy = vy;
        g_applied_stick_active = stick_active;
    }
    if (raw_mag > 0.001 && raw_mag <= PB_PAD_DEADZONE && !stick_active) {
        if (!g_reject_logged) {
            pb_log("[gamepad] deadzone rejected mag=%.3f <= %.2f (no move contact)\n",
                   raw_mag, PB_PAD_DEADZONE);
            g_reject_logged = 1;
        }
    } else if (raw_mag <= 0.001 || raw_mag > PB_PAD_DEADZONE) {
        g_reject_logged = 0;
    }

    /* Right stick -> per-poll aim delta. GC yAxis up is +, screen y grows
     * downward, so a pushed-up stick yields a negative dy (web aimDelta). */
    double ax, ay;
    pb_pad_deadzone(s->rx, s->ry, &ax, &ay);
    long long now = pb_pad_mono_ms();
    double dt = 0;
    if (g_last_poll_valid) {
        dt = (double)(now - g_last_poll_ms);
        if (dt < 0) dt = 0;
        if (dt > PB_PAD_MAX_FRAME_MS) dt = PB_PAD_MAX_FRAME_MS;
    }
    if (ax != 0 || ay != 0) {
        double dx = ax * PB_PAD_AIM_SENS * dt;
        double dy = -ay * PB_PAD_AIM_SENS * dt;
        pb_gamepad_aim_axis(dx, dy);
        if (!g_applied_aim_axis)
            pb_log("[gamepad] aim axis engaged (sens=%.1f px/ms frame=%.0f ms)\n",
                   PB_PAD_AIM_SENS, PB_PAD_MAX_FRAME_MS);
        g_applied_aim_axis = 1;
    } else if (g_applied_aim_axis) {
        pb_gamepad_aim_axis_end();
        g_applied_aim_axis = 0;
        pb_log("[gamepad] aim axis ended (right stick centred)\n");
    }
    g_last_poll_ms = now;
    g_last_poll_valid = 1;

    /* LT / L1 -> aim button (pad-owned aim contact). */
    int aim_btn = pb_pad_finite(s->lt) >= PB_PAD_BUTTON_THRESHOLD || s->lb;
    if (aim_btn != g_applied_aim_btn) {
        pb_gamepad_set_aim_button(aim_btn);
        pb_log("[gamepad] aim button (LT/L1) %s\n", aim_btn ? "pressed" : "released");
        g_applied_aim_btn = aim_btn;
    }

    /* Fire: RT (analog >= 0.5), R1, A (South) or X (West). */
    int fire = pb_pad_finite(s->rt) >= PB_PAD_FIRE_THRESHOLD || s->rb || s->a || s->x;
    if (fire != g_applied_fire) {
        pb_gamepad_set_fire(fire);
        pb_log("[gamepad] fire %s (rt=%.2f r1=%d a=%d x=%d)\n",
               fire ? "pressed" : "released", pb_pad_finite(s->rt), s->rb, s->a, s->x);
        g_applied_fire = fire;
    }

    /* Menu / Options -> KEY_BACK edge pairs. */
    int menu = s->menu || s->options;
    if (menu && !g_applied_menu) {
        pb_input_key(0, PB_KEY_BACK);
        pb_log("[gamepad] menu -> KEY_BACK(%d) down\n", PB_KEY_BACK);
    } else if (!menu && g_applied_menu) {
        pb_input_key(1, PB_KEY_BACK);
        pb_log("[gamepad] menu -> KEY_BACK(%d) up\n", PB_KEY_BACK);
    }
    g_applied_menu = menu;
}

/* ---- synthetic test pad ---------------------------------------------------
 * Steps are a function of elapsed time since the first poll (deterministic
 * sequence, each step held long enough for many guest presents):
 *   0 idle | 1 deadzone (lx=0.10) | 2 move (lx=0.9) | 3 dpad right |
 *   4 right-stick aim | 5 RT+LT | 6 menu | 7 stick+A held | 8 disconnect */
static void pb_pad_synth_set(id element, double v)
{
    if (!element) return;
    @try { [element setValue:@(v) forKey:@"value"]; }
    @catch (NSException *e) { (void)e; }
}

static void pb_pad_synth_apply_step(GCExtendedGamepad *g, int step)
{
    /* Zero everything first so each step is a complete pad state. */
    pb_pad_synth_set(g.leftThumbstick.xAxis, 0);
    pb_pad_synth_set(g.leftThumbstick.yAxis, 0);
    pb_pad_synth_set(g.rightThumbstick.xAxis, 0);
    pb_pad_synth_set(g.rightThumbstick.yAxis, 0);
    pb_pad_synth_set(g.dpad.xAxis, 0);
    pb_pad_synth_set(g.dpad.yAxis, 0);
    pb_pad_synth_set(g.buttonA, 0);
    pb_pad_synth_set(g.buttonB, 0);
    pb_pad_synth_set(g.buttonX, 0);
    pb_pad_synth_set(g.buttonY, 0);
    pb_pad_synth_set(g.leftShoulder, 0);
    pb_pad_synth_set(g.rightShoulder, 0);
    pb_pad_synth_set(g.leftTrigger, 0);
    pb_pad_synth_set(g.rightTrigger, 0);
    pb_pad_synth_set(g.buttonMenu, 0);

    switch (step) {
        case 1: pb_pad_synth_set(g.leftThumbstick.xAxis, 0.10); break;
        case 2: pb_pad_synth_set(g.leftThumbstick.xAxis, 0.9); break;
        case 3: pb_pad_synth_set(g.dpad.xAxis, 1.0); break;
        case 4:
            pb_pad_synth_set(g.rightThumbstick.xAxis, 0.9);
            pb_pad_synth_set(g.rightThumbstick.yAxis, 0.3);
            break;
        case 5:
            pb_pad_synth_set(g.rightTrigger, 1.0);
            pb_pad_synth_set(g.leftTrigger, 1.0);
            break;
        case 6: pb_pad_synth_set(g.buttonMenu, 1.0); break;
        case 7:
            pb_pad_synth_set(g.leftThumbstick.xAxis, 0.9);
            pb_pad_synth_set(g.buttonA, 1.0);
            break;
        default: break;
    }
}

static int pb_pad_synth_step_for(double elapsed_s)
{
    if (elapsed_s < 1.0) return 0;
    if (elapsed_s < 2.5) return 1;
    if (elapsed_s < 4.0) return 2;
    if (elapsed_s < 5.0) return 3;
    if (elapsed_s < 6.5) return 4;
    if (elapsed_s < 7.5) return 5;
    if (elapsed_s < 8.5) return 6;
    if (elapsed_s < 10.0) return 7;
    return 8;
}

static const char *pb_pad_synth_step_name(int step)
{
    switch (step) {
        case 0: return "idle";
        case 1: return "deadzone lx=0.100";
        case 2: return "move lx=0.900";
        case 3: return "dpad right";
        case 4: return "aim right stick";
        case 5: return "fire RT + aim-button LT";
        case 6: return "menu KEY_BACK";
        case 7: return "hold stick+A (pre-disconnect)";
        case 8: return "disconnect while held";
        default: return "?";
    }
}

/* Advance the synthetic script; returns YES while the synth pad is present. */
static BOOL pb_pad_synth_advance(void)
{
    if (!g_synth || g_synth_disconnected) return NO;
    GCExtendedGamepad *g = g_synth.extendedGamepad;
    if (!g) return NO;
    long long now = pb_pad_mono_ms();
    if (!g_test_t0_ms) g_test_t0_ms = now;
    double elapsed = (double)(now - g_test_t0_ms) / 1000.0;
    int step = pb_pad_synth_step_for(elapsed);
    /* Menu step: press for the first half, release for the second. */
    if (step == 6 && elapsed >= 8.0) step = 60;
    if (step != g_test_step) {
        int logical = (step == 60) ? 6 : step;
        pb_log("[gamepad] TEST step%d %s (t=%.1fs)\n", logical,
               pb_pad_synth_step_name(logical), elapsed);
        if (step == 8) {
            g_synth_disconnected = 1;
            g_pad_present = 0;
            pb_pad_release("synthetic-disconnect");
            pb_log("[gamepad] TEST complete\n");
            g_test_step = step;
            return NO;
        }
        pb_pad_synth_apply_step(g, logical);
        if (step == 60) pb_pad_synth_set(g.buttonMenu, 0);
        g_test_step = step;
    }
    return YES;
}

/* ---- connect/disconnect observers -----------------------------------------
 * Notifications are logged and, on disconnect, release pad contacts at
 * once; the per-poll path below detects absence independently, so cleanup
 * does not depend on run-loop delivery (headless has no NSRunLoop). */
@interface PbPadObserver : NSObject
- (void)pbPadConnected:(NSNotification *)note;
- (void)pbPadDisconnected:(NSNotification *)note;
@end

@implementation PbPadObserver
- (void)pbPadConnected:(NSNotification *)note
{
    GCController *c = note.object;
    const char *vn = c.vendorName.UTF8String;
    pb_log("[gamepad] connected notification vendor=%s controllers=%lu\n",
           vn ? vn : "(null)", (unsigned long)[GCController controllers].count);
}
- (void)pbPadDisconnected:(NSNotification *)note
{
    GCController *c = note.object;
    const char *vn = c.vendorName.UTF8String;
    pb_log("[gamepad] disconnected notification vendor=%s\n", vn ? vn : "(null)");
    pthread_mutex_lock(&g_pad_lock);
    pb_pad_release("notification-disconnect");
    pthread_mutex_unlock(&g_pad_lock);
}
@end

void pb_gamepad_init(void)
{
    if (g_inited) return;
    g_inited = 1;
    const char *test_env = getenv("PB_GAMEPAD_TEST");
    g_test_mode = test_env && strcmp(test_env, "0") != 0;
    @autoreleasepool {
        PbPadObserver *observer = [[PbPadObserver alloc] init];
        NSNotificationCenter *center = [NSNotificationCenter defaultCenter];
        [center addObserver:observer selector:@selector(pbPadConnected:)
                       name:GCControllerDidConnectNotification object:nil];
        [center addObserver:observer selector:@selector(pbPadDisconnected:)
                       name:GCControllerDidDisconnectNotification object:nil];
        pb_log("[gamepad] init controllers=%lu test=%d deadzone=%.2f\n",
               (unsigned long)[GCController controllers].count, g_test_mode,
               PB_PAD_DEADZONE);
        if (g_test_mode) {
            g_synth = [[GCController controllerWithExtendedGamepad] retain];
            if (g_synth && g_synth.extendedGamepad) {
                const char *vn = g_synth.vendorName.UTF8String;
                pb_log("[gamepad] synthetic controller created via "
                       "controllerWithExtendedGamepad vendor=%s "
                       "(0=%s/poll explicit, not in +controllers)\n",
                       vn ? vn : "(null)",
                       [[GCController controllers] containsObject:g_synth] ? "yes" : "no");
            } else {
                pb_log("[gamepad] synthetic controller creation FAILED\n");
            }
        }
    }
}

void pb_gamepad_poll(void)
{
    if (!g_inited) pb_gamepad_init();
    pthread_mutex_lock(&g_pad_lock);
    @autoreleasepool {
        PbPadSnapshot snap;
        int found = 0;
        int have_micro = 0;
        PbPadSnapshot micro_snap;
        memset(&micro_snap, 0, sizeof micro_snap);

        if (g_test_mode && g_synth && !g_synth_disconnected &&
            pb_pad_synth_advance()) {
            pb_pad_read_extended(g_synth.extendedGamepad, &snap);
            found = 1;
        }
        if (!found) {
            for (GCController *c in [GCController controllers]) {
                if (c.extendedGamepad) {
                    pb_pad_read_extended(c.extendedGamepad, &snap);
                    found = 1;
                    break;
                }
                if (c.microGamepad && !have_micro) {
                    pb_pad_read_micro(c.microGamepad, &micro_snap);
                    have_micro = 1;
                }
            }
            if (!found && have_micro) { snap = micro_snap; found = 1; }
        }

        if (!found) {
            if (g_pad_present || g_applied_stick_active || g_applied_fire ||
                g_applied_aim_axis || g_applied_aim_btn || g_applied_menu) {
                pb_log("[gamepad] disconnect: no controller on poll\n");
                pb_pad_release("disconnect");
            }
            g_pad_present = 0;
            pthread_mutex_unlock(&g_pad_lock);
            return;
        }

        int was_present = g_pad_present;
        g_pad_present = 1;
        pb_pad_apply(&snap);
        if (!was_present)
            pb_log("[gamepad] poll active extended=%d\n", snap.extended);

        /* Synthetic disconnect edge: pb_pad_synth_advance already released
         * pad contacts before returning NO above; if a real pad took over
         * the poll just applied its (centred) snapshot on top, which is a
         * clean no-op. Nothing further to do. */
    }
    pthread_mutex_unlock(&g_pad_lock);
}
