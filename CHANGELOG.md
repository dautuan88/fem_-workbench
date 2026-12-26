# Changelog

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
