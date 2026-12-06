import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from './run';

test('division daily reads the general band and makes items opt-in', async () => {
	const fixture = await setup();
	try {
		let lines = await execute(fixture.file, [
			'division',
			'daily',
			'--month',
			'2026-12',
			'--date',
			'2026-12-15',
			'--json=v1'
		]);
		const full = JSON.parse(lines[0] ?? '') as {
			ok: boolean;
			version: string;
			data: Record<string, unknown>;
		};
		expect(full.ok).toBe(true);
		expect(full.version).toBe('v1');
		expect(full.data).toEqual({
			month: '2026-12',
			asOf: '2026-12-15',
			currency: 'BRL',
			cycle: {
				start: '2026-12-04',
				end: '2027-01-04',
				daysRemaining: 21,
				includesToday: true
			},
			income: { amount: 1000000, source: 'actual' },
			general: { percent: 70, ceiling: 700000 },
			committed: 0,
			spent: 250000,
			remaining: 450000,
			dailyLimit: 21428,
			debts: { total: 0, ceiling: 200000, excess: 0 },
			reserve: { contributed: 0, ceiling: 100000, excess: 0 },
			netRemaining: 450000,
			dailyLimitNet: 21428,
			warnings: []
		});
		expect(full.data).not.toHaveProperty('commitments');
		expect(full.data).not.toHaveProperty('expenses');

		lines = await execute(fixture.file, [
			'division',
			'daily',
			'--month',
			'2026-12',
			'--date',
			'2026-12-15',
			'--items'
		]);
		expect(lines).toEqual([
			'month 2026-12',
			'asOf 2026-12-15',
			'cycle 2026-12-04 2027-01-04 21',
			'income 1000000 actual',
			'general 70 700000',
			'committed 0',
			'spent 250000',
			'remaining 450000',
			'daily-limit 21428',
			'commitments',
			'expenses',
			`2026-12-10 transaction 250000 moradia Rent ${fixture.rentPaymentId}`
		]);

		lines = await execute(fixture.file, [
			'division',
			'daily',
			'--month',
			'2026-12',
			'--date',
			'2026-12-15',
			'--items',
			'--json'
		]);
		const withItems = JSON.parse(lines[0] ?? '') as {
			version?: string;
			data: { commitments: unknown[]; expenses: Array<{ id: string; source: string }> };
		};
		expect(withItems.version).toBeUndefined();
		expect(withItems.data.commitments).toEqual([]);
		expect(withItems.data.expenses.map((item) => item.id)).toEqual([fixture.rentPaymentId]);
		expect(withItems.data.expenses.map((item) => item.source)).toEqual(['transaction']);

		lines = await execute(fixture.file, [
			'division',
			'daily',
			'--month',
			'2026-12',
			'--date',
			'2026-12-15',
			'--salary-date',
			'2026-12-01',
			'--json'
		]);
		const withSalaryDate = JSON.parse(lines[0] ?? '') as {
			data: {
				cycle: { start: string; end: string; daysRemaining: number };
				income: { amount: number; source: string };
				spent: number;
				remaining: number;
				dailyLimit: number;
			};
		};
		expect(withSalaryDate.data.cycle).toMatchObject({
			start: '2026-12-01',
			end: '2027-01-04',
			daysRemaining: 21
		});
		expect(withSalaryDate.data.income).toEqual({ amount: 1000000, source: 'actual' });
		expect(withSalaryDate.data.spent).toBe(300000);
		expect(withSalaryDate.data.remaining).toBe(400000);
		expect(withSalaryDate.data.dailyLimit).toBe(19047);
	} finally {
		await fixture.close();
	}
});

test('division daily leaves the SQLite file untouched', async () => {
	const fixture = await setup();
	try {
		const before = await readFile(fixture.file);
		expect(
			await run([
				'--file',
				fixture.file,
				'division',
				'daily',
				'--month',
				'2026-12',
				'--date',
				'2026-12-15',
				'--json'
			])
		).toBe(0);
		const after = await readFile(fixture.file);
		expect(after.equals(before)).toBe(true);
	} finally {
		await fixture.close();
	}
});

