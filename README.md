<p align="center">
  <img src="media/icon.png" alt="FEM Workbench Logo" width="112" />
</p>

# FEM Workbench for VS Code

**Multi-solver Finite Element Analysis (FEM) Workbench & interactive 3D VTK/VTU/VTP/PVTU/MED/RMED/XDMF/Z-set postprocessor directly inside VS Code — built for Code_Aster, Salome, FEniCSx (DOLFINx), Gmsh, Z-set (ZéBuLoN), Abaqus, ANSYS, and Remote SSH workflows.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

---

## Live Interactive Demo & Video Walkthrough

> **Inside VS Code?** Open the built-in interactive English guide anytime via **Command Palette** (`Ctrl+Shift+P` / `Cmd+Shift+P`) → **`FEM Workbench: Open Quick Start Walkthrough (English)`** (or via **Help → Get Started → FEM Workbench**).

![FEM Workbench Interactive Live Demo Inside VS Code](media/demo.gif)

*(Interactive preview covering 3D VTU warp, Von Mises / Principal Stresses / Triaxiality, 6-Tensor ASME VIII Div.2 Stress Linearization, Physical Group Surface Integrals, Smooth Order-2, 4x Ultra-HD PNG & WebM Video export, Multi-Case Summary CSV, Gmsh 3D Studio CAD inspection & refinement, Code_Aster `.export` Form + `.comm` validation, and Abaqus `.inp`/`.dat`/`.fil` checks directly inside VS Code.)*

### Video Demo: Live FEA Solver Execution & Auto-Open 3D Results — Code_Aster & FEniCSx

![Code_Aster & FEniCSx Live Solver Execution and Auto-Open 3D Results](media/code_aster_fenicsx_live_demo.gif)

- **Code_Aster Live Execution (`.export` → Live Terminal + Status Bar + Auto-Opened `.rmed`)**: Clicking Run immediately reveals the live Task Terminal with real-time `run_aster` logs, displays a **Live Solver Status Bar** spinner (`Show Live Terminal` / `Stop Job`), live-polls the `.mess` **Convergence Monitor**, and automatically opens the generated `resultats.rmed` (`DEPL`, `SIEF_ELGA`, `SIEQ_NOEU`, `SIGM_ELNO`) side-by-side in the 3D Viewer once `DIAGNOSTIC JOB : OK` finishes.
- **FEniCSx / DOLFINx Live Execution (`.py` → Depth-2 Auto-Opened `.pvd`/`.xdmf` + SMESH `#N`/`#E` & Quality)**: Runs Serial, MPI, or Docker (`dolfinx/dolfinx:stable`) scripts with live terminal logs and automatically discovers & opens newly generated results even inside nested subdirectories (e.g. `post_results/sub_run/fenicsx_sub.pvd`), ready for immediate SMESH `#N`/`#E` ID overlay and Zero-Python **Mesh Quality / Controls**.
- **Commercial Solvers (`Abaqus`, `ANSYS`, `Z-set`)**: Zero-Python result & mesh visualization (`.inp`/`.dat`/`.fil`/`.cdb`/`.geof`/`.ut`/`.odb` bridge), **Abaqus Job Studio (`.export_abaqus`)** graphical job editor (`job`, `input`, `user` Fortran `.for`/`.f`, `cpus`, `mp_mode`, `gpus`, `memory`, `double`, `scratch`, `datacheck`/`continue`/`recover`, live CLI preview, live `.sta`/`.msg`/`.dat` monitor, graceful `abaqus terminate`, and auto-open `.odb` on Windows/Linux/Remote-SSH), automatic SIMULIA Abaqus CLI discovery & multi-version picker (shared across `.export_abaqus`, Abaqus Python meshing `abaqus cae noGUI=`/`abaqus python`, and `.odb` extraction), and runner configurators are included; live commercial solver execution demos will be added once verified on licensed workstations.

### Video Demo: Smart Mesh & Solver Workflows — Gmsh Python, Salome & Z-set (ZéBuLoN)

![Gmsh Python Script to 3D Mesh, Salome & Z-set Live Demo](media/gmsh_zset_salome_demo.gif)

