import * as vscode from 'vscode';
import type { OrgService } from '../core/orgService';
import { pickDefFile } from './defFilePicker';
import type { InputApi } from './gatherInputs';
import { pickOrg } from './orgPicker';

export function createVsCodeInputApi(orgs: OrgService): InputApi {
	return {
		getDefaultTargetOrg: () => vscode.workspace.getConfiguration('warden').get<string>('defaultTargetOrg'),
		pickOrg: (lastValue) => pickOrg(orgs, lastValue),
		pickDefFile,
		showInputBox: (options) => vscode.window.showInputBox(options),
		showQuickPick: (items, options) => vscode.window.showQuickPick(items, options),
		showBooleanPick: (items, placeHolder) => vscode.window.showQuickPick(items, { canPickMany: true, placeHolder }),
	};
}
