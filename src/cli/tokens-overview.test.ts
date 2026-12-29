import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SystemClock } from '../system-clock';
import { run } from './run';

test('overview reports the month in one call and matches balance, summary and invoice', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-tokens-overview-'));
	const file = join(dir, 'ledger.sqlite');
	const lines: string[] = [];
	const log = console.log;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	try {
		const today = new SystemClock().today();
		const month = today.slice(0, 7);
		expect(await openAccount(file, 'checking', 'Cash', '8000')).toBe(0);
		const cashId = lines.at(-1) ?? '';
		expect(await openAccount(file, 'savings', 'Nest', '2000', ['--category', 'goal'])).toBe(0);
		expect(
			await run([
				'--file',
				file,
				'card',
				'open',
				'--name',
				'Itau',
				'--limit',
				'10000',
				'--closes',
				'20',
				'--due',
				'2',
				'--color',
				'blue'
			])
		).toBe(0);
		const cardId = lines.at(-1) ?? '';
		expect(
			await run([
				'--file',
				file,
				'card',
				'purchase',
				'--card',
				cardId,
				'--amount',
				'9500',
				'--date',
				today,
				'--description',
				'Market',
				'--category',
				'mercado'
			])
		).toBe(0);
		expect(
			await run([
				'--file',
				file,
				'recurring',
				'add',
				'--type',
				'expense',
				'--name',
				'Rent',
				'--amount',
				'9000',
				'--day',
				String(Number(today.slice(-2))),
				'--start',
				'2020-01-01',
				'--account',
				cashId,
				'--category',
				'moradia'
			])
		).toBe(0);
		expect(
			await run([
				'--file',
				file,
				'recurring',
				'add',
				'--type',
				'expense',
				'--name',
				'Apple',
				'--amount',
				'1990',
				'--day',
				'14',
				'--start',
				'2020-01-01',
				'--account',
				cashId,
				'--category',
				'assinaturas'
			])
		).toBe(0);

		lines.length = 0;
		expect(await run(['--file', file, 'balance', '--json'])).toBe(0);
		const balance = JSON.parse(lines[0]) as {
			version?: string;
			data: { available: number; savings: number; total: number };
		};
		expect(balance.version).toBeUndefined();
		expect(Object.keys(balance.data)).toEqual(['available', 'savings', 'total']);

		lines.length = 0;
		expect(await run(['--file', file, 'card', 'summary', '--card', cardId, '--json'])).toBe(0);
		const summary = JSON.parse(lines[0]) as {
			data: { used: number; available: number; reference: string };
		};
		const monthReference = shiftMonth(month, -1);
		lines.length = 0;
		expect(
			await run([
				'--file',
				file,
				'card',
				'invoice',
				'--card',
				cardId,
				'--reference',
				monthReference,
				'--json'
			])
		).toBe(0);
		const invoice = JSON.parse(lines[0]) as { data: { balance: number; due: string } };

		lines.length = 0;
		expect(await run(['--file', file, 'overview', '--month', month, '--json'])).toBe(0);
		const overview = JSON.parse(lines[0]) as {
			ok: boolean;
			data: {
				month: string;
				asOf: string;
				currency: string;
				available: number;
				accounts: Array<{ name: string; type: string; balance: number; category: string | null }>;
				cards: Array<{
					name: string;
					limit: number;
					used: number;
					available: number;
					invoice: number;
					due: string;
					closes: number;
				}>;
				recurringPending: Array<{ name: string; amount: number; dueDay: number; category: string }>;
				split: { general: number; debts: number; reserve: number; margin: number };
				alerts: Array<{ code: string; name?: string; message: string }>;
			};
		};
		expect(overview.ok).toBe(true);
		expect(JSON.stringify(overview.data)).not.toContain('"id"');
		expect(overview.data.month).toBe(month);
		expect(overview.data.asOf).toBe(today);
		expect(overview.data.currency).toBe('BRL');
		expect(overview.data.available).toBe(balance.data.available);
		expect(overview.data.accounts).toEqual([
			{ name: 'Cash', type: 'checking', balance: 8000, category: null },
			{ name: 'Nest', type: 'savings', balance: 2000, category: 'goal' }
		]);
		expect(overview.data.cards).toEqual([
			{
				name: 'Itau',
				limit: 10000,
				used: summary.data.used,
				available: summary.data.available,
				invoice: invoice.data.balance,
				due: invoice.data.due,
				closes: 20
			}
		]);
		expect(overview.data.recurringPending).toEqual(
			expect.arrayContaining([
				{ name: 'Apple', amount: 1990, dueDay: 14, category: 'assinaturas' },
				{
					name: 'Rent',
					amount: 9000,
					dueDay: Number(today.slice(-2)),
					category: 'moradia'
				}
			])
		);
		expect(overview.data.split).toEqual({ general: 70, debts: 20, reserve: 10, margin: 10000 });
		expect(overview.data.alerts).toContainEqual({
			code: 'card_usage',
			name: 'Itau',
			message: 'fatura em 95% do limite'
		});
		expect(overview.data.alerts).toContainEqual({
			code: 'projected_negative',
			message: 'saldo projetado negativo em 30 dias'
		});
		const dueIn = dayDistance(today, invoice.data.due);
		if (dueIn >= 0 && dueIn <= 3) {
			expect(overview.data.alerts).toContainEqual({
				code: 'invoice_due',
				name: 'Itau',
				message: `vence ${invoice.data.due}`
			});
		}

		lines.length = 0;
		expect(await run(['--file', file, 'overview', '--month', month])).toBe(0);
		expect(lines[0]).toBe(`month ${month}`);
		expect(lines).toContain(`available ${balance.data.available}`);
		expect(lines.some((line) => line.startsWith('alert card_usage Itau'))).toBe(true);

		lines.length = 0;
		expect(await run(['--file', file, 'overview', '--json'])).toBe(1);
		expect(JSON.parse(lines[0])).toEqual({
			ok: false,
			error: { code: 'missing_flag', message: 'missing --month' }
		});
	} finally {
		console.log = log;
		await rm(dir, { recursive: true, force: true });
	}
});

