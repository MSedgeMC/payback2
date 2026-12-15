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
| Gamepad | NOT STARTED | PASS (SCOPED, simulated) | NOT STARTED | NOT STARTED |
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
- [ ] Recompute translation-form coverage against the pinned binary (P1)
- [ ] Close remaining instruction forms; prove semantic edge cases with differential tests (P1)
- [ ] Audit undefined behaviour, atomics, alignment, exceptions/signals, thread scheduling under sustained play (P1)
- [ ] Remaining reachable coverage (`W1.6` IN PROGRESS) — leftovers only:
  - [ ] D-group: `0x172dc0`, `0x134d78`, `0x22b43c`
  - [ ] `0x168d68` needs a specific object/enemy type (generic driving falsified)
  - [ ] `0x1ad1c8` on a *finished* race results screen (aborted-results falsified scoped; spend hypothesis falsified)
  - [ ] A-leftover `0x193360`/`0x193f90` first-use registration (timing-closed in practice — driver never runs while its gate window is open; formal reclassification pending)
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
- [ ] Save write/read `COMPLETE` (`W1.1` PASS (SCOPED)): byte-identical clean defaults vs Android, checksum behaviour resolved, physical-hardware cross-load (emulator cross-load already passes for tested boots)
- [ ] In-match music `COMPLETE` (`W1.3` PASS (SCOPED)): in-race continuity, real-speaker audibility, iOS unlock (iOS lives under §5)
- [ ] Match entry under throttling `COMPLETE` (`W1.4` PASS (SCOPED)): slow-device CPU-throttled stall is guest decode work → see F1 in §7
- [ ] Visual acceptance gate passes (`W1.7` **BLOCKED**): capture the missing `how_to_play` reference, get user approval of all 8 references, run the strict gate — do not weaken it

## 5. Native macOS parity

- [ ] Playable campaign `COMPLETE` (`N2.1` PASS (SCOPED)): repeat clean build + full regression route
- [ ] GL contract `COMPLETE` (`N2.2` PASS (SCOPED))
- [ ] Audio contract `COMPLETE` (`N2.3` PASS (SCOPED)): in-match audio correctness + real-device-sink validation
- [ ] Save round-trip `COMPLETE` (`N2.4` PASS (SCOPED)): window-close autosave exercised live (signal path already done), UI-edited setting proven by name (tap mutation proven, unnamed bytes)
- [ ] Reproducibility `COMPLETE` (`N2.5` PASS (SCOPED))
- [ ] Native gamepad support (NOT STARTED)
- [ ] macOS compatibility across supported OS versions + clean installs (P8)

## 6. Mobile browsers — real phones, nothing assumed

- [ ] Android Chrome on physical hardware: boots, plays, touch controls work (`M3.1` NOT STARTED)
- [ ] iOS Safari/WebKit on physical hardware: boots, plays (`M3.2` NOT STARTED)
- [ ] Audio unlocks after first tap on both mobile browsers (`M3.3` NOT STARTED)
- [ ] Memory/performance within budget on representative low-end devices (`M3.4` NOT STARTED)
- [ ] Lifecycle/background recovery on mobile hardware (`M3.5` IN PROGRESS — desktop half passes scoped)

## 7. Performance — the user-visible one

