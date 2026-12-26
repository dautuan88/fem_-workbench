// Gmsh OpenCASCADE sample: Pipe flange geometry with Physical Groups
SetFactory("OpenCASCADE");

Cylinder(1) = {0, 0, 0, 0.8, 0, 0, 0.16};
Cylinder(2) = {0, 0, 0, 0.08, 0, 0, 0.28};
BooleanUnion(3) = { Volume{1}; Delete; }{ Volume{2}; Delete; };

Physical Volume("PipeFlange", 10) = {3};
Physical Surface("FlangeBase", 11) = {4};
Mesh.MeshSizeMax = 0.08;
Mesh.MeshSizeMin = 0.02;
