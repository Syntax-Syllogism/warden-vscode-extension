import * as assert from 'assert';
import type { WardenCore } from '../../core/load';
import { buildCommands } from '../../registry/commands';
import { planWarnings, previewValue, renderResult } from '../../runner/render';
import { loadTestCore } from '../helpers';

suite('Result rendering', () => {
	let core: WardenCore;
	suiteSetup(async () => { core = await loadTestCore(); });

	const commandOf = (id: string) => buildCommands(core).find((command) => command.coreId === id)!;

	test('renders lifecycle commands in human and CSV formats', () => {
		const lifecycle = { users: [], summary: { total: 0, changed: 0, unchanged: 0, failed: 0 } };
		for (const id of ['freeze', 'unfreeze', 'strip', 'restore'] as const) {
			const command = commandOf(id);
			const human = renderResult(command, lifecycle, core, {}, 'human');
			const csv = renderResult(command, lifecycle, core, {}, 'csv');
			assert.strictEqual(human, core.renderLifecycleResult(lifecycle, core.renderMessages));
			const expectedCsv = id === 'strip'
				? core.renderStripCsv(lifecycle)
				: id === 'restore'
					? core.renderRestoreCsv(lifecycle)
					: core.renderLifecycleCsv(lifecycle);
			assert.strictEqual(csv, expectedCsv);
		}
	});

	test('renders snapshot in human and CSV formats', () => {
		const snapshot = {
			schemaVersion: 1,
			org: 'user@example.com',
			capturedAt: '2026-12-24T00:00:00.000Z',
			users: [],
		};
		const expectedLifecycle = core.snapshotToLifecycleResult(snapshot as never);
		assert.strictEqual(renderResult(commandOf('snapshot'), snapshot, core, {}, 'human'), core.renderLifecycleResult(expectedLifecycle, core.renderMessages));
		assert.strictEqual(renderResult(commandOf('snapshot'), snapshot, core, {}, 'csv'), core.renderSnapshotCsv(expectedLifecycle));
	});

	test('renders provision in human and CSV formats', () => {
		const provision = { users: [], summary: { total: 0, created: 0, updated: 0, failed: 0, warnings: 0 } };
		assert.strictEqual(renderResult(commandOf('provision'), provision, core, { personasPath: 'personas.json' }, 'human'), core.renderProvisionHuman(provision, 'personas.json', core.renderMessages));
		assert.strictEqual(renderResult(commandOf('provision'), provision, core, {}, 'csv'), core.renderProvisionCsv(provision));
	});

	test('renders access target and user audits in human and CSV formats', () => {
		const result = {
			targetType: 'field',
			targetName: 'Account.Name',
			rows: [],
			stats: { totalActiveUsersWithAccess: 0, profileGrants: 0, permissionSetGrants: 0, permissionSetGroupGrants: 0 },
			warnings: [],
		};
		const command = commandOf('access');
		assert.strictEqual(renderResult(command, result, core, {}, 'human'), core.renderAccessResult(result as never, undefined));
		assert.strictEqual(renderResult(command, result, core, {}, 'csv'), core.serializeCsv([], core.getResolver('field').csvColumns()));
		assert.strictEqual(renderResult(command, result, core, { user: 'a@example.com' }, 'human'), core.renderAccessResult(result as never, 'a@example.com'));
		assert.strictEqual(renderResult(command, result, core, { user: 'a@example.com' }, 'csv'), core.serializeCsv([], core.reverseCsvColumns('field')));
	});

	test('renders diff and verify-conformance in human and CSV formats', () => {
		const command = commandOf('diff');
		const diffResult = {
			summary: { total: 0, compared: 0, wouldCreate: 0, failed: 0, changed: 0 },
			users: [],
			rows: [],
			warnings: [],
		};
		assert.strictEqual(renderResult(command, diffResult, core, {}, 'human'), core.renderUserDiffHuman(diffResult as never, core.renderMessages, { verbose: false }));
		assert.strictEqual(renderResult(command, diffResult, core, {}, 'csv'), core.renderUserDiffCsv(diffResult as never));
		const verdicts: never[] = [];
		assert.strictEqual(renderResult(command, verdicts, core, { verify: true }, 'human'), core.renderUserConformanceHuman(verdicts, core.renderMessages));
		assert.strictEqual(renderResult(command, verdicts, core, { verify: true }, 'csv'), core.renderUserConformanceCsv(verdicts));
	});

	test('previewValue summarizes freeze plans and unwraps other previews', () => {
		assert.deepStrictEqual(previewValue(commandOf('freeze'), { users: [] }, core), {
			users: [],
			summary: core.summarizeLifecycle([]),
		});
		assert.deepStrictEqual(previewValue(commandOf('unfreeze'), { users: [] }, core), {
			users: [],
			summary: core.summarizeLifecycle([]),
		});
		const inner = { ok: true };
		assert.strictEqual(previewValue(commandOf('strip'), { preview: inner }, core), inner);
	});

	test('planWarnings combines warnings and license shortfalls', () => {
		assert.deepStrictEqual(planWarnings({
			warnings: ['check'],
			licenses: [
				{ licenseName: 'Salesforce', shortfall: 2 },
				{ licenseName: 'Platform', shortfall: 0 },
			],
		}), ['check', 'License shortfall: Salesforce (2)']);
		assert.deepStrictEqual(planWarnings({}), []);
	});
});