- **Gmsh Python Script → 1-Click 3D Mesh (`import gmsh` / `from gmsh import ...` / `import pygmsh`)**: Open any Gmsh Python script and click the inline **CodeLens (`▶ Generate Gmsh Mesh & Visualize`)** or the **Editor Title Bar Play button** — FEM Workbench executes your script and automatically opens the generated 3D mesh (`.msh`/`.med`/`.vtu`) side-by-side in the WebGL viewer with mesh quality metrics (`SICN`, `Gamma`, `AR`) and CAD surface tag picking.
- **Salome Script Execution (`import salome` / `import salome_notebook` / `SMESH` / `GEOM`)**: Automatically detects Salome Python meshing scripts and launches them via **Docker / Podman** (`simvia/salome:latest`), **Native `salome -t`**, or a **Custom Command Template**, auto-opening generated `.med`/`.rmed` meshes beside the editor.
- **Z-set (ZéBuLoN) Zero-Python Postprocessing & `Zrun` Runner**: Open `.geof` meshes and `.ut`/`.utp` (+ `.node`/`.ctnod`/`.integ`) multi-timestep results directly with **Zero Python** (automatic `U`, 6-component `SIG`/`ETO`/`EIN`, `SIG_VonMises`, Principal Stresses `σ1/σ2/σ3`, and Multi-Case CSV), plus 1-click **`▶ Run Z-set (Zrun) & Visualize`** CodeLens on Z-set `.inp` decks and `Muscat`/`BasicTools`/`zset` Python scripts.

---

## Why FEM Workbench?

Instead of switching constantly between VS Code, SSH terminals, Gmsh, and ParaView, **FEM Workbench** combines:

- **Zero-Python First-Priority File Viewer**: Opens pre-existing meshes and simulation results **without Python** on Windows, macOS, Linux, and Remote SSH — covering VTK (`.vtu`, `.pvtu`, `.vtp`, `.vtk`, `.pvd`), Code_Aster / Salome (`.med`, `.rmed` via lazy WebAssembly `libhdf5` including `NOEU`/`ELNO`/`ELGA` clouds, `FAS`/`GRO` groups & Von Mises), Gmsh (`.msh` v2/v4 ASCII & binary), Abaqus (`.inp` assemblies/sets/surfaces/`*BOUNDARY`/`*CLOAD`), ANSYS (`.cdb` NBLOCK/EBLOCK/CMBLOCK), FEniCSx (`.xdmf` + HDF5), plus honest offline `.odb`/`.rst`/`.rth` diagnostic cards with companion-file discovery. Python is reserved strictly for generating meshes from CAD/scripts (`.geo`, `.step`, `.py`), running Code_Aster/FEniCSx solvers, and optional volumetric solid slicing.
- **Standalone Python FEM Backend (`fem-workbench-core`)**: MIT-licensed Python library (`numpy` + lazy `h5py`, with optional `gmsh`/`meshio`/`adios2`) handling Code_Aster `.med`/`.rmed` (including `NOEU`, `NOE.<TYPE>` `ELNO`, `MAI.<TYPE>` `ELGA` Gauss-point clouds, and `MED_NO_PROFILE_INTERNAL` profiles), FEniCSx `.pvd`/`.pvtu`/`.xdmf`, `.bp` ADIOS2 inspection, Abaqus `.inp`, ANSYS `.cdb`, and smart `.npz` (`champs_fenics.npz`) validation.
- **Remote SSH Native**: Extension Host and Python backend execute on your remote Linux/Ubuntu compute server while streaming compact 4-byte aligned binary buffers (`FWB1`/`FWBZ` zlib-compressed) in chunks to the local VS Code Webview.
- **Solver-Agnostic Architecture**: One shared postprocessor across **Code_Aster**, **FEniCSx (DOLFINx)**, and **Gmsh** rather than duplicating viewers per solver.

---

## Screenshots

| Real VS Code 3D Postprocessing (`cantilever_beam.vtu` Deform + `SIGM_VonMises` + Plot Over Line) | Real VS Code Gmsh Desktop Studio (`gmsh_pipe_flange.py` + `Quality_SICN` + CAD Inspector) |
|---|---|
| ![VTU Postprocessing](media/screenshots/vtu_postproc.png) | ![Gmsh Desktop Studio](media/screenshots/gmsh_studio.png) |
| **Code_Aster `.export` Graphical Form + Validated `.comm` IntelliSense** | **Abaqus `.inp` Assembly (`*BOUNDARY` / `*CLOAD` 3D Arrows & Sets)** |
| ![Code_Aster Workbench](media/screenshots/code_aster_workbench.png) | ![Abaqus Precheck](media/screenshots/abaqus_precheck.png) |
| **Gmsh Python Script (`import gmsh`) → Auto-Opened 3D Mesh Beside Editor** | **Z-set (ZéBuLoN) `.ut` Multi-Timestep Stress (`SIG σ1`, Zero-Python)** |
| ![Gmsh Python Script to 3D Mesh](media/screenshots/gmsh_script_run.png) | ![Z-set Multi-Timestep Results](media/screenshots/zset_ut_results.png) |
| **Live Code_Aster Docker (`DIAGNOSTIC JOB : OK`) → Auto-Opened `resultats.rmed`** | **Live FEniCSx (`post_results/sub_run/fenicsx_sub.pvd`) + SMESH `#N`/`#E` & Quality** |
| ![Code_Aster Live Auto-Opened RMED](media/screenshots/code_aster_live_rmed.png) | ![FEniCSx Live Auto-Opened PVD & SMESH](media/screenshots/fenicsx_live_auto_open.png) |

