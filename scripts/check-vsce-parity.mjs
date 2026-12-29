import { checkRepoVsceParity } from './vsce-parity.mjs';

const result = checkRepoVsceParity();
if (!result.ok) {
  console.error('Publish vsce parity check failed:');
  for (const error of result.errors) {
    console.error(`  - ${error}`);
  }
  process.exit(1);
}
console.log(`Publish vsce parity OK (${result.version}).`);
