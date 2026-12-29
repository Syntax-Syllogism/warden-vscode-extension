import * as assert from 'assert';
import { COMMAND_POLICIES, commandPolicy } from '../../registry/overrides';

suite('Command overrides policy', () => {
	test('table entries provide expected policy rules', async () => {
		const cases = [
			{
				id: 'provision' as const,
				check: () => assert.deepStrictEqual(commandPolicy('provision').requiredKeys, ['usersPath']),
			},
			{
				id: 'access' as const,
				check: () => assert.strictEqual(commandPolicy('access').customFlow, 'access'),
			},
			{
				id: 'diff' as const,
				check: () => {
					const policy = commandPolicy('diff');
					assert.deepStrictEqual(policy.skipKeys, ['mode']);
					assert.deepStrictEqual(policy.deriveOptions?.({ user: 'Username:a@b.com' }), { mode: 'user' });
					assert.deepStrictEqual(policy.deriveOptions?.({}), { mode: 'persona' });
					assert.strictEqual(policy.omitOptionWhen?.verify?.({ mode: 'user' }), true);
					assert.strictEqual(policy.omitOptionWhen?.verify?.({ mode: 'persona' }), false);
				},
			},
			{
				id: 'strip' as const,
				check: () => assert.strictEqual(commandPolicy('strip').confirmPrompt, 'Apply the strip changes shown in the Warden output channel?'),
			},
			{
				id: 'snapshot' as const,
				check: async () => {
					const policy = commandPolicy('snapshot');
					assert.deepStrictEqual(policy.skipKeys, ['org']);
					const resolved = await policy.resolveOptions?.('dev', { resolveUsername: async (alias) => `${alias}@example.com` });
					assert.deepStrictEqual(resolved, { org: 'dev@example.com' });
				},
			},
			{
				id: 'restore' as const,
				check: () => {
					const policy = commandPolicy('restore');
					assert.deepStrictEqual(policy.requiredKeys, ['snapshotPath']);
					assert.deepStrictEqual(policy.includeGitIgnoredKeys, ['snapshotPath']);
				},
			},
		];
		assert.deepStrictEqual(Object.keys(COMMAND_POLICIES).sort(), cases.map((entry) => entry.id).sort());
		for (const entry of cases) {
			await entry.check();
		}
	});

	test('commands without overrides receive an empty default policy', () => {
		for (const id of ['freeze', 'unfreeze'] as const) {
			assert.deepStrictEqual(commandPolicy(id), {});
		}
	});
});
