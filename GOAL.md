# 100% completion goal list

Plain-English checklist of everything that must be true before this port can be
called 100% complete. Consolidated from [PLAN.md](PLAN.md) (backlog, IDs +
acceptance criteria) and [docs/PORTING_ROADMAP.md](docs/PORTING_ROADMAP.md)
(definition of 100%, target matrix, milestones P0–P9). Those two files stay
authoritative for status/evidence — this file is the readable roll-up.
Update both together when an item closes.

Status tags: `COMPLETE` · `PASS (SCOPED)` (works in the tested setup only) ·
`IN PROGRESS` · `BLOCKED` · `NOT STARTED`.
A box is ticked only when that line is **fully** done. A scoped pass is real
progress, but the box stays unticked until the remaining gap closes.

## What "100%" means (from the roadmap)

- Every in-scope feature passes its acceptance test on **every** declared target:
  native macOS, web desktop Chrome, Android Chrome on real hardware,
  iOS Safari on real hardware.
- No known data-loss, crash, deadlock, memory-safety, or major
  gameplay/render/audio/input defect remains.
- Saves work both ways: read an existing save **and** write/reload a changed one.
- Performance/memory stay within documented budgets on representative low-end hardware.
- A clean checkout builds and runs everything with documented setup.
- Unavailable original services are explicitly scoped out — never faked as working.

## Scoreboard by target (PORTING_ROADMAP target matrix)

| Feature | Native macOS | Web desktop | Android (real phone) | iPhone/iPad (real) |
|---|---|---|---|---|
| Boot + enter gameplay | PASS (SCOPED) | PASS (SCOPED) | NOT STARTED | NOT STARTED |
| Graphics/assets | PASS (SCOPED) | IN PROGRESS | NOT STARTED | NOT STARTED |
| Keyboard/mouse | PASS (SCOPED) | PASS (SCOPED) | NOT STARTED | NOT STARTED |
| Touch | — | PASS (SCOPED, emulated) | NOT STARTED | NOT STARTED |
| Gamepad | PASS (SCOPED, simulated) | PASS (SCOPED, simulated) | NOT STARTED | NOT STARTED |
| Audio | PASS (SCOPED) | IN PROGRESS | NOT STARTED | NOT STARTED |
| Save read/write | PASS (SCOPED) | PASS (SCOPED) | NOT STARTED | NOT STARTED |
| Lifecycle/background | IN PROGRESS | PASS (SCOPED, desktop headless) | NOT STARTED | NOT STARTED |
| Performance/stability | IN PROGRESS | IN PROGRESS | NOT STARTED | NOT STARTED |
| Multiplayer (Photon) | NOT STARTED | NOT STARTED | NOT STARTED | NOT STARTED |

---

## 1. Foundations — build it, test it, trust it

- [x] Coverage harness reproducible from the repo (`F0.3` COMPLETE)
- [x] Agent documentation set complete and consistent (`F0.4` COMPLETE)
- [x] Pinned-artifact discipline: shipped `scene.wasm` hash re-verified after every instrumented run (`F0.5` COMPLETE)
- [x] Execution paths identified (native ARM64 + browser WASM) (P0)
- [x] Feature inventory built from real menus/settings/modes/APIs (P0/P7)
- [ ] Clean-clone build path on all hosts (`F0.1` PASS (SCOPED) — mobile/other hosts, uncached `npm ci` still untested)
- [ ] Baseline test suite as a formal gate (`F0.2` PASS (SCOPED) locally; needs to hold everywhere)

## 2. Engine correctness — translated code behaves like the original

