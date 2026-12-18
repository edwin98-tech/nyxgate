import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export interface TirionRunOptions {
  targetDir: string;
  prompt: string;
  timeoutSec: number;
  resultFile?: string;
  outputFile?: string;
  tirionBin?: string;
  model?: string;
}

export interface TirionRunResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  retryable: boolean;
  durationMs: number;
}

export function classifyTirionExit(exitCode: number): { ok: boolean; timedOut: boolean; retryable: boolean } {
  if (exitCode === 0) {
    return { ok: true, timedOut: false, retryable: false };
  }
  if (exitCode === 75) {
    return { ok: false, timedOut: false, retryable: true };
  }
  if (exitCode === 143) {
    return { ok: false, timedOut: true, retryable: true };
  }
  return { ok: false, timedOut: false, retryable: false };
}

export async function runTirionPrompt(opts: TirionRunOptions): Promise<TirionRunResult> {
  const tirionExecutable = opts.tirionBin ?? "tirion";
  const resultFile = opts.resultFile;
  const outputFile = opts.outputFile;

  if (resultFile) {
    fs.mkdirSync(path.dirname(resultFile), { recursive: true });
  }
  if (outputFile) {
    fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  }

  const startedAt = Date.now();
  const child = spawn(tirionExecutable, [
    "--cd",
    opts.targetDir,
    "--mode",
    "build",
    "--access",
    "workspace",
    "--reasoning-effort",
    "low",
    "--prompt-permission-mode",
    "allow-and-record",
    "--timeout",
    String(opts.timeoutSec),
    ...(opts.model ? ["--build-base-model", opts.model] : []),
    ...(resultFile ? ["--result-file", resultFile] : []),
    ...(outputFile ? ["-o", outputFile] : []),
    "--prompt",
    "Execute the exact coding task provided on stdin."
  ], {
    env: {
      ...process.env,
      OLLAMA_NUM_CTX: process.env.OLLAMA_NUM_CTX ?? "16384"
    },
    stdio: ["pipe", "pipe", "pipe"]
  });

  let stdout = "";
  let stderr = "";

  child.stdout?.on("data", (data: Buffer) => {
    stdout += data.toString();
  });

  child.stderr?.on("data", (data: Buffer) => {
    stderr += data.toString();
  });

  return new Promise((resolve) => {
    child.on("error", (err: Error) => {
      resolve({
        ok: false,
        exitCode: 1,
        stdout,
        stderr: `${stderr}\n${err.message}`.trim(),
        timedOut: false,
        retryable: false,
        durationMs: Date.now() - startedAt
      });
    });

    child.on("close", (code: number | null) => {
      const resolvedCode = code ?? 1;
      const exit = classifyTirionExit(resolvedCode);

      resolve({
        ok: exit.ok,
        exitCode: resolvedCode,
        stdout,
        stderr,
        timedOut: exit.timedOut,
        retryable: exit.retryable,
        durationMs: Date.now() - startedAt
      });
    });

    child.stdin?.write(opts.prompt);
    child.stdin?.end();
  });
}
