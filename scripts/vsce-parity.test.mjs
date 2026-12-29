import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { checkRepoVsceParity, checkVsceParity } from './vsce-parity.mjs';

const overrides = { '@vscode/vsce': { glob: '14.0.6', minimatch: '11.0.10' } };

function fixture({ rootPin = '14.0.6', publishPin = '14.0.6', publishVersion = '4.1.1' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'warden-vsce-parity-'));
  mkdirSync(join(root, '.github/vsce'), { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    overrides: { '@vscode/vsce': { ...overrides['@vscode/vsce'], glob: rootPin } },
  }));
  writeFileSync(join(root, '.github/vsce/package.json'), JSON.stringify({
    overrides: { '@vscode/vsce': { ...overrides['@vscode/vsce'], glob: publishPin } },
  }));
  writeFileSync(join(root, 'package-lock.json'), JSON.stringify({
    packages: { 'node_modules/@vscode/vsce': { version: '4.1.1' } },
  }));
  writeFileSync(join(root, '.github/vsce/package-lock.json'), JSON.stringify({
    packages: { 'node_modules/@vscode/vsce': { version: publishVersion } },
  }));
  return root;
}

describe('publish vsce parity', () => {
  it('passes when versions and override pins match', () => {
    const root = fixture();
    try {
      const result = checkRepoVsceParity(root);
      assert.equal(result.ok, true, result.errors.join('\n'));
      assert.equal(result.version, '4.1.1');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails naming the file and pin when an override differs', () => {
    const root = fixture({ publishPin: '15.0.0' });
    try {
      const result = checkRepoVsceParity(root);
      assert.equal(result.ok, false);
      assert.match(result.errors[0], /\.github\/vsce\/package\.json/);
      assert.match(result.errors[0], /glob/);
      assert.match(result.errors[0], /15\.0\.0/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails when the publish lockfile uses a different vsce version', () => {
    const root = fixture({ publishVersion: '4.2.0' });
    try {
      const result = checkRepoVsceParity(root);
      assert.equal(result.ok, false);
      assert.match(result.errors[0], /@vscode\/vsce/);
      assert.match(result.errors[0], /4\.2\.0/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('passes for the current repository configuration', () => {
    const result = checkRepoVsceParity();
    assert.equal(result.ok, true, result.errors.join('\n'));
  });

  const lock = { packages: { 'node_modules/@vscode/vsce': { version: '4.1.1' } } };
  const compare = (rootPackage, publishPackage) =>
    checkVsceParity({ rootPackage, publishPackage, rootLock: lock, publishLock: lock });

  it('passes when neither side has an override block', () => {
    const result = compare({ overrides: {} }, {});
    assert.equal(result.ok, true, result.errors.join('\n'));
  });

  it('reports an override block missing on one side', () => {
    for (const result of [compare({ overrides }, {}), compare({}, { overrides })]) {
      assert.equal(result.ok, false);
      assert.equal(result.errors.length, 2);
      assert.match(result.errors[0], /glob/);
      assert.match(result.errors[0], /missing/);
    }
  });
});