- [x] Native ARM64 engine runs on Apple Silicon; WASM pipeline builds the browser scene (P1)
- [x] Core boot/relocation/JNI/thread/guest-memory regression checks exist (P1)
- [x] Never-executed code triaged and named (`W1.5` COMPLETE — D9i save hypothesis falsified with evidence)
- [x] Recompute translation-form coverage against the pinned binary (P1) — `COMPLETE` for recomputation bullet: 675,473/675,875 (99.941%) lower cleanly, 402 (0.059%) trap; see [Wave 12 record](docs/verification/WAVE12_2026-12-15.md) §1
- [x] Close remaining instruction forms; prove semantic edge cases with differential tests (P1) — census 402 traps -> **15 intentional traps** remain by design (10× `brk` explicit trap + FEAT_GCS `mrs`/`sys`/`sysl`×2 + FEAT_MTE `stg`); 377 `scene_fp` NEON/FP forms + 10 generic-scalar forms lowered, differential proof fp_sem 147 PASS (native-arm64 oracle) / scalar 42 PASS / fp roots 0 unsupported; see [Wave 13 record](docs/verification/WAVE13_2026-12-15.md) §1 (Wave-12 §1 census superseded on trap count)
- [ ] Audit undefined behaviour, atomics, alignment, exceptions/signals, thread scheduling under sustained play (P1) — `PASS (SCOPED)` in PLAN (Wave-13 §2): D1 LL/SC no-yield scan fixed, D2 LSE implemented (no longer load-bearing on `getauxval==0`), D3 `dl_iterate_phdr->0` parity + SP slot-bounds/alignment guard (`SceneStackOverflowError`) landed; div-by-zero/INT_MIN, FP trunc_sat, shifts, W-zeroing, unaligned, mutex/condvar atomicity proven safe. Residuals: unwinder `mrs`/`sys`/`stg` still trap if a throw ever fires (latent), SP guard boundary-only (no guard page), cooperative single-realm atomicity assumption — box stays unticked; see [Wave 13 record](docs/verification/WAVE13_2026-12-15.md) §2
- [ ] Remaining reachable coverage (`W1.6` IN PROGRESS) — ranked leftovers (Wave-11 read-only assessment; see [Wave 11 record](docs/verification/WAVE11_2026-12-15.md) §4):
  - [ ] `cov_168d68` -> `cov_172dc0` -> `cov_134d78` -> `cov_22b43c` -> `cov_1ad1c8` (finished race results) -> `cov_193360`/`cov_193f90` (timing-closed; formal reclassification pending) — Wave-12 gate watch (`w16_wave12`): `cov_168d68` blocked only on conjunct 3 `[0x1563d00] < threshold(obj+0x1633)` on default Brawl (max type=5..6, `g=6>=3`); `cov_22b43c` mode `[*0x145d618+4]==3`/`5..7` and `cov_134d78` entry `+4 == -2` share writer `0x1c38bc` → non-default PLAY rows next probe (see [Wave 12 record](docs/verification/WAVE12_2026-12-15.md) §7) — Wave-13: `bucket_report.md` corrected to 25 fn / 24,866 instructions (39-line diff, reconciled notes); Node PLAY-mode probe inconclusive (attract-autoplay confound: no-input control enters match, taps indistinguishable — hypothesis neither confirmed nor falsified); built-in-browser Story entry observed `mode=-1`; `W1.6` stays IN PROGRESS (see [Wave 13 record](docs/verification/WAVE13_2026-12-15.md) §10)
- [x] Group B image decoders classified asset-absent (all 291 shipped records are format 10; variants unreachable in this build)
- [x] `cov_187920` classified unreachable-by-design ([0x1563d28] bootstrap paradox, confirmed with a genuine Android save)

## 3. Platform compatibility — Android APIs, lifecycle, surfaces

- [x] Core JNI/GameActivity + input lifecycle bridges exist (P2)
- [x] GLES/EGL, assets, OpenSL represented on both hosts (P2)
- [x] Guest API inventory + implemented/unsupported/service classification (P2, R4.3 scope)
- [ ] Full lifecycle matrix: pause/resume, focus loss, surface recreation, audio focus, storage permission, back navigation (P2) — desktop pieces pass scoped; whole matrix open
- [ ] Every JNI/Android path the game modes/settings actually use, closed or proven unreachable (P2)

## 4. Web desktop completeness (Chrome) — closest target

