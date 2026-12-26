"""Tests for Code_Aster MED / RMED HDF5 reader (NOEU, ELGA, ELNO, timesteps, VTU conversion)."""

from __future__ import annotations

from pathlib import Path

import h5py
import numpy as np

from fem_workbench_core import convert_to_vtu, load_fem_dataset


def _create_synthetic_rmed(path: Path) -> None:
    with h5py.File(str(path), "w") as f:
        ens = f.create_group("ENS_MAA")
        mesh = ens.create_group("MESH")
        mesh.attrs["ESP"] = 3

        noe = mesh.create_group("NOE")
        # 4 nodes of a single tetrahedron, stored non-interlaced [x0..x3, y0..y3, z0..z3]
        coords = np.array(
            [
                0.0, 1.0, 0.0, 0.0,  # X
                0.0, 0.0, 1.0, 0.0,  # Y
                0.0, 0.0, 0.0, 1.0,  # Z
            ],
            dtype=np.float64,
        )
        coo_ds = noe.create_dataset("COO", data=coords)
        coo_ds.attrs["NBR"] = 4

        mai = mesh.create_group("MAI")
        te4 = mai.create_group("TE4")
        # 1 tetrahedron with 1-based nodes [1, 2, 3, 4]
        nod_ds = te4.create_dataset("NOD", data=np.array([1, 2, 3, 4], dtype=np.int64))
        nod_ds.attrs["NBR"] = 1
        te4.create_dataset("FAM", data=np.array([-3], dtype=np.int32))

        fas = mesh.create_group("FAS")
        ele = fas.create_group("ELEME")
        g_body = ele.create_group("BODY_3D")
        g_body.attrs["NUM"] = -3

        cha = f.create_group("CHA")
        # 1. Nodal displacement DEPL (NOE)
        depl = cha.create_group("RESU____DEPL")
        depl.attrs["NCO"] = 3
        depl.attrs["NOM"] = b"DX              DY              DZ              "
        depl.attrs["UNI"] = b"m               m               m               "
        s0 = depl.create_group("0000000000000000000100000000000000000001")
        s0.attrs["NDT"] = 1
        s0.attrs["PDT"] = 0.25
        s0_noe = s0.create_group("NOE")
        s0_noe.attrs["NBR"] = 4
        # non-interlaced: 4 DX, 4 DY, 4 DZ
        s0_noe.create_dataset(
            "CO",
            data=np.array([0.0, 0.1, 0.0, 0.0, 0, 0, 0.05, 0, 0, 0, 0, 0.02], dtype=np.float64),
        )

        # 2. Gauss-point stress SIGM_ELGA (NGA=4 Gauss points, 6 components)
        sigm = cha.create_group("RESU____SIGM_ELGA")
        sigm.attrs["NCO"] = 6
        sigm.attrs["NOM"] = (
            b"SIXX            SIYY            SIZZ            "
            b"SIXY            SIXZ            SIYZ            "
        )
        sigm.attrs["UNI"] = b"Pa              " * 6
        sg0 = sigm.create_group("0000000000000000000100000000000000000001")
        sg0.attrs["NDT"] = 1
        sg0.attrs["PDT"] = 0.25
        sg_te4 = sg0.create_group("MAI.TE4")
        sg_te4.attrs["NBR"] = 1
        sg_te4.attrs["NGA"] = 4
        # SIXX at 4 Gauss points = [80, 100, 120, 100] -> average = 100; others 0
        co_vals = np.zeros(6 * 4, dtype=np.float64)
        co_vals[:4] = [80.0, 100.0, 120.0, 100.0]
        sg_te4.create_dataset("CO", data=co_vals)


