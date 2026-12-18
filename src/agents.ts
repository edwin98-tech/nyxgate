import fs from "node:fs";
import path from "node:path";
import {
	AgentWorkflowRunner,
	OmegaRuntime,
	ProviderRegistry,
	ToolRegistry,
	agentStep,
	createOllamaChatProvider,
	defineWorkflow,
	inputStep,
	outputStep,
	tool,
	toolStep,
	type AgentSpec,
	type AgentWorkflowCheckpoint,
	type AgentWorkflowRunOutput,
} from "@future-agi/omega-core";
import { FileMemoryStore, createMemoryRecord } from "@future-agi/omega-memory";
import type { ShiftConfig } from "./config.js";
import type { ShiftLogger } from "./logger.js";
import { fetchOpenIssues, fetchPullRequestQualityGate, triageSonarIssues, type SonarIssue } from "./sonar.js";
import {
	cleanDirtyWorkingTree,
	closePrAndDeleteBranch,
	commitAndPushBranch,
	createTaskBranch,
	ensureCleanMain,
	markPrReady,
	openDraftPr,
	runCmd,
} from "./git.js";
import { runTirionPrompt } from "./tirion-worker.js";
import { saveStateAtomic, upsertTasks, type ShiftState, type ShiftTask } from "./state.js";

function toBranchSlug(id: string): string {
	let cleaned = id.replaceAll(/[^a-zA-Z0-9_-]+/g, "-").toLowerCase();
	while (cleaned.startsWith("-")) {
		cleaned = cleaned.slice(1);
	}
	while (cleaned.endsWith("-")) {
		cleaned = cleaned.slice(0, -1);
	}
	return `nightshift/${cleaned.slice(0, 48)}`;
}

function issueToTask(issue: SonarIssue, held: boolean, nowIso: string): ShiftTask {
	const id = `sonar-${issue.key}`;
	return {
		id,
		kind: held ? "SONAR_SECURITY_HELD" : issue.type === "BUG" ? "SONAR_BUG" : "SONAR_CODE_SMELL",
		title: issue.message,
		component: issue.component,
		line: issue.line,
		severity: issue.severity,
		stage: held ? "NEEDS_HUMAN" : "QUEUED",
		branchName: toBranchSlug(id),
		retries: 0,
		lastError: held ? "Security issue held for human triage (never auto-patched)." : undefined,
		updatedAt: nowIso,
	};
}

export function buildCoverageTasks(targetDir: string, nowIso: string): ShiftTask[] {
	const candidates = [
		{ id: "cov-bin-cli", component: "bin/cli.js", title: "Add node --test unit tests for CLI entrypoint" },
		{ id: "cov-lib-generator", component: "lib/express-generator-typescript.js", title: "Add unit tests for generator core" },
		{ id: "cov-scripts-oninit", component: "scripts/onInit.js", title: "Add unit tests for onInit script" },
		{ id: "cov-validators", component: "lib/template/src/common/utils/validators.ts", title: "Add unit tests for validators utility" },
		{ id: "cov-dev-only", component: "lib/template/src/common/utils/dev-only.ts", title: "Add unit tests for dev-only helpers" },
		{ id: "cov-env-constants", component: "lib/template/src/common/constants/env.constants.ts", title: "Cover uncovered branches in env.constants.ts" },
		{ id: "cov-user-module", component: "lib/template/src/entities/User/module.ts", title: "Cover uncovered User entity helper branches" },
		{ id: "cov-mock-orm", component: "lib/template/src/repos/MockOrm.ts", title: "Cover uncovered MockOrm branches" },
	];

	const tasks: ShiftTask[] = [];
	for (const item of candidates) {
		if (fs.existsSync(path.join(targetDir, item.component))) {
			tasks.push({
				id: item.id,
				kind: "TEST_COVERAGE",
				title: item.title,
				component: item.component,
				stage: "QUEUED",
				branchName: toBranchSlug(item.id),
				retries: 0,
				updatedAt: nowIso,
			});
		}
	}
	return tasks;
}

export async function runScoutAgent(
	config: ShiftConfig,
	state: ShiftState,
	logger: ShiftLogger
): Promise<{ added: number; held: number }> {
	const nowIso = new Date().toISOString();
	state.patrolCount += 1;
	state.lastPatrolAt = nowIso;

	let issues: SonarIssue[] = [];
	if (config.sonarToken) {
		issues = await fetchOpenIssues(config.targetProjectKey, config.sonarToken);
	} else {
		logger.log("WARN", "scout", "SONAR_TOKEN not configured; skipping remote SonarCloud query.");
	}

	const { autoFixable, heldSecurity } = triageSonarIssues(issues);
	const incoming: ShiftTask[] = [
		...heldSecurity.map((i) => issueToTask(i, true, nowIso)),
		...autoFixable.map((i) => issueToTask(i, false, nowIso)),
		...buildCoverageTasks(config.targetDir, nowIso),
	];

	const added = upsertTasks(state, incoming);
	saveStateAtomic(config.stateFile, state);
	logger.log(
		"INFO",
		"scout",
		`Patrol #${state.patrolCount}: fetched ${issues.length} SonarCloud issues (${heldSecurity.length} held security, ${autoFixable.length} auto-fixable); added ${added} new tasks.`
	);

	return { added, held: heldSecurity.length };
}

