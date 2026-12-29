import * as assert from 'assert';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { WardenCore } from '../core/load';
import type { GatheredInputs } from '../input/gatherInputs';
import { buildCommands } from '../registry/commands';
import { createCommandRunner } from '../runner/commandRunner';
import { fakeCore, loadTestCore, makeDeps } from './helpers';

suite('Command runner', () => {
	let core: WardenCore;
	suiteSetup(async () => { core = await loadTestCore(); });

	const commandOf = (id: string) => buildCommands(core).find((entry) => entry.coreId === id)!;

	test('every write command previews and applies its exact plan only after approval', async () => {
		const lifecycle = { users: [], summary: { total: 0, changed: 0, unchanged: 0, failed: 0 } };
		const provision = { users: [], summary: { total: 0, created: 0, updated: 0, failed: 0, warnings: 0 } };
		for (const coreId of ['provision', 'freeze', 'unfreeze', 'strip', 'restore'] as const) {
			const parsedOptions = { user: 'Username:test@example.com' };
			const result = coreId === 'provision' ? provision : lifecycle;
			const plan = coreId === 'freeze' || coreId === 'unfreeze'
				? { users: [], warnings: ['check'] }
				: { preview: result, warnings: ['check'] };
			const connection = {};
			let planCount = 0;
			let applyCount = 0;
			const fakeCase = {
				kind: 'write',
				descriptor: { optionsSchema: { safeParse: () => ({ success: true, data: parsedOptions }) } },
				plan: async (conn: unknown, options: unknown) => {
					assert.strictEqual(conn, connection, coreId);
					assert.strictEqual(options, parsedOptions, coreId);
					planCount++;
					return plan;
				},
				apply: async (conn: unknown, value: unknown) => {
					assert.strictEqual(conn, connection, coreId);
					assert.strictEqual(value, plan, coreId);
					applyCount++;
					return result;
				},
			};
			const customCore = fakeCore(core, { [coreId]: fakeCase });
			const command = commandOf(coreId);
			const inputs: GatheredInputs = { org: 'dev', options: parsedOptions, display: ['User: test'] };

			const cancelled = makeDeps({ core: customCore, orgs: { connect: async () => connection as never }, approval: 'Cancel' });
			await createCommandRunner(cancelled.deps).run(command, inputs);
			assert.strictEqual(planCount, 1, coreId);
			assert.strictEqual(applyCount, 0, coreId);
			assert.ok(cancelled.output.lines.some((line) => line.includes('Preview')), coreId);
			assert.ok(cancelled.output.lines.some((line) => line.includes('warning: check')), coreId);
			if (coreId === 'strip') {
				assert.strictEqual(cancelled.warningMessages[0], 'Apply the strip changes shown in the Warden output channel?');
			}

			const applied = makeDeps({ core: customCore, orgs: { connect: async () => connection as never }, approval: 'Apply' });
			await createCommandRunner(applied.deps).run(command, inputs);
			assert.strictEqual(planCount, 2, coreId);
			assert.strictEqual(applyCount, 1, coreId);
		}
	});

	test('CSV and JSON files are written from the final result', async () => {
		const root = mkdtempSync(join(tmpdir(), 'warden-result-'));
		try {
			const result = { users: [], summary: { total: 0, changed: 0, unchanged: 0, failed: 0 } };
			const customCore = fakeCore(core, {
				strip: {
					kind: 'write',
					descriptor: { optionsSchema: { safeParse: () => ({ success: true, data: { user: 'Username:test@example.com' } }) } },
					plan: async () => ({ preview: result, warnings: [] }),
					apply: async () => result,
				},
			});
			const harness = makeDeps({ core: customCore, approval: 'Apply', getWorkspaceFolder: () => root });
			const runner = createCommandRunner(harness.deps);
			const command = commandOf('strip');
			const inputs: GatheredInputs = { org: 'dev', options: { user: 'Username:test@example.com' }, display: [], outputFile: 'report.csv' };
			await runner.run(command, inputs);
			assert.strictEqual(readFileSync(join(root, 'report.csv'), 'utf8'), core.renderStripCsv(result));
			inputs.outputFile = 'report.json';
			await runner.run(command, inputs);
			assert.deepStrictEqual(JSON.parse(readFileSync(join(root, 'report.json'), 'utf8')), result);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test('auth failure invalidates the connection and retries planning once', async () => {
		const connections = [{ id: 1 }, { id: 2 }];
		const calls: string[] = [];
		const result = { users: [], summary: { total: 0, changed: 0, unchanged: 0, failed: 0 } };
		const plan = { preview: result, warnings: [] };
		const customCore = fakeCore(core, {
			strip: {
				kind: 'write',
				descriptor: { optionsSchema: { safeParse: () => ({ success: true, data: { user: 'Username:test@example.com' } }) } },
				plan: async (conn: { id: number }) => {
					calls.push(`plan:${conn.id}`);
					if (conn.id === 1) { throw Object.assign(new Error('Session expired'), { code: 'INVALID_SESSION_ID' }); }
					return plan;
				},
				apply: async (conn: { id: number }, value: unknown) => {
					calls.push(`apply:${conn.id}`);
					assert.strictEqual(value, plan);
					return result;
				},
			},
		});
		let connectionIndex = 0;
		const harness = makeDeps({
			core: customCore,
			approval: 'Apply',
			orgs: {
				connect: async () => { calls.push('connect'); return connections[connectionIndex++] as never; },
				invalidate: async (value: string) => { assert.strictEqual(value, 'dev'); calls.push('invalidate'); },
			},
		});
		await createCommandRunner(harness.deps).run(commandOf('strip'), { org: 'dev', options: { user: 'Username:test@example.com' }, display: [] });
		assert.deepStrictEqual(calls, ['connect', 'plan:1', 'invalidate', 'connect', 'plan:2', 'apply:2']);
		assert.deepStrictEqual(harness.errorMessages, []);
	});

	test('auth failure during apply invalidates connection without retrying', async () => {
		const calls: string[] = [];
		const result = { users: [], summary: { total: 0, changed: 0, unchanged: 0, failed: 0 } };
		const plan = { preview: result, warnings: [] };
		const customCore = fakeCore(core, {
			strip: {
				kind: 'write',
				descriptor: { optionsSchema: { safeParse: () => ({ success: true, data: { user: 'Username:test@example.com' } }) } },
				plan: async () => { calls.push('plan'); return plan; },
				apply: async () => {
					calls.push('apply');
					throw Object.assign(new Error('Session expired'), { code: 'INVALID_SESSION_ID' });
				},
			},
		});
		const harness = makeDeps({
			core: customCore,
			approval: 'Apply',
			orgs: {
				connect: async () => { calls.push('connect'); return {} as never; },
				invalidate: async (value: string) => { assert.strictEqual(value, 'dev'); calls.push('invalidate'); },
			},
		});
		await createCommandRunner(harness.deps).run(commandOf('strip'), { org: 'dev', options: { user: 'Username:test@example.com' }, display: [] });
		assert.deepStrictEqual(calls, ['connect', 'plan', 'apply', 'invalidate']);
		assert.strictEqual(harness.errorMessages.length, 1);
		assert.match(harness.errorMessages[0], /re-run/i);
		assert.doesNotMatch(harness.errorMessages[0], /Unexpected error/);
	});

	test('output write failure after apply reports changes were applied', async () => {
		const root = mkdtempSync(join(tmpdir(), 'warden-write-fail-'));
		try {
			// Create a regular file named "reports" so writing "reports/out.json" fails.
			writeFileSync(join(root, 'reports'), 'not a directory');
			const result = { users: [], summary: { total: 0, changed: 1, unchanged: 0, failed: 0 } };
			const customCore = fakeCore(core, {
				strip: {
					kind: 'write',
					descriptor: { optionsSchema: { safeParse: () => ({ success: true, data: { user: 'Username:test@example.com' } }) } },
					plan: async () => ({ preview: result, warnings: [] }),
					apply: async () => result,
				},
			});
			const harness = makeDeps({ core: customCore, approval: 'Apply', getWorkspaceFolder: () => root });
			await createCommandRunner(harness.deps).run(commandOf('strip'), {
				org: 'dev',
				options: { user: 'Username:test@example.com' },
				display: [],
				outputFile: 'reports/out.json',
			});
			assert.strictEqual(harness.errorMessages.length, 1);
			assert.ok(harness.errorMessages[0].startsWith('Changes were applied, but writing reports/out.json failed:'), harness.errorMessages[0]);
			assert.doesNotMatch(harness.errorMessages[0], /Unexpected error/);
			assert.ok(harness.output.lines.some((line) => line.includes('\nResult\n')));
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test('invalid options stop before opening an org connection', async () => {
		let connected = false;
		const customCore = fakeCore(core, {
			access: { kind: 'read', descriptor: { optionsSchema: { safeParse: () => ({ success: false, error: { issues: [{ message: 'type required' }] } }) } } },
		});
		const harness = makeDeps({
			core: customCore,
			orgs: { connect: async () => { connected = true; return {} as never; } },
		});
		await createCommandRunner(harness.deps).run(commandOf('access'), { org: 'dev', options: {}, display: [] });
		assert.strictEqual(connected, false);
		assert.deepStrictEqual(harness.errorMessages, ['Invalid options']);
		assert.ok(harness.output.lines.some((line) => line.includes('type required')));
	});

	test('snapshot resolves org alias once in runner without mutating gathered options', async () => {
		let receivedOptions: unknown;
		const snapshotResult = { schemaVersion: 1, org: 'admin@example.com', capturedAt: '2026-12-24T00:00:00.000Z', users: [] };
		const customCore = fakeCore(core, {
			snapshot: {
				kind: 'read',
				descriptor: {
					optionsSchema: {
						safeParse: (value: unknown) => {
							receivedOptions = value;
							return { success: true, data: value };
						},
					},
				},
				run: async () => snapshotResult,
			},
		});
		const harness = makeDeps({
			core: customCore,
			orgs: { resolveUsername: async (alias: string) => alias === 'dev-alias' ? 'admin@example.com' : alias },
		});
		const inputs: GatheredInputs = { org: 'dev-alias', options: { user: 'Username:a@b.com' }, display: [] };
		await createCommandRunner(harness.deps).run(commandOf('snapshot'), inputs);
		assert.deepStrictEqual(receivedOptions, { user: 'Username:a@b.com', org: 'admin@example.com' });
		assert.strictEqual('org' in inputs.options, false);
		assert.deepStrictEqual(harness.errorMessages, []);
	});

	test('Warden cancellation is reported without an error notification', async () => {
		const customCore = fakeCore(core, {
			access: {
				kind: 'read',
				descriptor: { optionsSchema: { safeParse: () => ({ success: true, data: { type: 'field', target: 'Account.Name' } }) } },
				run: async (_conn: unknown, _options: unknown, ctx: { signal: AbortSignal }) => {
					assert.strictEqual(ctx.signal.aborted, true);
					throw new core.WardenError('cancelled', 'Cancelled');
				},
			},
		});
		const harness = makeDeps({ core: customCore, isCancelled: true });
		await createCommandRunner(harness.deps).run(commandOf('access'), { org: 'dev', options: { type: 'field', target: 'Account.Name' }, display: [] });
		assert.deepStrictEqual(harness.infoMessages, ['SF Warden: Access cancelled.']);
		assert.deepStrictEqual(harness.errorMessages, []);
	});

	test('reads workspace folder live when a folder appears after runner creation', async () => {
		let folder: string | undefined;
		const root = mkdtempSync(join(tmpdir(), 'warden-live-ws-'));
		try {
			const result = { users: [], summary: { total: 0, changed: 0, unchanged: 0, failed: 0 } };
			const customCore = fakeCore(core, {
				strip: {
					kind: 'write',
					descriptor: { optionsSchema: { safeParse: () => ({ success: true, data: { user: 'Username:test@example.com' } }) } },
					plan: async () => ({ preview: result, warnings: [] }),
					apply: async () => result,
				},
			});
			const harness = makeDeps({ core: customCore, approval: 'Apply', getWorkspaceFolder: () => folder });
			const runner = createCommandRunner(harness.deps);
			const inputs: GatheredInputs = { org: 'dev', options: { user: 'Username:test@example.com' }, display: [], outputFile: 'late.json' };

			await runner.run(commandOf('strip'), inputs);
			assert.deepStrictEqual(harness.errorMessages, ['Output file must be a non-empty path inside the current workspace.']);

			folder = root;
			await runner.run(commandOf('strip'), inputs);
			assert.deepStrictEqual(JSON.parse(readFileSync(join(root, 'late.json'), 'utf8')), result);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test('workspace folder changing during apply rejects before mkdir and reports changes were applied', async () => {
		const oldRoot = mkdtempSync(join(tmpdir(), 'warden-old-ws-'));
		const newRoot = mkdtempSync(join(tmpdir(), 'warden-new-ws-'));
		let folder: string | undefined = oldRoot;
		try {
			const result = { users: [], summary: { total: 0, changed: 1, unchanged: 0, failed: 0 } };
			const customCore = fakeCore(core, {
				strip: {
					kind: 'write',
					descriptor: { optionsSchema: { safeParse: () => ({ success: true, data: { user: 'Username:test@example.com' } }) } },
					plan: async () => ({ preview: result, warnings: [] }),
					apply: async () => {
						folder = newRoot;
						return result;
					},
				},
			});
			const harness = makeDeps({ core: customCore, approval: 'Apply', getWorkspaceFolder: () => folder });
			await createCommandRunner(harness.deps).run(commandOf('strip'), {
				org: 'dev',
				options: { user: 'Username:test@example.com' },
				display: [],
				outputFile: 'nested/out.json',
			});
			assert.strictEqual(existsSync(join(oldRoot, 'nested')), false);
			assert.strictEqual(existsSync(join(newRoot, 'nested')), false);
			assert.strictEqual(harness.errorMessages.length, 1);
			assert.strictEqual(
				harness.errorMessages[0],
				'Changes were applied, but writing nested/out.json failed: Output file must be a non-empty path inside the current workspace.',
			);
			assert.deepStrictEqual(harness.infoMessages, []);
			assert.ok(harness.output.lines.some((line) => line.includes('\nResult\n')));
		} finally {
			rmSync(oldRoot, { recursive: true, force: true });
			rmSync(newRoot, { recursive: true, force: true });
		}
	});

	test('workspace folder changing during mkdir still rejects through post-apply failure path', async () => {
		const oldRoot = mkdtempSync(join(tmpdir(), 'warden-mkdir-old-'));
		const newRoot = mkdtempSync(join(tmpdir(), 'warden-mkdir-new-'));
		let folderCalls = 0;
		// 1st call: initial pre-run check; 2nd call: pre-mkdir check; 3rd call: post-mkdir check.
		const getWorkspaceFolder = () => {
			folderCalls++;
			return folderCalls >= 3 ? newRoot : oldRoot;
		};
		try {
			const result = { users: [], summary: { total: 0, changed: 1, unchanged: 0, failed: 0 } };
			const customCore = fakeCore(core, {
				strip: {
					kind: 'write',
					descriptor: { optionsSchema: { safeParse: () => ({ success: true, data: { user: 'Username:test@example.com' } }) } },
					plan: async () => ({ preview: result, warnings: [] }),
					apply: async () => result,
				},
			});
			const harness = makeDeps({ core: customCore, approval: 'Apply', getWorkspaceFolder });
			await createCommandRunner(harness.deps).run(commandOf('strip'), {
				org: 'dev',
				options: { user: 'Username:test@example.com' },
				display: [],
				outputFile: 'nested/out.json',
			});
			assert.strictEqual(folderCalls, 3);
			assert.strictEqual(existsSync(join(oldRoot, 'nested')), true);
			assert.strictEqual(existsSync(join(oldRoot, 'nested', 'out.json')), false);
			assert.strictEqual(existsSync(join(newRoot, 'nested', 'out.json')), false);
			assert.strictEqual(harness.errorMessages.length, 1);
			assert.strictEqual(
				harness.errorMessages[0],
				'Changes were applied, but writing nested/out.json failed: Output file must be a non-empty path inside the current workspace.',
			);
			assert.deepStrictEqual(harness.infoMessages, []);
			assert.ok(harness.output.lines.some((line) => line.includes('\nResult\n')));
		} finally {
			rmSync(oldRoot, { recursive: true, force: true });
			rmSync(newRoot, { recursive: true, force: true });
		}
	});

	const lifecycleUser = (key: string, status: string, actions: string[] = [], errors: string[] = []) => ({
		key, status, actions: actions.map((action) => ({ key: action })), skipped: [], warnings: [], errors,
	});
	const lifecyclePartial = (...users: Array<ReturnType<typeof lifecycleUser>>) => ({
		summary: { total: users.length, changed: 0, unchanged: 0, failed: 0 }, users,
	});
	const planned = (...keys: string[]) => ({ preview: lifecyclePartial(...keys.map((key) => lifecycleUser(key, 'planned'))), warnings: [] });

	/** Run a write command whose apply throws, with an output file in a temporary workspace. */
	const runInterrupted = async (options: {
		coreId?: string;
		plan: unknown;
		thrown: () => unknown;
		outputFile?: string;
		beforeThrow?: (root: string) => void;
		orgs?: Parameters<typeof makeDeps>[0]['orgs'];
		verify: (harness: ReturnType<typeof makeDeps>, root: string) => void;
	}): Promise<void> => {
		const coreId = options.coreId ?? 'strip';
		const root = mkdtempSync(join(tmpdir(), 'warden-interrupted-'));
		try {
			const customCore = fakeCore(core, {
				[coreId]: {
					kind: 'write',
					descriptor: { optionsSchema: { safeParse: () => ({ success: true, data: {} }) } },
					plan: async () => options.plan,
					apply: async () => {
						options.beforeThrow?.(root);
						throw options.thrown();
					},
				},
			});
			const harness = makeDeps({ core: customCore, approval: 'Apply', orgs: options.orgs, getWorkspaceFolder: () => root });
			await createCommandRunner(harness.deps).run(commandOf(coreId), { org: 'dev', options: {}, display: [], outputFile: options.outputFile ?? 'out.json' });
			options.verify(harness, root);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	};

	const partial = () => lifecyclePartial(
		lifecycleUser('Username:a', 'changed', ['removedPermissionSet']),
		lifecycleUser('Username:b', 'failed', [], ['Operation cancelled.']),
	);
	const abc = () => planned('Username:a', 'Username:b', 'Username:c');

	test('cancelled apply renders the partial result, warns and writes it', async () => {
		await runInterrupted({
			plan: abc(),
			thrown: () => new core.WardenError('cancelled', 'Operation cancelled.', { partialResult: partial() }),
			verify: (harness, root) => {
				const log = harness.output.lines.join('\n');
				assert.ok(log.includes(`Partial result (interrupted)\n${core.renderLifecycleResult(partial() as never, core.renderMessages)}`), log);
				const warning = harness.warningMessages[1];
				assert.match(warning, /cancelled before it finished\. Changes already made stay in the org\. 1 user was not attempted\./);
				assert.match(warning, /out\.json holds the partial result only\./);
				assert.doesNotMatch(warning, /failed write/);
				assert.deepStrictEqual(JSON.parse(readFileSync(join(root, 'out.json'), 'utf8')), { ...partial(), interrupted: true });
				assert.deepStrictEqual(harness.infoMessages, []);
				assert.deepStrictEqual(harness.errorMessages, []);
			},
		});
	});

	test('failed apply renders the partial result, reports the error and writes it', async () => {
		await runInterrupted({
			plan: abc(),
			thrown: () => new core.WardenError('dml-failed', 'socket hang up', { partialResult: partial() }),
			verify: (harness, root) => {
				assert.ok(harness.output.lines.some((line) => line.includes('Partial result (interrupted)')));
				assert.strictEqual(harness.errorMessages.length, 1);
				assert.match(harness.errorMessages[0], /failed before it finished: socket hang up\. Changes already made stay in the org\. 1 user was not attempted\. A failed write may have changed more than is listed\./);
				assert.strictEqual(JSON.parse(readFileSync(join(root, 'out.json'), 'utf8')).interrupted, true);
				assert.ok(!harness.output.lines.some((line) => line.includes('"partialResult"')));
			},
		});
	});

	test('interrupted CSV output keeps the completed format', async () => {
		await runInterrupted({
			plan: abc(),
			outputFile: 'out.csv',
			thrown: () => new core.WardenError('cancelled', 'Operation cancelled.', { partialResult: partial() }),
			verify: (_harness, root) => {
				assert.strictEqual(readFileSync(join(root, 'out.csv'), 'utf8'), core.renderStripCsv(partial() as never));
			},
		});
	});

	test('interrupted provision and freeze results use their own renderers and counts', async () => {
		const provisioned = { summary: { total: 1, created: 0, updated: 0, failed: 1, warnings: 0 }, users: [{ key: 'u1', personas: [], matchedBy: null, matched: false, status: 'failed', actions: [], errors: ['Operation cancelled.'] }] };
		await runInterrupted({
			coreId: 'provision',
			plan: { preview: provisioned, warnings: [] },
			thrown: () => new core.WardenError('cancelled', 'Operation cancelled.', { partialResult: provisioned }),
			verify: (harness) => {
				assert.ok(harness.output.lines.some((line) => line.includes('u1 · failed')));
				assert.doesNotMatch(harness.warningMessages[1], /not attempted/);
			},
		});
		await runInterrupted({
			coreId: 'freeze',
			plan: { users: [lifecycleUser('Username:a', 'planned'), lifecycleUser('Username:b', 'planned')], warnings: [] },
			thrown: () => new core.WardenError('dml-failed', 'boom', { partialResult: lifecyclePartial(lifecycleUser('Username:a', 'changed')), completedResults: [{ success: true }] }),
			verify: (harness) => {
				assert.match(harness.errorMessages[0], /1 planned user was left out of the partial result: it was not attempted, or the outcome is unknown\./);
			},
		});
	});

	test('cancel before any write stays a plain cancel and writes no file', async () => {
		const nothingWritten = lifecyclePartial(lifecycleUser('Username:a', 'failed', ['alreadyInactive'], ['Operation cancelled.']));
		// Targeting and persona planning errors are already on the plan, so they are not evidence of a write.
		const unresolved = lifecycleUser('Username:x', 'failed', [], ['No matching user.']);
		const planError = lifecycleUser('Username:a', 'failed', [], ['Persona not resolved.', 'Operation cancelled.']);
		const planWithErrors = { preview: lifecyclePartial(unresolved, lifecycleUser('Username:a', 'planned', [], ['Persona not resolved.'])), warnings: [] };
		for (const { plan, data } of [
			{ plan: abc(), data: undefined },
			{ plan: abc(), data: { partialResult: nothingWritten } },
			{ plan: planWithErrors, data: { partialResult: lifecyclePartial(unresolved, planError) } },
		]) {
			await runInterrupted({
				plan,
				thrown: () => new core.WardenError('cancelled', 'Operation cancelled.', data),
				verify: (harness, root) => {
					assert.deepStrictEqual(harness.infoMessages, ['SF Warden: Strip cancelled.']);
					assert.strictEqual(harness.warningMessages.length, 1);
					assert.deepStrictEqual(harness.errorMessages, []);
					assert.strictEqual(existsSync(join(root, 'out.json')), false);
				},
			});
		}
	});

	test('cancel after writes that all returned row failures keeps those outcomes', async () => {
		for (const coreId of ['strip', 'restore']) {
			const user = lifecycleUser('Username:a', 'planned');
			// Core's restore plan shares each errors array between the preview and the result apply fills in.
			const plan = { preview: lifecyclePartial(user), warnings: [] };
			const failed = () => lifecyclePartial({ ...user, status: 'failed' });
			await runInterrupted({
				coreId,
				plan,
				beforeThrow: () => { user.errors.push('INSUFFICIENT_ACCESS: no access', 'Operation cancelled.'); },
				thrown: () => new core.WardenError('cancelled', 'Operation cancelled.', { partialResult: failed() }),
				verify: (harness, root) => {
					assert.ok(harness.output.lines.some((line) => line.includes('INSUFFICIENT_ACCESS')), coreId);
					assert.match(harness.warningMessages[1], /cancelled before it finished/, coreId);
					assert.deepStrictEqual(JSON.parse(readFileSync(join(root, 'out.json'), 'utf8')), { ...failed(), interrupted: true }, coreId);
					assert.deepStrictEqual(harness.infoMessages, [], coreId);
				},
			});
		}
	});

	test('core freeze and unfreeze cancelled between batches report and write the partial result', async () => {
		for (const coreId of ['freeze', 'unfreeze'] as const) {
			const root = mkdtempSync(join(tmpdir(), 'warden-batches-'));
			try {
				// One user more than a DML batch, so the cancel lands before the second request.
				const plan = {
					direction: coreId,
					users: Array.from({ length: 201 }, (_, index) => lifecycleUser(`Username:u${index}`, 'planned')),
					updates: Array.from({ length: 201 }, (_, index) => ({ row: { Id: `login${index}` }, resultIndex: index, actionKey: coreId === 'freeze' ? 'frozen' : 'unfrozen' })),
					warnings: [],
				};
				let cancel = (): void => undefined;
				let requests = 0;
				const connection = {
					sobject: () => ({
						update: async (rows: unknown[]) => {
							requests++;
							cancel();
							return rows.map(() => ({ success: true, errors: [] }));
						},
					}),
				};
				// Only planning and option parsing are faked: apply is the pinned core's own.
				const customCore = fakeCore(core, {
					[coreId]: { ...core[coreId], descriptor: { optionsSchema: { safeParse: () => ({ success: true, data: {} }) } }, plan: async () => plan },
				});
				const harness = makeDeps({ core: customCore, approval: 'Apply', orgs: { connect: async () => connection as never }, getWorkspaceFolder: () => root });
				harness.deps.withProgress = ((_options, task) => task(
					{ report: () => undefined },
					{ isCancellationRequested: false, onCancellationRequested: (listener: () => void) => { cancel = listener; return { dispose: () => undefined }; } } as never,
				)) as typeof harness.deps.withProgress;

				await createCommandRunner(harness.deps).run(commandOf(coreId), { org: 'dev', options: {}, display: [], outputFile: 'out.json' });

				assert.strictEqual(requests, 1, coreId);
				const warning = harness.warningMessages[1];
				assert.match(warning, /was cancelled before it finished\. Changes already made stay in the org\. 1 user was not attempted\./, coreId);
				assert.match(warning, /out\.json holds the partial result only\./, coreId);
				assert.ok(harness.output.lines.some((line) => line.includes('Partial result (interrupted)')), coreId);
				const written = JSON.parse(readFileSync(join(root, 'out.json'), 'utf8'));
				assert.strictEqual(written.interrupted, true, coreId);
				assert.strictEqual(written.users.length, 200, coreId);
				assert.strictEqual(written.summary.changed, 200, coreId);
				assert.deepStrictEqual(harness.infoMessages, [], coreId);
				assert.deepStrictEqual(harness.errorMessages, [], coreId);
			} finally {
				rmSync(root, { recursive: true, force: true });
			}
		}
	});

	test('cancel carrying only raw save results says changes stay in the org', async () => {
		await runInterrupted({
			coreId: 'freeze',
			plan: { users: [], warnings: [] },
			thrown: () => new core.WardenError('cancelled', 'Operation cancelled.', { completedResults: [{ success: true }] }),
			verify: (harness, root) => {
				assert.match(harness.warningMessages[1], /Changes already made stay in the org/);
				assert.deepStrictEqual(harness.infoMessages, []);
				assert.strictEqual(existsSync(join(root, 'out.json')), false);
			},
		});
	});

	test('failed apply without a partial result says changes may have been applied', async () => {
		for (const thrown of [new core.WardenError('dml-failed', 'boom'), new Error('boom')]) {
			await runInterrupted({
				plan: abc(),
				thrown: () => thrown,
				verify: (harness, root) => {
					assert.strictEqual(harness.errorMessages.length, 1);
					assert.match(harness.errorMessages[0], /\. Some changes may already be applied in the org\.$/);
					assert.strictEqual(existsSync(join(root, 'out.json')), false);
				},
			});
		}
	});

	test('partial result is not written through a symlink leaving the workspace', async () => {
		const outside = mkdtempSync(join(tmpdir(), 'warden-outside-'));
		try {
			await runInterrupted({
				plan: abc(),
				outputFile: 'reports/out.json',
				beforeThrow: (root) => symlinkSync(outside, join(root, 'reports'), 'junction'),
				thrown: () => new core.WardenError('dml-failed', 'socket hang up', { partialResult: partial() }),
				verify: (harness) => {
					assert.strictEqual(existsSync(join(outside, 'out.json')), false);
					assert.match(harness.errorMessages[0], /socket hang up.*Writing reports\/out\.json failed:/);
					assert.ok(harness.output.lines.some((line) => line.includes('Partial result (interrupted)')));
				},
			});
		} finally {
			rmSync(outside, { recursive: true, force: true });
		}
	});

	test('a partial result that cannot be rendered does not hide the original error', async () => {
		await runInterrupted({
			plan: abc(),
			thrown: () => new core.WardenError('dml-failed', 'socket hang up', { partialResult: {} }),
			verify: (harness) => {
				assert.strictEqual(harness.errorMessages.length, 1);
				assert.match(harness.errorMessages[0], /socket hang up.*could not be displayed/);
			},
		});
	});

	test('session expiry with a partial result invalidates without retrying and says to re-run', async () => {
		const wrapped = (cause: Error) => Object.assign(new core.WardenError('dml-failed', cause.message, { partialResult: partial() }), { cause });
		const thrown = [
			wrapped(Object.assign(new Error('Session expired or invalid'), { name: 'INVALID_SESSION_ID', errorCode: 'INVALID_SESSION_ID' })),
			wrapped(Object.assign(new Error('expired access/refresh token'), { name: 'RefreshTokenAuthError' })),
			wrapped(new Error('Unable to refresh session due to: expired access/refresh token')),
			new core.WardenError('INVALID_SESSION_ID', 'Session expired or invalid', { partialResult: partial() }),
		];
		for (const error of thrown) {
			const calls: string[] = [];
			await runInterrupted({
				plan: abc(),
				orgs: { invalidate: async () => { calls.push('invalidate'); } },
				beforeThrow: () => calls.push('apply'),
				thrown: () => error,
				verify: (harness, root) => {
					assert.deepStrictEqual(calls, ['apply', 'invalidate']);
					assert.strictEqual(harness.errorMessages.length, 1);
					assert.match(harness.errorMessages[0], /failed before it finished.*The Salesforce session expired; please re-run SF Warden: Strip\./);
					assert.strictEqual(JSON.parse(readFileSync(join(root, 'out.json'), 'utf8')).interrupted, true);
				},
			});
		}
	});

	test('wrapped session expiry without a partial result says to re-run', async () => {
		const cause = Object.assign(new Error('Session expired or invalid'), { name: 'INVALID_SESSION_ID' });
		await runInterrupted({
			coreId: 'freeze',
			plan: { users: [], warnings: [] },
			thrown: () => Object.assign(new core.WardenError('dml-failed', cause.message, { completedResults: [{ success: true }] }), { cause }),
			verify: (harness) => {
				assert.strictEqual(harness.errorMessages.length, 1);
				assert.match(harness.errorMessages[0], /session expired\. Some changes may already be applied; please re-run SF Warden: Freeze\./);
			},
		});
	});

	test('a null or malformed partial result keeps the interrupted notification', async () => {
		const payloads = [null, { users: null }, { users: 'a' }, { users: [null] }, { users: [{ key: 'Username:a', actions: {} }] }, { users: [{ key: 'Username:a', actions: [null] }] }];
		for (const partialResult of payloads) {
			for (const code of ['cancelled', 'dml-failed']) {
				await runInterrupted({
					plan: abc(),
					thrown: () => new core.WardenError(code, 'socket hang up', { partialResult }),
					verify: (harness, root) => {
						const label = `${code} ${JSON.stringify(partialResult)}`;
						const messages = code === 'cancelled' ? harness.warningMessages.slice(1) : harness.errorMessages;
						assert.strictEqual(messages.length, 1, label);
						assert.match(messages[0], code === 'cancelled' ? /was cancelled before it finished/ : /failed before it finished: socket hang up/, label);
						assert.match(messages[0], /could not be displayed.*out\.json was not written\./, label);
						assert.doesNotMatch(messages[0], /Unexpected error|not attempted/, label);
						assert.deepStrictEqual(harness.infoMessages, [], label);
						assert.strictEqual(existsSync(join(root, 'out.json')), false, label);
					},
				});
			}
		}
	});

	test('a renderer failure does not hide the original error', async () => {
		await runInterrupted({
			plan: abc(),
			thrown: () => new core.WardenError('dml-failed', 'socket hang up', { partialResult: { users: [{ key: 'Username:a' }] } }),
			verify: (harness) => {
				assert.strictEqual(harness.errorMessages.length, 1);
				assert.match(harness.errorMessages[0], /socket hang up.*could not be displayed/);
				assert.doesNotMatch(harness.errorMessages[0], /no readable user list/);
			},
		});
	});
});
