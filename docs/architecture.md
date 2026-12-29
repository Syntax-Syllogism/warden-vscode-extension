# Architecture

`src/extension.ts` registers one command handler per ID listed in `package.json` `contributes.commands` (via `registeredCommandIds`). It begins loading warden-core in a memoized promise, then builds the descriptor registry and refreshes the sidebar. If loading fails, it logs the stack to the output channel and shows an error placeholder in the tree while keeping the rejection for command handlers. Each handler awaits that promise, checks the authenticated org list, gathers options, and calls the runner.

`src/core/load.ts` sets Salesforce log disabling environment variables before dynamic imports. `src/core/orgService.ts` lists existing authorizations through `@salesforce/core`, filters authorizations with errors, resolves aliases, and caches connections by username. The CLI is used only as a terminal login shortcut when no authenticated org is available.

`src/registry/commands.ts` translates core descriptors and `uiHints()` into UI input definitions using per-command policies from `src/registry/overrides.ts`. `src/input/gatherInputs.ts` translates those definitions into option keys without runtime VS Code imports (`src/input/vscodeInputApi.ts` supplies the VS Code adapter). `src/runner/commandRunner.ts` validates options and orchestrates core use cases via warden-core's exported `UseCase` and `UseCaseContext` types; `src/runner/outputPath.ts` enforces workspace containment using the live root from `src/util/workspace.ts`; `src/runner/render.ts` translates results to human and CSV output.

The boundaries are deliberate: core owns command behavior and validation; the extension owns VS Code prompts, file output, progress, and notifications. `OrgService`, `InputApi`, `createOrgService(loadSf)`, and `getWorkspaceFolder` are seams for tests.