function buildFixerPrompt(task: ShiftTask): string {
	const fileHint = task.component.includes(":") ? task.component.split(":")[1] : task.component;
	const lineHint = task.line ? ` around line ${task.line}` : "";

	if (task.kind === "TEST_COVERAGE") {
		const isTemplate = fileHint.startsWith("lib/template/");
		const testHint = isTemplate
			? "Create or update a TypeScript test file under tests/ (ending in .test.ts) and run `npm test` inside lib/template."
			: "Create or update a JavaScript test file under tests/ (ending in .test.js) and run `node --test tests/*.test.js`.";
		return [
			`Task: ${task.title}`,
			`Target file: ${fileHint}`,
			`Read ONLY ${fileHint} (do not run repo_map or explore unrelated directories).`,
			`Add focused unit tests using Node's built-in node:test and node:assert/strict without modifying unrelated files.`,
			testHint,
		].join("\n");
	}

	return [
		`Fix this SonarQube ${task.kind === "SONAR_BUG" ? "bug" : "code smell"}:`,
		`- File: ${fileHint}${lineHint}`,
		`- Issue: ${task.title}`,
		`Read ONLY ${fileHint} (do not run repo_map or explore unrelated directories).`,
		`Make the minimal safe fix without altering unrelated files, and verify existing tests still pass.`,
	].join("\n");
}

function resolveWorkDir(targetDir: string, component: string): string {
	const rel = component.includes(":") ? component.split(":")[1] : component;
	if (rel.startsWith("lib/template/")) {
		return path.join(targetDir, "lib", "template");
	}
	return targetDir;
}

export async function runFixerAgent(
	config: ShiftConfig,
	state: ShiftState,
	task: ShiftTask,
	logger: ShiftLogger
): Promise<boolean> {
	if (task.stage === "QUEUED") {
		ensureCleanMain(config.targetDir);
		createTaskBranch(config.targetDir, task.branchName);
		task.stage = "BRANCHED";
		task.updatedAt = new Date().toISOString();
		saveStateAtomic(config.stateFile, state);
		logger.log("INFO", "fixer", `Created branch ${task.branchName} for ${task.id}`);
	}

	if (task.needsGitClean) {
		cleanDirtyWorkingTree(config.targetDir);
		task.needsGitClean = false;
		logger.log("RECOVERY", "fixer", `Cleaned dirty git working tree for ${task.id}`);
	}

	task.stage = "TIRION_RUNNING";
	task.updatedAt = new Date().toISOString();
	saveStateAtomic(config.stateFile, state);

	const workDir = resolveWorkDir(config.targetDir, task.component);
	const resultFile = path.join(config.runsDir, "tirion-results", `${task.id}-attempt-${task.retries + 1}.json`);
	logger.log("INFO", "fixer", `Invoking tirion --prompt for ${task.id} in ${workDir} (attempt ${task.retries + 1})`);

	const res = await runTirionPrompt({
		targetDir: workDir,
		prompt: buildFixerPrompt(task),
		timeoutSec: config.tirionTimeoutSec,
		resultFile,
		model: config.ollamaModel,
	});

	if (!res.ok) {
		task.retries += 1;
		task.lastError = `Tirion exited ${res.exitCode}${res.timedOut ? " (timeout)" : ""}`;
		if (task.retries > config.maxRetries) {
			closePrAndDeleteBranch(config.targetDir, task.prNumber, task.branchName);
			task.stage = "NEEDS_HUMAN";
			logger.log("WARN", "fixer", `Task ${task.id} exceeded max retries (${config.maxRetries}); marked NEEDS_HUMAN.`);
		} else {
			cleanDirtyWorkingTree(config.targetDir);
			task.stage = "BRANCHED";
			logger.log("WARN", "fixer", `Task ${task.id} attempt failed (exit ${res.exitCode}); reset to BRANCHED for retry.`);
		}
		task.updatedAt = new Date().toISOString();
		saveStateAtomic(config.stateFile, state);
		return false;
	}

	logger.log("INFO", "fixer", `Tirion completed ${task.id} in ${Math.round(res.durationMs / 1000)}s`);
	return true;
}

