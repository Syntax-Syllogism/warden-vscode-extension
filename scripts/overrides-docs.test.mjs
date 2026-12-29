import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

/** Per-package overrides only; top-level version strings are not tracked in the table. */
function declaredOverrides() {
  return Object.entries(JSON.parse(read('package.json')).overrides)
    .filter(([, value]) => typeof value === 'object')
    .flatMap(([name, pins]) => Object.entries(pins).map(([dependency, version]) => `${name} ${dependency} ${version}`))
    .sort();
}

function documentedOverrides() {
  const row = /^\| `([^`]+)` \| `([^`]+)` \| `([^`]+)` \|/gm;
  return [...read('docs/dependencies.md').matchAll(row)]
    .map(([, name, dependency, version]) => `${name} ${dependency} ${version}`)
    .sort();
}

describe('dependency override docs', () => {
  it('lists every per-package override with its pinned version', () => {
    assert.deepEqual(documentedOverrides(), declaredOverrides());
  });
});
