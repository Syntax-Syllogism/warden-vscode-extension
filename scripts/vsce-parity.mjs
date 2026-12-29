import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function formatValue(value) {
  return value === undefined ? 'missing' : JSON.stringify(value);
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/**
 * Compares the root packaging lockfile and overrides with the isolated
 * publishing toolchain in .github/vsce.
 */
export function checkVsceParity({ rootPackage, publishPackage, rootLock, publishLock }) {
  const errors = [];
  const packaging = rootLock?.packages?.['node_modules/@vscode/vsce']?.version;
  const publishing = publishLock?.packages?.['node_modules/@vscode/vsce']?.version;
  if (packaging !== publishing) {
    errors.push(
      `.github/vsce/package-lock.json locks @vscode/vsce ${formatValue(publishing)} but package-lock.json uses ${formatValue(packaging)}. Run: npm install --prefix .github/vsce --package-lock-only --ignore-scripts --save-exact @vscode/vsce@${packaging}`
    );
  }

  // No block is valid once no pin is needed, as long as both files agree.
  const rootOverrides = rootPackage?.overrides?.['@vscode/vsce'] ?? {};
  const publishOverrides = publishPackage?.overrides?.['@vscode/vsce'] ?? {};
  if (typeof rootOverrides !== 'object' || Array.isArray(rootOverrides)) {
    errors.push('package.json overrides["@vscode/vsce"] must be an object with the version pins.');
  } else if (typeof publishOverrides !== 'object' || Array.isArray(publishOverrides)) {
    errors.push('.github/vsce/package.json overrides["@vscode/vsce"] must be an object with the version pins.');
  } else {
    const pins = [...new Set([...Object.keys(rootOverrides), ...Object.keys(publishOverrides)])].sort();
    for (const pin of pins) {
      if (rootOverrides[pin] !== publishOverrides[pin]) {
        errors.push(
          `.github/vsce/package.json overrides["@vscode/vsce"].${pin} is ${formatValue(publishOverrides[pin])}, expected ${formatValue(rootOverrides[pin])} from package.json.`
        );
      }
    }
  }

  return { ok: errors.length === 0, version: packaging, errors };
}

/** Reads both package/lock pairs from `root` and verifies they agree. */
export function checkRepoVsceParity(root = defaultRoot) {
  return checkVsceParity({
    rootPackage: readJson(join(root, 'package.json')),
    publishPackage: readJson(join(root, '.github/vsce/package.json')),
    rootLock: readJson(join(root, 'package-lock.json')),
    publishLock: readJson(join(root, '.github/vsce/package-lock.json')),
  });
}
