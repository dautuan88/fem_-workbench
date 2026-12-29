/**
 * Standalone, zero-dependency Abaqus Python (.odb -> .vtu / .pvd) converter script generator.
 * Compatible with both legacy Abaqus Python 2.7 and modern Abaqus Python 3.x (no numpy/vtk/pip required).
 * Runs headlessly via `abaqus python odb_to_vtu.py <model.odb>` (no Abaqus/CAE GUI license token needed).
 */
export function buildStandaloneOdbToVtuScript(): string {
  return `#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
FEM Workbench — Standalone Abaqus .odb -> .vtu / .pvd Converter (Zero External Dependencies)
Compatible with Abaqus Python 2.7 and Python 3.x (runs headlessly without CAE GUI license).

Usage:
    abaqus python odb_to_vtu.py path/to/model.odb [output_dir]

Outputs:
    <output_dir>/<model>.pvd           (ParaView / FEM Workbench multi-step index)
    <output_dir>/<model>_step*.vtu     (VTK UnstructuredGrid XML per frame, Zero-Python readable)
"""
from __future__ import print_function, division

import math
import os
import re
import sys
from xml.sax.saxutils import escape as xml_escape

try:
    from odbAccess import openOdb
except ImportError:
    sys.stderr.write(
        "ERROR: 'odbAccess' not found. Run this script with Abaqus Python:\\n"
        "    abaqus python odb_to_vtu.py path/to/model.odb\\n"
    )
    sys.exit(2)


def _xml_attr(s):
    return xml_escape(str(s), {'"': "&quot;", "'": "&apos;"})


def _map_abaqus_to_vtk(etype_raw):
    et = str(etype_raw).strip().upper()
    if et.startswith(("C3D4", "DC3D4")):
        return (10, 4)
    if et.startswith(("C3D10", "DC3D10")):
        return (24, 10)
    if et.startswith(("C3D5", "DC3D5")):
        return (14, 5)
    if et.startswith(("C3D6", "DC3D6", "SC6", "COH3D6", "GK3D6")):
        return (13, 6)
    if et.startswith(("C3D15", "DC3D15")):
        return (26, 15)
    if et.startswith(("C3D8", "DC3D8", "SC8", "COH3D8", "GK3D8", "CCL12", "EC3D8")):
        return (12, 8)
    if et.startswith(("C3D20", "DC3D20", "CCL24")):
        return (25, 20)
    if et.startswith(("S3", "STRI3", "M3D3", "R3D3", "CPE3", "CPS3", "CAX3", "CPEG3", "DC2D3")):
        return (5, 3)
    if et.startswith(("S6", "STRI6", "M3D6", "CPE6", "CPS6", "CAX6", "CPEG6", "DC2D6")):
        return (22, 6)
    if et.startswith(("S4", "M3D4", "R3D4", "CPE4", "CPS4", "CAX4", "CPEG4", "DC2D4", "COH2D4")):
        return (9, 4)
    if et.startswith(("S8", "M3D8", "CPE8", "CPS8", "CAX8", "CPEG8", "DC2D8")):
        return (23, 8)
    if et.startswith(("B31", "B21", "T3D2", "T2D2", "PIPE31", "PIPE21", "CONN3D2", "SPRINGA")):
        return (3, 2)
    if et.startswith(("B32", "B22", "T3D3", "T2D3", "PIPE32", "PIPE22")):
        return (21, 3)
    return None


def _normalize_collapsed(vtype, conn):
    uniq = []
    for n in conn:
        if n not in uniq:
            uniq.append(n)
    if vtype == 12 and len(conn) == 8 and len(uniq) < 8:
        if len(uniq) == 4:
            return (10, uniq)
        if len(uniq) == 5:
            counts = {}
            for n in conn:
                counts[n] = counts.get(n, 0) + 1
            apex = None
            for n in uniq:
                if counts[n] > 1:
                    apex = n
                    break
            if apex is not None:
                base = [n for n in uniq if n != apex]
                return (14, base + [apex])
            return (14, uniq)
        if len(uniq) == 6:
            return (13, uniq)
    if vtype == 13 and len(conn) == 6 and len(uniq) == 4:
        return (10, uniq)
    if vtype == 9 and len(conn) == 4 and len(uniq) == 3:
        return (5, uniq)
    return (vtype, conn)


def _von_mises(vals):
    n = len(vals)
    if n >= 6:
        s11, s22, s33, s12, s13, s23 = vals[0], vals[1], vals[2], vals[3], vals[4], vals[5]
        vm2 = 0.5 * ((s11 - s22) ** 2 + (s22 - s33) ** 2 + (s33 - s11) ** 2) + 3.0 * (
            s12 * s12 + s13 * s13 + s23 * s23
        )
        return math.sqrt(max(0.0, vm2))
    if n == 4:
        s11, s22, s33, s12 = vals[0], vals[1], vals[2], vals[3]
        vm2 = 0.5 * ((s11 - s22) ** 2 + (s22 - s33) ** 2 + (s33 - s11) ** 2) + 3.0 * (s12 * s12)
        return math.sqrt(max(0.0, vm2))
    return 0.0


def _write_vtu(out_path, points, cells, cell_types, point_fields, cell_fields):
    n_pts = len(points)
    n_cells = len(cells)
    with open(out_path, "w") as fh:
        fh.write('<?xml version="1.0"?>\\n')
        fh.write('<VTKFile type="UnstructuredGrid" version="0.1" byte_order="LittleEndian">\\n')
        fh.write("  <UnstructuredGrid>\\n")
        fh.write('    <Piece NumberOfPoints="%d" NumberOfCells="%d">\\n' % (n_pts, n_cells))

        fh.write("      <Points>\\n")
        fh.write('        <DataArray type="Float32" NumberOfComponents="3" format="ascii">\\n')
        for p in points:
            fh.write("%.7g %.7g %.7g\\n" % (p[0], p[1], p[2]))
        fh.write("        </DataArray>\\n")
        fh.write("      </Points>\\n")

        fh.write("      <Cells>\\n")
        fh.write('        <DataArray type="Int32" Name="connectivity" format="ascii">\\n')
        for c in cells:
            fh.write(" ".join(str(idx) for idx in c) + "\\n")
        fh.write("        </DataArray>\\n")
        fh.write('        <DataArray type="Int32" Name="offsets" format="ascii">\\n')
        off = 0
        offs = []
        for c in cells:
            off += len(c)
            offs.append(str(off))
        fh.write(" ".join(offs) + "\\n")
        fh.write("        </DataArray>\\n")
        fh.write('        <DataArray type="UInt8" Name="types" format="ascii">\\n')
        fh.write(" ".join(str(t) for t in cell_types) + "\\n")
        fh.write("        </DataArray>\\n")
        fh.write("      </Cells>\\n")

        if point_fields:
            fh.write("      <PointData>\\n")
            for fname, (ncomp, arr) in sorted(point_fields.items()):
                fh.write(
                    '        <DataArray type="Float32" Name="%s" NumberOfComponents="%d" format="ascii">\\n'
                    % (_xml_attr(fname), ncomp)
                )
                for row in arr:
                    fh.write(" ".join("%.7g" % v for v in row) + "\\n")
                fh.write("        </DataArray>\\n")
            fh.write("      </PointData>\\n")

        if cell_fields:
            fh.write("      <CellData>\\n")
            for fname, (ncomp, arr) in sorted(cell_fields.items()):
                fh.write(
                    '        <DataArray type="Float32" Name="%s" NumberOfComponents="%d" format="ascii">\\n'
                    % (_xml_attr(fname), ncomp)
                )
                for row in arr:
                    fh.write(" ".join("%.7g" % v for v in row) + "\\n")
                fh.write("        </DataArray>\\n")
            fh.write("      </CellData>\\n")

        fh.write("    </Piece>\\n")
        fh.write("  </UnstructuredGrid>\\n")
        fh.write("</VTKFile>\\n")


def convert_odb_to_vtu(odb_path, out_dir=None):
    odb_path = os.path.abspath(odb_path)
    if out_dir is None:
        out_dir = os.path.dirname(odb_path)
    if not os.path.isdir(out_dir):
        os.makedirs(out_dir)

    stem = os.path.splitext(os.path.basename(odb_path))[0]
    odb = openOdb(path=odb_path, readOnly=True)
    try:
        points = []
        node_map = {}  # (inst_name_upper, node_label) -> global_pt_idx
        cells = []
        cell_types = []
        elem_map = {}  # (inst_name_upper, elem_label) -> global_cell_idx

        for inst_name, inst in sorted(odb.rootAssembly.instances.items()):
            inst_key = str(inst_name).upper()
            for nd in inst.nodes:
                c = nd.coordinates
                x = float(c[0]) if len(c) > 0 else 0.0
                y = float(c[1]) if len(c) > 1 else 0.0
                z = float(c[2]) if len(c) > 2 else 0.0
                node_map[(inst_key, int(nd.label))] = len(points)
                points.append((x, y, z))

            for el in inst.elements:
                spec = _map_abaqus_to_vtk(el.type)
                if spec is None:
                    continue
                vtype, exp_n = spec
                conn = []
                ok = True
                for lbl in el.connectivity[:exp_n]:
                    gi = node_map.get((inst_key, int(lbl)))
                    if gi is None:
                        ok = False
                        break
                    conn.append(gi)
                if not ok or len(conn) < exp_n:
                    continue
                vtype, conn = _normalize_collapsed(vtype, conn)
                elem_map[(inst_key, int(el.label))] = len(cells)
                cells.append(conn)
                cell_types.append(vtype)

        if not points or not cells:
            raise RuntimeError("No supported nodes/elements extracted from ODB: %s" % odb_path)

        pvd_entries = []
        global_time_offset = 0.0
        frame_counter = 0

        for step_name, step in odb.steps.items():
            safe_step = re.sub(r"[^A-Za-z0-9_.-]+", "_", str(step_name))
            step_max_time = 0.0
            for f_idx, frame in enumerate(step.frames):
                f_time = float(getattr(frame, "frameValue", f_idx))
                if f_time > step_max_time:
                    step_max_time = f_time
                total_time = global_time_offset + f_time

                point_fields = {}
                cell_fields = {}

                for fo_name, fo in frame.fieldOutputs.items():
                    vals = getattr(fo, "values", None)
                    if not vals:
                        continue
                    sample = vals[0]
                    ncomp = 0
                    for sv in vals:
                        d0 = getattr(sv, "data", None)
                        if d0 is None:
                            continue
                        nc = len(d0) if hasattr(d0, "__len__") else 1
                        if nc > ncomp:
                            ncomp = nc
                    if ncomp <= 0:
                        continue

                    pos_str = str(getattr(sample, "position", "")).upper()
                    if pos_str == "NODAL" or pos_str.endswith(".NODAL"):
                        arr = [[0.0] * ncomp for _ in range(len(points))]
                        for v in vals:
                            nlbl = getattr(v, "nodeLabel", None)
                            if nlbl is None:
                                continue
                            inst_obj = getattr(v, "instance", None)
                            ikey = str(inst_obj.name).upper() if inst_obj is not None else ""
                            gi = node_map.get((ikey, int(nlbl)))
                            if gi is None:
                                continue
                            d = getattr(v, "data", None)
                            if d is None:
                                continue
                            if hasattr(d, "__len__"):
                                row = [0.0] * ncomp
                                for k in range(min(ncomp, len(d))):
                                    row[k] = float(d[k])
                                arr[gi] = row
                            else:
                                arr[gi][0] = float(d)
                        point_fields[str(fo_name)] = (ncomp, arr)
                    else:
                        sums = [[0.0] * ncomp for _ in range(len(cells))]
                        cnts = [0] * len(cells)
                        for v in vals:
                            elbl = getattr(v, "elementLabel", None)
                            if elbl is None:
                                continue
                            inst_obj = getattr(v, "instance", None)
                            ikey = str(inst_obj.name).upper() if inst_obj is not None else ""
                            ci = elem_map.get((ikey, int(elbl)))
                            if ci is None:
                                continue
                            d = getattr(v, "data", None)
                            if d is None:
                                continue
                            if hasattr(d, "__len__"):
                                for k in range(min(ncomp, len(d))):
                                    sums[ci][k] += float(d[k])
                            else:
                                sums[ci][0] += float(d)
                            cnts[ci] += 1
                        arr = []
                        for ci in range(len(cells)):
                            c = cnts[ci]
                            arr.append([x / float(c) for x in sums[ci]] if c > 0 else [0.0] * ncomp)
                        cell_fields[str(fo_name)] = (ncomp, arr)
                        if str(fo_name).upper() == "S" and ncomp in (4, 6):
                            vm_arr = [[_von_mises(row)] for row in arr]
                            cell_fields["S_VonMises"] = (1, vm_arr)

                vtu_name = "%s_%s_f%03d.vtu" % (stem, safe_step, f_idx)
                vtu_path = os.path.join(out_dir, vtu_name)
                _write_vtu(vtu_path, points, cells, cell_types, point_fields, cell_fields)
                pvd_entries.append((total_time, vtu_name))
                frame_counter += 1
                print("[odb_to_vtu] Wrote %s (t=%.6g)" % (vtu_name, total_time))

            global_time_offset += step_max_time

        pvd_path = os.path.join(out_dir, "%s.pvd" % stem)
        with open(pvd_path, "w") as pfh:
            pfh.write('<?xml version="1.0"?>\\n')
            pfh.write('<VTKFile type="Collection" version="0.1" byte_order="LittleEndian">\\n')
            pfh.write("  <Collection>\\n")
            for t_val, fname in pvd_entries:
                pfh.write('    <DataSet timestep="%.7g" group="" part="0" file="%s"/>\\n' % (t_val, _xml_attr(fname)))
            pfh.write("  </Collection>\\n")
            pfh.write("</VTKFile>\\n")
        print("[odb_to_vtu] Done: %d frame(s) -> %s" % (frame_counter, pvd_path))
    finally:
        odb.close()


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.stderr.write("Usage: abaqus python odb_to_vtu.py <model.odb> [output_dir]\\n")
        sys.exit(1)
    convert_odb_to_vtu(sys.argv[1], sys.argv[2] if len(sys.argv) >= 3 else None)
`;
}
