/** Readers for what warden-core leaves on the error of an interrupted apply. */

export interface InterruptionData {
	partialResult?: unknown;
	completedResults?: Array<{ success?: boolean }>;
	[key: string]: unknown;
}

interface ListedUser {
	key: string;
	status?: string;
	actions?: Array<{ key?: string }>;
	errors?: string[];
}

/** Notices strip plans record for state a user already had, so they are not evidence of a write. */
const ALREADY_ACTIONS = new Set(['alreadyFrozen', 'alreadyInactive']);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** The partial result's users, or undefined when the payload has no list these readers can trust. */
export function listedUsers(partialResult: unknown): ListedUser[] | undefined {
	const users = isRecord(partialResult) ? partialResult.users : undefined;
	const readable = Array.isArray(users) && users.every((user) => isRecord(user) && typeof user.key === 'string'
		&& (user.actions === undefined || (Array.isArray(user.actions) && user.actions.every(isRecord)))
		&& (user.errors === undefined || Array.isArray(user.errors)));
	return readable ? users as ListedUser[] : undefined;
}

/** Planned users missing from the partial result. Zero when either side does not name its users. */
export function countUnlisted(plan: unknown, partialResult: unknown): number {
	const value = plan as { preview?: { users?: ListedUser[] }; users?: ListedUser[] };
	// Strip and restore plan users have no key of their own; their preview does. Freeze plans list users directly.
	const planned = value.preview?.users ?? value.users;
	const listed = listedUsers(partialResult);
	if (!planned || !listed) { return 0; }
	const unmatched = new Map<string, number>();
	for (const user of listed) { unmatched.set(user.key, (unmatched.get(user.key) ?? 0) + 1); }
	return planned.filter((user) => {
		const count = unmatched.get(user.key) ?? 0;
		unmatched.set(user.key, count - 1);
		return count <= 0;
	}).length;
}

const errorId = (user: ListedUser, error: string): string => JSON.stringify([user.key, error]);

/** The errors planning recorded per user. Read before apply, which appends to the same arrays in a restore plan. */
export function plannedErrors(plan: unknown): Set<string> {
	const users = isRecord(plan) ? listedUsers(plan.preview) ?? [] : [];
	return new Set(users.flatMap((user) => (user.errors ?? []).map((error) => errorId(user, error))));
}

/**
 * Whether a strip or restore partial result records an attempted write: a change, or an error
 * from neither planning nor the cancel itself (a rejected row). Core lists the user in progress
 * as failed with the cancel message even when the cancel arrived before that user's first write.
 */
export function recordsAttempt(partialResult: unknown, planned: Set<string>, cancelMessage: string): boolean {
	const users = listedUsers(partialResult);
	// An unreadable payload cannot show that nothing was written.
	if (!users) { return true; }
	return users.some((user) => user.status === 'changed'
		|| (user.actions ?? []).some((action) => !ALREADY_ACTIONS.has(action.key ?? ''))
		|| (user.errors ?? []).some((error) => error !== cancelMessage && !planned.has(errorId(user, error))));
}
