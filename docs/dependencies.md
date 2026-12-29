# Dependency overrides

`package.json` cannot hold comments, so the reason for each per-package `glob`/`minimatch` override, and when to drop it, is recorded here. `npm run test:overrides-docs` (part of `pretest`) fails if this table and `package.json` disagree.

## Remaining overrides

| Package | Dependency | Forced version | Advisory | Why `npm update` does not cover it | Drop when |
| --- | --- | --- | --- | --- | --- |
| `@vscode/test-cli` | `glob` | `14.0.6` | [GHSA-qxr8-q827-836c][glob-ignore] (also [GHSA-3g3m-2fjr-6pw4][glob-abort] under `mocha`) | `@vscode/test-cli` 0.0.15 and `test-exclude` 8.0.0 declare `^13.0.6`, and no 13.x release fixes GHSA-qxr8. `mocha` 11 declares `^10.4.5`. | `@vscode/test-cli`, `mocha` and `test-exclude` all resolve a fixed `glob` from their own ranges. |
| `@vscode/test-cli` | `minimatch` | `11.0.10` | [GHSA-g3hv-75wg-m249][mm-globparts], [GHSA-c859-jr93-m5j4][mm-escape] | `@vscode/test-cli` declares `^10.2.5`, `test-exclude` `^10.2.2` and `mocha` 11 `^9.0.5`. No 9.x or 10.x release is fixed. | All three accept `minimatch` 11.0.8 or later. |
| `@vscode/vsce` | `minimatch` | `11.0.10` | [GHSA-g3hv-75wg-m249][mm-globparts], [GHSA-c859-jr93-m5j4][mm-escape] | `@vscode/vsce` 4.1.1 declares `^10.2.6`. No 10.x release is fixed. | `@vscode/vsce` accepts `minimatch` 11.0.8 or later. |

All four advisories are moderate severity. The `@vscode/vsce` override is repeated in `.github/vsce/package.json` (see [Publish vsce parity](testing.md#publish-vsce-parity)).

The top-level `diff`, `serialize-javascript` and `katex` overrides are not covered by this table.

## Why one block covers the test toolchain

An override under `@vscode/test-cli` applies to its whole dependency subtree, including `mocha` and `c8` > `test-exclude`, so those two need no block of their own.

Do not add a block for `mocha` or `test-exclude` that sets only one of the two keys. Such a block replaces the inherited rules for that package, and the key it leaves out falls back to the package's declared range. For `mocha`, a block without `glob` installs `glob` 10, and `npm run test:unit` then finds no test files.

A `mocha` installed outside `@vscode/test-cli` (for example, as a new direct dev dependency) is not covered. Run `npm audit` after adding one.

## Checking whether an override can go

1. Remove the key from `package.json`, and delete the package's block if that empties it. For `@vscode/vsce`, do the same in `.github/vsce/package.json`, including its `overrides` object if nothing is left in it.
2. Run `npm install --ignore-scripts`, then `npm audit` and `npm ls glob minimatch --all`.
3. For `@vscode/vsce`, also regenerate and audit the isolated publish tree:

   ```sh
   npm install --prefix .github/vsce --package-lock-only --ignore-scripts
   npm audit --prefix .github/vsce
   npm ls --prefix .github/vsce --package-lock-only glob minimatch --all
   ```

4. If an advisory returns in either tree, restore the pin and the lockfiles. Otherwise remove its row from the table above now, because `npm test` checks the table first.
5. Run `npm run check-types`, `npm run lint`, `npm run check:vsce-parity`, `xvfb-run -a npm test` and `npm run package:vsix`. If any fails, restore the pin, the lockfiles and the row.

[glob-ignore]: https://github.com/advisories/GHSA-qxr8-q827-836c
[glob-abort]: https://github.com/advisories/GHSA-3g3m-2fjr-6pw4
[mm-globparts]: https://github.com/advisories/GHSA-g3hv-75wg-m249
[mm-escape]: https://github.com/advisories/GHSA-c859-jr93-m5j4
