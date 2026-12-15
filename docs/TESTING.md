# Testing and verification

Run commands from the repository root unless a working directory is shown. Record the host, browser/device, engine artifact identity, command, exit status, and limitations with every acceptance result.

## Clean-clone / fresh-checkout procedure

1. Clone the repository.
2. Place the proprietary inputs from the original APK: `web/engine/libpayback2.so` (APK `lib/arm64-v8a/libpayback2.so`, expected SHA-256 `400228b6…66b7fd`) and `web/assets/` (APK `assets/`). See [AGENT_PLAYBOOK.md](AGENT_PLAYBOOK.md) §3.
3. Install Python dependencies: `pip install -r requirements.txt`.
4. Install web dependencies: `cd web && npm ci`.
5. Build the static scene: `python3 wasm_translator/build_scene.py`.
6. Run the validators and suites below (static browser build, core suite).
7. Serve (loopback only) and track checks: `python3 -m http.server 8011 --bind 127.0.0.1`, then open `http://127.0.0.1:8011/web/translated/`.
8. Build native: `make -C port pbnative`, then run the native checks below.

Warnings:

- Asset-integrity and map-schema tests SKIP without the proprietary assets. Use `PB_REQUIRE_ASSETS=1` to force them to fail loudly instead of skipping.
- Serving is loopback-only (`--bind 127.0.0.1`) in this procedure; do not expose it beyond the local machine.
- Android/iOS hardware: no procedure yet (`M3.1`–`M3.4` NOT STARTED) — emulation below is not a hardware procedure.

## Core automated suite

```bash
cd web && npm test
```

Runs JavaScript syntax checks, unit/regression tests, and the Unicorn ELF loader check. The latest recorded baseline was 195 passing checks/assertions; the number is not a substitute for inspecting the current run output.

## Static browser build

```bash
python3 wasm_translator/build_scene.py
python3 wasm_translator/test_scene_build_modes.py
node --test wasm_translator/test_scene_instrumentation.mjs
node wasm_translator/validate_scene_compile.mjs
node wasm_translator/validate_scene_boot.mjs
node wasm_translator/test_scene_save_roundtrip.mjs
node wasm_translator/test_music_bridge.mjs
node wasm_translator/test_map_schema.mjs
node wasm_translator/test_asset_integrity.mjs
node wasm_translator/test_lifecycle_recovery.mjs
python3 wasm_translator/validate_scene_fp_sem.py
python3 wasm_translator/test_scalar_semantics.py
```

Requires Python dependencies used by the translator (including Capstone and pyelftools) and a Node version supporting the JSPI path. Wave-14 updated counts (parent verified): `test_scene_save_roundtrip.mjs` 14/14 twice exit 0 on rebuilt wasm `60936c6e…` (truncated 100B/26,743B, missing-both, corrupt-Backup/valid-ini fallback P[0x40]=1, corrupt-ini/valid-Backup primary-wins, both-corrupt, repeated writes x3 exact 26,744B seq [0,1,0], version-46 size-error pinned — Wave-14 §8). Wave-13 counts were `test_scene_save_roundtrip.mjs` 6/6, `test_music_bridge.mjs` 11/11, `test_opensl_audio.mjs` 77/77 (Wave-14: 77/77 incl. AudioWorklet hang/reject/resolve 800ms `workletTimeoutMs` -> ScriptProcessorNode `workletFallbackReason`), `test_asset_integrity.mjs` 13,176 assertions PASS (841/841 manifest<->disk, 0 unindexed); `test_map_schema.mjs` 495/495 across all 12 maps with `PB_REQUIRE_ASSETS=1` (see [Wave 12 record](verification/WAVE12_2026-12-15.md) and [Wave 13 record](verification/WAVE13_2026-12-15.md) §9). Wave-12 counts were `test_opensl_audio.mjs` 51/51. The boot validator checks translated startup and lifecycle; it does not prove full gameplay or feature parity. Rebuilt-wasm note (Wave-13 §3, reaffirmed Wave-14 §9): `scene.wasm` SHA-256 `60936c6ef49ecba95c5420000bb1d689998c999250a65a9a896fe36a14560656` (22,208,594 B, manifest warnings 15, `lowerer_errors = 0`) — parent ran `build_scene.py` twice with identical hash (SHA-256 `60936c6e…14560656`, 22,208,594 B); `scene.wasm`/`scene_manifest.json` are gitignored generated artifacts, provenance = twice-identical `build_scene.py` hash; post-rebuild validators all exit 0 (boot/compile/forms/simd/fp_sem/scalar/build_modes/threads/libc). `validate_scene_fp_sem.py` 147 PASS (native-arm64 hardware oracle; Unicorn-JS aborts on these ops), `test_scalar_semantics.py` 42 PASS.

