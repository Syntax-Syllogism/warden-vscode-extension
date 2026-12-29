import * as fs from 'fs/promises';
import * as path from 'path';

export async function resolveOutputPath(outputFile: string, workspaceFolder?: string): Promise<string | undefined> {
	if (!workspaceFolder || !outputFile.trim() || path.isAbsolute(outputFile)) { return undefined; }
	const root = path.resolve(workspaceFolder);
	const resolved = path.resolve(root, outputFile);
	if (!isInside(root, resolved)) { return undefined; }
	// Lexical containment is not enough: a symlinked directory (or file) inside the
	// workspace can point outside it. Resolve the deepest existing part of the path
	// and require its real location to stay under the real workspace root.
	try {
		const realRoot = await fs.realpath(root);
		let existing = resolved;
		while (!(await pathExists(existing))) { existing = path.dirname(existing); }
		return isInside(realRoot, await fs.realpath(existing), true) ? resolved : undefined;
	} catch {
		return undefined;
	}
}

function isInside(root: string, target: string, allowRoot = false): boolean {
	const relative = path.relative(root, target);
	if (!relative) { return allowRoot; }
	return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function pathExists(target: string): Promise<boolean> {
	try {
		await fs.lstat(target);
		return true;
	} catch {
		return false;
	}
}
