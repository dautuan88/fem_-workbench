// Parametric 3D Cantilever Beam for Code_Aster (<=8-char groups compatible with PRE_GMSH & MED)
SetFactory("OpenCASCADE");
Box(1) = {0.0, 0.0, 0.0, 1.0, 0.2, 0.2};
Mesh.CharacteristicLengthMax = 0.08;
Physical Surface("FACE_L", 101) = Surface In BoundingBox{-1e-5, -1e-5, -1e-5, 1e-5, 0.21, 0.21};
Physical Surface("FACE_R", 102) = Surface In BoundingBox{0.99999, -1e-5, -1e-5, 1.00001, 0.21, 0.21};
Physical Volume("SOLID", 201) = {1};
Mesh 3;
