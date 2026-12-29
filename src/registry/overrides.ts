import type { CommandId } from './types';

export interface CommandPolicy {
	readonly skipKeys?: readonly string[];
	readonly requiredKeys?: readonly string[];
	readonly includeGitIgnoredKeys?: readonly string[];
	readonly customFlow?: 'access';
	readonly deriveOptions?: (options: Record<string, unknown>) => Record<string, unknown>;
	readonly omitOptionWhen?: Readonly<Record<string, (options: Record<string, unknown>) => boolean>>;
	readonly resolveOptions?: (
		org: string,
		orgs: { resolveUsername(aliasOrUsername: string): Promise<string> },
	) => Promise<Record<string, unknown>>;
	readonly confirmPrompt?: string;
}

const DEFAULT_POLICY: CommandPolicy = {};

export const COMMAND_POLICIES: Partial<Record<CommandId, CommandPolicy>> = {
	provision: {
		requiredKeys: ['usersPath'],
	},
	access: {
		customFlow: 'access',
	},
	diff: {
		skipKeys: ['mode'],
		deriveOptions: (options) => ({ mode: options.user ? 'user' : 'persona' }),
		omitOptionWhen: {
			verify: (options) => options.mode === 'user',
		},
	},
	strip: {
		confirmPrompt: 'Apply the strip changes shown in the Warden output channel?',
	},
	snapshot: {
		skipKeys: ['org'],
		resolveOptions: async (org, orgs) => ({ org: await orgs.resolveUsername(org) }),
	},
	restore: {
		requiredKeys: ['snapshotPath'],
		includeGitIgnoredKeys: ['snapshotPath'],
	},
};

export function commandPolicy(id: CommandId): CommandPolicy {
	return COMMAND_POLICIES[id] ?? DEFAULT_POLICY;
}
