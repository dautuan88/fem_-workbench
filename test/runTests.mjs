import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testDir = path.join(root, 'test');
const outDir = path.join(root, '.tmp-test-build');

fs.rmSync(outDir, { recursive: true, force: true });

const tsTests = fs
  .readdirSync(testDir)
  .filter((f) => !f.startsWith('.') && f.endsWith('.test.ts'))
  .sort()
  .map((f) => path.join(testDir, f));

const mjsTests = fs
  .readdirSync(testDir)
  .filter((f) => !f.startsWith('.') && f.endsWith('.test.mjs'))
  .sort()
  .map((f) => path.join(testDir, f));

try {
  execFileSync(
    process.execPath,
    [
      path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'),
      '--rootDir',
      root,
      '--outDir',
      outDir,
      '--module',
      'NodeNext',
      '--moduleResolution',
      'NodeNext',
      '--target',
      'ES2022',
      '--esModuleInterop',
      '--skipLibCheck',
      '--strict',
      ...tsTests,
    ],
    { stdio: 'inherit' }
  );

  const compiledJs = tsTests.map((f) => path.join(outDir, 'test', path.basename(f, '.ts') + '.js'));
  execFileSync(process.execPath, ['--test', ...compiledJs, ...mjsTests], { stdio: 'inherit' });
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}
