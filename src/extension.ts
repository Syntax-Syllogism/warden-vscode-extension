import * as vscode from 'vscode';
import { loadWardenCore } from './core/load';
import { createOrgService } from './core/orgService';
import { gatherInputs } from './input/gatherInputs';
import { createVsCodeInputApi } from './input/vscodeInputApi';
import { buildCommands, registeredCommandIds } from './registry/commands';
import { createCommandRunner } from './runner/commandRunner';
import { WardenCommandsProvider } from './tree/wardenCommandsProvider';
import { LastValueStore } from './util/memento';
import { currentWorkspaceRoot } from './util/workspace';

export function activate(context: vscode.ExtensionContext): void {
	const output = vscode.window.createOutputChannel('Warden');
	const store = new LastValueStore(context.workspaceState);
	const orgs = createOrgService();
	const provider = new WardenCommandsProvider([]);
	const commandsPromise = loadWardenCore().then((core) => {
		const commands = buildCommands(core);
		provider.refresh(commands);
		return { core, commands };
	});
	commandsPromise.catch((error) => {
		output.appendLine(error instanceof Error ? error.stack ?? error.message : String(error));
		provider.setError('Failed to load Warden – see output');
	});
	const runner = createCommandRunner({
		output, orgs, core: loadWardenCore,
		withProgress: vscode.window.withProgress,
		showInformationMessage: vscode.window.showInformationMessage,
		showWarningMessage: vscode.window.showWarningMessage,
		showErrorMessage: vscode.window.showErrorMessage,
		getWorkspaceFolder: currentWorkspaceRoot,
	});
	context.subscriptions.push(output, vscode.window.registerTreeDataProvider('wardenCommands', provider));
	for (const commandId of registeredCommandIds(context.extension.packageJSON)) {
		context.subscriptions.push(vscode.commands.registerCommand(commandId, async () => {
			try {
				const { core, commands } = await commandsPromise;
				const orgChoices = await orgs.listOrgs();
				if (!orgChoices.length) {
					const action = await vscode.window.showWarningMessage('No authenticated Salesforce orgs found.', 'Log in to an org');
					if (action === 'Log in to an org') {
						const terminal = vscode.window.createTerminal('Salesforce login');
						terminal.show();
						terminal.sendText('sf org login web');
					}
					return;
				}
				const command = commands.find((candidate) => candidate.id === commandId);
				if (!command) { return; }
				const inputs = await gatherInputs(command, store, core, createVsCodeInputApi(orgs));
				if (inputs) { await runner.run(command, inputs); }
			} catch (error) {
				output.appendLine(error instanceof Error ? error.stack ?? error.message : String(error));
				vscode.window.showErrorMessage('Unable to start Warden. See the Warden output channel.');
			}
		}));
	}
}

export function deactivate(): void {}
