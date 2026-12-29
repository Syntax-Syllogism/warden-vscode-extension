import * as assert from 'assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import * as vscode from 'vscode';
import { pickDefFile } from '../input/defFilePicker';
import type { InputDef } from '../registry/types';

suite('Definition file picker', () => {
	const jsonFlag: InputDef = { key: 'snapshotPath', kind: 'file', label: 'Snapshot file', fileFilter: 'json' };
	const csvFlag: InputDef = { key: 'usersPath', kind: 'file', label: 'Users file', fileFilter: 'csv' };

	test('returns undefined when no workspace folder is open', async () => {
		const original = Object.getOwnPropertyDescriptor(vscode.workspace, 'workspaceFolders');
		Object.defineProperty(vscode.workspace, 'workspaceFolders', { configurable: true, get: () => undefined });
		try {
			assert.strictEqual(await pickDefFile({ flag: jsonFlag, label: 'Snapshot' }), undefined);
		} finally {
			if (original) { Object.defineProperty(vscode.workspace, 'workspaceFolders', original); }
		}
	});

	test('uses live workspace folder and lists json files when includeGitIgnored is true', async () => {
		const root = mkdtempSync(join(tmpdir(), 'warden-picker-'));
		mkdirSync(join(root, 'snapshots'));
		writeFileSync(join(root, 'snapshots', 'snap.json'), '{}');
		writeFileSync(join(root, 'snapshots', 'ignore.csv'), 'a,b\n');
		const originalFolders = Object.getOwnPropertyDescriptor(vscode.workspace, 'workspaceFolders');
		const originalPick = vscode.window.showQuickPick;
		const seenItems: Array<{ label: string; description?: string; value?: string }> = [];

		Object.defineProperty(vscode.workspace, 'workspaceFolders', {
			configurable: true,
			get: () => [{ uri: vscode.Uri.file(root), name: 'ws', index: 0 }],
		});
		(vscode.window as { showQuickPick: unknown }).showQuickPick = async (items: Array<{ label: string; description?: string; value?: string }>) => {
			seenItems.push(...items);
			return items.find((item) => item.value === 'snapshots/snap.json');
		};
		try {
			const picked = await pickDefFile({ flag: jsonFlag, label: 'Snapshot', includeGitIgnored: true, lastValue: 'previous/snap.json' });
			assert.strictEqual(picked, 'snapshots/snap.json');
			assert.ok(seenItems.some((item) => item.value === 'snapshots/snap.json'));
			assert.ok(seenItems.some((item) => item.value === 'previous/snap.json' && item.description === 'Last used'));
			assert.ok(!seenItems.some((item) => item.value === 'snapshots/ignore.csv'));
		} finally {
			(vscode.window as { showQuickPick: unknown }).showQuickPick = originalPick;
			if (originalFolders) { Object.defineProperty(vscode.workspace, 'workspaceFolders', originalFolders); }
			rmSync(root, { recursive: true, force: true });
		}
	});

	test('passes expected glob to findFiles for csv filter', async () => {
		const root = mkdtempSync(join(tmpdir(), 'warden-picker-glob-'));
		const originalFolders = Object.getOwnPropertyDescriptor(vscode.workspace, 'workspaceFolders');
		const originalFindFiles = vscode.workspace.findFiles;
		const originalPick = vscode.window.showQuickPick;
		let capturedGlob: vscode.GlobPattern | undefined;

		Object.defineProperty(vscode.workspace, 'workspaceFolders', {
			configurable: true,
			get: () => [{ uri: vscode.Uri.file(root), name: 'ws', index: 0 }],
		});
		(vscode.workspace as { findFiles: unknown }).findFiles = async (include: vscode.GlobPattern) => {
			capturedGlob = include;
			return [vscode.Uri.file(join(root, 'users.csv'))];
		};
		(vscode.window as { showQuickPick: unknown }).showQuickPick = async (items: Array<{ value?: string }>) => items[0];
		try {
			const picked = await pickDefFile({ flag: csvFlag, label: 'Users' });
			assert.strictEqual(capturedGlob, '**/*.csv');
			assert.strictEqual(picked, 'users.csv');
		} finally {
			(vscode.workspace as { findFiles: unknown }).findFiles = originalFindFiles;
			(vscode.window as { showQuickPick: unknown }).showQuickPick = originalPick;
			if (originalFolders) { Object.defineProperty(vscode.workspace, 'workspaceFolders', originalFolders); }
			rmSync(root, { recursive: true, force: true });
		}
	});
});
