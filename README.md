# FEM Workbench for VS Code

**Multi-solver Finite Element Analysis (FEM) Workbench & interactive 3D VTK/VTU/VTP/MED/RMED/XDMF postprocessor directly inside VS Code — built for Code_Aster, FEniCSx (DOLFINx), and Remote SSH workflows.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

## Why FEM Workbench?

Instead of switching constantly between VS Code, SSH terminals, and ParaView, **FEM Workbench** combines:

- **Zero-Python Fast MVP Viewer**: Opens `.vtu`, `.vtp`, `.vtk`, and `.pvd` directly in VS Code using a pure-TypeScript parser (with automatic outer-surface extraction for volumetric meshes and `vtkZLibDataCompressor` support) + hardware-accelerated **`vtk.js`** WebGL rendering.
- **Standalone Python FEM Backend (`fem-workbench-core`)**: MIT-licensed Python library (`numpy` + `h5py`, with optional `meshio`/`pyvista`/`vtk`/`adios2`) handling Code_Aster `.med`/`.rmed` (including `NOEU`, `ELNO`, and `ELGA` Gauss-point metadata), FEniCSx `.xdmf`/`.h5`, `.bp` ADIOS2 inspection, and smart `.npz` (`champs_fenics.npz`) validation.
- **Remote SSH Native**: Extension Host and Python backend execute on your remote Linux/Ubuntu compute server while streaming compact 4-byte aligned binary buffers (`FWB1`) in chunks to the local VS Code Webview.
- **Solver-Agnostic Architecture**: One shared postprocessor across **Code_Aster** and **FEniCSx (DOLFINx)** rather than duplicating viewers per solver.

---

## Architecture Overview

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ VS Code Extension Host (Runs locally or on Remote SSH Ubuntu Server)    │
│                                                                         │
│  ├── FEM Project Explorer   (fem-workbench.json, meshes, studies, logs) │
│  ├── FEniCSx Runner         (Conda/venv probe, single & MPI execution)  │
│  ├── Code_Aster Runner      (.export runner, .mess -> Problems panel)   │
│  ├── Pure-TS VTK Parser     (.vtu / .vtp / .vtk / .pvd -> FWB1 binary)  │
│  └── Python Bridge          (fem_workbench_core for .med/.rmed/.xdmf/   │
│                              .bp/.npz + VTU export)                     │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ Chunked Binary `FWB1` (postMessage)
                                ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ VS Code Webview (Local GPU / WebGL via @kitware/vtk.js)                 │
│                                                                         │
│  • Surface / Surface+Edges / Wireframe / Points + Opacity & Camera      │
│  • Point / Cell / Gauss (ELGA) / ELNO Fields + Provenance Badges        │
│  • Component Breakdown, Magnitude, Von Mises (Code_Aster / Voigt / VTK) │
│  • Color Maps + Live Colorbar Legend + Custom Range                     │
│  • Displacement Warp (Deformed Shape)                                   │
│  • Interactive Clip (Half-space) & Slice Plane (`vtkClipPolyData`/Cutter)│
│  • Point Probe Tool & Multi-Timestep Playback (.pvd / .xdmf / .rmed)    │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## Features & ParaView-Style Postprocessing

### ParaView-Inspired VTK / VTU / FEniCSx Viewer (`@kitware/vtk.js` + Python)
- **Pipeline Browser & Outline**: Toggle visibility for dataset sources, bounding box `Outline` (`vtkOutlineFilter`), and chained filters.
- **Solid Volumetric Slice + Clip + Surface Cut**: Perform true **Marching-Tetrahedra solid cross-section slicing** on volumetric `.vtu`/`.rmed`/`.xdmf` meshes via the Python backend (preserving interpolated nodal fields & cell stresses), or instant GPU `vtkClipPolyData` / `vtkCutter` in zero-Python mode.
- **3D Vector Glyphs**: Oriented and magnitude-scaled 3D arrow glyphs via `vtkArrowSource` + `vtkGlyph3DMapper` with stride subsampling.
- **Scalar Threshold & MED Group Isolation**: Isolate elements/regions within `[min, max]` scalar bounds or click Code_Aster **MED / RMED Family Groups** directly.
- **Calculator**: Safe CSP-compliant formula engine (`mag(DEPL) * 1000`, `DEPL_DX + coordsX`, `sqrt(...)`) to create derived fields live in the viewer.
- **Plot Over Line, Over Time & SpreadSheet Table**: Interactive SVG line profiles (`X`/`Y`/`Z`, Pick `A → B`) and **Point Over Time** charts with CSV export, **Top-25 Extreme Nodes/Cells Table**, **Split Compare (A/B + Diff B−A)**, **Modal `~sin(ωt)` Animation**, **Element Shrink**, **Free Boundary Edges / Watertight** check, **Orbit LOD** for large meshes, and 2x PNG report capture.

