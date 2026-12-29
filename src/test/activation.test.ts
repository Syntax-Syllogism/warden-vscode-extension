import * as assert from 'assert';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import * as vscode from 'vscode';
import * as loadModule from '../core/load';
import * as orgServiceModule from '../core/orgService';
import { activate } from '../extension';
import * as gatherInputsModule from '../input/gatherInputs';
import { registeredCommandIds } from '../registry/commands';
import type { WardenCommandsProvider } from '../tree/wardenCommandsProvider';
import { fakeCore, loadTestCore, makeOutputChannel } from './helpers';

suite('Extension activation', () => {
	const pkg = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8')) as {
		contributes: { commands: Array<{ command: string; title: string }> };
	};

	function makeContext(subscriptions: vscode.Disposable[]): vscode.ExtensionContext {
		return {
			subscriptions,
			workspaceState: {
				keys: () => [],
				get: () => undefined,
				update: async () => undefined,
			},
			extension: { packageJSON: pkg },
		} as unknown as vscode.ExtensionContext;
	}

	test('registers a handler for every command declared in package.json contributes', async () => {
		const subscriptions: vscode.Disposable[] = [];
		const registered: string[] = [];
		const output = makeOutputChannel();
		const originalRegisterCommand = vscode.commands.registerCommand;
		const originalRegisterTree = vscode.window.registerTreeDataProvider;
		const originalCreateOutput = vscode.window.createOutputChannel;

		(vscode.commands as { registerCommand: unknown }).registerCommand = (id: string) => {
			registered.push(id);
			return { dispose: () => undefined };
		};
		(vscode.window as { registerTreeDataProvider: unknown }).registerTreeDataProvider = () => ({ dispose: () => undefined });
		(vscode.window as { createOutputChannel: unknown }).createOutputChannel = () => output.channel;
		try {
			activate(makeContext(subscriptions));
			assert.deepStrictEqual(registered, registeredCommandIds(pkg));
		} finally {
			(vscode.commands as { registerCommand: unknown }).registerCommand = originalRegisterCommand;
			(vscode.window as { registerTreeDataProvider: unknown }).registerTreeDataProvider = originalRegisterTree;
			(vscode.window as { createOutputChannel: unknown }).createOutputChannel = originalCreateOutput;
			for (const item of subscriptions) { item.dispose(); }
		}
	});

	test('registry load failure logs stack, shows tree placeholder, and reports error on command run', async () => {
		const subscriptions: vscode.Disposable[] = [];
		const handlers = new Map<string, () => Promise<void>>();
		const errors: string[] = [];
		const output = makeOutputChannel();
		let provider: WardenCommandsProvider | undefined;
		let treeChangedResolve: (() => void) | undefined;
		const treeChanged = new Promise<void>((resolve) => { treeChangedResolve = resolve; });
		const failure = new Error('boom loading core');

		const originalLoadWardenCore = loadModule.loadWardenCore;
		const originalRegisterCommand = vscode.commands.registerCommand;
		const originalRegisterTree = vscode.window.registerTreeDataProvider;
		const originalCreateOutput = vscode.window.createOutputChannel;
		const originalShowError = vscode.window.showErrorMessage;

		(loadModule as { loadWardenCore: unknown }).loadWardenCore = async () => { throw failure; };
		(vscode.commands as { registerCommand: unknown }).registerCommand = (id: string, handler: () => Promise<void>) => {
			handlers.set(id, handler);
			return { dispose: () => undefined };
		};
		(vscode.window as { registerTreeDataProvider: unknown }).registerTreeDataProvider = (_id: string, value: WardenCommandsProvider) => {
			provider = value;
			value.onDidChangeTreeData(() => treeChangedResolve?.());
			return { dispose: () => undefined };
		};
		(vscode.window as { createOutputChannel: unknown }).createOutputChannel = () => output.channel;
		(vscode.window as { showErrorMessage: unknown }).showErrorMessage = async (message: string) => {
			errors.push(message);
			return undefined;
		};
		try {
			activate(makeContext(subscriptions));
			await treeChanged;
			assert.ok(output.lines.some((line) => line.includes('boom loading core')));
			const nodes = provider!.getChildren();
			assert.strictEqual(nodes.length, 1);
			assert.strictEqual(provider!.getTreeItem(nodes[0]).label, 'Failed to load Warden – see output');

			const firstId = registeredCommandIds(pkg)[0];
			await handlers.get(firstId)!();
			assert.deepStrictEqual(errors, ['Unable to start Warden. See the Warden output channel.']);
		} finally {
			(loadModule as { loadWardenCore: unknown }).loadWardenCore = originalLoadWardenCore;
			(vscode.commands as { registerCommand: unknown }).registerCommand = originalRegisterCommand;
			(vscode.window as { registerTreeDataProvider: unknown }).registerTreeDataProvider = originalRegisterTree;
			(vscode.window as { createOutputChannel: unknown }).createOutputChannel = originalCreateOutput;
			(vscode.window as { showErrorMessage: unknown }).showErrorMessage = originalShowError;
			for (const item of subscriptions) { item.dispose(); }
		}
	});

	test('registered command uses workspace folder added after activation', async () => {
		const root = mkdtempSync(join(tmpdir(), 'warden-activate-ws-'));
		const subscriptions: vscode.Disposable[] = [];
		const handlers = new Map<string, () => Promise<void>>();
		const errors: string[] = [];
		const output = makeOutputChannel();
		let folders: vscode.WorkspaceFolder[] | undefined;
		const realCore = await loadTestCore();
		const result = { users: [], summary: { total: 0, changed: 0, unchanged: 0, failed: 0 } };
		const customCore = fakeCore(realCore, {
			strip: {
				kind: 'write',
				descriptor: { optionsSchema: { safeParse: () => ({ success: true, data: { user: 'Username:test@example.com' } }) } },
				plan: async () => ({ preview: result, warnings: [] }),
				apply: async () => result,
			},
		});

		const originalFolders = Object.getOwnPropertyDescriptor(vscode.workspace, 'workspaceFolders');
		const originalLoadWardenCore = loadModule.loadWardenCore;
		const originalCreateOrgService = orgServiceModule.createOrgService;
		const originalGatherInputs = gatherInputsModule.gatherInputs;
		const originalRegisterCommand = vscode.commands.registerCommand;
		const originalRegisterTree = vscode.window.registerTreeDataProvider;
		const originalCreateOutput = vscode.window.createOutputChannel;
		const originalShowWarning = vscode.window.showWarningMessage;
		const originalShowInfo = vscode.window.showInformationMessage;
		const originalShowError = vscode.window.showErrorMessage;
		const originalWithProgress = vscode.window.withProgress;

		Object.defineProperty(vscode.workspace, 'workspaceFolders', { configurable: true, get: () => folders });
		(loadModule as { loadWardenCore: unknown }).loadWardenCore = async () => customCore;
		(orgServiceModule as { createOrgService: unknown }).createOrgService = () => ({
			listOrgs: async () => [{ username: 'admin@example.com', label: 'dev' }],
			connect: async () => ({}),
			invalidate: async () => undefined,
			resolveUsername: async (value: string) => value,
		});
		(gatherInputsModule as { gatherInputs: unknown }).gatherInputs = async () => ({
			org: 'dev',
			options: { user: 'Username:test@example.com' },
			display: [],
			outputFile: 'late.json',
		});
		(vscode.commands as { registerCommand: unknown }).registerCommand = (id: string, handler: () => Promise<void>) => {
			handlers.set(id, handler);
			return { dispose: () => undefined };
		};
		(vscode.window as { registerTreeDataProvider: unknown }).registerTreeDataProvider = () => ({ dispose: () => undefined });
		(vscode.window as { createOutputChannel: unknown }).createOutputChannel = () => output.channel;
		(vscode.window as { showWarningMessage: unknown }).showWarningMessage = async () => 'Apply';
		(vscode.window as { showInformationMessage: unknown }).showInformationMessage = async () => undefined;
		(vscode.window as { showErrorMessage: unknown }).showErrorMessage = async (message: string) => {
			errors.push(message);
			return undefined;
		};
		(vscode.window as { withProgress: unknown }).withProgress = async (
			_options: vscode.ProgressOptions,
			task: (progress: vscode.Progress<{ message?: string }>, token: vscode.CancellationToken) => Promise<unknown>,
		) => task(
			{ report: () => undefined },
			{ isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => undefined }) },
		);

		try {
			activate(makeContext(subscriptions));
			folders = [{ uri: vscode.Uri.file(root), name: 'ws', index: 0 }];
			await handlers.get('warden.strip')!();
			assert.deepStrictEqual(errors, []);
			assert.deepStrictEqual(JSON.parse(readFileSync(join(root, 'late.json'), 'utf8')), result);
		} finally {
			if (originalFolders) { Object.defineProperty(vscode.workspace, 'workspaceFolders', originalFolders); }
			(loadModule as { loadWardenCore: unknown }).loadWardenCore = originalLoadWardenCore;
			(orgServiceModule as { createOrgService: unknown }).createOrgService = originalCreateOrgService;
			(gatherInputsModule as { gatherInputs: unknown }).gatherInputs = originalGatherInputs;
			(vscode.commands as { registerCommand: unknown }).registerCommand = originalRegisterCommand;
			(vscode.window as { registerTreeDataProvider: unknown }).registerTreeDataProvider = originalRegisterTree;
			(vscode.window as { createOutputChannel: unknown }).createOutputChannel = originalCreateOutput;
			(vscode.window as { showWarningMessage: unknown }).showWarningMessage = originalShowWarning;
			(vscode.window as { showInformationMessage: unknown }).showInformationMessage = originalShowInfo;
			(vscode.window as { showErrorMessage: unknown }).showErrorMessage = originalShowError;
			(vscode.window as { withProgress: unknown }).withProgress = originalWithProgress;
			for (const item of subscriptions) { item.dispose(); }
			rmSync(root, { recursive: true, force: true });
		}
	});
});
