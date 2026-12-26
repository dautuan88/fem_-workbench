---
name: kaizen-release-gate
description: >-
  Kaizen PDCA pre-release verification and REX regression-lock workflow for VS Code extensions and FEM Workbench releases. Use before cutting any version bump, tag, GitHub release, or Marketplace publish, or whenever turning live IDE/field REX bugs into permanent automated tests.
---

# Kaizen Release Gate Skill

Follow this continuous-improvement (**Kaizen / PDCA**) gate on every release so defects caught in live VS Code or field use (`REX`) become permanent automated checks and never recur.

## 1. Check & Harden Version Parity
- Verify identical version `X.Y.Z` across:
  - `package.json`
  - `python/pyproject.toml`
  - `python/fem_workbench_core/__init__.py`
  - `CHANGELOG.md` (with accurate release notes)
  - `README.md` (English docs, screenshots, `media/demo.gif`, and video link up to date)
- Remove any stale `*.vsix` or macOS AppleDouble `._*` files (`find . -maxdepth 4 -name '._*' -delete`).

## 2. Run the 10-Gate Verification Sequence (Post-Final-Edit)
From `/Volumes/AnhTuanDAU/fem-workbench`:

```bash
npm run check-types && \
npm run build && \
npm run test:ts && \
npm run test:py && \
npm run test:e2e && \
npm run test:vscode && \
npm run test:live-vscode && \
.venv/bin/python scripts/verify_capability_matrix.py && \
.venv/bin/python scripts/benchmark_large_mesh.py --all && \
npx @vscode/vsce package --no-dependencies -o /tmp/fem-workbench-check.vsix && \
rm -f /tmp/fem-workbench-check.vsix
```

- On machines with Docker Code_Aster (`local/code-aster:latest`) and FEniCSx (`dolfinx` + `mpirun`), run `FEM_REQUIRE_LIVE_SOLVERS=1 npm run test:live-vscode` so real solver tasks are strictly asserted inside VS Code.
- Visually inspect rendered WebGL & VS Code screenshots before shipping UI/doc updates.

## 3. REX-to-Regression Rule
If ANY bug surfaces during live VS Code testing or production usage:
1. Do **not** patch blindly; inspect root cause across `win32`/`darwin`/`linux`.
2. Add a unit test + live VS Code assertion locking that exact scenario.
3. Re-run the complete 10-Gate sequence from scratch.

## 4. Dual Independent Audit, Continuous Release & Post-Publish Live E2E Loop
Never stop verification at `vsce publish` or a quick smoke check:
1. Request post-final-edit independent sign-offs from **`chief-engineer`** (`APPROVED`) and **`fem-qa-auditor`** (`PASS`).
2. Commit cleanly (`git status --short` clean) -> push `main` -> wait for 3-OS CI (`windows-latest`, `macos-latest`, `ubuntu-latest`) green.
3. Create annotated tag `vX.Y.Z` -> create GitHub Release -> watch `Publish Extension` OIDC workflow succeed (`Published ... vX.Y.Z.`).
4. Wait for Visual Studio Marketplace gallery API (`npx vsce show dautuan88.fem-workbench --json`) to report `latest === "X.Y.Z"` and `flags === 1`.
5. **Mandatory Post-Release Full Live E2E on Marketplace Build**: Run `"code" --install-extension dautuan88.fem-workbench --force` and execute `FEM_USE_INSTALLED=1 FEM_REQUIRE_LIVE_SOLVERS=1 FEM_VERIFY_PUBLIC_MEDIA=1 npm run test:live-vscode` directly against the public Marketplace install (all buttons, Walkthrough DOM/images/command links, public `demo.gif`/`demo.mp4`/screenshots `HTTP 200`, and live solvers).
6. **Continuous Improvement Feedback**: Keep scheduled nightly 3-OS CI active and feed every post-release REX observation directly into Section 3 (**REX-to-Regression Rule**) and the next Kaizen patch cycle.
