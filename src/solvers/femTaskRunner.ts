import * as vscode from 'vscode';

export interface TrackedFemTaskOptions {
  definition: vscode.TaskDefinition;
  targetUri: vscode.Uri;
  name: string;
  cwd: string;
  executable: string;
  args: string[];
  shellCommandLine?: string;
  env?: Record<string, string>;
  presentationOptions?: vscode.TaskPresentationOptions;
  onDidStart?: () => void;
  onTaskReady?: (requestStop: () => Promise<void>) => void;
  onRequestStop?: () => void | Promise<void>;
  onCleanup?: () => void;
  onDidEndProcess: (exitCode: number | undefined) => void | Promise<void>;
  onStartError?: (err: unknown) => void;
}

interface RunningFemTaskEntry {
  id: number;
  name: string;
  startedAt: number;
  execution?: vscode.TaskExecution;
  onRequestStop?: () => void | Promise<void>;
  cleanup?: () => void;
}

let nextTaskId = 1;
const runningFemTasks = new Map<number, RunningFemTaskEntry>();
let solverStatusItem: vscode.StatusBarItem | undefined;
let solverStatusTimer: ReturnType<typeof setInterval> | undefined;

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function updateSolverStatusBar(): void {
  if (runningFemTasks.size === 0) {
    if (solverStatusTimer) {
      clearInterval(solverStatusTimer);
      solverStatusTimer = undefined;
    }
    solverStatusItem?.hide();
    return;
  }
  if (!solverStatusItem) {
    solverStatusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 95);
    solverStatusItem.command = 'femWorkbench.manageRunningSolvers';
    solverStatusItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
  }
  const active = Array.from(runningFemTasks.values());
  const first = active[0];
  const elapsed = formatElapsed(Date.now() - first.startedAt);
  solverStatusItem.text =
    active.length === 1
      ? `$(sync~spin) ${first.name} (${elapsed})`
      : `$(sync~spin) ${active.length} FEM jobs running (${elapsed})`;
  solverStatusItem.tooltip = `Active FEM Solver(s):\n${active.map((a) => `• ${a.name} (${formatElapsed(Date.now() - a.startedAt)})`).join('\n')}\n\nClick to reveal live terminal or stop a running job.`;
  solverStatusItem.show();
  if (!solverStatusTimer) {
    solverStatusTimer = setInterval(updateSolverStatusBar, 1000);
  }
}

export async function manageRunningFemTasks(): Promise<void> {
  const active = Array.from(runningFemTasks.values());
  if (active.length === 0) {
    void vscode.window.showInformationMessage('No FEM solver tasks are currently running.');
    return;
  }
  const items: Array<vscode.QuickPickItem & { action: 'terminal' | 'stop'; taskId?: number }> = [
    {
      label: '$(terminal) Show Live Solver Terminal',
      description: 'Focus the active solver log output panel',
      action: 'terminal',
    },
    ...active.map((entry) => ({
      label: `$(debug-stop) Stop: ${entry.name}`,
      description: `Running for ${formatElapsed(Date.now() - entry.startedAt)}`,
      action: 'stop' as const,
      taskId: entry.id,
    })),
  ];
  const picked = await vscode.window.showQuickPick(items, {
    title: 'Running FEM Solver Jobs',
    placeHolder: 'Focus live solver terminal or terminate a running job',
  });
  if (!picked) return;
  if (picked.action === 'terminal') {
    await vscode.commands.executeCommand('workbench.action.terminal.focus');
  } else if (picked.action === 'stop' && picked.taskId !== undefined) {
    const entry = runningFemTasks.get(picked.taskId);
    if (entry?.onRequestStop) {
      await entry.onRequestStop();
    } else {
      entry?.execution?.terminate();
    }
  }
}

export function disposeFemTaskStatusBar(): void {
  for (const entry of Array.from(runningFemTasks.values())) {
    entry.cleanup?.();
  }
  if (solverStatusTimer) {
    clearInterval(solverStatusTimer);
    solverStatusTimer = undefined;
  }
  runningFemTasks.clear();
  solverStatusItem?.dispose();
  solverStatusItem = undefined;
}

