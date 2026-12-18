import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, parseDotEnv } from "../src/config.js";
import { ShiftLogger, redactSecrets } from "../src/logger.js";
import {
	createInitialState,
	loadState,
	recoverInterruptedTasks,
	saveStateAtomic,
	upsertTasks,
	type ShiftTask,
} from "../src/state.js";
import { fetchOpenIssues, fetchPullRequestQualityGate, triageSonarIssues, type SonarIssue } from "../src/sonar.js";
import { cleanDirtyWorkingTree, commitAndPushBranch, createTaskBranch, ensureCleanMain, runCmd } from "../src/git.js";
import { classifyTirionExit, runTirionPrompt } from "../src/tirion-worker.js";
import { runOnce, runPullThePlugDemo, runShift, selectNextTask } from "../src/orchestrator.js";
import { buildMorningReportHtml, buildMorningReportMarkdown, writeAndDeliverMorningReport } from "../src/report.js";
import {
	AgentWorkflowRunner,
	OmegaRuntime,
	ToolRegistry,
	buildCoverageTasks,
	defineWorkflow,
	inputStep,
	outputStep,
	runFixerAgent,
	runGatekeeperAgent,
	runMorningBrieferWorkflow,
	runScoutAgent,
	tool,
	toolStep,
	type AgentWorkflowCheckpoint,
} from "../src/agents.js";

describe("config & logger", () => {
	it("parses .env values and strips quotes", () => {
		const parsed = parseDotEnv('# comment\nSONAR_ORG="edwin98-tech"\nEMPTY=\nPATROL_INTERVAL_MIN=15\n');
		assert.equal(parsed.SONAR_ORG, "edwin98-tech");
		assert.equal(parsed.EMPTY, "");
		assert.equal(parsed.PATROL_INTERVAL_MIN, "15");
	});

	it("loads sensible defaults when .env is absent", () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nightshift-cfg-"));
		const cfg = loadConfig(tmpDir);
		assert.equal(cfg.sonarOrg, "edwin98-tech");
		assert.equal(cfg.maxRetries, 2);
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	it("redacts tokens, webhooks, and custom secrets", () => {
		const raw =
			"SONAR_TOKEN=abc12345 token=gho_SecretGitHubToken99 Bearer my.jwt.tok " +
			"https://discord.com/api/webhooks/123/xyz custom=my-extra-secret";
		const clean = redactSecrets(raw, ["my-extra-secret"]);
		assert.equal(clean.includes("abc12345"), false);
		assert.equal(clean.includes("gho_SecretGitHubToken99"), false);
		assert.equal(clean.includes("my.jwt.tok"), false);
		assert.equal(clean.includes("discord.com/api/webhooks"), false);
		assert.equal(clean.includes("my-extra-secret"), false);
	});
});

describe("crash-safe state machine", () => {
	it("saves atomically, deduplicates tasks, and recovers TIRION_RUNNING without resetting finished stages", () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nightshift-state-"));
		const statePath = path.join(tmpDir, "shift-state.json");
		const state = createInitialState();
		const now = new Date().toISOString();

		const tasks: ShiftTask[] = [
			{
				id: "t-done",
				kind: "SONAR_BUG",
				title: "Already fixed",
				component: "a.ts",
				stage: "PR_READY",
				branchName: "nightshift/t-done",
				retries: 0,
				updatedAt: now,
			},
			{
				id: "t-tested",
				kind: "SONAR_CODE_SMELL",
				title: "Tests passed before crash",
				component: "b.ts",
				stage: "TESTS_PASSED",
				branchName: "nightshift/t-tested",
				retries: 0,
				updatedAt: now,
			},
			{
				id: "t-mid",
				kind: "SONAR_CODE_SMELL",
				title: "Killed mid-Tirion",
				component: "c.ts",
				stage: "TIRION_RUNNING",
				branchName: "nightshift/t-mid",
				retries: 0,
				updatedAt: now,
			},
		];

		assert.equal(upsertTasks(state, tasks), 3);
		assert.equal(upsertTasks(state, tasks), 0);
		saveStateAtomic(statePath, state);

		const reloaded = loadState(statePath);
		const recovered = recoverInterruptedTasks(reloaded);
		assert.equal(recovered.length, 1);
		assert.equal(recovered[0].taskId, "t-mid");
		assert.equal(reloaded.tasks.find((t) => t.id === "t-done")?.stage, "PR_READY");
		assert.equal(reloaded.tasks.find((t) => t.id === "t-tested")?.stage, "TESTS_PASSED");
		const mid = reloaded.tasks.find((t) => t.id === "t-mid");
		assert.equal(mid?.stage, "BRANCHED");
		assert.equal(mid?.needsGitClean, true);

		assert.equal(selectNextTask(reloaded)?.id, "t-tested");

		// Verify downstream PR_DRAFTED and SONAR_CHECKED stages are preserved and prioritized
		const tDrafted: ShiftTask = {
			id: "t-drafted",
			kind: "SONAR_BUG",
			title: "PR drafted before crash",
			component: "d.ts",
			stage: "PR_DRAFTED",
			branchName: "nightshift/t-drafted",
			prNumber: 99,
			retries: 0,
			updatedAt: now,
		};
		const tSonar: ShiftTask = {
			id: "t-sonar",
			kind: "SONAR_BUG",
			title: "Sonar checked before crash",
			component: "e.ts",
			stage: "SONAR_CHECKED",
			branchName: "nightshift/t-sonar",
			prNumber: 100,
			retries: 0,
			updatedAt: now,
		};
		reloaded.tasks.push(tDrafted, tSonar);
		const downstreamRecovered = recoverInterruptedTasks(reloaded);
		assert.equal(downstreamRecovered.length, 0);
		assert.equal(selectNextTask(reloaded)?.id, "t-sonar");

		fs.rmSync(tmpDir, { recursive: true, force: true });
	});
});

