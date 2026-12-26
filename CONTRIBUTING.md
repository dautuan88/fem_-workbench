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

## Pull Requests

- Keep functions small and add unit tests in `test/` (TypeScript) and/or `python/tests/` (Python).
- Ensure `npm run check-types`, `npm run build`, `npm run test:ts`, and `pytest python/tests` all pass before submitting.
