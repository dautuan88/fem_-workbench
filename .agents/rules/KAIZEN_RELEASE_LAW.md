---
trigger: always_on
---

# Kaizen PDCA Pre-Release & Continuous Improvement Law

Every release (`patch`, `minor`, or `major`) of **FEM Workbench** MUST follow the structured **Kaizen / PDCA Loop** to eliminate regressions and guarantee zero-defect user experience inside real VS Code across Windows, macOS, and Linux.

---

## 1. Plan — First-Principles Design & Boundary Audit
- Read affected files before modifying code.
- Explicitly design for all OS & runtime compatibility matrices (`win32`, `darwin`, `linux` including non-`-latest` LTS distros such as `ubuntu-22.04`, Python `>= 3.10` floor, VS Code `>= 1.96.0` API floor, non-UTF-8 Windows locale via `PYTHONUTF8=1`, and headless/VDI hosts without WebGL), unactivated Conda/venv paths, Workspace vs Workspace-less sessions, Remote SSH (`.fwb` binary buffers), and **Visualizer-Only** corporate machines without admin rights or solvers.

## 2. Do — Clean-Room MIT & Minimal-Friction Implementation
- Maintain clean-room MIT boundaries (never copy GPL code).
- Keep pure logic in `vscode`-free testable modules and execute subprocesses with argument arrays (`execFile` / `ShellExecution(cmd, args)`).

## 3. Check — The 11-Gate Verification Standard (After Final Edit)
Every release candidate MUST pass ALL 11 checks with exit code `0` and zero skipped assertions after the **final code or asset edit**:

1. `npm run check-types` (Extension Host + Webview strict TypeScript)
2. `npm run build` (Production esbuild bundle)
3. `npm run test:ts` (Pure-TS parsers, filters, solver helpers, scaling)
4. `npm run test:py` (`pytest` backend suite across VTU/PVTU/PVD/MED/RMED/INP/CDB/Gmsh/XDMF/NPZ)
5. `npm run test:e2e` (Headless Chrome WebGL pixel & layout verification)
6. `npm run test:vscode` (VS Code Extension Host commands, LSP, CustomEditors, Walkthrough)
7. `npm run test:live-vscode` (Real Electron VS Code + CDP driving **all toolbar/sidebar/filter buttons**, `.export` Form, Gmsh 3D Studio, Timebar, Explorer, Status Bar, plus live Docker Code_Aster & Conda FEniCSx serial/MPI when solvers are present; `--require-solvers` on solver workstations)
8. `python scripts/verify_capability_matrix.py` (`"ok": true`)
9. `python scripts/benchmark_large_mesh.py --all` (up to `1,000,000` hexes)
10. Clean VSIX hygiene scan (`npx @vscode/vsce package` + archive check: zero `._*` AppleDouble, `__pycache__`, `.pyc`, `.venv`, `.pytest_cache`, `node_modules`, stale root `.vsix` deleted)
11. **Numerical & Topological Ground-Truth Fidelity Audit (Anti-Surface-Compaction Blindspot)**: Never validate UI mesh counters or field statistics only against compacted internal render buffers. Every release MUST cross-check displayed **Total Nodes**, **Surface Nodes**, **Surface Faces**, **Volume Elements**, **Element Type Breakdown**, and **Bounding Box** in real Electron VS Code + Chrome WebGL E2E directly against the raw source file's ground-truth header/topology counts (e.g. `cantilever_beam.vtu` `NumberOfPoints="425"` vs `290` exterior skin nodes, 135k-cell binary VTU `143,106` total nodes vs `15,902` skin nodes, quadratic `TET10` `10` total nodes even before surface subdivision, and Code_Aster `.rmed` total mesh nodes).

Plus **Visual Inspection** of screenshots captured inside real VS Code and **Dual Independent Sign-Off**:
- `chief-engineer` -> explicit **`APPROVED`**
- `fem-qa-auditor` -> explicit **`PASS`**

## 4. Act — REX-to-Regression Rule (Never Fix Twice)
Whenever a defect is uncovered during live VS Code testing, field usage (`REX`), or CI:
1. Document the root cause clearly.
2. Fix cleanly across all OS code paths (`darwin`, `linux`, `win32`).
3. Add **both** a fast unit regression test (`test/` or `python/tests/`) **and** a live VS Code assertion (`test/suite/liveVsCodeSuite.js` / `test/suite/extensionHost.test.js`) before shipping so the defect is permanently locked out.

## 5. Standardize — CI, Publish & Continuous Post-Release Testing Loop
Never treat a release as finished right after `git push`, `vsce publish`, or a quick smoke check. **Verification MUST run continuously before AND after every new release**:

1. Confirm clean working tree (`git status --short` empty, zero `._*` or untracked `.vsix`).
2. Wait for the full cross-platform & compatibility GitHub Actions CI matrix (`windows-latest`, `macos-latest`, `ubuntu-latest`, and `ubuntu-22.04` LTS with Python `3.10` + VS Code `1.96.0` floor) to finish `success`, checking progress via **`<= 150s` Watchdog / Heartbeat intervals** so no CI, Docker/solver, or publish step ever hangs silently.
3. Tag `vX.Y.Z` -> create GitHub Release -> wait for `Publish Extension` OIDC workflow to log `Published ... vX.Y.Z.` (heartbeat check every `<= 150s`).
4. Query Marketplace gallery API every **`<= 150s`** until the new version flips to validated (`flags === 1`).
5. **Mandatory Post-Release Full Live E2E (On Fresh Marketplace Install)**:
   - Run the autonomous post-release Kaizen runner (`npm run test:kaizen`, or `npm run test:kaizen:loop` for continuous background sweeps), or manually execute:
   - Force-install directly from Marketplace (`code --install-extension dautuan88.fem-workbench --force`).
   - Run the **full** live VS Code suite (`FEM_USE_INSTALLED=1 FEM_REQUIRE_LIVE_SOLVERS=1 npm run test:live-vscode`) against the published extension — exercising **all buttons, all newly shipped UI flows (Walkthrough steps/images/buttons, menus), real solvers, and real `.rmed`/`.vtu` datasets**, plus HTTP verification of public Marketplace/GitHub image & video URLs (`200 OK`) and visual screenshot inspection.
6. **Continuous Never-Ending Kaizen Loop (Scheduled + Field REX)**:
   - Maintain recurring automated checks (`.github/workflows/ci.yml` nightly `schedule` cron + `workflow_dispatch` + `npm run test:kaizen` / `npm run test:kaizen:loop` + `npm run test:live-vscode` after every release/change).
   - Every defect, warning, or UX friction uncovered post-release immediately feeds Section 4 (**REX-to-Regression Lock**) and queues the next verified Kaizen release cycle (`vX.Y.Z+1`). Testing never ends at publish.
