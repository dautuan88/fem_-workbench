# FEM Workbench — Agent & Engineering Law

All AI agents and contributors working in `/Volumes/AnhTuanDAU/fem-workbench` MUST read and follow:

1. [Project Rules & Cross-Platform QA Law](.agents/rules/PROJECT_RULES.md)
2. [Kaizen PDCA Pre-Release & Live Verification Law](.agents/rules/KAIZEN_RELEASE_LAW.md)
3. [Chief Engineer Mindset](.agents/rules/CHIEF_ENGINEER_MINDSET.md)

## Non-Negotiable Release Standard (Kaizen Method)

Never tag, package, or publish a release until:
- Every regression discovered in real VS Code or field testing (`REX`) is locked by a permanent unit test + E2E test (**zero repeat defects**).
- All **10 verification gates** pass with exit code `0` after the **final edit** (including **detailed step-by-step** `FEM_REQUIRE_LIVE_SOLVERS=1 npm run test:live-vscode` with numbered `[STEP k/N]` audit logs + elapsed ms + visual screenshot inspection — never a rushed black-box pass — testing **every newly added or modified feature end-to-end in real Electron VS Code** via cold-start activation, real CDP mouse clicks on buttons/CodeLens/Editor Title Bar, preference persistence, live 3D-to-editor IntelliSense, real task execution + auto-open viewer, and **live FEA solver runs for Code_Aster Docker (`DIAGNOSTIC JOB : OK`), FEniCSx/DOLFINx (Serial + MPI), and Gmsh**; explicitly disclose any commercial solver binary such as Z-set `Zrun`/Abaqus/ANSYS/Salome not installed on the host).
- Both independent critics (`chief-engineer` -> `APPROVED`, `fem-qa-auditor` -> `PASS`) inspect the final diff and logs.
- **150s Heartbeat & LTS Compatibility Matrix**: Monitor CI, Marketplace validation, and solver jobs in **`<= 150s` watchdog intervals** (never hang silently), and keep `ubuntu-latest`, `ubuntu-22.04` (Python `3.10` + VS Code `1.96.0` floor), `macos-latest`, and `windows-latest` green.
- **Continuous Post-Release Verification (Never Stop After Publish)**: After publishing to Marketplace, reinstall from Marketplace (`code --install-extension ... --force`), execute the full `FEM_USE_INSTALLED=1 npm run test:live-vscode` suite (covering all buttons, Walkthrough media/actions, public asset URLs, and live solvers), maintain recurring scheduled CI across `ubuntu`, `macos`, and `windows`, and feed every post-release finding straight back into regression tests + the next Kaizen improvement cycle.