**Synchronized Split Compare (A/B + Diff B−A) & Top-25 Extremes SpreadSheet View:**

![Split Compare & Extremes Table](media/screenshots/split_compare.png)

---

## Quick English User Guide (Inside VS Code)

1. **Zero-Python Instant 3D Viewer**: Click any pre-existing mesh or result file (`.vtu`, `.pvtu`, `.vtp`, `.vtk`, `.pvd`, `.med`, `.rmed`, `.msh`, `.inp`, `.cdb`, `.xdmf`) in Explorer to open the WebGL viewer (`Surface + Edges`, `Wireframe`, `WarpByVector`, `Clip / Planar Slice`, `Threshold`, `3D Glyphs`, `Plot Over Line`, `Calculator`, `Save/Load View`, `PNG 2x Export`) immediately with **zero Python installation**.
2. **SALOME SMESH-Style Controls, Original Solver IDs, Mesh Quality & 2D/3D Projection**: Use **ParaView/VTK** (`Left-drag` Rotate, `Middle/Shift+Left` Pan, `Scroll` Zoom) or switch **Mouse Preset → Gmsh** (`Right-drag` Pan). Switch display modes & ID overlays instantly via the viewport **SMESH Quick Strip** (`Shading`, `Edges`, `Wire`, `Nodes`, `Shrink`, `#N` Node IDs, `#E` Element IDs — preserving exact original sparse solver IDs on `.inp`, `.cdb`, `.msh`, `.geof`/`.ut`, `.fil`, `.frd`), inspect **Mesh Information (SMESH)** entity counts, **Mesh Quality / Controls (SMESH)** (Zero-Python Aspect Ratio, Min/Max Angle, Skewness, Face Area, Free Borders, 1-click **Worst `#ID`** jump + 3D quality coloring), and **Object Browser** group folders (`Groups of Elements`, `Groups of Nodes`, `Groups of Edges`). Click any **ViewCube** face (`±X`, `±Y`, `±Z`, `Iso [6]`) with **`3D` / `2D` Orthographic (`[O]`)**, or use **`Node Info` (`[P]`)**, **`Elem Info` (`[E]`)** (including **Go-to-ID + Focus**), and glowing Node-to-Node **`Measure` (`[M]`)**.
3. **Interactive Walkthrough**: Run **FEM Workbench: Open Quick Start Walkthrough (English)** to launch bundled demo models (`cantilever_beam.vtu`, `gmsh_pipe_flange.py`, `code_aster_demo.export`, `abaqus_bracket.inp`) in one click—even without an open workspace.
4. **Environments & Solvers (Optional, Non-Invasive)**:
   - Restricted workstation without admin rights? Keep **Status Bar → `FEM: Visualizer Mode`** (`femWorkbench.operatingMode = "visualizer-only"`).
   - Need live meshing from `.geo`/`.step`/`.py` scripts, Code_Aster/FEniCSx solver execution, or solid volumetric slicing: run **Setup Local Python & Gmsh (`.venv` — Opt-In)** or pick an existing Conda/venv via **Select FEM Python Environment**.
   - Run **FEniCSx (`Serial` / `MPI` / Docker)**, **Code_Aster (`.export` / Docker `simvia/code_aster:stable` / `run_aster`)**, and **Salome (`.py` → `.med` via Docker `simvia/salome:latest` / `salome -t`)** directly via right-click, CodeLens, or the **FEM Project Explorer** sidebar — with automatic live solver terminal logs, a **Running Job Status Bar** (`Show Live Terminal` / `Stop`), live-polling **Code_Aster Convergence Monitor**, and **automatic side-by-side 3D Viewer opening** of newly generated results (`.rmed`, `.pvd`, `.xdmf`, `.vtu`, `.ut`, `.odb`, `.med`, `.msh`, including nested output subdirectories). Use **FEM Workbench: Configure Solver Runner, Path & Docker Version** (or the Status Bar **Environment Hub**) to browse executables or choose between multiple locally installed Docker/Podman image versions for **Code_Aster**, **Salome**, **FEniCSx**, **Z-set**, **Abaqus**, and **ANSYS**.

---

