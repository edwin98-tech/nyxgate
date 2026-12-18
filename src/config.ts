import fs from "node:fs";
import path from "node:path";

export interface ShiftConfig {
	sonarToken: string;
	sonarOrg: string;
	targetRepo: string;
	targetDir: string;
	targetProjectKey: string;
	ollamaModel: string;
	tirionTimeoutSec: number;
	maxRetries: number;
	patrolIntervalMin: number;
	shiftHours: number;
	morningWebhookUrl?: string;
	stateFile: string;
	runsDir: string;
}

export function parseDotEnv(content: string): Record<string, string> {
	const result: Record<string, string> = {};
	for (const line of content.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) {
			continue;
		}
		const eqIndex = trimmed.indexOf("=");
		if (eqIndex === -1) {
			continue;
		}
		const key = trimmed.slice(0, eqIndex).trim();
		let value = trimmed.slice(eqIndex + 1).trim();
		// Trim optional surrounding quotes
		if ((value.startsWith('"') && value.endsWith('"')) ||
			(value.startsWith("'") && value.endsWith("'"))) {
			value = value.slice(1, -1);
		}
		result[key] = value;
	}
	return result;
}

export function loadConfig(cwd = process.cwd()): ShiftConfig {
	const envFile = path.join(cwd, ".env");
	let envMap: Record<string, string> = {};
	if (fs.existsSync(envFile)) {
		const content = fs.readFileSync(envFile, "utf-8");
		envMap = parseDotEnv(content);
	}

	return {
		sonarToken: process.env.SONAR_TOKEN ?? envMap.SONAR_TOKEN ?? "",
		sonarOrg: process.env.SONAR_ORG ?? envMap.SONAR_ORG ?? "edwin98-tech",
		targetRepo: process.env.TARGET_REPO ?? envMap.TARGET_REPO ?? "edwin98-tech/express-generator-typescript",
		targetDir: process.env.TARGET_DIR ?? envMap.TARGET_DIR ?? ".targets/express-generator-typescript",
		targetProjectKey: process.env.TARGET_PROJECT_KEY ?? envMap.TARGET_PROJECT_KEY ?? "edwin98-tech_express-generator-typescript",
		ollamaModel: process.env.OLLAMA_MODEL ?? envMap.OLLAMA_MODEL ?? "qwen3.5:4b-q8_0",
		tirionTimeoutSec: Number.parseInt(process.env.TIRION_TIMEOUT_SEC ?? envMap.TIRION_TIMEOUT_SEC ?? "300", 10),
		maxRetries: Number.parseInt(process.env.MAX_RETRIES ?? envMap.MAX_RETRIES ?? "2", 10),
		patrolIntervalMin: Number.parseInt(process.env.PATROL_INTERVAL_MIN ?? envMap.PATROL_INTERVAL_MIN ?? "15", 10),
		shiftHours: Number.parseFloat(process.env.SHIFT_HOURS ?? envMap.SHIFT_HOURS ?? "6.2"),
		morningWebhookUrl: process.env.MORNING_WEBHOOK_URL ?? envMap.MORNING_WEBHOOK_URL,
		stateFile: process.env.STATE_FILE ?? envMap.STATE_FILE ?? "state/shift-state.json",
		runsDir: process.env.RUNS_DIR ?? envMap.RUNS_DIR ?? "runs",
	};
}
