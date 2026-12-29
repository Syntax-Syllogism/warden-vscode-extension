import * as vscode from 'vscode';
import type { CommandDef } from '../registry/types';

type WardenNode = GroupNode | CommandNode | ErrorNode;

interface GroupNode {
	type: 'group';
	label: string;
	commands: readonly CommandDef[];
}

interface CommandNode {
	type: 'command';
	command: CommandDef;
}

interface ErrorNode {
	type: 'error';
	message: string;
}

export class WardenCommandsProvider implements vscode.TreeDataProvider<WardenNode> {
	private readonly changed = new vscode.EventEmitter<void>();
	public readonly onDidChangeTreeData = this.changed.event;
	private errorMessage: string | undefined;

	public constructor(private commands: readonly CommandDef[]) {}

	public refresh(commands: readonly CommandDef[]): void {
		this.errorMessage = undefined;
		this.commands = commands;
		this.changed.fire();
	}

	public setError(message: string): void {
		this.errorMessage = message;
		this.changed.fire();
	}

	public getTreeItem(element: WardenNode): vscode.TreeItem {
		if (element.type === 'error') {
			const item = new vscode.TreeItem(element.message, vscode.TreeItemCollapsibleState.None);
			item.contextValue = 'wardenError';
			item.iconPath = new vscode.ThemeIcon('error');
			return item;
		}

		if (element.type === 'group') {
			const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.Expanded);
			item.contextValue = 'wardenGroup';
			item.iconPath = new vscode.ThemeIcon('person');
			return item;
		}

		const item = new vscode.TreeItem(trimTitle(element.command.title), vscode.TreeItemCollapsibleState.None);
		item.command = {
			command: element.command.id,
			title: element.command.title,
		};
		item.tooltip = element.command.title;
		item.iconPath = new vscode.ThemeIcon(element.command.destructive ? 'warning' : 'person');
		item.contextValue = 'wardenCommand';
		return item;
	}

	public getChildren(element?: WardenNode): WardenNode[] {
		if (element?.type === 'group') {
			return element.commands.map((command) => ({ type: 'command', command }));
		}

		if (element) {
			return [];
		}

		if (this.errorMessage) {
			return [{ type: 'error', message: this.errorMessage }];
		}

		return orderedGroups(this.commands).map(([label, groupCommands]) => ({
			type: 'group',
			label,
			commands: groupCommands,
		}));
	}
}

function trimTitle(title: string): string {
	return title.replace(/^SF Warden:\s*/, '');
}

function orderedGroups(commands: readonly CommandDef[]): [string, CommandDef[]][] {
	return orderedBuckets(commands, (command) => command.group);
}

// Bucket order follows the descriptor order. A Map preserves insertion order.
function orderedBuckets<T>(items: readonly T[], keyOf: (item: T) => string): [string, T[]][] {
	const buckets = new Map<string, T[]>();
	for (const item of items) {
		const key = keyOf(item);
		const bucket = buckets.get(key) ?? [];
		bucket.push(item);
		buckets.set(key, bucket);
	}

	return [...buckets.entries()];
}
