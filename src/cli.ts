import path from "node:path";
import { loadConfig } from "./config.js";
import { ShiftLogger } from "./logger.js";
import { loadState } from "./state.js";
import { runOnce, runPullThePlugDemo, runShift } from "./orchestrator.js";
import { runMorningBrieferWorkflow } from "./agents.js";
import { writeAndDeliverMorningReport } from "./report.js";

interface ParseResult {
	hours?: number;
	patrolMin?: number;
}

function parseFlags(): ParseResult {
	const args: ParseResult = {};
	for (let i = 2; i < process.argv.length; i += 1) {
		const flag = process.argv[i];
		const next = process.argv[i + 1];
		if (flag === "--hours" && next) {
			args.hours = Number.parseFloat(next);
			i += 1;
		} else if (flag === "--patrol-min" && next) {
			args.patrolMin = Number.parseFloat(next);
			i += 1;
		}
	}
	return args;
}

function printHelp(): void {
	console.log(`
Usage: node dist/src/cli.js <command> [options]

Commands:
  shift [options]    Run continuous overnight shift (default)
  once               Run a single patrol + task cycle
  demo-crash         Run pull-the-plug crash recovery verification
  report             Generate and deliver Morning Report
  --help, -h         Show this help message

Options:
  --hours <N>        Maximum hours to run (for shift command)
  --patrol-min <N>   Patrol interval in minutes (for shift command)
`);
}

async function main(): Promise<void> {
	const command = process.argv[2] ?? "shift";

	switch (command) {
		case "shift": {
			const config = loadConfig();
			const flags = parseFlags();
			await runShift(config, {
				maxHours: flags.hours,
				patrolIntervalMs: flags.patrolMin === undefined ? undefined : flags.patrolMin * 60_000,
			});
			break;
		}
		case "once": {
			const config = loadConfig();
			await runOnce(config);
			break;
		}
		case "demo-crash": {
			const config = loadConfig();
			const result = await runPullThePlugDemo(config);
			console.log(JSON.stringify(result, null, 2));
			break;
		}
		case "report": {
			const config = loadConfig();
			const extraSecrets = config.sonarToken ? [config.sonarToken] : [];
			const state = loadState(config.stateFile);
			const logger = new ShiftLogger(config.runsDir, extraSecrets);
			const summary = await runMorningBrieferWorkflow(
				config,
				state,
				logger,
				path.dirname(config.stateFile)
			);
			const delivered = await writeAndDeliverMorningReport({
				state,
				runsDir: config.runsDir,
				targetRepo: config.targetRepo,
				logFilePath: logger.getLogFilePath(),
				webhookUrl: config.morningWebhookUrl,
				extraSecrets,
			});
			console.log(summary);
			console.log(`Morning report written to: ${delivered.mdPath} and ${delivered.htmlPath}`);
			break;
		}
		case "--help":
		case "-h":
			printHelp();
			break;
		default:
			console.error(`Unknown command: ${command}`);
			printHelp();
			process.exitCode = 1;
	}
}

try {
	await main();
} catch (error) {
	console.error(error);
	process.exitCode = 1;
}
