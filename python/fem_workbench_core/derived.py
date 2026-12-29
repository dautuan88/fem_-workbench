"""Structural mechanics derived field computations (Von Mises, principal stresses, magnitude)."""

from __future__ import annotations

from typing import Any, Literal

import numpy as np

TensorOrdering = Literal["auto", "code_aster", "vtk", "voigt", "full9", "plane4"]


def _detect_ordering(num_components: int, component_names: list[str] | None) -> TensorOrdering:
    if num_components == 9:
        return "full9"
    if num_components == 4:
        return "plane4"
    if num_components != 6:
        raise ValueError(f"Expected 4, 6, or 9 stress tensor components, got {num_components}")
    if not component_names or len(component_names) < 6:
        return "vtk"
    upper = [c.strip().upper() for c in component_names[:6]]
    # Code_Aster / Abaqus convention: SIXX, SIYY, SIZZ, SIXY, SIXZ, SIYZ (or S11, S22, S33, S12, S13, S23)
    if upper[4].endswith("XZ") or upper[4].endswith("13") or "SIXZ" in upper[4]:
        return "code_aster"
    # Voigt engineering order: XX, YY, ZZ, YZ, XZ, XY
    if upper[3].endswith("YZ") or "SIYZ" in upper[3]:
        return "voigt"
    # Default VTK 6-component symmetric tensor order: XX, YY, ZZ, XY, YZ, XZ
    return "vtk"


def unpack_stress_components(
    stress: np.ndarray,
    component_names: list[str] | None = None,
    ordering: TensorOrdering = "auto",
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Unpack stress tensor into (sxx, syy, szz, sxy, syz, sxz) respecting component ordering."""
    arr = np.asarray(stress, dtype=np.float64)
    if arr.ndim != 2:
        raise ValueError(f"Stress array must be 2D, got shape {arr.shape}")

    resolved = _detect_ordering(arr.shape[1], component_names) if ordering == "auto" else ordering

    if resolved == "plane4":
        # 2D plane stress / plane strain / axisymmetric: [S11, S22, S33, S12]
        zeros = np.zeros_like(arr[:, 0])
        return arr[:, 0], arr[:, 1], arr[:, 2], arr[:, 3], zeros, zeros
    if resolved == "full9":
        # [XX, XY, XZ, YX, YY, YZ, ZX, ZY, ZZ]
        sxx = arr[:, 0]
        syy = arr[:, 4]
        szz = arr[:, 8]
        sxy = 0.5 * (arr[:, 1] + arr[:, 3])
        sxz = 0.5 * (arr[:, 2] + arr[:, 6])
        syz = 0.5 * (arr[:, 5] + arr[:, 7])
        return sxx, syy, szz, sxy, syz, sxz
    if resolved == "code_aster":
        # [XX, YY, ZZ, XY, XZ, YZ]
        return arr[:, 0], arr[:, 1], arr[:, 2], arr[:, 3], arr[:, 5], arr[:, 4]
    if resolved == "voigt":
        # [XX, YY, ZZ, YZ, XZ, XY]
        return arr[:, 0], arr[:, 1], arr[:, 2], arr[:, 5], arr[:, 3], arr[:, 4]
    if resolved == "vtk":
        # [XX, YY, ZZ, XY, YZ, XZ]
        return arr[:, 0], arr[:, 1], arr[:, 2], arr[:, 3], arr[:, 4], arr[:, 5]
    raise ValueError(f"Unsupported tensor ordering: {resolved}")


def compute_von_mises(
    stress: np.ndarray,
    component_names: list[str] | None = None,
    ordering: TensorOrdering = "auto",
) -> np.ndarray:
    """Compute equivalent von Mises stress from 6- or 9-component Cauchy stress tensor."""
    sxx, syy, szz, sxy, syz, sxz = unpack_stress_components(
        stress, component_names=component_names, ordering=ordering
    )
    vm_sq = 0.5 * ((sxx - syy) ** 2 + (syy - szz) ** 2 + (szz - sxx) ** 2) + 3.0 * (
        sxy**2 + syz**2 + sxz**2
    )
    return np.sqrt(np.maximum(vm_sq, 0.0)).astype(np.float32)


def compute_principal_stresses(
    stress: np.ndarray,
    component_names: list[str] | None = None,
    ordering: TensorOrdering = "auto",
) -> np.ndarray:
    """Compute sorted principal stresses [sigma_1 (max), sigma_2 (mid), sigma_3 (min)]."""
    sxx, syy, szz, sxy, syz, sxz = unpack_stress_components(
        stress, component_names=component_names, ordering=ordering
    )
    n = sxx.shape[0]
    mats = np.zeros((n, 3, 3), dtype=np.float64)
    mats[:, 0, 0] = sxx
    mats[:, 1, 1] = syy
    mats[:, 2, 2] = szz
    mats[:, 0, 1] = mats[:, 1, 0] = sxy
    mats[:, 0, 2] = mats[:, 2, 0] = sxz
    mats[:, 1, 2] = mats[:, 2, 1] = syz
    eigvals = np.linalg.eigvalsh(mats)  # ascending order
    return eigvals[:, ::-1].astype(np.float32)


def compute_vector_magnitude(vectors: np.ndarray) -> np.ndarray:
    """Compute Euclidean magnitude of an (N, K) vector field."""
    arr = np.asarray(vectors, dtype=np.float64)
    if arr.ndim == 1:
        return np.abs(arr).astype(np.float32)
    return np.linalg.norm(arr, axis=1).astype(np.float32)


def append_derived_von_mises(
    fields_dict: dict[str, Any],
    raw_vol_fields: dict[str, np.ndarray] | None,
    warnings: list[str],
    name_keywords: tuple[str, ...] = ("stress", "sigm", "cauchy", "sigma"),
    skip_keywords: tuple[str, ...] = ("mises",),
    suffix: str = "_VonMises",
    comp_label: str = "VonMises",
    default_code_aster_ordering: bool = False,
) -> None:
    """Derive scalar equivalent Von Mises stress for matching 6/9-component tensors if absent."""
    from .schema import FemField

    existing_lower = {k.lower() for k in fields_dict}
    if any(any(sk in k for sk in skip_keywords) for k in existing_lower):
        return
    for fname, fld in list(fields_dict.items()):
        lname = fname.lower()
        if fld.num_components not in (6, 9) or not any(kw in lname for kw in name_keywords):
            continue
        ordering: TensorOrdering = (
            "code_aster" if (default_code_aster_ordering and not fld.component_names) else "auto"
        )
        try:
            vm = compute_von_mises(fld.data, component_names=fld.component_names, ordering=ordering)
            vm_name = f"{fname}{suffix}"
            fields_dict[vm_name] = FemField(
                name=vm_name,
                association=fld.association,
                data=vm,
                component_names=[comp_label],
                unit=fld.unit,
                provenance="derived",
                source_name=fname,
            )
            if raw_vol_fields is not None and fname in raw_vol_fields:
                raw_vol_fields[vm_name] = compute_von_mises(
                    raw_vol_fields[fname],
                    component_names=fld.component_names,
                    ordering=ordering,
                )
        except Exception as exc:
            warnings.append(f"Skipped Von Mises derivation for '{fname}': {exc}")
