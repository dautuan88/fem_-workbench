import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { isFemPythonSource } from '../solvers/onboardingHelpers.js';
import { FemProjectManifest } from '../types/fem.js';

type NodeKind = 'category' | 'file' | 'info';

export class FemTreeItem extends vscode.TreeItem {
  constructor(
    public readonly labelText: string,
    public readonly kind: NodeKind,
    public readonly collapsibleState: vscode.TreeItemCollapsibleState,
    public readonly resourceUri?: vscode.Uri,
    public readonly categoryKey?: string,
    description?: string
  ) {
    super(labelText, collapsibleState);
    this.description = description;
    if (kind === 'file' && resourceUri) {
      const ext = path.extname(resourceUri.fsPath).toLowerCase();
      if (
        [
          '.vtu',
          '.pvtu',
          '.vtp',
          '.vtk',
          '.pvd',
          '.med',
          '.rmed',
          '.xdmf',
          '.xmf',
          '.msh',
          '.inp',
          '.cdb',
          '.fil',
          '.frd',
          '.geof',
          '.ut',
          '.utp',
          '.odb',
          '.rst',
          '.rth',
        ].includes(ext)
      ) {
        this.command = {
          command: 'femWorkbench.openInViewer',
          title: 'Open in FEM 3D Viewer',
          arguments: [resourceUri],
        };
        this.iconPath = new vscode.ThemeIcon('preview');
      } else if (['.brep', '.step', '.stp', '.iges', '.igs'].includes(ext)) {
        this.command = {
          command: 'femWorkbench.openInViewer',
          title: 'Open CAD Geometry in Gmsh 3D Studio',
          arguments: [resourceUri],
        };
        this.iconPath = new vscode.ThemeIcon('symbol-ruler');
      } else if (ext === '.geo') {
        this.command = {
          command: 'vscode.open',
          title: 'Open Gmsh Script',
          arguments: [resourceUri],
        };
        this.iconPath = new vscode.ThemeIcon('symbol-ruler');
      } else if (ext === '.bp') {
        this.command = {
          command: 'femWorkbench.openInViewer',
          title: 'Open ADIOS2 (.bp) in FEM 3D Viewer',
          arguments: [resourceUri],
        };
        this.iconPath = new vscode.ThemeIcon('preview');
      } else if (ext === '.py') {
        this.command = {
          command: 'vscode.open',
          title: 'Open Script',
          arguments: [resourceUri],
        };
        this.iconPath = new vscode.ThemeIcon('symbol-method');
      } else if (ext === '.export' || ext === '.export_abaqus' || ext === '.export_zset' || ext === '.export_ansys' || ext === '.comm') {
        this.command = {
          command: 'vscode.open',
          title: 'Open Study File',
          arguments: [resourceUri],
        };
        this.iconPath = new vscode.ThemeIcon('beaker');
      } else {
        this.command = {
          command: 'vscode.open',
          title: 'Open File',
          arguments: [resourceUri],
        };
        this.iconPath = new vscode.ThemeIcon('file');
      }
      this.contextValue = `femFile:${ext.replace('.', '')}`;
    } else if (kind === 'category') {
      this.iconPath = new vscode.ThemeIcon('folder');
    } else {
      this.iconPath = new vscode.ThemeIcon('info');
    }
  }
}

export class FemProjectExplorer implements vscode.TreeDataProvider<FemTreeItem> {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<FemTreeItem | undefined | void>();
  public readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(private readonly extensionUri?: vscode.Uri) {}

  private readonly categories: Array<{ key: string; label: string }> = [
    { key: 'manifest', label: 'Project Manifest (fem-workbench.json)' },
    { key: 'meshes', label: 'Meshes & Geometries' },
    { key: 'studies', label: 'Solver Studies & Scripts' },
    { key: 'results', label: 'Simulation Results' },
    { key: 'logs', label: 'Logs & Diagnostics' },
    { key: 'demos', label: 'Demo Gallery (Sample Models)' },
  ];

  public refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  public getTreeItem(element: FemTreeItem): vscode.TreeItem {
    return element;
  }

  public async getChildren(element?: FemTreeItem): Promise<FemTreeItem[]> {
    if (!element) {
      if (!vscode.workspace.workspaceFolders || vscode.workspace.workspaceFolders.length === 0) {
        return [
          new FemTreeItem(
            'Open a folder with FEM files to browse project',
            'info',
            vscode.TreeItemCollapsibleState.None
          ),
          new FemTreeItem(
            'Demo Gallery (Sample Models)',
            'category',
            vscode.TreeItemCollapsibleState.Expanded,
            undefined,
            'demos'
          ),
        ];
      }
      return this.categories.map(
        (c) => new FemTreeItem(c.label, 'category', vscode.TreeItemCollapsibleState.Expanded, undefined, c.key)
      );
    }

    if (element.kind === 'category' && element.categoryKey) {
      return this.getCategoryChildren(element.categoryKey);
    }
    return [];
  }

