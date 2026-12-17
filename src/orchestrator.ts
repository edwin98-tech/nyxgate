import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ShiftConfig } from "./config.js";
import { ShiftLogger } from "./logger.js";
import { loadState, recoverInterruptedTasks, saveStateAtomic, type ShiftState, type ShiftTask, type TaskStage } from "./state.js";
import { runFixerAgent, runGatekeeperAgent, runMorningBrieferWorkflow, runScoutAgent } from "./agents.js";
import { writeAndDeliverMorningReport } from "./report.js";

const STAGE_PRIORITY: readonly TaskStage[] = [
	"SONAR_CHECKED",
	"PR_DRAFTED",
	"TESTS_PASSED",
	"TIRION_RUNNING",
	"BRANCHED",
	"QUEUED",
];

export function selectNextTask(state: ShiftState): ShiftTask | undefined {
	for (const stage of STAGE_PRIORITY) {
		const found = state.tasks.find((task) => task.stage === stage);
		if (found) {
			return found;
		}
	}
	return undefined;
}

export async function processOneTask(
	config: ShiftConfig,
	state: ShiftState,
	task: ShiftTask,
	logger: ShiftLogger
): Promise<void> {
	if (task.stage === "QUEUED" || task.stage === "BRANCHED" || task.stage === "TIRION_RUNNING") {
		const fixed = await runFixerAgent(config, state, task, logger);
		if (!fixed) {
			return;
		}
	}

	if (task.stage !== "PR_READY" && task.stage !== "NEEDS_HUMAN") {
		await runGatekeeperAgent(config, state, task, logger);
	}
}

async function sleepInterruptible(ms: number, shouldStop: () => boolean): Promise<void> {
	const stepMs = 1000;
	let remaining = ms;
	while (remaining > 0 && !shouldStop()) {
		const chunk = Math.min(remaining, stepMs);
		await new Promise((resolve) => setTimeout(resolve, chunk));
		remaining -= chunk;
	}
}

async function finalizeShiftReport(
	config: ShiftConfig,
	state: ShiftState,
	logger: ShiftLogger
): Promise<void> {
	const summary = await runMorningBrieferWorkflow(config, state, logger, path.dirname(config.stateFile));
	logger.log("INFO", "orchestrator", `Morning summary: ${summary}`);

	const delivered = await writeAndDeliverMorningReport({
		state,
		runsDir: config.runsDir,
		targetRepo: config.targetRepo,
		logFilePath: logger.getLogFilePath(),
		webhookUrl: config.morningWebhookUrl,
		extraSecrets: config.sonarToken ? [config.sonarToken] : [],
	});
	logger.log(
		"INFO",
		"briefer",
		`Morning Report written to ${delivered.mdPath} and ${delivered.htmlPath} (webhook=${delivered.webhookSent}).`
	);
}

export async function runShift(
	config: ShiftConfig,
	opts: { maxHours?: number; maxTasks?: number; patrolIntervalMs?: number } = {}
): Promise<ShiftState> {
	const logger = new ShiftLogger(config.runsDir, config.sonarToken ? [config.sonarToken] : []);
	const state = loadState(config.stateFile);

	const recovered = recoverInterruptedTasks(state);
	if (recovered.length > 0) {
		saveStateAtomic(config.stateFile, state);
		for (const event of recovered) {
			logger.log(
				"RECOVERY",
				"orchestrator",
				`Recovered ${event.taskId} from ${event.fromStage} -> ${event.toStage} (${event.action})`
			);
		}
	}

	let stopRequested = false;
	const onSignal = (signal: string): void => {
		stopRequested = true;
		logger.log("WARN", "orchestrator", `Received ${signal}; finishing current checkpoint and shutting down safely.`);
	};
	process.on("SIGINT", onSignal);
	process.on("SIGTERM", onSignal);

	const shiftMs = (opts.maxHours ?? config.shiftHours) * 3600 * 1000;
	const patrolMs = opts.patrolIntervalMs ?? config.patrolIntervalMin * 60 * 1000;
	const deadline = Date.now() + shiftMs;
	let processed = 0;

	logger.log(
		"INFO",
		"orchestrator",
		`Starting SonarGate Night Crew shift for ${(opts.maxHours ?? config.shiftHours).toFixed(2)}h on ${config.targetRepo}`
	);

	try {
		while (!stopRequested && Date.now() < deadline) {
			try {
				await runScoutAgent(config, state, logger);
			} catch (err) {
				logger.log("ERROR", "scout", `Scout patrol failed: ${(err as Error).message}`);
			}

			const nextTask = selectNextTask(state);
			if (nextTask && (opts.maxTasks === undefined || processed < opts.maxTasks)) {
				await processOneTask(config, state, nextTask, logger);
				processed += 1;
				continue;
			}

			const remainingMin = Math.max(0, Math.round((deadline - Date.now()) / 60000));
			logger.log("INFO", "orchestrator", `Patrol idle; sleeping ${Math.round(patrolMs / 60000)}m (${remainingMin}m left in shift).`);
			await sleepInterruptible(Math.min(patrolMs, Math.max(0, deadline - Date.now())), () => stopRequested);
		}

		await finalizeShiftReport(config, state, logger);
	} finally {
		process.off("SIGINT", onSignal);
		process.off("SIGTERM", onSignal);
	}

	return state;
}