## Architecture Overview

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ VS Code Extension Host (Runs locally or on Remote SSH Ubuntu Server)    │
│                                                                         │
│  ├── FEM Project Explorer   (fem-workbench.json, meshes, studies, logs) │
│  ├── FEniCSx Runner         (Conda/venv probe, single & MPI execution)  │
│  ├── Code_Aster Runner      (.export runner, .mess -> Problems panel)   │
│  ├── Zero-Python Readers    (.vtu/.pvd/.med/.rmed/.msh/.inp/.cdb/.xdmf) │
│  └── Python Compute Bridge  (.geo/.step/.py meshing, solvers, .bp/.npz, │
│                              solid volumetric slice & VTU export)       │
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
- **Principal Stresses ($\sigma_1, \sigma_2, \sigma_3$), Hydrostatic ($\sigma_m$) & Triaxiality ($\eta$)**: Closed-form 3×3 symmetric stress tensor invariants directly in the Component selector for 4/6/9-component stress fields (auto-detecting Voigt, Code_Aster, and VTK orderings).
- **Smooth Order-2 Curved Surface Subdivision**: One-click **Smooth Order-2** toggle subdividing exterior faces of 2nd-order curved elements (`TRIA6`, `QUAD8`, `QUAD9`, `TET10/C3D10`, `HEX20/C3D20`, `WEDGE15/PE15`, `PYRAMID13`, `HEX27`) using their existing mid-edge/face nodes with zero new vertices.
- **6-Tensor ASME VIII Div.2 Stress Linearization (SCL), Group Surface Integrals, Plot Over Line & Multi-Case Summary CSV**: True 6-component tensor stress linearization ($\sigma_{xx},\sigma_{yy},\sigma_{zz},\sigma_{xy},\sigma_{yz},\sigma_{xz}$) with Membrane ($P_m$), Bending ($P_b$), $\max|P_m + P_b|$, Tresca, and Peak ($F_A, F_B$) SVG overlay + CSV export; **Physical Group Integral Bar** (exact Surface Area, Area-Weighted Mean, $\int f\,dA$, and Nodal Reaction Force Equilibrium $\Sigma F_x, \Sigma F_y, \Sigma F_z$); **Undeformed Ghost** wireframe + `0x`/`1x`/`Auto`/`10x`/`100x` warp presets; **`P98`** outlier clipping & **`±Sym`** colorbar range buttons; **Persistent Global Viewer Preferences** across tabs; **Auto-Reload preserving camera/field state**; **Live 3D Mesh Group IntelliSense** synced into `.comm`/`.inp`/`.py`; **Top-25 Extreme Nodes/Cells Table**; **Split Compare (A/B + Diff B−A)**; **Multi-Case Parametric Summary CSV**; **Modal `~sin(ωt)` Animation**; **4x Ultra-HD Report PNG**; **Technical Report CSV**; and **Zero-Dependency WebM Video Recording**.

### Physics-Based Backend Priority (`Zero-Python` vs `Python`)

At the default setting (`femWorkbench.backendMode = "auto"`), FEM Workbench automatically picks the fastest, safest engine using a non-blocking background capability probe:

| File Group | Condition | Primary Engine (`auto`) | Automatic Fallback |
|---|---|---|---|
| **`.vtu`, `.vtp`, `.vtk`, `.pvtu`** | Effective size `≤ 32 MB` | **Zero-Python (TS)** | — |
| **`.pvd` (Transient)** | Step 0 `≤ 32 MB` | **Zero-Python (TS Lazy)** | Python (if step 0 `> 32 MB`) |
| **`.med`, `.rmed`, `.xdmf/.xmf` (HDF5)** | Effective size incl. `.h5` `> 8 MB` (`> 2 MB` warm) & `h5py` ready | **Python (`h5py` + `numpy`)** | Zero-Python (`h5wasm`) |
| **`.med`, `.rmed`, `.xdmf/.xmf` (HDF5)** | `≤ 8 MB` or no Python | **Zero-Python (`h5wasm`)** | — |
| **`.inp`, `.dat`, `.fil`, `.frd`, `.cdb`, `.msh` (ASCII)** | `> 16 MB` & `numpy` ready | **Python** | Zero-Python (TS) |
| **`.geo`, `.step`, `.iges`, `.py`, `.npz`, `.bp`, Solvers, `Volume Slice`** | Always | **Python / Solver** | Guided setup diagnostic |
| **`.odb`, `.rst`, `.rth`** | Local/SSH Abaqus or `ansys-dpf-core` available | **Python / Vendor Bridge** | Companion `.fil`/`.frd`/`.inp`+`.dat` (Zero-Python) + `odb_to_vtu.py` |

