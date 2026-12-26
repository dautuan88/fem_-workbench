"""Vectorized mesh quality metrics (SICN / Scaled Jacobian and Aspect Ratio) for FEM elements."""

from __future__ import annotations

import math
from typing import Iterable

import numpy as np

from .surface import _QUADRATIC_TO_LINEAR_TYPE


def _tet_quality(p0: np.ndarray, p1: np.ndarray, p2: np.ndarray, p3: np.ndarray) -> tuple[float, float]:
    """Return (SICN_like_gamma, aspect_ratio) for a tetrahedron."""
    e01 = p1 - p0
    e02 = p2 - p0
    e03 = p3 - p0
    e12 = p2 - p1
    e13 = p3 - p1
    e23 = p3 - p2

    det = float(np.dot(e01, np.cross(e02, e03)))
    vol = det / 6.0
    lens = [
        float(np.linalg.norm(e01)),
        float(np.linalg.norm(e02)),
        float(np.linalg.norm(e03)),
        float(np.linalg.norm(e12)),
        float(np.linalg.norm(e13)),
        float(np.linalg.norm(e23)),
    ]
    lmax = max(lens)
    lmin = min(lens)
    if lmax <= 1e-18:
        return 0.0, 1.0

    # Normalized tetrahedral gamma in [-1, 1] (1.0 for regular tetrahedron, negative if inverted)
    sum_sq = sum(x * x for x in lens)
    if sum_sq <= 1e-24:
        return 0.0, 1.0
    denom = sum_sq ** 1.5
    gamma = (6.0 * math.sqrt(2.0) * vol) / (denom / (6.0 ** 1.5)) if denom > 0 else 0.0
    # Clamp gamma cleanly to [-1, 1]
    gamma = max(-1.0, min(1.0, gamma))
    ar = lmax / max(lmin, 1e-15)
    return gamma, ar


def _tri_quality(p0: np.ndarray, p1: np.ndarray, p2: np.ndarray) -> tuple[float, float]:
    """Return (gamma_2d, aspect_ratio) for a triangle."""
    e0 = p1 - p0
    e1 = p2 - p1
    e2 = p0 - p2
    a = float(np.linalg.norm(e0))
    b = float(np.linalg.norm(e1))
    c = float(np.linalg.norm(e2))
    area = 0.5 * float(np.linalg.norm(np.cross(e0, -e2)))
    sum_sq = a * a + b * b + c * c
    if sum_sq <= 1e-24:
        return 0.0, 1.0
    gamma = max(0.0, min(1.0, (4.0 * math.sqrt(3.0) * area) / sum_sq))
    s = 0.5 * (a + b + c)
    r_in = area / max(s, 1e-15)
    lmax = max(a, b, c)
    ar = lmax / max(2.0 * math.sqrt(3.0) * r_in, 1e-15)
    return gamma, min(ar, 1e6)


def _quad_quality(p0: np.ndarray, p1: np.ndarray, p2: np.ndarray, p3: np.ndarray) -> tuple[float, float]:
    """Return (scaled_jacobian, aspect_ratio) for a quadrilateral."""
    edges = [p1 - p0, p2 - p1, p3 - p2, p0 - p3]
    lens = [float(np.linalg.norm(e)) for e in edges]
    lmax = max(lens)
    lmin = min(lens)
    if lmax <= 1e-18:
        return 0.0, 1.0
    # Average corner sin(angle) as scaled Jacobian proxy
    corners = [
        (p1 - p0, p3 - p0),
        (p2 - p1, p0 - p1),
        (p3 - p2, p1 - p2),
        (p0 - p3, p2 - p3),
    ]
    vals = []
    for u, v in corners:
        nu = float(np.linalg.norm(u))
        nv = float(np.linalg.norm(v))
        if nu * nv <= 1e-24:
            vals.append(0.0)
        else:
            vals.append(float(np.linalg.norm(np.cross(u, v))) / (nu * nv))
    return min(vals), lmax / max(lmin, 1e-15)


def compute_element_qualities(
    points: np.ndarray,
    cells: Iterable[tuple[int, np.ndarray | list[int]]],
) -> dict[str, object]:
    """Compute per-cell quality arrays (Quality_SICN, Quality_AspectRatio) and summary stats."""
    pts = np.asarray(points, dtype=np.float64)
    sicn_list: list[float] = []
    ar_list: list[float] = []
    inverted_count = 0

    for ctype, raw_nodes in cells:
        base = _QUADRATIC_TO_LINEAR_TYPE.get(int(ctype), int(ctype))
        nodes = [int(v) for v in raw_nodes]
        q = 1.0
        ar = 1.0
        if base == 5 and len(nodes) >= 3:
            q, ar = _tri_quality(pts[nodes[0]], pts[nodes[1]], pts[nodes[2]])
        elif base in (8, 9) and len(nodes) >= 4:
            order = (nodes[0], nodes[1], nodes[3], nodes[2]) if base == 8 else tuple(nodes[:4])
            q, ar = _quad_quality(pts[order[0]], pts[order[1]], pts[order[2]], pts[order[3]])
        elif base == 10 and len(nodes) >= 4:
            q, ar = _tet_quality(pts[nodes[0]], pts[nodes[1]], pts[nodes[2]], pts[nodes[3]])
        elif base in (11, 12) and len(nodes) >= 8:
            # Evaluate 8 corner tetrahedra / edge aspect ratio for hexahedron
            h = (
                [nodes[0], nodes[1], nodes[3], nodes[2], nodes[4], nodes[5], nodes[7], nodes[6]]
                if base == 11
                else nodes[:8]
            )
            edge_pairs = [
                (0, 1), (1, 2), (2, 3), (3, 0),
                (4, 5), (5, 6), (6, 7), (7, 4),
                (0, 4), (1, 5), (2, 6), (3, 7),
            ]
            elens = [float(np.linalg.norm(pts[h[b]] - pts[h[a]])) for a, b in edge_pairs]
            ar = max(elens) / max(min(elens), 1e-15)
            # Corner scaled Jacobians
            corners = [
                (0, 1, 3, 4), (1, 2, 0, 5), (2, 3, 1, 6), (3, 0, 2, 7),
                (4, 7, 5, 0), (5, 4, 6, 1), (6, 5, 7, 2), (7, 6, 4, 3),
            ]
            jvals = []
            for c, a1, a2, a3 in corners:
                v1 = pts[h[a1]] - pts[h[c]]
                v2 = pts[h[a2]] - pts[h[c]]
                v3 = pts[h[a3]] - pts[h[c]]
                n1, n2, n3 = float(np.linalg.norm(v1)), float(np.linalg.norm(v2)), float(np.linalg.norm(v3))
                if n1 * n2 * n3 <= 1e-24:
                    jvals.append(0.0)
                else:
                    jvals.append(float(np.dot(v1, np.cross(v2, v3))) / (n1 * n2 * n3))
            q = min(jvals)
        elif base in (13, 14) and len(nodes) >= 5:
            # Edge aspect ratio for wedge/pyramid
            pairs = [(i, (i + 1) % 3) for i in range(3)] if base == 13 else [(i, (i + 1) % 4) for i in range(4)]
            elens = [float(np.linalg.norm(pts[nodes[b]] - pts[nodes[a]])) for a, b in pairs]
            ar = max(elens) / max(min(elens), 1e-15)
            q = max(0.01, min(1.0, 1.0 / ar))

        if q < 0.0:
            inverted_count += 1
        sicn_list.append(q)
        ar_list.append(ar)

    sicn_arr = np.asarray(sicn_list, dtype=np.float32)
    ar_arr = np.asarray(ar_list, dtype=np.float32)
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
