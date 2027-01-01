import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAbaqusInpText } from '../src/parsers/inpCdbParser.js';
import { parseGmshMshBuffer } from '../src/parsers/mshParser.js';
import { parseVtkXml } from '../src/parsers/vtkParser.js';
import { parseZsetUtDataset } from '../src/parsers/zsetParser.js';

function buildHexGridParams(nx: number, ny: number, nz: number) {
  const nNodes = (nx + 1) * (ny + 1) * (nz + 1);
  const nElems = nx * ny * nz;
  const idx = (ix: number, iy: number, iz: number) => iz * (ny + 1) * (nx + 1) + iy * (nx + 1) + ix + 1;
  return { nNodes, nElems, idx };
}

test('Performance Guard: Z-set .geof + .ut + .node (15,000 hexes, 2 timesteps) parses in < 1500 ms', async () => {
  const [nx, ny, nz] = [30, 25, 20]; // 15,000 hexes, 16,926 nodes
  const { nNodes, nElems, idx } = buildHexGridParams(nx, ny, nz);
  const lines: string[] = ['***geometry', `**node ${nNodes} 3`];
  for (let iz = 0; iz <= nz; iz++) {
    for (let iy = 0; iy <= ny; iy++) {
      for (let ix = 0; ix <= nx; ix++) {
        lines.push(`${idx(ix, iy, iz)} ${ix} ${iy} ${iz}`);
      }
    }
  }
  lines.push(`**element ${nElems}`);
  let eid = 1;
  for (let iz = 0; iz < nz; iz++) {
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const n1 = idx(ix, iy, iz);
        const n2 = idx(ix + 1, iy, iz);
        const n3 = idx(ix + 1, iy + 1, iz);
        const n4 = idx(ix, iy + 1, iz);
        const n5 = idx(ix, iy, iz + 1);
        const n6 = idx(ix + 1, iy, iz + 1);
        const n7 = idx(ix + 1, iy + 1, iz + 1);
        const n8 = idx(ix, iy + 1, iz + 1);
        lines.push(`${eid++} c3d8 ${n1} ${n2} ${n3} ${n4} ${n5} ${n6} ${n7} ${n8}`);
      }
    }
  }
  lines.push('***return');
  const geofText = lines.join('\n');
  const utText = '**meshfile perf.geof\n**node U1 U2 U3\n**integ\n**element\n1 1 1 0 0.0\n2 1 1 1 1.0\n';
  const nodeBytes = new Uint8Array(2 * 3 * nNodes * 4);
  const view = new DataView(nodeBytes.buffer);
  for (let i = 0; i < nNodes; i++) {
    view.setFloat32((3 * nNodes + i) * 4, 0.01 * (i % 10), false);
  }

  const t0 = performance.now();
  const parsed = await parseZsetUtDataset(
    utText,
    '/virtual/perf.ut',
    async (p) => (p.endsWith('.node') ? nodeBytes : null),
    async (p) => (p.endsWith('.geof') ? geofText : null)
  );
  const dt = performance.now() - t0;

  assert.equal(parsed.timesteps.length, 2);
  assert.equal(parsed.timesteps[0].numVolumeCells, nElems);
  assert.equal(parsed.timesteps[0].numSurfaceCells, 2 * (nx * ny + ny * nz + nz * nx));
  assert.ok(dt < 1500, `Z-set 15k-hex .geof+.ut parse took ${dt.toFixed(1)} ms (> 1500 ms budget)`);
});

