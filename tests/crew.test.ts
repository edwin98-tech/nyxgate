import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, parseDotEnv } from "../src/config.js";
import { redactSecrets } from "../src/logger.js";
import {
	createInitialState,
	loadState,
	recoverInterruptedTasks,
	saveStateAtomic,
	upsertTasks,
	type ShiftTask,
} from "../src/state.js";
import { triageSonarIssues, type SonarIssue } from "../src/sonar.js";
import { classifyTirionExit } from "../src/tirion-worker.js";
import { selectNextTask } from "../src/orchestrator.js";
import { buildMorningReportHtml, buildMorningReportMarkdown } from "../src/report.js";
import {
	AgentWorkflowRunner,
	OmegaRuntime,
	ToolRegistry,
	defineWorkflow,
	inputStep,
	outputStep,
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