### Code_Aster & FEniCSx Workbench (Clean-Room MIT)
- **`.export` Form Editor**: Bi-directional graphical editor for Code_Aster `.export` studies (parameters `P` + file/unit table `F`, file browser, duplicate logical unit & missing-input validation, one-click Run & Validate).
- **`.comm` Language Support & Study Validator**: 27 clean-room MIT Code_Aster command snippets, hover signatures, **`SignatureHelpProvider`**, **`INCLUDE`/`POURSUITE`** cross-file concept validation, live Python `code_aster.Cata.Commands` catalog extractor (`femWorkbench.extractCodeAsterCatalog`), and `.comm` ↔ `.export` `UNITE` checks.
- **Study Generator**: Command **FEM Workbench: Generate Simulation Study** generates ready-to-run **Code_Aster** (`.comm` + `.export`) or **FEniCSx** (`.py`) templates for Static Elasticity, Modal Analysis, and Steady Thermal problems + `fem-workbench.json`.
- **Execution, Multi-Runtime Adapter & Smart Script Runner**: Runs **Code_Aster**, **Salome**, **FEniCSx (DOLFINx Serial & MPI)**, and **Z-set (`Zrun`)** seamlessly across **Docker / Podman** (recommended — with automatic local image discovery, interactive **Docker Image & Version Picker**, `simvia/code_aster:stable`, `simvia/salome:latest`, `dolfinx/dolfinx:stable`, and Linux `-u uid:gid` ownership preservation), **Native / `.deb` / Conda**, and **Custom Command Templates** (`{file}`, `{stem}`, `{dir}`, `{wslDir}`, `{ranks}` for WSL2 / HPC `module load`). Opens a **Live `.mess` Newton Convergence Monitor** (`RESI_GLOB_RELA`/`MAXI`), routes `.mess` errors/alarms to **Problems**, and auto-opens generated results side-by-side. Opening any `.py` script importing `gmsh`, `salome`, `code_aster`, `dolfinx`, `abaqus`/`odbAccess`, `ansys.mapdl`/`ansys.dpf`, or `Muscat`/`BasicTools`/`zset` displays a 1-click **CodeLens** (`▶ Run ... & Visualize`) and editor toolbar button that runs the script and auto-opens the newest generated mesh or result file beside the editor.

### Z-set (ZéBuLoN) Zero-Python Support
- **`.geof` Meshes & `.ut` / `.utp` Multi-Timestep Results (100% Zero-Python)**: Open Z-set `.geof` meshes (all 1D/2D/3D linear & quadratic elements `c3d4/5/6/8/10/13/15/20`, `c2d3/4/6/8`, `nset`/`elset`/`faset`/`liset`) and `.ut`/`.utp` results (`.node`, `.ctnod`, and Gauss-point `.integ` with auto endianness/precision detection) without installing Z-set or Python. Automatically assembles displacement vector `U`, symmetric 6-component stress/strain tensors (`SIG`, `ETO`, `EIN`), and `SIG_VonMises` — unlocking Principal Stresses (`σ1/σ2/σ3`), Hydrostatic (`σm`), Triaxiality (`η`), and ASME VIII Div.2 Stress Linearization.
- **Conflict-Free Z-set `.inp` & `Zrun` Runner**: Distinguishes Z-set `.inp` (`****calcul`/`****simulate`/`***mesh`) from Abaqus `.inp` (`*NODE`/`*ELEMENT`), surfaces a 1-click `▶ Run Z-set (Zrun) & Visualize` CodeLens & toolbar button (`femWorkbench.zset.runner` supports executables or custom templates), and auto-opens generated `.ut` results beside the editor.

### Gmsh Desktop Studio (Python `gmsh` + `.msh` + `.geo`)
- **Pure-Python `.msh` (v2.2 & v4.1 ASCII/Binary)** + **Live Python `gmsh` Engine**: Open `.msh`, `.geo`, `.step`/`.brep`, or execute Python `gmsh` scripts directly inside VS Code.
- **Interactive Meshing Controls**: Trigger **1D / 2D / 3D** mesh generation, **Refine by Splitting**, **Recombine Quad/Hex**, switch **1st / 2nd Order**, adjust **Mesh Size Factor** & **2D/3D Algorithms**, and export directly to `.med` (with MED >= 5 / Code_Aster MED 4.2 compatibility guard & 1-click Legacy `.msh` v2.2 export for `PRE_GMSH`), `.vtu`, `.msh`, `.inp`, or `.stl`.
- **CAD & Mesh Inspection**: Toggle **CAD Curves** and **CAD Points**, filter **Physical Groups**, and visualize **Mesh Quality (`Quality_SICN`, `Quality_AspectRatio`)** with inverted-element detection.