- [ ] F1 Entry stall: match-entry freeze is down to ~1.2–1.4s and unidentified-cost-free, but still a stall; remaining cost is the game's own image decoding (custom DCT codec) + collision building. No behaviour-preserving host shortcut short of bit-exact codec replication. Acceptance: entry stays responsive on desktop web, re-measured with the audit probe
- [ ] F2 In-match frame gaps within a documented budget (historically gaps to ~100ms despite fine averages)
- [x] F3 Telemetry tax removed (ring buffer shipped; code defect itself done — FPS *improvement* proof is F1/F2's A/B, below)
- [x] F4 Snapshot-once-per-qsort shipped (entry snapshot cluster 16.48% → 0.03%)
- [ ] F5 Audio-pump pacing decoupled from the frame loop: opt-in `?pumpTimer=1` exists and is clean in-match; decide the default only after a true tab-hide test + larger A/B. (`?audio=0` guest-clock coupling is a separate, documented behaviour choice)
- [ ] F6 Real-window measurement: quote displayed FPS only from a visible window (compositor frames). Until then all numbers are "headless presents/s" — needs a reading from the user's actual screen (HUD meter is default-on)
- [ ] Formal performance/memory budgets for desktop + low-end mobile set and enforced (R4.2)
- [ ] Long-duration sessions: thermal, battery, memory pressure, startup time, sustained pacing (P8)

## 8. Graphics & visual fidelity

- [x] Browser scene renders real geometry; asset manifest/loading operational (P3)
- [x] G1 DPR blur fixed for desktop web (boot-time DPR-aware backing; PASS (SCOPED))
- [x] G2 Stencil/MSAA: guest provably issues none; web matches by default (PASS (SCOPED))
- [x] G3 HQ textures: guest never requests them; serving is opt-in only (PASS (SCOPED))
- [ ] Approved reference captures + matched-state comparison vs original (P3/W1.7 — blocked, see §4)
- [ ] All asset formats/mipmaps/filtering/shader variants/framebuffer/blending/depth-stencil/context-recovery verified (P3) — incl. real Retina panel, mid-session resize, deeper customise screens, `FE_Large_*` glyphs
- [ ] Asset integrity + complete manifest coverage from a clean build (P3)

## 9. Input & controls

- [x] Native keyboard/mouse (P4)
- [x] Browser keyboard/mouse + on-screen touch (emulated) (P4)
- [x] Browser gamepad path + synthetic tests (P4)
- [ ] All menu/gameplay/pause/remapping/accessibility paths verified (P4)
- [ ] Physical gamepads: play, disconnect/reconnect, multiple controllers, platform mappings (`I2` NOT STARTED)
- [ ] Real touch devices: multi-touch, rotation, resize, pointer cancellation, focus/background transitions (P4)
- [ ] I1 End-to-end input latency measured (desktop web + native) (NOT STARTED)

## 10. Audio fidelity

- [x] OpenSL queue interfaces on both hosts; AudioWorklet transport carries non-zero PCM; native gate exists (P5)
- [x] Bundled-music bridge verified when "Payback music" selected (`W1.3`, scoped)
- [x] A1 existence: guest voices promote and mix in-match (premise falsified; PASS (SCOPED) sub-claim) — allocator `0x1311b4`, promote gates understood
- [ ] A2 Measured music/SFX balance vs original, menu + in-match (NOT STARTED)
- [ ] A3 Speech audible in-match (`IN PROGRESS`): Story route proven — registration/prefix valid, zone event fires, speech stream installs, clip reads (`00-0.wav.ama`, Node). Remaining: pumped-Chrome mix confirmation (nz timed to clip, engine-drive off), longer scripted play (clip-8 needs two trigger hits; objective-refresh lines), real-window audibility
- [ ] All audio surfaces verified: menu/UI/music/effects/positional/pause-resume/repeated transitions (P5)
- [ ] Device changes, autoplay policy, sample-rate conversion, underruns, long sessions (P5)
- [ ] Native device-mode audio re-checked; captures compared vs original (P5)
- [ ] L2 AudioContext interruption recovery proven (desktop, then mobile) (NOT STARTED)

## 11. Physics & world

- [x] P1 dt-spike tunnelling falsified for tested routes/arms (no host clamp added) (PASS (SCOPED))
- [x] P2 NaN-propagation falsified for the pinned binary — vector forms unreachable (PASS (SCOPED))
- [x] Map-6 collision data present and loading (missing-data hypothesis falsified)
- [ ] P3 Entity/collision semantics finished: loader/grid located; NPC instances + positions located; remaining = full `.cmap` field semantics, water volumes, all-maps verification (status NOT STARTED in PLAN; evidence partial)
- [ ] During-LOAD window behaviour + vehicle-route confirmation for P1 caveats

## 12. Persistence & lifecycle

- [x] Native data directory + browser save seeding/reading (P6)
- [x] Serializer executes on real state change, restores on reload (P6/W1.2)
- [x] Round-trip regression tests in the suite (P6)
- [x] Bidirectional Android↔port cross-load for tested boots (PASS (SCOPED), emulator)
- [x] pbvfs delete persistence fixed (deleted saves no longer resurrect) (S2-related defect)
- [x] `sync()` host call implemented — match-entry freeze after Resume/Retry writes gone
- [ ] Same-transition byte parity vs Android (clean defaults identical, not just cross-loadable) (P6)
- [ ] Atomicity/corruption/missing/old-save/repeated-write matrix + full cross-platform interchangeability (P6)
- [ ] S1 residuals: results→continue→menu shown on a real-size window; Retry natural story-death trigger proven (consumption/write paths proven; natural trigger open) — lifecycle itself PASS (SCOPED)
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

- [ ] R4.1 No high/critical compatibility defects — formal sign-off (register currently superseded by audit findings F1/A2/A3/F2/F5/M1/F6)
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