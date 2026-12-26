# Contributing to FEM Workbench

Thank you for helping improve **FEM Workbench**!

## Clean-Room Licensing Policy (Important)

FEM Workbench is released under the **MIT License**.

- Do **not** copy or derive source code from GPL-licensed repositories (such as `simvia-tech/vs-code-aster`).
- Interoperability with external solvers and extensions (Code_Aster CLI/`run_aster`/`as_run`, `.export`/`.mess` file formats, FEniCSx/`dolfinx`, ParaView/VTK formats) must remain strictly clean-room through documented file schemas, CLI execution, or public VS Code extension APIs.

## Development Setup

```bash
# 1. Install Node dependencies & build Extension + vtk.js Webview
npm install
npm run check-types
npm run build

# 2. Install Python backend in editable mode (optional for pure-TS VTU/VTP/VTK viewing, required for MED/RMED/XDMF/NPZ)
python3 -m pip install -e "./python[dev]"

# 3. Run all tests
npm run test:ts
PYTHONPATH=python python3 -m pytest python/tests -v
```

## Debugging in VS Code

1. Open the repository root in VS Code.
2. Press **F5** to launch the Extension Development Host with the `./examples` folder pre-opened.
3. Click `examples/cantilever_beam.vtu`, `examples/pressure_vessel.vtp`, or `examples/modal_plate.vtk` to test the 3D WebGL viewer.

## Pull Requests & Mandatory Project Rules

All contributions MUST follow the repository engineering and QA law defined in [PROJECT_RULES.md](.agents/rules/PROJECT_RULES.md), [KAIZEN_RELEASE_LAW.md](.agents/rules/KAIZEN_RELEASE_LAW.md), [CHIEF_ENGINEER_MINDSET.md](.agents/rules/CHIEF_ENGINEER_MINDSET.md), [fem-first-principles-review](.agents/skills/fem-first-principles-review/SKILL.md), [fem-qa-verification](.agents/skills/fem-qa-verification/SKILL.md), and [kaizen-release-gate](.agents/skills/kaizen-release-gate/SKILL.md):

- Think through edge cases (cross-platform, workspace-less mode, Remote SSH, non-admin workstations) before writing code.
- Keep functions modular and add both unit tests in `test/` / `python/tests/` and E2E checks (`test/suite/extensionHost.test.js`, `test/e2e/verifyWebviewChrome.mjs`, or `test/suite/liveVsCodeSuite.js`) for new user-facing workflows (**REX-to-Regression Lock**).
- Never fabricate results or swallow parse/render errors silently.
- Run the **complete** post-edit Kaizen verification sequence before submitting or releasing:
  1. `npm run check-types && npm run build`
  2. `npm run test:ts && npm run test:py`
  3. `npm run test:e2e && npm run test:vscode && npm run test:live-vscode`
  4. `python3 scripts/verify_capability_matrix.py && python3 scripts/benchmark_large_mesh.py --smoke`
  5. `npx @vscode/vsce package` (verify zero `._*`, `__pycache__`, `.venv`, `node_modules`, then clean up local `.vsix` files)
  6. **Continuous Post-Release Check**: After releasing on Marketplace, run `code --install-extension dautuan88.fem-workbench --force` and execute `FEM_USE_INSTALLED=1 FEM_VERIFY_PUBLIC_MEDIA=1 npm run test:live-vscode` directly against the published build. Testing is a continuous loop across scheduled nightly CI (`ci.yml`) and every release.
