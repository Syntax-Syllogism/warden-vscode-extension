import * as assert from 'assert';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { resolveOutputPath } from '../../runner/outputPath';

suite('Output path containment', () => {
	test('output path stays inside workspace', async () => {
		const root = mkdtempSync(join(tmpdir(), 'warden-output-'));
		const outside = mkdtempSync(join(tmpdir(), 'warden-outside-'));
		try {
			assert.strictEqual(await resolveOutputPath('reports/output.csv', undefined), undefined);
			assert.strictEqual(await resolveOutputPath('', root), undefined);
			assert.strictEqual(await resolveOutputPath('/tmp/abs.json', root), undefined);
			assert.strictEqual(await resolveOutputPath('../escape.json', root), undefined);
			assert.strictEqual(await resolveOutputPath('reports/output.csv', root), join(root, 'reports/output.csv'));
			symlinkSync(outside, join(root, 'linked-dir'), 'dir');
			assert.strictEqual(await resolveOutputPath('linked-dir/escape.json', root), undefined);
			assert.strictEqual(await resolveOutputPath('linked-dir/nested/escape.json', root), undefined);
			writeFileSync(join(outside, 'target.json'), '{}');
			symlinkSync(join(outside, 'target.json'), join(root, 'linked-file.json'));
			assert.strictEqual(await resolveOutputPath('linked-file.json', root), undefined);
			symlinkSync(join(outside, 'missing.json'), join(root, 'dangling.json'));
			assert.strictEqual(await resolveOutputPath('dangling.json', root), undefined);
			mkdirSync(join(root, 'real-dir'));
			symlinkSync(join(root, 'real-dir'), join(root, 'inner-link'), 'dir');
			assert.strictEqual(await resolveOutputPath('inner-link/ok.json', root), join(root, 'inner-link/ok.json'));
		} finally {
			rmSync(root, { recursive: true, force: true });
			rmSync(outside, { recursive: true, force: true });
		}
	});
});