  private async getCategoryChildren(key: string): Promise<FemTreeItem[]> {
    if (key === 'demos') {
      if (!this.extensionUri) {
        return [new FemTreeItem('No bundled examples path configured', 'info', vscode.TreeItemCollapsibleState.None)];
      }
      const exDir = path.join(this.extensionUri.fsPath, 'examples');
      try {
        const entries = (await fs.readdir(exDir))
          .filter((name) => !name.startsWith('._') && !name.startsWith('.'))
          .sort();
        return entries.map(
          (name) =>
            new FemTreeItem(
              name,
              'file',
              vscode.TreeItemCollapsibleState.None,
              vscode.Uri.file(path.join(exDir, name)),
              undefined,
              'example'
            )
        );
      } catch {
        return [new FemTreeItem('Bundled examples unavailable', 'info', vscode.TreeItemCollapsibleState.None)];
      }
    }
    if (key === 'manifest') {
      const manifests = await vscode.workspace.findFiles('**/fem-workbench.json', '**/node_modules/**', 10);
      if (manifests.length === 0) {
        return [
          new FemTreeItem(
            'No fem-workbench.json found (run Initialize fem-workbench.json)',
            'info',
            vscode.TreeItemCollapsibleState.None
          ),
        ];
      }
      const items: FemTreeItem[] = [];
      for (const uri of manifests) {
        try {
          const text = await fs.readFile(uri.fsPath, 'utf8');
          const m = JSON.parse(text) as FemProjectManifest;
          items.push(
            new FemTreeItem(
              m.name || path.basename(path.dirname(uri.fsPath)),
              'file',
              vscode.TreeItemCollapsibleState.None,
              uri,
              undefined,
              m.solver ?? 'fem'
            )
          );
          if (m.materials && m.materials.length > 0) {
            items.push(
              new FemTreeItem(
                `Materials: ${m.materials.map((x) => x.name).join(', ')}`,
                'info',
                vscode.TreeItemCollapsibleState.None
              )
            );
          }
          if (m.boundaryConditions && m.boundaryConditions.length > 0) {
            items.push(
              new FemTreeItem(
                `BCs: ${m.boundaryConditions.map((x) => `${x.name}(${x.type})`).join(', ')}`,
                'info',
                vscode.TreeItemCollapsibleState.None
              )
            );
          }
        } catch {
          items.push(new FemTreeItem(path.basename(uri.fsPath), 'file', vscode.TreeItemCollapsibleState.None, uri));
        }
      }
      return items;
    }

    const patternMap: Record<string, string> = {
      meshes: '**/*.{med,msh,geof,vtp,vtk,inp,cdb,step,stp,brep,iges,igs}',
      studies: '**/*.{comm,export,export_abaqus,export_zset,export_ansys,geo,py}',
      results: '**/*.{rmed,vtu,pvd,xdmf,xmf,ut,utp,npz,odb,fil,frd,rst,rth}',
      logs: '**/*.{mess,resu,log,dat,sta,msg}',
    };
    const pattern = patternMap[key];
    if (!pattern) return [];

    const uris = await vscode.workspace.findFiles(
      pattern,
      '{**/node_modules/**,**/.venv/**,**/venv/**,**/dist/**,**/__pycache__/**}',
      200
    );

    const items: FemTreeItem[] = [];
    for (const uri of uris) {
      if (key === 'studies' && uri.fsPath.endsWith('.py')) {
        // Prioritize FEniCSx / FEM Python scripts when listing studies
        try {
          const head = (await fs.readFile(uri.fsPath, 'utf8')).slice(0, 4000);
          if (!isFemPythonSource(head)) {
            continue;
          }
        } catch {
          continue;
        }
      }
      items.push(
        new FemTreeItem(
          path.basename(uri.fsPath),
          'file',
          vscode.TreeItemCollapsibleState.None,
          uri,
          undefined,
          vscode.workspace.asRelativePath(path.dirname(uri.fsPath), false)
        )
      );
    }

    // Also include .bp directories under results
    if (key === 'results') {
      for (const wf of vscode.workspace.workspaceFolders ?? []) {
        await this.collectBpDirs(wf.uri.fsPath, items, 0);
      }
    }

    if (items.length === 0) {
      return [new FemTreeItem('No files discovered', 'info', vscode.TreeItemCollapsibleState.None)];
    }
    return items.sort((a, b) => a.labelText.localeCompare(b.labelText));
  }

  private async collectBpDirs(dir: string, out: FemTreeItem[], depth: number): Promise<void> {
    if (depth > 3) return;
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
        const full = path.join(dir, e.name);
        if (e.name.endsWith('.bp')) {
          out.push(
            new FemTreeItem(
              e.name,
              'file',
              vscode.TreeItemCollapsibleState.None,
              vscode.Uri.file(full),
              undefined,
              'ADIOS2'
            )
          );
        } else {
          await this.collectBpDirs(full, out, depth + 1);
        }
      }
    } catch {
      // Ignore permission errors
    }
  }
}
