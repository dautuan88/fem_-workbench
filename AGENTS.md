# FEM Workbench — Agent & Engineering Law

All AI agents and contributors working in `/Volumes/AnhTuanDAU/fem-workbench` MUST read and follow:

1. [Project Rules & Cross-Platform QA Law](.agents/rules/PROJECT_RULES.md)
2. [Kaizen PDCA Pre-Release & Live Verification Law](.agents/rules/KAIZEN_RELEASE_LAW.md)
3. [Chief Engineer Mindset](.agents/rules/CHIEF_ENGINEER_MINDSET.md)

## Non-Negotiable Release Standard (Kaizen Method)

Never tag, package, or publish a release until:
- Every regression discovered in real VS Code or field testing (`REX`) is locked by a permanent unit test + E2E test (**zero repeat defects**).
- All **10 verification gates** pass with exit code `0` after the **final edit** (including `npm run test:live-vscode`, which drives real VS Code + CDP across all WebGL/Gmsh/Form buttons and detects live Docker/FEniCSx solvers).
- Both independent critics (`chief-engineer` -> `APPROVED`, `fem-qa-auditor` -> `PASS`) inspect the final diff and logs.
- **Continuous Post-Release Verification (Never Stop After Publish)**: After publishing to Marketplace, reinstall from Marketplace (`code --install-extension ... --force`), execute the full `FEM_USE_INSTALLED=1 npm run test:live-vscode` suite (covering all buttons, Walkthrough media/actions, public asset URLs, and live solvers), maintain recurring scheduled CI across `ubuntu`, `macos`, and `windows`, and feed every post-release finding straight back into regression tests + the next Kaizen improvement cycle.
