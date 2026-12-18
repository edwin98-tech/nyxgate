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

During the unattended overnight run (`04:29:02Z` – `10:44:28Z`, **41 patrols**) against [`edwin98-tech/express-generator-typescript`](https://github.com/edwin98-tech/express-generator-typescript), NyxGate tracked **18 total tasks** (`4 + 6 + 8 = 18`):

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
- **Primary Build & Runtime Coding Agent:** [Tirion](https://www.tirioncode.com/) (`tirion 0.5.0.983`) used both to build project modules and as the headless `--prompt` worker invoked by Omega at runtime.
- **Agent Orchestration Framework:** [Omega](https://github.com/future-agi/omega) (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`).
- **Additional Assistant:** Antigravity (Gemini 4 Hydrogen) assisted with architecture review, TypeScript/SonarQube verification, and documentation.
