# Testing

Tests are split into three suites:

- **Unit tests (`src/test/unit/*.test.ts`)** run directly under Mocha with no VS Code extension host: `registry`, `overrides`, `gather`, `render`, `outputPath`, `vsixContents`, and `orgService` (using the `loadSf` seam plus real `@salesforce/core` against an empty temp SF state directory).
- **Extension-host tests (`src/test/*.test.ts`)** run via `@vscode/test-cli` (`.vscode-test.mjs`): `runner`, `defFilePicker`, `wardenCommandsProvider`, and `activation`. Shared fakes live in `src/test/helpers.ts`.
- **Production bundle smoke test (`src/test/bundle/bundleSmoke.test.ts`)** runs via `.vscode-test.bundle.mjs` against `dist/extension.js` built with `node esbuild.js --production`. It activates the bundle, verifies bundled `warden-core` refreshes the command tree, and invokes a command handler against an empty temp SF state directory to exercise bundled `@salesforce/core`.

The ban on `child_process`, `node:child_process`, and `cross-spawn` is enforced by ESLint (`no-restricted-imports` and `no-restricted-syntax` in `eslint.config.mjs`) for `src/**/*.ts` excluding `src/test/**`.

Node-level checks in `scripts/*.test.mjs` run under `node --test`, outside the three suites: `vsce-parity` and `overrides-docs` run in `pretest`, and `vscode-engine` runs in CI as `npm run test:vscode-floor`.

Run the targeted unit suite with `npm run compile-tests && npm run test:unit`, or a targeted extension-host suite with `xvfb-run -a npm run test -- --grep 'Command runner'`. Full verification commands:

```sh
npm ci --ignore-scripts
./node_modules/.bin/tsc -p . --noEmit
npm run lint
npm run test:vscode-floor
npm run check:vsce-parity
xvfb-run -a npm run test
xvfb-run -a npm run test:bundle-smoke
npm run package:vsix
```

Manual smoke checks require an authenticated scratch org and a packaged VSIX. Exercise all eight commands, preview cancellation and apply for writes, snapshot JSON followed by restore, CSV output, CSV users with a custom delimiter, related records, record-type access, and schema validation.

## VSIX contents

`.vscodeignore` is an allowlist: a file ships only if a `!` line includes it. `scripts/check-vsix-contents.mjs` (`npm run check:vsix`) checks two modes:

- **Without arguments** it lists the files vsce would package and checks them against `package.json`, `README.md`, `CHANGELOG.md`, `LICENSE`, `dist/extension.js`, `media/**/*.{png,svg}` and `schemas/*.schema.json`. The four root files, `dist/extension.js`, and the icons and schemas named in `package.json` must exist.
- **With `--vsix <path>` (or a positional `<path>`)** it validates the exact entry names directly from length-delimited ZIP Central Directory and Local File Header records (rejecting embedded NUL bytes, invalid UTF-8, header name mismatches, multi-disk/ZIP64 headers and truncated or trailing archive bytes), verifies entry payloads and CRCs with `unzip -tqq`, and reads icon and schema references from the archived `extension/package.json` via `unzip -p` (never from the checkout's `package.json`), without importing `@vscode/vsce` or installing project dependencies. It requires `[Content_Types].xml`, `extension.vsixmanifest`, `extension/package.json`, `extension/readme.md`, `extension/changelog.md`, `extension/LICENSE.txt`, `extension/dist/extension.js`, and the icons and schemas named in the archived `extension/package.json` under `extension/`, and allows only `extension/media/**/*.{png,svg}` and `extension/schemas/*.schema.json` alongside them. Missing, unreadable, corrupt, empty, duplicate or unexpected entries, and invalid manifests or icon/schema paths, fail the check.

It runs in `npm run package:vsix`, in CI and in both Marketplace `build` and `publish` jobs. In the `publish` job, checkout is narrowed (non-cone sparse checkout) to `/.github/vsce/` and `/scripts/check-vsix-contents.mjs`, and the downloaded VSIX is verified before `azure/login`. To ship a new kind of file, update both `.vscodeignore` and the script.

## Publish vsce parity

CI verifies that the isolated publish toolchain in `.github/vsce` installs and runs `npm run check:vsce-parity` to confirm its locked `@vscode/vsce` version and `@vscode/vsce` override pins match the root `package-lock.json` and `package.json`. The same check is unit-tested by `npm run test:vsce-parity` (run in `pretest`), so a vsce or override update must keep both in step. Dependabot watches both `/` and `/.github/vsce` with a `vsce` group in each entry (excluding `@vscode/vsce` from the root `npm-minor-patch` group).