/**
 * Shared race-free `vscode.Task` lifecycle runner for Code_Aster, FEniCSx, Salome, Z-set, and Smart Scripts.
 * Always reveals the live solver terminal by default, tracks active jobs in a live Status Bar spinner,
 * attaches `onDidEndTaskProcess` and `onDidEndTask` (1s grace window) BEFORE `executeTask` so fast-exiting
 * tasks never miss completion events or leak timers/subscriptions, and falls back to `TaskScope.Global`
 * when running standalone files without an open workspace.
 */
export async function executeTrackedFemTask(opts: TrackedFemTaskOptions): Promise<void> {
  const isWinBatch = process.platform === 'win32' && /\.(?:bat|cmd)$/i.test(opts.executable);
  const execOpts = opts.env ? { cwd: opts.cwd, env: opts.env } : { cwd: opts.cwd };
  const taskExec = opts.shellCommandLine
    ? new vscode.ShellExecution(opts.shellCommandLine, execOpts)
    : isWinBatch
      ? new vscode.ShellExecution(opts.executable, opts.args, execOpts)
      : new vscode.ProcessExecution(opts.executable, opts.args, execOpts);

  const taskScope =
    vscode.workspace.getWorkspaceFolder(opts.targetUri) ??
    (vscode.workspace.workspaceFolders?.length ? vscode.TaskScope.Workspace : vscode.TaskScope.Global);

  const task = new vscode.Task(opts.definition, taskScope, opts.name, 'FEM Workbench', taskExec);
  task.presentationOptions = {
    reveal: vscode.TaskRevealKind.Always,
    panel: vscode.TaskPanelKind.Shared,
    clear: false,
    ...opts.presentationOptions,
  };

  const taskId = nextTaskId++;
  const requestStop = async (): Promise<void> => {
    if (opts.onRequestStop) {
      try {
        await opts.onRequestStop();
      } finally {
        setTimeout(() => {
          if (runningFemTasks.has(taskId)) {
            taskEntry.execution?.terminate();
          }
        }, 4000);
      }
    } else {
      taskEntry.execution?.terminate();
    }
  };
  const taskEntry: RunningFemTaskEntry = {
    id: taskId,
    name: opts.name,
    startedAt: Date.now(),
    onRequestStop: requestStop,
  };
  opts.onTaskReady?.(requestStop);
  let execution: vscode.TaskExecution | undefined;
  let settled = false;
  let endGraceTimer: ReturnType<typeof setTimeout> | undefined;

  const isOurExecution = (ex: vscode.TaskExecution): boolean =>
    ex.task === task || (Boolean(execution) && ex === execution);

  const cleanup = () => {
    if (settled) return;
    settled = true;
    runningFemTasks.delete(taskId);
    updateSolverStatusBar();
    if (endGraceTimer) {
      clearTimeout(endGraceTimer);
      endGraceTimer = undefined;
    }
    procSub.dispose();
    taskSub.dispose();
    opts.onCleanup?.();
  };

  const procSub = vscode.tasks.onDidEndTaskProcess(async (e) => {
    if (!isOurExecution(e.execution)) return;
    cleanup();
    try {
      await opts.onDidEndProcess(e.exitCode);
    } catch (err) {
      void vscode.window.showErrorMessage(`FEM task post-run error: ${String(err)}`);
    }
  });

  const taskSub = vscode.tasks.onDidEndTask((e) => {
    if (!isOurExecution(e.execution) || settled || endGraceTimer) return;
    endGraceTimer = setTimeout(cleanup, 1000);
  });

  try {
    taskEntry.cleanup = cleanup;
    runningFemTasks.set(taskId, taskEntry);
    updateSolverStatusBar();
    execution = await vscode.tasks.executeTask(task);
    taskEntry.execution = execution;
    if (!settled) {
      opts.onDidStart?.();
    }
  } catch (err) {
    cleanup();
    if (opts.onStartError) {
      opts.onStartError(err);
    } else {
      void vscode.window.showErrorMessage(`Failed to start task '${opts.name}': ${String(err)}`);
    }
  }
}
