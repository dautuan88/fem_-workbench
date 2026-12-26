import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const outDir = path.join(root, '.tmp-test-build');

fs.rmSync(outDir, { recursive: true, force: true });

execFileSync(
  process.execPath,
  [
    path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'),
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
    path.join(root, 'test', 'vtkParser.test.ts'),
  ],
  { stdio: 'inherit' }
);

try {
  execFileSync(
    process.execPath,
    ['--test', path.join(outDir, 'test', 'vtkParser.test.js'), path.join(root, 'test', 'launcherHelper.test.mjs')],
    { stdio: 'inherit' }
  );
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}
