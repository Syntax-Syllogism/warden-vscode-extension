# Change Log

All notable changes to the "warden-ext" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [Unreleased]

## [0.3.7] - 2026-12-29

### Changed

- Update `warden-core` to 0.11.0: an interrupted freeze or unfreeze now lists the users it finished, and provision results report each assignment the run created (`grants`)
- Register command handlers directly from `package.json` `contributes.commands` and derive `CommandId` from `warden-core`'s exported `CommandDescriptor` type
- Consolidate per-command registry, input, and runner policies into `src/registry/overrides.ts` (single derivation for `snapshot.org`)
- Replace local runner structural types and casts with `warden-core`'s exported `UseCase` and `UseCaseContext` types via a single adapter
- Read the first workspace folder live in both pickers and the command runner via `src/util/workspace.ts`
- Enforce the no-process-spawning rule via ESLint instead of a regex test and remove dead code (`filePicker.ts`, redundant branch, scaffold quickstart guide, constant `commandIcon` helper)
- Split tests into plain Mocha unit tests, extension-host tests with shared helpers, and a production-bundle smoke test in CI
- Drop the build-toolchain `glob`/`minimatch` overrides that have no effect and document why the rest remain

### Fixed

- Show what was already applied when an apply is cancelled or fails: render the partial result, count the users not attempted, warn that changes stay in the org and write the requested output file marked as partial
- Do not retry `apply` after an auth error; invalidate the session and prompt the user to re-run instead, including when the apply also reports a partial result or the session error is wrapped by core
- Report output-file write failures after a successful apply without falling through to the generic error handler
- Log and display a tree placeholder when loading the command registry fails instead of leaving an unhandled rejection and empty sidebar
- Limit the extension package (VSIX) to runtime files

## [0.3.6] - 2026-12-24

### Changed

- Provisioning reads user assignment state in batches instead of one lookup at a time

### Security

- Access audits now escape the values they put into SOQL queries, which prevents query injection (`warden-core` 0.9.0)

## [0.3.5] - 2026-12-15

### Changed

- Internal maintenance and tooling updates

## [0.3.4] - 2026-12-10

### Changed

- Internal maintenance and tooling updates

## [0.3.3] - 2026-11-23

### Security

- Resolved open Dependabot alerts in dependencies

### Fixed

- Package repository links now point to the warden-vscode-extension repository

## [0.3.1] - 2026-10-01

### Changed

- Updated to warden-core 0.4.1.
- Commands run in process through warden-core. The Warden CLI plugin is no longer required; authenticate with `sf org login`.
- Every write previews a plan before Apply, replacing dry-run. Strip snapshot, provision fail-on-insufficient-license, diff verbose, and restore no-prompt CLI-only inputs were removed.
- Added related-records, CSV format and delimiter options, record-type access, and CSV output files.
- Last-used inputs reset once because persistence now uses core option keys.
- Added JSON Schema validation for persona, users, and related-catalog definitions.

### Performance

- Against the `warden-dev` scratch org, the packaged extension bundle took 2.143 s cold and 0.501 s warm to preview and cancel provision with an empty users file, and 2.098 s cold and 0.796 s warm for an object access audit. Each cold run started a fresh process; the warm run repeated the command in that process. The earlier spawned-command baseline was 5.6 s. These scripted bundle measurements do not cover the installed-VSIX UI smoke checklist.

## [0.2.0] - 2026-07-27

### Added

- Synced the generated command registry with warden CLI v0.2.0, including profile-only flows, reverse-audit flags, CSV definition files, and `--output-file` capture with an Open File action.

## [0.1.0] - 2026-07-12

### Added

- Initial release — extracted from jawn-vscode-extension. Ships the 8 User Lifecycle commands (`SF Warden: Provision`, `Access`, `Strip`, `Freeze`, `Unfreeze`, `Snapshot`, `Restore`, `Diff`) targeting the standalone `@syntax-syllogism/warden` Salesforce CLI plugin, including the Strip dry-run/apply confirmation flow.
