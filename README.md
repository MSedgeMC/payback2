# Payback 2 Port

An ongoing compatibility port of *Payback 2: The Battle Sandbox* from its original Android ARM64 engine to Apple Silicon macOS and the browser. The original engine binary is executed, not reimplemented from scratch.

## Current status

- **Native macOS:** the ARM64 engine boots and is playable through the ANGLE/Metal graphics path. Launch with `./play_native.sh` on Apple Silicon.
- **Browser:** the ahead-of-time translated WebAssembly build boots and is playable in desktop Chrome using WebGL2. The static launcher is `web/translated/`.
- **Automated baseline:** `cd web && npm test` runs syntax, unit, and loader tests. The latest recorded baseline is 195 passing assertions/checks; rerun it before relying on that number.
- **Known important gaps:** browser in-match music is `PASS (SCOPED)` (`W1.3`, incl. Wave-14 live continuity and Android 0.2 playlist volume); native audio/save are `PASS (SCOPED)` (`N2.3`/`N2.4`).
- **Still open:** match-entry stall of 1.2–1.4s (`F1`), visual acceptance `BLOCKED` (`W1.7`), real Android/iOS hardware validation, and live multiplayer (scoped out, `R4.3`). See the [PLAN.md](PLAN.md) audit table and [the porting roadmap](docs/PORTING_ROADMAP.md).

Status is evidence-based, not a percentage guess. A feature is complete only when its acceptance criteria and repeatable verification are recorded.

## Start here

1. Read [AGENTS.md](AGENTS.md) for repository rules and agent workflow.
2. Read [PLAN.md](PLAN.md) for the ordered backlog and pick the next unblocked item.
3. Read [docs/AGENT_PLAYBOOK.md](docs/AGENT_PLAYBOOK.md) for build, run, measure commands and the known traps.
4. Read [CONTRIBUTING.md](CONTRIBUTING.md) before changing code.
5. Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the current system map.
6. Read [docs/PORTING_ROADMAP.md](docs/PORTING_ROADMAP.md) for the definition of 100%.
7. Read [docs/TESTING.md](docs/TESTING.md) for commands and evidence requirements.

## Prerequisites

- Python 3 with `pip install -r requirements.txt` (Capstone, pyelftools).
- Node with WebAssembly JSPI support; `cd web && npm ci`.
- Apple Silicon + Xcode toolchain for the native track.
- Google Chrome (desktop) for the browser track.

See [the agent playbook §2](docs/AGENT_PLAYBOOK.md) and [Testing](docs/TESTING.md) for the full clean-clone procedure.

## Proprietary inputs required before first run

A fresh clone cannot run until the proprietary inputs are placed: the engine `web/engine/libpayback2.so` (from the original APK `lib/arm64-v8a/libpayback2.so`, expected SHA-256 `400228b627c15ce24bd04b7fd77d391ede3b25147ac3d2df2e313ee27466b7fd`) and `web/assets/` (from the APK `assets/`). Both are gitignored; details in [the agent playbook §3](docs/AGENT_PLAYBOOK.md).

## Supported / unsupported targets

| Target | Status |
|---|---|
| Native macOS (Apple Silicon) | Playable, `PASS (SCOPED)` |
| Web desktop (Chrome, WebGL2 + JSPI) | Playable, `PASS (SCOPED)` |
| Android Chrome (real hardware) | NOT validated |
| iOS Safari/WebKit (real hardware) | NOT validated |
| Live multiplayer (Photon) | Scoped out (`R4.3`); not implemented |

Full matrix and evidence pointers: [porting roadmap](docs/PORTING_ROADMAP.md).

## Known limitations

- Match-entry stall of 1.2–1.4s remains open (`F1`); visual acceptance is `BLOCKED` on approved references (`W1.7`).
- Mobile hardware is unvalidated; emulation/synthetic results do not close those gates.
- Browser serving is loopback-only for local runs (see [Testing](docs/TESTING.md)).

## Run the ports

### Native macOS (Apple Silicon)

```bash
./play_native.sh
```

Choose **PLAY → Campaign → Crook → One Man Army**. In a match, press **F8** to capture the mouse; use WASD/arrow keys to move, right-click-drag to aim, left-click to fire, and Escape to release capture.

### Browser (desktop Chrome)

From the repository root:

```bash
python3 -m http.server 8011 --bind 127.0.0.1
```

Open `http://127.0.0.1:8011/web/translated/` in a recent Chrome with WebGL2 and WebAssembly JSPI support. Select **PLAY → Campaign → Crook → One Man Army**. Enable mouse/WASD when prompted; the on-screen D-pad is also available.

To rebuild and validate the static scene:

```bash
python3 wasm_translator/build_scene.py
node wasm_translator/validate_scene_boot.mjs
```

## Documentation map

| Document | Purpose |
|---|---|
| [PLAN.md](PLAN.md) | Ordered backlog: what to do next and how each item is proven |
| [AGENTS.md](AGENTS.md) | Mandatory working rules for coding agents |
| [Agent playbook](docs/AGENT_PLAYBOOK.md) | Build, run and measure commands, plus measured traps |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Human and agent contribution workflow |
| [Architecture](docs/ARCHITECTURE.md) | Current runtime paths, key directories and boundaries |
| [Porting roadmap](docs/PORTING_ROADMAP.md) | Definition of 100%, milestones, status and acceptance gates |
| [Testing](docs/TESTING.md) | Repeatable checks and evidence policy |
| [Research archive](docs/research/README.md) | Historical handoffs and reverse-engineering notes; not current instructions |
| [Reference index](docs/reference/README.md) | ABI and shim reference material |
| [Verification records](docs/verification/README.md) | Measured subsystem results and known limitations |
| [Coverage report](tools/cover/bucket_report.md) | Current dynamic coverage analysis and evidence |

## Project scope

The target is behavioural compatibility with the original game for the declared supported platforms, including game flow, rendering, assets, input, audio, persistence, lifecycle, and supported online/platform features. It is not enough for the executable to boot or for a percentage of instruction forms to translate. The roadmap defines how each behaviour is proven and what is explicitly outside the supported scope.

## Contributing

Pick an unblocked item from [the roadmap](docs/PORTING_ROADMAP.md), state the hypothesis and acceptance test, make the smallest isolated change, run the relevant checks, and update the roadmap with evidence. Never convert an unverified assumption into a PASS or delete historical evidence just because a conclusion was later corrected.
