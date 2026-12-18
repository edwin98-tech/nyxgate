# NyxGate — Morning Report

**Target Repo:** `edwin98-tech/express-generator-typescript`
**Generated:** 2026-12-18T20:27:54.078Z (2026-12-18)
**Started At:** 2026-12-18T04:29:02.422Z
**Patrol Ticks:** 74
**Total Tracked Tasks:** 18

## Summary by Task Kind
- **SONAR_BUG:** 2
- **SONAR_CODE_SMELL:** 2
- **TEST_COVERAGE:** 8
- **SONAR_SECURITY_HELD:** 6

## PRs Ready for Human Approval (4)
- [sonar-AaKE4mxRi-HSfLpbiFUg](https://github.com/edwin98-tech/express-generator-typescript/pull/1) — Use '[[' instead of '[' for conditional tests. The '[[' construct is safer and more feature-rich. (`edwin98-tech_express-generator-typescript:playground/gen-app.sh:62`)
- [sonar-AaKE4mvMi-HSfLpbiFUX](https://github.com/edwin98-tech/express-generator-typescript/pull/2) — Exporting mutable 'let' binding, use 'const' instead. (`edwin98-tech_express-generator-typescript:lib/template/tests/support/agent.ts:12`)
  - Note: template test failed: 
> express-typescript-example@1.0.0 test
> node --env-file=config/.env.test --test --test-concurrency=1

node:internal/modules/run_main:107
    triggerUncaughtException(
    ^

file:///C:/NIGHT_SHIFT/.targets/express-generator-typescript/lib/template/tests/support/agent.ts:12

const agent: TestAgent
- [sonar-AaKE4mw8i-HSfLpbiFUZ](https://github.com/edwin98-tech/express-generator-typescript/pull/3) — Associate a valid label to this input field. (`edwin98-tech_express-generator-typescript:lib/template/src/views/users.html:36`)
- [cov-scripts-oninit](https://github.com/edwin98-tech/express-generator-typescript/pull/4) — Add unit tests for onInit script (`scripts/onInit.js`)


## Security Items Held for Human Triage (6)
- `sonar-AaKE4mxRi-HSfLpbiFUf` — "npx" can install packages on-demand and run their lifecycle scripts. (`edwin98-tech_express-generator-typescript:playground/gen-app.sh:43`)
  - Note: Security issue held for human triage (never auto-patched).
- `sonar-AaKE4mxHi-HSfLpbiFUb` — Path Traversal via faulty LLM-supplied CLI arguments (`edwin98-tech_express-generator-typescript:lib/express-generator-typescript.js:59`)
  - Note: Security issue held for human triage (never auto-patched).
- `sonar-AaKE4mxHi-HSfLpbiFUc` — Path Traversal via faulty LLM-supplied CLI arguments (`edwin98-tech_express-generator-typescript:lib/express-generator-typescript.js:93`)
  - Note: Security issue held for human triage (never auto-patched).
- `sonar-AaKE4mxHi-HSfLpbiFUa` — Path Traversal via faulty LLM-supplied CLI arguments (`edwin98-tech_express-generator-typescript:lib/express-generator-typescript.js:95`)
  - Note: Security issue held for human triage (never auto-patched).
- `sonar-AaKE4mxHi-HSfLpbiFUe` — Path Traversal via faulty LLM-supplied CLI arguments (`edwin98-tech_express-generator-typescript:lib/express-generator-typescript.js:106`)
  - Note: Security issue held for human triage (never auto-patched).
- `sonar-AaKE4mxHi-HSfLpbiFUd` — Path Traversal via faulty LLM-supplied CLI arguments (`edwin98-tech_express-generator-typescript:lib/express-generator-typescript.js:118`)
  - Note: Security issue held for human triage (never auto-patched).


## Needs Human Review / Failed (8)
- `sonar-AaKE4mw8i-HSfLpbiFUY` — Associate a valid label to this input field. (`edwin98-tech_express-generator-typescript:lib/template/src/views/users.html:28`)
  - Note: Tirion produced no git diff to commit.
- `cov-bin-cli` — Add node --test unit tests for CLI entrypoint (`bin/cli.js`)
  - Note: Tirion produced no git diff to commit.
- `cov-lib-generator` — Add unit tests for generator core (`lib/express-generator-typescript.js`)
  - Note: Tirion produced no git diff to commit.
- `cov-validators` — Add unit tests for validators utility (`lib/template/src/common/utils/validators.ts`)
  - Note: Tirion produced no git diff to commit.
- `cov-dev-only` — Add unit tests for dev-only helpers (`lib/template/src/common/utils/dev-only.ts`)
  - Note: Tirion produced no git diff to commit.
- `cov-env-constants` — Cover uncovered branches in env.constants.ts (`lib/template/src/common/constants/env.constants.ts`)
  - Note: Tirion produced no git diff to commit.
- `cov-user-module` — Cover uncovered User entity helper branches (`lib/template/src/entities/User/module.ts`)
  - Note: Tirion produced no git diff to commit.
- `cov-mock-orm` — Cover uncovered MockOrm branches (`lib/template/src/repos/MockOrm.ts`)
  - Note: Tirion produced no git diff to commit.


## Crash Recovery Events (0)
*No crash recovery events recorded.*


---
*Full timestamped log:* `runs\night-shift-2026-12-18.log`
