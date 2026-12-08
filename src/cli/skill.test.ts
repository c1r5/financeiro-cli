import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from './run';

async function capture(args: string[], mode: 'log' | 'error' = 'log'): Promise<string[]> {
	const lines: string[] = [];
	const log = console.log;
	const error = console.error;
	const push = (...values: unknown[]) => {
		lines.push(values.map(String).join(' '));
	};
	if (mode === 'log') console.log = push;
	else console.error = push;
	try {
		await run(['--file', '/tmp/opencode/never-touched.sqlite', ...args]);
		return lines;
	} finally {
		console.log = log;
		console.error = error;
	}
}

test('skill list reports every bundled skill and the install target', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-skill-'));
	try {
		const lines = await capture(['skill', 'list', '--to', dir, '--json=v1']);
		const payload = JSON.parse(lines[0] ?? '') as {
			version: string;
			data: {
				target: string;
				version: string;
				skills: Array<{ slug: string; name: string; bytes: number; installed: boolean }>;
			};
		};
		expect(payload.version).toBe('v1');
		expect(payload.data.target).toBe(dir);
		const slugs = payload.data.skills.map((skill) => skill.slug);
		expect(slugs).toContain('financeiro');
		expect(slugs).toContain('caixa-mensal-simples-nacional');
		expect(slugs).toHaveLength(9);
		expect(slugs).toEqual([...slugs].sort());
		expect(payload.data.skills.every((skill) => skill.bytes > 0)).toBe(true);
		expect(payload.data.skills.every((skill) => skill.name.length > 0)).toBe(true);
		expect(payload.data.skills.every((skill) => !skill.installed)).toBe(true);
		expect(existsSync(join(dir, 'financeiro'))).toBe(false);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('skill show prints the bundled text without touching the ledger', async () => {
	const lines = await capture(['skill', 'show', 'financeiro']);
	expect(lines[0]).toBe('---');
	expect(lines.join('\n')).toContain('name: financeiro');
});

test('skill install writes, refuses to overwrite and respects --dry-run', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-install-'));
	try {
		const dry = await capture(['skill', 'install', 'financeiro', '--to', dir, '--dry-run']);
		expect(dry).toContain('dry-run true');
		expect(existsSync(join(dir, 'financeiro', 'SKILL.md'))).toBe(false);

		const first = await capture(['skill', 'install', 'financeiro', '--to', dir]);
		expect(first).toContain('installed financeiro');
		const path = join(dir, 'financeiro', 'SKILL.md');
		expect(existsSync(path)).toBe(true);
		const text = readFileSync(path, 'utf8');
		expect(text).toContain('name: financeiro');

		const again = await capture(['skill', 'install', 'financeiro', '--to', dir], 'error');
		expect(again.at(-1)).toBe('skill already installed: financeiro');

		const all = await capture(['skill', 'install', '--to', dir]);
		expect(all).toContain('skipped financeiro');
		expect(all.filter((line) => line.startsWith('installed '))).toHaveLength(8);

		const forced = await capture(['skill', 'install', 'financeiro', '--to', dir, '--force']);
		expect(forced).toContain('installed financeiro');
		expect(readFileSync(path, 'utf8')).toBe(text);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('skill rejects an unknown slug', async () => {
	const lines: string[] = [];
	const log = console.log;
	console.log = (...values: unknown[]) => {
		lines.push(values.map(String).join(' '));
	};
	try {
		expect(await run(['skill', 'show', 'nao-existe', '--json'])).toBe(1);
	} finally {
		console.log = log;
	}
	expect(JSON.parse(lines[0] ?? '')).toEqual({
		ok: false,
		error: { code: 'not_found', message: 'unknown skill: nao-existe' }
	});
});