### Code_Aster & FEniCSx Workbench (Clean-Room MIT)
- **`.export` Form Editor**: Bi-directional graphical editor for Code_Aster `.export` studies (parameters `P` + file/unit table `F`, file browser, duplicate logical unit & missing-input validation, one-click Run & Validate).
- **`.comm` Language Support & Study Validator**: 27 clean-room MIT Code_Aster command snippets, hover signatures, **`SignatureHelpProvider`**, **`INCLUDE`/`POURSUITE`** cross-file concept validation, live Python `code_aster.Cata.Commands` catalog extractor (`femWorkbench.extractCodeAsterCatalog`), and `.comm` ↔ `.export` `UNITE` checks.
- **Study Generator**: Command **FEM Workbench: Generate Simulation Study** generates ready-to-run **Code_Aster** (`.comm` + `.export`) or **FEniCSx** (`.py`) templates for Static Elasticity, Modal Analysis, and Steady Thermal problems + `fem-workbench.json`.
- **Execution, Live Convergence & Diagnostics**: Runs `dolfinx` / `mpirun` and Code_Aster (`run_aster`, `as_run`, or `cave` Docker runner) via VS Code Tasks, opens a **Live `.mess` Newton Convergence Monitor** (`RESI_GLOB_RELA`/`MAXI`), routes `.mess` errors/alarms to **Problems**, and auto-opens generated results (with `ELNO → Node` extrapolation and `ELGA` Gauss Point Clouds for `.rmed`).

### Gmsh Desktop Studio (Python `gmsh` + `.msh` + `.geo`)
- **Pure-Python `.msh` (v2.2 & v4.1 ASCII/Binary)** + **Live Python `gmsh` Engine**: Open `.msh`, `.geo`, `.step`/`.brep`, or execute Python `gmsh` scripts directly inside VS Code.
- **Interactive Meshing Controls**: Trigger **1D / 2D / 3D** mesh generation, **Refine by Splitting**, **Recombine Quad/Hex**, switch **1st / 2nd Order**, adjust **Mesh Size Factor** & **2D/3D Algorithms**, and export directly to `.med` (Code_Aster), `.vtu`, `.msh`, `.inp`, or `.stl`.
- **CAD & Mesh Inspection**: Toggle **CAD Curves** and **CAD Points**, filter **Physical Groups**, and visualize **Mesh Quality (`Quality_SICN`, `Quality_AspectRatio`)** with inverted-element detection.

### Abaqus & ANSYS Support (Transparent & License-Honest)
- **Abaqus `.inp`** (Pure Python, no license needed): Parses `*NODE`, `*ELEMENT`, `*PART`/`*INSTANCE`/`*ASSEMBLY` (including 3D translations/rotations), `*NSET`/`*ELSET` (`GENERATE`), `*MATERIAL`/`*ELASTIC`, attaching `Abaqus_Elset` / `Abaqus_Part` and element quality fields.
- **ANSYS `.cdb` / `.dat`** (Pure Python, no license needed): Parses `NBLOCK`, `EBLOCK`, `CMBLOCK`, `ET` with `ANSYS_MatID`, `ANSYS_ElemType`, and `ANSYS_Component` isolation.
- **Abaqus `.odb` & ANSYS `.rst`/`.rth` Diagnostics**: Closed proprietary binaries cannot be decoded offline without vendor tools (`abaqus python` or `ansys-dpf-core` + license server). Opening them surfaces an explicit diagnostic and conversion guidance instead of failing silently or faking geometry.

### Supported Formats

| Format | Backend | Capabilities |
|---|---|---|
| `.vtu` | Pure TS & Python | Unstructured grids (Tet, Hex, Wedge, Pyramid, Quadratic), outer skin extraction, ASCII / Base64 / Appended + Zlib, Point & Cell fields, auto Von Mises |
| `.vtp` | Pure TS & Python | Surface polydata meshes & scalar/vector fields |
| `.vtk` | Pure TS & Python | Legacy ASCII (and binary via Python) PolyData & UnstructuredGrid |
| `.pvd` | Pure TS & Python | Multi-timestep ParaView collections with animation bar |
| `.msh`, `.geo`, `.py` (gmsh) | Python (`gmsh` / pure `.msh`) | Gmsh Desktop meshing (`1D/2D/3D`, refine, recombine, order, algorithms), Physical Groups, CAD Curves/Points, Quality (`SICN`, `AspectRatio`), export |
| `.inp` | Pure Python | Abaqus parts/instances/assemblies, element sets, quality & group isolation |
| `.cdb`, `.dat` | Pure Python | ANSYS `NBLOCK`/`EBLOCK`/`CMBLOCK`/`ET` mesh & components |
| `.odb`, `.rst`, `.rth` | Diagnostic Only | Honest vendor-runtime check & export guidance (`abaqus python` / `PyDPF`) |
| `.med`, `.rmed` | Python (`h5py`) | Code_Aster / Salome-Meca HDF5 meshes, groups (`FAS`), timesteps (`NDT`/`PDT`), `NOEU`, `ELNO`, and `ELGA` Gauss-point fields with explicit averaging warnings |
| `.xdmf`, `.xmf` | Python (`h5py`) | FEniCSx `XDMFFile` static & temporal collections |
| `.npz` | Python (`numpy`) | Smart inspector distinguishing self-contained mesh+field archives from DOF-vector-only exports |
| `.bp` | Python (`adios2` opt.) | ADIOS2 directory inspector and reader when `adios2` is installed |

