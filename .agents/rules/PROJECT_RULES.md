# FEM Workbench Project Rules (Mandatory Engineering & QA Law)

Every contributor and AI coding agent working in `/Volumes/AnhTuanDAU/fem-workbench` MUST obey these non-negotiable engineering rules on every change.

---

## 1. Design Before Code (No Unplanned Code)

- Read the affected modules, interfaces, call sites, and tests **before** editing code.
- Explicitly analyze edge cases prior to implementation:
  - Cross-platform path handling (`darwin`, `linux`, `win32` including `.exe` / `Scripts\\python.exe` vs `bin/python`).
  - Workspace-less VS Code sessions (using `globalStorageUri` and `ConfigurationTarget.Global` safely when `workspaceFolders` is empty).
  - Restricted corporate/IT workstations without admin privileges (`Visualizer Mode` must remain functional without Python or external solvers; never auto-install packages silently without explicit user confirmation).
  - Security: use `execFile` / argument arrays (`ShellExecution(cmd, args)`) rather than interpolated shell strings when handling paths or user inputs.
- Keep logic DRY: place pure decision/formatting helpers in testable, `vscode`-free modules where possible so unit tests cover all branches cleanly.

---

## 2. Full QA & E2E Verification Gate (No Shortcuts, No Skips)

After the **final code edit**, ALL of the following checks MUST be executed and pass with exit code `0` and zero skipped/relaxed assertions before concluding work or pushing (see [KAIZEN_RELEASE_LAW.md](.agents/rules/KAIZEN_RELEASE_LAW.md) for the complete PDCA pre-release pipeline):

1. TypeScript typecheck: `npm run check-types`
2. Production bundle build: `npm run build`
3. Pure-TypeScript / Node unit tests: `npm run test:ts`
4. Python backend tests: `npm run test:py` (`PYTHONPATH=python pytest python/tests -v`)
5. Real Headless Chrome WebGL E2E: `npm run test:e2e` (`0` console errors, `0` uncaught exceptions, non-blank renders)
6. Real VS Code Electron Extension Host E2E: `npm run test:vscode` (activation, commands, LSP, CustomEditors, Walkthrough, onboarding flows)
7. Live Electron VS Code All-Buttons & Solvers CDP E2E: `npm run test:live-vscode` (tests real VS Code Webview DOM buttons, Gmsh Studio, `.export` Form, Explorer, Timebar, and live solvers when present / `FEM_REQUIRE_LIVE_SOLVERS=1`)
8. Capability Matrix audit: `python scripts/verify_capability_matrix.py` (`"ok": true`)
9. Large-mesh smoke benchmark: `python scripts/benchmark_large_mesh.py --smoke` (`--all` before releases)
10. Clean VSIX package & hygiene check: `npx @vscode/vsce package` producing a `.vsix` with `0` macOS `._*`, `0` `__pycache__`, `0` `.pyc`, `0` `.venv`, and `0` `node_modules` entries (remove local test `.vsix` artifacts before committing).

New user-facing commands, workflows, file formats, Walkthrough steps, or REX/live-testing bug fixes MUST include matching automated unit tests **and** Chrome E2E or VS Code live E2E assertions (**REX-to-Regression Lock**) before release.

After **every release is published**, testing continues as a mandatory loop ([KAIZEN_RELEASE_LAW.md](.agents/rules/KAIZEN_RELEASE_LAW.md) §5): run `npm run test:kaizen` (`scripts/kaizen_continuous_check.mjs`) or force-reinstall the live public Marketplace version and execute the full `FEM_USE_INSTALLED=1 npm run test:live-vscode` suite covering all buttons, new features, Walkthrough links/media, and live solvers, keep scheduled CI active (`ubuntu`, `macos`, `windows`), and feed every post-release REX finding back into permanent regression tests.

---

## 3. Zero Fabrication & Zero Silent Failures

- **Never fabricate metrics, solver outputs, benchmarks, or test results.** Only state exact numbers, symbol names, file paths, and pass/fail counts directly observed in tool output after the final edit.
- **Never swallow parse, conversion, or WebGL rendering errors silently** (`catch {}` returning fake empty success). Surface clear diagnostics or actionable remediation guidance instead.
- **Maintain clean-room MIT boundaries**: never copy GPL source code (such as `vs-code-aster`); keep integrations strictly clean-room via schemas, CLI invocations, and public VS Code APIs.

---

## 4. Cross-Platform Architecture & OS Solver Support Matrix

AI agents and contributors MUST design, test, and document features accurately across **Linux**, **macOS (Intel & Apple Silicon)**, and **Windows**:

| Component | Linux | macOS (Intel / ARM64) | Windows |
|---|---|---|---|
| **Extension UI & Pure-TS Viewer** (`.vtu`, `.pvtu`, `.vtp`, `.vtk`, `.pvd`, editors) | Native | Native | Native |
| **Python Core (`numpy`, `h5py`) & `gmsh` wheel** | Native | Native | Native |
| **FEniCSx (`dolfinx`)** | Native (`conda` / Docker) | Native (`conda-forge` / Docker) | Via **WSL2 (Ubuntu)**, Docker, or **Remote SSH** (no official Windows native `dolfinx` build) |
| **Code_Aster (`run_aster`)** | Docker (`simvia/code_aster:stable`) or Native (`run_aster` / `conda-forge`) | Via **Docker** (`--platform linux/amd64`) or **Remote SSH** | Via **WSL2 (Ubuntu)**, Docker, or **Remote SSH** |

Mandatory implementation & verification rules for cross-platform safety:
1. Never assume POSIX-only Conda/venv layout (`bin/python`): support `win32` venv (`Scripts\\python.exe`) and Conda root `python.exe`, check `AppData\\Local` / `ProgramData` / `miniforge3` / `/opt/anaconda3`, check Windows `.exe`/`.bat`/`.cmd` runner wrappers, always enforce `PYTHONUTF8=1` + `PYTHONIOENCODING=utf-8` on spawned Python subprocesses, and normalize `\\` relative paths inside `.pvd`/`.pvtu` XML manifests.
2. Never assume users run the newest OS, newest Python, newest VS Code, or hardware GPUs: enforce and test the declared **Python `>= 3.10`** runtime floor (`check_python_version_floor`), test on LTS Linux (`ubuntu-22.04` + Python `3.10` + VS Code `1.96.0`), and guard WebGL initialization cleanly with VDI/SwiftShader recovery diagnostics rather than crashing silently.
3. Never hardcode `python3` in cross-platform npm scripts or node helpers without checking `.venv\\Scripts\\python.exe` and `process.platform === 'win32'`.
4. Keep GitHub Actions CI matrix running across `ubuntu-latest`, `ubuntu-22.04` (Python `3.10` / VS Code `1.96.0` floor), `macos-latest`, and `windows-latest` with explicit `timeout-minutes` bounds, using PowerShell-safe single-command steps / Node/Python scripts (never POSIX-only `VAR=val cmd` or `rm -f` in shared `ci.yml` steps).
5. **150-Second Watchdog / Heartbeat Rule (`<= 150s`)**: Long-running CI checks, Marketplace validation polls, Docker/solver executions, and background waits MUST heartbeat/re-check every **`<= 150s`** with bounded timeouts so blocked jobs fail fast or recover cleanly instead of hanging silently.

