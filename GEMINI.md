# GEMINI.md — NyxGate (WeMakeDevs Night Shift Hackathon)

## Project Overview
- **Hackathon:** [WeMakeDevs Night Shift](https://www.wemakedevs.org/hackathons/nightshift) (Dec 17, 12:01 AM IST – Dec 23, 11:59 PM IST, 2026)
- **Project Name:** NyxGate
- **Project Repo (Public):** `https://github.com/edwin98-tech/nyxgate` (local workspace: `c:\NIGHT_SHIFT`, MIT License)
- **Target Repo Maintained Overnight (Public Fork):** `https://github.com/edwin98-tech/express-generator-typescript` (cloned locally at `.targets/express-generator-typescript`, gitignored)
- **Owner / GitHub Account:** `edwin98-tech` (autonomous execution mode requested while user takes 3 exams)

---

## Mandatory Hackathon Rules & Constraints
1. **Build & Runtime Stack:**
   - **Must be built with Tirion** (`tirion 0.5.0.983` installed at `C:\Users\EDWIN\AppData\Local\Programs\tirion\tirion.exe`). Any other AI tools used must be disclosed in `README.md`.
   - **Agents must run on Omega** (`@future-agi/omega` CLI installed globally; project packages `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory` on Node.js `v24.14.0` ≥ 22.18). Never install anything from `@omega` scope.
2. **Repo & Quality Gate Rules:**
   - Public GitHub repo with an OSS `LICENSE` (MIT), `README.md`, `.env.example`, and **zero committed secrets** (`.env` and `.targets/` are in `.gitignore`).
   - `main` branch must pass the **default/event SonarQube Cloud quality gate** (never change or weaken the gate).
3. **6-Hour Unattended Run:**
   - Agents must run continuously without human intervention for **≥ 6 hours**, writing timestamped logs to `runs/`.
4. **Pull-the-Plug Test:**
   - Mid-job kill (`SIGINT`/`SIGTERM`/terminal close) + restart must resume from the last saved checkpoint without repeating completed steps. Judges test this on finalists.
5. **Submission Deliverables (Due Wed, Dec 23, 11:59 PM IST):**
   - Public GitHub repo link (`edwin98-tech/nyxgate`)
   - SonarQube Cloud project link (green quality gate on `main`)
   - 6+ hour unattended run log in `runs/`
   - Demo video (≤ 3 minutes) showing Tirion building the project, Omega agents running, the live pull-the-plug test, and the Morning Report
   - Tirion + Omega feedback form on WeMakeDevs
   - Optional bonuses: Star `future-agi/omega` on GitHub (HomeView draw); post on X (`@SonarSource`, `@FutureAGI_`, `@WeMakeDevs`) & LinkedIn (Keychron keyboard); best Morning Report (AirPods 5).

---

## 100-Point Judging Rubric
- **25 pts — Tirion & SonarQube (Sonar):** Tirion central to building the project; SonarQube issues visibly found/fixed; green quality gate on real code.
- **25 pts — Omega (Future AGI):** Clear multi-agent role handoffs; crash-safe state persistence with zero repeated finished work; readable 6h+ run log.
- **20 pts — Integration (Sonar + Future AGI):** **Best tier** = Omega reads SonarQube results, hands every code change to `tirion --prompt`, and gates PRs/merges on SonarQube. (Also serves as tie-breaker.)
- **20 pts — Real-World Usefulness (WeMakeDevs):** Genuine recurring chore, trustworthy changes, safe isolation & guardrails.
- **10 pts — Demo Video (WeMakeDevs):** Clear in ≤ 3 minutes showing both tools and the pull-the-plug test.

---

## Model & Environment Configuration
- **Model Strategy (Unlimited / Zero-Quota-Stop):**
  - Local **Ollama** (`http://localhost:11434`, RTX 4060 Laptop GPU 8 GB VRAM) running **`qwen2.5-coder:7b`** (zero rate limits, zero daily caps, \$0 cost — guaranteed never to stop mid-6-hour shift).
- **Environment Secrets (stored in `.env`, never committed):**
  - `SONAR_TOKEN` — SonarCloud Personal Access Token (already created & saved in `.env`)
  - `SONAR_ORG=edwin98-tech`
  - `TARGET_REPO=edwin98-tech/express-generator-typescript`
  - `TARGET_DIR=.targets/express-generator-typescript`

---

## Target Repo Baseline (`edwin98-tech/express-generator-typescript`)
- **SonarCloud Project Key:** `edwin98-tech_express-generator-typescript` (connected & scanned)
- **Open Issues (10 total):**
  - `6` Vulnerabilities (`lib/express-generator-typescript.js`, `playground/gen-app.sh`) → **held as `needs_human`** (safety rule: never auto-patch security vulnerabilities/hotspots unattended)
  - `2` Bugs (`lib/template/src/views/users.html`)
  - `2` Code Smells (1 Critical in `lib/template/tests/support/agent.ts`, 1 Major in `playground/gen-app.sh`)
- **Local Test Baseline (`.targets/express-generator-typescript/lib/template`):**
  - `npm test`: **23/23 passing** in ~1.5s (`node --test`), `98.17%` line coverage (uncovered branches in `server.ts`, `MockOrm.ts`, `User/module.ts`, `env.constants.ts`, `validators.ts`, `dev-only.ts`)
  - `npm run lint` & `npm run typecheck`: passing
- **Root CLI Baseline (`.targets/express-generator-typescript`):**
  - `npm test`: **0 tests** (`bin/cli.js`, `lib/express-generator-typescript.js`, `scripts/onInit.js` are completely untested)
- **SonarCloud Free-Tier Constraint Discovered:**
  - Free plan does **not** include `-Dsonar.branch.name` ("Analyze feature branches" is Team plan \$34/mo).
  - Free plan **does** support **`main`** analysis and **Pull Request** analysis (`sonar.pullrequest.*` / Automatic Analysis).
  - Therefore **Gatekeeper** runs local `npm test` + `npm run lint` + `npm run typecheck` first, then opens a **Draft PR** for SonarCloud PR analysis, polls the PR Quality Gate, promotes to Ready-for-Review on pass, or auto-closes + deletes branch on fail.

---

## Architecture: NyxGate (4-Agent Omega Pipeline)
1. **Scout (`scout`):** Queries SonarCloud API for open bugs/code smells, flags vulnerabilities/hotspots as `needs_human`, inventories untested root CLI files & uncovered template branches, and maintains a persisted work queue + 15-min patrol ticks for 6+ hour continuity.
2. **Fixer (`fixer`):** Creates branch `nightshift/<task-id>`, invokes `tirion --prompt --cd ... --timeout ... --prompt-permission-mode allow-and-record --result-file ...` (with Ollama `qwen2.5-coder:7b`), bounded to 2 retries.
3. **Gatekeeper (`gatekeeper`):** Runs local tests/lint/typecheck, opens a Draft PR on GitHub, polls SonarCloud PR Quality Gate, promotes PR to Ready-for-Review if green, or auto-closes + resets branch (`git reset --hard`) and marks `needs_human` if red.
4. **Morning Briefer (`briefer`):** Generates an honest, secret-redacted Morning Report (Markdown + HTML summary + optional Discord/Slack webhook) covering PRs ready for approval, held security items, failures, and crash-resume events.

### Crash-Safe Checkpointing (`state/shift-state.json`)
- **Atomic writes:** Always write to `state/shift-state.json.tmp` and `fs.renameSync` to `state/shift-state.json`.
- **Stage machine per task:** `QUEUED` → `BRANCHED` → `TIRION_RUNNING` → `TESTS_PASSED` → `PR_DRAFTED` → `SONAR_CHECKED` → `PR_READY` | `NEEDS_HUMAN`.
- **Resume rules:**
  - `PR_READY` / `NEEDS_HUMAN`: skipped on restart.
  - `TIRION_RUNNING`: clean dirty git working tree (`git checkout -- . && git clean -fd`), reset to `BRANCHED`, re-run Tirion.
  - `TESTS_PASSED` / `PR_DRAFTED` / `SONAR_CHECKED`: resume from exact checkpoint without re-running Tirion.
- **Logs:** ISO-timestamped step & recovery events in `runs/night-shift-<YYYY-MM-DD>.log` (secrets redacted).

---

## Current Setup Progress (Dec 17, 2026)
- [x] `Node.js v24.14.0`, `npm 11.9.0`, `@future-agi/omega` CLI installed globally
- [x] `tirion 0.5.0.983` installed & CLI headless flags verified
- [x] `gh` authenticated as `edwin98-tech`
- [x] Public repo `edwin98-tech/nyxgate` created & pushed (`LICENSE`, `.gitignore`, `.env.example`)
- [x] Target repo `edwin98-tech/express-generator-typescript` forked, cloned to `.targets/express-generator-typescript`, tested (`23/23` pass), and connected to SonarCloud
- [x] `.env` created with `SONAR_TOKEN` and `SONAR_ORG=edwin98-tech`
- [x] Finish pulling `qwen2.5-coder:7b` in Ollama (`ollama pull qwen2.5-coder:7b`)
- [x] Configure Tirion & Omega to use local Ollama `qwen2.5-coder:7b` and test `tirion --prompt` headlessly
- [x] Connect `edwin98-tech/nyxgate` to SonarCloud (`edwin98-tech_sonargate-night-crew` verified active)
- [x] Build the 4-agent Omega project **using Tirion** in `c:\NIGHT_SHIFT` (`npm test` 15/15 passing)
- [x] Verify pull-the-plug crash recovery (`npm run demo:crash` verified) & push `main` for SonarCloud quality gate check
- [x] Execute Run 1 (`qwen3.5:4b-q8_0`, `6h 15m`, 41 patrols, 4 `PR_READY`, 6 `SONAR_SECURITY_HELD`, 8 `NEEDS_HUMAN`) & archive to `runs/*-qwen3.5-4b.*`
- [x] Record ≤ 3-min demo video (`C:\Users\EDWIN\Desktop\NyxGate-Demo.mp4`, `2m 28.2s`, `en-US-GuyNeural` neural voiceover)
- [x] Execute Run 2 (`qwen2.5-coder:7b`, `6h 12m`, Patrols #42–#74, resumed cleanly with 0 repeated `PR_READY` work) & push updated `runs/` + Morning Report
- [ ] Submit on WeMakeDevs before Dec 23, 11:59 PM IST