test('overview card_usage alerts only above 80 percent of the limit', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-overview-card-usage-'));
	const file = join(dir, 'ledger.sqlite');
	const lines: string[] = [];
	const log = console.log;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	try {
		const today = new SystemClock().today();
		const month = today.slice(0, 7);
		expect(
			await run([
				'--file',
				file,
				'card',
				'open',
				'--name',
				'Visa',
				'--limit',
				'100000',
				'--closes',
				'20',
				'--due',
				'10',
				'--color',
				'blue'
			])
		).toBe(0);
		const cardId = lines.at(-1) ?? '';
		expect(
			await run([
				'--file',
				file,
				'card',
				'purchase',
				'--card',
				cardId,
				'--amount',
				'80000',
				'--date',
				today,
				'--description',
				'At eighty',
				'--category',
				'mercado'
			])
		).toBe(0);

		lines.length = 0;
		expect(await run(['--file', file, 'overview', '--month', month, '--json'])).toBe(0);
		const atEighty = JSON.parse(lines[0] ?? '') as {
			data: { alerts: Array<{ code: string; name?: string; message: string }> };
		};
		expect(atEighty.data.alerts.filter((alert) => alert.code === 'card_usage')).toEqual([]);

		expect(
			await run([
				'--file',
				file,
				'card',
				'purchase',
				'--card',
				cardId,
				'--amount',
				'1000',
				'--date',
				today,
				'--description',
				'Above eighty',
				'--category',
				'mercado'
			])
		).toBe(0);

		lines.length = 0;
		expect(await run(['--file', file, 'overview', '--month', month, '--json'])).toBe(0);
		const aboveEighty = JSON.parse(lines[0] ?? '') as {
			data: { alerts: Array<{ code: string; name?: string; message: string }> };
		};
		expect(aboveEighty.data.alerts).toContainEqual({
			code: 'card_usage',
			name: 'Visa',
			message: 'fatura em 81% do limite'
		});
	} finally {
		console.log = log;
		await rm(dir, { recursive: true, force: true });
	}
});

function openAccount(
	file: string,
	type: string,
	name: string,
	balance: string,
	extra: string[] = []
): Promise<number> {
	return run([
		'--file',
		file,
		'account',
		'open',
		'--type',
		type,
		'--name',
		name,
		'--balance',
		balance,
		...extra
	]);
}

function dayDistance(from: string, to: string): number {
	const start = Date.parse(`${from}T00:00:00Z`);
	const end = Date.parse(`${to}T00:00:00Z`);
	return Math.round((end - start) / 86_400_000);
}

function shiftMonth(month: string, months: number): string {
	const [year, number] = month.split('-').map(Number);
	const index = year * 12 + (number - 1) + months;
	const shiftedYear = Math.floor(index / 12);
	const shiftedMonth = index - shiftedYear * 12 + 1;
	return `${shiftedYear}-${String(shiftedMonth).padStart(2, '0')}`;
}
