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
			basis: 'cash+card',
			committed: 0,
			spent: 250000,
			spentCash: 250000,
			spentCard: 0,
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
			`2026-12-10 transaction 250000 moradia Rent ${fixture.rentPaymentId}`,
			'debts'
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

test('--net adds the debt and reserve lines without touching the summary', async () => {
	const fixture = await setupDebts();
	try {
		const plain = await execute(fixture.file, [
			'division',
			'daily',
			'--month',
			'2026-12',
			'--date',
			'2026-12-05'
		]);
		expect(plain).toEqual([
			'month 2026-12',
			'asOf 2026-12-05',
			'cycle 2026-12-04 2026-12-31 27',
			'income 1000000 actual',
			'general 70 700000',
			'committed 250000',
			'spent 175000',
			'remaining 275000',
			'daily-limit 10185',
			'warning no_next_income'
		]);

		const net = await execute(fixture.file, [
			'division',
			'daily',
			'--month',
			'2026-12',
			'--date',
			'2026-12-05',
			'--net'
		]);
		expect(net).toEqual([
			'month 2026-12',
			'asOf 2026-12-05',
			'cycle 2026-12-04 2026-12-31 27',
			'income 1000000 actual',
			'general 70 700000',
			'committed 250000',
			'spent 175000',
			'remaining 275000',
			'daily-limit 10185',
			'debts 320000 200000 120000',
			'reserve 113000 100000 13000',
			'net-remaining 142000',
			'daily-limit-net 5259',
			'warning no_next_income',
			'warning debt_excess',
			'warning reserve_excess'
		]);

		const items = await execute(fixture.file, [
			'division',
			'daily',
			'--month',
			'2026-12',
			'--date',
			'2026-12-05',
			'--items',
			'--json'
		]);
		const parsed = JSON.parse(items[0] ?? '') as {
			version?: string;
			data: { debtLines: Array<{ id: string; date: string; amount: number }>; debts: { total: number } };
		};
		expect(parsed.version).toBeUndefined();
		expect(parsed.data.debtLines.map((line) => line.id)).toEqual([
			`rec:${fixture.loanId}`,
			`rec:${fixture.cardBillId}`
		]);
		expect(parsed.data.debtLines.reduce((total, line) => total + line.amount, 0)).toBe(
			parsed.data.debts.total
		);
		expect(parsed.data.debtLines.map((line) => line.date)).toEqual(['2026-12-15', '2026-12-25']);

		const combined = await execute(fixture.file, [
			'division',
			'daily',
			'--month',
			'2026-12',
			'--date',
			'2026-12-05',
			'--items',
			'--net'
		]);
		expect(combined).toContain('daily-limit-net 5259');
		expect(combined).toContain('debts');
		expect(combined.at(-1)).toBe(
			`2026-12-25 payable 120000 CardBill rec:${fixture.cardBillId}`
		);
		expect(combined.at(-2)).toBe(
			`2026-12-15 payable 200000 Loan rec:${fixture.loanId}`
		);
	} finally {
		await fixture.close();
	}
});

test('--budgets adds the category block and leaves the JSON alone without it', async () => {
	const fixture = await setup();
	try {
		await execute(fixture.file, ['budget', 'set', '--category', 'mercado', '--amount', '60000']);
		await execute(fixture.file, ['budget', 'set', '--category', 'moradia', '--amount', '100000']);

		const plain = await execute(fixture.file, [
			'division',
			'daily',
			'--month',
			'2026-12',
			'--date',
			'2026-12-15',
			'--json'
		]);
		expect(JSON.parse(plain[0] ?? '')).not.toHaveProperty('data.budgets');

		const plainText = await execute(fixture.file, [
			'division',
			'daily',
			'--month',
			'2026-12',
			'--date',
			'2026-12-15'
		]);
		const netText = await execute(fixture.file, [
			'division',
			'daily',
			'--month',
			'2026-12',
			'--date',
			'2026-12-15',
			'--budgets'
		]);
		expect(netText).toEqual([
			...plainText,
			'budgets 250000 160000 over',
			'budgets-basis cash',
			'budget mercado 0 60000 0 ok',
			'budget moradia 250000 100000 250 over'
		]);

		const withBudgets = await execute(fixture.file, [
			'division',
			'daily',
			'--month',
			'2026-12',
			'--date',
			'2026-12-15',
			'--budgets',
			'--json'
		]);
		const parsed = JSON.parse(withBudgets[0] ?? '') as {
			data: {
				spent: number;
				budgetsBasis: string;
				budgets: Array<{
					category: string;
					ceiling: number;
					spent: number;
					committed: number;
					remaining: number;
					percent: number;
					status: string;
				}>;
			};
		};
		expect(parsed.data.spent).toBe(250000);
		expect(parsed.data.budgetsBasis).toBe('cash');
		expect(parsed.data.budgets).toEqual([
			{
				category: 'mercado',
				ceiling: 60000,
				spent: 0,
				committed: 0,
				remaining: 60000,
				percent: 0,
				status: 'ok'
			},
			{
				category: 'moradia',
				ceiling: 100000,
				spent: 250000,
				committed: 0,
				remaining: -150000,
				percent: 250,
				status: 'over'
			}
		]);

		const withItems = await execute(fixture.file, [
			'division',
			'daily',
			'--month',
			'2026-12',
			'--date',
			'2026-12-15',
			'--budgets',
			'--items',
			'--json'
		]);
		const items = JSON.parse(withItems[0] ?? '') as {
			data: { budgets: unknown[]; commitments: unknown[]; expenses: unknown[] };
		};
		expect(items.data.budgets).toHaveLength(2);
		expect(items.data.expenses).toHaveLength(1);
		expect(items.data.commitments).toEqual([]);
	} finally {
		await fixture.close();
	}
});

