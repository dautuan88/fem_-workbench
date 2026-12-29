import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAbaqusInpText } from '../src/parsers/inpCdbParser.js';
import { parseGmshMshBuffer } from '../src/parsers/mshParser.js';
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
