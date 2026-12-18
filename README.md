# NyxGate

> Autonomous 4-agent **Omega** night-shift engineering crew built with **Tirion** and gated on **SonarQube Cloud**.  
> Built for the [WeMakeDevs Night Shift Hackathon](https://www.wemakedevs.org/hackathons/nightshift) (Dec 17–23, 2026).

---

## What It Does

NyxGate maintains a real target repository overnight—[`edwin98-tech/express-generator-typescript`](https://github.com/edwin98-tech/express-generator-typescript) (MIT fork)—without human intervention:

1. **Scout (`scout`)** — Queries the SonarCloud API for open bugs and code smells, **holds all vulnerabilities and security hotspots as `needs_human`** (never auto-patched unattended), and inventories untested root CLI files and uncovered branches so the 6+ hour shift always has real work.
2. **Fixer (`fixer`)** — Checks out an isolated branch (`nightshift/<task-id>`), persists `TIRION_RUNNING` atomically to disk, and delegates code fixes & unit tests to **Tirion** (`tirion --prompt`) running locally via **Ollama** (`qwen3.5:4b-q8_0`, 16k context, zero rate limits).
3. **Gatekeeper (`gatekeeper`)** — Runs `npm test`, `npm run lint`, and `npm run typecheck` locally. On pass, opens a **Draft PR** on GitHub and polls the **SonarCloud PR Quality Gate**. Promotes the PR to *Ready for Review* on green, or auto-closes + deletes the branch and flags `needs_human` on red.
4. **Morning Briefer (`briefer`)** — Runs an **Omega** `AgentWorkflowRunner` + `FileMemoryStore` handover workflow to generate an honest, secret-redacted **Morning Report** (`runs/morning-report-YYYY-MM-DD.md` + `.html`, plus optional Discord/Slack webhook).

---

## Crash-Safe Checkpointing ("Pull-the-Plug" Recovery)

Every state transition is written atomically (`state/shift-state.json.tmp` → `fs.renameSync` → `state/shift-state.json`):

```
QUEUED → BRANCHED → TIRION_RUNNING → TESTS_PASSED → PR_DRAFTED → SONAR_CHECKED → PR_READY | NEEDS_HUMAN
```

- On restart after `SIGKILL` / `SIGINT` / terminal close:
  - `PR_READY` and `NEEDS_HUMAN` tasks are skipped (zero repeated finished work).
  - `TIRION_RUNNING` tasks clean any dirty git edits (`git checkout -- . && git clean -fd`), reset to `BRANCHED`, and re-run cleanly.
  - `TESTS_PASSED`, `PR_DRAFTED`, and `SONAR_CHECKED` resume from their exact saved checkpoint without re-running Tirion.
- Timestamped execution and recovery logs are saved to `runs/night-shift-YYYY-MM-DD.log` with automatic secret redaction.

---

## Verified 6h 15m Night Shift Results (`2026-12-18`)

During the unattended overnight run (`04:29:02Z` – `10:44:28Z`, **41 patrols**) against [`edwin98-tech/express-generator-typescript`](https://github.com/edwin98-tech/express-generator-typescript) (**MIT License**), NyxGate tracked **18 total tasks** (`4 + 6 + 8 = 18`):

| Outcome | Count | Breakdown |
|---|---|---|
| **`PR_READY`** | **4** | `2` Sonar Code Smells, `1` Sonar Bug, `1` Test Coverage — all passed local checks + SonarCloud PR Quality Gate |
| **`SONAR_SECURITY_HELD`** | **6** | Intentionally held as `NEEDS_HUMAN` (safety rule: never auto-patch security vulnerabilities unattended) |
| **Other `NEEDS_HUMAN`** | **8** | `1` Sonar Bug + `7` Test Coverage (`6` produced no git diff; `2` hit max retries on `Tirion exited 1`) |

### Pull Requests Promoted to Ready for Review
| PR | Issue / Task | Diff |
|---|---|---|
| [#1](https://github.com/edwin98-tech/express-generator-typescript/pull/1) | Use `[[` instead of `[` for conditional tests (`playground/gen-app.sh`) | `+1 / -1` (1 file) |
| [#2](https://github.com/edwin98-tech/express-generator-typescript/pull/2) | Exporting mutable `let` binding, use `const` instead (`lib/template/tests/support/agent.ts`) | `+1 / -2` (1 file) |
| [#3](https://github.com/edwin98-tech/express-generator-typescript/pull/3) | Associate a valid label to this input field (`lib/template/src/views/users.html`) | `+1 / -0` (1 file) |
| [#4](https://github.com/edwin98-tech/express-generator-typescript/pull/4) | Add unit tests for `onInit` script | `+87 / -0` (1 file) |

### Multi-Agent Handoff Trace & Morning Report
Excerpt from [`runs/night-shift-2026-12-18.log`](runs/night-shift-2026-12-18.log) showing `[scout]` → `[fixer]` (Tirion) → `[gatekeeper]` (local checks + Draft PR + SonarCloud PR Quality Gate) → `[briefer]`:
```text
[2026-12-18T04:29:03.290Z] [INFO] [scout] Patrol #1: fetched 10 SonarCloud issues (6 held security, 4 auto-fixable); added 18 new tasks.
[2026-12-18T04:29:04.236Z] [INFO] [fixer] Created branch nightshift/sonar-aake4mxri-hsflpbifug for sonar-AaKE4mxRi-HSfLpbiFUg
[2026-12-18T04:29:04.238Z] [INFO] [fixer] Invoking tirion --prompt for sonar-AaKE4mxRi-HSfLpbiFUg in .targets/express-generator-typescript (attempt 1)
[2026-12-18T04:30:08.174Z] [INFO] [fixer] Tirion completed sonar-AaKE4mxRi-HSfLpbiFUg in 64s
[2026-12-18T04:30:24.854Z] [INFO] [gatekeeper] Local tests/lint/typecheck passed for sonar-AaKE4mxRi-HSfLpbiFUg
[2026-12-18T04:30:31.900Z] [INFO] [gatekeeper] Opened Draft PR #1 (https://github.com/edwin98-tech/express-generator-typescript/pull/1) for sonar-AaKE4mxRi-HSfLpbiFUg
[2026-12-18T04:30:55.550Z] [INFO] [gatekeeper] PR #1 promoted to Ready for Review (OK).
```
Full shift summary and PR links are saved in [`runs/morning-report-2026-12-18.md`](runs/morning-report-2026-12-18.md) and [`runs/morning-report-2026-12-18.html`](runs/morning-report-2026-12-18.html).

### Side-by-Side Model Comparison (Run 1 vs Run 2)
Run 2 intentionally re-queued the `8` non-security `NEEDS_HUMAN` tasks from Run 1 as a controlled model benchmark (`qwen2.5-coder:7b` vs `qwen3.5:4b-q8_0`) on the exact same RTX 4060 (8 GB VRAM) hardware, while keeping the `4 PR_READY` and `6 SONAR_SECURITY_HELD` items untouched. In both runs, `Tirion exited 1` (`cov-bin-cli`, `cov-env-constants` in Run 1) and empty-diff completions occurred on complex multi-file test generation tasks where the local 4B/7B model declined to emit broken edits—and Gatekeeper safely refused to open empty or failing PRs.

| Run | Local Ollama Model | Duration & Patrols | Outcome & Notes | Artifacts |
|---|---|---|---|---|
| **Run 1** | `qwen3.5:4b-q8_0` | `6h 15m` (Patrols #1–#41) | `4 PR_READY`, `6 SONAR_SECURITY_HELD`, `8 NEEDS_HUMAN` (`6` empty-diff, `2` `Tirion exited 1`) | [`night-shift-2026-12-18-qwen3.5-4b.log`](runs/night-shift-2026-12-18-qwen3.5-4b.log), [`morning-report-2026-12-18-qwen3.5-4b.md`](runs/morning-report-2026-12-18-qwen3.5-4b.md) |
| **Run 2** | `qwen2.5-coder:7b` | `6h 12m` (Patrols #42–#74) | Resumed from state (skipped all `4 PR_READY` & `6` held items; zero repeated finished work); benchmarked the `8` re-queued tasks (`0` new PRs, all `8` safely refused empty diffs) | [`night-shift-2026-12-18.log`](runs/night-shift-2026-12-18.log), [`morning-report-2026-12-18.md`](runs/morning-report-2026-12-18.md) |

- **SonarCloud Quality Gate (`nyxgate` `main`):** [SonarCloud Dashboard](https://sonarcloud.io/dashboard?id=edwin98-tech_sonargate-night-crew) — `OK` (`0` open issues, `80.6%` coverage, `0.0%` duplications).
- **Pre-Merge SonarCloud PR Gate Proof (`edwin98-tech/express-generator-typescript`):** Gatekeeper opened each PR as Draft, polled SonarCloud PR Quality Gate, and promoted only on `OK` (failed PRs are auto-closed and branches deleted):
```text
[2026-12-18T04:30:31.900Z] [INFO] [gatekeeper] Opened Draft PR #1 (https://github.com/edwin98-tech/express-generator-typescript/pull/1) for sonar-AaKE4mxRi-HSfLpbiFUg
[2026-12-18T04:30:55.550Z] [INFO] [gatekeeper] PR #1 promoted to Ready for Review (OK).
[2026-12-18T04:35:20.131Z] [INFO] [gatekeeper] Opened Draft PR #2 (https://github.com/edwin98-tech/express-generator-typescript/pull/2) for sonar-AaKE4mvMi-HSfLpbiFUX
[2026-12-18T04:35:54.392Z] [INFO] [gatekeeper] PR #2 promoted to Ready for Review (OK).
[2026-12-18T04:37:19.759Z] [INFO] [gatekeeper] Opened Draft PR #3 (https://github.com/edwin98-tech/express-generator-typescript/pull/3) for sonar-AaKE4mw8i-HSfLpbiFUZ
[2026-12-18T04:37:42.686Z] [INFO] [gatekeeper] PR #3 promoted to Ready for Review (OK).
[2026-12-18T04:43:58.918Z] [INFO] [gatekeeper] Opened Draft PR #4 (https://github.com/edwin98-tech/express-generator-typescript/pull/4) for cov-scripts-oninit
[2026-12-18T04:44:32.405Z] [INFO] [gatekeeper] PR #4 promoted to Ready for Review (OK).
```
All four PRs (#1–#4) are now merged into `express-generator-typescript` `main` (Quality Gate `OK`, `0` Code Smells, `23/23` template tests passing).

---

## Setup & Usage

### Prerequisites
- **Node.js ≥ 22.18** (verified on `v24.14.0`)
- **Tirion** (`tirion 0.5.0.983`)
- **Omega** (`npm i -g @future-agi/omega`)
- **Ollama** (`ollama pull qwen3.5:4b-q8_0` with `OLLAMA_NUM_CTX=16384`)
- **GitHub CLI** (`gh auth login`)

### Install & Configure
```bash
npm install
cp .env.example .env
# Add your SONAR_TOKEN, SONAR_ORG, TARGET_REPO, and TARGET_DIR in .env
```

### Commands
```bash
# Typecheck and run all unit + Omega workflow crash-resume tests
npm test

# Verify live pull-the-plug SIGKILL recovery
npm run demo:crash

# Run one full Scout -> Fixer -> Gatekeeper -> Briefer cycle
npm run build && node dist/src/cli.js once

# Run the continuous 6+ hour unattended night shift
npm start -- shift --hours 6.2 --patrol-min 15

# Generate the Morning Report from current state
npm run report
```

---

## AI Tools Disclosure
- **Primary Build & Runtime Coding Agent:** [Tirion](https://www.tirioncode.com/) (`tirion 0.5.0.983`) used both to build core `src/` modules (`src/cli.ts`, `src/orchestrator.ts`, `src/agents.ts`, `src/git.ts`, `src/sonar.ts`, `src/report.ts` — verifiable locally via `tirion sessions list`, e.g. `sess_c16a80a2a9afedd3` [`cli.ts`], `sess_67f1d35ea66c1f9c` [`orchestrator.ts`], `sess_f5abf7a6e6b8504a` [`agents.ts`], `sess_1c1c45cd5f57b1d0` [`git.ts`], `sess_e24701280b4a56b4` [`sonar.ts`], `sess_404ef80635f77261` [`report.ts`]) and as the headless `--prompt` worker invoked by Omega at runtime.
- **Agent Orchestration Framework:** [Omega](https://github.com/future-agi/omega) (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`).
- **Additional Assistant:** Antigravity (Gemini 4 Hydrogen) assisted with architecture review, `tests/` unit-test & `demo:crash` verification, SonarQube/TypeScript fixes, demo recording automation, and documentation.