test('Performance Guard: Abaqus .inp (15,000 hexes) parses in < 1500 ms', async () => {
  const [nx, ny, nz] = [30, 25, 20];
  const { nElems, idx } = buildHexGridParams(nx, ny, nz);
  const lines: string[] = ['*NODE'];
  for (let iz = 0; iz <= nz; iz++) {
    for (let iy = 0; iy <= ny; iy++) {
      for (let ix = 0; ix <= nx; ix++) {
        lines.push(`${idx(ix, iy, iz)}, ${ix}, ${iy}, ${iz}`);
      }
    }
  }
  lines.push('*ELEMENT, TYPE=C3D8');
  let eid = 1;
  for (let iz = 0; iz < nz; iz++) {
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        lines.push(
          `${eid++}, ${idx(ix, iy, iz)}, ${idx(ix + 1, iy, iz)}, ${idx(ix + 1, iy + 1, iz)}, ${idx(ix, iy + 1, iz)}, ${idx(ix, iy, iz + 1)}, ${idx(ix + 1, iy, iz + 1)}, ${idx(ix + 1, iy + 1, iz + 1)}, ${idx(ix, iy + 1, iz + 1)}`
        );
      }
    }
  }
  const text = lines.join('\n');
  const t0 = performance.now();
  const parsed = await parseAbaqusInpText(text, 'perf_15k.inp');
  const dt = performance.now() - t0;

  assert.equal(parsed.timesteps[0].numVolumeCells, nElems);
  assert.equal(parsed.timesteps[0].numSurfaceCells, 2 * (nx * ny + ny * nz + nz * nx));
  assert.ok(dt < 1500, `Abaqus 15k-hex .inp parse took ${dt.toFixed(1)} ms (> 1500 ms budget)`);
});

test('Performance Guard: Gmsh .msh v2.2 (15,000 hexes) parses in < 1500 ms', () => {
  const [nx, ny, nz] = [30, 25, 20];
  const { nNodes, nElems, idx } = buildHexGridParams(nx, ny, nz);
  const lines: string[] = ['$MeshFormat', '2.2 0 8', '$EndMeshFormat', '$Nodes', String(nNodes)];
  for (let iz = 0; iz <= nz; iz++) {
    for (let iy = 0; iy <= ny; iy++) {
      for (let ix = 0; ix <= nx; ix++) {
        lines.push(`${idx(ix, iy, iz)} ${ix} ${iy} ${iz}`);
      }
    }
  }
  lines.push('$EndNodes', '$Elements', String(nElems));
  let eid = 1;
  for (let iz = 0; iz < nz; iz++) {
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        lines.push(
          `${eid++} 5 2 1 1 ${idx(ix, iy, iz)} ${idx(ix + 1, iy, iz)} ${idx(ix + 1, iy + 1, iz)} ${idx(ix, iy + 1, iz)} ${idx(ix, iy, iz + 1)} ${idx(ix + 1, iy, iz + 1)} ${idx(ix + 1, iy + 1, iz + 1)} ${idx(ix, iy + 1, iz + 1)}`
        );
      }
    }
  }
  lines.push('$EndElements');
  const buf = new TextEncoder().encode(lines.join('\n'));
  const t0 = performance.now();
  const parsed = parseGmshMshBuffer(buf, 'perf_15k.msh');
  const dt = performance.now() - t0;

  assert.equal(parsed.timesteps[0].numVolumeCells, nElems);
  assert.equal(parsed.timesteps[0].numSurfaceCells, 2 * (nx * ny + ny * nz + nz * nx));
  assert.ok(dt < 1500, `Gmsh 15k-hex .msh parse took ${dt.toFixed(1)} ms (> 1500 ms budget)`);
});