export async function runOnce(config: ShiftConfig): Promise<ShiftState> {
	const logger = new ShiftLogger(config.runsDir, config.sonarToken ? [config.sonarToken] : []);
	const state = loadState(config.stateFile);

	const recovered = recoverInterruptedTasks(state);
	if (recovered.length > 0) {
		saveStateAtomic(config.stateFile, state);
		for (const event of recovered) {
			logger.log("RECOVERY", "orchestrator", `Recovered ${event.taskId}: ${event.fromStage} -> ${event.toStage}`);
		}
	}

	await runScoutAgent(config, state, logger);
	const nextTask = selectNextTask(state);
	if (nextTask) {
		await processOneTask(config, state, nextTask, logger);
	} else {
		logger.log("INFO", "orchestrator", "No actionable queued tasks found.");
	}

	await finalizeShiftReport(config, state, logger);
	return state;
}

export async function runPullThePlugDemo(
	config: ShiftConfig,
	demoDir = path.join("state", "demo-crash")
): Promise<{ killedPid: number; recoveredCount: number; skippedCompleted: number; totalTasks: number }> {
	fs.mkdirSync(demoDir, { recursive: true });
	const demoStateFile = path.join(demoDir, "shift-state.json");
	const logger = new ShiftLogger(config.runsDir, config.sonarToken ? [config.sonarToken] : []);
	const nowIso = new Date().toISOString();

	const seedState: ShiftState = {
		version: 1,
		startedAt: nowIso,
		patrolCount: 1,
		tasks: [
			{
				id: "demo-completed-task",
				kind: "SONAR_CODE_SMELL",
				title: "Completed code smell fix (must NOT repeat)",
				component: "lib/template/tests/support/agent.ts",
				stage: "PR_READY",
				branchName: "nightshift/demo-completed-task",
				retries: 0,
				prNumber: 1,
				prUrl: `https://github.com/${config.targetRepo}/pull/1`,
				updatedAt: nowIso,
			},
			{
				id: "demo-midflight-task",
				kind: "SONAR_BUG",
				title: "Interrupted mid-Tirion task (must resume from BRANCHED)",
				component: "lib/template/src/views/users.html",
				stage: "TIRION_RUNNING",
				branchName: "nightshift/demo-midflight-task",
				retries: 0,
				updatedAt: nowIso,
			},
		],
		recoveryEvents: [],
	};
	saveStateAtomic(demoStateFile, seedState);
	logger.log("INFO", "demo-crash", `Saved checkpoint to ${demoStateFile} with 1 PR_READY and 1 TIRION_RUNNING task.`);

	const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
	const killedPid = child.pid ?? -1;
	await new Promise((resolve) => setTimeout(resolve, 250));
	child.kill("SIGKILL");
	await new Promise<void>((resolve) => child.once("exit", () => resolve()));
	logger.log("RECOVERY", "demo-crash", `Simulated pull-the-plug SIGKILL on worker PID ${killedPid} mid-TIRION_RUNNING.`);

	const reloaded = loadState(demoStateFile);
	const recovered = recoverInterruptedTasks(reloaded);
	saveStateAtomic(demoStateFile, reloaded);

	const skippedCompleted = reloaded.tasks.filter((t) => t.stage === "PR_READY").length;
	for (const event of recovered) {
		logger.log(
			"RECOVERY",
			"demo-crash",
			`Resumed after kill: ${event.taskId} reset ${event.fromStage} -> ${event.toStage}; skipped ${skippedCompleted} completed PR_READY task(s).`
		);
	}

	return {
		killedPid,
		recoveredCount: recovered.length,
		skippedCompleted,
		totalTasks: reloaded.tasks.length,
	};
}