test('division daily rejects invalid flags', async () => {
	const fixture = await setup();
	try {
		expect(await errorOf(fixture.file, ['--days', '0'])).toEqual({
			code: 'invalid_value',
			message: 'invalid days: 0'
		});
		expect(
			await errorOf(fixture.file, ['--until', '2026-12-10', '--days', '2'])
		).toEqual({ code: 'invalid_value', message: 'use either --days or --until' });
		expect(await errorOf(fixture.file, ['--categories', 'divida'])).toEqual({
			code: 'invalid_value',
			message: 'invalid category: divida'
		});
		expect(
			await errorOf(fixture.file, ['--month', '2026-12', '--date', '2026-11-30'])
		).toEqual({ code: 'invalid_value', message: 'invalid value: --date outside --month' });
		expect(await errorOf(fixture.file, ['--salary-date', '2026-02-30'])).toEqual({
			code: 'invalid_value',
			message: 'invalid date: 2026-02-30'
		});
		expect(await errorOf(fixture.file, ['--sources', 'transactions,extra'])).toEqual({
			code: 'invalid_value',
			message: 'invalid source: extra'
		});
	} finally {
		await fixture.close();
	}
});

interface Fixture {
	file: string;
	marketId: string;
	rentPaymentId: string;
	close: () => Promise<void>;
}

async function setup(): Promise<Fixture> {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-daily-'));
	const file = join(dir, 'ledger.sqlite');
	const lines: string[] = [];
	const log = console.log;
	const error = console.error;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	console.error = (...args: unknown[]) => {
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
				'0'
			])
		).toBe(0);
		const accountId = lines.at(-1) ?? '';
		expect(
			await run([
				'--file',
				file,
				'post',
				'--type',
				'income',
				'--amount',
				'1000000',
				'--date',
				'2026-12-04',
				'--description',
				'Salary',
				'--account',
				accountId,
				'--category',
				'salario'
			])
		).toBe(0);
		expect(
			await run([
				'--file',
				file,
				'recurring',
				'add',
				'--type',
				'income',
				'--name',
				'Salary',
				'--amount',
				'1000000',
				'--day',
				'5',
				'--start',
				'2020-01-01',
				'--account',
				accountId,
				'--category',
				'salario'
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
				'200000',
				'--day',
				'10',
				'--start',
				'2020-01-01',
				'--account',
				accountId,
				'--category',
				'moradia'
			])
		).toBe(0);
		const rentId = lines.at(-1) ?? '';
		expect(
			await run([
				'--file',
				file,
				'post',
				'--type',
				'expense',
				'--amount',
				'50000',
				'--date',
				'2026-12-02',
				'--description',
				'Market',
				'--account',
				accountId,
				'--category',
				'mercado'
			])
		).toBe(0);
		const marketId = lines.at(-1) ?? '';
		expect(
			await run([
				'--file',
				file,
				'recurring',
				'pay',
				'--id',
				rentId,
				'--month',
				'2026-12',
				'--amount',
				'250000'
			])
		).toBe(0);
		const rentPaymentId = lines.at(-1) ?? '';
		return {
			file,
			marketId,
			rentPaymentId,
			close: async () => {
				console.log = log;
				console.error = error;
				await rm(dir, { recursive: true, force: true });
			}
		};
	} catch (failure) {
		console.log = log;
		console.error = error;
		await rm(dir, { recursive: true, force: true });
		throw failure;
	}
}

async function execute(file: string, args: string[]): Promise<string[]> {
	const lines: string[] = [];
	const log = console.log;
	console.log = (...values: unknown[]) => {
		lines.push(values.map(String).join(' '));
	};
	try {
		expect(await run(['--file', file, ...args])).toBe(0);
		return lines;
	} finally {
		console.log = log;
	}
}

async function errorOf(
	file: string,
	args: string[]
): Promise<{ code: string; message: string }> {
	const lines: string[] = [];
	const log = console.log;
	console.log = (...values: unknown[]) => {
		lines.push(values.map(String).join(' '));
	};
	try {
		expect(await run(['--file', file, 'division', 'daily', '--json', ...args])).toBe(1);
		const parsed = JSON.parse(lines[0] ?? '') as {
			ok: boolean;
			error: { code: string; message: string };
		};
		expect(parsed.ok).toBe(false);
		return parsed.error;
	} finally {
		console.log = log;
	}
}
