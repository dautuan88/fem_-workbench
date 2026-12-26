---
name: fem-qa-verification
description: Strict anti-hallucination verification workflow for FEM Workbench. Mandatory before claiming any file format, Gmsh meshing action, Abaqus/ANSYS reader, or vtk.js WebGL feature works.
---

# FEM Workbench QA Verification & Anti-Hallucination Skill

## Core Principles

1. **Zero-Hallucination Reporting Gate**:
   - NEVER claim a format, filter, or solver integration works unless you observed an automated test or live command pass *after* your final edit.
   - Distinguish strictly between:
     - `VERIFIED_PURE`: Pure TypeScript or pure Python (`numpy`/`h5py`) tested against real fixtures in CI.
     - `VERIFIED_LIVE_GMSH`: Executed end-to-end using the real Python `gmsh` library (`gmsh.model`, meshing 1D/2D/3D, quality, export).
     - `DIAGNOSTIC_ONLY_EXTERNAL_RUNTIME`: Formats requiring unavailable commercial software (Abaqus `.odb` via `abaqus python`, ANSYS `.rst`/`.rth` via `ansys-dpf-core` + license server). NEVER fake binary decoding or claim offline `.odb`/`.rst` visualization works without Abaqus/ANSYS!
2. **Ground-Truth Numerical Assertions**:
   - Every parser test must assert exact node counts, element counts, physical/element-set IDs, bounding boxes, and analytical/ground-truth field invariants (e.g., Von Mises, Jacobian/SICN bounds, coordinate transforms).
   - Never use silent `catch {}` blocks that swallow parse errors and return empty meshes.
3. **Real WebGL / Browser E2E Verification**:
   - Run `node test/e2e/verifyWebviewChrome.mjs` to launch real headless Chrome with WebGL against the compiled `dist/webview.js` and `dist/webview.css`, feed real `FWB1` payloads (including Gmsh `.msh`/`.geo` and Abaqus `.inp`), assert **0 console/page errors**, verify non-blank WebGL pixel output, and exercise interactive UI controls (Visibility groups, Quality map, Slice, Threshold, Glyphs, Calculator).
4. **Clean Packaging & External-Drive Hygiene**:
   - Verify `npx @vscode/vsce package` succeeds and `unzip -l` contains zero `node_modules`, `__pycache__`, `.venv`, `.pytest_cache`, or macOS `._*` AppleDouble artifacts.

## Mandatory Verification Sequence

Run all of the following from `/Volumes/AnhTuanDAU/fem-workbench` after the final code edit (for full release steps including Marketplace validation & live reinstall check, also invoke `kaizen-release-gate`):

```bash
npm run check-types
npm run build
npm run test:ts
npm run test:py
npm run test:e2e
npm run test:vscode
npm run test:live-vscode
.venv/bin/python scripts/verify_capability_matrix.py
.venv/bin/python scripts/benchmark_large_mesh.py --smoke
npx @vscode/vsce package --no-dependencies -o /tmp/fem-workbench-check.vsix
```

Also enforce `.agents/rules/PROJECT_RULES.md` and `.agents/rules/KAIZEN_RELEASE_LAW.md`: all commands must exit with code `0` after the final edit with zero skipped assertions and clean VSIX packaging.
