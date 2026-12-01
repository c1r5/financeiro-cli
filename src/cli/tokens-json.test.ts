import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SystemClock } from '../system-clock';
import { run } from './run';

test('json v1 marks the envelope and freezes the overview keys', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-tokens-json-'));
	const file = join(dir, 'ledger.sqlite');
	const lines: string[] = [];
	const log = console.log;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	try {
		const month = new SystemClock().today().slice(0, 7);
		expect(
			await run([
				'--file',
				file,
				'account',
				'open',
				'--type',
				'checking',
				'--name',
				'Cash',
				'--balance',
				'8000'
			])
		).toBe(0);

		lines.length = 0;
		expect(await run(['--file', file, 'balance', '--json'])).toBe(0);
		const current = JSON.parse(lines[0]) as { ok: boolean; version?: string; data: Record<string, number> };
		expect(current).toEqual({ ok: true, data: { available: 8000, savings: 0, total: 8000 } });
		expect(current.version).toBeUndefined();

		lines.length = 0;
		expect(await run(['--file', file, 'balance', '--json=v1'])).toBe(0);
		expect(JSON.parse(lines[0])).toEqual({
			ok: true,
			version: 'v1',
			data: { available: 8000, savings: 0, total: 8000 }
		});

		lines.length = 0;
		expect(await run(['--file', file, 'overview', '--month', month, '--json'])).toBe(0);
		const plain = JSON.parse(lines[0]) as { version?: string; data: Record<string, unknown> };
		expect(plain.version).toBeUndefined();

		lines.length = 0;
		expect(await run(['--file', file, 'overview', '--month', month, '--json=v1'])).toBe(0);
		const overview = JSON.parse(lines[0]) as {
			ok: boolean;
			version: string;
			data: Record<string, unknown>;
		};
		expect(overview.ok).toBe(true);
		expect(overview.version).toBe('v1');
		expect(Object.keys(overview.data)).toEqual([
			'month',
			'asOf',
			'currency',
			'available',
			'accounts',
			'cards',
			'recurringPending',
			'split',
			'alerts'
		]);
		const account = (overview.data.accounts as Array<Record<string, unknown>>)[0];
		expect(Object.keys(account ?? {})).toEqual(['name', 'type', 'balance', 'category']);
		expect(Object.keys(overview.data.split as object)).toEqual(['general', 'debts', 'reserve', 'margin']);
		expect(overview.data).toEqual(plain.data);

		lines.length = 0;
		expect(await run(['--file', file, 'balance', '--json=v2'])).toBe(1);
		expect(JSON.parse(lines[0])).toEqual({
			ok: false,
			error: { code: 'invalid_value', message: 'invalid json version: v2' }
		});
	} finally {
		console.log = log;
		await rm(dir, { recursive: true, force: true });
	}
});
