import fs from "node:fs";
import path from "node:path";

export type LogLevel = "INFO" | "WARN" | "ERROR" | "RECOVERY";

export function redactSecrets(text: string, extraSecrets: string[] = []): string {
  let redacted = text;
  for (const secret of extraSecrets) {
    if (secret && secret !== "[REDACTED]") {
      redacted = redacted.replaceAll(secret, "[REDACTED]");
    }
  }
  return redacted
    .replaceAll(/(gho_|ghp_|ghs_|github_pat_)[A-Za-z0-9_]+/g, "[REDACTED_GH_TOKEN]")
    .replaceAll(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replaceAll(/https:\/\/(discord\.com|discordapp\.com|hooks\.slack\.com)\/[^\s"']+/gi, "[REDACTED_WEBHOOK]")
    .replaceAll(/(SONAR_TOKEN\s*=\s*)([^\s&"']+)/gi, "$1[REDACTED]");
}

export class ShiftLogger {
  private readonly logFilePath: string;
  private readonly extraSecrets: string[];

  constructor(runsDir: string, extraSecrets: string[] = [], date = new Date()) {
    this.extraSecrets = extraSecrets;
    
    // Create runsDir recursively
    if (!fs.existsSync(runsDir)) {
      fs.mkdirSync(runsDir, { recursive: true });
    }
    
    const dateStr = date.toISOString().slice(0, 10);
    this.logFilePath = path.join(runsDir, `night-shift-${dateStr}.log`);
  }

  public log(level: LogLevel, agent: string, message: string): void {
    const logLine = `[${new Date().toISOString()}] [${level}] [${agent}] ${redactSecrets(message, this.extraSecrets)}`;
    
    fs.appendFileSync(this.logFilePath, logLine + "\n");
    console.log(logLine);
  }

  public getLogFilePath(): string {
    return this.logFilePath;
  }
}