test('Performance Guard: 512,000-hex (80x80x80) binary appended .vtu parses & extracts exterior surface in < 6000 ms', () => {
  const [nx, ny, nz] = [80, 80, 80]; // 512,000 hexes, 531,441 nodes, 38,400 exterior quads
  const nNodes = (nx + 1) * (ny + 1) * (nz + 1);
  const nElems = nx * ny * nz;
  const pts = new Float32Array(nNodes * 3);
  let p = 0;
  for (let iz = 0; iz <= nz; iz++) {
    for (let iy = 0; iy <= ny; iy++) {
      for (let ix = 0; ix <= nx; ix++) {
        pts[p++] = ix;
        pts[p++] = iy;
        pts[p++] = iz;
      }
    }
  }
  const strideY = nx + 1;
  const strideZ = (ny + 1) * strideY;
  const conn = new Int32Array(nElems * 8);
  const offsets = new Int32Array(nElems);
  const types = new Uint8Array(nElems);
  types.fill(12); // VTK_HEXAHEDRON
  let c = 0;
  let e = 0;
  for (let iz = 0; iz < nz; iz++) {
    const z0 = iz * strideZ;
    const z1 = z0 + strideZ;
    for (let iy = 0; iy < ny; iy++) {
      const y0 = iy * strideY;
      const y1 = y0 + strideY;
      for (let ix = 0; ix < nx; ix++) {
        conn[c++] = z0 + y0 + ix;
        conn[c++] = z0 + y0 + ix + 1;
        conn[c++] = z0 + y1 + ix + 1;
        conn[c++] = z0 + y1 + ix;
        conn[c++] = z1 + y0 + ix;
        conn[c++] = z1 + y0 + ix + 1;
        conn[c++] = z1 + y1 + ix + 1;
        conn[c++] = z1 + y1 + ix;
        offsets[e++] = c;
      }
    }
  }

  const ptsBytes = new Uint8Array(pts.buffer);
  const connBytes = new Uint8Array(conn.buffer);
  const offBytes = new Uint8Array(offsets.buffer);
  const typBytes = new Uint8Array(types.buffer);

  const off0 = 0;
  const off1 = off0 + 4 + ptsBytes.byteLength;
  const off2 = off1 + 4 + connBytes.byteLength;
  const off3 = off2 + 4 + offBytes.byteLength;
  const totalRaw = off3 + 4 + typBytes.byteLength;

  const headerXml = [
    '<?xml version="1.0"?>',
    '<VTKFile type="UnstructuredGrid" version="0.1" byte_order="LittleEndian" header_type="UInt32">',
    '  <UnstructuredGrid>',
    `    <Piece NumberOfPoints="${nNodes}" NumberOfCells="${nElems}">`,
    '      <Points>',
    `        <DataArray type="Float32" NumberOfComponents="3" format="appended" offset="${off0}"/>`,
    '      </Points>',
    '      <Cells>',
    `        <DataArray type="Int32" Name="connectivity" format="appended" offset="${off1}"/>`,
    `        <DataArray type="Int32" Name="offsets" format="appended" offset="${off2}"/>`,
    `        <DataArray type="UInt8" Name="types" format="appended" offset="${off3}"/>`,
    '      </Cells>',
    '    </Piece>',
    '  </UnstructuredGrid>',
    '  <AppendedData encoding="raw">',
    '_',
  ].join('\n');
  const footerXml = '\n  </AppendedData>\n</VTKFile>\n';

  const enc = new TextEncoder();
  const hBytes = enc.encode(headerXml);
  const fBytes = enc.encode(footerXml);
  const full = new Uint8Array(hBytes.byteLength + totalRaw + fBytes.byteLength);
  full.set(hBytes, 0);
  const dv = new DataView(full.buffer);
  let pos = hBytes.byteLength;
  for (const blk of [ptsBytes, connBytes, offBytes, typBytes]) {
    dv.setUint32(pos, blk.byteLength, true);
    pos += 4;
    full.set(blk, pos);
    pos += blk.byteLength;
  }
  full.set(fBytes, pos);

  const t0 = performance.now();
  const parsed = parseVtkXml(full, 'perf_512k_hex.vtu');
  const dt = performance.now() - t0;

  assert.equal(parsed.timesteps.length, 1);
  assert.equal(parsed.timesteps[0].numVolumeCells, nElems);
  assert.equal(parsed.timesteps[0].numSurfaceCells, 6 * nx * ny);
  assert.equal(parsed.timesteps[0].metadata?.uncompactedNumPoints, nNodes);
  assert.equal(parsed.timesteps[0].points.length / 3, 2 * (nx * ny + ny * nz + nz * nx) + 2);
  assert.ok(dt < 6000, `512k-hex binary .vtu parse took ${dt.toFixed(1)} ms (> 6000 ms budget)`);
});
