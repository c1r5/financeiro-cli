import { expect, test } from 'bun:test';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pkg from '../../package.json';

test('--version, -V and version print the package version without opening the database', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-version-'));
	const corrupt = join(dir, 'corrupt.sqlite');
	await writeFile(corrupt, 'not a sqlite database');
	const root = join(import.meta.dir, '..', '..');
	const script = join(root, 'src/main.ts');
	try {
		for (const flags of [['--version'], ['-V'], ['version']]) {
			const proc = Bun.spawn([process.execPath, script, ...flags], {
				cwd: dir,
				env: { ...process.env, FINANCEIRO_FILE: corrupt },
				stdout: 'pipe',
				stderr: 'pipe'
			});
			const stdout = await new Response(proc.stdout).text();
			const stderr = await new Response(proc.stderr).text();
			expect(await proc.exited).toBe(0);
			expect(stdout).toBe(`${pkg.version}\n`);
			expect(stderr).toBe('');
		}

		const json = Bun.spawn([process.execPath, script, '--version', '--json'], {
			cwd: dir,
			env: { ...process.env, FINANCEIRO_FILE: corrupt },
			stdout: 'pipe',
			stderr: 'pipe'
		});
		expect(await json.exited).toBe(0);
		expect(JSON.parse(await new Response(json.stdout).text())).toEqual({
			ok: true,
			data: { version: pkg.version }
		});

		const jsonV1 = Bun.spawn([process.execPath, script, '--version', '--json=v1'], {
			cwd: dir,
			env: { ...process.env, FINANCEIRO_FILE: corrupt },
			stdout: 'pipe',
			stderr: 'pipe'
		});
		expect(await jsonV1.exited).toBe(0);
		expect(JSON.parse(await new Response(jsonV1.stdout).text())).toEqual({
			ok: true,
			version: 'v1',
			data: { version: pkg.version }
		});

		expect(await readdir(dir)).toEqual(['corrupt.sqlite']);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