def test_rmed_reader_noeu_and_elga_and_vtu_export(tmp_path: Path) -> None:
    rmed = tmp_path / "study.rmed"
    _create_synthetic_rmed(rmed)

    ds = load_fem_dataset(rmed)
    assert ds.solver_hint == "code_aster"
    assert ds.format_name == "rmed"
    assert len(ds.timesteps) == 1
    assert any(g["name"] == "BODY_3D" for g in ds.groups)
    assert any("ELGA" in w for w in ds.warnings)

    ts = ds.timesteps[0]
    assert abs(ts.time_value - 0.25) < 1e-6
    assert ts.num_points == 4
    assert ts.num_volume_cells == 1
    assert ts.num_surface_cells == 4

    assert "RESU____DEPL" in ts.fields
    depl = ts.fields["RESU____DEPL"]
    assert depl.association == "point"
    assert depl.provenance == "raw"
    assert np.isclose(depl.data[1, 0], 0.1)

    sigm = ts.fields["RESU____SIGM_ELGA"]
    assert sigm.association == "gauss"
    assert sigm.provenance == "cell_averaged_from_elga"
    assert np.allclose(sigm.data[:, 0], 100.0)

    assert "RESU____SIGM_ELGA_VMIS" in ts.fields
    assert "MED_ElementFamily" in ts.fields
    assert np.allclose(ts.fields["MED_ElementFamily"].data, -3.0)
    vm = ts.fields["RESU____SIGM_ELGA_VMIS"]
    assert vm.provenance == "derived"
    assert np.allclose(vm.data, 100.0)

    out_vtu = tmp_path / "converted.vtu"
    res = convert_to_vtu(rmed, out_vtu)
    assert Path(res["outputPath"]).exists()
    ds_back = load_fem_dataset(out_vtu)
    assert ds_back.timesteps[0].num_surface_cells == 4

    # Loop 2: verify exact ELGA Gauss Point Cloud preservation + binary FWB1 encoding
    from fem_workbench_core import encode_fwb1
    import json

    clouds = ts.metadata.get("elgaClouds", {})
    assert "RESU____SIGM_ELGA" in clouds
    g_cloud = clouds["RESU____SIGM_ELGA"]
    assert g_cloud["numPoints"] == 4
    assert np.allclose(g_cloud["values"], [80.0, 100.0, 120.0, 100.0])

    raw_fwb = encode_fwb1(ds)
    hdr_len = int.from_bytes(raw_fwb[4:8], "little")
    hdr = json.loads(raw_fwb[8 : 8 + hdr_len].decode("utf-8").strip())
    bin_cloud = hdr["timesteps"][0]["metadata"]["elgaClouds"]["RESU____SIGM_ELGA"]
    assert "pointsBuffer" in bin_cloud and "valuesBuffer" in bin_cloud
    assert "points" not in bin_cloud and "values" not in bin_cloud
    pts_off = 8 + hdr_len + bin_cloud["pointsBuffer"]["byteOffset"]
    vals_off = 8 + hdr_len + bin_cloud["valuesBuffer"]["byteOffset"]
    assert np.allclose(np.frombuffer(raw_fwb[vals_off : vals_off + 16], dtype="<f4"), [80.0, 100.0, 120.0, 100.0])
    assert len(np.frombuffer(raw_fwb[pts_off : pts_off + bin_cloud["pointsBuffer"]["byteLength"]], dtype="<f4")) == 12


