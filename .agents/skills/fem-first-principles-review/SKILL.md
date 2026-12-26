---
name: fem-first-principles-review
description: >-
  FEM Workbench Chief Engineer audit applying First Principles and the 5-Step Algorithm to CAE viewers, WebGL rendering pipelines, VTK/MED/Gmsh/Abaqus/ANSYS parsers, solver runners, and VS Code UI/UX. Use before major FEM Workbench features, refactors, or performance work.
---

# FEM Workbench First-Principles Review

Combine first-principles computational mechanics / graphics reality with the mandatory engineering laws in `.agents/rules/PROJECT_RULES.md`.

## Audit Checklist (Strict 5-Step Order)

### 1. Question the CAE Requirement
- Why does the user need this feature instead of letting an existing solver/CLI do it?
- Is this mimicking desktop ParaView/Gmsh clutter that adds cognitive load inside a VS Code editor tab?
- Does it keep **Visualizer Mode** 100% functional without admin rights, Python, Code_Aster, or FEniCSx?

### 2. Delete Unnecessary Parts
Aggressively look for cuts in FEM Workbench:
- **Pipeline cuts**: Can TypeScript read the format directly into `Float32Array` / `Uint32Array` without spawning Python, OR can Python write binary buffers without intermediate ASCII/JSON bloat?
- **UI cuts**: Can auto-detection (default displacement magnitude / von Mises / unit scale / camera fit) replace modal prompts or extra toolbar buttons?
- **Code cuts**: Merge duplicated parser helpers, cross-platform executable locators, or Webview message handlers into pure testable modules.

### 3. Physics, Memory & WebGL Check
Inspect actual numbers before finalizing design:
- **Scale ceiling**: What happens at `100k`, `500k`, and `2M` nodes/cells on a laptop? Look for un-indexed vertex explosion, synchronous main-thread parsing, leaked GPU/WebGL geometries, or multi-megabyte JSON `postMessage` stalls.
- **Cross-platform reality**: Verify Linux, macOS (Intel & ARM64), and Windows paths (`.exe`, `Scripts\\python.exe`, `\\` in XML manifests, Docker/WSL2 caveats).
- **Clean-room & security**: Verify zero GPL copying (clean-room MIT) and argument-array subprocess calls (`execFile` / `ShellExecution(cmd, args)`).

### 4. Accelerate Verification Loop
Pair every architectural change with fast automated truth:
- Pure-TS unit tests (`npm run test:ts`), Python backend tests (`npm run test:py`), real Chrome WebGL (`npm run test:e2e`), VS Code Extension Host (`npm run test:vscode`), capability matrix & large-mesh smoke benchmark (`fem-qa-verification`).

### 5. Verdict Output
Provide a direct, fluff-free table (**Keep / Delete / Simplify / Benchmark**) citing exact file paths (`src/`, `python/`, `test/`), byte/complexity impact, and UX click savings.
