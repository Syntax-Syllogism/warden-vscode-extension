import { defineConfig } from '@vscode/test-cli';
import { getVscodeEngineFloor } from './scripts/vscode-engine.mjs';

// Keep the bundle smoke test host aligned with engines.vscode.
export default defineConfig({
	label: 'min',
	version: getVscodeEngineFloor(),
	files: 'out/test/bundle/*.test.js',
});
