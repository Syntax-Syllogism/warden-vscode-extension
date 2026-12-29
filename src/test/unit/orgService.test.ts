import * as assert from 'assert';
import type { SfCore } from '../../core/load';
import { authorizationChoices, createOrgService } from '../../core/orgService';
import { withTempSfEnv } from '../helpers';

suite('Org service', () => {
	test('authorizationChoices preserves alias, default, and expired status and drops errored entries', () => {
		const choices = authorizationChoices([
			{ orgId: '1', username: 'a@example.com', aliases: ['dev'], configs: [], oauthMethod: 'web', isExpired: true },
			{ orgId: '2', username: 'plain@example.com', aliases: [], configs: [], oauthMethod: 'web', isExpired: false },
			{ orgId: '3', username: 'bad@example.com', aliases: [], configs: [], oauthMethod: 'web', isExpired: false, error: 'invalid' },
		], 'dev');
		assert.deepStrictEqual(choices, [
			{ label: 'dev (a@example.com)', value: 'dev', description: 'default, expired' },
			{ label: 'plain@example.com', value: 'plain@example.com', description: undefined },
		]);
	});

	test('resolveUsername, connect caching, invalidate, and listOrgs use @salesforce/core seam', async () => {
		const aliases = new Map<string, string>([['dev', 'admin@example.com']]);
		let connectionCount = 0;
		const fakeSf = {
			StateAggregator: {
				getInstance: async () => ({
					aliases: {
						resolveUsername: (value: string) => aliases.get(value) ?? value,
					},
				}),
			},
			AuthInfo: {
				listAllAuthorizations: async () => [
					{ orgId: '1', username: 'admin@example.com', aliases: ['dev'], configs: [], oauthMethod: 'web', isExpired: true },
					{ orgId: '2', username: 'broken@example.com', aliases: [], configs: [], oauthMethod: 'web', error: 'expired' },
				],
				create: async ({ username }: { username: string }) => ({ username }),
			},
			ConfigAggregator: {
				create: async () => ({
					getPropertyValue: (key: string) => (key === 'target-org' ? 'dev' : undefined),
				}),
			},
			Connection: {
				create: async ({ authInfo }: { authInfo: { username: string } }) => ({
					id: ++connectionCount,
					username: authInfo.username,
				}),
			},
		} as unknown as SfCore;

		const orgs = createOrgService(async () => fakeSf);
		assert.strictEqual(await orgs.resolveUsername('dev'), 'admin@example.com');
		assert.strictEqual(await orgs.resolveUsername('other@example.com'), 'other@example.com');
		assert.deepStrictEqual(await orgs.listOrgs(), [
			{ label: 'dev (admin@example.com)', value: 'dev', description: 'default, expired' },
		]);

		const first = await orgs.connect('dev');
		const second = await orgs.connect('admin@example.com');
		assert.strictEqual(first, second);
		assert.strictEqual(connectionCount, 1);

		await orgs.invalidate('dev');
		const third = await orgs.connect('dev');
		assert.notStrictEqual(third, first);
		assert.strictEqual(connectionCount, 2);
	});

	test('real @salesforce/core listOrgs completes with empty array on empty SF state directory', async () => {
		await withTempSfEnv(async () => {
			const orgs = createOrgService();
			assert.deepStrictEqual(await orgs.listOrgs(), []);
		});
	});
});
