import * as assert from 'assert';
import * as vscode from 'vscode';
import type { CommandDef } from '../registry/types';
import { WardenCommandsProvider } from '../tree/wardenCommandsProvider';

suite('WardenCommandsProvider', () => {
	const sampleCommands: CommandDef[] = [
		{ id: 'warden.provision', coreId: 'provision', title: 'SF Warden: Provision', group: 'User Lifecycle', kind: 'write', destructive: false, inputs: [] },
		{ id: 'warden.strip', coreId: 'strip', title: 'SF Warden: Strip', group: 'User Lifecycle', kind: 'write', destructive: true, inputs: [] },
		{ id: 'warden.access', coreId: 'access', title: 'SF Warden: Access', group: 'Auditing', kind: 'read', destructive: false, inputs: [] },
	];

	test('orders groups by first appearance, trims titles, and picks warning/person icons', () => {
		const provider = new WardenCommandsProvider(sampleCommands);
		const groups = provider.getChildren();
		assert.strictEqual(groups.length, 2);
		assert.strictEqual(groups[0].type, 'group');
		assert.strictEqual(groups[1].type, 'group');
		assert.strictEqual(provider.getTreeItem(groups[0]).label, 'User Lifecycle');
		assert.strictEqual(provider.getTreeItem(groups[1]).label, 'Auditing');

		const lifecycleChildren = provider.getChildren(groups[0]);
		assert.strictEqual(lifecycleChildren.length, 2);
		const provisionItem = provider.getTreeItem(lifecycleChildren[0]);
		const stripItem = provider.getTreeItem(lifecycleChildren[1]);
		assert.strictEqual(provisionItem.label, 'Provision');
		assert.strictEqual((provisionItem.iconPath as vscode.ThemeIcon).id, 'person');
		assert.strictEqual(stripItem.label, 'Strip');
		assert.strictEqual((stripItem.iconPath as vscode.ThemeIcon).id, 'warning');
		assert.deepStrictEqual(provisionItem.command, { command: 'warden.provision', title: 'SF Warden: Provision' });
		assert.deepStrictEqual(provider.getChildren(lifecycleChildren[0]), []);
	});

	test('setError renders placeholder node and refresh clears it', () => {
		const provider = new WardenCommandsProvider([]);
		let changes = 0;
		provider.onDidChangeTreeData(() => { changes++; });

		provider.setError('Failed to load Warden – see output');
		assert.strictEqual(changes, 1);
		const errorNodes = provider.getChildren();
		assert.strictEqual(errorNodes.length, 1);
		const errorItem = provider.getTreeItem(errorNodes[0]);
		assert.strictEqual(errorItem.label, 'Failed to load Warden – see output');
		assert.strictEqual(errorItem.contextValue, 'wardenError');
		assert.strictEqual((errorItem.iconPath as vscode.ThemeIcon).id, 'error');

		provider.refresh(sampleCommands);
		assert.strictEqual(changes, 2);
		assert.strictEqual(provider.getChildren().length, 2);
	});
});