test('an invoice payment is a debt line and keeps debts.total stable', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-invoice-debt-'));
	const file = join(dir, 'ledger.sqlite');
	try {
		const account = (await execute(file, [
			'account',
			'open',
			'--type',
			'checking',
			'--name',
			'Cash',
			'--balance',
			'0'
		])).at(-1) ?? '';
		await execute(file, [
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
			account,
			'--category',
			'salario'
		]);
		const card = (await execute(file, [
			'card',
			'open',
			'--name',
			'Visa',
			'--limit',
			'500000',
			'--closes',
			'20',
			'--due',
			'25',
			'--color',
			'blue'
		])).at(-1) ?? '';
		await execute(file, [
			'card',
			'purchase',
			'--card',
			card,
			'--amount',
			'300000',
			'--date',
			'2026-12-10',
			'--description',
			'Market',
			'--category',
			'mercado'
		]);
		const payment = (await execute(file, [
			'card',
			'pay',
			'--card',
			card,
			'--account',
			account,
			'--amount',
			'120000',
			'--reference',
			'2026-12',
			'--date',
			'2026-12-15'
		])).at(-1)?.split(' ')[0] ?? '';

		const lines = await execute(file, [
			'division',
			'daily',
			'--month',
			'2026-12',
			'--date',
			'2026-12-16',
			'--items',
			'--json'
		]);
		const parsed = JSON.parse(lines[0] ?? '') as {
			data: {
				debts: { total: number };
				debtLines: Array<{ id: string; kind: string; date: string; amount: number }>;
			};
		};

		expect(parsed.data.debts.total).toBe(300000);
		expect(parsed.data.debtLines.find((line) => line.id === payment)).toMatchObject({
			kind: 'paid',
			date: '2026-12-15',
			amount: 120000
		});
		expect(parsed.data.debtLines.reduce((sum, line) => sum + line.amount, 0)).toBe(
			parsed.data.debts.total
		);

		const repeated = await execute(file, [
			'division',
			'daily',
			'--month',
			'2026-12',
			'--date',
			'2026-12-16',
			'--items',
			'--json'
		]);
		const again = JSON.parse(repeated[0] ?? '') as { data: { debts: { total: number } } };
		expect(again.data.debts.total).toBe(parsed.data.debts.total);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('--basis cash+card counts the card in the band and in the budgets', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-basis-'));
	const file = join(dir, 'ledger.sqlite');
	const log = console.log;
	const lines: string[] = [];
	console.log = (...values: unknown[]) => {
		lines.push(values.map(String).join(' '));
	};
	const cli = (args: string[]) => run(['--file', file, ...args]);
	try {
		expect(
			await cli(['account', 'open', '--type', 'checking', '--name', 'Cash', '--balance', '0'])
		).toBe(0);
		const accountId = lines.at(-1) ?? '';
		expect(
			await cli([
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
			await cli([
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
			await cli([
				'card',
				'open',
				'--name',
				'Visa',
				'--limit',
				'500000',
				'--closes',
				'20',
				'--due',
				'25',
				'--color',
				'blue'
			])
		).toBe(0);
		const cardId = lines.at(-1) ?? '';
		expect(
			await cli([
				'card',
				'purchase',
				'--card',
				cardId,
				'--amount',
				'16671',
				'--date',
				'2026-12-03',
				'--description',
				'Pharmacy',
				'--category',
				'farmacia'
			])
		).toBe(0);
		expect(
			await cli([
				'card',
				'purchase',
				'--card',
				cardId,
				'--amount',
				'3459',
				'--date',
				'2026-12-03',
				'--description',
				'Uber',
				'--category',
				'transporte'
			])
		).toBe(0);
		expect(
			await cli(['budget', 'set', '--category', 'farmacia', '--amount', '30000'])
		).toBe(0);
		expect(
			await cli(['budget', 'set', '--category', 'transporte', '--amount', '33967'])
		).toBe(0);

		const cashText = await execute(file, [
			'division',
			'daily',
			'--month',
			'2026-12',
			'--date',
			'2026-12-05'
		]);
		const cardText = await execute(file, [
			'division',
			'daily',
			'--month',
			'2026-12',
			'--date',
			'2026-12-05',
			'--budgets',
			'--basis',
			'cash+card'
		]);
		const lineValue = (lines: string[], prefix: string): number =>
			Number((lines.find((line) => line.startsWith(prefix)) ?? '').split(' ')[1]);
		expect(cardText[3]).toBe('basis cash+card');
		expect(cardText.slice(0, 3)).toEqual(cashText.slice(0, 3));
		expect(cardText.slice(4, 6)).toEqual(cashText.slice(3, 5));
		expect(lineValue(cardText, 'spent ')).toBe(lineValue(cashText, 'spent '));
		expect(lineValue(cardText, 'remaining ')).toBe(lineValue(cashText, 'remaining '));
		expect(cardText.slice(-4)).toEqual([
			'budgets 20130 63967 ok',
			'budgets-basis cash+card',
			'budget farmacia 16671 30000 56 ok',
			'budget transporte 3459 33967 10 ok'
		]);

		const plain = JSON.parse(
			(await execute(file, ['division', 'daily', '--month', '2026-12', '--date', '2026-12-05', '--json']))[0] ??
				''
		) as {
			data: {
				dailyLimit: number;
				dailyLimitNet: number;
				remaining: number;
				spent: number;
				spentCash: number;
				spentCard: number;
				basis: string;
			};
		};
		const card = JSON.parse(
			(
				await execute(file, [
					'division',
					'daily',
					'--month',
					'2026-12',
					'--date',
					'2026-12-05',
					'--budgets',
					'--basis',
					'cash+card',
					'--json'
				])
			)[0] ?? ''
		) as {
			data: {
				dailyLimit: number;
				dailyLimitNet: number;
				remaining: number;
				spent: number;
				budgetsBasis: string;
				budgets: Array<{ category: string; spent: number }>;
				spentCash: number;
				spentCard: number;
				basis: string;
			};
		};
		expect(plain.data.basis).toBe('cash+card');
		expect(plain.data.spentCash).toBe(0);
		expect(plain.data.spentCard).toBe(20130);
		expect(card.data.basis).toBe('cash+card');
		expect(card.data.spentCash).toBe(0);
		expect(card.data.spentCard).toBe(20130);
		expect(card.data.budgetsBasis).toBe('cash+card');
		expect(card.data.spent).toBe(plain.data.spent);
		expect(card.data.remaining).toBe(plain.data.remaining);
		expect(card.data.dailyLimit).toBe(plain.data.dailyLimit);
		expect(card.data.dailyLimitNet).toBe(plain.data.dailyLimitNet);
		expect(card.data.budgets.map((row) => [row.category, row.spent])).toEqual([
			['farmacia', 16671],
			['transporte', 3459]
		]);

		const cash = JSON.parse(
			(
				await execute(file, [
					'division',
					'daily',
					'--month',
					'2026-12',
					'--date',
					'2026-12-05',
					'--budgets',
					'--json'
				])
			)[0] ?? ''
		) as { data: { budgetsBasis: string; budgets: Array<{ category: string; spent: number }> } };
		expect(cash.data.budgetsBasis).toBe('cash');
		expect(cash.data.budgets.map((row) => [row.category, row.spent])).toEqual([
			['farmacia', 0],
			['transporte', 0]
		]);
	} finally {
		console.log = log;
		await rm(dir, { recursive: true, force: true });
	}
});

test('division daily accepts --basis without --budgets and rejects an invalid basis', async () => {
	const fixture = await setup();
	try {
		const lines = await execute(fixture.file, [
			'division',
			'daily',
			'--month',
			'2026-12',
			'--date',
			'2026-12-15',
			'--basis',
			'cash'
		]);
		expect(lines).toContain('basis cash');
		expect(
			await errorOf(fixture.file, [
				'--month',
				'2026-12',
				'--date',
				'2026-12-15',
				'--basis',
				'cartao'
			])
		).toEqual({ code: 'invalid_value', message: 'invalid basis: cartao' });
	} finally {
		await fixture.close();
	}
});

test('daysRemaining clamps at the start and the end of the cycle', async () => {
	const fixture = await setup();
	try {
		const before = JSON.parse(
			(await execute(fixture.file, [
				'division',
				'daily',
				'--month',
				'2026-12',
				'--date',
				'2026-12-01',
				'--json'
			]))[0] ?? ''
		) as {
			data: {
				cycle: { start: string; end: string; daysRemaining: number };
				dailyLimit: number;
				warnings: string[];
			};
		};
		const firstDay = JSON.parse(
			(await execute(fixture.file, [
				'division',
				'daily',
				'--month',
				'2026-12',
				'--date',
				'2026-12-04',
				'--json'
			]))[0] ?? ''
		) as { data: { cycle: { daysRemaining: number }; dailyLimit: number } };

		expect(before.data.cycle).toMatchObject({
			start: '2026-12-04',
			end: '2027-01-04',
			daysRemaining: 32
		});
		expect(firstDay.data.cycle.daysRemaining).toBe(32);
		expect(before.data.dailyLimit).toBe(firstDay.data.dailyLimit);
		expect(before.data.warnings).toContain('cycle_not_started');

		const lastDay = JSON.parse(
			(await execute(fixture.file, [
				'division',
				'daily',
				'--month',
				'2026-12',
				'--date',
				'2026-12-20',
				'--until',
				'2026-12-20',
				'--json'
			]))[0] ?? ''
		) as { data: { cycle: { daysRemaining: number } } };
		expect(lastDay.data.cycle.daysRemaining).toBe(1);

		const after = JSON.parse(
			(await execute(fixture.file, [
				'division',
				'daily',
				'--month',
				'2026-12',
				'--date',
				'2026-12-25',
				'--until',
				'2026-12-20',
				'--json'
			]))[0] ?? ''
		) as {
			data: { cycle: { daysRemaining: number }; dailyLimit: number; dailyLimitNet: number; warnings: string[] };
		};
		expect(after.data.cycle.daysRemaining).toBe(0);
		expect(after.data.dailyLimit).toBe(0);
		expect(after.data.dailyLimitNet).toBe(0);
		expect(after.data.warnings).toContain('cycle_ended');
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
	loanId?: string;
	cardBillId?: string;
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

async function setupDebts(): Promise<Fixture> {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-net-'));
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
	const cli = (args: string[]) => run(['--file', file, ...args]);
	try {
		expect(
			await cli(['account', 'open', '--type', 'checking', '--name', 'Cash', '--balance', '0'])
		).toBe(0);
		const cashId = lines.at(-1) ?? '';
		expect(
			await cli([
				'account',
				'open',
				'--type',
				'savings',
				'--name',
				'Safe',
				'--balance',
				'0',
				'--category',
				'reserve'
			])
		).toBe(0);
		const reserveId = lines.at(-1) ?? '';
		expect(
			await cli([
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
				cashId,
				'--category',
				'salario'
			])
		).toBe(0);
		expect(
			await cli([
				'post',
				'--type',
				'expense',
				'--amount',
				'175000',
				'--date',
				'2026-12-05',
				'--description',
				'Market',
				'--account',
				cashId,
				'--category',
				'mercado'
			])
		).toBe(0);
		expect(
			await cli([
				'recurring',
				'add',
				'--type',
				'expense',
				'--name',
				'Loan',
				'--amount',
				'200000',
				'--day',
				'15',
				'--start',
				'2020-01-01',
				'--account',
				cashId,
				'--category',
				'divida'
			])
		).toBe(0);
		const loanId = lines.at(-1) ?? '';
		expect(
			await cli([
				'recurring',
				'add',
				'--type',
				'expense',
				'--name',
				'CardBill',
				'--amount',
				'120000',
				'--day',
				'25',
				'--start',
				'2020-01-01',
				'--account',
				cashId,
				'--category',
				'divida'
			])
		).toBe(0);
		const cardBillId = lines.at(-1) ?? '';
		expect(
			await cli([
				'recurring',
				'add',
				'--type',
				'expense',
				'--name',
				'Rent',
				'--amount',
				'250000',
				'--day',
				'20',
				'--start',
				'2020-01-01',
				'--account',
				cashId,
				'--category',
				'moradia'
			])
		).toBe(0);
		expect(
			await cli([
				'post',
				'--type',
				'transfer',
				'--amount',
				'113000',
				'--date',
				'2026-12-04',
				'--description',
				'Reserve',
				'--account',
				cashId,
				'--to',
				reserveId
			])
		).toBe(0);
		return {
			file,
			marketId: '',
			rentPaymentId: '',
			loanId,
			cardBillId,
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
