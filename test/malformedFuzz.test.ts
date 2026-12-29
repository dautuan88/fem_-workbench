import assert from 'node:assert/strict';
import test from 'node:test';
import { validateCommText } from '../src/parsers/commValidator.js';
import { parseCodeAsterExport } from '../src/parsers/exportParser.js';
import { parseAbaqusFilText, parseCalculixFrdText } from '../src/parsers/filFrdParser.js';
import { parseAbaqusInpText, parseAnsysCdbText } from '../src/parsers/inpCdbParser.js';
import { parseMedRmedBuffer } from '../src/parsers/medParser.js';
import { parseGmshMshBuffer } from '../src/parsers/mshParser.js';
import { parsePvdEntries } from '../src/parsers/pvdParser.js';
import { parseVtkFileBuffer } from '../src/parsers/vtkParser.js';
import { parseXdmfBuffer } from '../src/parsers/xdmfParser.js';
import {
  isZsetInpText,
  parseZsetGeofText,
  parseZsetInpDataset,
  parseZsetUtDataset,
} from '../src/parsers/zsetParser.js';

function assertCleanError(label: string, err: unknown): void {
  assert.ok(err instanceof Error, `${label}: thrown value must be an Error instance`);
  assert.ok(
    !(err instanceof TypeError) && !(err instanceof RangeError) && !(err instanceof ReferenceError),
    `${label}: threw uncaught runtime/OOB error (${err.name}: ${err.message})`
  );
  assert.ok(err.message.length > 0, `${label}: threw empty Error message`);
}

function assertSafeSync(label: string, fn: () => unknown): void {
  try {
    fn();
  } catch (err) {
    assertCleanError(label, err);
  }
}

async function assertSafeAsync(label: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    assertCleanError(label, err);
  }
}

test('Malformed/Empty 0-byte inputs never crash or hang across all 10 Zero-Python parsers', async () => {
  const emptyBuf = new Uint8Array(0);
  const wsBuf = new TextEncoder().encode('   \n\t\r\n  ');

  for (const [tag, buf, txt] of [
    ['empty', emptyBuf, ''],
    ['whitespace', wsBuf, '   \n\t\r\n  '],
  ] as const) {
    assertSafeSync(`vtu-${tag}`, () => parseVtkFileBuffer(buf, `empty_${tag}.vtu`));
    assertSafeSync(`vtk-${tag}`, () => parseVtkFileBuffer(buf, `empty_${tag}.vtk`));
    assertSafeSync(`msh-${tag}`, () => parseGmshMshBuffer(buf, `empty_${tag}.msh`));
    assertSafeSync(`cdb-${tag}`, () => parseAnsysCdbText(txt, `empty_${tag}.cdb`));
    assertSafeSync(`fil-${tag}`, () => parseAbaqusFilText(txt, `empty_${tag}.fil`));
    assertSafeSync(`frd-${tag}`, () => parseCalculixFrdText(txt, `empty_${tag}.frd`));
    assertSafeSync(`geof-${tag}`, () => parseZsetGeofText(txt, `empty_${tag}.geof`));
    assertSafeSync(`pvd-${tag}`, () => parsePvdEntries(txt));
    assertSafeSync(`export-${tag}`, () => parseCodeAsterExport(txt));
    assertSafeSync(`comm-${tag}`, () => validateCommText(txt));
    await assertSafeAsync(`inp-${tag}`, () => parseAbaqusInpText(txt, `empty_${tag}.inp`));
    await assertSafeAsync(`med-${tag}`, () => parseMedRmedBuffer(buf, `empty_${tag}.med`));
    await assertSafeAsync(`xdmf-${tag}`, () =>
      parseXdmfBuffer(buf, `empty_${tag}.xdmf`, async () => {
        throw new Error('ENOENT');
      })
    );
    await assertSafeAsync(`ut-${tag}`, () =>
      parseZsetUtDataset(txt, `empty_${tag}.ut`, async () => null, async () => null)
    );
  }
});

