"""Vectorized mesh quality metrics (SICN / Scaled Jacobian and Aspect Ratio) for FEM elements."""

from __future__ import annotations

import math
from typing import Iterable

import numpy as np

from .surface import _QUADRATIC_TO_LINEAR_TYPE


_HEX_EDGES = np.array(
    [
        [0, 1], [1, 2], [2, 3], [3, 0],
        [4, 5], [5, 6], [6, 7], [7, 4],
        [0, 4], [1, 5], [2, 6], [3, 7],
    ],
    dtype=np.int64,
)

_HEX_CORNERS = np.array(
    [
        [0, 1, 3, 4], [1, 2, 0, 5], [2, 3, 1, 6], [3, 0, 2, 7],
        [4, 7, 5, 0], [5, 4, 6, 1], [6, 5, 7, 2], [7, 6, 4, 3],
    ],
    dtype=np.int64,
)


def _norm_last(arr: np.ndarray) -> np.ndarray:
    return np.sqrt(np.einsum("...i,...i->...", arr, arr))


def _tet_quality_batch(c_pts: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Vectorized (gamma, aspect_ratio) for (N, 4, 3) tetrahedra."""
    p0, p1, p2, p3 = c_pts[:, 0], c_pts[:, 1], c_pts[:, 2], c_pts[:, 3]
    e01, e02, e03 = p1 - p0, p2 - p0, p3 - p0
    edges = np.stack((e01, e02, e03, p2 - p1, p3 - p1, p3 - p2), axis=1)
    lens = _norm_last(edges)
    lmax = np.max(lens, axis=1)
    lmin = np.min(lens, axis=1)
    sum_sq = np.sum(lens * lens, axis=1)
    det = np.einsum("ni,ni->n", e01, np.cross(e02, e03))
    vol = det / 6.0

    valid = (lmax > 1e-18) & (sum_sq > 1e-24)
    denom = np.where(valid, (np.maximum(sum_sq, 1e-24) ** 1.5) / (6.0 ** 1.5), 1.0)
    gamma = np.where(valid, np.clip((6.0 * math.sqrt(2.0) * vol) / denom, -1.0, 1.0), 0.0)
    ar = np.where(valid, lmax / np.maximum(lmin, 1e-15), 1.0)
    return gamma, ar


def _tri_quality_batch(c_pts: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Vectorized (gamma_2d, aspect_ratio) for (N, 3, 3) triangles."""
    p0, p1, p2 = c_pts[:, 0], c_pts[:, 1], c_pts[:, 2]
    e0, e1, e2 = p1 - p0, p2 - p1, p0 - p2
    a, b, c = _norm_last(e0), _norm_last(e1), _norm_last(e2)
    area = 0.5 * _norm_last(np.cross(e0, -e2))
    sum_sq = a * a + b * b + c * c
    valid = sum_sq > 1e-24
    gamma = np.where(
        valid,
        np.clip((4.0 * math.sqrt(3.0) * area) / np.maximum(sum_sq, 1e-24), 0.0, 1.0),
        0.0,
    )
    s = 0.5 * (a + b + c)
    r_in = area / np.maximum(s, 1e-15)
    lmax = np.maximum(np.maximum(a, b), c)
    ar = np.where(valid, np.minimum(lmax / np.maximum(2.0 * math.sqrt(3.0) * r_in, 1e-15), 1e6), 1.0)
    return gamma, ar


def _quad_quality_batch(c_pts: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Vectorized (scaled_jacobian, aspect_ratio) for (N, 4, 3) quadrilaterals."""
    p0, p1, p2, p3 = c_pts[:, 0], c_pts[:, 1], c_pts[:, 2], c_pts[:, 3]
    edges = np.stack((p1 - p0, p2 - p1, p3 - p2, p0 - p3), axis=1)
    lens = _norm_last(edges)
    lmax = np.max(lens, axis=1)
    lmin = np.min(lens, axis=1)
    u = np.stack((p1 - p0, p2 - p1, p3 - p2, p0 - p3), axis=1)
    v = np.stack((p3 - p0, p0 - p1, p1 - p2, p2 - p3), axis=1)
    nu = _norm_last(u)
    nv = _norm_last(v)
    denom = nu * nv
    sines = np.where(denom > 1e-24, _norm_last(np.cross(u, v)) / np.maximum(denom, 1e-24), 0.0)
    valid = lmax > 1e-18
    q = np.where(valid, np.min(sines, axis=1), 0.0)
    ar = np.where(valid, lmax / np.maximum(lmin, 1e-15), 1.0)
    return q, ar


def _hex_quality_batch(c_pts: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Vectorized (scaled_jacobian, aspect_ratio) for (N, 8, 3) hexahedra."""
    elens = _norm_last(c_pts[:, _HEX_EDGES[:, 1]] - c_pts[:, _HEX_EDGES[:, 0]])
    ar = np.max(elens, axis=1) / np.maximum(np.min(elens, axis=1), 1e-15)
    c = c_pts[:, _HEX_CORNERS[:, 0]]
    v1 = c_pts[:, _HEX_CORNERS[:, 1]] - c
    v2 = c_pts[:, _HEX_CORNERS[:, 2]] - c
    v3 = c_pts[:, _HEX_CORNERS[:, 3]] - c
    denom = _norm_last(v1) * _norm_last(v2) * _norm_last(v3)
    det = np.einsum("nci,nci->nc", v1, np.cross(v2, v3))
    jvals = np.where(denom > 1e-24, det / np.maximum(denom, 1e-24), 0.0)
    return np.min(jvals, axis=1), ar


def compute_element_qualities(
    points: np.ndarray,
    cells: Iterable[tuple[int, np.ndarray | list[int]]],
) -> dict[str, object]:
    """Compute per-cell quality arrays (Quality_SICN, Quality_AspectRatio) and summary stats."""
    pts = np.asarray(points, dtype=np.float64)
    seq = cells if isinstance(cells, (list, tuple)) else list(cells)
    n_cells = len(seq)
    sicn_arr = np.ones((n_cells,), dtype=np.float32)
    ar_arr = np.ones((n_cells,), dtype=np.float32)
    if n_cells == 0 or pts.size == 0:
        return {
            "sicn": sicn_arr,
            "aspect_ratio": ar_arr,
            "stats": {
                "sicnMin": 0.0,
                "sicnMean": 0.0,
                "sicnMax": 0.0,
                "aspectRatioMax": 1.0,
                "invertedCount": 0,
            },
        }

    buckets: dict[int, tuple[list[int], list[Any]]] = {}
    for idx, (ctype, raw_nodes) in enumerate(seq):
        base = _QUADRATIC_TO_LINEAR_TYPE.get(int(ctype), int(ctype))
        if base in (5, 8, 9, 10, 11, 12, 13, 14):
            b_idx, b_nodes = buckets.setdefault(base, ([], []))
            b_idx.append(idx)
            b_nodes.append(raw_nodes)

    for base, (idxs, node_rows) in buckets.items():
        min_req = 3 if base == 5 else (4 if base in (8, 9, 10) else (8 if base in (11, 12) else 5))
        valid_pairs = [(gi, row[:min_req]) for gi, row in zip(idxs, node_rows) if len(row) >= min_req]
        if not valid_pairs:
            continue
        v_idx = np.asarray([p[0] for p in valid_pairs], dtype=np.int64)
        conn_mat = np.asarray([p[1] for p in valid_pairs], dtype=np.int64)
        if base == 8:
            conn_mat = conn_mat[:, [0, 1, 3, 2]]
        elif base == 11:
            conn_mat = conn_mat[:, [0, 1, 3, 2, 4, 5, 7, 6]]

        c_pts = pts[conn_mat]
        if base == 5:
            q, ar = _tri_quality_batch(c_pts)
        elif base in (8, 9):
            q, ar = _quad_quality_batch(c_pts)
        elif base == 10:
            q, ar = _tet_quality_batch(c_pts)
        elif base in (11, 12):
            q, ar = _hex_quality_batch(c_pts)
        else:
            ring = [(0, 1), (1, 2), (2, 0)] if base == 13 else [(0, 1), (1, 2), (2, 3), (3, 0)]
            p_arr = np.array(ring, dtype=np.int64)
            elens = _norm_last(c_pts[:, p_arr[:, 1]] - c_pts[:, p_arr[:, 0]])
            ar = np.max(elens, axis=1) / np.maximum(np.min(elens, axis=1), 1e-15)
            q = np.clip(1.0 / np.maximum(ar, 1e-12), 0.01, 1.0)

        sicn_arr[v_idx] = q.astype(np.float32)
        ar_arr[v_idx] = ar.astype(np.float32)

    inverted_count = int(np.count_nonzero(sicn_arr < 0.0))
    return {
        "sicn": sicn_arr,
        "aspect_ratio": ar_arr,
        "stats": {
            "sicnMin": float(np.min(sicn_arr)) if sicn_arr.size else 0.0,
            "sicnMean": float(np.mean(sicn_arr)) if sicn_arr.size else 0.0,
            "sicnMax": float(np.max(sicn_arr)) if sicn_arr.size else 0.0,
            "aspectRatioMax": float(np.max(ar_arr)) if ar_arr.size else 1.0,
            "invertedCount": inverted_count,
        },
    }
