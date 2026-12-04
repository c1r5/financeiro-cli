import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from './run';

test('list keeps the full record and cuts it when compact, fields, limit or dates are set', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-tokens-list-'));
	const file = join(dir, 'ledger.sqlite');
	const lines: string[] = [];
	const log = console.log;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	try {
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
		const accountId = lines.at(-1) ?? '';
		expect(
			await run([
				'--file',
				file,
				'post',
				'--type',
				'expense',
				'--amount',
				'100',
				'--date',
				'2026-12-02',
				'--description',
				'Snack bar',
				'--account',
				accountId,
				'--category',
				'alimentacao'
			])
		).toBe(0);
		expect(
			await run([
				'--file',
				file,
				'post',
				'--type',
				'expense',
				'--amount',
				'250',
				'--date',
				'2026-12-20',
				'--description',
				'Market',
				'--account',
				accountId,
				'--category',
				'mercado'
			])
		).toBe(0);

		lines.length = 0;
		expect(await run(['--file', file, 'list', '--json'])).toBe(0);
		const full = JSON.parse(lines[0]) as {
			ok: boolean;
			version?: string;
			data: { transactions: Array<Record<string, unknown>> };
		};
		expect(full.ok).toBe(true);
		expect(full.version).toBeUndefined();
		expect(full.data.transactions).toHaveLength(3);
		expect(Object.keys(full.data.transactions[0] ?? {})).toEqual([
			'id',
			'date',
			'description',
			'type',
			'amount',
			'category',
			'accountId',
			'destinationAccountId',
			'cardId',
			'invoiceReference',
			'installment',
			'installmentGroupId',
			'createdAt'
		]);

		lines.length = 0;
		expect(await run(['--file', file, 'list'])).toBe(0);
		const incomeLine = lines.find((line) => line.includes(' income '));
		expect(incomeLine).toBeDefined();
		expect(incomeLine?.split(' ')[0]).toMatch(/^[0-9a-f-]{36}$/);

		lines.length = 0;
		expect(
			await run([
				'--file',
				file,
				'list',
				'--json',
				'--compact',
				'--type',
				'expense',
				'--since',
				'2026-12-02',
				'--until',
				'2026-12-20'
			])
		).toBe(0);
		const compact = JSON.parse(lines[0]) as {
			data: { transactions: Array<Record<string, unknown>> };
		};
		expect(compact.data.transactions).toEqual([
			{
				date: '2026-12-02',
				type: 'expense',
				amount: 100,
				description: 'Snack bar',
				category: 'alimentacao'
			},
			{
				date: '2026-12-20',
				type: 'expense',
				amount: 250,
				description: 'Market',
				category: 'mercado'
			}
		]);

		lines.length = 0;
		expect(
			await run([
				'--file',
				file,
				'list',
				'--json',
				'--fields',
				'date,amount',
				'--since',
				'2026-12-02',
				'--limit',
				'1'
			])
		).toBe(0);
		expect(JSON.parse(lines[0])).toEqual({
			ok: true,
			data: { transactions: [{ date: '2026-12-02', amount: 100 }] }
		});

		lines.length = 0;
		expect(await run(['--file', file, 'list', '--compact', '--since', '2026-12-02', '--limit', '1'])).toBe(
			0
		);
		expect(lines).toEqual(['2026-12-02 expense 100 Snack bar alimentacao']);

		lines.length = 0;
		expect(await run(['--file', file, 'list', '--json', '--compact', '--fields', 'date'])).toBe(1);
		expect(JSON.parse(lines[0])).toEqual({
			ok: false,
			error: { code: 'invalid_value', message: 'use either --compact or --fields' }
		});
	} finally {
		console.log = log;
		await rm(dir, { recursive: true, force: true });
	}
});
