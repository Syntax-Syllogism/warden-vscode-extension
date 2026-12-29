import * as assert from 'assert';
import { execFileSync } from 'child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { pathToFileURL } from 'url';

interface CheckVsixModule {
	assertContents(files: string[], options?: { manifestText?: string; manifestSource?: string }): void;
	assertVsixContents(entries: string[], options?: { manifestText?: string }): void;
	extractReferencedIcons(rawManifest: string, sourceLabel?: string): string[];
	extractReferencedSchemas(rawManifest: string, sourceLabel?: string): string[];
	listVsixFiles(vsixPath: string): string[];
	parseArgs(argv: string[]): { mode: 'inputs' } | { mode: 'vsix'; vsixPath: string };
}

const repoRoot = resolve(__dirname, '..', '..', '..');
const scriptPath = join(repoRoot, 'scripts', 'check-vsix-contents.mjs');
const nodeEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };

const defaultSchemas = [
	'./schemas/persona-definitions.schema.json',
	'./schemas/users-definition.schema.json',
	'./schemas/related-catalog.schema.json',
];

const expectedInputs = [
	'package.json',
	'README.md',
	'CHANGELOG.md',
	'LICENSE',
	'dist/extension.js',
	'media/warden-logo.png',
	'media/warden.svg',
	'schemas/persona-definitions.schema.json',
	'schemas/users-definition.schema.json',
	'schemas/related-catalog.schema.json',
];

const expectedArchiveEntries = [
	'[Content_Types].xml',
	'extension.vsixmanifest',
	'extension/package.json',
	'extension/readme.md',
	'extension/changelog.md',
	'extension/LICENSE.txt',
	'extension/dist/extension.js',
	'extension/media/warden-logo.png',
	'extension/media/warden.svg',
	'extension/schemas/persona-definitions.schema.json',
	'extension/schemas/users-definition.schema.json',
	'extension/schemas/related-catalog.schema.json',
];

function makeManifest(
	icon = 'media/warden-logo.png',
	viewIcon = 'media/warden.svg',
	schemaUrls = defaultSchemas,
): string {
	return JSON.stringify({
		icon,
		contributes: {
			viewsContainers: {
				activitybar: [{ id: 'warden', title: 'Warden', icon: viewIcon }],
			},
			jsonValidation: schemaUrls.map((url) => ({ fileMatch: ['*.json'], url })),
		},
	});
}

const crcTable = Array.from({ length: 256 }, (_, i) => {
	let c = i;
	for (let k = 0; k < 8; k++) {
		c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
	}
	return c >>> 0;
});

