import { checkRepoVscodeEngineParity } from './vscode-engine.mjs';

const result = await checkRepoVscodeEngineParity();
if (!result.ok) {
  console.error('VS Code engine floor parity check failed:');
  for (const error of result.errors) {
    console.error(`  - ${error}`);
  }
  process.exit(1);
}
console.log(`VS Code engine floor parity OK (${result.floor}).`);
