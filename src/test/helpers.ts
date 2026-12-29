import type * as vscode from 'vscode';
import type { WardenCore } from '../core/load';
import type { OrgService } from '../core/orgService';
import type { RunnerDeps } from '../runner/commandRunner';
import { LastValueStore } from '../util/memento';

export function loadTestCore(): Promise<WardenCore> {
	return import('@syntax-syllogism/warden-core');
}

export function makeStore(initial: Record<string, string> = {}): LastValueStore {
	const saved = new Map<string, string>(Object.entries(initial));
	const memento = {
		keys: () => [...saved.keys()],
		get: <T>(key: string, defaultValue?: T) => (saved.has(key) ? saved.get(key) : defaultValue) as T,
		update: async (key: string, value: unknown) => {
			if (value === undefined) { saved.delete(key); }
			else { saved.set(key, String(value)); }
		},
	} satisfies vscode.Memento;
	return new LastValueStore(memento);
}

export interface FakeOutputChannel {
	channel: vscode.OutputChannel;
	lines: string[];
	shown: number;
}

export function makeOutputChannel(): FakeOutputChannel {
	const lines: string[] = [];
	let shown = 0;
	const channel = {
		name: 'Warden',
		append: (value: string) => { lines.push(value); },
		appendLine: (value: string) => { lines.push(value); },
		replace: (value: string) => { lines.length = 0; lines.push(value); },
		clear: () => { lines.length = 0; },
		show: () => { shown++; },
		hide: () => undefined,
		dispose: () => undefined,
	} as vscode.OutputChannel;
	return {
		channel,
		lines,
		get shown() { return shown; },
	};
}

export interface FakeDepsResult {
	deps: RunnerDeps;
	output: FakeOutputChannel;
	infoMessages: string[];
	warningMessages: string[];
	errorMessages: string[];
	executedCommands: Array<{ command: string; args: unknown[] }>;
}

export interface MakeDepsOptions {
	core: WardenCore;
	orgs?: Partial<OrgService>;
	approval?: string | undefined;
	infoChoice?: string | undefined;
	isCancelled?: boolean;
	getWorkspaceFolder?: () => string | undefined;
}

export function makeDeps(options: MakeDepsOptions): FakeDepsResult {
	const output = makeOutputChannel();
	const infoMessages: string[] = [];
	const warningMessages: string[] = [];
	const errorMessages: string[] = [];
	const executedCommands: Array<{ command: string; args: unknown[] }> = [];
	const orgs: OrgService = {
		listOrgs: options.orgs?.listOrgs ?? (async () => []),
		connect: options.orgs?.connect ?? (async () => ({}) as never),
		resolveUsername: options.orgs?.resolveUsername ?? (async (value: string) => value),
		invalidate: options.orgs?.invalidate ?? (async () => undefined),
	};
	const deps: RunnerDeps = {
		core: async () => options.core,
		orgs,
		output: output.channel,
		withProgress: <R>(_options: vscode.ProgressOptions, task: (progress: vscode.Progress<{ message?: string; increment?: number }>, token: vscode.CancellationToken) => Thenable<R>): Thenable<R> => {
			return task(
				{ report: () => undefined },
				{
					isCancellationRequested: Boolean(options.isCancelled),
					onCancellationRequested: () => ({ dispose: () => undefined }),
				},
			);
		},
		showInformationMessage: (async (message: string) => {
			infoMessages.push(message);
			return options.infoChoice;
		}) as RunnerDeps['showInformationMessage'],
		showWarningMessage: (async (message: string) => {
			warningMessages.push(message);
			return options.approval;
		}) as RunnerDeps['showWarningMessage'],
		showErrorMessage: (async (message: string) => {
			errorMessages.push(message);
			return undefined;
		}) as RunnerDeps['showErrorMessage'],
		executeCommand: (async (command: string, ...args: unknown[]) => {
			executedCommands.push({ command, args });
		}) as NonNullable<RunnerDeps['executeCommand']>,
		getWorkspaceFolder: options.getWorkspaceFolder,
	};
	return { deps, output, infoMessages, warningMessages, errorMessages, executedCommands };
}

export function fakeCore(base: WardenCore, overrides: Record<string, unknown>): WardenCore {
	return { ...base, ...overrides } as unknown as WardenCore;
}

export function withTempSfEnv<T>(run: (dir: string) => Promise<T>): Promise<T> {
	const { mkdtempSync, rmSync } = require('fs') as typeof import('fs');
	const { tmpdir } = require('os') as typeof import('os');
	const { join } = require('path') as typeof import('path');
	const dir = mkdtempSync(join(tmpdir(), 'warden-sf-env-'));
	const keys = ['HOME', 'USERPROFILE', 'SF_CONFIG_DIR', 'XDG_CONFIG_HOME'] as const;
	const saved = new Map<string, string | undefined>(keys.map((key) => [key, process.env[key]]));
	for (const key of keys) { process.env[key] = dir; }
	return run(dir).finally(() => {
		for (const key of keys) {
			const previous = saved.get(key);
			if (previous === undefined) { delete process.env[key]; }
			else { process.env[key] = previous; }
		}
		rmSync(dir, { recursive: true, force: true });
	});
}
