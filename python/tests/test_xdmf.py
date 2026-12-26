"""Tests for FEniCSx XDMF + HDF5 temporal reader."""

from __future__ import annotations

from pathlib import Path

import h5py
import numpy as np

from fem_workbench_core import load_fem_dataset


def test_xdmf_temporal_collection(tmp_path: Path) -> None:
    h5_path = tmp_path / "solution.h5"
    with h5py.File(str(h5_path), "w") as h5:
        h5.create_dataset(
            "/Mesh/mesh/geometry",
            data=np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]], dtype=np.float64),
        )
        h5.create_dataset(
            "/Mesh/mesh/topology",
            data=np.array([[0, 1, 2, 3]], dtype=np.int64),
        )
        h5.create_dataset(
            "/Function/u/0",
            data=np.array([[0, 0, 0], [0.01, 0, 0], [0, 0.02, 0], [0, 0, 0.03]], dtype=np.float64),
        )
        h5.create_dataset(
            "/Function/u/1",
            data=np.array([[0, 0, 0], [0.02, 0, 0], [0, 0.04, 0], [0, 0, 0.06]], dtype=np.float64),
        )

    xdmf_path = tmp_path / "solution.xdmf"
    xdmf_path.write_text(
        """<?xml version="1.0"?>
<Xdmf Version="3.0">
  <Domain>
    <Grid Name="u_series" GridType="Collection" CollectionType="Temporal">
      <Grid Name="mesh0" GridType="Uniform">
        <Time Value="0.0"/>
        <Topology TopologyType="Tetrahedron" NumberOfElements="1">
          <DataItem Dimensions="1 4" NumberType="Int" Format="HDF">solution.h5:/Mesh/mesh/topology</DataItem>
        </Topology>
        <Geometry GeometryType="XYZ">
          <DataItem Dimensions="4 3" Format="HDF">solution.h5:/Mesh/mesh/geometry</DataItem>
        </Geometry>
        <Attribute Name="u" AttributeType="Vector" Center="Node">
          <DataItem Dimensions="4 3" Format="HDF">solution.h5:/Function/u/0</DataItem>
        </Attribute>
      </Grid>
      <Grid Name="mesh1" GridType="Uniform">
        <Time Value="1.5"/>
        <Attribute Name="u" AttributeType="Vector" Center="Node">
          <DataItem Dimensions="4 3" Format="HDF">solution.h5:/Function/u/1</DataItem>
        </Attribute>
      </Grid>
    </Grid>
  </Domain>
</Xdmf>""",
        encoding="utf-8",
    )

    ds = load_fem_dataset(xdmf_path)
    assert ds.solver_hint == "fenicsx"
    assert len(ds.timesteps) == 2
    assert ds.timesteps[0].time_value == 0.0
    assert ds.timesteps[1].time_value == 1.5
    assert np.isclose(ds.timesteps[1].fields["u"].data[1, 0], 0.02)