def test_rmed_elno_extrapolation_fwbz_and_aster_catalog(tmp_path: Path) -> None:
    import sys
    import types
    import zlib
    from fem_workbench_core import encode_fwb1
    from fem_workbench_core.aster_catalog import extract_code_aster_catalog

    rmed = tmp_path / "elno_study.rmed"
    with h5py.File(str(rmed), "w") as f:
        ens = f.create_group("ENS_MAA")
        mesh = ens.create_group("MESH")
        mesh.attrs["ESP"] = 3
        noe = mesh.create_group("NOE")
        coords = np.array([0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], dtype=np.float64)
        noe.create_dataset("COO", data=coords).attrs["NBR"] = 4
        mai = mesh.create_group("MAI")
        te4 = mai.create_group("TE4")
        te4.create_dataset("NOD", data=np.array([1, 2, 3, 4], dtype=np.int64)).attrs["NBR"] = 1
        cha = f.create_group("CHA")
        elno = cha.create_group("RESU____SIGM_ELNO")
        elno.attrs["NCO"] = 1
        elno.attrs["NOM"] = b"SIXX            "
        elno.attrs["UNI"] = b"Pa              "
        sg = elno.create_group("0000000000000000000100000000000000000001")
        sg.attrs["NDT"] = 1
        sg.attrs["PDT"] = 1.0
        mt = sg.create_group("MAI.TE4")
        mt.attrs["NBR"] = 1
        mt.attrs["NGA"] = 4
        mt.create_dataset("CO", data=np.array([10.0, 20.0, 30.0, 40.0], dtype=np.float64))

    ds = load_fem_dataset(rmed)
    ts = ds.timesteps[0]
    assert "RESU____SIGM_ELNO_NOEU" in ts.fields
    noeu = ts.fields["RESU____SIGM_ELNO_NOEU"]
    assert noeu.association == "point"
    assert noeu.provenance == "extrapolated"
    assert np.allclose(noeu.data, [10.0, 20.0, 30.0, 40.0])

    # Loop 3: verify FWBZ zlib compression roundtrips identically to FWB1
    raw_fwb1 = encode_fwb1(ds, compress=False)
    comp_fwbz = encode_fwb1(ds, compress=True)
    assert comp_fwbz[:4] == b"FWBZ"
    assert zlib.decompress(comp_fwbz[8:]) == raw_fwb1

    # Loop 2: offline honest catalog check + synthetic code_aster.Cata introspection test
    offline_res = extract_code_aster_catalog()
    if not offline_res["installed"]:
        assert offline_res["commands"] == []
        assert "not installed" in offline_res["reason"]

    fake_pkg = types.ModuleType("code_aster")
    fake_cata = types.ModuleType("code_aster.Cata")
    fake_cmds = types.ModuleType("code_aster.Cata.Commands")

    class _DummyOp:
        class _Def:
            fr = "Dummy nonlinear static solver."
            entites = {"MODELE": type("KW", (), {"statut": "o", "typ": object, "fr": "Model"})()}
        definition = _Def()

    fake_cmds.STAT_NON_LINE = _DummyOp()
    saved = {k: sys.modules.get(k) for k in ("code_aster", "code_aster.Cata", "code_aster.Cata.Commands")}
    try:
        sys.modules["code_aster"] = fake_pkg
        sys.modules["code_aster.Cata"] = fake_cata
        sys.modules["code_aster.Cata.Commands"] = fake_cmds
        live_res = extract_code_aster_catalog()
        assert live_res["installed"] is True
        assert any(c["name"] == "STAT_NON_LINE" for c in live_res["commands"])
    finally:
        for k, v in saved.items():
            if v is None:
                sys.modules.pop(k, None)
            else:
                sys.modules[k] = v