- [x] Save serializer identified and driven end-to-end (`W1.2` COMPLETE)
- [ ] Save write/read `COMPLETE` (`W1.1` PASS (SCOPED)): checksum algorithm/strict validation proven + all 260 clean-default diff bytes vs Android mapped with zero port serializer bugs (Wave-12 §6; dynamic stale-vs-recomputed checksum gate 6/6); remaining only physical-hardware cross-load and immediate-unload debounce window (emulator cross-load already passes for tested boots)
- [ ] In-match music `COMPLETE` (`W1.3` PASS (SCOPED)): in-race continuity now live-proven scoped (Wave-14 §2 — OPTIONS->Music "Payback music" requested [-1,0] track 0 volume=targetVolume=0.2 loop=true played=1, persisted across reload; Story entry guest `requested:[0]`, playing continuously across 3 samples/6s in-match playCalls/pauseCalls stable 1/0, presents ~51/s); real-speaker audibility + iOS unlock still open (iOS lives under §5) — box stays unticked; see [Wave 14 record](docs/verification/WAVE14_2026-12-15.md) §2
- [ ] Match entry under throttling `COMPLETE` (`W1.4` PASS (SCOPED)): slow-device CPU-throttled stall is guest decode work → see F1 in §7
- [ ] Visual acceptance gate passes (`W1.7` **BLOCKED**): capture the missing `how_to_play` reference, get user approval of all 8 references, run the strict gate — do not weaken it

## 5. Native macOS parity

- [ ] Playable campaign `COMPLETE` (`N2.1` PASS (SCOPED)): repeat clean build + full regression route
- [ ] GL contract `COMPLETE` (`N2.2` PASS (SCOPED))
- [ ] Audio contract `COMPLETE` (`N2.3` PASS (SCOPED)): graceful-exit OpenSL shutdown regression fixed (Wave-12 §3) + native music parity landed — `ANDROID_startMusic`/`stopMusic` + playlist JNI via `AVAudioPlayer` (`port/src/music_macos.m`, volumes 1.0/0.2, headless `verify_native_music.sh` PASS track 0 @0.20 position +11.887s `PB_AUDIO=0` silent; Wave-13 §6); in-match audio correctness + real-device-sink validation remain open
- [ ] Save round-trip `COMPLETE` (`N2.4` PASS (SCOPED)): named setting now proven — decrypted OPTIONS->Music `P[0x40]` `0->2->2` across reload, v47 checksum on every save, `verify_native_save.sh` 11 boots PASS, `window.m` terminate->shared-flush audit clean (Wave-13 §8); real visible-window close still open (headless only)
- [ ] Reproducibility `COMPLETE` (`N2.5` PASS (SCOPED))
- [ ] Native gamepad support (`PASS (SCOPED, simulated)` — `GameController.framework` in `port/src/gamepad_macos.m`, web-exact deadzone 0.15, synthetic `verify_native_gamepad.sh` PASS: deadzone reject, stick/dpad/aim/fire/menu JNI delivery, disconnect release; Wave-13 §7) — physical pad open, box stays unticked
- [ ] macOS compatibility across supported OS versions + clean installs (P8)

## 6. Mobile browsers — real phones, nothing assumed

- [ ] Android Chrome on physical hardware: boots, plays, touch controls work (`M3.1` NOT STARTED)
- [ ] iOS Safari/WebKit on physical hardware: boots, plays (`M3.2` NOT STARTED)
- [ ] Audio unlocks after first tap on both mobile browsers (`M3.3` NOT STARTED)
- [ ] Memory/performance within budget on representative low-end devices (`M3.4` NOT STARTED)
- [ ] Lifecycle/background recovery on mobile hardware (`M3.5` IN PROGRESS — desktop half passes scoped)

## 7. Performance — the user-visible one

