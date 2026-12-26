import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareExtensionSemverDesc,
  parseExtensionSemver,
  selectInstalledExtensionDir,
} from './vsCodeLauncherHelper.mjs';

test('REX v0.1.11: installed extension selector uses numeric semver (0.1.10 > 0.1.9) and honors expectedVersion', () => {
  const dirs = [
    'dautuan88.fem-workbench-0.1.0',
    'dautuan88.fem-workbench-0.1.2',
    'dautuan88.fem-workbench-0.1.9',
    'dautuan88.fem-workbench-0.1.10',
    'dautuan88.fem-workbench-0.1.11-rc.1',
    'dautuan88.fem-workbench-0.1.11',
  ];

  assert.equal(selectInstalledExtensionDir(dirs.slice(0, 4)), 'dautuan88.fem-workbench-0.1.10');
  assert.equal(selectInstalledExtensionDir(dirs), 'dautuan88.fem-workbench-0.1.11');
  assert.equal(selectInstalledExtensionDir(dirs, 'dautuan88.fem-workbench', '0.1.10'), 'dautuan88.fem-workbench-0.1.10');
  assert.equal(selectInstalledExtensionDir(dirs.slice(0, 4), 'dautuan88.fem-workbench', '0.1.11'), null);

  const parsed = parseExtensionSemver('dautuan88.fem-workbench-0.1.10');
  assert.deepEqual({ major: parsed?.major, minor: parsed?.minor, patch: parsed?.patch }, { major: 0, minor: 1, patch: 10 });
  assert.ok(compareExtensionSemverDesc('dautuan88.fem-workbench-0.1.10', 'dautuan88.fem-workbench-0.1.9') < 0);
});
