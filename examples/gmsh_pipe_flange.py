"""Gmsh Python API demo: 3D stepped pipe with Physical Groups & OpenCASCADE."""

import gmsh

gmsh.initialize()
gmsh.model.add("pipe_flange")

c1 = gmsh.model.occ.addCylinder(0.0, 0.0, 0.0, 0.8, 0.0, 0.0, 0.16)
c2 = gmsh.model.occ.addCylinder(0.0, 0.0, 0.0, 0.08, 0.0, 0.0, 0.28)
fused, _ = gmsh.model.occ.fuse([(3, c1)], [(3, c2)])
gmsh.model.occ.synchronize()

vols = [tag for dim, tag in fused if dim == 3]
surfs = [tag for dim, tag in gmsh.model.getEntities(2)]
gmsh.model.addPhysicalGroup(3, vols, 10, "PipeBody")
if surfs:
    gmsh.model.addPhysicalGroup(2, [surfs[0]], 11, "BoundaryEnd")

gmsh.option.setNumber("Mesh.MeshSizeMax", 0.08)
gmsh.model.mesh.generate(3)
gmsh.finalize()