- [ ] F1 Entry stall: match-entry freeze is down to ~1.2–1.4s and unidentified-cost-free, but still a stall; remaining cost is the game's own image decoding (custom DCT codec) + collision building. No behaviour-preserving host shortcut short of bit-exact codec replication; DCT memoisation is PROBE-FIRST / no implementation (Wave-11 read-only verdict — kernels run inside the WASM dense dispatcher, not `host_call`; see [Wave 11 record](docs/verification/WAVE11_2026-12-15.md) §4). Wave-12 probe (`f1_wave11`) confirms NO-GO: `0x260594` IDCT ~630k×, `0x260a04` 16×16 50,408×, `0x261cbc` 32×32 ~33k×, `0x260088` quant 1×, `0x266f78` BVH 20,372× — one-shot entry burst frozen in-match, IDCT `x0=0x157ffc00` reused workspace rules out pointer-keyed caching (see [Wave 12 record](docs/verification/WAVE12_2026-12-15.md) §7). Acceptance: entry stays responsive on desktop web, re-measured with the audit probe
- [ ] F2 In-match frame gaps within a documented budget (historically gaps to ~100ms despite fine averages) — PLAN F2 now `PASS (SCOPED)` with desktop in-match budget defined (Wave-14 §4: avg presents >=50/s, gap95<=33ms, max<=100ms over steady in-match windows, entry/load excluded; built-in HUD samples Story on-foot 55.9/s gap95 21.4ms max 22.7ms, post-continue 57.8/s gap95 20.8ms max 21.5ms, phone-booth 55.9/s gap95 21.4ms, menu 51-57/s gap95 ~21-31ms; excluded non-steady entry max 1391ms / parallel-load 3.6/s; HUD = guest presents/s eglSwapBuffers sink, not compositor FPS — F6 caveat remains, budget scoped to desktop built-in-browser presents; formal enforced/all-target budgets remain open — see R4.2 below) — box stays unticked; see [Wave 14 record](docs/verification/WAVE14_2026-12-15.md) §4
- [x] F3 Telemetry tax removed (ring buffer shipped; code defect itself done — FPS *improvement* proof is F1/F2's A/B, below)
- [x] F4 Snapshot-once-per-qsort shipped (entry snapshot cluster 16.48% → 0.03%)
- [ ] F5 Audio-pump pacing decoupled from the frame loop: opt-in `?pumpTimer=1` exists and is clean in-match; decide the default only after a true tab-hide test + larger A/B. (`?audio=0` guest-clock coupling is a separate, documented behaviour choice) — `IN PROGRESS` (unchanged), evidence upgraded (Wave-14 §1: live built-in `?pumpTimer=1&enginedrive=0` ticks=calls=218 errors 0, JS-visibility hide froze 226->226/1.2s, visible resumed 226->324, errors 0 throughout; true OS-level tab-hide/return still untested, larger A/B still required — default OFF); see [Wave 14 record](docs/verification/WAVE14_2026-12-15.md) §1
- [ ] F6 Real-window measurement: quote displayed FPS only from a visible window (compositor frames). Until then all numbers are "headless presents/s" — needs a reading from the user's actual screen (HUD meter is default-on)
- [ ] Formal performance/memory budgets enforced on all targets (R4.2) — desktop-web budget defined + manual HUD gate only (Wave-14 §4); native, memory and mobile budgets + automated enforcement remain open
- [ ] Long-duration sessions: thermal, battery, memory pressure, startup time, sustained pacing (P8)

## 8. Graphics & visual fidelity

- [x] Browser scene renders real geometry; asset manifest/loading operational (P3)
- [x] G1 DPR blur fixed for desktop web (boot-time DPR-aware backing; PASS (SCOPED))
- [x] G2 Stencil/MSAA: guest provably issues none; web matches by default (PASS (SCOPED))
- [x] G3 HQ textures: guest never requests them; serving is opt-in only (PASS (SCOPED))
- [ ] Approved reference captures + matched-state comparison vs original (P3/W1.7 — blocked, see §4)
- [ ] All asset formats/mipmaps/filtering/shader variants/framebuffer/blending/depth-stencil/context-recovery verified (P3) — incl. real Retina panel, mid-session resize, deeper customise screens, `FE_Large_*` glyphs
- [ ] Asset integrity + complete manifest coverage from a clean build (P3) — gate landed: `test_asset_integrity.mjs` 13,176 assertions PASS (841/841 manifest<->disk, 0 unindexed; Wave-13 §9); box stays unticked for clean-clone skip behaviour (assets absent -> skip)

## 9. Input & controls

- [x] Native keyboard/mouse (P4)
- [x] Browser keyboard/mouse + on-screen touch (emulated) (P4) — Wave-14 unlocked fallback (`run_v2.mjs` only: pointer lock REJECTED in OpenCode in-app Chromium had disabled aim/fire+gamepad gated on captureActive; on rejection/pointerlockerror enter unlockedCapture `desktopCaptureMode=off|locked|unlocked` `pointerLockUnavailable=true` button "Disable mouse + WASD (unlocked)", captureActive() accepts locked OR unlocked, Escape/button/blur/hidden exit, locked success clears unlocked; live-verified mode unlocked, fire 0->2 pointerId 2^32+2, aim 0->8 pointerId 2^32+1, Escape->off/re-enable; locked unchanged external Chrome — see Wave 14 §7)
- [x] Browser gamepad path + synthetic tests (P4)
- [ ] All menu/gameplay/pause/remapping/accessibility paths verified (P4)
- [ ] Physical gamepads: play, disconnect/reconnect, multiple controllers, platform mappings (`I2` NOT STARTED for physical; native simulated support landed — `GameController.framework` deadzone 0.15 synthetic gate PASS, Wave-13 §7 — physical pad remains open)
- [ ] Real touch devices: multi-touch, rotation, resize, pointer cancellation, focus/background transitions (P4)
- [ ] I1 End-to-end input latency measured (desktop web + native) (`IN PROGRESS` — telemetry plumbing landed on both tracks: web `web/translated/run_v2.mjs` + native `port/src/main.c`/`pb.h`/`egl_shim.c` 256-ring/64-pending, headless-verified plumbing only; real-window latency figure + OS window-event timestamp plumb-through in `window.m` open; see [Wave 11 record](docs/verification/WAVE11_2026-12-15.md) §2 and [Wave 12 record](docs/verification/WAVE12_2026-12-15.md) §4)

## 10. Audio fidelity

- [x] OpenSL queue interfaces on both hosts; AudioWorklet transport carries non-zero PCM; native gate exists (P5)
- [x] Bundled-music bridge verified when "Payback music" selected (`W1.3`, scoped; Wave-14 §2: persisted across reload, track 0 playing continuously in-match 3 samples/6s, play/pause 1/0 — real-speaker/iOS open under §4 box)
- [x] A1 existence: guest voices promote and mix in-match (premise falsified; PASS (SCOPED) sub-claim) — allocator `0x1311b4`, promote gates understood
- [ ] A2 Measured music/SFX balance vs original, menu + in-match (`PASS (SCOPED)` — Android volumes proven `-2 -> 1.0` / `>=0 -> 0.2`, +13.98 dB playlist bug fixed in `music_bridge.mjs`, dBFS music/SFX measured Wave-12 §2; native handler now present (`port/src/music_macos.m` `AVAudioPlayer`, headless `verify_native_music.sh` PASS; Wave-12 §2 + Wave-13 §6), real-speaker + physical-device capture open; see [Wave 12 record](docs/verification/WAVE12_2026-12-15.md) §2 and [Wave 13 record](docs/verification/WAVE13_2026-12-15.md) §6)
- [ ] A3 Speech audible in-match (`PASS (SCOPED)` in PLAN, Wave-13 §4): built-in-browser live run on rebuilt wasm — Story Ep1 phone booth entered at dist=152, `Data/Speech/00-86.wav.ama` read complete 7,688 B, subtitle rendered, 0 errors, audio-pump `trap_pc` null across 24×250ms poll, `framesPosted` ~41k/s, `engineDriveFlag=false`, presents ~55.9/s (previously trapped at `0x2b6ac0`). Limitations: single clip/short poll (stream already freed at poll start), no isolated speech-only RMS (continuous mix), real-speaker audibility user-open, clip-8 double-trigger `[0x2495d20]` unproven — box stays unticked; see [Wave 13 record](docs/verification/WAVE13_2026-12-15.md) §4
- [ ] All audio surfaces verified: menu/UI/music/effects/positional/pause-resume/repeated transitions (P5)
- [ ] Device changes, autoplay policy, sample-rate conversion, underruns, long sessions (P5)
- [ ] Native device-mode audio re-checked; captures compared vs original (P5)
- [ ] L2 AudioContext interruption recovery proven (desktop, then mobile) (`PASS (SCOPED)` — sink 77/77 unit incl. Chromium-coalescing fake + poll race; live built-in Chromium: ScriptProcessor-fallback unlock (800ms `workletFallbackReason`), manual suspend `interruptions=1`, deferred no-gesture resume correct; LIMITATION (Wave-14 §5, verbatim in substance): Deferred no-gesture resume proven live (prompt false, resumeDeferredNoGesture=1, no ctx.resume call, state preserved). Manual suspend->gesture-click recovery of the sink context did NOT complete live in Chromium 158 WebContents across multiple cycles (coalesced pending resume promise never resolves despite isActive=true clicks; fresh contexts recover; sink ctx eventually transitioned running in one earlier cycle but drive/handler did not wake — poll race (50ms/5s) covers promise-never-resolves when transition occurs, unit-proven 77/77). OS-interruption auto-resume path (no JS resume needed) handler-covered, not live-simulated. Mobile open — box stays unticked; see [Wave 13 record](docs/verification/WAVE13_2026-12-15.md) §5 and [Wave 14 record](docs/verification/WAVE14_2026-12-15.md) §5)

## 11. Physics & world

- [x] P1 dt-spike tunnelling falsified for tested routes/arms (no host clamp added) (PASS (SCOPED))
- [x] P2 NaN-propagation falsified for the pinned binary — vector forms unreachable (PASS (SCOPED))
- [x] Map-6 collision data present and loading (missing-data hypothesis falsified)
- [ ] P3 Entity/collision semantics finished (`PASS (SCOPED)` in PLAN, narrow — `.cmap`/`.zones` schemas + entity link layout + 12-map 495/495 gate Wave-12 §5; Wave-13 §9: water predicate named = entity Z below per-cell `.cmap` surface height gated by slot byte8!=0 (`0x19bc60`), NOT `z<0`/kind2-5/specific type, kill-plane out-of-grid fallback only; remaining = `u16@+12..+19` semantics, entity velocity/spawn, live repro-map trace)
- [ ] During-LOAD window behaviour + vehicle-route confirmation for P1 caveats

## 12. Persistence & lifecycle

- [x] Native data directory + browser save seeding/reading (P6)
- [x] Serializer executes on real state change, restores on reload (P6/W1.2)
- [x] Round-trip regression tests in the suite (P6)
- [x] Bidirectional Android↔port cross-load for tested boots (PASS (SCOPED), emulator)
- [x] pbvfs delete persistence fixed (deleted saves no longer resurrect) (S2-related defect)
- [x] `sync()` host call implemented — match-entry freeze after Resume/Retry writes gone
- [ ] Same-transition byte parity vs Android (clean defaults identical, not just cross-loadable) (P6) — Wave-12 §6 maps all 260 clean-default diff bytes (zero port serializer bugs); same-transition parity in general still unproven
- [ ] Atomicity/corruption/missing/old-save/repeated-write matrix + full cross-platform interchangeability (P6) — Wave-14 §8 matrix now `test_scene_save_roundtrip.mjs` 14/14 twice exit 0 on rebuilt wasm `60936c6e…`: truncated 100B/26,743B -> `Invalid data size detected` + defaults + valid rewrite; missing both -> clean defaults; corrupt Backup + valid ini -> checksum rejection logged, ini fallback applied (P[0x40]=1 restored); corrupt ini + valid Backup -> ini never opened, primary wins; both corrupt -> defaults; repeated writes x3 exact 26,744B + valid checksum each seq [0,1,0]; version-46 word -> rejected as size error (surprise pinned) — box stays unticked for full cross-platform interchangeability/physical completeness; see [Wave 14 record](docs/verification/WAVE14_2026-12-15.md) §8
- [ ] S1 residuals: Retry natural story-death trigger proven (consumption/write paths proven; natural trigger open) — lifecycle itself PASS (SCOPED). Wave-14 §3 results->continue residual CLOSED (scoped): live built-in Story Escape->END (1719,436)->QUIT (1719,316)->YES (1796,146)->RESULTS in-viewport real-size window ("Ready Or Not - Game aborted", RESTART/CONTINUE visible — old headless off-viewport artifact gone)->CONTINUE (1654,686)->YES->Story spawn 57.8 presents/s 0 errors — box stays unticked for Retry residual; see [Wave 14 record](docs/verification/WAVE14_2026-12-15.md) §3
- [ ] S2 residuals: tab-close after the pagehide fix verified; a change inside the 1.5s debounce window is a documented browser limit (accept or find a stronger mechanism); native window-close autosave exercised live (signal path done) (IN PROGRESS)
- [ ] L1 Context-loss recovery beyond reload-by-design (mobile/real-window) (desktop PASS (SCOPED))

## 13. Game modes, content & online services

- [x] Every menu/mode/map/vehicle/weapon/progression/customisation route inventoried (P7)
- [x] Services classified and scoped with evidence; unavailable ones documented, never faked (R4.3 PASS (SCOPED) as scope)
- [ ] Single-player modes verified end-to-end across repeated sessions (P7) — incl. finished-race results flow
- [ ] M1 Multiplayer live (NOT STARTED) — phased:
  - [x] Native transport shims (real DNS/socket path, Linux errno translation) + loopback harness green
  - [x] Guest-driven loopback capture: resolver redirected to 127.0.0.1, UDP socket, opening datagrams received by a silent listener, zero external egress (UDP :5055 model confirmed)
  - [ ] Decision: server route — Photon Cloud with embedded app IDs (validity/terms unknown) vs self-hosted Photon Server (licence) vs clean-room protocol server vs permanent scope exclusion
  - [ ] Decision: identity — anonymous auth vs labelled synthetic local identity vs real Google Play Games sign-in (separate product)
  - [ ] Reachable Photon NameServer/Master/Game endpoints contacted with approval; `opAuthenticate` accepted
  - [ ] Quick Match: two instances join one room end-to-end
  - [ ] Public / Private / Shortcode rooms
  - [ ] Chat (second app ID path)
  - [ ] Race start with remote players incl. appearance-sync packets (the `0x1518a0`/`0x16282c` packer pair lives here)
  - [ ] Browser relay (guest has no WebSocket/TLS): hosted WS↔UDP/TCP relay with TLS + abuse limits
  - [ ] Apex backend paths (`httpGet`: challenges/cloud) implemented or explicitly re-scoped out
- [ ] Supported online paths validated against live services when accessible (P7) — never call a stub a connection

## 14. Release hardening & sign-off (P9 / R4)

- [ ] R4.1 No high/critical compatibility defects — formal sign-off (open blockers: F1, F5, F6, I1, I2-physical, S2-native-close, M1, W1.6, W1.7, M3.1–M3.4; A1/A2/A3/F2 are `PASS (SCOPED)`)
- [ ] R4.2 Performance budget holds on all targets (see §7)
- [x] R4.3 Unavailable services explicitly scoped (PASS (SCOPED) as scope definition — the exclusion itself is done; live service work is §13)
- [ ] R4.4 Clean-clone end-to-end on every target (PASS (SCOPED) desktop-automated today)
- [ ] R4.5 Regression suite covers *claimed* behaviour on every target (PASS (SCOPED) desktop-automated today)
- [ ] P9 Feature/target matrix complete with evidence link for every cell
- [ ] P9 All targets rebuilt from clean checkout, artifact hashes verified
- [ ] P9 All gates run: unit, integration, gameplay, visual, audio, persistence, device
- [ ] P9 Publish setup, limitations, supported-target matrix, reproducible release instructions

---

## Blocked on you / decisions (not code)

1. **Real-window FPS reading** — play a match at the plain URL, report HUD `presents/s gap95/max`; optionally A/B `?pumpTimer=1` incl. a tab-hide/return. Gates F1/F2/F5/F6.
2. **Visual approval** — approve (or reject) the 7 Android reference candidates and supply/approve a `how_to_play` capture (MuMu). Gates W1.7.
3. **Reopen MuMu** — `how_to_play` capture, Resume save pulls, multiplayer menu wall, in-match audio logs.
4. **Mobile hardware** — any real Android phone + iPhone/iPad for M3.1–M3.4. Emulation cannot close these.
5. **Multiplayer go/no-go** — server route + external-contact permission + identity policy (§13). Nothing live until decided.
6. **Native window-close test** — needs a real window with you present (headless-only rule for agents).