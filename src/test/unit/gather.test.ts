import * as assert from 'assert';
import type { WardenCore } from '../../core/load';
import { gatherInputs, type InputApi } from '../../input/gatherInputs';
import { buildCommands } from '../../registry/commands';
import { loadTestCore, makeStore } from '../helpers';

suite('Input gathering', () => {
	let core: WardenCore;
	suiteSetup(async () => { core = await loadTestCore(); });

	test('uses core keys, detects CSV format, and prompts for dependent delimiter', async () => {
		const store = makeStore();
		const command = buildCommands(core).find((entry) => entry.coreId === 'provision')!;
		await store.set(command.id, 'inputFormat', 'json');
		const prompted: string[] = [];
		const api: InputApi = {
			pickOrg: async () => 'dev',
			pickDefFile: async ({ flag }) => flag.key === 'usersPath' ? 'input/users.csv' : undefined,
			showInputBox: async (options) => {
				prompted.push(options.prompt ?? '');
				return options.prompt === 'CSV list delimiter' ? '|' : undefined;
			},
			showQuickPick: async (items) => {
				assert.strictEqual(items[0]?.label, 'csv');
				return items[0] as never;
			},
			showBooleanPick: async () => [],
		};
		const gathered = await gatherInputs(command, store, core, api);
		assert.strictEqual(gathered?.org, 'dev');
		assert.deepStrictEqual(gathered?.options, { usersPath: 'input/users.csv', inputFormat: 'csv', csvListDelimiter: '|' });
		assert.ok(prompted.includes('CSV list delimiter'));
	});

	test('uses defaultTargetOrg when no last-used org exists', async () => {
		let seenLastValue: string | undefined;
		const command = buildCommands(core).find((entry) => entry.coreId === 'freeze')!;
		const api: InputApi = {
			getDefaultTargetOrg: () => 'sandbox',
			pickOrg: async (lastValue) => { seenLastValue = lastValue; return undefined; },
			pickDefFile: async () => undefined,
			showInputBox: async () => undefined,
			showQuickPick: async () => undefined,
			showBooleanPick: async () => undefined,
		};
		assert.strictEqual(await gatherInputs(command, makeStore(), core, api), undefined);
		assert.strictEqual(seenLastValue, 'sandbox');
	});

	test('canceling a required restore snapshot stops input gathering and includes gitignored files', async () => {
		const command = buildCommands(core).find((entry) => entry.coreId === 'restore')!;
		assert.strictEqual(command.inputs.find((input) => input.key === 'snapshotPath')?.required, true);
		let includeGitIgnored: boolean | undefined;
		const api: InputApi = {
			pickOrg: async () => 'dev',
			pickDefFile: async ({ flag, includeGitIgnored: flagIgnored }) => {
				assert.strictEqual(flag.key, 'snapshotPath');
				includeGitIgnored = flagIgnored;
				return undefined;
			},
			showInputBox: async () => { assert.fail('Gathering continued after cancel'); },
			showQuickPick: async () => { assert.fail('Gathering continued after cancel'); },
			showBooleanPick: async () => { assert.fail('Gathering continued after cancel'); },
		};
		assert.strictEqual(await gatherInputs(command, makeStore(), core, api), undefined);
		assert.strictEqual(includeGitIgnored, true);
	});

	test('diff user mode derives mode and omits verify', async () => {
		const command = buildCommands(core).find((entry) => entry.coreId === 'diff')!;
		let booleanLabels: string[] = [];
		const api: InputApi = {
			pickOrg: async () => 'dev',
			pickDefFile: async () => undefined,
			showInputBox: async (options) => options.prompt === 'User match (field:value)' ? 'Username:user@example.com' : options.prompt === 'Reference user match (field:value)' ? 'Username:baseline@example.com' : undefined,
			showQuickPick: async (items) => items.find((item) => item.label === 'User match (field:value)') as never,
			showBooleanPick: async (items) => { booleanLabels = items.map((item) => item.label); return []; },
		};
		const gathered = await gatherInputs(command, makeStore(), core, api);
		assert.strictEqual(gathered?.options.mode, 'user');
		assert.strictEqual(gathered?.options.against, 'Username:baseline@example.com');
		assert.ok(!booleanLabels.includes('Verify conformance'));
	});

	test('snapshot leaves org derivation to the runner', async () => {
		const command = buildCommands(core).find((entry) => entry.coreId === 'snapshot')!;
		const api: InputApi = {
			pickOrg: async () => 'dev-alias',
			pickDefFile: async () => undefined,
			showInputBox: async (options) => options.prompt === 'User match (field:value)' ? 'Username:user@example.com' : undefined,
			showQuickPick: async (items) => items.find((item) => item.label === 'User match (field:value)') as never,
			showBooleanPick: async () => [],
		};
		const gathered = await gatherInputs(command, makeStore(), core, api);
		assert.strictEqual(gathered?.org, 'dev-alias');
		assert.strictEqual('org' in (gathered?.options ?? {}), false);
	});

	test('access custom flow supports user audit with sobject scope', async () => {
		const command = buildCommands(core).find((entry) => entry.coreId === 'access')!;
		const api: InputApi = {
			pickOrg: async () => 'dev',
			pickDefFile: async () => undefined,
			showQuickPick: async (items) => {
				if (items.some((item) => item.label === 'field')) { return items.find((item) => item.label === 'field') as never; }
				if (items.some((item) => item.label === "Audit a user's access")) { return items.find((item) => item.label === "Audit a user's access") as never; }
				return items.find((item) => item.label === 'SObject API name') as never;
			},
			showInputBox: async (options) => {
				if (options.prompt?.toLowerCase().includes('user')) { return 'Username:a@example.com'; }
				if (options.prompt?.toLowerCase().includes('sobject')) { return 'Account'; }
				return undefined;
			},
			showBooleanPick: async () => [],
		};
		const gathered = await gatherInputs(command, makeStore(), core, api);
		assert.deepStrictEqual(gathered?.options, { type: 'field', user: 'Username:a@example.com', sobject: 'Account' });
	});
});
