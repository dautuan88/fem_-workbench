import * as vscode from 'vscode';

export interface TrackedFemTaskOptions {
  definition: vscode.TaskDefinition;
  targetUri: vscode.Uri;
  name: string;
  cwd: string;
  executable: string;
  args: string[];
  shellCommandLine?: string;
  presentationOptions?: vscode.TaskPresentationOptions;
  onDidStart?: () => void;
  onCleanup?: () => void;
  onDidEndProcess: (exitCode: number | undefined) => void | Promise<void>;
  onStartError?: (err: unknown) => void;
}

/**
 * Shared race-free `vscode.Task` lifecycle runner for Code_Aster, FEniCSx, Salome, Z-set, and Smart Scripts.
 * Attaches `onDidEndTaskProcess` and `onDidEndTask` (1s grace window) BEFORE `executeTask` so fast-exiting
 * tasks never miss completion events or leak timers/subscriptions, and falls back to `TaskScope.Global`
 * when running standalone files without an open workspace.
 */
export async function executeTrackedFemTask(opts: TrackedFemTaskOptions): Promise<void> {
  const shellExec = opts.shellCommandLine
    ? new vscode.ShellExecution(opts.shellCommandLine, { cwd: opts.cwd })
    : new vscode.ShellExecution(opts.executable, opts.args, { cwd: opts.cwd });

  const taskScope =
    vscode.workspace.getWorkspaceFolder(opts.targetUri) ??
    (vscode.workspace.workspaceFolders?.length ? vscode.TaskScope.Workspace : vscode.TaskScope.Global);

  const task = new vscode.Task(opts.definition, taskScope, opts.name, 'FEM Workbench', shellExec);
  if (opts.presentationOptions) {
    task.presentationOptions = opts.presentationOptions;
  }

  let execution: vscode.TaskExecution | undefined;
  let settled = false;
  let endGraceTimer: ReturnType<typeof setTimeout> | undefined;

  const isOurExecution = (ex: vscode.TaskExecution): boolean =>
    ex.task === task || (Boolean(execution) && ex === execution);

  const cleanup = () => {
    if (settled) return;
    settled = true;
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
    execution = await vscode.tasks.executeTask(task);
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