### Abaqus & ANSYS Support (Transparent & License-Honest)
- **Abaqus `.inp`** (Pure Python, no license needed): Parses `*NODE`, `*ELEMENT`, `*PART`/`*INSTANCE`/`*ASSEMBLY` (including 3D translations/rotations), `*NSET`/`*ELSET` (`GENERATE`), `*MATERIAL`/`*ELASTIC`, attaching `Abaqus_Elset` / `Abaqus_Part` and element quality fields.
- **ANSYS `.cdb` / `.dat`** (Pure Python, no license needed): Parses `NBLOCK`, `EBLOCK`, `CMBLOCK`, `ET` with `ANSYS_MatID`, `ANSYS_ElemType`, and `ANSYS_Component` isolation.
- **Abaqus `.odb` & ANSYS `.rst`/`.rth` Diagnostics**: Closed proprietary binaries cannot be decoded offline without vendor tools (`abaqus python` or `ansys-dpf-core` + license server). Opening them surfaces an explicit diagnostic and conversion guidance instead of failing silently or faking geometry.

### Supported Formats

| Format | Backend | Capabilities |
|---|---|---|
| `.vtu`, `.pvtu` | Pure TS & Python | Unstructured grids (Tet, Hex, Wedge, Pyramid, Quadratic, DOLFINx Lagrange `68..81`, MPI `.pvtu` pieces), outer skin extraction, ASCII / Base64 / Appended + Zlib, Point & Cell fields, auto Von Mises |
| `.vtp` | Pure TS & Python | Surface polydata meshes & scalar/vector fields |
| `.vtk` | Pure TS & Python | Legacy ASCII (and binary via Python) PolyData & UnstructuredGrid |
| `.pvd` | Pure TS & Python | Multi-timestep ParaView collections with animation bar |
| `.msh`, `.geo`, `.py` (gmsh) | Zero-Python (`.msh`) & Python (`gmsh`) | Gmsh Desktop meshing (`1D/2D/3D`, refine, recombine, order, algorithms), Physical Groups, CAD Curves/Points, Quality (`SICN`, `AspectRatio`), export |
| `.geof`, `.ut`, `.utp` | Zero-Python (Pure TS) | Z-set (ZéBuLoN) meshes (`c3d4..c3d20`, `nset`/`elset`/`faset`/`liset`) & multi-timestep `.node`/`.ctnod`/`.integ` results (`U`, `SIG`, `SIG_VonMises`, `σ1/σ2/σ3`, ASME SCL) |
| `.inp`, `.dat`, `.fil`, `.frd` | Zero-Python (TS) & Python | Abaqus parts/assemblies/sets/`*BOUNDARY`/`*CLOAD` + `.dat`/`.fil`/CalculiX `.frd` results, plus conflict-free Z-set `.inp` sniffing |
| `.cdb` | Zero-Python (TS) & Python | ANSYS `NBLOCK`/`EBLOCK`/`CMBLOCK`/`ET` mesh & components |
| `.odb`, `.rst`, `.rth` | 3-Tier Fallback / Diagnostic | Local/Remote-SSH `abaqus python`, companion `.fil`/`.frd` auto-pairing, standalone `odb_to_vtu.py` generator & honest vendor-runtime guidance |
| `.med`, `.rmed` | Zero-Python (WASM HDF5) & Python (`h5py`) | Code_Aster / Salome HDF5 meshes, groups (`FAS`), timesteps (`NDT`/`PDT`), `NOEU`, `ELNO`, and `ELGA` Gauss-point fields |
| `.xdmf`, `.xmf` | Zero-Python (WASM HDF5) & Python (`h5py`) | FEniCSx `XDMFFile` static & temporal collections |
| `.npz` | Python (`numpy`) | Smart inspector distinguishing self-contained mesh+field archives from DOF-vector-only exports |
| `.bp` | Python (`adios2` opt.) | ADIOS2 directory inspector and reader when `adios2` is installed |

---

## Quick Start

### 1. Build Locally from Source

```bash
npm install
npm run check-types
npm run build
```

Open the folder in VS Code and press **F5** (configured in `.vscode/launch.json`) to launch the Extension Development Host with `./examples` loaded. Try opening:
- `examples/cantilever_beam.vtu` (3D hexahedral cantilever beam with `DEPL` displacement warp & `SIGM_VonMises` stress)
- `examples/pressure_vessel.vtp` (cylindrical shell with `Temperature_K`)
- `examples/modal_plate.vtk` (plate vibration mode shape)

### 2. Installing Open-Source FEA Solvers (Gmsh, FEniCSx, Salome, Code_Aster)

FEM Workbench never requires solvers on your local laptop and **never installs packages automatically without your consent**. Pre-existing meshes and results open **100% Zero-Python**. When you want to generate meshes from scripts or run FEA calculations, you can either run **FEM Workbench: Install Open-Source FEA Solver** (`Environment Hub → Install Open-Source Solvers...`) for guided opt-in installation in a visible terminal, or install directly:

