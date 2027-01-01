# Changelog

## [0.24.0] - 2027-01-01

### Improved (Package 4 P2 — Cleaner Explorer Menus & 500k-Cell Large-Mesh Benchmark Guard)
- **Unified Explorer Job Creation (`femWorkbench.createSolverJob`)**: Consolidated separate `.export_abaqus`, `.export_zset`, `.export_ansys`, and `.inp` right-click Explorer entries into a single context-aware **Create Solver Job Studio...** menu item (auto-detecting Z-set vs Abaqus `.inp` and opening `.export_ansys` directly on `.dat`/`.cdb`/`.mac`), while preserving all existing command IDs for backward compatibility.
- **Large-Mesh Performance Guard (`test/perfGuard.test.ts`)**: Added a 512,000-hex (80×80×80, 531,441 nodes) binary `.vtu` exterior-surface extraction benchmark to continuously guard real large-mesh parse latency and memory behavior.

## [0.23.0] - 2027-01-01

### Refactored (Package 3 P1 — Modular Webview Decomposition)
- **Decomposed `src/webview/index.ts` Monolith**: Extracted pure, testable domain modules:
  - `src/webview/meshGeometryHelpers.ts`: sparse solver ID lookup, cell vertex extraction, warped coordinate computation, and multi-group selection masking.
  - `src/webview/mediaExport.ts`: high-DPI report/transparent screenshot canvas compositing and technical report CSV builder.
  - `src/webview/colorbarUi.ts`: colorbar label/canvas rendering, SMESH mesh info table HTML, and Node/Element Go-To bar HTML.

## [0.22.0] - 2027-01-01

### Refactored & Optimized (Package 2 P1 — Shared Studio/Monitor Foundations & ODB Performance)
- **Unified Solver Monitor & Export Form Foundations (`src/solvers/jobMonitorBase.ts`, `src/editors/exportFormBase.ts`)**: Consolidated duplicated bounded log reading (`readBoundedLogText`), serialized document edit queues (`createDocumentEditQueue`), disk-check helpers, nonces, and shared CSS across `abaqusRunner.ts`, `ansysRunner.ts`, `zsetRunner.ts`, and all 3 commercial `*ExportFormEditor.ts` providers.
- **Abaqus `.odb` Extraction Optimization (`python/fem_workbench_core/readers/odb_reader.py`)**: Switched local `.npz` IPC archive from slow zlib `np.savez_compressed` to uncompressed `np.savez` and added safe configurable `FEM_ABAQUS_SSH_TMPDIR` (preventing `/tmp` tmpfs overflow on HPC login nodes).
- **Viewer Cancellation Cleanup (`src/editors/femViewerProvider.ts`)**: Properly cancels in-flight operations before disposing `inflightCts` on panel close and disposes `token.onCancellationRequested` subscriptions on every new operation.

## [0.21.1] - 2027-01-01

### Fixed (First-Principles P0 Hardening)
- **ANSYS `.rst`/`.rth`/`.rmg`/`.rfl` Honest Offline Handling (`src/parsers/proprietaryHandler.ts`)**: Removed the dead-end `canInvokePythonBridge: true` branch that unconditionally spawned Python into `ProprietaryFormatError`; companion `.vtu`/`.vtk`/`.cdb` files now auto-open directly with clear PyDPF export guidance.
- **Z-set Solid Volume Slice Guard (`src/editors/femViewerProvider.ts`)**: Guarded `streamVolumeSlice` for Zero-Python Z-set (`.geof`/`.ut`/`.utp`) datasets so clicking Volume Slice returns a clean diagnostic instead of crashing the Python worker with `Unsupported FEM file format`.
- **Windows-Safe Auto-Reload & Timestep Scrub Cancellation (`src/editors/femViewerProvider.ts`)**: Switched `createFileSystemWatcher` to `vscode.RelativePattern` (safe with Windows backslashes and `[`/`]` path characters) and cancelled superseded `requestTimestep` transfers via `newOperationToken()`.
- **Debounced Python Context Detection (`src/extension.ts`)**: Debounced `onDidChangeTextDocument` `syncActivePyContext` by 250 ms with proper disposal to avoid running regex scans and CodeLens refreshes on every keystroke.
- **Extension Host Test Parity (`test/suite/extensionHost.test.js`)**: Updated `codeAster.dockerImage` default assertion to `simvia/code_aster:stable`.

## [0.21.0] - 2027-01-01

### Added (FEniCSx Run & PETSc Studio — Inline Runtime/MPI/PETSC_OPTIONS Panel & Live SNES/KSP Convergence Monitor)
- **PETSc Options Builder & Monitor Parser (`src/parsers/fenicsxPetscParser.ts`)**:
  - Builds clean `PETSC_OPTIONS` strings from presets (`-ksp_type cg/gmres/bcgs/preonly`, `-pc_type lu/hypre/gamg/ilu/jacobi`, `-pc_factor_mat_solver_type mumps/superlu_dist`, `-snes_monitor`, `-ksp_monitor`, and custom flags) without modifying Python solver code or creating redundant `.export_fenicsx` files.
  - Parses real PETSc `SNES Function norm` and `KSP Residual norm` lines into live convergence curves.
- **FEniCSx Run & PETSc Studio (`src/solvers/fenicsxStudioPanel.ts`, `src/solvers/fenicsxRunner.ts`, `src/solvers/femTaskRunner.ts`, `src/solvers/smartScriptRunner.ts`)**:
  - Surfaced directly on any `dolfinx`/`fenics` `.py` script via inline CodeLens (**FEniCSx Run & PETSc Studio**) and Editor Title Bar.
  - Lets engineers switch **Native Conda/venv** vs **Docker (`dolfinx/dolfinx:stable`)**, configure **MPI ranks (`-np`)**, apply `PETSC_OPTIONS` presets (passed via `env` natively and `-e PETSC_OPTIONS=...` in Docker), watch **live PETSc `log10(Residual)` convergence**, stop jobs cleanly, and auto-open generated `.pvd`/`.xdmf`/`.vtu` results in the 3D Viewer.

## [0.20.0] - 2027-01-01

### Added (ANSYS MAPDL Job Studio — `.export_ansys` Form Editor, `AWP_ROOTxxx` Auto-Discovery, Live `.mntr`/`.out` Monitor & Graceful `.abt` Stop)
- **ANSYS MAPDL Job Manifest & CLI Builder (`src/parsers/ansysExportParser.ts`)**:
  - Clean-room `key = value` parser/serializer/validator for `*.export_ansys` files supporting standard MAPDL batch CLI flags (`-b`, `-j job`, `-i input`, `-o output`, `-np`, `-dis`/`-smp`, `-m memory`, `-db db_memory`, `-p license`, `-acc nvidia -na gpus`, quoted `extra_args`, and `unknownFields` round-trip preservation), plus `<job>.mntr` substep progress and `<job>.out` `*** ERROR ***`/`*** WARNING ***` parsers.
- **Graphical ANSYS MAPDL Job Studio & Live Monitor (`src/editors/ansysExportFormEditor.ts`, `src/solvers/ansysRunner.ts`)**:
  - Custom Text Editor (`femWorkbench.ansysExportForm`) synced bi-directionally with `*.export_ansys` (with bundled `examples/ansys_beam.export_ansys`), Live CLI Preview, **1-click Create ANSYS Job** from `.dat`/`.cdb`/`.mac`, **Live ANSYS MAPDL Monitor** (KPIs + `log10(DT)` SVG chart + substep table + real-time `.out` diagnostics in VS Code **Problems**), **graceful stop via `<job>.abt`** (4s fallback), and automatic side-by-side 3D Viewer opening for generated `.vtu`/`.vtk`/`.cdb` results.
- **O(1) `AWP_ROOTxxx` Auto-Discovery & Version Picker (`src/solvers/solverRuntimeAdapter.ts`, `src/solvers/environmentOnboarding.ts`)**:
  - Discovers ANSYS MAPDL binaries across `PATH`, all `AWP_ROOT<digits>` env vars (sorted newest-first), and standard Windows/Linux install directories; also normalized `Z7PATH` path separators in `discoverZsetExecutables` for Windows CI parity.

## [0.19.0] - 2027-01-01

### Added (Z-set Job Studio — `.export_zset` Form Editor, `Z7PATH` Auto-Discovery, Live `.msg` Monitor & Zero-Python `.ut` Auto-Open)
- **Z-set Job Manifest & CLI Builder (`src/parsers/zsetExportParser.ts`)**:
  - Clean-room `key = value` parser/serializer/validator for `*.export_zset` files supporting `Zrun` parameters (`problem`, `cpus` (`-p`), `solver` (`-S default/mumps/dd_fetidp/iterative`), `memory` (`-m`), `restart` (`-r`), `verbose` (`-v`), quoted `extra_args`, and `unknownFields` round-trip preservation), plus `.msg` Newton-Raphson progress & `ERROR`/`WARNING` diagnostic parsers.
- **Graphical Z-set Job Studio & Live `.msg` Monitor (`src/editors/zsetExportFormEditor.ts`, `src/solvers/zsetRunner.ts`)**:
  - Custom Text Editor (`femWorkbench.zsetExportForm`) synced bi-directionally with `*.export_zset`, featuring Live `Zrun` CLI Preview, default output chips (`<problem>.ut`, `<problem>.msg`, `<problem>.node`), **1-click Create Z-set Job (`.export_zset`)** from any Z-set `.inp`, **Live Z-set Job Monitor** (KPIs + `log10(Residual)` SVG chart + increment table + real-time `.msg` diagnostics in VS Code **Problems**), and automatic side-by-side Zero-Python **`<problem>.ut` 3D Viewer opening** on completion.
- **O(1) `Z7PATH` Auto-Discovery & Version Picker (`src/solvers/solverRuntimeAdapter.ts`, `src/solvers/environmentOnboarding.ts`, `src/solvers/smartScriptRunner.ts`)**:
  - Automatically discovers `Zrun` across `PATH`, `$Z7PATH/bin`, and standard Linux/Windows Z-set directories, surfacing detected binaries in **Configure Solver Runner → Z-set**.

## [0.18.0] - 2027-01-01

### Fixed & Improved (Chief Engineer Hardening — Large Models, Shell `.odb` Physics & Cross-Platform Safety)
- **Lazy Multi-Step Streaming & Bounded LRU Cache (`python/fem_workbench_core/worker.py`, `src/backend/pythonBridge.ts`, `src/editors/femViewerProvider.ts`)**:
  - Extended lazy per-timestep streaming (`cmd: "load"` with `lazySteps: true` + `cmd: "load_step"`) beyond `.pvd` to all multi-step Python-loaded datasets (`.rmed`, `.xdmf`, `.odb`), streaming step `0` immediately and fetching steps `1..N-1` on demand.
  - Added an 8-step LRU eviction cap to `lazyPvdStepCache` so scrubbing long transient simulations no longer grows Extension Host RAM unboundedly.
