# Extending the Extension

Add use cases and option hints in warden-core first. Pin its released version in `package.json` and run `npm run sync:contributes`. Command handlers are registered automatically from `package.json` `contributes.commands`. Add a human/CSV renderer mapping in `src/runner/render.ts`, and any command-specific prompt or policy rules in `src/registry/overrides.ts`.

New hint kinds need an `InputKind` definition in `src/registry/types.ts`, UI handling in `src/input/gatherInputs.ts`, and focused tests. Keep options as core keys. Avoid adding CLI flags or generated manifest code.

If core's descriptors or hints cannot express a prompt, fix the core API and release it before changing the extension.
