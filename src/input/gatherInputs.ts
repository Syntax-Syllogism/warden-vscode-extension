import type * as vscode from 'vscode';
import type { WardenCore } from '../core/load';
import { commandPolicy } from '../registry/overrides';
import type { CommandDef, InputDef } from '../registry/types';
import { LastValueStore } from '../util/memento';

export interface GatheredInputs {
	org: string;
	options: Record<string, unknown>;
	outputFile?: string;
	display: string[];
}

export interface InputApi {
	getDefaultTargetOrg?(): string | undefined;
	pickOrg(lastValue?: string): Promise<string | undefined>;
	pickDefFile(options: { flag: InputDef; label: string; lastValue?: string; includeGitIgnored?: boolean }): Promise<string | undefined>;
	showInputBox(options: vscode.InputBoxOptions): Thenable<string | undefined>;
	showQuickPick<T extends vscode.QuickPickItem>(items: readonly T[], options?: vscode.QuickPickOptions): Thenable<T | undefined>;
	showBooleanPick(items: readonly BooleanPick[], placeHolder: string): Thenable<readonly BooleanPick[] | undefined>;
}

export interface BooleanPick extends vscode.QuickPickItem { input: InputDef }

export async function gatherInputs(command: CommandDef, store: LastValueStore, core: WardenCore, api: InputApi): Promise<GatheredInputs | undefined> {
	const policy = commandPolicy(command.coreId);
	const orgInput = command.inputs[0];
	const org = await api.pickOrg(store.get(command.id, orgInput.key) ?? api.getDefaultTargetOrg?.());
	if (!org) { return undefined; }
	await store.set(command.id, orgInput.key, org);
	const gathered: GatheredInputs = { org, options: {}, display: [`Salesforce org: ${org}`] };
	const groups = new Set<string>();
	if (policy.customFlow === 'access') {
		if (!await gatherAccess(command, gathered, store, api)) { return undefined; }
	} else {
		for (const input of command.inputs.slice(1)) {
			if (input.kind === 'boolean' || input.dependsOn || input.key === 'outputFile') { continue; }
			if (input.exclusiveGroup) {
				if (groups.has(input.exclusiveGroup)) { continue; }
				groups.add(input.exclusiveGroup);
				const choices = command.inputs.filter((candidate) => candidate.exclusiveGroup === input.exclusiveGroup);
				const selected = await api.showQuickPick(choices.map((candidate) => ({ label: candidate.label, input: candidate })), { placeHolder: 'Choose how to target users' });
				if (!selected || !await gatherOne(command, selected.input, gathered, store, core, api, true)) { return undefined; }
			} else if (!await gatherOne(command, input, gathered, store, core, api, Boolean(input.required))) { return undefined; }
		}
	}
	if (policy.deriveOptions) {
		Object.assign(gathered.options, policy.deriveOptions(gathered.options));
	}
	const booleans = command.inputs.filter((input) => input.kind === 'boolean' && !policy.omitOptionWhen?.[input.key]?.(gathered.options));
	if (booleans.length) {
		const picked = await api.showBooleanPick(booleans.map((input) => ({ label: input.label, description: input.summary, input })), 'Select options to enable');
		if (!picked) { return undefined; }
		for (const { input } of picked) { gathered.options[input.key] = true; gathered.display.push(`${input.label}: yes`); }
	}
	const output = command.inputs.find((input) => input.key === 'outputFile');
	if (output && !await gatherOne(command, output, gathered, store, core, api, false)) { return undefined; }
	return gathered;
}

async function gatherAccess(command: CommandDef, gathered: GatheredInputs, store: LastValueStore, api: InputApi): Promise<boolean> {
	const type = command.inputs.find((input) => input.key === 'type');
	if (!type || !await gatherOne(command, type, gathered, store, undefined, api, true)) { return false; }
	const target = command.inputs.find((input) => input.key === 'target')!;
	const user = command.inputs.find((input) => input.key === 'user')!;
	const mode = await api.showQuickPick([{ label: 'Audit a permission target', input: target }, { label: "Audit a user's access", input: user }], { placeHolder: 'Choose audit mode' });
	if (!mode || !await gatherOne(command, mode.input, gathered, store, undefined, api, true)) { return false; }
	if (mode.input.key === 'user') {
		const scope = gathered.options.type === 'field' || gathered.options.type === 'object'
			? [target, command.inputs.find((input) => input.key === 'sobject')!]
			: [target];
		const selected = await api.showQuickPick(scope.map((input) => ({ label: input.label, input })), { placeHolder: 'Choose audit scope' });
		if (!selected || !await gatherOne(command, selected.input, gathered, store, undefined, api, true)) { return false; }
	}
	return true;
}

async function gatherOne(command: CommandDef, input: InputDef, gathered: GatheredInputs, store: LastValueStore, core: WardenCore | undefined, api: InputApi, required: boolean): Promise<boolean> {
	const policy = commandPolicy(command.coreId);
	let value: string | undefined;
	const lastValue = store.get(command.id, input.key);
	if (input.kind === 'file') {
		value = await api.pickDefFile({ flag: input, label: input.summary ?? input.label, lastValue, includeGitIgnored: Boolean(policy.includeGitIgnoredKeys?.includes(input.key)) });
	} else if (input.kind === 'enum') {
		const defaultFormat = input.key === 'inputFormat' && typeof gathered.options.usersPath === 'string' ? core?.detectInputFormat(gathered.options.usersPath) : undefined;
		const preferred = defaultFormat ?? lastValue ?? input.default;
		const choices = [...(input.options ?? [])];
		if (typeof preferred === 'string' && choices.includes(preferred)) {
			choices.splice(choices.indexOf(preferred), 1);
			choices.unshift(preferred);
		}
		const options = choices.map((choice) => ({ label: choice, description: choice === preferred ? 'default' : undefined }));
		value = (await api.showQuickPick(options, { placeHolder: input.summary ?? input.label }))?.label;
	} else {
		value = await api.showInputBox({ ignoreFocusOut: true, prompt: input.summary ?? input.label, placeHolder: input.placeholder ?? (input.key === 'csvListDelimiter' ? ';' : undefined), value: lastValue });
	}
	if (value === undefined) { return !required; }
	if (!value.trim()) { return !required; }
	await store.set(command.id, input.key, value);
	if (input.key === 'outputFile') { gathered.outputFile = value; }
	else { gathered.options[input.key] = value; }
	gathered.display.push(`${input.label}: ${value}`);
	for (const dependent of command.inputs.filter((candidate) => candidate.dependsOn === input.key)) {
		if (dependent.key === 'csvListDelimiter' && value !== 'csv') { continue; }
		if (!await gatherOne(command, dependent, gathered, store, core, api, Boolean(dependent.required))) { return false; }
	}
	return true;
}