function runLocalChecks(targetDir: string): { ok: boolean; reason?: string } {
	const templateDir = path.join(targetDir, "lib", "template");
	const checks: Array<{ name: string; cwd: string; args: string[] }> = [
		{ name: "template test", cwd: templateDir, args: ["test"] },
		{ name: "template lint", cwd: templateDir, args: ["run", "lint"] },
		{ name: "template typecheck", cwd: templateDir, args: ["run", "typecheck"] },
		{ name: "root test", cwd: targetDir, args: ["test"] },
	];

	for (const check of checks) {
		const out = runCmd("npm", check.args, check.cwd, 120000);
		if (!out.ok) {
			return { ok: false, reason: `${check.name} failed: ${(out.stderr || out.stdout).slice(0, 300)}` };
		}
	}
	return { ok: true };
}

async function pollPrQualityGate(
	projectKey: string,
	prNumber: number,
	token: string,
	attempts = 6,
	delayMs = 10000
): Promise<"OK" | "ERROR" | "PENDING"> {
	for (let i = 0; i < attempts; i += 1) {
		try {
			const qg = await fetchPullRequestQualityGate(projectKey, prNumber, token);
			if (qg.status === "OK" || qg.status === "ERROR") {
				return qg.status;
			}
		} catch {
			// PR analysis may still be registering on SonarCloud
		}
		await new Promise((resolve) => setTimeout(resolve, delayMs));
	}
	return "PENDING";
}

export async function runGatekeeperAgent(
	config: ShiftConfig,
	state: ShiftState,
	task: ShiftTask,
	logger: ShiftLogger
): Promise<void> {
	if (task.stage === "BRANCHED" || task.stage === "TIRION_RUNNING") {
		const checks = runLocalChecks(config.targetDir);
		if (!checks.ok) {
			task.retries += 1;
			task.lastError = checks.reason;
			if (task.retries > config.maxRetries) {
				closePrAndDeleteBranch(config.targetDir, task.prNumber, task.branchName);
				task.stage = "NEEDS_HUMAN";
				logger.log("WARN", "gatekeeper", `Checks failed permanently for ${task.id}: ${checks.reason}`);
			} else {
				cleanDirtyWorkingTree(config.targetDir);
				task.stage = "BRANCHED";
				logger.log("WARN", "gatekeeper", `Checks failed for ${task.id}, retrying: ${checks.reason}`);
			}
			task.updatedAt = new Date().toISOString();
			saveStateAtomic(config.stateFile, state);
			return;
		}
		task.stage = "TESTS_PASSED";
		task.updatedAt = new Date().toISOString();
		saveStateAtomic(config.stateFile, state);
		logger.log("INFO", "gatekeeper", `Local tests/lint/typecheck passed for ${task.id}`);
	}

	if (task.stage === "TESTS_PASSED") {
		const committed = commitAndPushBranch(
			config.targetDir,
			task.branchName,
			`chore(nightshift): ${task.title.slice(0, 60)} [${task.id}]`
		);
		if (!committed) {
			closePrAndDeleteBranch(config.targetDir, undefined, task.branchName);
			task.stage = "NEEDS_HUMAN";
			task.lastError = "Tirion produced no git diff to commit.";
			task.updatedAt = new Date().toISOString();
			saveStateAtomic(config.stateFile, state);
			logger.log("WARN", "gatekeeper", `No diff produced for ${task.id}; marked NEEDS_HUMAN.`);
			return;
		}

		const pr = openDraftPr(
			config.targetDir,
			task.branchName,
			`[NightShift] ${task.title.slice(0, 72)}`,
			`Automated fix/test for \`${task.id}\` (\`${task.component}\`) generated by Tirion and verified locally.\n\nWaiting on SonarCloud PR Quality Gate before marking ready for human review.`
		);
		task.prNumber = pr.number;
		task.prUrl = pr.url;
		task.stage = "PR_DRAFTED";
		task.updatedAt = new Date().toISOString();
		saveStateAtomic(config.stateFile, state);
		logger.log("INFO", "gatekeeper", `Opened Draft PR #${pr.number} (${pr.url}) for ${task.id}`);
	}

	if ((task.stage === "PR_DRAFTED" || task.stage === "SONAR_CHECKED") && task.prNumber) {
		const status = config.sonarToken
			? await pollPrQualityGate(config.targetProjectKey, task.prNumber, config.sonarToken)
			: "OK";

		if (status === "ERROR") {
			closePrAndDeleteBranch(config.targetDir, task.prNumber, task.branchName);
			task.stage = "NEEDS_HUMAN";
			task.lastError = "SonarCloud PR Quality Gate failed.";
			task.updatedAt = new Date().toISOString();
			saveStateAtomic(config.stateFile, state);
			logger.log("WARN", "gatekeeper", `PR #${task.prNumber} failed SonarCloud gate; closed and marked NEEDS_HUMAN.`);
			return;
		}

		task.stage = "SONAR_CHECKED";
		task.updatedAt = new Date().toISOString();
		saveStateAtomic(config.stateFile, state);

		markPrReady(config.targetDir, task.prNumber);
		task.stage = "PR_READY";
		task.updatedAt = new Date().toISOString();
		saveStateAtomic(config.stateFile, state);
		logger.log("INFO", "gatekeeper", `PR #${task.prNumber} promoted to Ready for Review (${status}).`);
	}
}

