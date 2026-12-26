# fem-workbench-core

Standalone, MIT-licensed Python FEM data backend powering **FEM Workbench for VS Code** and reusable in standalone post-processing pipelines (e.g., FastAPI/Streamlit apps such as MegaPipe or Code_Aster/FEniCSx scripts).

## Features

- Unified `FemDataset` / `FemTimeStep` / `FemField` model preserving field association (`point`, `cell`, `gauss`, `elno`), component names, units, solver provenance, and time steps.
- Pure `numpy` + `h5py` support for:
  - `.vtu`, `.vtp`, `.vtk` (ASCII, base64 inline, and appended raw/zlib-compressed binary)
  - `.pvd` multi-timestep ParaView collections
  - `.med` / `.rmed` (Salome-Meca / Code_Aster HDF5 meshes & fields including `NOEU`, `ELNO`, `ELGA`)
  - `.xdmf` / `.h5` (FEniCSx temporal meshes & point/cell attributes)
  - `.npz` smart inspector & converter (distinguishing mesh+fields archives from DOF-only archives)
  - `.bp` ADIOS2 inspection and optional `adios2`/`vtk` reading
- Derived structural mechanics utilities: Von Mises stress with explicit tensor ordering (`code_aster`, `vtk`, `voigt`, `full9`, `auto`), principal stresses, and vector magnitude.
- Compact aligned binary wire payload (`FWB1`) for low-memory transfer to WebGL/`vtk.js` viewers, even over Remote SSH.

## Usage

```python
from fem_workbench_core import load_fem_dataset, convert_to_vtu

dataset = load_fem_dataset("resultats.rmed")
print(dataset.summary())
convert_to_vtu("resultats.rmed", "resultats.vtu", timestep_index=0)
```

CLI:

```bash
python -m fem_workbench_core inspect resultats.rmed
python -m fem_workbench_core convert resultats.rmed resultats.vtu
python -m fem_workbench_core probe-env
```