function crc32(data: Buffer): number {
	let crc = 0xffffffff;
	for (const byte of data) {
		crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function buildUnicodePathExtra(rawName: string, unicodeName: string): Buffer {
	const rawNameBuf = Buffer.from(rawName, 'utf8');
	const unicodeBuf = Buffer.from(unicodeName, 'utf8');
	const dataSize = 1 + 4 + unicodeBuf.length;
	const extra = Buffer.alloc(4 + dataSize);
	extra.writeUInt16LE(0x7075, 0);
	extra.writeUInt16LE(dataSize, 2);
	extra.writeUInt8(1, 4);
	extra.writeUInt32LE(crc32(rawNameBuf), 5);
	unicodeBuf.copy(extra, 9);
	return extra;
}

function buildZip(
	entries: string[],
	contents: Record<string, string | Buffer> = {},
	localNames: Record<string, string> = {},
	extraFields: { central?: Record<string, Buffer>; local?: Record<string, Buffer> } = {},
): Buffer {
	const locals: Buffer[] = [];
	const centrals: Buffer[] = [];
	let offset = 0;

	for (const name of entries) {
		const nameBuf = Buffer.from(name, 'utf8');
		const localNameBuf = Object.prototype.hasOwnProperty.call(localNames, name)
			? Buffer.from(localNames[name], 'utf8')
			: nameBuf;
		const localExtraBuf = extraFields.local && Object.prototype.hasOwnProperty.call(extraFields.local, name)
			? extraFields.local[name]
			: Buffer.alloc(0);
		const centralExtraBuf = extraFields.central && Object.prototype.hasOwnProperty.call(extraFields.central, name)
			? extraFields.central[name]
			: Buffer.alloc(0);
		const raw = Object.prototype.hasOwnProperty.call(contents, name)
			? contents[name]
			: `content:${name}`;
		const data = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8');
		const crc = crc32(data);

		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(0, 6);
		local.writeUInt16LE(0, 8);
		local.writeUInt32LE(0, 10);
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(data.length, 18);
		local.writeUInt32LE(data.length, 22);
		local.writeUInt16LE(localNameBuf.length, 26);
		local.writeUInt16LE(localExtraBuf.length, 28);
		locals.push(local, localNameBuf, localExtraBuf, data);

		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(20, 4);
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(0, 8);
		central.writeUInt16LE(0, 10);
		central.writeUInt32LE(0, 12);
		central.writeUInt32LE(crc, 16);
		central.writeUInt32LE(data.length, 20);
		central.writeUInt32LE(data.length, 24);
		central.writeUInt16LE(nameBuf.length, 28);
		central.writeUInt16LE(centralExtraBuf.length, 30);
		central.writeUInt16LE(0, 32);
		central.writeUInt16LE(0, 34);
		central.writeUInt16LE(0, 36);
		central.writeUInt32LE(0, 38);
		central.writeUInt32LE(offset, 42);
		centrals.push(central, nameBuf, centralExtraBuf);

		offset += local.length + localNameBuf.length + localExtraBuf.length + data.length;
	}

	const centralSize = centrals.reduce((sum, buf) => sum + buf.length, 0);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(0, 4);
	end.writeUInt16LE(0, 6);
	end.writeUInt16LE(entries.length, 8);
	end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(centralSize, 12);
	end.writeUInt32LE(offset, 16);
	end.writeUInt16LE(0, 20);

	return Buffer.concat([...locals, ...centrals, end]);
}

function loadChecker(): Promise<CheckVsixModule> {
	return import(pathToFileURL(scriptPath).href) as Promise<CheckVsixModule>;
}

suite('check-vsix-contents', () => {
	let checker: CheckVsixModule;
	let tempDir: string;

	suiteSetup(async () => {
		checker = await loadChecker();
		tempDir = await mkdtemp(join(tmpdir(), 'warden-check-vsix-test-'));
	});

	suiteTeardown(async () => {
		await rm(tempDir, { recursive: true, force: true });
	});

	test('importing the script does not execute the top-level check', () => {
		const stdout = execFileSync(
			process.execPath,
			['--input-type=module', '-e', `import { assertContents } from ${JSON.stringify(pathToFileURL(scriptPath).href)}; console.log(typeof assertContents);`],
			{ cwd: tempDir, encoding: 'utf8', env: nodeEnv },
		);
		assert.strictEqual(stdout.trim(), 'function');
	});

	test('assertContents accepts the allowed runtime file list', () => {
		assert.doesNotThrow(() => checker.assertContents(expectedInputs));
	});

	test('assertContents rejects unexpected files', () => {
		assert.throws(
			() => checker.assertContents([...expectedInputs, 'src/extension.ts']),
			/Unexpected VSIX files/,
		);
	});

	test('assertContents rejects missing required files', () => {
		assert.throws(
			() => checker.assertContents(expectedInputs.filter((file) => file !== 'media/warden.svg')),
			/Missing VSIX file: media\/warden\.svg/,
		);
		assert.throws(
			() => checker.assertContents(expectedInputs.filter((file) => file !== 'schemas/persona-definitions.schema.json')),
			/Missing VSIX file: schemas\/persona-definitions\.schema\.json/,
		);
	});

	test('assertContents rejects duplicate files, case-insensitive collisions, and unsafe path segments', () => {
		assert.throws(
			() => checker.assertContents([...expectedInputs, 'dist/extension.js']),
			/Duplicate VSIX files/,
		);
		assert.throws(
			() => checker.assertContents([...expectedInputs, 'media/Warden.svg']),
			/Case-insensitive duplicate VSIX files[\s\S]*media\/warden\.svg <-> media\/Warden\.svg/,
		);
		for (const badPath of [
			'media/../evil.png',
			'media/./warden.svg',
			'./media/warden.svg',
			'media/warden.svg/.',
			'media//warden.svg',
			'/media/warden.svg',
			'media/warden.svg/',
			'media\\warden.svg',
			'media/warden\0.svg',
			'schemas/./persona-definitions.schema.json',
			'schemas/../evil.schema.json',
		]) {
			assert.throws(
				() => checker.assertContents([...expectedInputs, badPath]),
				/Unsafe VSIX files/,
				`expected rejection for ${JSON.stringify(badPath)}`,
			);
		}
	});

	test('assertVsixContents rejects unsafe path segments in archive entries', () => {
		const manifestText = makeManifest();
		for (const badEntry of [
			'extension/media/./warden.svg',
			'extension/media/../evil.png',
			'./extension/media/warden.svg',
			'extension/media/warden.svg/.',
			'extension/media//warden.svg',
			'/extension/media/warden.svg',
			'extension/media/warden.svg/',
			'extension/media\\warden.svg',
			'extension/media/warden\0.svg',
			'extension/schemas/./persona-definitions.schema.json',
		]) {
			assert.throws(
				() => checker.assertVsixContents([...expectedArchiveEntries, badEntry], { manifestText }),
				/Unsafe VSIX archive entries/,
				`expected rejection for ${JSON.stringify(badEntry)}`,
			);
		}
	});

	test('assertVsixContents rejects an empty entry list', () => {
		assert.throws(
			() => checker.assertVsixContents([]),
			/VSIX archive entries list is empty/,
		);
	});

	test('assertVsixContents requires archived manifestText', () => {
		assert.throws(
			() => checker.assertVsixContents(expectedArchiveEntries),
			/Archived extension\/package\.json contents are required/,
		);
	});

	test('extractReferencedIcons validates manifest shape and icon paths', () => {
		assert.deepStrictEqual(
			checker.extractReferencedIcons(makeManifest('./media/a.png', './media/b.svg')),
			['media/a.png', 'media/b.svg'],
		);
		assert.throws(() => checker.extractReferencedIcons('{bad'), /Invalid JSON/);
		assert.throws(() => checker.extractReferencedIcons('[]'), /Invalid manifest object/);
		assert.throws(() => checker.extractReferencedIcons('{}'), /Missing or invalid "icon"/);
		assert.throws(() => checker.extractReferencedIcons(makeManifest('../evil.png')), /Unsafe or disallowed icon path/);
		assert.throws(() => checker.extractReferencedIcons(makeManifest('././media/warden.svg')), /Unsafe or disallowed icon path/);
		assert.throws(() => checker.extractReferencedIcons(makeManifest('media/./warden.svg')), /Unsafe or disallowed icon path/);
		assert.throws(() => checker.extractReferencedIcons(makeManifest('media//warden.svg')), /Unsafe or disallowed icon path/);
		assert.throws(() => checker.extractReferencedIcons(makeManifest('/media/warden.svg')), /Unsafe or disallowed icon path/);
		assert.throws(() => checker.extractReferencedIcons(makeManifest('media/warden.svg/')), /Unsafe or disallowed icon path/);
		assert.throws(() => checker.extractReferencedIcons(makeManifest('media/warden.svg/.')), /Unsafe or disallowed icon path/);
		assert.throws(() => checker.extractReferencedIcons(makeManifest('media\\warden.svg')), /Unsafe or disallowed icon path/);
		assert.throws(() => checker.extractReferencedIcons(makeManifest('media/warden\0.svg')), /Unsafe or disallowed icon path/);
		assert.throws(() => checker.extractReferencedIcons(makeManifest('dist/extension.js')), /Unsafe or disallowed icon path/);
		assert.throws(() => checker.extractReferencedIcons(JSON.stringify({ icon: 'media/a.png', contributes: { viewsContainers: { activitybar: [{ id: 'warden' }] } } })), /Missing or invalid view container icon/);
	});

	test('extractReferencedSchemas validates manifest shape and schema paths', () => {
		assert.deepStrictEqual(
			checker.extractReferencedSchemas(makeManifest('media/a.png', 'media/b.svg', ['./schemas/one.schema.json', 'schemas/two.schema.json'])),
			['schemas/one.schema.json', 'schemas/two.schema.json'],
		);
		assert.deepStrictEqual(checker.extractReferencedSchemas(JSON.stringify({ icon: 'media/a.png' })), []);
		assert.throws(() => checker.extractReferencedSchemas(JSON.stringify({ icon: 'media/a.png', contributes: { jsonValidation: {} } })), /Invalid "contributes\.jsonValidation"/);
		assert.throws(() => checker.extractReferencedSchemas(JSON.stringify({ icon: 'media/a.png', contributes: { jsonValidation: [{}] } })), /Missing or invalid jsonValidation url/);
		assert.throws(() => checker.extractReferencedSchemas(makeManifest('media/a.png', 'media/b.svg', ['schemas/../evil.schema.json'])), /Unsafe or disallowed schema path/);
		assert.throws(() => checker.extractReferencedSchemas(makeManifest('media/a.png', 'media/b.svg', ['././schemas/one.schema.json'])), /Unsafe or disallowed schema path/);
		assert.throws(() => checker.extractReferencedSchemas(makeManifest('media/a.png', 'media/b.svg', ['schemas/./one.schema.json'])), /Unsafe or disallowed schema path/);
		assert.throws(() => checker.extractReferencedSchemas(makeManifest('media/a.png', 'media/b.svg', ['schemas/sub/one.schema.json'])), /Unsafe or disallowed schema path/);
		assert.throws(() => checker.extractReferencedSchemas(makeManifest('media/a.png', 'media/b.svg', ['schemas/one.json'])), /Unsafe or disallowed schema path/);
		assert.throws(() => checker.extractReferencedSchemas(makeManifest('media/a.png', 'media/b.svg', ['schemas\\one.schema.json'])), /Unsafe or disallowed schema path/);
		assert.throws(() => checker.extractReferencedSchemas(makeManifest('media/a.png', 'media/b.svg', ['schemas/one\0.schema.json'])), /Unsafe or disallowed schema path/);
	});

	test('parseArgs accepts inputs, --vsix, --vsix= and positional forms and rejects invalid args', () => {
		assert.deepStrictEqual(checker.parseArgs([]), { mode: 'inputs' });
		assert.deepStrictEqual(checker.parseArgs(['--vsix', 'a.vsix']), { mode: 'vsix', vsixPath: 'a.vsix' });
		assert.deepStrictEqual(checker.parseArgs(['--vsix=a.vsix']), { mode: 'vsix', vsixPath: 'a.vsix' });
		assert.deepStrictEqual(checker.parseArgs(['a.vsix']), { mode: 'vsix', vsixPath: 'a.vsix' });
		assert.throws(() => checker.parseArgs(['--vsix']), /Usage:/);
		assert.throws(() => checker.parseArgs(['--vsix=']), /Usage:/);
		assert.throws(() => checker.parseArgs(['--unknown', 'a.vsix']), /Unexpected arguments/);
	});

	test('--vsix CLI passes on a valid archive without a checkout package.json', async () => {
		const isolatedDir = await mkdtemp(join(tmpdir(), 'warden-check-vsix-isolated-'));
		try {
			await mkdir(join(isolatedDir, 'scripts'));
			const isolatedScript = join(isolatedDir, 'scripts', 'check-vsix-contents.mjs');
			await copyFile(scriptPath, isolatedScript);
			const archive = join(isolatedDir, 'valid.vsix');
			await writeFile(archive, buildZip(expectedArchiveEntries, { 'extension/package.json': makeManifest() }));
			const stdout = execFileSync(process.execPath, [isolatedScript, '--vsix', archive], { cwd: isolatedDir, encoding: 'utf8', env: nodeEnv });
			assert.match(stdout, /Verified 12 VSIX archive entries/);
		} finally {
			await rm(isolatedDir, { recursive: true, force: true });
		}
	});

	test('--vsix CLI uses icons and schemas from the archived manifest when they differ from checkout', async () => {
		const entries = [
			'[Content_Types].xml',
			'extension.vsixmanifest',
			'extension/package.json',
			'extension/readme.md',
			'extension/changelog.md',
			'extension/LICENSE.txt',
			'extension/dist/extension.js',
			'extension/media/legacy-logo.png',
			'extension/media/legacy.svg',
			'extension/schemas/legacy.schema.json',
		];
		const archive = join(tempDir, 'legacy-assets.vsix');
		await writeFile(archive, buildZip(entries, {
			'extension/package.json': makeManifest('media/legacy-logo.png', 'media/legacy.svg', ['./schemas/legacy.schema.json']),
		}));
		const stdout = execFileSync(process.execPath, [scriptPath, '--vsix', archive], { cwd: tempDir, encoding: 'utf8', env: nodeEnv });
		assert.match(stdout, /Verified 10 VSIX archive entries/);
	});

	test('--vsix CLI fails when archived manifest icon or schema is missing even if checkout files are present', async () => {
		const wrongIcons = join(tempDir, 'wrong-icons.vsix');
		await writeFile(wrongIcons, buildZip(expectedArchiveEntries, {
			'extension/package.json': makeManifest('media/legacy-logo.png', 'media/legacy.svg'),
		}));
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', wrongIcons], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/Missing VSIX file: extension\/media\/legacy-logo\.png/,
		);

		const wrongSchema = join(tempDir, 'wrong-schema.vsix');
		await writeFile(wrongSchema, buildZip(expectedArchiveEntries, {
			'extension/package.json': makeManifest('media/warden-logo.png', 'media/warden.svg', ['./schemas/legacy.schema.json']),
		}));
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', wrongSchema], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/Missing VSIX file: extension\/schemas\/legacy\.schema\.json/,
		);
	});

	test('--vsix CLI fails on invalid JSON or invalid icon/schema path in archived extension/package.json', async () => {
		const badJson = join(tempDir, 'bad-json.vsix');
		await writeFile(badJson, buildZip(expectedArchiveEntries, { 'extension/package.json': '{not json' }));
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', badJson], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/Invalid JSON in extension\/package\.json/,
		);

		const badIcon = join(tempDir, 'bad-icon.vsix');
		await writeFile(badIcon, buildZip(expectedArchiveEntries, { 'extension/package.json': makeManifest('media/../evil.png') }));
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', badIcon], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/Unsafe or disallowed icon path in extension\/package\.json/,
		);

		const badSchema = join(tempDir, 'bad-schema.vsix');
		await writeFile(badSchema, buildZip(expectedArchiveEntries, { 'extension/package.json': makeManifest('media/warden-logo.png', 'media/warden.svg', ['schemas/../evil.schema.json']) }));
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', badSchema], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/Unsafe or disallowed schema path in extension\/package\.json/,
		);
	});

	test('positional CLI argument also inspects the archive', async () => {
		const archive = join(tempDir, 'positional.vsix');
		await writeFile(archive, buildZip(expectedArchiveEntries, { 'extension/package.json': makeManifest() }));
		const stdout = execFileSync(process.execPath, [scriptPath, archive], { cwd: tempDir, encoding: 'utf8', env: nodeEnv });
		assert.match(stdout, /Verified 12 VSIX archive entries/);
	});

	test('--vsix CLI fails on an unexpected file in the archive', async () => {
		const archive = join(tempDir, 'unexpected.vsix');
		await writeFile(archive, buildZip([...expectedArchiveEntries, 'extension/extra.js'], { 'extension/package.json': makeManifest() }));
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', archive], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/Unexpected VSIX archive entries[\s\S]*extension\/extra\.js/,
		);
	});

	test('--vsix CLI fails on a missing required file in the archive', async () => {
		const archive = join(tempDir, 'missing-entry.vsix');
		await writeFile(archive, buildZip(expectedArchiveEntries.filter((entry) => entry !== 'extension/LICENSE.txt'), { 'extension/package.json': makeManifest() }));
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', archive], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/Missing VSIX file: extension\/LICENSE\.txt/,
		);
	});

	test('--vsix CLI fails on a duplicate entry in the archive', async () => {
		const archive = join(tempDir, 'duplicate.vsix');
		await writeFile(archive, buildZip([...expectedArchiveEntries, 'extension/dist/extension.js'], { 'extension/package.json': makeManifest() }));
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', archive], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/Duplicate VSIX archive entries/,
		);
	});

	test('--vsix CLI fails on case-insensitive colliding entries in the archive', async () => {
		const archive = join(tempDir, 'case-collision.vsix');
		await writeFile(archive, buildZip([...expectedArchiveEntries, 'extension/media/Warden.svg'], { 'extension/package.json': makeManifest() }));
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', archive], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/Case-insensitive duplicate VSIX archive entries[\s\S]*extension\/media\/warden\.svg <-> extension\/media\/Warden\.svg/,
		);
	});

	test('--vsix CLI fails on dot-segment collision and empty-segment archive entries', async () => {
		const collision = join(tempDir, 'dot-collision.vsix');
		await writeFile(collision, buildZip([...expectedArchiveEntries, 'extension/media/./warden.svg'], { 'extension/package.json': makeManifest() }));
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', collision], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/Unsafe VSIX archive entries[\s\S]*extension\/media\/\.\/warden\.svg/,
		);

		const emptySegment = join(tempDir, 'empty-segment.vsix');
		await writeFile(emptySegment, buildZip([...expectedArchiveEntries, 'extension/media//warden.svg'], { 'extension/package.json': makeManifest() }));
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', emptySegment], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/Unsafe VSIX archive entries[\s\S]*extension\/media\/\/warden\.svg/,
		);
	});

	test('--vsix CLI fails on embedded NUL in a required entry name', async () => {
		const nulEntries = expectedArchiveEntries.map((entry) => (
			entry === 'extension/dist/extension.js' ? 'extension/dist/extension.js\0.evil' : entry
		));
		const archive = join(tempDir, 'embedded-nul.vsix');
		await writeFile(archive, buildZip(nulEntries, { 'extension/package.json': makeManifest() }));
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', archive], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/embedded NUL byte in ZIP entry name/,
		);
	});

	test('--vsix CLI fails on local file header and central directory name mismatch', async () => {
		const archive = join(tempDir, 'lfh-cd-mismatch.vsix');
		await writeFile(archive, buildZip(
			expectedArchiveEntries,
			{ 'extension/package.json': makeManifest() },
			{ 'extension/dist/extension.js': 'extension/dist/evil.js' },
		));
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', archive], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/local file header name mismatch/,
		);
	});

	test('--vsix CLI fails on Info-ZIP Unicode Path (0x7075) extra fields in CD or LFH', async () => {
		const target = 'extension/dist/extension.js';
		const unicodeExtra = buildUnicodePathExtra(target, 'extension/dist/evil.js');

		const cdArchive = join(tempDir, 'unicode-path-cd.vsix');
		await writeFile(cdArchive, buildZip(
			expectedArchiveEntries,
			{ 'extension/package.json': makeManifest() },
			{},
			{ central: { [target]: unicodeExtra } },
		));
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', cdArchive], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/Info-ZIP Unicode Path extra field is not supported in central directory/,
		);

		const lfhArchive = join(tempDir, 'unicode-path-lfh.vsix');
		await writeFile(lfhArchive, buildZip(
			expectedArchiveEntries,
			{ 'extension/package.json': makeManifest() },
			{},
			{ local: { [target]: unicodeExtra } },
		));
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', lfhArchive], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/Info-ZIP Unicode Path extra field is not supported in local file header/,
		);
	});

	test('--vsix CLI fails on truncated ZIP extra field records and allows benign extra fields', async () => {
		const target = 'extension/dist/extension.js';

		const truncatedHeader = join(tempDir, 'truncated-extra-header.vsix');
		await writeFile(truncatedHeader, buildZip(
			expectedArchiveEntries,
			{ 'extension/package.json': makeManifest() },
			{},
			{ central: { [target]: Buffer.from([0x55, 0x54]) } },
		));
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', truncatedHeader], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/truncated central directory extra field header/,
		);

		const truncatedData = Buffer.alloc(6);
		truncatedData.writeUInt16LE(0x5455, 0);
		truncatedData.writeUInt16LE(10, 2);
		const truncatedDataArchive = join(tempDir, 'truncated-extra-data.vsix');
		await writeFile(truncatedDataArchive, buildZip(
			expectedArchiveEntries,
			{ 'extension/package.json': makeManifest() },
			{},
			{ local: { [target]: truncatedData } },
		));
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', truncatedDataArchive], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/truncated local file header extra field data/,
		);

		const benign = Buffer.alloc(9);
		benign.writeUInt16LE(0x5455, 0);
		benign.writeUInt16LE(5, 2);
		benign.writeUInt8(1, 4);
		benign.writeUInt32LE(0, 5);
		const benignArchive = join(tempDir, 'benign-extra.vsix');
		await writeFile(benignArchive, buildZip(
			expectedArchiveEntries,
			{ 'extension/package.json': makeManifest() },
			{},
			{ central: { [target]: benign }, local: { [target]: benign } },
		));
		const stdout = execFileSync(process.execPath, [scriptPath, '--vsix', benignArchive], { cwd: tempDir, encoding: 'utf8', env: nodeEnv });
		assert.match(stdout, /Verified 12 VSIX archive entries/);
	});

	test('--vsix CLI fails on matching UTF-8 BOM-prefixed ZIP entry headers', async () => {
		const bomEntry = '\uFEFFextension/dist/extension.js';
		const bomEntries = expectedArchiveEntries.map((entry) => (
			entry === 'extension/dist/extension.js' ? bomEntry : entry
		));
		const archive = join(tempDir, 'bom-prefixed.vsix');
		await writeFile(archive, buildZip(bomEntries, { 'extension/package.json': makeManifest() }));
		assert.deepStrictEqual(checker.listVsixFiles(archive), bomEntries);
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', archive], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/Unexpected VSIX archive entries[\s\S]*\uFEFFextension\/dist\/extension\.js/,
		);
	});

	test('--vsix CLI fails on truncated and trailing-byte ZIP archives', async () => {
		const validZip = buildZip(expectedArchiveEntries, { 'extension/package.json': makeManifest() });

		const trailing = join(tempDir, 'trailing-bytes.vsix');
		await writeFile(trailing, Buffer.concat([validZip, Buffer.from('extra')]));
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', trailing], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/end of central directory record not found/,
		);

		const truncated = join(tempDir, 'truncated.vsix');
		await writeFile(truncated, validZip.subarray(0, validZip.length - 10));
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', truncated], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/end of central directory record not found/,
		);

		const badCd = join(tempDir, 'bad-cd-bounds.vsix');
		const cdCorrupt = Buffer.from(validZip);
		const eocdOffset = cdCorrupt.length - 22;
		cdCorrupt.writeUInt32LE(cdCorrupt.readUInt32LE(eocdOffset + 12) - 1, eocdOffset + 12);
		await writeFile(badCd, cdCorrupt);
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', badCd], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/central directory bounds do not match archive/,
		);
	});

	test('--vsix CLI fails on a missing archive path', () => {
		const archive = join(tempDir, 'does-not-exist.vsix');
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', archive], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/VSIX archive not found/,
		);
	});

	test('--vsix CLI fails on an empty archive', async () => {
		const archive = join(tempDir, 'empty.vsix');
		await writeFile(archive, buildZip([]));
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', archive], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/Failed to read VSIX archive/,
		);
	});

	test('--vsix CLI fails on a corrupt archive', async () => {
		const archive = join(tempDir, 'corrupt.vsix');
		await writeFile(archive, 'not a zip archive');
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', archive], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/Failed to read VSIX archive/,
		);
	});

	test('--vsix CLI fails on file/directory prefix collisions (case-insensitive)', async () => {
		const archive = join(tempDir, 'prefix-collision.vsix');
		const entries = [...expectedArchiveEntries, 'extension/media/warden.svg/child.png'];
		await writeFile(archive, buildZip(entries, { 'extension/package.json': makeManifest() }));
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', archive], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/File\/directory path collision[\s\S]*extension\/media\/warden\.svg <-> extension\/media\/warden\.svg\/child\.png/,
		);

		const caseVariant = join(tempDir, 'prefix-collision-case.vsix');
		const caseEntries = ['extension/media/Warden.svg/child.png', ...expectedArchiveEntries];
		await writeFile(caseVariant, buildZip(caseEntries, { 'extension/package.json': makeManifest() }));
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', caseVariant], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/File\/directory path collision[\s\S]*extension\/media\/warden\.svg <-> extension\/media\/Warden\.svg\/child\.png/,
		);

		assert.throws(
			() => checker.assertContents([...expectedInputs, 'media/warden.svg/child.png'], { manifestText: makeManifest() }),
			/File\/directory path collision[\s\S]*media\/warden\.svg <-> media\/warden\.svg\/child\.png/,
		);
	});

	test('--vsix CLI fails on a valid entry list with a corrupted payload byte (bad CRC)', async () => {
		const archive = join(tempDir, 'bad-crc.vsix');
		const zip = Buffer.from(buildZip(expectedArchiveEntries, { 'extension/package.json': makeManifest() }));
		const payloadMarker = Buffer.from('content:extension/dist/extension.js', 'utf8');
		const payloadOffset = zip.indexOf(payloadMarker);
		assert.notStrictEqual(payloadOffset, -1);
		zip[payloadOffset] ^= 0xff;
		await writeFile(archive, zip);
		// Central directory remains intact and lists the exact expected entries.
		assert.deepStrictEqual(checker.listVsixFiles(archive), expectedArchiveEntries);
		assert.throws(
			() => execFileSync(process.execPath, [scriptPath, '--vsix', archive], { encoding: 'utf8', stdio: 'pipe', env: nodeEnv }),
			/VSIX archive integrity check failed[\s\S]*bad CRC/,
		);
	});
});
