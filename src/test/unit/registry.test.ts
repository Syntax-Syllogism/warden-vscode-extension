import * as assert from 'assert';
import { readFileSync } from 'fs';
import { join } from 'path';
import type { z } from 'zod';
import type { WardenCore } from '../../core/load';
import { buildCommands, registeredCommandIds } from '../../registry/commands';
import { commandPolicy } from '../../registry/overrides';
import { loadTestCore } from '../helpers';

suite('Command registry', () => {
	let core: WardenCore;
	suiteSetup(async () => { core = await loadTestCore(); });

	test('registeredCommandIds, package.json, buildCommands, and core descriptors are in parity', () => {
		const commands = buildCommands(core);
		const descriptorIds = core.commandDescriptors.map((descriptor) => `warden.${descriptor.id}`);
		const pkg = JSON.parse(readFileSync(join(__dirname, '../../../package.json'), 'utf8')) as {
			contributes: { commands: Array<{ command: string; title: string }> };
		};
		const pkgIds = registeredCommandIds(pkg);
		assert.strictEqual(commands.length, core.commandDescriptors.length);
		assert.deepStrictEqual(commands.map((command) => command.id), descriptorIds);
		assert.deepStrictEqual(pkgIds, descriptorIds);
		assert.deepStrictEqual(pkg.contributes.commands, commands.map((command) => ({ command: command.id, title: command.title })));
		assert.deepStrictEqual(registeredCommandIds(undefined), []);
	});

	test('registry exposes all non-skipped descriptor options', () => {
		const commands = buildCommands(core);
		for (const command of commands) {
			const policy = commandPolicy(command.coreId);
			const hints = core.uiHints(core[command.coreId].descriptor.optionsSchema as z.ZodType);
			for (const key of Object.keys(hints)) {
				if (key.endsWith('Doc') || policy.skipKeys?.includes(key)) { continue; }
				assert.ok(command.inputs.some((input) => input.key === key), `${command.coreId} missing ${key}`);
			}
			for (const skipped of policy.skipKeys ?? []) {
				assert.ok(!command.inputs.slice(1).some((input) => input.key === skipped), `${command.coreId} should skip ${skipped}`);
			}
		}
	});

	test('pins required, default, and enum options extracted from Zod schemas', () => {
		const commands = buildCommands(core);
		const byId = (id: string) => commands.find((command) => command.coreId === id)!;
		const inputOf = (id: string, key: string) => byId(id).inputs.find((input) => input.key === key)!;

		// Forced-required via policy
		assert.strictEqual(inputOf('provision', 'usersPath').required, true);
		assert.strictEqual(inputOf('restore', 'snapshotPath').required, true);
		// Optional string field stays optional
		assert.strictEqual(inputOf('provision', 'personasPath').required, false);
		// Required schema field stays required
		assert.strictEqual(inputOf('access', 'type').required, true);
		// Defaulted booleans are optional and carry their default value
		assert.strictEqual(inputOf('provision', 'cleanupOnFailure').required, false);
		assert.strictEqual(inputOf('provision', 'cleanupOnFailure').default, false);
		assert.strictEqual(inputOf('diff', 'verify').required, false);
		assert.strictEqual(inputOf('diff', 'verify').default, false);
		// Enum options extracted via ZodEnum instanceof check
		assert.ok(inputOf('access', 'type').options?.includes('record-type'));
		assert.deepStrictEqual(inputOf('provision', 'inputFormat').options, ['json', 'csv']);
		assert.strictEqual(inputOf('provision', 'inputFormat').dependsOn, 'usersPath');
		// Exclusive userTarget group preserved
		assert.strictEqual(inputOf('freeze', 'user').exclusiveGroup, 'userTarget');
		assert.strictEqual(inputOf('freeze', 'usersPath').exclusiveGroup, 'userTarget');
	});
});
