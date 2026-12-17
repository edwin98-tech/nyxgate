import fs from "node:fs";
import path from "node:path";

export type TaskStage =
  | "QUEUED"
  | "BRANCHED"
  | "TIRION_RUNNING"
  | "TESTS_PASSED"
  | "PR_DRAFTED"
  | "SONAR_CHECKED"
  | "PR_READY"
  | "NEEDS_HUMAN";

export type TaskKind =
  | "SONAR_BUG"
  | "SONAR_CODE_SMELL"
  | "TEST_COVERAGE"
  | "SONAR_SECURITY_HELD";

export interface ShiftTask {
  id: string;
  kind: TaskKind;
  title: string;
  component: string;
  line?: number;
  severity?: string;
  stage: TaskStage;
  branchName: string;
  retries: number;
  prNumber?: number;
  prUrl?: string;
  needsGitClean?: boolean;
  lastError?: string;
  updatedAt: string;
}

export interface CrashRecoveryEvent {
  timestamp: string;
  taskId: string;
  fromStage: TaskStage;
  toStage: TaskStage;
  action: string;
}

export interface ShiftState {
  version: number;
  startedAt: string;
  lastPatrolAt?: string;
  patrolCount: number;
  tasks: ShiftTask[];
  recoveryEvents: CrashRecoveryEvent[];
}

export function createInitialState(): ShiftState {
  return {
    version: 1,
    startedAt: new Date().toISOString(),
    patrolCount: 0,
    tasks: [],
    recoveryEvents: [],
  };
}

export function loadState(filePath: string): ShiftState {
  try {
    const content = fs.readFileSync(filePath, "utf8");
    return JSON.parse(content);
  } catch {
    return createInitialState();
  }
}

export function saveStateAtomic(
  filePath: string,
  state: ShiftState
): void {
  const parentDir = path.dirname(filePath);
  if (!fs.existsSync(parentDir)) {
    fs.mkdirSync(parentDir, { recursive: true });
  }
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2));
  fs.renameSync(tmpPath, filePath);
}

export function upsertTasks(state: ShiftState, incoming: ShiftTask[]): number {
  const taskIds = new Set(state.tasks.map((t) => t.id));
  const addedCount = incoming.filter((task) => !taskIds.has(task.id)).length;
  state.tasks.push(...incoming.filter((task) => !taskIds.has(task.id)));
  return addedCount;
}

export function recoverInterruptedTasks(state: ShiftState): CrashRecoveryEvent[] {
  const recovered: CrashRecoveryEvent[] = [];
  const now = new Date().toISOString();

  const tasksToRecover = state.tasks.filter(
    (task) => task.stage === "TIRION_RUNNING"
  );

  for (const task of tasksToRecover) {
    task.stage = "BRANCHED";
    task.needsGitClean = true;
    task.updatedAt = now;
    state.recoveryEvents.push({
      timestamp: now,
      taskId: task.id,
      fromStage: "TIRION_RUNNING",
      toStage: "BRANCHED",
      action: "recover_interrupted_task",
    });
    recovered.push(
      state.recoveryEvents[state.recoveryEvents.length - 1]
    );
  }

  return recovered;
}
