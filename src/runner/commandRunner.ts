import * as fs from 'fs/promises';
import * as path from 'path';
import * as vscode from 'vscode';
import type { Connection } from '@salesforce/core';
import type { UseCase, UseCaseContext } from '@syntax-syllogism/warden-core' with { 'resolution-mode': 'import' };
import type { WardenCore } from '../core/load';
import type { OrgService } from '../core/orgService';
import type { GatheredInputs } from '../input/gatherInputs';
import { commandPolicy } from '../registry/overrides';
import type { CommandDef, CommandId } from '../registry/types';
import { countUnlisted, type InterruptionData, listedUsers, plannedErrors, recordsAttempt } from './interruption';
import { resolveOutputPath } from './outputPath';
import { planWarnings, previewValue, renderResult } from './render';

export interface RunnerDeps {
	core: () => Promise<WardenCore>;
	orgs: OrgService;
	output: vscode.OutputChannel;
	withProgress: typeof vscode.window.withProgress;
	showInformationMessage: typeof vscode.window.showInformationMessage;
	showWarningMessage: typeof vscode.window.showWarningMessage;
	showErrorMessage: typeof vscode.window.showErrorMessage;
	executeCommand?: typeof vscode.commands.executeCommand;
	getWorkspaceFolder?: () => string | undefined;
}

function useCaseFor(core: WardenCore, id: CommandId): UseCase<unknown, unknown> {
	return core[id] as unknown as UseCase<unknown, unknown>;
}