def test_real_aster_profile_layout_and_gmsh_ilc0_med(tmp_path: Path) -> None:
    """Verify Code_Aster MED_NO_PROFILE_INTERNAL + NOE.TE4 + root /FAS and Gmsh ILC=0 layouts."""
    import sys
    import types
    from fem_workbench_core.aster_catalog import extract_code_aster_catalog

    # 1. Code_Aster 18.2 real RMED layout: MED_NO_PROFILE_INTERNAL + NOE.TE4 + root /FAS
    rmed = tmp_path / "aster_real.rmed"
    with h5py.File(str(rmed), "w") as f:
        mesh = f.create_group("ENS_MAA").create_group("00000001")
        mesh.attrs["ESP"] = 3
        noe = mesh.create_group("NOE")
        coo = noe.create_dataset(
            "COO",
            data=np.array([0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0], dtype=np.float64),
        )
        coo.attrs["NBR"] = 4
        te4 = mesh.create_group("MAI").create_group("TE4")
        nod = te4.create_dataset("NOD", data=np.array([1, 2, 3, 4], dtype=np.int64))
        nod.attrs["NBR"] = 1
        te4.create_dataset("FAM", data=np.array([-1], dtype=np.int32))

        ele = f.create_group("FAS").create_group("00000001").create_group("ELEME")
        g_body = ele.create_group("BODY_VOL")
        g_body.attrs["NUM"] = -1
        nom_bytes = np.full((1, 80), 32, dtype=np.int8)
        for idx, ch in enumerate(b"BODY_VOL"):
            nom_bytes[0, idx] = ch
        g_body.create_group("GRO").create_dataset("NOM", data=nom_bytes)

        cha = f.create_group("CHA")
        depl = cha.create_group("RESU____DEPL")
        depl.attrs["NCO"] = 3
        depl.attrs["NOM"] = b"DX              DY              DZ              "
        s0 = depl.create_group("0000000000000000000100000000000000000001")
        s0.attrs["NDT"] = 1
        s0.attrs["PDT"] = 0.5
        p_noe = s0.create_group("NOE").create_group("MED_NO_PROFILE_INTERNAL")
        p_noe.attrs["NBR"] = 4
        p_noe.attrs["NGA"] = 1
        p_noe.create_dataset("CO", data=np.array([0, 0, 0, 0.2, 0, 0, 0, 0, 0, 0, 0, -0.5], dtype=np.float64))

        elno = cha.create_group("RESU____SIGM_ELNO")
        elno.attrs["NCO"] = 1
        elno.attrs["NOM"] = b"SIXX            "
        se = elno.create_group("0000000000000000000100000000000000000001")
        se.attrs["NDT"] = 1
        se.attrs["PDT"] = 0.5
        p_elno = se.create_group("NOE.TE4").create_group("MED_NO_PROFILE_INTERNAL")
        p_elno.attrs["NBR"] = 1
        p_elno.attrs["NGA"] = 4
        p_elno.create_dataset("CO", data=np.array([5.0, 15.0, 25.0, 35.0], dtype=np.float64))

    ds = load_fem_dataset(rmed)
    assert any(g["groupNames"] == ["BODY_VOL"] for g in ds.groups)
    ts = ds.timesteps[0]
    assert "RESU____DEPL" in ts.fields
    assert "RESU____SIGM_ELNO" in ts.fields
    assert "RESU____SIGM_ELNO_NOEU" in ts.fields
    assert np.allclose(ts.fields["RESU____SIGM_ELNO_NOEU"].data, [5.0, 15.0, 25.0, 35.0])

    # 2. Gmsh ILC=0 full-interlaced MED layout
    med_gmsh = tmp_path / "gmsh_ilc0.med"
    with h5py.File(str(med_gmsh), "w") as f:
        mesh = f.create_group("ENS_MAA").create_group("part")
        mesh.attrs["ESP"] = 3
        coo = mesh.create_group("NOE").create_dataset(
            "COO",
            data=np.array([0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 0.25, 0.0, 0.0, 0.0, 0.25], dtype=np.float64),
        )
        coo.attrs["ILC"] = 0
        coo.attrs["NBR"] = 4
        nod = mesh.create_group("MAI").create_group("TE4").create_dataset(
            "NOD", data=np.array([1, 2, 3, 4], dtype=np.int64)
        )
        nod.attrs["ILC"] = 0
        nod.attrs["NBR"] = 1

    ds_gmsh = load_fem_dataset(med_gmsh)
    pts = ds_gmsh.timesteps[0].points
    assert np.allclose(pts.max(axis=0), [2.0, 0.25, 0.25])

    # 3. Code_Aster 18.2 entities/udocstring catalog wrapper
    class _Kw:
        def isMandatory(self) -> bool:
            return True
        udocstring = "Model input"
    class _Macro:
        udocstring = "Linear static solve"
        entities = {"MODELE": _Kw()}
    fake_pkg = types.ModuleType("code_aster")
    fake_cata = types.ModuleType("code_aster.Cata")
    fake_cmds = types.ModuleType("code_aster.Cata.Commands")
    fake_cmds.MECA_STATIQUE = _Macro()
    saved = {k: sys.modules.get(k) for k in ("code_aster", "code_aster.Cata", "code_aster.Cata.Commands")}
    try:
        sys.modules["code_aster"] = fake_pkg
        sys.modules["code_aster.Cata"] = fake_cata
        sys.modules["code_aster.Cata.Commands"] = fake_cmds
        cat = extract_code_aster_catalog()
        assert cat["installed"] is True
        meca = [c for c in cat["commands"] if c["name"] == "MECA_STATIQUE"][0]
        assert meca["keywords"][0]["required"] is True
        assert meca["summary"] == "Linear static solve"
    finally:
        for k, v in saved.items():
            if v is None:
                sys.modules.pop(k, None)
            else:
                sys.modules[k] = v


