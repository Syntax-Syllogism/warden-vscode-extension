import * as assert from 'assert';
import { readFileSync } from 'fs';
import { join } from 'path';
import * as vscode from 'vscode';
import { withTempSfEnv } from '../helpers';

suite('Production bundle smoke', () => {
	test('dist/extension.js activates, loads bundled warden-core, and completes listOrgs on empty SF state', async () => {
		const pkg = JSON.parse(readFileSync(join(__dirname, '../../../package.json'), 'utf8')) as {
			contributes: { commands: Array<{ command: string; title: string }> };
		};
		// Require the production CJS bundle built by `node esbuild.js --production`.
		const bundlePath = require.resolve('../../../dist/extension.js');
		delete require.cache[bundlePath];
		const bundle = require(bundlePath) as { activate(context: vscode.ExtensionContext): void; deactivate(): void };

		await withTempSfEnv(async () => {
			const subscriptions: vscode.Disposable[] = [];
			const handlers = new Map<string, () => Promise<void>>();
			const warnings: string[] = [];
			const errors: string[] = [];
			let provider: vscode.TreeDataProvider<unknown> | undefined;
			let refreshedResolve: (() => void) | undefined;
			const refreshed = new Promise<void>((resolve) => { refreshedResolve = resolve; });

			const originalRegisterCommand = vscode.commands.registerCommand;
			const originalRegisterTree = vscode.window.registerTreeDataProvider;
			const originalShowWarning = vscode.window.showWarningMessage;
			const originalShowError = vscode.window.showErrorMessage;

			(vscode.commands as { registerCommand: unknown }).registerCommand = (id: string, handler: () => Promise<void>) => {
				handlers.set(id, handler);
				return { dispose: () => undefined };
			};
			(vscode.window as { registerTreeDataProvider: unknown }).registerTreeDataProvider = (_id: string, value: vscode.TreeDataProvider<unknown>) => {
				provider = value;
				value.onDidChangeTreeData?.(() => refreshedResolve?.());
				return { dispose: () => undefined };
			};
			(vscode.window as { showWarningMessage: unknown }).showWarningMessage = async (message: string) => {
				warnings.push(message);
				return undefined;
			};
			(vscode.window as { showErrorMessage: unknown }).showErrorMessage = async (message: string) => {
				errors.push(message);
				return undefined;
			};

			try {
				bundle.activate({
					subscriptions,
					workspaceState: { keys: () => [], get: () => undefined, update: async () => undefined },
					extension: { packageJSON: pkg },
				} as unknown as vscode.ExtensionContext);

				await refreshed;
				assert.strictEqual(handlers.size, pkg.contributes.commands.length);
				const groups = await provider!.getChildren?.();
				assert.ok(Array.isArray(groups) && groups.length > 0, 'Expected command groups after bundled warden-core load');
				const firstItem = await provider!.getTreeItem(groups[0]);
				assert.notStrictEqual(firstItem.contextValue, 'wardenError', 'Bundled warden-core failed to load');

				const provisionHandler = handlers.get('warden.provision');
				assert.ok(provisionHandler, 'Expected warden.provision handler');
				await provisionHandler!();
				assert.deepStrictEqual(errors, []);
				assert.deepStrictEqual(warnings, ['No authenticated Salesforce orgs found.']);
				bundle.deactivate();
			} finally {
				(vscode.commands as { registerCommand: unknown }).registerCommand = originalRegisterCommand;
				(vscode.window as { registerTreeDataProvider: unknown }).registerTreeDataProvider = originalRegisterTree;
				(vscode.window as { showWarningMessage: unknown }).showWarningMessage = originalShowWarning;
				(vscode.window as { showErrorMessage: unknown }).showErrorMessage = originalShowError;
				for (const item of subscriptions) { item.dispose(); }
			}
		});
	});
});
