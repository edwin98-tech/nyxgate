import fs from "node:fs";
import path from "node:path";
import type { ShiftState, ShiftTask, TaskKind } from "./state.js";
import { redactSecrets } from "./logger.js";

export interface ReportOptions {
	state: ShiftState;
	runsDir: string;
	targetRepo: string;
	logFilePath: string;
	webhookUrl?: string;
	extraSecrets?: string[];
}

function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

function formatTaskBullets(tasks: ShiftTask[]): string {
	if (tasks.length === 0) {
		return "*None.*\n\n";
	}
	return tasks
		.map((task) => {
			const link = task.prUrl ? `[${task.id}](${task.prUrl})` : `\`${task.id}\``;
			const loc = task.line ? `:${task.line}` : "";
			const err = task.lastError ? `\n  - Note: ${task.lastError}` : "";
			return `- ${link} — ${task.title} (\`${task.component}${loc}\`)${err}`;
		})
		.join("\n") + "\n\n";
}

export function buildMorningReportMarkdown(
	state: ShiftState,
	targetRepo: string,
	logFilePath: string,
	extraSecrets: string[] = []
): string {
	const now = new Date();
	const dateStr = now.toISOString().split("T")[0];
	const kinds: TaskKind[] = ["SONAR_BUG", "SONAR_CODE_SMELL", "TEST_COVERAGE", "SONAR_SECURITY_HELD"];

	const countLines = kinds
		.map((kind) => `- **${kind}:** ${state.tasks.filter((t) => t.kind === kind).length}`)
		.join("\n");

	const prReady = state.tasks.filter((t) => t.stage === "PR_READY");
	const securityHeld = state.tasks.filter((t) => t.kind === "SONAR_SECURITY_HELD");
	const humanReview = state.tasks.filter(
		(t) => t.stage === "NEEDS_HUMAN" && t.kind !== "SONAR_SECURITY_HELD"
	);

	let recoverySection = "*No crash recovery events recorded.*\n\n";
	if (state.recoveryEvents.length > 0) {
		const rows = state.recoveryEvents
			.map((e) => `| ${e.timestamp} | \`${e.taskId}\` | ${e.fromStage} | ${e.toStage} | ${e.action} |`)
			.join("\n");
		recoverySection =
			`| Timestamp | Task ID | From | To | Action |\n` +
			`|---|---|---|---|---|\n` +
			`${rows}\n\n`;
	}

	const raw = [
		`# SonarGate Night Crew — Morning Report`,
		``,
		`**Target Repo:** \`${targetRepo}\``,
		`**Generated:** ${now.toISOString()} (${dateStr})`,
		`**Started At:** ${state.startedAt}`,
		`**Patrol Ticks:** ${state.patrolCount}`,
		`**Total Tracked Tasks:** ${state.tasks.length}`,
		``,
		`## Summary by Task Kind`,
		countLines,
		``,
		`## PRs Ready for Human Approval (${prReady.length})`,
		formatTaskBullets(prReady),
		`## Security Items Held for Human Triage (${securityHeld.length})`,
		formatTaskBullets(securityHeld),
		`## Needs Human Review / Failed (${humanReview.length})`,
		formatTaskBullets(humanReview),
		`## Crash Recovery Events (${state.recoveryEvents.length})`,
		recoverySection,
		`---`,
		`*Full timestamped log:* \`${logFilePath}\``,
		``,
	].join("\n");

	return redactSecrets(raw, extraSecrets);
}

export function buildMorningReportHtml(
	markdown: string,
	title = "SonarGate Night Crew — Morning Report"
): string {
	const escaped = escapeHtml(markdown);
	const safeTitle = escapeHtml(title);

	return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${safeTitle}</title>
    <style>
        body {
            background-color: #121417;
            color: #e6edf3;
            font-family: 'Segoe UI', system-ui, sans-serif;
            padding: 24px;
        }
        .container {
            max-width: 960px;
            margin: 0 auto;
            background-color: #1c2128;
            padding: 28px;
            border-radius: 10px;
            border: 1px solid #30363d;
        }
        h1 {
            color: #58a6ff;
            margin-bottom: 16px;
            font-size: 22px;
        }
        pre {
            background-color: #0d1117;
            padding: 18px;
            border-radius: 6px;
            overflow-x: auto;
            white-space: pre-wrap;
            font-family: 'Consolas', 'Courier New', monospace;
            font-size: 13px;
            line-height: 1.55;
        }
    </style>
</head>
<body>
    <div class="container">
        <h1>${safeTitle}</h1>
        <pre>${escaped}</pre>
    </div>
</body>
</html>`;
}

/**
 * Write the morning report to files and optionally send via webhook.
 * 
 * @param opts - Configuration including state, directories, and webhook URL
 * @returns Object with paths to written files and webhook delivery status
 */
export async function writeAndDeliverMorningReport(
	opts: ReportOptions
): Promise<{ mdPath: string; htmlPath: string; webhookSent: boolean }> {
	const { state, runsDir, targetRepo, logFilePath, webhookUrl, extraSecrets } = opts;
	const today = new Date().toISOString().split("T")[0];
	
	const mdFileName = `morning-report-${today}.md`;
	const htmlFileName = `morning-report-${today}.html`;
	const mdPath = path.join(runsDir, mdFileName);
	const htmlPath = path.join(runsDir, htmlFileName);

	// Build markdown with redacted secrets
	const markdown = buildMorningReportMarkdown(state, targetRepo, logFilePath, extraSecrets);

	// Ensure runs directory exists
	if (!fs.existsSync(runsDir)) {
		fs.mkdirSync(runsDir, { recursive: true });
	}

	// Write markdown file
	fs.writeFileSync(mdPath, markdown, "utf-8");

	// Convert to HTML and write
	const htmlContent = buildMorningReportHtml(markdown);
	fs.writeFileSync(htmlPath, htmlContent, "utf-8");

	// Send to webhook if URL provided
	let webhookSent = false;
	if (webhookUrl) {
		try {
			const payload = { content: markdown.slice(0, 1900) };
			await fetch(webhookUrl, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify(payload),
			});
			webhookSent = true;
		} catch (error) {
			// Catch errors cleanly - don't fail the function if webhook fails
			console.debug("Webhook delivery failed:", error);
		}
	}

	return { mdPath, htmlPath, webhookSent };
}
