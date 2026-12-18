import { execFileSync } from "node:child_process";

export interface CommandOutput {
    ok: boolean;
    stdout: string;
    stderr: string;
    exitCode: number;
}

export function runCmd(cmd: string, args: string[], cwd: string, timeoutMs = 60000): CommandOutput {
    try {
        const result = execFileSync(cmd, args, {
            encoding: "utf8",
            cwd,
            timeout: timeoutMs,
            shell: process.platform === "win32" && (cmd === "npm" || cmd === "npm.cmd")
        });
        return {
            ok: true,
            stdout: result,
            stderr: "",
            exitCode: 0
        };
    } catch (error) {
        const err = error as { stdout?: string; stderr?: string; status?: number; signal?: string };
        return {
            ok: false,
            stdout: err.stdout ?? "",
            stderr: err.stderr ?? "",
            exitCode: err.status ?? (err.signal ? -1 : 1)
        };
    }
}

export function ensureCleanMain(targetDir: string): void {
    runCmd("git", ["checkout", "--", "."], targetDir);
    runCmd("git", ["clean", "-fd"], targetDir);
    runCmd("git", ["checkout", "main"], targetDir);
    runCmd("git", ["pull", "--ff-only", "origin", "main"], targetDir);
}

export function createTaskBranch(targetDir: string, branchName: string): void {
    runCmd("git", ["branch", "-D", branchName], targetDir);
    runCmd("git", ["checkout", "-b", branchName, "main"], targetDir);
}

export function cleanDirtyWorkingTree(targetDir: string): void {
    runCmd("git", ["checkout", "--", "."], targetDir);
    runCmd("git", ["clean", "-fd"], targetDir);
}

export function commitAndPushBranch(targetDir: string, branchName: string, message: string): boolean {
    runCmd("git", ["add", "-A"], targetDir);
    const statusOutput = runCmd("git", ["status", "--porcelain"], targetDir);
    if (!statusOutput.ok || !statusOutput.stdout.trim()) {
        return false;
    }
    const commitRes = runCmd("git", ["commit", "-m", message], targetDir);
    if (!commitRes.ok) {
        throw new Error(`git commit failed: ${commitRes.stderr || commitRes.stdout}`);
    }
    const pushRes = runCmd("git", ["push", "-u", "origin", branchName, "--force-with-lease"], targetDir);
    if (!pushRes.ok) {
        throw new Error(`git push failed: ${pushRes.stderr || pushRes.stdout}`);
    }
    return true;
}

export function openDraftPr(targetDir: string, branchName: string, title: string, body: string): { number: number; url: string } {
    const result = runCmd("gh", ["pr", "create", "--draft", "--head", branchName, "--base", "main", "--title", title, "--body", body], targetDir);
    if (!result.ok) {
        throw new Error(`gh pr create failed: ${result.stderr || result.stdout}`);
    }
    const output = result.stdout.trim();
    const prMatch = /\/pull\/(\d+)/.exec(output);
    const prNumber = prMatch ? Number.parseInt(prMatch[1], 10) : 0;
    return {
        number: prNumber,
        url: output
    };
}

export function markPrReady(targetDir: string, prNumber: number): void {
    runCmd("gh", ["pr", "ready", String(prNumber)], targetDir);
}

export function closePrAndDeleteBranch(targetDir: string, prNumber: number | undefined, branchName: string): void {
    if (prNumber !== undefined) {
        runCmd("gh", ["pr", "close", String(prNumber), "--delete-branch"], targetDir);
    } else {
        runCmd("git", ["push", "origin", "--delete", branchName], targetDir);
    }
    runCmd("git", ["checkout", "main"], targetDir);
    runCmd("git", ["branch", "-D", branchName], targetDir);
}