export function createCommandRunner(deps: RunnerDeps) {
	const logError = (error: unknown): string => {
		deps.output.appendLine(error instanceof Error ? error.stack ?? error.message : String(error));
		return error instanceof Error ? error.message : String(error);
	};

	const writeOutput = async (requested: string, outputPath: string, content: () => string): Promise<void> => {
		const assertStillAllowed = async (): Promise<void> => {
			if (await resolveOutputPath(requested, deps.getWorkspaceFolder?.()) !== outputPath) {
				throw new Error('Output file must be a non-empty path inside the current workspace.');
			}
		};
		const text = content();
		// Revalidate before mkdir so a workspace change during execution never creates directories under the old root.
		await assertStillAllowed();
		await fs.mkdir(path.dirname(outputPath), { recursive: true });
		// Re-check after mkdir: a symlink or workspace change could have appeared since validation.
		await assertStillAllowed();
		await fs.writeFile(outputPath, text, 'utf8');
	};

	const openOutput = async (outputPath: string): Promise<void> => {
		await (deps.executeCommand ?? vscode.commands.executeCommand)('vscode.open', vscode.Uri.file(outputPath));
	};

	/** Show and save what an interrupted apply finished. Display and write failures are added to the message, never thrown. */
	const reportPartial = async (run: {
		command: CommandDef;
		core: WardenCore;
		options: Record<string, unknown>;
		plan: unknown;
		error: Error & { code?: string };
		data: InterruptionData;
		cancelled: boolean;
		sessionExpired: boolean;
		requestedPath?: string;
		outputPath?: string;
	}): Promise<void> => {
		const { command, core, options, error, data, cancelled, sessionExpired, requestedPath, outputPath } = run;
		const { partialResult, completedResults: _raw, ...detail } = data;
		deps.output.appendLine(`\n${error.code}: ${error.message}${Object.keys(detail).length > 0 ? ` ${JSON.stringify(detail)}` : ''}`);
		const unlisted = countUnlisted(run.plan, partialResult);
		const notes = ['Changes already made stay in the org.'];
		if (unlisted > 0) {
			const [users, were, they] = unlisted === 1 ? ['user', 'was', 'it was'] : ['users', 'were', 'they were'];
			// A failed freeze or unfreeze batch leaves its users unlisted, although the write may have reached the org.
			const unknown = !cancelled && (command.coreId === 'freeze' || command.coreId === 'unfreeze');
			notes.push(unknown
				? `${unlisted} planned ${users} ${were} left out of the partial result: ${they} not attempted, or the outcome is unknown.`
				: `${unlisted} ${users} ${were} not attempted.`);
		}
		if (!cancelled) { notes.push('A failed write may have changed more than is listed.'); }
		if (sessionExpired) { notes.push(`The Salesforce session expired; please re-run ${command.title}.`); }
		const message = [
			cancelled ? `${command.title} was cancelled before it finished.` : `${command.title} failed before it finished: ${sentence(error.message)}`,
			...notes,
		];
		const readable = listedUsers(partialResult) !== undefined;
		if (readable) {
			try {
				deps.output.appendLine(`\nPartial result (interrupted)\n${renderResult(command, partialResult, core, options, 'human')}`);
			} catch (renderError) {
				message.push(`The partial result could not be displayed: ${sentence(logError(renderError))}`);
			}
		} else {
			// The raw payload is the only record left of what was applied.
			deps.output.appendLine(`\nPartial result (interrupted, unreadable)\n${JSON.stringify(partialResult)}`);
			message.push('The partial result could not be displayed: it has no readable user list.');
			if (requestedPath) { message.push(`${requestedPath} was not written.`); }
		}
		deps.output.appendLine(notes.join('\n'));
		let written: string | undefined;
		if (readable && requestedPath && outputPath) {
			try {
				await writeOutput(requestedPath, outputPath, () => path.extname(outputPath).toLowerCase() === '.csv'
					? renderResult(command, partialResult, core, options, 'csv')
					: `${JSON.stringify({ ...(partialResult as object), interrupted: true }, null, 2)}\n`);
				written = outputPath;
				message.push(`${requestedPath} holds the partial result only.`);
			} catch (writeError) {
				message.push(`Writing ${requestedPath} failed: ${sentence(logError(writeError))}`);
			}
		}
		deps.output.show(true);
		const show = cancelled ? deps.showWarningMessage : deps.showErrorMessage;
		const choice = await show(message.join(' '), ...(written ? ['Open File'] : []));
		if (choice === 'Open File' && written) { await openOutput(written); }
	};

	return {
		async run(command: CommandDef, inputs: GatheredInputs): Promise<void> {
			const workspaceFolder = deps.getWorkspaceFolder?.();
			const outputPath = inputs.outputFile ? await resolveOutputPath(inputs.outputFile, workspaceFolder) : undefined;
			if (inputs.outputFile && !outputPath) {
				deps.showErrorMessage('Output file must be a non-empty path inside the current workspace.');
				return;
			}
			const core = await deps.core();
			const useCase = useCaseFor(core, command.coreId);
			const policy = commandPolicy(command.coreId);
			const derivedOptions = policy.resolveOptions ? await policy.resolveOptions(inputs.org, deps.orgs) : undefined;
			const rawOptions = derivedOptions ? { ...inputs.options, ...derivedOptions } : inputs.options;
			const parsed = useCase.descriptor.optionsSchema.safeParse(rawOptions);
			if (!parsed.success) {
				deps.output.appendLine(`Invalid options: ${JSON.stringify(parsed.error?.issues, null, 2)}`);
				deps.output.show(true);
				deps.showErrorMessage('Invalid options');
				return;
			}
			deps.output.show(true);
			deps.output.appendLine(`\n${command.title}\n${inputs.display.join('\n')}`);
			let applyFailed = false;
			try {
				let conn = await deps.orgs.connect(inputs.org);
				const execute = async <T>(title: string, action: (connection: Connection, ctx: UseCaseContext) => Promise<T>, retryOnAuth = true): Promise<T> => {
					const perform = async (): Promise<T> => deps.withProgress(
						{ location: vscode.ProgressLocation.Notification, title, cancellable: true },
						async (progress, token) => {
							const controller = new AbortController();
							const subscription = token.onCancellationRequested(() => controller.abort());
							if (token.isCancellationRequested) { controller.abort(); }
							try { return await action(conn, { signal: controller.signal, onProgress: (event) => progress.report({ message: event.message ?? event.phase }) }); }
							finally { subscription.dispose(); }
						},
					);
					try { return await perform(); }
					catch (error) {
						if (!isAuthError(error)) { throw error; }
						await deps.orgs.invalidate(inputs.org);
						if (!retryOnAuth) { throw error; }
						conn = await deps.orgs.connect(inputs.org);
						return perform();
					}
				};
				let result: unknown;
				if (useCase.kind === 'read') {
					result = await execute(`Running ${command.title}`, (connection, ctx) => useCase.run(connection, parsed.data, ctx));
				} else {
					const plan = await execute(`Planning ${command.title}`, (connection, ctx) => useCase.plan(connection, parsed.data, ctx));
					const preview = renderResult(command, previewValue(command, plan, core), core, rawOptions, 'human');
					deps.output.appendLine(`\nPreview\n${preview}`);
					for (const warning of planWarnings(plan)) { deps.output.appendLine(`warning: ${warning}`); }
					const prompt = policy.confirmPrompt ?? `Apply the ${command.title} changes shown in the Warden output channel?`;
					if (await deps.showWarningMessage(prompt, { modal: true }, 'Apply') !== 'Apply') {
						deps.showInformationMessage('No changes applied.');
						return;
					}
					const planned = plannedErrors(plan);
					try {
						result = await execute(`Applying ${command.title}`, (connection, ctx) => useCase.apply(connection, plan, ctx), false);
					} catch (error) {
						const data = core.isWardenError(error) ? error.data as InterruptionData | undefined : undefined;
						const cancelled = isCancellation(core, error);
						const nothingWritten = cancelled && (command.coreId === 'strip' || command.coreId === 'restore')
							&& data?.partialResult !== undefined && !recordsAttempt(data.partialResult, planned, (error as Error).message);
						const sessionExpired = isAuthError(error);
						if (data?.partialResult !== undefined && !nothingWritten) {
							await reportPartial({ command, core, options: rawOptions, plan, error: error as Error & { code?: string }, data, cancelled, sessionExpired, requestedPath: inputs.outputFile, outputPath });
							return;
						}
						if (sessionExpired) {
							logError(error);
							deps.output.show(true);
							deps.showErrorMessage(`Applying ${command.title} stopped because the Salesforce session expired. Some changes may already be applied; please re-run ${command.title}.`);
							return;
						}
						// Core reports only raw save results when a freeze or unfreeze is cancelled between batches.
						if (cancelled && data?.completedResults?.some((saved) => saved.success)) {
							const message = `${command.title} was cancelled before it finished. Changes already made stay in the org, but which users changed was not reported.`;
							deps.output.appendLine(message);
							deps.output.show(true);
							deps.showWarningMessage(message);
							return;
						}
						applyFailed = !cancelled;
						throw error;
					}
				}
				deps.output.appendLine(`\nResult\n${renderResult(command, result, core, rawOptions, 'human')}`);
				if (outputPath) {
					try {
						await writeOutput(inputs.outputFile!, outputPath, () => path.extname(outputPath).toLowerCase() === '.csv'
							? renderResult(command, result, core, rawOptions, 'csv')
							: `${JSON.stringify(result, null, 2)}\n`);
					} catch (error) {
						const reason = logError(error);
						deps.output.show(true);
						const prefix = useCase.kind === 'write' ? 'Changes were applied' : `${command.title} completed`;
						deps.showErrorMessage(`${prefix}, but writing ${inputs.outputFile} failed: ${reason}`);
						return;
					}
				}
				const choice = outputPath
					? await deps.showInformationMessage(`${command.title} completed.`, 'Open File')
					: await deps.showInformationMessage(`${command.title} completed.`);
				if (choice === 'Open File' && outputPath) { await openOutput(outputPath); }
			} catch (error) {
				const caveat = applyFailed ? ' Some changes may already be applied in the org.' : '';
				const withCaveat = (message: string): string => caveat ? `${sentence(message)}${caveat}` : message;
				if (core.isWardenError(error)) {
					if (error.code === 'cancelled') { deps.showInformationMessage(`${command.title} cancelled.`); return; }
					deps.output.appendLine(`${error.code}: ${JSON.stringify(error.data)}`);
					deps.showErrorMessage(withCaveat(error.message));
				} else if (error instanceof Error && error.name === 'AbortError') {
					deps.showInformationMessage(`${command.title} cancelled.`);
				} else {
					deps.output.appendLine(error instanceof Error ? error.stack ?? error.message : String(error));
					deps.showErrorMessage(withCaveat(`Unexpected error running ${command.title}`));
				}
				deps.output.show(true);
			}
		},
	};
}

function sentence(text: string): string {
	return /[.!?]$/.test(text) ? text : `${text}.`;
}

function isCancellation(core: WardenCore, error: unknown): boolean {
	return core.isWardenError(error) ? error.code === 'cancelled' : error instanceof Error && error.name === 'AbortError';
}

/** A session failure, thrown directly or kept as the `cause` of core's `dml-failed` wrapper. */
function isAuthError(error: unknown, depth = 0): boolean {
	if (typeof error !== 'object' || error === null || depth > 4) { return false; }
	const value = error as { code?: unknown; errorCode?: unknown; name?: unknown; message?: unknown; cause?: unknown };
	// jsforce names a session error in `name` and `errorCode`; a failed token refresh is a plain Error.
	return [value.code, value.errorCode, value.name].includes('INVALID_SESSION_ID')
		|| value.name === 'RefreshTokenAuthError'
		|| (typeof value.message === 'string' && value.message.startsWith('Unable to refresh session due to:'))
		|| isAuthError(value.cause, depth + 1);
}