---

## Quick Start

### 1. Run Locally in Extension Development Host

```bash
git clone https://github.com/dautuan88/fem_-workbench.git
cd fem_-workbench
npm install
npm run check-types
npm run build
```

Open the folder in VS Code and press **F5** (configured in `.vscode/launch.json`) to launch the Extension Development Host with `./examples` loaded. Try opening:
- `examples/cantilever_beam.vtu` (3D hexahedral cantilever beam with `DEPL` displacement warp & `SIGM_VonMises` stress)
- `examples/pressure_vessel.vtp` (cylindrical shell with `Temperature_K`)
- `examples/modal_plate.vtk` (plate vibration mode shape)

### 2. Optional Python Backend Setup (for `.med`, `.rmed`, `.xdmf`, `.npz`, `.bp`)

The extension bundles `python/fem_workbench_core` automatically via `PYTHONPATH` — you only need a Python environment containing `numpy` and `h5py` (or a FEniCSx Conda/Docker/venv environment). You can also install the library standalone (for example, to reuse in **MegaPipe** or scripts):

```bash
pip install -e "./python[dev]"
```

```python
from fem_workbench_core import load_fem_dataset, convert_to_vtu

dataset = load_fem_dataset("resultats.rmed")
print(dataset.summary())
convert_to_vtu("resultats.rmed", "resultats.vtu")
```

---

## Code_Aster & FEniCSx Workflows

### FEniCSx (DOLFINx)
1. Use **FEM Workbench: Select FEM Python Environment** (or click the status bar item) to choose your Conda/venv/system Python containing `dolfinx`. FEM Workbench inspects packages **read-only** and never modifies your environment.
2. Right-click a script (e.g. `examples/fenicsx_demo.py`) and choose **Run FEniCSx Simulation** or **Run FEniCSx Simulation (MPI)**.
3. Output `.pvd`, `.xdmf`, `.vtu`, or `.bp` files automatically open in the 3D Viewer upon completion.

### Code_Aster
1. Right-click or open a `.export` file (e.g. `examples/code_aster_demo.export`) and run **Run Code_Aster Study (.export)**.
2. Alarms (`<A>`) and Errors (`<E>`/`<F>`) from the declared `.mess` log populate the VS Code **Problems** panel.
3. Declared output `.rmed` / `.med` files open automatically in the 3D Viewer.

> **Note on `simvia-tech/vs-code-aster`**: `vs-code-aster` is licensed under **GPL-3.0**. **FEM Workbench** is an independent clean-room **MIT** project containing zero GPL source code. For advanced `.comm` Language Server editing alongside FEM Workbench's multi-solver postprocessor, you can keep `VS Code Aster` installed independently as a companion extension.

---

## Project Manifest (`fem-workbench.json`)

Run **FEM Workbench: Initialize fem-workbench.json** to declare mesh, materials, boundary conditions, solver configs, results, and logs explicitly for the **FEM Project Explorer** without fragile heuristic inference from arbitrary Python code.

---

## Testing & Packaging

```bash
# TypeScript checks & unit tests
npm run check-types
npm run test:ts

# Python backend unit tests
PYTHONPATH=python python3 -m pytest python/tests -v

# Headless Chrome WebGL E2E, VS Code Electron Extension Host tests & Large-Mesh benchmark
npm run test:e2e
npm run test:vscode
python3 scripts/verify_capability_matrix.py
python3 scripts/benchmark_large_mesh.py --dims 100 100 50

# Package VSIX for local install or Marketplace release
npm run build
npx @vscode/vsce package
```

---

## Publishing to GitHub & VS Code Marketplace

1. Update `publisher` and `repository.url` in `package.json` to match your Marketplace Publisher ID and GitHub repository.
2. Push to a public GitHub repository:
   ```bash
   git remote add origin git@github.com:dautuan88/fem_-workbench.git
   git branch -M main
   git push -u origin main
   ```
3. Configure **Trusted Publishing (OIDC)** in the [Visual Studio Marketplace Publisher Portal](https://marketplace.visualstudio.com/manage) pointing to `.github/workflows/publish.yml`. When you publish a GitHub Release, `.github/workflows/publish.yml` automatically builds, tests, packages `.vsix`, attaches it to the release, and publishes via `vsce publish --oidc` without storing long-lived PATs.

---

## License

[MIT](LICENSE)
