import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SEMVER_PART = '(?:0|[1-9]\\d*)';
const ENGINE_FLOOR_PATTERN = new RegExp(`^\\^?(${SEMVER_PART}\\.${SEMVER_PART}\\.${SEMVER_PART})$`);
let importCounter = 0;

function formatValue(value) {
  return value === undefined ? 'missing' : JSON.stringify(value);
}

async function importFresh(filePath) {
  importCounter += 1;
  return import(`${pathToFileURL(filePath).href}?v=${importCounter}`);
}

/**
 * Extracts the exact VS Code version floor from package.json engines.vscode.
 * Accepts `^X.Y.Z` or `X.Y.Z` with non-leading-zero SemVer components and
 * rejects looser or malformed ranges.
 */
export function parseVscodeEngineFloor(range) {
  if (typeof range !== 'string') {
    throw new Error('package.json engines.vscode must be a string (e.g. "^1.125.0").');
  }
  const match = ENGINE_FLOOR_PATTERN.exec(range.trim());
  if (!match) {
    throw new Error(
      `package.json engines.vscode must be "^X.Y.Z" or "X.Y.Z" without leading zeros, got ${formatValue(range)}.`
    );
  }
  return match[1];
}

/**
 * Reads package.json under `root` and returns the VS Code engine floor.
 */
export function getVscodeEngineFloor(root = defaultRoot) {
  const pkgPath = join(root, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  return parseVscodeEngineFloor(pkg.engines?.vscode);
}

function checkTestConfigFloor(config, fileName, floor, enginesVscode, errors) {
  const configs = Array.isArray(config)
    ? config
    : (config ? [config] : []);
  const minConfigs = configs.filter((entry) => entry?.label === 'min');
  if (minConfigs.length !== 1) {
    errors.push(
      `${fileName} must define exactly one config with label "min", found ${minConfigs.length}.`
    );
  } else if (minConfigs[0].version !== floor) {
    errors.push(
      `${fileName} "min" version is ${formatValue(minConfigs[0].version)}, expected "${floor}" to match engines.vscode (${formatValue(enginesVscode)}).`
    );
  }
}

/**
 * Verifies that engines.vscode, devDependencies["@types/vscode"],
 * .vscode-test.mjs, and .vscode-test.bundle.mjs all agree on the floor version.
 */
export function checkVscodeEngineParity({ pkg, vscodeTestConfig, bundleTestConfig }) {
  const errors = [];
  let floor;
  try {
    floor = parseVscodeEngineFloor(pkg?.engines?.vscode);
  } catch (err) {
    return { ok: false, floor: undefined, errors: [err.message] };
  }

  const typesVersion = pkg?.devDependencies?.['@types/vscode'];
  if (typesVersion !== floor) {
    errors.push(
      `devDependencies["@types/vscode"] is ${formatValue(typesVersion)}, expected exact "${floor}" to match engines.vscode (${formatValue(pkg.engines.vscode)}).`
    );
  }

  checkTestConfigFloor(vscodeTestConfig, '.vscode-test.mjs', floor, pkg.engines.vscode, errors);
  checkTestConfigFloor(bundleTestConfig, '.vscode-test.bundle.mjs', floor, pkg.engines.vscode, errors);

  return { ok: errors.length === 0, floor, errors };
}

/**
 * Loads package.json, .vscode-test.mjs, and .vscode-test.bundle.mjs from `root`
 * and checks parity across all of them.
 */
export async function checkRepoVscodeEngineParity(root = defaultRoot) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const vscodeTestModule = await importFresh(join(root, '.vscode-test.mjs'));
  const bundleTestModule = await importFresh(join(root, '.vscode-test.bundle.mjs'));
  return checkVscodeEngineParity({
    pkg,
    vscodeTestConfig: vscodeTestModule.default,
    bundleTestConfig: bundleTestModule.default,
  });
}