export async function runMorningBrieferWorkflow(
	config: ShiftConfig,
	state: ShiftState,
	logger: ShiftLogger,
	checkpointDir = "state"
): Promise<string> {
	const prReady = state.tasks.filter((t) => t.stage === "PR_READY").length;
	const held = state.tasks.filter((t) => t.kind === "SONAR_SECURITY_HELD").length;
	const needsHuman = state.tasks.filter(
		(t) => t.stage === "NEEDS_HUMAN" && t.kind !== "SONAR_SECURITY_HELD"
	).length;
	const fallback = `Shift summary: ${prReady} PR(s) ready for approval, ${held} security item(s) held, ${needsHuman} item(s) needing review, ${state.recoveryEvents.length} crash recovery event(s).`;

	try {
		fs.mkdirSync(checkpointDir, { recursive: true });
		try {
			const memoryStore = new FileMemoryStore(path.join(checkpointDir, "omega-memory.json"));
			const record = createMemoryRecord({
				kind: "episodic",
				content: fallback,
				scope: "workspace",
				workspaceId: "nyxgate",
				tags: ["morning-report", `patrols:${state.patrolCount}`],
				importance: 0.8,
			});
			await memoryStore.put(record);
		} catch {
			// Windows non-admin shells may disallow symlink locks used by FileMemoryStore
		}

		const provider = createOllamaChatProvider({
			model: config.ollamaModel,
			numCtx: 16384,
			keepAlive: "30m",
		});

		const summarizeTool = tool({
			name: "summarize_shift_metrics",
			description: "Return counts of PRs ready, held security items, failures, and crash recoveries.",
			inputSchema: {
				type: "object",
				properties: {},
			},
			execute: () => ({
				patrols: state.patrolCount,
				prReady,
				heldSecurity: held,
				needsHuman,
				recoveries: state.recoveryEvents.length,
			}),
		});

		const tools = new ToolRegistry();
		tools.register(summarizeTool);
		const providers = new ProviderRegistry().register(provider);
		const runtime = new OmegaRuntime({ tools, providers });

		const brieferSpec: AgentSpec = {
			id: "briefer",
			name: "Morning Briefer",
			instructions: "Write a concise, honest two-sentence morning shift handover based strictly on the provided metrics.",
			model: provider.id,
			tools: [],
		};

		const workflow = defineWorkflow({
			id: "morning-briefer",
			name: "Morning Briefer Workflow",
			steps: [
				inputStep(),
				toolStep("metrics", "summarize_shift_metrics", { arguments: {} }),
				agentStep("brief", brieferSpec, {
					input:
						"Summarize this overnight shift honestly in 2 sentences: patrols={{nodes.metrics.content.patrols}}, " +
						"prReady={{nodes.metrics.content.prReady}}, heldSecurity={{nodes.metrics.content.heldSecurity}}, " +
						"needsHuman={{nodes.metrics.content.needsHuman}}, recoveries={{nodes.metrics.content.recoveries}}.",
				}),
				outputStep("final", { inputFrom: "nodes.brief.content" }),
			],
		}).workflow;

		const checkpointFile = path.join(checkpointDir, "omega-checkpoint.json");
		const runner = new AgentWorkflowRunner({
			runtime,
			agents: [brieferSpec],
			journal: false,
			onEvent: (event) => {
				if (event.kind === "workflow.checkpointed") {
					const tmp = `${checkpointFile}.tmp`;
					fs.writeFileSync(tmp, JSON.stringify({ workflowRunId: event.workflowRunId, checkpoint: event.checkpoint }));
					fs.renameSync(tmp, checkpointFile);
				}
			},
		});

		const out: AgentWorkflowRunOutput = await runner.run(workflow, { input: { patrolCount: state.patrolCount } });
		const text = typeof out.output === "string" && out.output.trim() ? out.output.trim() : fallback;
		logger.log("INFO", "briefer", `Omega Morning Briefer workflow completed (${out.status}).`);
		return text;
	} catch (error) {
		logger.log("WARN", "briefer", `Omega Briefer fallback used: ${(error as Error).message}`);
		return fallback;
	}
}

export {
	AgentWorkflowRunner,
	defineWorkflow,
	inputStep,
	toolStep,
	agentStep,
	outputStep,
	tool,
	OmegaRuntime,
	ProviderRegistry,
	ToolRegistry,
	createOllamaChatProvider,
	FileMemoryStore,
	type AgentWorkflowCheckpoint,
};
