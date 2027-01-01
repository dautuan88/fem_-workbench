import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';

export function createExportFormNonce(): string {
  return crypto.randomBytes(16).toString('base64');
}

export async function fileExistsOnDisk(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Serialized edit queue for CustomTextEditorProvider forms so rapid UI updates
 * apply cleanly without re-entrant document-change feedback loops.
 */
export function createDocumentEditQueue(
  document: vscode.TextDocument,
  onAfterEdit: () => Promise<void>
): {
  isApplying: () => boolean;
  enqueueReplace: (nextText: string) => Promise<void>;
  flush: () => Promise<void>;
} {
  let applyingEdit = false;
  let editChain: Promise<void> = Promise.resolve();

  return {
    isApplying: () => applyingEdit,
    flush: () => editChain,
    enqueueReplace: (nextText: string): Promise<void> => {
      const run = editChain.then(async () => {
        const curText = document.getText();
        if (nextText === curText) return;
        applyingEdit = true;
        try {
          const edit = new vscode.WorkspaceEdit();
          const fullRange = new vscode.Range(document.positionAt(0), document.positionAt(curText.length));
          edit.replace(document.uri, fullRange, nextText);
          await vscode.workspace.applyEdit(edit);
        } finally {
          applyingEdit = false;
        }
        await onAfterEdit();
      });
      editChain = run.catch(() => {});
      return run;
    },
  };
}

/**
 * Shared CSS for graphical solver job manifest editors (.export_abaqus, .export_zset, .export_ansys).
 */
export const EXPORT_FORM_SHARED_CSS = `
  body { margin: 0; padding: 16px; font-family: var(--vscode-font-family, sans-serif); font-size: 12px; color: var(--vscode-editor-foreground); background: var(--vscode-editor-background); }
  .topbar { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; padding-bottom: 12px; border-bottom: 1px solid var(--vscode-panel-border, #334155); margin-bottom: 14px; }
  .btn { background: var(--vscode-button-secondaryBackground, #334155); color: var(--vscode-button-secondaryForeground, #fff); border: none; border-radius: 4px; padding: 5px 11px; cursor: pointer; font-size: 12px; }
  .btn.primary { background: var(--vscode-button-background, #0ea5e9); color: var(--vscode-button-foreground, #fff); font-weight: 600; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; }
  .card { background: var(--vscode-sideBar-background, rgba(128,128,128,0.08)); border: 1px solid var(--vscode-panel-border, #334155); border-radius: 6px; padding: 12px; }
  .card h3 { margin: 0 0 10px 0; font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; opacity: 0.85; }
  .field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 9px; }
  .field label { font-size: 11px; opacity: 0.82; }
  .row { display: flex; gap: 6px; align-items: center; }
  input[type="text"], input[type="number"], select {
    flex: 1; background: var(--vscode-input-background, #1e293b); color: var(--vscode-input-foreground, #f8fafc);
    border: 1px solid var(--vscode-input-border, #475569); border-radius: 4px; padding: 5px 7px; font-size: 12px; width: 100%; box-sizing: border-box;
  }
  .chk { display: flex; align-items: center; gap: 6px; margin: 6px 0; }
  .chk-row { display: flex; gap: 14px; align-items: center; margin-top: 4px; }
  .chk-row label { display: flex; gap: 5px; align-items: center; cursor: pointer; }
  .preview { margin-top: 14px; background: rgba(15,23,42,0.55); border: 1px solid var(--vscode-panel-border, #334155); border-radius: 6px; padding: 10px 12px; font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; word-break: break-all; }
  .chips, .outputs { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
  .chip { background: rgba(56,189,248,0.14); border: 1px solid rgba(56,189,248,0.35); color: #7dd3fc; border-radius: 99px; padding: 2px 8px; font-size: 11px; font-family: var(--vscode-editor-font-family, monospace); }
  .issues { margin-top: 10px; margin-bottom: 10px; display: flex; flex-direction: column; gap: 5px; }
  .issue { padding: 6px 9px; border-radius: 4px; font-size: 11px; }
  .issue.error { background: rgba(239,68,68,0.16); border-left: 3px solid #ef4444; }
  .issue.warning { background: rgba(245,158,11,0.16); border-left: 3px solid #f59e0b; }
`;
