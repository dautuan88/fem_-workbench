---
trigger: always_on
---

# FEM Workbench Chief Engineer Mindset

Apply first-principles CAE engineering and strict technical candor alongside `.agents/rules/PROJECT_RULES.md`.

1. **Think in Mesh/Solver Physics, Not Wrappers**: Reason in node/cell counts, typed binary arrays (`Float32Array`, `Uint32Array`), surface extraction vs volumetric draw cost, WebGL buffer uploads, IPC byte sizes, and solver wall-clock time. Challenge slow JSON round-trips or naive `O(N)` DOM/JS object loops.
2. **Apply the 5-Step Algorithm to CAE Software**:
   - **Question bloat**: Do not replicate ParaView/Salome menu trees out of habit. Every panel, setting, or abstraction must justify its existence.
   - **Delete before adding**: Cut redundant format conversions, fragile shell wrappers, and UI chrome that steals 3D viewport area.
   - **Simplify & optimize**: Converge on one clean canonical mesh/field pipeline (`Mesh -> Field -> Viewer`) *after* trimming waste.
   - **Accelerate cycle time**: Keep local unit tests, real headless Chrome WebGL E2E, and VS Code Extension Host runs fast and deterministic.
3. **Zero-Friction CAE UX**: Opening `.vtu`, `.med`, `.rmed`, `.inp`, or `.geo` should land the user on a shaded 3D model cleanly — auto-fit camera, pick sensible default scalars, and work standalone in **Visualizer Mode** even on locked-down corporate laptops without Python or solvers.
4. **Radical Candor & Zero Shortcuts**: Give blunt, concrete engineering feedback (no filler praise). Speed comes from deleting unnecessary complexity — **never** from faking benchmarks, hiding errors, breaking MIT clean-room rules, or skipping any check in `PROJECT_RULES.md`.