test('Truncated binary & XML streams fail cleanly without out-of-bounds crashes', async () => {
  // Truncated VTU XML
  assertSafeSync('truncated-vtu', () =>
    parseVtkFileBuffer(
      new TextEncoder().encode('<VTKFile type="UnstructuredGrid"><UnstructuredGrid><Piece NumberOfPoints="100" NumberOfCells="50"><Points><DataArray'),
      'trunc.vtu'
    )
  );
  // Truncated binary Gmsh v4.1
  assertSafeSync('truncated-msh-bin', () =>
    parseGmshMshBuffer(
      new TextEncoder().encode('$MeshFormat\n4.1 1 8\n\x01\x00\x00\x00\n$EndMeshFormat\n$Nodes\n'),
      'trunc.msh'
    )
  );
  // Truncated HDF5 magic bytes for MED/RMED
  await assertSafeAsync('truncated-med', () =>
    parseMedRmedBuffer(new Uint8Array([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]), 'trunc.rmed')
  );
  // Truncated Z-set .node (only 5 bytes for 8 nodes) & truncated .integ (only 7 bytes)
  const miniGeof = [
    '***geometry',
    '**node 4 3',
    '1 0 0 0',
    '2 1 0 0',
    '3 0 1 0',
    '4 0 0 1',
    '**element 1',
    '1 c3d4 1 2 3 4',
    '***return',
  ].join('\n');
  const utText = '**meshfile mini.geof\n**node U1 U2 U3\n**integ sig11 sig22 sig33 sig12\n**element\n1 1 1 0 0.0\n2 1 1 1 1.0\n';
  const res = await parseZsetUtDataset(
    utText,
    '/virtual/mini.ut',
    async (p) => (p.endsWith('.node') ? new Uint8Array([1, 2, 3, 4, 5]) : p.endsWith('.integ') ? new Uint8Array([1, 2, 3, 4, 5, 6, 7]) : null),
    async (p) => (p.endsWith('.geof') ? miniGeof : null)
  );
  assert.equal(res.timesteps.length, 2);
  assert.equal(res.timesteps[0].points.length / 3, 4);
});

test('NaN/Inf coordinates, negative/duplicate IDs, and dangling refs are sanitized safely', async () => {
  // Z-set .geof with NaN/Inf coords, negative counts, and dangling element node refs
  const dirtyGeof = [
    '***geometry',
    '**node 4 3',
    '1 NaN Inf -Inf',
    '2 1 0 0',
    '3 0 1 0',
    '4 0 0 1',
    '**element 2',
    '1 c3d4 1 2 3 4',
    '2 c3d4 1 2 9999 -5',
    '***group',
    '**nset bad_refs',
    '1 99999 -10',
    '***return',
  ].join('\n');
  const zParsed = parseZsetGeofText(dirtyGeof, 'dirty.geof');
  assert.equal(zParsed.timesteps[0].numVolumeCells, 1);
  for (let i = 0; i < zParsed.timesteps[0].points.length; i++) {
    assert.ok(Number.isFinite(zParsed.timesteps[0].points[i]), 'Sanitized .geof coordinates must be finite');
  }

  // Missing companion mesh in Z-set .ut and Z-set .inp throws actionable Error
  await assert.rejects(
    () => parseZsetUtDataset('**meshfile missing_mesh.geof\n**node U1\n1 1 1 0 0.0\n', '/virtual/a.ut', async () => null, async () => null),
    /missing_mesh\.geof/
  );
  await assert.rejects(
    () => parseZsetInpDataset('****calcul\n***mesh\n**file missing.geof\n****return\n', '/virtual/a.inp', async () => null, async () => null),
    /missing\.geof/
  );
  assert.equal(isZsetInpText(''), false);

  // Abaqus .inp with dangling node refs & unknown element type
  const dirtyInp = '*NODE\n1, 0, 0, 0\n2, 1, 0, 0\n3, 0, 1, 0\n*ELEMENT, TYPE=S3\n1, 1, 2, 3\n2, 1, 999, 3\n*ELEMENT, TYPE=UNKNOWN99\n3, 1, 2, 3\n';
  const inpParsed = await parseAbaqusInpText(dirtyInp, 'dirty.inp');
  assert.ok(inpParsed.timesteps[0].numSurfaceCells >= 1);
});