- **Abaqus `.odb` Physics, Speed & Runtime Robustness (`python/fem_workbench_core/readers/odb_reader.py`, `src/solvers/abaqusRunner.ts`, `src/parsers/abaqusExportParser.ts`, `src/backend/pythonBridge.ts`)**:
  - Upgraded `.odb` extraction to vectorized `fo.bulkDataBlocks` (with `fo.values` fallback) and compressed `.npz` output (`np.savez_compressed`).
  - **Shell Bending Physics Fix**: Separated multi-section-point shell outputs (`SPOS`, `SNEG`, `MID`, plus max-magnitude `[ENV_MAX]`) instead of averaging opposite top/bottom bending fibers to zero.
  - Aligned Python worker timeout for `.odb` loads to `360s` (outliving `odb_reader.py`'s `180s` local / `300s` SSH subprocess timeouts), wrapped Windows `.bat`/`.cmd` invocations with `cmd.exe /d /c` (safe for paths with spaces), and added stale `<job>.lck` detection with 1-click **Delete `.lck` & Run** before launching Abaqus jobs.
- **ANSYS `.rst`/`.rth` & Custom Command Template Quoting (`package.json`, `src/parsers/proprietaryHandler.ts`, `src/solvers/solverRuntimeAdapter.ts`)**:
  - Removed `*.rst` and `*.rth` from `"priority": "default"` custom editor selectors so VS Code no longer hijacks those files into an error stub; updated ANSYS environment detection to match any `AWP_ROOTxxx` version variable (not only `AWP_ROOT241`).
  - Auto-quoted `{file}`, `{dir}`, `{wslDir}`, and `{stem}` in `expandCommandTemplate` whenever values contain spaces (without double-quoting already-quoted placeholders).

## [0.17.2] - 2027-01-01

### Fixed
- **Cross-Platform Abaqus Launcher Basename Parsing (`src/solvers/solverRuntimeAdapter.ts`)**: Split both `/` and `\` separators when extracting launcher filenames in `discoverAbaqusExecutables()` so version ranking (`abaqus` > `abq20xx` > `abq6141`) is 100% consistent across Windows, Linux, and macOS hosts.

## [0.17.1] - 2027-01-01

### Added (Abaqus Auto-Discovery & Multi-Version Picker)
- **Zero-Config SIMULIA Abaqus Discovery (`src/solvers/solverRuntimeAdapter.ts`)**:
  - Added bounded O(1) auto-discovery (`discoverAbaqusExecutables`, `resolveAbaqusExecutable`, `getStandardAbaqusSearchDirs`) scanning `PATH`, `ABAQUS_BAT_PATH` / `SIMULIA_HOME`, and standard Windows/Linux SIMULIA directories (`C:\SIMULIA\Commands`, `D:\SIMULIA\Commands`, `Program Files\Dassault Systemes\SIMULIA\Commands`, `/opt/SIMULIA/Commands`, `/opt/abaqus/Commands`, `/usr/SIMULIA/Commands`, `/usr/local/SIMULIA/Commands`, `/var/DassaultSystemes/SIMULIA/Commands`, `~/SIMULIA/Commands`) for canonical `abaqus` and versioned `abq20xx` launchers (sorted newest-first).
  - Unified across all Abaqus consumers: **Abaqus Job Studio (`.export_abaqus`)**, **Abaqus Python meshing & CAE scripts (`abaqus cae noGUI=` / `abaqus python`)**, **`.odb` direct extraction (`PythonBridge` / `proprietaryHandler`)**, and **Live CLI Preview** (with explicit `femWorkbench.abaqusPath` always taking precedence).
- **1-Click Abaqus Version Picker (`src/solvers/environmentOnboarding.ts`)**:
  - **Configure Solver Runner → Abaqus** now lists every auto-discovered Abaqus launcher/version on the machine for 1-click selection alongside Auto-Detect, manual Browse, Custom Shell Template, and Remote SSH.

## [0.17.0] - 2027-01-01

### Added (Abaqus Job Studio — `.export_abaqus` Form Editor, Live `.sta`/`.msg`/`.dat` Monitor & Auto-Open `.odb`)
- **Abaqus Job Manifest & CLI Builder (`src/parsers/abaqusExportParser.ts`)**:
  - Clean-room `key = value` parser/serializer/validator for `*.export_abaqus` files supporting SIMULIA Abaqus CLI parameters: `job`, `input` (`.inp`), `job_type` (`analysis` / `datacheck` / `continue` / `recover`), `user` (Fortran `.for`/`.f`/`.f90`/`.o`/`.obj`), `cpus`, `mp_mode` (`default`/`threads`/`mpi`), `gpus`, `memory`, `double` (`off`/`explicit`/`both`/`constraint`), `output_precision` (`single`/`full`), `oldjob`, `scratch`, `ask_delete=OFF`, `interactive=ON`, and quoted `extra_args`.
  - Added `.sta` live progress parser (`STEP`, `INC`, `ATT`, `SEVERE DISC`, `EQUIL`, `TOTAL ITER`, `TOTAL TIME`, `STEP TIME`, `INC OF TIME`, `THE ANALYSIS HAS COMPLETED SUCCESSFULLY`) and `.msg`/`.dat` `***ERROR:` / `***WARNING:` diagnostics parser.
- **Graphical Abaqus Job Studio (`src/editors/abaqusExportFormEditor.ts`)**:
  - Custom Text Editor (`femWorkbench.abaqusExportForm`) synced bi-directionally with `*.export_abaqus`, featuring **Browse** pickers for `.inp`, Fortran subroutines, and scratch folder, **Live Terminal Command Preview**, default output chips (`<job>.odb`, `<job>.sta`, `<job>.msg`, `<job>.dat`), **Data Check**, **▶ Run Abaqus Job**, and **Open Raw Text**.
  - 1-click **Create Abaqus Job (`.export_abaqus`)** from any `.inp` file context menu + bundled `examples/abaqus_bracket.export_abaqus`.
- **Live Abaqus Runner & `.sta`/`.msg`/`.dat` Monitor (`src/solvers/abaqusRunner.ts`, `src/solvers/femTaskRunner.ts`)**:
  - Launches Abaqus in a live revealed VS Code terminal (Windows `.bat`, Linux native, or macOS via Remote - SSH) with Status Bar spinner, **graceful stop via `abaqus terminate job=<name>`** (with 4s task-kill fallback), live-polling **Abaqus Job Monitor** (KPIs + `log10(DT)` chart + increment table + `.msg`/`.dat` diagnostics routed to VS Code **Problems**), and automatic side-by-side **`<job>.odb` 3D Viewer opening** on completion.

## [0.16.0] - 2027-01-01

### Fixed (REX: True Total Mesh Node Count & Ground-Truth Fidelity Audit)
- **True Total Node Count Display (`src/webview/caeHelpers.ts`, `src/webview/index.ts`, `src/solvers/multiCaseSummary.ts`, `src/parsers/vtkParser.ts`)**:
  - Fixed a mesh-counting bug where exterior-surface compaction caused the viewer topbar (`#lbl-stats`), **Mesh Information (SMESH)** table, **Technical Report CSV**, and **Multi-Case Parametric Summary CSV** to report only exterior surface nodes (`ts.numPoints`, e.g. `290` on `cantilever_beam.vtu`) instead of the model's true total node count (`425` including interior volume nodes).
  - Added `getTotalMeshNodeCount()` reading `ts.metadata.uncompactedNumPoints` (already preserved by all 8 Zero-Python TS parsers and the Python backend), updated **Mesh Information (SMESH)** to display both **`Nodes`** (true full-mesh node count) and **`Surface Nodes`** (when interior nodes are compacted out), and fixed `mergeParsedTimesteps()` (multi-piece `.pvtu`) to sum `uncompactedNumPoints` across all pieces instead of keeping only piece 0.
- **Upgraded Kaizen Audit Standard (`.agents/rules/KAIZEN_RELEASE_LAW.md`, `test/e2e/verifyWebviewChrome.mjs`, `test/suite/liveVsCodeSuite.js`, `test/vtkParser.test.ts`)**:
  - Added **Gate #11 — Numerical & Topological Ground-Truth Fidelity Audit**: E2E tests now cross-check UI-displayed `Nodes`, `Surface Nodes`, `Surface Faces`, and `Volume Elements` directly against raw source-file ground truth (`cantilever_beam.vtu` `NumberOfPoints="425"`, `TET10` `10` total nodes before & after subdivision).

## [0.15.1] - 2027-01-01

### Documentation
- **Docker Quick Tips (`README.md`)**: Added concise cross-platform Docker guidance for **Linux** (`docker` group, automatic `-u uid:gid` file ownership, Spack `/opt/activate.sh`), **macOS Apple Silicon** (native ARM64 `dolfinx`, auto `--platform linux/amd64` + Rosetta tip for `Code_Aster`/`Salome`), **Windows** (WSL2 backend), multi-version tag switching, and HPC/Remote-SSH alternatives.

## [0.15.0] - 2027-01-01

### Removed & Simplified (Remove Salome-Meca & `.sif` Code_Aster/Salome Plumbing — Docker-First)
- **Removed Salome-Meca & Code_Aster/Salome `.sif` Settings & Runtime Paths**:
  - Removed `femWorkbench.codeAster.singularityImage`, `femWorkbench.salome.singularityImage`, and `fallbackSingularityImage` from `package.json`, `src/solvers/solverRuntimeAdapter.ts`, `src/solvers/codeAsterRunner.ts`, `src/solvers/smartScriptRunner.ts`, `src/solvers/environmentOnboarding.ts`, and `src/solvers/onboardingHelpers.ts`.
  - Removed all `Salome-Meca` / `salome_meca` references from solver QuickPick UI, Docker image matching, Setup Guide, `README.md`, and Python docstrings.
  - Streamlined Code_Aster & Salome execution around **official Docker images** (`simvia/code_aster:stable`, `simvia/salome:latest`), **Native binaries** (`run_aster`, `as_run`, `cave`, `salome`), and **Custom Command Templates**.

## [0.14.0] - 2027-01-01

### Fixed (4 Field REX Fixes: Surface+Edges Rendering, Viewer Defaults & Linux Code_Aster Docker)
- **REX 1 — `Surface + Edges` Edge Visibility & Default (`src/webview/index.ts`)**:
  - Fixed a `vtk.js` global static polygon-offset bug where `probeElemMapper.setResolveCoincidentTopologyPolygonOffsetParameters(-2, -2)` overwrote the global static `PolygonOffset` for all mappers in the scene, pushing `TrisEdges` behind `Tris` (`-1 > -2`) and making mesh edges completely invisible in `Surface + Edges` mode.
  - Switched `probeElemMapper` to per-instance `setRelativeCoincidentTopologyPolygonOffsetParameters(-4, -4)`, restoring crisp mesh edges on every surface and result dataset (`Surface + Edges` remains the default representation mode).
  - Locked a permanent WebGL pixel-diff regression test in `test/e2e/verifyWebviewChrome.mjs` verifying `surfaceEdges` renders visibly different edge pixels (> 6,600 edge pixels on `cantilever_beam.vtu`) compared to `surface`.
- **REX 2 — Pure Mesh Default Field = `Solid Geometry (No Field)` (`src/webview/caeHelpers.ts`, `src/webview/index.ts`)**:
  - Added `chooseDefaultFieldName()` and expanded `isInternalMetadataField()` to classify synthetic mesh quality & group metadata fields (`Quality_SICN`, `Quality_AspectRatio`, `Quality_Gamma`, `MED_ElementFamily`, `ANSYS_MatID`, `Gmsh_PhysicalID`, `Abaqus_Elset`, `Zset_Elset`).
  - Opening pure mesh files (`.inp`, `.cdb`, `.msh`, `.med`, `.geof`, `.geo`, `.step`) now defaults to **`Solid Geometry (No Field)` (`__solid__`)**, while simulation result files (`.vtu`, `.rmed`, `.pvd`, `.xdmf`, `.frd`, `.fil`, `.odb`, `.ut`) still auto-select physical result fields (`SIGM_VonMises`, `RESU____DEPL`, `Temperature`, etc.). Also resets `activeFieldName` cleanly when switching to a different file.
- **REX 3 — Default Colormap Palette = `Blue to Red Rainbow` (`src/webview/index.ts`, `src/webview/charts.ts`, `src/webview/caeHelpers.ts`)**:
  - Changed the default colormap palette from `Cool to Warm` to calibrated ParaView **`Blue to Red Rainbow`** across the viewer, selector, and bookmark fallback.
- **REX 4 — Linux Code_Aster Docker Execution (`src/solvers/solverRuntimeAdapter.ts`, `package.json`, `src/solvers/codeAsterRunner.ts`, `src/solvers/environmentOnboarding.ts`, `src/solvers/smartScriptRunner.ts`)**:
  - Official `simvia/code_aster:stable` installs `run_aster` via Spack and requires `source /opt/activate.sh` (not on default `$PATH`). Added `buildCodeAsterContainerArgs()` so Docker/Podman containers automatically source `/opt/activate.sh` when `run_aster` is not on `$PATH`, while staying instant on PATH-installed images (`local/code-aster:latest`) with safe positional `"$1"` quoting.
  - Added `-e TMPDIR=/tmp -e USER=fem -e LOGNAME=fem` alongside `-u uid:gid -e HOME=/tmp` on Linux Docker so Python `getpass.getuser()` and OpenMPI/scratch directories never fail when the host UID is absent from container `/etc/passwd`.
  - Updated default `femWorkbench.codeAster.dockerImage` from `local/code-aster:latest` to official `simvia/code_aster:stable` (with automatic local `*aster*` fallback in `auto` mode).

## [0.13.2] - 2027-01-01

### Fixed (REX: Official Docker Hub Image & Tag for Code_Aster)
- **Code_Aster Official Docker Image (`src/solvers/onboardingHelpers.ts`, `README.md`, `test/vtkParser.test.ts`)**:
  - Corrected the Code_Aster Docker pull image/tag in the **Guided Open-Source Solver Installer** (`femWorkbench.installOpenSourceSolver`), in-app Setup Guide, and `README.md` from non-existent `simvia/code-aster:latest` (HTTP 404) to the verified official Docker Hub image **`simvia/code_aster:stable`** (alongside verified tags `18.1.0`, `17.4.22`, `oldstable`, plus verified `simvia/salome:latest` / `9.16.0` / `9.14.0` and `dolfinx/dolfinx:stable` / `v0.12.0`).
  - Locked permanent REX regression assertions in `test/vtkParser.test.ts` verifying `simvia/code_aster:stable` across installer plans, setup guide, and `isImageMatchingSolver()`.

## [0.13.1] - 2027-01-01

### Added (Marketplace Live Demo Video & Screenshots for Code_Aster & FEniCSx)
- **Marketplace Live Execution Demo GIF (`media/code_aster_fenicsx_live_demo.gif`)**: Added a 4-scene real VS Code animated demo showcasing live **Code_Aster Docker** execution (auto-revealed Terminal + Live Solver Status Bar spinner + auto-opened `resultats.rmed`) and live **FEniCSx (DOLFINx)** execution (depth-2 subdirectory auto-opened `post_results/sub_run/fenicsx_sub.pvd` + SMESH `#N`/`#E` Numbering Overlay & Zero-Python Mesh Quality / Controls).
- **High-Resolution Screenshots (`media/screenshots/code_aster_live_rmed.png`, `media/screenshots/fenicsx_live_auto_open.png`)**: Added to `README.md` and wired into `FEM_VERIFY_PUBLIC_MEDIA=1` Marketplace HTTP 200 verification (15 public media URLs total).

## [0.13.0] - 2027-01-01

### Added & Improved (Live Solver Terminal UX, Status Bar Job Monitor & Recursive Auto-Open FEA Results)
- **Unified Live Solver Terminal & Status Bar Monitor (`src/solvers/femTaskRunner.ts`, `src/extension.ts`)**:
  - Enabled `TaskRevealKind.Always` by default across **all** FEA solver tasks (`Code_Aster`, `FEniCSx`, `Gmsh`, `Salome`, `Z-set`, `Abaqus`, `ANSYS`) so live solver stdout/stderr and step progress immediately appear in the integrated terminal.
  - Added a live **Status Bar spinner** (`$(sync~spin) <Solver> (mm:ss)`) while any FEA job is running, with 1-click **`femWorkbench.manageRunningSolvers`** QuickPick to focus the live solver terminal or terminate a running job.
- **Code_Aster Live Convergence Polling & Result Fallback (`src/solvers/codeAsterRunner.ts`)**:
  - Added periodic 2-second live polling to the **Convergence Monitor** while Code_Aster is executing (supplementing `fs.watch` on Docker/network bind-mounts), automatically cleaned up on job completion.
  - Added automatic snapshot fallback and `ViewColumn.Beside` auto-opening for generated `.rmed`/`.med` results.
- **Recursive Depth-2 FEA Result Auto-Discovery (`src/solvers/femScriptDetector.ts`, `src/solvers/fenicsxRunner.ts`)**:
  - Upgraded `snapshotFemOutputDir` to scan arbitrary subdirectories up to depth 2 (e.g., `results/solution.pvd`, `post_results/sub_run/u.xdmf`, `.bp` ADIOS2 folders, `.odb`), skipping `.git`/`node_modules`/`__pycache__`/`.venv`/`._*`, and prioritizing combined result containers (`.rmed`, `.pvd`, `.xdmf`, `.pvtu`, `.ut`, `.odb`, `.bp`) above single MPI `.vtu` rank shards.
  - Verified end-to-end in Live Electron VS Code E2E: running **Code_Aster Docker**, **FEniCSx (nested subdir `.pvd`)**, and **Salome Docker** now automatically opens the generated 3D result/mesh side-by-side without manual opening.

## [0.12.0] - 2027-01-01

### Added & Improved (Original Sparse Solver Node & Element IDs Across Formats)
- **FWB1 Binary ID Preservation (`src/types/fem.ts`, `src/parsers/fwbCodec.ts`, `python/fem_workbench_core/schema.py`)**:
  - Added optional `originalNodeIdsBuffer` and `originalCellIdsBuffer` (`uint32`) to `FWB1` timesteps (automatically remapped under surface compaction when interior nodes are pruned, with zero overhead on formats without sparse IDs).
- **Multi-Solver Sparse ID Extraction (Zero-Python TS + Python `.inp`/`.cdb`)**:
  - Preserves exact original solver Node & Element IDs across **Abaqus (`.inp`, `.fil`)**, **ANSYS (`.cdb`)**, **Gmsh (`.msh` v2/v4 ASCII & binary)**, **Z-set (`.geof`, `.ut`)**, and **CalculiX (`.frd`)** in Zero-Python TS, plus full parity in the Python backend for **Abaqus `.inp`** and **ANSYS `.cdb`** — including mapping 3D solid exterior faces back to their exact parent solid Element ID.
- **Unified Webview Display & Lookup (`src/webview/index.ts`)**:
  - **`#N` / `#E` Numbering Overlay**, **`Node Info`**, **`Elem Info`** (including connectivity `Nodes: [...]`), **`Measure`**, **`Go to Node ID` / `Go to Elem ID`**, and **`Mesh Quality / Controls` `Worst #ID`** now all display and search by the exact original solver Node/Element IDs matching `.inp`/`.cdb`/`.msh`/`.geof`/`.dat`/`.mess` files.

## [0.11.0] - 2027-01-01

### Added & Improved (SALOME SMESH Numbering Overlay & Mesh Quality / Controls)
- **3D Viewport Node & Element Numbering Overlay (`#N` & `#E`, `src/webview/charts.ts`, `src/webview/index.ts`, `src/webview/styles.css`)**:
  - Added **`#N`** (1-based Node IDs in cyan) and **`#E`** (1-based Element IDs in amber) toggles directly to the top-left **SMESH Quick Display Strip**.
  - Renders via a zero-DOM-churn 2D `<canvas>` projection overlay (`renderer.worldToNormalizedDisplay`) with automatic screen-space collision culling and label capping (up to 350 non-overlapping visible labels), dynamically updating on orbit, pan, zoom, resize, warp, and step changes.
- **Zero-Python `Mesh Quality / Controls (SMESH)` Engine & Panel (`src/webview/caeHelpers.ts`, `src/webview/charts.ts`, `src/webview/index.ts`)**:
  - Pure TypeScript surface mesh quality engine (`computeSmeshQualityReport`) computing **Aspect Ratio (`Lmax/Lmin`)**, **Min / Max Interior Angle (`°`)**, **Equiangular Skewness (`0..1`)**, **Face Area**, and **Free Borders (Watertightness)** for all mesh formats (`.vtu`, `.med`/`.rmed`, `.msh`, `.inp`, `.cdb`, `.geof`, `.xdmf`) without requiring Python.
  - Interactive summary table displaying **Min / Avg / Max**, color-coded **`Bad`** element count, 1-click **`Worst #ID`** button that immediately highlights and centers the camera (`Focus`) on the worst element, and 1-click **`Color 3D`** buttons (**`AR`**, **`Min°`**, **`Skew`**, **`Area`**, **`Off`**) for live per-cell quality contour coloring with full colormap/bands support.

## [0.10.0] - 2027-01-01

### Added & Improved (SALOME SMESH Module UI/UX Overhaul)
- **SMESH Object Browser Hierarchy for Groups (`src/webview/index.ts`, `src/webview/styles.css`)**: Organized Physical Groups & Sets into collapsible SMESH entity folders (**`Groups of Elements / Faces`**, **`Groups of Edges / Lines`**, **`Groups of Nodes`**, and **`Metadata / Empty Sets`**) with item counts and live search folder filtering.
- **SMESH `Mesh Information` Entity Table (`src/webview/charts.ts`, `src/webview/index.ts`)**: Added a dedicated `Mesh Information (SMESH)` accordion displaying **Nodes**, **Surface Faces**, **Volume Elements**, **Bounding Box (`Lx × Ly × Lz`)**, and exact per-element-type counts (`HEXAHEDRON`, `TETRA`, `QUAD`, `TRIANGLE`, etc.).
- **SMESH `Go to Node #ID` / `Go to Element #ID` + `Focus` Camera (`src/webview/index.ts`)**: Both **`Node Info`** and **`Elem Info`** now include a 1-based ID search bar (`Enter` / `Go`) that immediately illuminates the requested Node or Element in 3D, displays all its coordinates/connectivity/fields, and offers 1-click **`Focus`** to center the camera directly on it (ideal for inspecting Code_Aster `.mess` node/element alarms).
- **SMESH Quick Display Strip on 3D Viewport (`src/webview/charts.ts`, `src/webview/styles.css`, `src/webview/index.ts`)**: Added a compact top-left 1-click viewport strip (**`Shading`**, **`Edges`**, **`Wire`**, **`Nodes`**, **`Shrink`**) bidirectionally synchronized with sidebar controls and `[W]` shortcut.

## [0.9.0] - 2027-01-01

### Added & Improved (Salome-Style 3D Glowing Node/Element Info, Node-to-Node Measure & 2D Orthographic Projection)
- **Salome-Style `Node Info` & `Elem Info` with Glowing 3D Highlights (`src/webview/charts.ts`, `src/webview/index.ts`)**:
  - Split inspection into two dedicated modes matching Salome/ParaView engineering workflows: **`Node Info` (`[P]`)** and **`Elem Info` (`[E]`)**.
  - **`Node Info`**: Snaps to the exact nearest mesh node, illuminates it with a glowing 3D sphere marker scaled to mesh bounds, and displays Node ID (`1-based` & `0-based`), deformed/undeformed `XYZ`, containing Node Groups (`NSET`/`GROUP_NO`), and all nodal fields + 6-component stress/strain tensors (`VM / σ1 / σ3`) with 1-click Copy.
  - **`Elem Info`**: Highlights the selected element in 3D with a glowing polygon face + bright outline (`resolveCoincidentTopology`), and displays Element ID (`1-based` & `0-based`), topology (`TRI3`/`QUAD4`), connectivity Node IDs, Centroid `XYZ`, exact Face Area, Element Groups (`ELSET`/`GROUP_MA`), and all Cell/ELGA fields.
- **Upgraded Node-to-Node `Measure` Tool (`[M]`)**:
  - Snaps both Node A and Node B strictly to exact mesh vertices, immediately illuminating **Node A** with a glowing gold 3D sphere on click 1 and **Node B** with a glowing cyan 3D sphere + bright connecting line on click 2, displaying exact `d`, `ΔX / ΔY / ΔZ`, and `Node A #id` / `Node B #id` coordinates.
- **Independent `2D` Orthographic (Parallel) / `3D` Perspective Toggle (`[O]`)**:
  - Added a **`3D` / `2D`** projection toggle right inside the ViewCube (`#btn-proj-mode`), preserving zoom scale seamlessly when switching between 3D Perspective and true flat 2D Orthographic projection along `±X`, `±Y`, `±Z` (also synchronized across Split Compare viewports).

## [0.8.2] - 2027-01-01

### Fixed (Cross-Platform Windows Hardening & CI Chrome Timeout Resilience)
- **Windows FEniCSx Installer Guard (`src/solvers/onboardingHelpers.ts`)**: Omitted `fenicsx_conda` (`conda-forge` has Linux/macOS native packages only) on `win32` so Windows users are guided directly to **Docker (`dolfinx/dolfinx:stable`)** or **WSL2** instead of hitting `PackagesNotFoundError`.
- **Windows GUI `PATH` Conda Discovery (`src/solvers/solverRuntimeAdapter.ts`)**: Added `miniconda3\condabin`, `anaconda3\condabin`, `miniforge3\condabin`, and `mambaforge\condabin` across `%USERPROFILE%`, `%LOCALAPPDATA%`, and `%ProgramData%` to `getExtraExecutableDirs('win32')`.
- **Windows Store Python Stub Filter (`src/backend/pythonBridge.ts`, `src/solvers/onboardingHelpers.ts`)**: Added `isWindowsStorePythonStub()` to filter out bogus 0-byte `Microsoft\WindowsApps\python*.exe` redirect stubs from the **Select Python Environment** picker.
- **CI Chrome WebGL E2E Boot Resilience (`test/e2e/verifyWebviewChrome.mjs`)**: Increased Chrome DevTools startup wait timeout from 12s to 30s to eliminate transient cold-boot timeouts on GitHub Actions Linux runners.

## [0.8.1] - 2027-01-01

### Added & Improved (Guided Open-Source Solver Installer + Updated Marketplace README & Workspace Trust Hardening)
- **Guided Opt-In Open-Source Solver Installer (`femWorkbench.installOpenSourceSolver`, `src/solvers/environmentOnboarding.ts`, `src/solvers/onboardingHelpers.ts`)**:
  - Added **Install Open-Source Solvers (Gmsh / FEniCSx / Salome / Code_Aster)...** directly in the **Environment Hub** and Command Palette. Always asks explicit modal confirmation and runs visibly in a VS Code terminal for **Gmsh `.venv`**, **FEniCSx Docker (`dolfinx/dolfinx:stable`)**, **FEniCSx Conda (`fem-dolfinx`)**, **Salome Docker (`simvia/salome:latest`)**, **Code_Aster Docker (`simvia/code-aster:latest`)**, plus links to the full `.deb` / Singularity `.sif` / Remote SSH Setup Guide.
- **Comprehensive Marketplace `README.md` & In-App Setup Guide**:
  - Updated `README.md` and `formatSetupGuideMarkdown()` with a complete, copy-pasteable **Installing Open-Source FEA Solvers** matrix (Docker, Conda, Ubuntu PPA `.deb`, Apptainer/Singularity `.sif`, Remote SSH) and full v0.6–v0.8 feature summary (6-Tensor ASME SCL, Physical Group Integrals, Live 3D Group IntelliSense, Universal 6-Solver Configurator & Docker Version Picker, Live Salome 9.16.0 / FEniCSx 0.12.0 / Code_Aster 18.2.1 verification).
- **Workspace Trust Security Hardening (`package.json`)**:
  - Marked custom shell-template runner settings (`femWorkbench.fenicsx.customCommand`, `femWorkbench.codeAster.runner`, `femWorkbench.salome.runner`, `femWorkbench.zset.runner`, `femWorkbench.ansys.runner`) with `"restricted": true` for VS Code Workspace Trust compliance.

## [0.8.0] - 2026-12-31

### Added & Fixed (Universal Solver Path & Docker Version Picker + Smart Auto-Discovery for Salome, Code_Aster & FEniCSx)
- **Universal Solver Runner, Path & Docker Version Configurator (`src/solvers/environmentOnboarding.ts`, `femWorkbench.configureSolverRunner`)**:
  - Added 1-click **Browse Executable / Wrapper Script**, **Select `.sif` Singularity/Apptainer Image**, **Custom Command Template**, and **Local Docker / Podman Image & Version Picker** for **all 6 solvers**: **Code_Aster**, **Salome / Salome-Meca**, **FEniCSx / DOLFINx**, **Z-set (ZéBuLoN)**, **Abaqus** (+ Remote SSH host), and **ANSYS** (`femWorkbench.ansys.runner`).
  - When multiple Docker/Podman image versions exist on the machine (e.g. `local/code-aster:latest`, `aster-dev:latest`, `simvia/salome:latest`, `dolfinx/dolfinx:stable`), the picker dynamically lists every locally installed `repository:tag` with image size (matching solver images starred first) instead of requiring manual typing.
- **GUI VS Code `PATH` & Solver Auto-Discovery Overhaul (`src/solvers/solverRuntimeAdapter.ts`, `src/backend/pythonBridge.ts`, `src/solvers/fenicsxRunner.ts`)**:
  - Expanded cross-platform binary resolution (`resolveCommandPath` + `getExtraExecutableDirs`) to probe standard macOS/Linux/Windows install paths omitted from GUI VS Code `PATH` (`/Applications/Docker.app/Contents/Resources/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, `~/.orbstack/bin`, `~/.rd/bin`, `Program Files\Docker\Docker\resources\bin`, Conda/Miniforge bins).
  - Added automatic local Docker image fallback matching solver keywords (`aster`/`salome_meca`, `salome`, `dolfinx`/`fenics`) when the exact default tag differs, plus headless `--shutdown-servers=1` for clean Salome batch exits.
  - Added `femWorkbench.fenicsx.pythonPath` and automatic Conda/venv `dolfinx` module discovery (`findPythonWithModule('dolfinx')`) so FEniCSx simulations automatically discover installed DOLFINx Conda environments even when the workspace uses a separate `.venv` for Gmsh.
  - Missing-runner warnings in `SmartScriptRunner` now launch the interactive **Configure Solver...** picker directly.
- **Real-Solver Live Electron VS Code E2E Verification (`test/liveVsCodeAllButtons.mjs`, `test/suite/liveVsCodeSuite.js`)**:
  - Verified live inside real Electron VS Code: **Salome Docker (`simvia/salome:latest`)** headless Python meshing (`import salome` → `salome_live_box.med` → 3D Viewer `27 pts · 8 vol`), **Code_Aster Docker (`local/code-aster:latest`)** `.export` → `DIAGNOSTIC JOB : OK` → Convergence Monitor, **FEniCSx Conda auto-discovery (Serial + MPI) & Docker (`dolfinx/dolfinx:stable`)**, and the **6-Solver Configurator + Local Docker Tag Picker**.

## [0.7.2] - 2026-12-30

### Improved (Broader Smart FEM Script Detection + Full Public Media Verification)
- **Expanded Python Import Auto-Detection (`src/solvers/femScriptDetector.ts`)**: Broadened smart script detection beyond `import gmsh`/`import salome` to also cover `import salome_notebook`, `from GEOM import ...`, `import geompy`, `import smesh`, `import pygmsh`/`from pygmsh import ...`, `from pymapdl import ...`, and `import pyzset`.
- **Marketplace Docs & Post-Release Media Audit (`README.md`, `test/suite/liveVsCodeSuite.js`)**: Clarified universal `import gmsh` / `import salome` examples in `README.md` and added the 3 new `v0.7.1` Marketplace media assets (`gmsh_zset_salome_demo.gif`, `gmsh_script_run.png`, `zset_ut_results.png`) to the automated `FEM_VERIFY_PUBLIC_MEDIA=1` HTTP 200 gate (`12` public URLs).

## [0.7.1] - 2026-12-30

### Added (Marketplace Video Demo for Gmsh / Salome / Z-set + Detailed Step-by-Step Live Electron E2E Gate)
- **Marketplace Video Demo & Screenshots (`media/gmsh_zset_salome_demo.gif`, `media/screenshots/gmsh_script_run.png`, `media/screenshots/zset_ut_results.png`, `README.md`)**: Added a live animated walkthrough and dedicated Marketplace section showcasing 1-click **Gmsh Python script → 3D mesh auto-open**, **Salome / Salome-Meca** script auto-detection (Native / Singularity `.sif` / Docker), and **Z-set (ZéBuLoN)** Zero-Python `.geof`/`.ut` postprocessing & `Zrun` `.inp` CodeLens.
- **Detailed Step-by-Step Live Electron VS Code Verification (`test/suite/liveVsCodeSuite.js`, `AGENTS.md`)**: Added numbered `[STEP k/N]` audit logging (`summary.stepAudit`) with per-step timings and expanded live Electron VS Code E2E checks covering 6-Tensor ASME VIII Div.2 SCL (`SIGM` + `Tresca=`), live 3D Mesh Group IntelliSense in `.comm`, and `globalState` viewer preference persistence across tabs.

## [0.7.0] - 2026-12-30

### Added (Deep Engineering Analysis & IDE-Native FEA Intelligence — Package B)
- **True 6-Component Tensor ASME VIII Div. 2 Stress Linearization (`src/webview/caeHelpers.ts`, `src/webview/filters.ts`, `src/webview/index.ts`)**:
  - Linearizes each of the 6 stress components ($\sigma_{xx}, \sigma_{yy}, \sigma_{zz}, \sigma_{xy}, \sigma_{yz}, \sigma_{xz}$) independently along the SCL before computing Von Mises & Tresca equivalents for $P_m$, $P_b$, $\max|P_m + P_b|$, and Peak $F$ — fixing the scalar-Von-Mises defect where pure bending reported $P_b = 0$.
  - Adds `maxDistance` void-gap cutoff to `sampleScalarAlongLine()` / `sampleTensorAlongLine()` and transparently labels scalar-only fallback as `[scalar approx]`.
- **Instant Physical Group Integral Bar (`src/webview/caeHelpers.ts`, `src/webview/charts.ts`, `src/webview/index.ts`)**: Selecting any Physical Group immediately displays exact **Surface Area**, **Area-Weighted Mean / Min / Max**, **Surface Integral ($\int f\,dA$)**, and **Nodal Vector Sum ($\Sigma F_x, \Sigma F_y, \Sigma F_z$)** for instant reaction-force equilibrium checks (`FORC_NODA` / `RF` / `DEPL`).
- **Live `.mess` Convergence Tail & Clickable Diagnostics (`src/solvers/codeAsterRunner.ts`)**: The Convergence Monitor now auto-tails `.mess` updates in real time via a debounced `FileSystemWatcher` and lists clickable `<E>`/`<F>`/`<A>` Code_Aster diagnostics that jump straight to the offending line.
- **Live 3D Mesh Group IntelliSense (`src/editors/femViewerProvider.ts`, `src/solvers/commLanguageSupport.ts`)**: Syncs loaded 3D mesh group names (`GROUP_MA`, `GROUP_NO`, `ELSET`, `NSET`, `Physical`) directly into `.comm`, `.inp`, and `.py` editor autocompletion, plus resets `ghostGeomKey` on same-file reload.

## [0.6.0] - 2026-12-30

### Improved (First-Principles UX/UI & Performance Overhaul — Package A)
- **Fast-Path LUT & 60 FPS Warp Engine (`src/webview/index.ts`)**: Split monolithic `applyActiveStep()` into `updateLutOnly()` (< 2 ms for colormap, bands, Log10, unit, yield cap, custom/P98/±Sym range changes) and `updateWarpPointsOnly()` (in-place `vtkPoints` `Float32Array` mutation for smooth modal `Sin(ωt)` animation and scale tuning without geometry/invariant rebuilds).
- **Upgraded FEA Probe Inspector (`src/webview/index.ts`)**: Displays 0-based & 1-based Node ID, Cell ID, Undeformed vs. Deformed coordinates, **Cell/ELGA fields**, **all 6 stress/strain tensor components**, computed `VM / σ1 / σ3`, and a 1-click **Copy** button.
- **Persistent Global Viewer Preferences (`src/editors/femViewerProvider.ts`, `src/webview/index.ts`)**: Automatically persists Mouse Preset (`ParaView`, `Gmsh`, `Abaqus/ANSYS`, `Mac Trackpad`), Backdrop, Colormap, Contour Bands, and Representation Style across all files via VS Code `globalState`.
- **Auto-Reload Preserving Camera & Field State**: Debounced file-watcher reload on the same result file now preserves camera pose, active field/component, timestep, and deformation settings instead of resetting the view.
- **Undeformed Ghost Wireframe, Instant Warp Presets & Singularity-Killer Range Controls (`src/webview/charts.ts`, `src/webview/caeHelpers.ts`)**:
  - Added **Undeformed Ghost** wireframe overlay and 1-click warp scale presets (`0x`, `1x`, `Auto`, `10x`, `100x`).
  - Added 1-click **`P98`** (2%–98% outlier clipping for singular corner stresses) and **`±Sym`** (zero-centered symmetric range) colorbar buttons.
  - Promoted `Coloring & Engineering Scale` to the top of the sidebar, collapsed `Representation & Display` by default, dynamically hid inactive Slice sub-controls / custom normal inputs, and removed redundant FEniCSx right-click context-menu clutter on generic `.py` files.

## [0.5.2] - 2026-12-30

### Fixed & Hardened (Binary Gmsh Bounds Safety + Industrial Test Expansion)
- **Zero-Python Binary Gmsh `.msh` Bounds Guard (`src/parsers/mshParser.ts`)**: Added `ensureBytes()` bounds checking before every `DataView` read across `$MeshFormat`, `$Entities`, `$Nodes` (v2 & v4), and `$Elements` (v2 & v4) so truncated or malformed binary `.msh` files fail with a clear diagnostic `Error` instead of an uncaught `RangeError: Offset is outside the bounds of the DataView`.
- **Industrial Test Expansion (`test/malformedFuzz.test.ts`, `test/postprocMath.test.ts`, `test/perfGuard.test.ts`, `test/runTests.mjs`, `test/suite/liveVsCodeSuite.js`)**:
  - Added malformed/0-byte/truncated-binary/NaN-Inf/dangling-ref fuzzing across all 10 Zero-Python parsers with strict rejection of `RangeError`/`TypeError`/`ReferenceError`.
  - Added analytical continuum-mechanics verification (3D SO(3) rotation invariance of `σ1/σ2/σ3/σm/η/VonMises`, canonical hydrostatic/pure-shear/uniaxial stress states, ASME VIII Div.2 membrane/bending/Legendre-`P2` stress linearization) and exact Pure-TS ↔ Python `fem_workbench_core` numerical cross-checks across real VTU, Abaqus INP, and ANSYS CDB datasets.
  - Added 15,000-hexahedron (< 1500 ms) performance regression guards for Z-set `.geof`+`.ut`+`.node`, Abaqus `.inp`, and Gmsh `.msh` v2.2, plus live Electron VS Code E2E coverage for Z-set `cube.ut` in Multi-Case Summary CSV, Environment Hub Singularity `.sif` picker, and untitled Python CodeLens.

## [0.5.1] - 2026-12-29

### Improved (Kaizen Deep-Audit Polish: Shared Task Runner, Linux Docker UID/GID, Singularity `--cleanenv`, Z-set `c3d13` & Endianness, Docs)
- **Shared Race-Free Task Runner (`src/solvers/femTaskRunner.ts`)**: Collapsed 3x duplicated `vscode.Task` completion lifecycles across `CodeAsterRunner`, `FenicsxRunner`, and `SmartScriptRunner` into one shared `executeTrackedFemTask()` helper and deleted the obsolete `buildCodeAsterExecutionCommand` wrapper.
- **Linux Rootful Docker & Singularity/Apptainer Hardening (`src/solvers/solverRuntimeAdapter.ts`)**:
  - Automatically passes `-u <uid>:<gid>` on Linux Docker runs so generated `.rmed`/`.vtu`/`.mess` files stay owned by the user (skipped on rootless Podman and macOS/Windows Docker Desktop).
  - Adds `--cleanenv` to Singularity/Apptainer `exec` commands so host Conda/venv `PYTHONHOME`/`LD_LIBRARY_PATH` variables cannot crash `salome_meca*.sif` / `dolfinx.sif`.
- **Z-set `c3d13` Permutation, Binary Auto-Detection & Custom `Zrun` Templates (`src/parsers/zsetParser.ts`, `src/solvers/smartScriptRunner.ts`)**:
  - Added `PERM_PYR13` (`[0,2,4,6,12,1,3,5,7,8,9,10,11]`) for 13-node quadratic pyramids (`c3d13`), added automatic `float32`/`float64` & big-endian/little-endian binary detection for `.node`/`.ctnod`/`.integ`, and enabled custom command templates (`{file}`, `{stem}`, `{dir}`, `{wslDir}`) for `femWorkbench.zset.runner`.
- **Environment Hub, Python Diagnostics & Marketplace Docs (`environmentOnboarding.ts`, `onboardingHelpers.ts`, `cli.py`, `README.md`)**:
  - Added 1-click **Select Salome-Meca / Code_Aster Singularity (`.sif`) Image** picker in Environment Hub, Status Bar live refresh on any `codeAster.*`/`fenicsx.*` setting change, and `apptainer`/`singularity`/`podman`/`salome`/`Zrun` executable probes in `probe_environment()`.
  - Updated `README.md` and the built-in Setup Guide to document Z-set, Singularity/Apptainer, Podman, Docker FEniCSx, and Custom Templates.

## [0.5.0] - 2026-12-29

### Added (Unified `SolverRuntimeAdapter`: Native/`.deb`/Conda + Singularity/Apptainer `.sif` + Docker/Podman + Custom Templates)
- **Unified Multi-Runtime Solver Execution (`src/solvers/solverRuntimeAdapter.ts`)**:
  - **Code_Aster**: Automatically resolves **Native / `.deb` / Conda** (`run_aster`, `as_run`, `cave`) → **Singularity / Apptainer `.sif`** (official Salome-Meca container via `femWorkbench.codeAster.singularityImage`) → **Docker / Podman** → **Custom Command Template** (`{file}`, `{stem}`, `{dir}`, `{wslDir}`).
  - **Salome / Salome-Meca**: Supports Native `salome -t`, **Singularity / Apptainer `.sif`** (automatically reusing `femWorkbench.codeAster.singularityImage` when `femWorkbench.salome.singularityImage` is unset), **Docker / Podman**, and **Custom Command Templates**.
  - **FEniCSx / DOLFINx (Serial & MPI)**: Supports Native / `.deb` (`python3-dolfinx`) / Conda / Venv, **Singularity / Apptainer `.sif`** (`femWorkbench.fenicsx.singularityImage`), **Docker / Podman** (`dolfinx/dolfinx:stable` with `mpirun -n N`), and **Custom Command Templates** (`femWorkbench.fenicsx.customCommand`, e.g. `module load fenicsx && mpirun -n {ranks} python3 {file}`).
- **Task Lifecycle Hardening (`src/solvers/fenicsxRunner.ts`, `src/solvers/codeAsterRunner.ts`)**: Upgraded `FenicsxRunner` to race-free `e.execution.task === task` completion matching with 1s `onDidEndTask` grace cleanup and `vscode.TaskScope.Global` fallback for workspace-less scripts.

## [0.4.0] - 2026-12-29

### Added (Full Zero-Python Z-set / ZéBuLoN Support: `.geof`, `.ut`/`.node`/`.ctnod`/`.integ`, Z-set `.inp` & `Zrun` Runner)
- **Zero-Python Z-set Mesh & Result Parser (`src/parsers/zsetParser.ts`)**:
  - **`.geof` Meshes**: Parses `***geometry` (`**node`, `**element`) and `***group` (`**nset`, `**elset`, `**faset`, `**liset`) across all 1D/2D/3D linear and quadratic Z-set elements (`c3d4/5/6/8/10/13/15/20`, `c2d3/4/6/8`, `cax*`, `s3d*`, `l2d*`) with exact Muscat/Z-set quadratic node permutations and element aspect-ratio quality.
  - **`.ut` / `.utp` Multi-Timestep Results**: Reads companion binary big-endian `float32` `.node` (nodal displacements/rotations), `.ctnod` (nodal-extrapolated integration fields), and `.integ` (Gauss-point element-averaged cell fields) across all timesteps. Automatically assembles displacement vector `U` (`U1/U2/U3`), symmetric 6-component stress/strain tensors (`SIG`, `ETO`, `EIN`), and `SIG_VonMises` — unlocking Principal Stresses (`σ1/σ2/σ3`), Hydrostatic (`σm`), Triaxiality (`η`), and ASME VIII Div.2 Stress Linearization directly on Z-set results with **Zero Python**.
  - **Conflict-Free Z-set `.inp` Content Sniffing**: Distinguishes Z-set decks (`****calcul` / `****simulate` / `***mesh`) from Abaqus decks (`*NODE` / `*ELEMENT`) without breaking Abaqus `.inp` viewing.
- **Z-set Solver Runner & Muscat/BasicTools Python Script Auto-Detection (`src/solvers/smartScriptRunner.ts`, `src/solvers/femScriptDetector.ts`)**:
  - Added `femWorkbench.runZset` command, `femWorkbench.zset.runner` setting (default `Zrun`), Z-set `.inp` CodeLens (`▶ Run Z-set (Zrun) & Visualize`), Editor Title Bar button, and automatic side-by-side `.ut` visualization after `Zrun` completes.
  - Added `zset_py` auto-detection for Python scripts importing `Muscat`, `BasicTools`, or `zset`.

## [0.3.2] - 2026-12-29

### Fixed (REX: `vscode.Task` Auto-Visualize Race Condition + Full Real-Click Electron VS Code E2E)
- **Smart Script Runner Auto-Open Race Fix (`src/solvers/smartScriptRunner.ts`)**: Fixed a live Electron VS Code race where `onDidEndTask` could dispose `onDidEndTaskProcess` (or a fast Python script could exit before `executeTask` resolved) and skip automatically opening the generated mesh/result file beside the editor. Matched task identity directly against `e.execution.task === task`, added a 1s grace window before `onDidEndTask` cleanup, and fell back to `vscode.TaskScope.Global` when running standalone scripts without an open workspace.
- **Real Electron VS Code E2E Expansion (`test/suite/liveVsCodeSuite.js`)**:
  - **Stage 0**: Cold-opens `import os, gmsh as gm` (`ext.isActive: false → true`), performs a **real CDP mouse click** on the Editor Title Bar `Run FEM Script` button, and verifies the 3D Gmsh mesh renders beside the editor.
  - **Stage 6d**: Opens a Python script (`run_ansys_vtu_demo.py`), **clicks the Editor Title Bar `Run FEM Script` button via CDP**, runs a real `vscode.Task` that writes `smart_task_result.vtu`, and verifies `SmartScriptRunner` automatically opens `smart_task_result.vtu` in **FEM 3D Viewer beside the editor** (`4 pts · 4 surf · 1 vol`).

## [0.3.1] - 2026-12-29

### Fixed (REX: Cold-Start Python Activation, `import gmsh as ...` & Multi-Import Detection)
- **Cold-Start `onLanguage:python` Activation (`package.json`)**: Added `"onLanguage:python"` to `activationEvents` so opening any `.py` FEM script immediately activates FEM Workbench and displays both the CodeLens (`▶ Generate Gmsh Mesh & Visualize`) and the Editor Title Bar Run button without needing to open the FEM Workbench sidebar first.
- **Aliased & Comma-Separated Imports (`src/solvers/femScriptDetector.ts`)**: Expanded import detection to match `import gmsh as gm`, `import os, gmsh as g`, `from gmsh.model import occ`, and equivalent multi-import forms across all 6 engines (`gmsh`, `salome`, `code_aster`, `fenicsx`, `abaqus`, `ansys`), and widened the header scan window to 250 lines / 16 KB.
- **Untitled & Live-Typed Python Scripts (`src/extension.ts`, `src/solvers/smartScriptRunner.ts`, `package.json`)**: Enabled CodeLens (`[{ language: 'python' }, { pattern: '**/*.py' }]`), editor title bar button (`editorLangId == python || resourceExtname == .py`), and instant CodeLens refresh when typing a FEM import in a newly opened or untitled Python editor.
- **Kaizen REX Regression Lock (`test/suite/liveVsCodeSuite.js`)**: Added Stage 0 cold-start E2E test verifying that opening `import os, gmsh as gm` activates the extension from cold state (`ext.isActive: false → true`), renders the CodeLens, and displays the Editor Title Bar Run button in real Electron VS Code.

## [0.3.0] - 2026-12-29

### Added (Smart FEM Python Script Auto-Detection, 1-Click CodeLens & Side-by-Side Auto-Visualize)
- **Automatic FEM Script Classification & CodeLens (`src/solvers/femScriptDetector.ts`, `src/solvers/smartScriptRunner.ts`)**:
  - Automatically detects the purpose of any open Python script from its imports (`gmsh`, `salome` / `salome.smesh` / `SMESH`, `code_aster` / `CA.init()`, `dolfinx` / `fenics`, `abaqus` / `odbAccess` / `caeModules`, `ansys.mapdl` / `ansys.dpf`).
  - Displays a 1-click **CodeLens** at the top of the file (`▶ Run ... & Visualize`) and a **Run FEM Script & Visualize** button (`femWorkbench.runFemScript`) on the editor title bar.
- **Side-by-Side Auto-Visualize After Run**:
  - Snapshots the script directory (and `results/`/`output/`/`mesh/` subdirs) before execution, runs the matching solver/mesher (`Gmsh Studio`, `salome -t`, `run_aster` / Docker, `dolfinx`, `abaqus cae noGUI=` / `abaqus python`, or PyMAPDL/PyDPF), and automatically opens the newest generated result or mesh (`.rmed`, `.vtu`, `.pvd`, `.xdmf`, `.med`, `.msh`, `.inp`, `.fil`, `.frd`, `.cdb`) in **FEM 3D Viewer beside the editor**.
- **REX Fix (`src/solvers/codeAsterRunner.ts`)**: Guarded `refreshConvergencePanel` against `Error: Webview is disposed` when closing `.mess` monitor mid-poll.

## [0.2.11] - 2026-12-29

### Added (Multi-Case FEM Summary CSV + Updated Marketplace Guide)
- **Multi-Case Parametric Summary Table (`femWorkbench.compareMultiCaseCsv`, `src/solvers/multiCaseSummary.ts`)**:
  - Right-click multiple `.rmed`, `.med`, `.vtu`, `.pvtu`, `.vtp`, `.vtk`, `.pvd`, `.fil`, `.frd`, `.inp`, `.msh`, `.cdb`, or `.xdmf` files in VS Code Explorer (or pick them from Command Palette) to export a single RFC-4180 CSV comparing `Points`, `SurfaceCells`, `VolumeCells`, `Timesteps`, `MaxDispMag`, `MaxVonMises`, `MaxPrincipal_S1`, `MinPrincipal_S3`, and `MaxTriaxiality` across design cases.
- **Marketplace Presentation & Walkthrough Refresh (`README.md`, `package.json`, `src/solvers/onboardingHelpers.ts`)**:
  - Documented `ASME VIII Div.2 SCL`, `Principal Stresses (σ1/σ2/σ3) & Triaxiality (η)`, `Smooth Order-2`, `4x Ultra-HD PNG & WebM Video`, `Multi-Case Summary CSV`, and the physics-based `Zero-Python vs Python` backend routing priority table.
  - Removed personal GitHub account URLs from the VS Code Marketplace introduction, built-in Walkthrough, and Setup Guide.

## [0.2.10] - 2026-12-29

### Improved (Physics-Based Backend Routing, Manifest Effective Sizing & Zero-Python Full Fallback)
- **Physics-Based Backend Priority (`selectViewerBackend`, `src/solvers/onboardingHelpers.ts`, `src/editors/femViewerProvider.ts`, `src/backend/pythonBridge.ts`)**:
  - Replaced the flat 64 MB threshold with data-physics thresholds using non-blocking cached Python capabilities (`getCachedPythonCapabilities`, 0 ms check on open):
    - VTK/PVTU (`<= 32 MB`) and Lazy `.pvd` (`step 0 <= 32 MB`): Zero-Python TS first (0.7–2.2 ms, preserves lazy timestep streaming).
    - HDF5 (`.med`/`.rmed`/`.xdmf`): Zero-Python `h5wasm` for `<= 8 MB` (`<= 2 MB` when worker warm), automatic native `h5py` Python offload above threshold when Python+h5py is ready (avoids 2× WASM MEMFS copy and Extension Host stalls).
    - ASCII decks (`.inp`/`.dat`/`.fil`/`.frd`/`.cdb`/`.msh`): Zero-Python TS for `<= 16 MB`, automatic Python offload above 16 MB when Python+NumPy is ready.
- **Manifest Effective Size Inspection (`estimateEffectiveSizeMB`)**: `.xdmf` (referenced `.h5`), `.pvtu` (referenced `.vtu` pieces), and `.pvd` (step 0 datasets) now sum referenced binary data sizes before routing instead of only `stat`-ing the 5 KB XML manifest.
- **Complete Zero-Python Fallback & Local IPC Speedup**:
  - Any Python failure on readable formats (including `.vtu`/`.pvtu`/`.vtp`/`.vtk`/`.pvd` under `python-preferred`) now automatically falls back to Zero-Python instead of failing.
  - Disabled wasteful `zlib(level=6)` compression on local `/tmp` IPC when `!vscode.env.remoteName` (keeping `FWBZ` wire compression active over Remote SSH).

## [0.2.9] - 2026-12-29

### Added (Full Order-2 Subdivision + Principal/Triaxiality Invariants + ASME SCL + Zero-Dep WebM Video)
- **Complete 2nd-Order Curved Surface Subdivision (`WEDGE15`, `PYRAMID13`, `HEX27`) + 1-Click Live Toggle (`src/parsers/vtkParser.ts`, `python/fem_workbench_core/surface.py`, `src/editors/femViewerProvider.ts`, `src/webview/index.ts`)**:
  - Extended curved surface subdivision with full Zero-Python TS and Python parity to `VTK_QUADRATIC_WEDGE (26)` (`PE15`/`C3D15`), `VTK_QUADRATIC_PYRAMID (27)` (`PY13`/`C3D13`), and `VTK_TRIQUADRATIC_HEXAHEDRON (29)` (`H27`/`C3D27`).
  - Added 1-click **Smooth Order-2** (`#chk-subdivide-quad`) checkbox inside the Viewer sidebar that syncs with Workspace/Global settings and live-reloads open tabs without restarting the persistent Python worker.
- **Analytic Principal Stresses, Hydrostatic & Stress Triaxiality (`src/webview/caeHelpers.ts`, `src/webview/index.ts`)**:
  - Added closed-form 3×3 symmetric stress tensor invariants in the Component selector for 4/6/9-component stress fields: **Max/Mid/Min Principal ($\sigma_1, \sigma_2, \sigma_3$)**, **Hydrostatic ($\sigma_m$)**, and **Stress Triaxiality ($\eta = \sigma_m / \sigma_{\text{eq}}$)** with Voigt/Code_Aster/VTK auto-ordering and strict `NaN`/`Inf` propagation.
- **ASME VIII Div.2 Scalar Stress Linearization (SCL) on `Plot Over Line` (`src/webview/caeHelpers.ts`, `src/webview/charts.ts`, `src/webview/index.ts`)**:
  - Added **ASME SCL** toggle in the Plot Over Line drawer computing exact piecewise-linear Membrane ($P_m$), Bending ($P_b$), $\max|P_m + P_b|$, and Peak ($F_A, F_B$) stresses, overlaying the linearized dashed profile on the SVG chart and appending SCL metrics to exported CSV.
- **Zero-Dependency WebM Animation Recording (`src/webview/index.ts`, `src/editors/femViewerProvider.ts`)**:
  - Added **Record Animation (WebM)** in the export menu and **Rec WebM** on the transient Timebar using native Chromium `canvas.captureStream(24)` + `MediaRecorder` (`4 Mbps` cap, 20s safety cap, full error/teardown cleanup, zero external dependencies).

## [0.2.8] - 2026-12-29

### Added (Quadratic Curved Surface Subdivision + 4x Ultra-HD PNG & Technical CSV Report Export — Kaizen Phase 3)
- **Optional Quadratic Curved Surface Subdivision (`femWorkbench.subdivideQuadraticElements`, `src/parsers/vtkParser.ts`, `python/fem_workbench_core/surface.py`)**:
  - Subdivides exterior faces of 2nd-order curved elements (`TRIA6 (22)`, `QUAD8 (23)`, `QUAD9 (28)`, `TET10/C3D10 (24)`, `HEX20/C3D20 (25)`) using their existing mid-edge nodes (zero new vertices, exact C0 watertight continuity, full TS + Python parity).
- **4x Ultra-HD Report PNG & Technical CSV Summary Report (`src/webview/charts.ts`, `src/webview/caeHelpers.ts`, `src/webview/index.ts`)**:
  - Added **Report 4x Ultra-HD (White BG + Legend)** (capped safely at 4096px max dimension with proportionally scaled engineering legend card).
  - Added **Export Technical Report (CSV)** exporting structured RFC-4180 engineering summary tables (model metadata, mesh/element type breakdown, and per-field `Min`, `Max`, `MagMin`, `MagMax`, `Mean`, `StdDev`, `P95`).

## [0.2.7] - 2026-12-29

### Added (Abaqus `.inp` + `.dat` ASCII Results Pairing — Kaizen Phase 2)
- **Zero-Python TS & Python Abaqus `.dat` Results Table Parser (`src/parsers/abaqusDatParser.ts`, `python/fem_workbench_core/readers/dat_reader.py`)**:
  - Automatically parses `*NODE PRINT` (`U1..U3`, `RF1..RF3`, `NT11`, etc.) and `*EL PRINT` (`S11..S23`, `S11..S12` 2D, `E`/`LE`/`PE`, integration-point cell-averaged) ASCII tables with Fortran `D` exponent support and automatic `S_VonMises` derivation.
- **Automatic `.inp` + `.dat` Pairing (`src/parsers/inpCdbParser.ts`, `python/fem_workbench_core/readers/inp_reader.py`, `src/editors/femViewerProvider.ts`, `python/fem_workbench_core/converters.py`)**:
  - Opening `model.inp` (or `model.odb` falling back to `model.inp` on a machine without Abaqus) automatically attaches nodal and element fields from companion `model.dat` whenever result tables are present.
  - Opening `model.dat` via *Open With → FEM 3D Viewer* automatically pairs with `model.inp` (preserving ANSYS `ds.dat` fallback when no `.inp` exists).

## [0.2.6] - 2026-12-29

### Verified & Hardened (100% Live VS Code E2E Format & Command Coverage — Kaizen Phase 1)
- **Zero-Blindspot Live VS Code E2E (`test/suite/liveVsCodeSuite.js`, Stage 8b)**: Expanded the real host VS Code E2E gate to live-open and verify every remaining format via default `vscode.open` click-to-open:
  - Abaqus ASCII `.fil` (`S_VonMises`), CalculiX `.frd` (`STRESS_VonMises`), Gmsh `.msh` (v4.1), XDMF `.xdmf` (`Temp`), VTK PolyData `.vtp`, Legacy `.vtk`.
  - Direct `vscode.open` on Abaqus `.odb` (verifying `priority: "default"` + automatic skip of default binary `.fil` → `.inp` fallthrough).
  - Live execution of `femWorkbench.exportOdbToVtuScript` verifying `odb_to_vtu.py` creation on disk.

## [0.2.5] - 2026-12-29

### Fixed & Added (Direct `.odb` Click-to-Open, Resilient Multi-Companion Fallback & Standalone `odb_to_vtu.py` Converter)
- **Default Custom Editor Priority for `.odb`, `.rst`, `.rth` (`package.json`)**: Moved `*.odb`, `*.rst`, and `*.rth` from `priority: "option"` to `femWorkbench.viewer` (`priority: "default"`), so clicking a `.odb` file in VS Code Explorer launches FEM Workbench directly instead of showing VS Code's raw binary-file error.
- **Resilient Multi-Companion Fallback Chain (`src/parsers/proprietaryHandler.ts`, `src/editors/femViewerProvider.ts`, `python/fem_workbench_core/readers/odb_reader.py`)**: Iterates through ALL priority-ordered companion files (`.fil` -> `.frd` -> `.vtu` -> `.pvd` -> `.rmed` -> `.xdmf` -> `.inp` -> `.cdb`), cleanly skipping default binary Abaqus `.fil` files instead of aborting so valid `.vtu`/`.inp` companions load automatically.
- **Zero-Dependency Standalone `odb_to_vtu.py` Converter (`src/solvers/odbToVtuTemplate.ts`, `src/extension.ts`)**: Added `FEM Workbench: Export Standalone Abaqus .odb → .vtu Converter Script` (Command Palette, Explorer `.odb` context menu, and 1-click recovery notification when opening `.odb` without Abaqus). Compatible with both Abaqus Python 2.7 and 3.x with zero external dependencies (`abaqus python odb_to_vtu.py model.odb` — runs headless without a CAE GUI license).

## [0.2.4] - 2026-12-29

### Added (Dual-Path Abaqus .odb Strategy: Remote SSH Abaqus Bridge + Zero-Python .fil & CalculiX .frd Readers)
- **Zero-Python Abaqus `.fil` (ASCII Results) & CalculiX `.frd` Results Readers (`src/parsers/filFrdParser.ts`, `python/fem_workbench_core/readers/fil_frd_reader.py`, `converters.py`)**:
  - Full native Zero-Python TypeScript & Python parity support for Abaqus `*FILE FORMAT, ASCII` `.fil` results (`1901` nodes, `1900` elements via full Abaqus resolver, `2000` increments, `101`/`104`/`201` nodal `U`/`RF`/`NT`, `1`+`11`/`21`/`22` element `S`/`E`/`PE` with auto-derived `S_VonMises`) and CalculiX `.frd` results (`2C` nodes, `3C` elements `1..12`, `100C` multi-step nodal fields + auto-derived `STRESS_VonMises`).
  - Registered `*.fil` and `*.frd` in `package.json` (`customEditors`, `convertToVtu`), `FemViewerProvider` (Zero-Python first + Compare picker), and `proprietaryHandler.ts`.
- **Smart 3-Tier `.odb` Fallback Chain (`src/parsers/proprietaryHandler.ts`, `src/editors/femViewerProvider.ts`, `src/backend/pythonBridge.ts`, `python/fem_workbench_core/readers/odb_reader.py`)**:
  - **Tier 1 (Local Abaqus)**: Automatically uses local `abaqus python` (`femWorkbench.abaqusPath` / PATH).
  - **Tier 2 (Remote SSH Abaqus Bridge)**: New `femWorkbench.abaqusSshHost` & `femWorkbench.abaqusSshCommand` settings stream `.odb` securely over `ssh`/`scp` (`BatchMode=yes`, `shlex.quote`, guaranteed remote `rm -rf` cleanup) to extract results on a remote Abaqus server when local Abaqus is absent.
  - **Tier 3 (Automatic Zero-Python Companion Fallback)**: When neither local nor Remote SSH Abaqus is available, automatically detects and loads companion open results in priority order (`.fil` -> `.frd` -> `.vtu` -> `.pvd` -> `.rmed` -> `.xdmf` -> `.inp`) directly in Zero-Python mode!

## [0.2.3] - 2026-12-29

### Added (100% Multi-Format FEM & CFD Element Coverage — Polyhedra, Gaskets, Order-4/5)
- **Shared `VTK_POLYHEDRON (42)` Outer-Skin Engine (`src/parsers/vtkParser.ts`, `python/fem_workbench_core/surface.py`, `groups.py`, `readers/vtk_reader.py`)**: Added full XML `.vtu` `faces`/`faceoffsets` parsing and arbitrary `n`-gon polyhedral outer-skin deduplication + wireframe edge extraction (supporting OpenFOAM/CFD polyhedral meshes in both Zero-Python TS and Python).
- **MED/RMED Variable-Topology `POG` (Polygon) & `POE` (Polyhedron) (`src/parsers/medParser.ts`, `python/fem_workbench_core/readers/med_reader.py`)**: Added HDF5 `IND`/`INF`/`NOD` decoding for `POG -> VTK_POLYGON (7)` and `POE -> VTK_POLYHEDRON (42)`, completing 100% of `med.h` geometric types.
- **XDMF `Polygon` (`3`) & `Polyhedron` (`16`) (`src/parsers/xdmfParser.ts`, `python/fem_workbench_core/readers/xdmf_reader.py`)**: Added uniform and `Mixed` stream support for arbitrary polygons and polyhedra in both TS and Python.
- **Abaqus Specialized Families & Non-Canonical Pyramid Apex Fix (`src/parsers/inpCdbParser.ts`, `python/fem_workbench_core/readers/inp_reader.py`, `odb_reader.py`)**: Added Gasket (`GK3D6/8/12M/18`, `GKPS4/6`, `GKPE4/6`, `GKAX4/6`, `GK3D2/4L/6L`), Convection/Diffusion (`DCC3D8`, `DCC2D4`, `DCCAX4`, `DCC1D2`), Axisymmetric Membranes (`MAX1/2`, `MGAX1/2`, `SFMAX1/2`, `SFMGAX1/2`), SPH (`PC3D`), Cylindrical Continuum (`CCL9/12/18/24`), plus face-aware apex ordering for non-canonical collapsed hex/wedge-to-pyramid cells.
- **Gmsh Order-4/5 & ANSYS `FLUID`/`INFIN` (`src/parsers/mshParser.ts`, `python/fem_workbench_core/readers/msh_reader.py`, `gmsh_runner.py`, `cdb_reader.py`)**: Added Gmsh types `22, 23, 24, 25, 27, 28, 30, 31, 37, 38, 90, 91, 93` (up to 125-node 4th-order hex & 56-node 5th-order tet) and ANSYS `FLUID116/141`, `INFIN47/110`, `SURF152`.

## [0.2.2] - 2026-12-29

### Fixed & Improved (Kaizen Deep Hardening — Zero-Copy XDMF, Large-File Guard, Collapsed Abaqus Cells)
- **Zero-Copy Typed-Array XDMF Streaming (`src/parsers/xdmfParser.ts`)**: Replaced boxed JS `number[]` and per-cell `number[][]` allocations with direct `Float32Array` / `Int32Array` typed-array pipelines and flat connectivity construction, eliminating V8 heap bloat on large FEniCSx XDMF+HDF5 meshes.
- **Large-File Memory Safety Guard for Zero-Python Extended Formats (`src/editors/femViewerProvider.ts`)**: Fixed early-return bypass so `.med`/`.rmed`/`.msh`/`.inp`/`.cdb`/`.xdmf` files exceeding `maxDirectFileSizeMB` (`64 MB`) cleanly offload to the Python backend when `backendMode === 'auto'` (with graceful fallback to Zero-Python when Python is unavailable and an explicit `512 MB` WASM/in-memory OOM safety guard).
- **Abaqus User Elements (`*USER ELEMENT`, `TYPE =U1`..`U*`, `UEL`), Multi-Line Keyword Continuations, Fortran `D` Exponents, and Collapsed Elements (`src/parsers/inpCdbParser.ts`, `python/fem_workbench_core/readers/inp_reader.py`, `odb_reader.py`)**:
  - Added full `*USER ELEMENT` declaration parsing (`NODES`, `TYPE`, `COORDINATES`) and automatic data-line node-count inference for undeclared `U*`/`UEL` user elements (including `.odb` connectivity-length fallback).
  - Added Abaqus multi-line keyword continuation joining (e.g., `*ELEMENT,\n TYPE = CPE8R`), Fortran `D`/`d` scientific notation parsing (`1.0D+00`), and `normalizeCollapsedAbaqusCell` / `_normalize_collapsed_abaqus_cell` deduplication for collapsed linear `C3D8`/`C3D6`/`S4` and quarter-point crack-tip `CPE8R`/`S8R` elements; switched `inp_reader.py` `*ELEMENT` drain from `if` to `while`.

## [0.2.1] - 2026-12-29

### Fixed & Added (Complete Multi-Format FEM Element Coverage Parity — Field REX)
- **Abaqus `.inp` & `.odb` Full Element-Family Resolver (`src/parsers/inpCdbParser.ts`, `python/fem_workbench_core/readers/inp_reader.py`, `python/fem_workbench_core/readers/odb_reader.py`)**:
  - Replaced the narrow ~25-element hardcoded map with a unified `resolveAbaqusElementType()` / `resolve_abq_vtype()` resolver covering 0D (`MASS`, `ROTARYI`, `SPRING1`, `DASHPOT1`, `HEATCAP`, `AC1D1`, `JOINTC`), 1D (`B21/22/23/31/32/33`, `PIPE21/22/31/32`, `T2D2/3`, `T3D2/3`, `DC1D2/3`, `SAX1/2`, `SAXA1/2`, `ELBOW31/32`, `CONN2D2/3D2`, `SPRINGA/2`, `DASHPOTA/2`, `GAPUNI`, `FRAME2D/3D`, `RB2D2`, `R2D2`, `RAX2`), 2D (`S3/4/6/8/9`, `STRI3/65`, `CPS/CPE/CPEG/CAX/CGAX/DC2D/DCAX/AC2D/COH2D/COHAX/CINPE/CINPS/CINAX/M3D/R3D/SFM3D/DS/F3D/Q2D` with all reduced/hybrid/thermal/modified/incompatible/pore-pressure suffixes), and 3D (`C3D/DC3D/AC3D/Q3D/EMC3D/CIN3D/COH3D/SC` x `4/5/6/8/10/13/15/20/27`), plus `C3D13`, `C3D27`, and `S9R5` face extraction.
- **VTK Core Higher-Order Cells & Triangle Strips (`src/parsers/vtkParser.ts`, `src/parsers/qualityTs.ts`, `python/fem_workbench_core/surface.py`)**:
  - Added `VTK_TRIANGLE_STRIP (6)` triangulation, `VTK_BIQUADRATIC_QUAD (28)`, `VTK_TRIQUADRATIC_HEXAHEDRON (29)`, `VTK_QUADRATIC_LINEAR_QUAD (30)`, `VTK_QUADRATIC_LINEAR_WEDGE (31)`, `VTK_BIQUADRATIC_QUADRATIC_WEDGE (32)`, `VTK_BIQUADRATIC_QUADRATIC_HEXAHEDRON (33)`, `VTK_BIQUADRATIC_TRIANGLE (34)`, `VTK_CUBIC_LINE (35)`, and `VTK_HIGHER_ORDER_* (60..67)` across both TS and Python surface/wireframe/quality pipelines.
- **ANSYS `.cdb`, MED/RMED, Gmsh `.msh`, and XDMF Parity (`src/parsers/medParser.ts`, `mshParser.ts`, `xdmfParser.ts`, `python/fem_workbench_core/readers/*.py`, `gmsh_runner.py`)**:
  - **ANSYS `.cdb`**: Added `MASS21`, 1D beam/link/pipe/spring routines (`3, 4, 8, 10, 14, 44, 180, 188, 189, 288, 289`), 2D shell/plane/contact routines, and `1/3/9/13/15/18/27`-node cells.
  - **MED/RMED**: Added `SE4` (cubic edge -> `35`), `TR7` (7-node tri -> `34`), `P18` (18-node wedge -> `32`), and exact `QU9 -> 28`, `H27 -> 29` mapping.
  - **Gmsh `.msh`**: Added cubic/higher-order types `20, 21, 26, 29, 36, 92` and updated `vtkDim` / `surfaceFacePhys` corner extraction.
  - **XDMF**: Added `Hexahedron_24`, `Hexahedron_27`, `Wedge_15`, `Wedge_18`, `Pyramid_13`, official short aliases (`tri_6`, `quad_8`, `quad_9`, `tet_10`, `hex_20`, `hex_24`, `hex_27`), and mixed codes `35, 39, 40, 41, 49, 50`.
- **Element-Matrix Regression Suite (`test/vtkParser.test.ts`, `python/tests/test_element_coverage.py`)**: Locked full TS + Python parity tests across all 6 formats.

## [0.2.0] - 2026-12-27

### Added (Zero-Python First-Priority File Reading Architecture)
- **Zero-Python First for Pre-Existing Meshes & Results (`src/editors/femViewerProvider.ts`, `src/parsers/medParser.ts`, `src/parsers/medHdf5.ts`, `src/parsers/mshParser.ts`, `src/parsers/inpCdbParser.ts`, `src/parsers/xdmfParser.ts`, `src/parsers/proprietaryHandler.ts`, `src/parsers/qualityTs.ts`)**:
  - **`.med` & `.rmed` (Code_Aster / Salome-Meca)**: Parsed **without Python** first via lazy WebAssembly `libhdf5` (`h5wasm` in `dist/medHdf5.js`, keeping `dist/extension.js` at `172 KB`), with full vertex compaction (`compactSurfaceMesh`, shrinking 66k-node `PIPE_V2` payloads `4.58x` down to `12,826` boundary pts / `~1.9 MB`), binary `elgaClouds` (`pointsBuffer` / `valuesBuffer` in `src/parsers/fwbCodec.ts`), `ELNO -> NOEU`, `FAS`/`GRO` logical groups, coincident 3D/2D partner inheritance, and 4/6/9-component `SIGM -> *_VMIS` Von Mises (`caeHelpers.ts` fixed for 4-component 2D tensors).
  - **`.msh` (Gmsh v2/v4 ASCII & binary, including binary v4.1 `$Entities` in both TS & Python)**, **`.inp` (Abaqus assemblies/sets/surfaces/`*BOUNDARY`/`*CLOAD`)**, **`.cdb` (ANSYS NBLOCK/EBLOCK/CMBLOCK/D/F)**, and **`.xdmf`/`.xmf` (FEniCSx + HDF5, with strict unknown-topology error reporting)**: All read **Zero-Python first** directly in TypeScript / WASM (`Quality_SICN` & `Quality_AspectRatio` via `qualityTs.ts`), with numeric physical-group sorting and explicit warnings on dangling node references or unsupported Gmsh element types. *(Note: huge >100 MB ASCII `.inp`/`.cdb`/`.msh` or multi-million-node XDMF decks can switch `femWorkbench.backendMode` to `python-preferred` if desired; zero-copy XDMF typed-array streaming and large-file size guards are tracked for a follow-up release.)*
  - **`.odb` / `.rst` / `.rth` (Abaqus/ANSYS proprietary binaries)**: Companion open-file discovery & vendor availability checks run cleanly in Node TypeScript (`proprietaryHandler.ts`) without requiring Python.
  - **Python strictly scoped to Compute & Scripts**: Python is now reserved for CAD/script mesh generation (`.geo`, `.step`, `.stp`, `.brep`, `.iges`, `.igs`, Gmsh `.py`), FEniCSx/Code_Aster solver execution, `.bp`/`.npz`, volumetric solid slicing, and explicit `python-preferred` mode.
- **Tests (`test/vtkParser.test.ts`, `test/suite/extensionHost.test.js`, `test/suite/liveVsCodeSuite.js`)**: Added full unit, Extension Host, and live Electron VS Code `typescript-only` CDP regression tests on both synthetic and real 66,265-node `PIPE_V2` `.rmed` datasets.

## [0.1.12] - 2026-12-27

### Fixed & Verified (21/21 Commands + All Interactive Controls Live VS Code Sweep)
- **Gmsh CAD Pick & Probe Polygon Index Offset (`src/webview/index.ts`, `src/webview/caeHelpers.ts`)**: Added `mapPolyDataCellToPolyIndex()` subtracting `getNumberOfVerts() + getNumberOfLines()` from `vtkCellPicker.getCellId()` on meshes with 1D CAD curve lines (`polyOffset`) plus a `vtkPointPicker`-to-surface-cell fallback so 3D canvas `Pick CAD Surface Tag` resolves exact surface tags cleanly.
- **Keep Gmsh 3D Studio Visible When Inserting Snippets (`src/editors/femViewerProvider.ts`)**: Switched `performInsertGmshSnippet` default fallback column from `vscode.ViewColumn.One` to `vscode.ViewColumn.Beside` so inserting `+ Phys Surf`, `+ Vol`, or `+ MeshSize` never covers the active 3D Viewer.
- **Race-Free Edits & Auto-Remesh Guard (`src/editors/exportFormEditor.ts`, `src/editors/femViewerProvider.ts`)**: Serialized concurrent `WorkspaceEdit` updates (`editChain` in `.export` Form, `snippetEditChain` + watcher suppression before remesh/export in `FemViewerProvider`) so rapid parameter edits, multi-button CAD snippet clicks, and `Export` under `Auto-Remesh on Save` never fail or cancel in-flight exports.
- **Non-Blocking `convertToVtu` Completion Toast (`src/extension.ts`)**: Moved `"Open in FEM Viewer"` action toast outside `withProgress()` so conversion progress completes immediately when the `.converted.vtu` file is ready.
- **IGES Detection & Compare Picker Completeness (`src/webview/caeHelpers.ts`, `src/editors/femViewerProvider.ts`)**: Unified `isGmshDatasetHeader()` (adding `iges`/`igs`) and added `pvtu`, `step`, `stp`, `brep`, `iges`, `igs` to Split Compare's Open dialog filters.
- **Full 21-Command + UI Coverage (`test/suite/liveVsCodeSuite.js`, `test/vtkParser.test.ts`)**: Expanded live VS Code verification to exercise all 21 commands (`generateStudy`, `convertToVtu`, `openMessConvergence`, `extractCodeAsterCatalog`, `createProjectManifest`, `environmentHub`, `setOperatingMode`, `selectPythonEnvironment`, `openAdiosDirectory`, `setupLocalPython`, etc.), `btn-shot-1x`/`report`/`alpha`, `btn-save-view`/`load-view`, `btn-export-csv`/`table-csv`, `btn-compare`, `sidebar-resizer`, `.npz`/`.odb`, and all Gmsh Studio controls.

## [0.1.11] - 2026-12-26

### Fixed (Post-v0.1.10 Live Marketplace Installation Kaizen Audit / REX)
- **Numeric Semver Extension Selection & Strict Version-Parity Verification (`vsCodeLauncherHelper.mjs`, `liveVsCodeAllButtons.mjs`, `liveVsCodeSuite.js`, `kaizen_continuous_check.mjs`)**: Fixed `findInstalledExtensionDir()` sorting `~/.vscode/extensions/dautuan88.fem-workbench-*` directories lexicographically (which caused `'0.1.9'` to outrank `'0.1.10'` once two-digit patch versions arrived!), added `FEM_EXPECTED_VERSION` exact-directory lookup + runtime `ext.packageJSON.version` parity assertion inside `liveVsCodeSuite.js`, and added `femWorkbench.refreshExplorer` execution to the live REX suite.

## [0.1.10] - 2026-12-26

### Fixed & Added (Post-v0.1.9 Continuous Kaizen Sweep)
- **Strict Gmsh Python Detection & Volume-Only VTU CellData Guard (`converters.py`)**: Tightened `.py` script routing in `load_fem_dataset()` using explicit `import gmsh` / `from gmsh` regex while excluding `dolfinx`/`fenics` scripts (preventing FEniCSx `dolfinx.io.gmshio` scripts from executing as Gmsh models), and prevented surface-indexed `CellData` from leaking into volumetric VTU exports when `num_surface_cells == num_volume_cells`.
- **Complete IGES/STEP/BREP Discovery & 1-Click CAD Studio Launch (`femProjectExplorer.ts`)**: Added `.iges` / `.igs` discovery to `FEM Project Explorer` and routed CAD geometry clicks (`.step`, `.stp`, `.brep`, `.iges`, `.igs`) directly into Gmsh 3D Studio.
- **Autonomous Continuous Kaizen Script (`scripts/kaizen_continuous_check.mjs`, `npm run test:kaizen`, `npm run test:kaizen:loop`)**: Added reusable cross-platform CLI runner (`KAIZEN_RELEASE_LAW.md` §5) that polls Marketplace validated version, syncs local VS Code install, runs static/Chrome/matrix/benchmark/live-VS-Code suites on the Marketplace package (`FEM_USE_INSTALLED=1`), and supports continuous cyclic verification (`--loop`).

## [0.1.9] - 2026-12-26

### Fixed (Post-v0.1.8 Full-Pipeline Live VS Code Kaizen Sweep / REX)
- **Full Volumetric & 1D Topology Preservation in `convert_to_vtu` / Gmsh `.vtu` Export (`converters.py`)**:
  - Updated `_timestep_to_vtu_xml()` to serialize `volume_points`, `volume_connectivity`, `volume_offsets`, `volume_cell_types`, and `raw_volume_cell_fields` whenever volumetric cells exist (fixing loss of 3D elements when converting `.inp`, `.cdb`, `.rmed`, `.msh`, or exporting 3D/Order-2 Gmsh meshes to `.vtu`), plus `VTK_LINE` fallback for 1D mesh exports.
  - Enabled `load_fem_dataset()` / `convert_to_vtu()` on Python Gmsh scripts (`import gmsh`).
- **2x Resolution & Legend Card on Transparent PNG Report (`index.ts`)**: Aligned `exportScreenshotPng('transparent')` with the `"Report 2x (Transparent BG)"` button to emit `2x` resolution (`_transparent_2x.png`) with true alpha=0 background + legend card.
- **Safe Backdrop Lookup & Shared Helper (`index.ts`)**: Guarded invalid/unknown `bgMode` values via `applyBackgroundMode()` so unsupported selector/bookmark values fall back cleanly to `slate` instead of throwing `TypeError`.
- **CAD `.step`/`.stp`/`.brep`/`.iges`/`.igs` Routing (`extension.ts`, `package.json`)**: Added CAD extensions to `femWorkbench.openInViewer` dialog filters & programmatic Gmsh 3D Studio routing and `openInGmshStudio` context/editor-title menus.

## [0.1.8] - 2026-12-26

### Fixed (Post-v0.1.7 Continuous Live Kaizen Sweep / REX)
- **Gmsh Studio Auto-Save Sync on CAD Snippet Insert, Remesh & Export (`femViewerProvider.ts`)**: Shared `ensureSavedOnDisk()` now saves any dirty open `.geo`/`.py` text document immediately after `insertGmshSnippet` (`+ Phys Surf`, `+ Vol`, `+ MeshSize`) and safely before `handleGmshRemesh` / `handleGmshExport` (with self-save watcher suppression via `suppressSaveReloadUntil` so disk writes never cancel active remesh/export operations or clobber user meshing options).
- **Screenshot Save Dialog Sanitization (`femViewerProvider.ts`)**: Unified filename sanitization across `handleSaveScreenshot` and `handleSaveCsvExport` via shared `sanitizeDialogFileName()`.
- **Balanced Split-Compare Viewport Layout (`styles.css`)**: Replaced fixed `width: 44%; flex-shrink: 0` on `.fw-compare-pane` with balanced flex sizing (`flex: 1 1 0` vs `.fw-viewport-stage` `flex: 1.15 1 0`) so side-by-side Compare preserves primary 3D canvas width on split-editor windows.
- **Code_Aster `.comm` Keyword Hover (`commLanguageSupport.ts`)**: Extended `provideHover` with enclosing-call resolution (`findEnclosingCommCall`) so hovering parameter keywords (e.g., `UNITE_GMSH`, `FORMAT`, `UNITE`) inside commands displays documentation and signatures cleanly.

## [0.1.7] - 2026-12-26

### Fixed (Post-v0.1.6 Live VS Code UX Audit / REX)
- **Gmsh Studio Interactive Options & 3D Recombine Quad/Hex (`gmsh_runner.py`)**:
  - Reset and clear stale script meshes (`gmsh.model.mesh.clear()`) whenever interactive options (`Mesh Size`, `2D/3D Algo`, `Smooth`, `Curvature`, `Recombine`, `1D/2D/3D`) change on `.py`/`.geo` files so `sizeFactor` and dimension toggles take effect reliably instead of being ignored.
  - Added automatic conformal all-hexahedra fallback (`Mesh.SubdivisionAlgorithm = 2` with diagnostic warning) when `Recombine Quad/Hex` (`mesh_dim=3`) encounters unstructured curved faces that fail Delaunay boundary recovery (`PLC Error`).
- **Webview CSV Export in VS Code Sandbox (`index.ts`, `femViewerProvider.ts`, `fem.ts`)**: Routed `#btn-export-csv` (Plot Over Line/Time) and `#btn-table-csv` (Top-25 Extreme Table) through native `saveCsvExport` -> `vscode.window.showSaveDialog` instead of browser `<a download>` `blob:` links silently blocked in VS Code's sandboxed iframe.
- **Expanded Live VS Code Kaizen Suite (`liveVsCodeSuite.js`)**: Locked automated live VS Code verification for `Volume Cross-Section (Python)`, `Yield Cap`, `Custom Range + Fit`, `Timebar Play/Bounce/Global Range`, `Gmsh 1D/2D/Recombine+3D/SizeFactor/Gamma/AR/Isolate Bad`, and `RMED Group Filter/Clear/Isolate Node Cells`.

## [0.1.6] - 2026-12-26

### Hardened (Non-Latest OS, Python Floor, VDI WebGL, UTF-8 & 150s Watchdog Reliability)
- **Windows UTF-8 & Non-Latest Python Floor (`src/backend/pythonBridge.ts`, `fem_workbench_core`)**: Set `PYTHONUTF8=1` and `PYTHONIOENCODING=utf-8` on all spawned Python CLI/worker subprocesses; enforce `Python >= 3.10` during interpreter discovery (`resolvePythonPath`) and backend entrypoints (`check_python_version_floor` in `__init__.py`, `cli.py`, `worker.py`, plus `pythonVersionOk`/`minPythonVersion` in `probe_environment()`).
- **VDI / Software GPU WebGL Context Guard & Diagnostics (`src/webview/index.ts`, `caeHelpers.ts`)**: Added non-crashing WebGL2/WebGL capability probing in `initVtk()` plus actionable `getDiagnosticGuide()` cards for WebGL/VDI context failures (`--use-angle=swiftshader`, `--ignore-gpu-blocklist`), Python `< 3.10`, and missing Linux `libglu1-mesa`/`libxrender1` runtime libraries.
- **Expanded Compatibility CI Matrix & `<= 150s` Kaizen Watchdog Law (`.github/workflows/ci.yml`, `KAIZEN_RELEASE_LAW.md`, `PROJECT_RULES.md`)**: Added `ubuntu-22.04` LTS with Python `3.10`, Node `20`, and the declared VS Code `1.96.0` minimum Extension Host floor alongside `ubuntu-latest`, `macos-latest`, and `windows-latest`, bounded jobs with `timeout-minutes: 15`, and codified the `<= 150s` heartbeat monitoring rule.

## [0.1.5] - 2026-12-26

### Fixed (Live VS Code Axis Rotation & Cross-Format Group Multi-Selection)
- **ViewCube Axis Presets (`+X`, `-X`, `+Y`, `-Y`, `+Z`, `-Z`, `Iso [6]`, `Axes`, `Exit Focus [H]`)**: Decoupled HUD controls from the `#viewport` WebGL interactor container (`.fw-viewport-stage`) so `vtkRenderWindowInteractor`'s `setPointerCapture` no longer hijacks mouse clicks on ViewCube buttons; upgraded `setCameraPreset()` with visible-prop bounds, `orthogonalizeViewUp()`, automatic camera framing/clipping, orientation triad sync, and real-mouse CDP click tests in Chrome E2E.
- **Multi-Select Element + 1D Line + Node Groups Across All Formats (`.vtu`, `.vtp`, `.vtk`, `.pvtu`, `.pvd`, `.xdmf`, `.bp`, `.inp`, `.odb`, `.med`/`.rmed`)**:
  - Added unified discrete tag/mask & topological group extraction (`groups.py`, Pure-TS `vtkParser.ts`) covering `CellData` tags (`CellEntityIds`, `gmsh:physical`, `MaterialId`, `ELSET_*`, 1D Line/Edge tags), `PointData` node sets (`NSET_*`, `NodeMarkers`, integer tags), multi-rank `.pvtu` & `<Piece>` merging (`PART`), PVD propagation, and fallback `Feature_Edges` / `Feature_Nodes` + vertex-compaction index remapping.
  - Added Abaqus `.inp` `*SURFACE, TYPE=ELEMENT` & `TYPE=NODE` parsing with local face (`S1`..`S6` / `SPOS`) polygon resolution (`inp_reader.py`), pure 0D `POI1` node-group classification (`surface.py`), and an official `abaqus python` (`odbAccess`) reader bridge (`odb_reader.py` + `femWorkbench.abaqusPath`) with sibling `.inp`/`.vtu` companion discovery (`proprietary_diag.py`).
  - Hardened Webview multi-selection when Volume Slice is active and added fallback node-cloud + status feedback for pure interior 3D element groups.

## [0.1.4] - 2026-12-26

### Fixed (Live VS Code UX & Rendering Audit)
- **ParaView-Grade Scalar Field ("champs") & True Rainbow Rendering**: Replaced `@kitware/vtk.js`'s magenta-wrapping `"Blue to Red Rainbow"` preset with calibrated ParaView `Blue → Cyan → Green → Yellow → Red` stops (`getCustomColormapPreset`), added smooth `"Turbo"`, enabled `setInterpolateScalarsBeforeMapping(true)` across primary and compare WebGL mappers, balanced ParaView surface lighting (`ambient=0.24`, `diffuse=0.76`), and isolated `Diff (B−A)` lookup ranges via a dedicated `compareLut`.
- **Multi-Select Logical Element, 1D Crack-Front & Node Groups (`ELEME`, `NOEUD`, `ELSET`, `NSET`, `PART`, `CMBLOCK`, `Gmsh Physical`)**: Decomposed combinatorial MED `FAS` families into unique logical groups across `.med`/`.rmed` (`med_reader.py`), enriched overlapping sets across Abaqus `.inp`, ANSYS `.cdb`, and Gmsh `.msh`/`.py`/`.geo`, enabled simultaneous multi-selection of Element + Line + Node groups alongside `"All (Show Full Mesh)"` with 3D node/line highlight overlays and optional `"Isolate Node Cells"`, kept the active stress/displacement field and Scalar Threshold filter (`#chk-thresh`) independent, and prevented clicking group chips from covering the 3D Viewer tab (`revealGroupInSource` opens only when visibly split or `Alt+Click`).
- **Interactive Canvas Picking, Point Over Time, Slice Gizmo & Mesh Quality Controls**: Fixed exact WebGL canvas backing-scale hit coordinates (`canvas.width / rect.width`) with automatic `cellPicker` nearest-vertex fallback and crosshair cursor for **Probe**, **Measure**, **Plot Over Line (Picked A→B)**, **Point Over Time** (now supporting direct mesh clicks and automatic lazy PVD multi-timestep prefetching), replaced the distracting 10×10 cyan slice checkerboard with a minimal `1×1` bounding frame (`Slice/Clip Active` neutral badge), and made `"Isolate Bad SICN"` actionable on healthy meshes via `"Isolate Worst 15%"`.

## [0.1.3] - 2026-12-26

### Added
- **Interactive VS Code English Walkthrough & Guide**: Contributed **Get Started with FEM Workbench** (`contributes.walkthroughs` + command `femWorkbench.openWalkthrough`) with 5 illustrated step-by-step modules and one-click sample launchers (`examples/cantilever_beam.vtu`, `gmsh_pipe_flange.py`, `code_aster_demo.export`, `abaqus_bracket.inp`) working even in workspace-less windows.
- **Visual Documentation & Video Demo**: Captured clean real Electron VS Code screenshots (`media/screenshots/*.png`, including `.export` + `.comm` split workflow), animated inline Marketplace walkthrough GIF (`media/demo.gif`), and Full HD H.264 demo video (`media/demo.mp4` linked via poster card).
- **Kaizen PDCA Pre-Release & Live VS Code Verification Law**: Added `.agents/rules/KAIZEN_RELEASE_LAW.md`, `AGENTS.md`, `.agents/skills/kaizen-release-gate/SKILL.md`, and cross-platform live Electron CDP harness (`npm run test:live-vscode` via `test/liveVsCodeAllButtons.mjs` + `test/suite/liveVsCodeSuite.js`) enforcing 10 QA gates, REX-to-Regression test locking, dual independent audits, 3-OS CI, and post-publish Marketplace reinstall smoke checks.

## [0.1.2] - 2026-12-26

### Fixed (Post-v0.1.1 Live VS Code Verification)
- **FEniCSx MPI Conda/Venv Sibling Launcher (`resolveMpiExecutable`)**: Resolved `mpirun` / `mpiexec` (`.exe` / `.bat` on Windows) directly inside the selected Python environment directory before falling back to `PATH`, enabling `Run FEniCSx Simulation (MPI)` inside VS Code desktop sessions without manual Conda shell activation.
- **Code_Aster `.comm` IntelliSense & Test Harness macOS 1.151+ Parity**: Added `PRE_GMSH` completion/signature entry to `CORE_COMM_COMMANDS`, and updated macOS VS Code executable lookup to support both `MacOS/Code` (VS Code `>= 1.151`) and `MacOS/Electron`.

## [0.1.1] - 2026-12-26

### Fixed (Post-Release Field Verification / REX)
- **Code_Aster MED/RMED 2D/3D Boundary Skin Deduplication**: Eliminated duplicate polygon extraction when explicit 2D boundary elements (`TR6`, `QU8`, `TR3`, `QU4`) coexist with 3D volume cells (`H20`, `P15`, `TE4`) across Python `surface.py` and Pure-TS `vtkParser.ts`, dropping non-manifold skin artifacts to zero while inheriting 3D `ELGA`/`ELNO` fields onto coincident 2D boundary faces (`med_reader.py`) without `NaN` gaps.
- **Physical Default Component & Field Selection**: Compound criteria fields whose primary component is Von Mises (`SIEQ_NOEU` `[VMIS, ...]`) now default to `'0'` (`VMIS`) instead of vector magnitude across mixed components (`chooseDefaultComponent`), and physical fields are prioritized ahead of internal metadata (`vtkOriginalPointIds`, `MED_ElementFamily`).
- **Abaqus `*INCLUDE` & 14.5x Faster Mesh Quality**: Expanded recursive relative `*INCLUDE, INPUT=...` decks with branch-scoped cycle detection (`inp_reader.py`) and fully vectorized NumPy element quality calculation (`quality.py`), cutting 172k-node Abaqus deck load time from `14.98s` to `~1.0s`.
- **Code_Aster Study Generator & `commValidator`**: Switched Code_Aster templates and `examples/code_aster_demo.*` to Gmsh Legacy `.msh` v2.2 + `PRE_GMSH` with `<= 8`-character group names (`FACE_L`, `FACE_R`), auto-meshing both `.msh` and `.med` in `CodeAsterRunner`, and updating `validateCommText` for `PRE_GMSH(UNITE_GMSH, UNITE_MAILLAGE)` and LHS `MODELE = AFFE_MODELE(...)`.
- **Webview Split-Pane UX & PVTU Cell/Point Sync**: Fixed topbar stats wrapping/overlap and colorbar/ViewCube clearance at `800x450`, hid empty quality metrics on non-quality datasets, prioritized clickable `ELEME:` filter chips ahead of node badges, fixed `.pvtu` Point/Cell same-name array merging, and surfaced missing sub-file names in `.pvd` errors.

## [0.1.0] - 2026-12-26

### Added
- **Interactive 3D FEM Viewer (`vtk.js` WebGL)** via VS Code Custom Readonly Editor for `.vtu`, `.vtp`, `.vtk`, `.pvd`, `.med`, `.rmed`, `.xdmf`, `.xmf`, and optional `.npz` + `.bp` command support.
- **Zero-Python Mode (Pure TypeScript)**: native parsing and boundary surface extraction for `.vtu`, `.vtp`, legacy ASCII `.vtk`, and `.pvd` collections, including `vtkZLibDataCompressor` appended/inline binary streams and derived Von Mises stress computation.
- **Python FEM Backend (`fem-workbench-core`)**: independent MIT-licensed Python package reusable in external workflows (e.g. MegaPipe FastAPI/Streamlit pipelines) supporting `.med`/`.rmed` (`NOEU`, `ELNO`, `ELGA`), `.xdmf`+`.h5` temporal grids, `.pvd`, `.npz` smart inspection, and `.bp` ADIOS2 probing.
- **Aligned Binary Wire Codec (`FWB1`) & Chunked Streaming**: Remote-SSH safe binary buffer streaming over `webview.postMessage` without JSON float array bloat or local path assumptions.
- **Gmsh Desktop Studio**: Pure-Python `.msh` (v2.2/v4.1 ASCII & binary) reader + live Python `gmsh` engine for `.geo` / Python `gmsh` scripts (`1D`/`2D`/`3D` meshing, Refine, Recombine, Order 1/2, Size Factor, 2D/3D algorithms, CAD Curves & CAD Points overlays, `Quality_SICN` & `Quality_AspectRatio` metrics, Physical Group isolation, and direct `.med`/`.vtu`/`.msh`/`.inp`/`.stl` export).
- **Abaqus & ANSYS Visualization**: Pure-Python Abaqus `.inp` (parts/instances/assemblies, NSET/ELSET, quality) & ANSYS `.cdb` (`NBLOCK`/`EBLOCK`/`CMBLOCK`/`ET`) readers, plus transparent diagnostic handling for proprietary `.odb` and `.rst`/`.rth` binaries.
- **Anti-Hallucination QA Gate**: Added `.agents/skills/fem-qa-verification/SKILL.md`, `scripts/verify_capability_matrix.py`, headless Chrome WebGL E2E suite (`test/e2e/verifyWebviewChrome.mjs`), VS Code Extension Host integration suite (`test/runExtensionHostTests.mjs`), and large-mesh benchmark (`scripts/benchmark_large_mesh.py`).
- **Post-processing Controls**: ParaView-style Pipeline Browser (`Outline`, `WarpByVector`, `Modal ~sin(ωt)` Harmonic Animation, `Threshold`, `Clip`, `Surface Cut`, **Solid Volumetric Marching-Tetrahedra Slice**, **3D Vector Glyphs**, **Element Shrink**, **Free Boundary Edges / Watertight Check**, safe **Calculator**, **Plot Over Line** & **Point Over Time** SVG charts + CSV export, **SpreadSheet Top-25 Table**, **Split Compare (A/B + Diff B−A)**, **Orbit LOD** for large meshes, PNG report capture), MED family/group chips, **ELNO → Node** extrapolation + **ELGA Gauss Point Cloud**, Abaqus/ANSYS **BC/Load 3D markers**, and Multi-Timestep animation playback.
- **Solver Integration**: FEniCSx environment inspection (Conda/venv/system, read-only), single & MPI simulation tasks with auto-open results; Code_Aster graphical **`.export` Form Editor**, **`.comm` 27-command IntelliSense / SignatureHelp / live Python `code_aster.Cata` Extractor / `INCLUDE`+`POURSUITE` validator**, **Live `.mess` Newton Convergence Monitor**, `.mess` diagnostics in Problems panel, and interactive **Study Generator** (Code_Aster + FEniCSx); **FEM Project Explorer** sidebar + `fem-workbench.json` manifest.
- **Wire Codec & CI/CD**: Aligned binary `FWB1` + automatic zlib-compressed `FWBZ` streaming, GitHub Actions CI (`check-types`, `test:ts`, `pytest`, Ubuntu Chrome WebGL E2E, capability matrix, large-mesh smoke benchmark, VSIX hygiene check) + Marketplace Trusted Publishing (`vsce publish --oidc`).