| Solver | Docker (macOS / Windows / Linux) | Native / Conda / `.deb` / HPC `.sif` |
|---|---|---|
| **Gmsh** (`.geo` / `.step` / `.py`) | — (native pip wheel is faster) | **1-Click inside VS Code**: `Setup Local Python & Gmsh (.venv — Opt-In)` or `pip install numpy h5py gmsh` |
| **FEniCSx / DOLFINx** (Serial & MPI) | `docker pull dolfinx/dolfinx:stable` | **Conda (macOS/Linux)**: `conda create -n fem-dolfinx -c conda-forge fenics-dolfinx mpich h5py`<br>**Ubuntu `.deb`**: `sudo add-apt-repository ppa:fenics-packages/fenics && sudo apt install fenicsx`<br>**HPC `.sif`**: `apptainer pull dolfinx.sif docker://dolfinx/dolfinx:stable` |
| **Salome** (`.py` → `.med`) | `docker pull --platform linux/amd64 simvia/salome:latest` *(any tag e.g. `:9.16.0` auto-detected)* | Official Linux installer from [salome-platform.org](https://www.salome-platform.org/) |
| **Code_Aster** (`.export` / `.comm` / `.py`) | `docker pull --platform linux/amd64 simvia/code_aster:stable` *(recommended; other official tags: `:18.1.0`, `:17.4.22`, `:oldstable`; any local `*aster*` tag auto-detected)* | Native `run_aster` / `as_run` / `cave` (Linux / WSL2 / HPC) |

- **Choose Paths & Docker Versions**: Open **Status Bar → Environment Hub → Configure Solver Runners, Paths & Docker Versions...** (`FEM Workbench: Configure Solver Runner, Path & Docker Version`) to browse any executable, define a custom HPC/WSL2 template, or pick between multiple locally installed Docker/Podman image tags for **Code_Aster**, **Salome**, **FEniCSx / DOLFINx**, **Z-set**, **Abaqus**, and **ANSYS**.
- **Auto-Discovery**: GUI VS Code automatically probes standard Docker/Podman/Homebrew/Conda paths and discovers installed Conda `dolfinx` environments even when your workspace uses a separate `.venv` for Gmsh.
- **Visualizer-Only Mode**: On restricted corporate laptops without admin rights, switch **Status Bar → `FEM: Visualizer Mode`** (`femWorkbench.operatingMode = "visualizer-only"`) to silence all solver prompts while keeping full Zero-Python 3D visualization active.

#### Docker Quick Tips (Linux / macOS / Windows)
- **Linux**: Add your user to the `docker` group (`sudo usermod -aG docker $USER`, then re-login) or use rootless Podman. FEM Workbench automatically runs Linux Docker containers with `-u uid:gid`, `HOME=/tmp`, `TMPDIR=/tmp`, `USER`, and `LOGNAME` so generated `.rmed`/`.med`/`.vtu`/`.pvd` files remain user-owned (never `root`) and auto-activates Spack (`/opt/activate.sh`) inside `simvia/code_aster:stable`.
- **macOS (Apple Silicon M1–M4)**: `dolfinx/dolfinx:stable` runs natively on `linux/arm64`. For `simvia/code_aster` and `simvia/salome` (`linux/amd64`), FEM Workbench automatically adds `--platform linux/amd64`; enable **Use Rosetta for x86_64/amd64 emulation** in Docker Desktop for best performance.
- **Windows**: Use **Docker Desktop (WSL2 backend)** or Podman. Keep large simulation workspaces on a fast local drive or inside the WSL2 filesystem for best I/O speed.
- **Switching Solver Versions**: Pull any official tag (`simvia/code_aster:18.1.0`, `simvia/salome:9.16.0`, `dolfinx/dolfinx:v0.12.0`) and switch in 1 click via **Configure Solver Runner → Select Local Docker / Podman Image & Version**.
- **No Docker / HPC Clusters**: Use **Native** binaries, **VS Code Remote - SSH**, or a **Custom Command Template** (e.g. `module load code_aster && run_aster {file}`).

| Component | Linux | macOS (Intel / ARM64) | Windows |
|---|---|---|---|
| **Zero-Python Viewer & Editors** (`.vtu`/`.pvtu`/`.vtp`/`.vtk`/`.pvd`/`.med`/`.rmed`/`.msh`/`.geof`/`.ut`/`.inp`/`.cdb`/`.xdmf`) | Native | Native | Native |
| **Python Core (`numpy`, `h5py`) & `gmsh` wheel** | Native | Native | Native |
| **FEniCSx (`dolfinx`)** | Native (`.deb` / `conda` / Docker / `.sif`) | Native (`conda-forge`) or Docker (`arm64`/`amd64`) | Docker, **WSL2 (Ubuntu)**, or **Remote SSH** |
| **Salome & Code_Aster (`salome`, `run_aster`)** | Docker (`simvia/code_aster:stable`, `simvia/salome:latest`) / Native | Docker (`linux/amd64`) or **Remote SSH** | Docker, **WSL2 (Ubuntu)**, or **Remote SSH** |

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

# Real VS Code Electron Extension Host & Kaizen All-Buttons E2E + Benchmarks
npm run test:e2e
npm run test:vscode
npm run test:live-vscode
python3 scripts/verify_capability_matrix.py
python3 scripts/benchmark_large_mesh.py --all
```

### Measured Benchmarks (`scripts/benchmark_large_mesh.py --all`, macOS arm64)

| Benchmark Case | Workload | Elapsed | Key Output |
|---|---|---|---|
| `.vtu` (`cantilever_beam.vtu`) | 425 pts, 256 hex, 288 skin | `0.0024 s` | Skin + `DEPL` + `SIGM_VonMises` |
| `.vtp` (`pressure_vessel.vtp`) | 544 pts, 512 surface | `0.0013 s` | Surface polydata + scalars |
| `.vtk` (`modal_plate.vtk`) | 117 pts, 96 surface | `0.0005 s` | Modal shape + scalars |
| `.inp` (`abaqus_bracket.inp`) | 2 instances, 24 pts | `0.0012 s` | `ELSET`, `NSET`, `*BOUNDARY`/`*CLOAD` |
| `.cdb` (`ansys_beam.cdb`) | 8 pts, 1 hex | `0.0006 s` | `NBLOCK`/`EBLOCK`/`CMBLOCK` |
| Marching-Tetrahedra Slice | 256 hex beam @ `x = 1.0` | `0.0011 s` | `80` solid slice polygons |
| Live `gmsh` 3D (`pipe_flange`) | Dense 13,141 tet4 | `0.4191 s` | `2,343` pts, `600` surface tris |
| Synthetic `.rmed` (`8k` tets) | 8,003 pts, `NOEU`+`ELGA` | `0.0231 s` | Multi-step HDF5 + Gauss cloud |
| Scaling (`50x50x40`) | 100,000 hexes (`13,000` skin, `13,002` compacted pts) | `0.0589 s` skin · `0.0358 s` slice | FWB1 `0.546 MB` → FWBZ `0.163 MB` (`3.35x`) |
| Scaling (`100x100x50`) | 500,000 hexes (`40,000` skin, `40,002` compacted pts) | `0.4061 s` skin · `0.0998 s` slice | FWB1 `1.679 MB` → FWBZ `0.525 MB` (`3.20x`) |
| Scaling (`100x100x100`) | **1,000,000 hexes** (`60,000` skin, `60,002` compacted pts) | `0.9382 s` skin · `0.2141 s` slice | FWB1 `0.0094 s` (`2.519 MB`) → FWBZ `0.1003 s` (**`0.790 MB`**, **`3.19x`**) |

### Verified Against Live Solvers
- **FEniCSx `0.11.0` (Conda) & `0.12.0` (`dolfinx/dolfinx:stable` Docker)**: Verified automatic Conda discovery, single-rank and 2-rank MPI (`mpirun -np 2`) elasticity solve (`fenicsx_demo.py`), Docker execution, `.pvd`/`.pvtu` piece merging, `VTK_LAGRANGE_HEXAHEDRON` (`72`) skinning, `DEPL` extraction, volumetric slice, and `.vtu` export.
- **Salome `9.16.0` (`simvia/salome:latest` Docker)**: Verified automatic local image discovery, headless `salome -t --shutdown-servers=1` Python meshing (`import salome`, `geompy`, `smesh` → `.med`), and automatic 3D Viewer rendering.
- **Code_Aster `18.2.1`** (`local/code-aster:latest` Docker `run_aster`): Verified `DIAGNOSTIC JOB : OK` (`MECA_STATIQUE` + `CALC_CHAMP` `SIGM_ELNO`/`SIGM_ELGA`/`SIEQ_NOEU`/`SIEQ_ELGA`), live `.mess` convergence tail, real `.rmed` `MED_NO_PROFILE_INTERNAL` & `NOE.TE4` reading, slice, `.vtu` conversion, and live extraction of **270 commands** from `code_aster.Cata.Commands`.
- **Gmsh `5.0.0`**: Verified live Python `gmsh` + `.geo` meshing, quality metrics (`Quality_SICN`), CAD topology overlays, and `.med` `ILC=0` + `/FAS` group parsing.

```bash
# Package VSIX for local install
npm run build
npx @vscode/vsce package
```

---

## License

[MIT](LICENSE)