Normal scene validation and launchers reject coverage/watch instrumentation. Use `PB_ALLOW_INSTRUMENTED=1` only for a deliberate Node coverage/probe validation, or `?allowInstrumented=1` only for the coverage browser harness. `scene_manifest.json` records the effective instrumentation configuration and artifact hash.

Serve the browser build:

```bash
python3 -m http.server 8011 --bind 127.0.0.1
```

Open `http://127.0.0.1:8011/web/translated/` in a supported Chrome build. For the full route, use PLAY → Campaign → Crook → One Man Army and verify the match, not only the menu.

## Focused browser checks

```bash
node wasm_translator/test_opensl_audio.mjs
node wasm_translator/test_asset_integrity.mjs
node web/translated/test_desktop_controls.mjs
node web/translated/mobile_acceptance.mjs
```

The mobile harness is browser/device emulation. It does not establish Android hardware or iOS Safari/WebKit compatibility. Synthetic gamepad tests do not establish physical controller compatibility.

## Native checks

```bash
bash port/tests/verify_gl_errors.sh
bash port/tests/verify_native_net.sh
bash port/tests/verify_native_audio.sh
bash port/tests/verify_native_music.sh
bash port/tests/verify_native_gamepad.sh
PB_HEADLESS=1 port/tests/verify_native_save.sh
PB_HEADLESS=1 PB_NATIVE_HOLD=8 port/tests/verify_native_audio.sh
```

These build/run the native track and verify the specific GL/audio/save contracts named by each script (the `PB_HEADLESS=1` forms run without opening a window; see `docs/verification/N2_4_NATIVE_SAVE_ROUNDTRIP.md` and `docs/verification/N2_3_NATIVE_AUDIO_HEADLESS.md`). Wave-13 native gates (parent verified, headless/synthetic only): `verify_native_music.sh` PASS (track 0 @0.20, position advanced 11.887s, `PB_AUDIO=0` silent; `port/src/music_macos.m` `AVAudioPlayer` handler, volumes 1.0/0.2); `verify_native_gamepad.sh` PASS synthetic (`+[GCController controllerWithExtendedGamepad]`, web-exact deadzone 0.15, stick/dpad/aim/fire/menu JNI delivery, disconnect release — physical pad still open); `verify_native_save.sh` 11 boots PASS with decrypted OPTIONS->Music `P[0x40]` `0->2->2` across reload and v47 checksum on every save (real visible-window close still open). See [Wave 13 record](verification/WAVE13_2026-12-15.md) §6–§8. Wave-14 clean rebuild sweep (parent verified, headless final tree): `make -C port clean && make pbnative` + `verify_native_{music,gamepad,audio,save,gl_errors}.sh` all exit 0; `cd web && npm test` 195/195 (reaffirmed — see Core suite above). See [Wave 14 record](verification/WAVE14_2026-12-15.md) §9. Launch the actual native game with `./play_native.sh` for manual gameplay acceptance.

Note on `wasm_translator/test_pagehide_save.mjs`: the script exists with a quiescence-gated harness (`waitGuestWriteQuiescence`; strict assertions intact). Honest status: the headless script was **not rerun post-fix** under the built-in-browser rule (see [Wave 11 record](verification/WAVE11_2026-12-15.md) §5 and PLAN `S2`); behaviour was verified in the built-in browser instead. Do not cite a post-fix headless pass for it.

## Performance budget

Desktop-web budget (Wave-14 §4, manual gate): average presents >= 50/s, gap95 <= 33ms, max <= 100ms over steady in-match windows; entry/load transitions are excluded. Samples: Story on-foot 55.9/s gap95 21.4ms max 22.7ms; post-continue 57.8/s gap95 20.8ms max 21.5ms. The gate is manual HUD sampling (guest `presents/s`, not compositor FPS — `F6` caveat); there is no automated perf gate yet.

No native, memory, or mobile performance budget exists yet: formal enforced/all-target budgets remain open (`R4.2`).

## Visual acceptance

`node web/translated/acceptance.mjs` is the strict visual acceptance harness. It requires approved reference images and an artifact hash configuration. A `no-references` rejection is an environment/setup failure, not a pass and not evidence that the scene is visually correct. Do not weaken the gate to make it green; supply approved references and the expected artifact identity.

## Coverage investigations

See `tools/cover/README.md` and `tools/cover/bucket_report.md`. The coverage harness is for identifying executed/unexecuted guest code and testing reachability hypotheses. Dynamic coverage is session-dependent. Negative reachability claims require a proven instrumentation point and a positive control in the same session; follow the evidence standard documented in the report.

## Acceptance evidence checklist

- [ ] Exact engine and generated artifact identity (SHA-256 where applicable)
- [ ] Host OS/architecture and browser/device version
- [ ] Test command or repeatable manual route
- [ ] Exit status and relevant measured output
- [ ] Real device vs emulator/synthetic distinction
- [ ] Known limitations and untested conditions
- [ ] Regression gate linked from the roadmap