def test_rmed_dedup_2d_skin_and_elga_fallback(tmp_path: Path) -> None:
    rmed = tmp_path / "skin_dedup.rmed"
    with h5py.File(str(rmed), "w") as f:
        mesh = f.create_group("ENS_MAA").create_group("MESH")
        mesh.attrs["ESP"] = 3
        noe = mesh.create_group("NOE")
        pts = np.array(
            [
                [0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
                [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1],
            ],
            dtype=np.float64,
        )
        coo = noe.create_dataset("COO", data=pts.T.reshape(-1))
        coo.attrs["NBR"] = 8

        mai = mesh.create_group("MAI")
        # 1 HE8 volume cell + 2 explicit QU4 boundary faces on opposite sides of the same hex
        he8 = mai.create_group("HE8")
        he8_nod = he8.create_dataset("NOD", data=np.array([1, 2, 3, 4, 5, 6, 7, 8], dtype=np.int64))
        he8_nod.attrs["NBR"] = 1
        he8.create_dataset("FAM", data=np.array([-3], dtype=np.int32))

        qu4 = mai.create_group("QU4")
        qu4_nod = qu4.create_dataset("NOD", data=np.array([1, 5, 2, 6, 4, 8, 3, 7], dtype=np.int64))
        qu4_nod.attrs["NBR"] = 2
        qu4.create_dataset("FAM", data=np.array([-1, -2], dtype=np.int32))

        ele = mesh.create_group("FAS").create_group("ELEME")
        for gname, fid in (("BODY_3D", -3), ("FACE_L", -1), ("FACE_R", -2)):
            g = ele.create_group(gname)
            g.attrs["NUM"] = fid

        cha = f.create_group("CHA")
        sief = cha.create_group("RESU____SIEF_ELGA")
        sief.attrs["NCO"] = 6
        sief.attrs["NOM"] = b"SIXX            SIYY            SIZZ            SIXY            SIXZ            SIYZ            "
        step = sief.create_group("0000000000000000000100000000000000000001")
        step.attrs["NDT"] = 1
        step.attrs["PDT"] = 1.0
        sh8 = step.create_group("MAI.HE8")
        sh8.attrs["NBR"] = 1
        sh8.attrs["NGA"] = 1
        vals = np.zeros(6, dtype=np.float64)
        vals[0] = 42.0
        sh8.create_dataset("CO", data=vals)

    ds = load_fem_dataset(rmed)
    ts = ds.timesteps[0]
    assert ts.num_volume_cells == 1
    assert ts.num_surface_cells == 6
    fam = ts.fields["MED_ElementFamily"].data
    assert set(np.unique(fam).tolist()) == {-3.0, -2.0, -1.0}
    sief_surf = ts.fields["RESU____SIEF_ELGA"].data
    assert not np.any(np.isnan(sief_surf))
    assert np.allclose(sief_surf[:, 0], 42.0)