describe("sonar triage & tirion exit codes", () => {
	it("holds vulnerabilities and hotspots for human review", () => {
		const issues: SonarIssue[] = [
			{ key: "1", severity: "MAJOR", type: "VULNERABILITY", component: "a.js", message: "cmd injection" },
			{ key: "2", severity: "MINOR", type: "SECURITY_HOTSPOT", component: "b.js", message: "weak hash" },
			{ key: "3", severity: "MAJOR", type: "BUG", component: "c.html", message: "missing title" },
			{ key: "4", severity: "CRITICAL", type: "CODE_SMELL", component: "d.ts", message: "unused var" },
		];
		const res = triageSonarIssues(issues);
		assert.equal(res.heldSecurity.length, 2);
		assert.equal(res.autoFixable.length, 2);
	});

	it("classifies tirion exit codes properly", () => {
		assert.deepEqual(classifyTirionExit(0), { ok: true, timedOut: false, retryable: false });
		assert.deepEqual(classifyTirionExit(75), { ok: false, timedOut: false, retryable: true });
		assert.deepEqual(classifyTirionExit(143), { ok: false, timedOut: true, retryable: true });
		assert.deepEqual(classifyTirionExit(1), { ok: false, timedOut: false, retryable: false });
	});
});

describe("morning report & omega workflow checkpoint resume", () => {
	it("renders secret-redacted markdown and XSS-safe HTML", () => {
		const state = createInitialState();
		state.patrolCount = 4;
		state.tasks.push({
			id: "t-1",
			kind: "SONAR_BUG",
			title: "Fix <script>alert(1)</script> SONAR_TOKEN=secret123",
			component: "users.html",
			stage: "PR_READY",
			branchName: "nightshift/t-1",
			retries: 0,
			prUrl: "https://github.com/edwin98-tech/express-generator-typescript/pull/1",
			updatedAt: new Date().toISOString(),
		});

		const md = buildMorningReportMarkdown(state, "edwin98-tech/express-generator-typescript", "runs/test.log", ["secret123"]);
		assert.equal(md.includes("secret123"), false);
		assert.equal(md.includes("PRs Ready for Human Approval (1)"), true);

		const html = buildMorningReportHtml(md);
		assert.equal(html.includes("<script>alert(1)</script>"), false);
		assert.equal(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"), true);
	});

	it("resumes an Omega AgentWorkflowRunner workflow from checkpoint without repeating completed steps", async () => {
		const calls: string[] = [];
		let failSecondStep = true;

		const stepOne = tool({
			name: "step_one",
			description: "First step",
			inputSchema: { type: "object", properties: {} },
			execute: () => {
				calls.push("step_one");
				return { value: "step1-done" };
			},
		});

		const stepTwo = tool({
			name: "step_two",
			description: "Second step (fails first run, succeeds on resume)",
			inputSchema: { type: "object", properties: {} },
			execute: () => {
				calls.push("step_two");
				if (failSecondStep) {
					throw new Error("simulated crash");
				}
				return { value: "step2-done" };
			},
		});

		const tools = new ToolRegistry();
		tools.register(stepOne);
		tools.register(stepTwo);
		const runtime = new OmegaRuntime({ tools });

		const wf = defineWorkflow({
			id: "crash-resume-test",
			name: "Crash Resume Test",
			steps: [
				inputStep(),
				toolStep("first", "step_one", { arguments: {} }),
				toolStep("second", "step_two", { arguments: {} }),
				outputStep("final", { inputFrom: "nodes.second.content.value" }),
			],
		}).workflow;

		let savedCheckpoint: AgentWorkflowCheckpoint | undefined;
		const runner1 = new AgentWorkflowRunner({
			runtime,
			journal: false,
			onEvent: (ev) => {
				if (ev.kind === "workflow.checkpointed") {
					savedCheckpoint = ev.checkpoint;
				}
			},
		});

		const firstOut = await runner1.run(wf, { input: {} });
		assert.equal(firstOut.status, "failed");
		assert.ok(savedCheckpoint);
		assert.deepEqual(calls, ["step_one", "step_two"]);

		failSecondStep = false;
		const runner2 = new AgentWorkflowRunner({ runtime, journal: false });
		const resumedOut = await runner2.resume(wf, { input: {} }, { checkpoint: savedCheckpoint });
		assert.equal(resumedOut.status, "succeeded");
		assert.equal(resumedOut.output, "step2-done");
		assert.deepEqual(calls, ["step_one", "step_two", "step_two"]);
	});
});

describe("ShiftLogger, Report Delivery & Sonar API", () => {
	it("writes redacted logs and delivers Morning Report markdown + HTML + webhook", async () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nightshift-rep-"));
		const runsDir = path.join(tmpDir, "runs");
		const logger = new ShiftLogger(runsDir, ["tok-secret-1"]);
		logger.log("INFO", "test", "Loaded SONAR_TOKEN=tok-secret-1 safely");
		const logText = fs.readFileSync(logger.getLogFilePath(), "utf8");
		assert.equal(logText.includes("tok-secret-1"), false);
		assert.equal(logText.includes("[REDACTED]"), true);

		const state = createInitialState();
		state.recoveryEvents.push({
			timestamp: new Date().toISOString(),
			taskId: "t-rec",
			fromStage: "TIRION_RUNNING",
			toStage: "BRANCHED",
			action: "recover_interrupted_task",
		});

		const origFetch = globalThis.fetch;
		let webhookCalled = false;
		globalThis.fetch = (async () => {
			webhookCalled = true;
			return new Response(JSON.stringify({ ok: true }), { status: 200 });
		}) as typeof fetch;

		try {
			const res = await writeAndDeliverMorningReport({
				state,
				runsDir,
				targetRepo: "edwin98-tech/express-generator-typescript",
				logFilePath: logger.getLogFilePath(),
				webhookUrl: "https://example.invalid/webhook",
				extraSecrets: ["tok-secret-1"],
			});
			assert.equal(fs.existsSync(res.mdPath), true);
			assert.equal(fs.existsSync(res.htmlPath), true);
			assert.equal(res.webhookSent, true);
			assert.equal(webhookCalled, true);
		} finally {
			globalThis.fetch = origFetch;
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it("fetches SonarCloud open issues and PR quality gate status", async () => {
		const origFetch = globalThis.fetch;
		globalThis.fetch = (async (input: string | URL | Request) => {
			const url = String(input);
			if (url.includes("/api/issues/search")) {
				return new Response(
					JSON.stringify({
						issues: [{ key: "k1", severity: "MAJOR", type: "BUG", component: "a.ts", message: "bug" }],
					}),
					{ status: 200 }
				);
			}
			return new Response(
				JSON.stringify({ projectStatus: { status: "OK", conditions: [] } }),
				{ status: 200 }
			);
		}) as typeof fetch;

		try {
			const issues = await fetchOpenIssues("org_proj", "tok");
			assert.equal(issues.length, 1);
			assert.equal(issues[0].key, "k1");

			const qg = await fetchPullRequestQualityGate("org_proj", 7, "tok");
			assert.equal(qg.status, "OK");
		} finally {
			globalThis.fetch = origFetch;
		}
	});
});

describe("git helpers, coverage discovery, tirion worker & pull-the-plug demo", () => {
	it("creates branches, cleans dirty working tree, and commits/pushes to bare remote", () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nightshift-git-"));
		const bareDir = path.join(tmpDir, "remote.git");
		const workDir = path.join(tmpDir, "work");
		execFileSync("git", ["init", "--bare", bareDir]);
		execFileSync("git", ["clone", bareDir, workDir]);
		execFileSync("git", ["config", "user.name", "test"], { cwd: workDir });
		execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: workDir });
		fs.writeFileSync(path.join(workDir, "README.md"), "# hi\n");
		execFileSync("git", ["add", "."], { cwd: workDir });
		execFileSync("git", ["commit", "-m", "init"], { cwd: workDir });
		execFileSync("git", ["branch", "-M", "main"], { cwd: workDir });
		execFileSync("git", ["push", "-u", "origin", "main"], { cwd: workDir });

		ensureCleanMain(workDir);
		createTaskBranch(workDir, "nightshift/test-1");
		fs.writeFileSync(path.join(workDir, "dirty.txt"), "temp");
		cleanDirtyWorkingTree(workDir);
		assert.equal(fs.existsSync(path.join(workDir, "dirty.txt")), false);

		assert.equal(commitAndPushBranch(workDir, "nightshift/test-1", "empty"), false);
		fs.writeFileSync(path.join(workDir, "fix.txt"), "fixed\n");
		assert.equal(commitAndPushBranch(workDir, "nightshift/test-1", "chore: fix"), true);
		const bad = runCmd("git", ["rev-parse", "--verify", "nonexistent-ref"], workDir);
		assert.equal(bad.ok, false);

		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	it("discovers coverage tasks and runs Scout + pull-the-plug demo", async () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nightshift-scout-"));
		const targetDir = path.join(tmpDir, "target");
		fs.mkdirSync(path.join(targetDir, "bin"), { recursive: true });
		fs.writeFileSync(path.join(targetDir, "bin", "cli.js"), "console.log('hi');\n");

		const cov = buildCoverageTasks(targetDir, new Date().toISOString());
		assert.equal(cov.length, 1);
		assert.equal(cov[0].id, "cov-bin-cli");

		const cfg = loadConfig(tmpDir);
		cfg.targetDir = targetDir;
		cfg.stateFile = path.join(tmpDir, "state", "shift-state.json");
		cfg.runsDir = path.join(tmpDir, "runs");
		cfg.sonarToken = "";

		const state = createInitialState();
		const logger = new ShiftLogger(cfg.runsDir);
		const scoutRes = await runScoutAgent(cfg, state, logger);
		assert.equal(scoutRes.added, 1);

		const demo = await runPullThePlugDemo(cfg, path.join(tmpDir, "demo"));
		assert.equal(demo.recoveredCount, 1);
		assert.equal(demo.skippedCompleted, 1);

		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	it("spawns tirion-worker cleanly and captures exit codes", async () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nightshift-tw-"));
		const okRes = await runTirionPrompt({
			targetDir: tmpDir,
			prompt: "test",
			timeoutSec: 10,
			tirionBin: process.execPath,
			resultFile: path.join(tmpDir, "res", "out.json"),
		});
		// node exits 9 on unknown --cd flag, verifying spawn + exit classification without hanging
		assert.equal(okRes.ok, false);
		assert.equal(okRes.durationMs >= 0, true);
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	it("runs Omega Morning Briefer workflow, runOnce, and bounded runShift cleanly", async () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nightshift-orch-"));
		const cfg = loadConfig(tmpDir);
		cfg.targetDir = path.join(tmpDir, "empty-target");
		fs.mkdirSync(cfg.targetDir, { recursive: true });
		cfg.stateFile = path.join(tmpDir, "state", "shift-state.json");
		cfg.runsDir = path.join(tmpDir, "runs");
		cfg.sonarToken = "";
		cfg.ollamaModel = "nonexistent-fast-fallback";

		const state = createInitialState();
		const logger = new ShiftLogger(cfg.runsDir);
		const brief = await runMorningBrieferWorkflow(cfg, state, logger, path.join(tmpDir, "state"));
		assert.equal(brief.includes("Shift summary:"), true);

		const onceState = await runOnce(cfg);
		assert.equal(onceState.patrolCount >= 1, true);

		const shiftState = await runShift(cfg, { maxHours: 0.0001, maxTasks: 0, patrolIntervalMs: 10 });
		assert.equal(shiftState.patrolCount >= 1, true);

		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	it("exercises runFixerAgent and runGatekeeperAgent retry/failure paths on a temp git repo", async () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nightshift-fg-"));
		const bareDir = path.join(tmpDir, "remote.git");
		const workDir = path.join(tmpDir, "work");
		execFileSync("git", ["init", "--bare", bareDir]);
		execFileSync("git", ["clone", bareDir, workDir]);
		execFileSync("git", ["config", "user.name", "test"], { cwd: workDir });
		execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: workDir });
		fs.mkdirSync(path.join(workDir, "lib", "template"), { recursive: true });
		fs.writeFileSync(
			path.join(workDir, "package.json"),
			JSON.stringify({ name: "root", scripts: { test: "node -e \"process.exit(0)\"" } })
		);
		fs.writeFileSync(
			path.join(workDir, "lib", "template", "package.json"),
			JSON.stringify({
				name: "tpl",
				scripts: {
					test: "node -e \"process.exit(0)\"",
					lint: "node -e \"process.exit(0)\"",
					typecheck: "node -e \"process.exit(0)\"",
				},
			})
		);
		fs.writeFileSync(path.join(workDir, "README.md"), "# target\n");
		execFileSync("git", ["add", "."], { cwd: workDir });
		execFileSync("git", ["commit", "-m", "init"], { cwd: workDir });
		execFileSync("git", ["branch", "-M", "main"], { cwd: workDir });
		execFileSync("git", ["push", "-u", "origin", "main"], { cwd: workDir });

		const cfg = loadConfig(tmpDir);
		cfg.targetDir = workDir;
		cfg.stateFile = path.join(tmpDir, "state", "shift-state.json");
		cfg.runsDir = path.join(tmpDir, "runs");
		cfg.sonarToken = "";
		cfg.maxRetries = 0;

		const state = createInitialState();
		const task: ShiftTask = {
			id: "cov-test-1",
			kind: "TEST_COVERAGE",
			title: "Add unit test",
			component: "lib/template/src/a.ts",
			stage: "QUEUED",
			branchName: "nightshift/cov-test-1",
			retries: 0,
			needsGitClean: true,
			updatedAt: new Date().toISOString(),
		};
		state.tasks.push(task);

		const logger = new ShiftLogger(cfg.runsDir);
		const origPath = process.env.PATH ?? "";
		// Temporarily point PATH away from tirion so runFixerAgent exercises retry->NEEDS_HUMAN cleanly
		process.env.PATH = tmpDir;
		try {
			const fixed = await runFixerAgent(cfg, state, task, logger);
			assert.equal(fixed, false);
			assert.equal(task.stage, "NEEDS_HUMAN");
		} finally {
			process.env.PATH = origPath;
		}

		// Now test Gatekeeper when tests pass but no git diff was produced -> NEEDS_HUMAN
		const task2: ShiftTask = {
			id: "sonar-bug-2",
			kind: "SONAR_BUG",
			title: "Fix html bug",
			component: "lib/template/src/views/users.html",
			line: 10,
			stage: "BRANCHED",
			branchName: "nightshift/sonar-bug-2",
			retries: 0,
			updatedAt: new Date().toISOString(),
		};
		createTaskBranch(workDir, task2.branchName);
		state.tasks.push(task2);
		await runGatekeeperAgent(cfg, state, task2, logger);
		assert.equal(task2.stage, "NEEDS_HUMAN");

		// Test runScoutAgent with mocked SonarCloud issues
		const origFetch = globalThis.fetch;
		globalThis.fetch = (async () =>
			new Response(
				JSON.stringify({
					issues: [
						{ key: "b1", severity: "MAJOR", type: "BUG", component: "proj:src/a.ts", line: 5, message: "bug" },
						{ key: "v1", severity: "CRITICAL", type: "VULNERABILITY", component: "proj:src/b.ts", message: "vuln" },
					],
				}),
				{ status: 200 }
			)) as typeof fetch;
		try {
			cfg.sonarToken = "tok-123";
			const scoutRes = await runScoutAgent(cfg, state, logger);
			assert.equal(scoutRes.held, 1);
			assert.equal(scoutRes.added >= 2, true);
		} finally {
			globalThis.fetch = origFetch;
		}

		fs.rmSync(tmpDir, { recursive: true, force: true });
	});
});
