import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { budgetStatus } from '../budget/show';
import { run } from './run';

test('budget show reproduces the RFC table for the salary cycle', async () => {
	const fixture = await setup();
	try {
		let lines = await execute(fixture.file, [
			'budget',
			'show',
			'--month',
			'2026-12',
			'--date',
			'2026-12-20',
			'--json=v1'
		]);
		const full = JSON.parse(lines[0] ?? '') as {
			ok: boolean;
			version?: string;
			data: {
				month: string;
				asOf: string;
				currency: string;
				cycle: { start: string; end: string; daysRemaining: number };
				basis: string;
				ceiling: number;
				spent: number;
				committed: number;
				remaining: number;
				percent: number | null;
				status: string;
				categories: Array<{
					category: string;
					ceiling: number;
					spent: number;
					committed: number;
					remaining: number;
					percent: number | null;
					status: string;
				}>;
				unbudgeted: Array<{ category: string; spent: number }>;
				warnings: string[];
			};
		};
		expect(full.ok).toBe(true);
		expect(full.version).toBe('v1');
		expect(full.data.cycle.start).toBe('2026-12-04');
		expect(full.data.cycle.end).toBe('2027-01-03');
		expect(full.data.cycle.daysRemaining).toBe(15);
		expect(full.data.basis).toBe('cash');
		expect(full.data).toMatchObject({
			month: '2026-12',
			asOf: '2026-12-20',
			currency: 'BRL',
			ceiling: 110000,
			spent: 93000,
			committed: 15000,
			remaining: 2000,
			percent: 85,
			status: 'over'
		});
		expect(full.data.categories).toEqual([
			{
				category: 'alimentacao',
				ceiling: 30000,
				spent: 33000,
				committed: 0,
				remaining: -3000,
				percent: 110,
				status: 'over'
			},
			{
				category: 'mercado',
				ceiling: 60000,
				spent: 42000,
				committed: 15000,
				remaining: 3000,
				percent: 70,
				status: 'ok'
			},
			{
				category: 'transporte',
				ceiling: 20000,
				spent: 18000,
				committed: 0,
				remaining: 2000,
				percent: 90,
				status: 'near'
			}
		]);
		expect(full.data.unbudgeted).toEqual([{ category: 'lazer', spent: 5000 }]);
		expect(full.data.warnings).toEqual(['over_ceiling']);

		lines = await execute(fixture.file, [
			'budget',
			'show',
			'--month',
			'2026-12',
			'--date',
			'2026-12-20'
		]);
		expect(lines).toEqual([
			'month 2026-12',
			'asOf 2026-12-20',
			'cycle 2026-12-04 2027-01-03 15',
			'basis cash',
			'total 110000 93000 15000 2000 85 over',
			'category alimentacao 30000 33000 0 -3000 110 over',
			'category mercado 60000 42000 15000 3000 70 ok',
			'category transporte 20000 18000 0 2000 90 near',
			'unbudgeted lazer 5000',
			'warning over_ceiling'
		]);

		lines = await execute(fixture.file, [
			'budget',
			'show',
			'--month',
			'2026-12',
			'--date',
			'2026-12-20',
			'--items',
			'--json'
		]);
		const withItems = JSON.parse(lines[0] ?? '') as {
			version?: string;
			data: {
				categories: Array<{
					category: string;
					items: Array<{ date: string; kind: string; amount: number; source: string; id: string }>;
				}>;
			};
		};
		expect(withItems.version).toBeUndefined();
		const mercado = withItems.data.categories.find((row) => row.category === 'mercado');
		expect(mercado?.items).toEqual([
			{
				date: '2026-12-10',
				kind: 'spent',
				amount: 42000,
				source: 'transaction',
				id: fixture.marketId
			},
			{
				date: '2026-12-25',
				kind: 'committed',
				amount: 15000,
				source: 'recurring',
				id: fixture.marketRecurringId
			}
		]);
		expect(withItems.data.categories.find((row) => row.category === 'transporte')?.items).toEqual([
			{
				date: '2026-12-15',
				kind: 'spent',
				amount: 18000,
				source: 'transaction',
				id: fixture.busId
			}
		]);

		lines = await execute(fixture.file, [
			'budget',
			'show',
			'--month',
			'2026-12',
			'--date',
			'2026-12-20',
			'--items'
		]);
		expect(lines).toContain(`2026-12-10 spent 42000 transaction ${fixture.marketId}`);
		expect(lines).toContain(`2026-12-25 committed 15000 recurring ${fixture.marketRecurringId}`);

		const before = await readFile(fixture.file);
		await execute(fixture.file, ['budget', 'show', '--month', '2026-12', '--date', '2026-12-20']);
		expect((await readFile(fixture.file)).equals(before)).toBe(true);
	} finally {
		await fixture.close();
	}
});

test('budget show keeps card spending out of the cash basis', async () => {
	const fixture = await setup();
	try {
		const before = await execute(fixture.file, [
			'budget',
			'show',
			'--month',
			'2026-12',
			'--date',
			'2026-12-20',
			'--basis',
			'cash+card',
			'--json'
		]);
		const withCard = JSON.parse(before[0] ?? '') as {
			data: {
				basis: string;
				spent: number;
				categories: Array<{ category: string; spent: number; remaining: number; percent: number }>;
				unbudgeted: Array<{ category: string; spent: number }>;
			};
		};
		expect(withCard.data.basis).toBe('cash+card');
		expect(withCard.data.spent).toBe(103000);
		expect(withCard.data.categories.find((row) => row.category === 'mercado')).toMatchObject({
			spent: 52000,
			remaining: -7000,
			percent: 87
		});
		expect(withCard.data.unbudgeted).toEqual([
			{ category: 'assinaturas', spent: 3000 },
			{ category: 'lazer', spent: 5000 }
		]);

		const after = await execute(fixture.file, [
			'budget',
			'show',
			'--month',
			'2026-12',
			'--date',
			'2026-12-20',
			'--json'
		]);
		const cash = JSON.parse(after[0] ?? '') as { data: { spent: number } };
		expect(cash.data.spent).toBe(93000);
	} finally {
		await fixture.close();
	}
});

test('budget show warns without ceilings and above the band', async () => {
	const fixture = await setup();
	try {
		await remove(fixture.file, 'alimentacao');
		await remove(fixture.file, 'mercado');
		await remove(fixture.file, 'transporte');
		const removed = await execute(fixture.file, [
			'budget',
			'show',
			'--month',
			'2026-12',
			'--date',
			'2026-12-20',
			'--json'
		]);
		const noBudget = JSON.parse(removed[0] ?? '') as {
			data: {
				ceiling: number;
				percent: number | null;
				status: string;
				categories: unknown[];
				unbudgeted: Array<{ category: string; spent: number }>;
				warnings: string[];
			};
		};
		expect(noBudget.data.ceiling).toBe(0);
		expect(noBudget.data.percent).toBeNull();
		expect(noBudget.data.status).toBe('ok');
		expect(noBudget.data.categories).toEqual([]);
		expect(noBudget.data.unbudgeted).toEqual([
			{ category: 'alimentacao', spent: 33000 },
			{ category: 'lazer', spent: 5000 },
			{ category: 'mercado', spent: 42000 },
			{ category: 'transporte', spent: 18000 }
		]);
		expect(noBudget.data.warnings).toEqual(['no_budget']);

		await id(fixture.file, ['budget', 'set', '--category', 'mercado', '--amount', '900000']);
		const above = await execute(fixture.file, [
			'budget',
			'show',
			'--month',
			'2026-12',
			'--date',
			'2026-12-20',
			'--json'
		]);
		const exceeded = JSON.parse(above[0] ?? '') as { data: { warnings: string[]; status: string } };
		expect(exceeded.data.warnings).toEqual(['budgets_exceed_band']);
		expect(exceeded.data.status).toBe('ok');
	} finally {
		await fixture.close();
	}
});

test('budget show zeroes the cycle before the salary and flags the near total', () => {
	const settings = { currency: 'BRL', general: 70, debts: 20, reserve: 10, safetyMargin: 10000 };
	const cycleInput = {
		month: '2026-12',
		asOf: '2026-12-01',
		settings,
		budgets: [
			{ category: 'mercado', amount: 60000, updatedAt: '2026-12-01T00:00:00.000Z' }
		],
		recurrings: [],
		forecasts: [],
		transactions: [
			{
				id: 'salary',
				date: '2026-12-04',
				description: 'Salary',
				type: 'income' as const,
				amount: 1000000,
				category: 'salario',
				accountId: 'cash',
				createdAt: '2026-12-04T00:00:00.000Z'
			},
			{
				id: 'market',
				date: '2026-12-10',
				description: 'Market',
				type: 'expense' as const,
				amount: 55000,
				category: 'mercado',
				accountId: 'cash',
				createdAt: '2026-12-10T00:00:00.000Z'
			}
		],
		cards: [],
		accounts: []
	};
	const before = budgetStatus(cycleInput);
	expect(before.cycle.start).toBe('2026-12-04');
	expect(before.warnings).toEqual(['cycle_not_started']);
	expect(before.categories[0]).toMatchObject({ spent: 0, committed: 0, remaining: 60000 });

	const after = budgetStatus({ ...cycleInput, asOf: '2026-12-31' });
	expect(after.categories[0]).toMatchObject({
		spent: 55000,
		remaining: 5000,
		percent: 92,
		status: 'near'
	});
	expect(after.status).toBe('near');
	expect(after.warnings).toEqual(['near_ceiling']);
});

async function setup() {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-budget-show-'));
	const file = join(dir, 'ledger.sqlite');
	const log = console.log;
	console.log = () => {};
	try {
		const cashId = await id(file, [
			'account',
			'open',
			'--type',
			'checking',
			'--name',
			'Cash',
			'--balance',
			'8000'
		]);
		await id(file, [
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
		]);
		await id(file, [
			'post',
			'--type',
			'income',
			'--amount',
			'1000000',
			'--date',
			'2027-01-04',
			'--description',
			'Salary',
			'--account',
			cashId,
			'--category',
			'salario'
		]);
		const marketId = await id(file, [
			'post',
			'--type',
			'expense',
			'--amount',
			'42000',
			'--date',
			'2026-12-10',
			'--description',
			'Market',
			'--account',
			cashId,
			'--category',
			'mercado'
		]);
		await id(file, [
			'post',
			'--type',
			'expense',
			'--amount',
			'33000',
			'--date',
			'2026-12-12',
			'--description',
			'Lunch',
			'--account',
			cashId,
			'--category',
			'alimentacao'
		]);
		const busId = await id(file, [
			'post',
			'--type',
			'expense',
			'--amount',
			'18000',
			'--date',
			'2026-12-15',
			'--description',
			'Bus',
			'--account',
			cashId,
			'--category',
			'transporte'
		]);
		await id(file, [
			'post',
			'--type',
			'expense',
			'--amount',
			'5000',
			'--date',
			'2026-12-16',
			'--description',
			'Cinema',
			'--account',
			cashId,
			'--category',
			'lazer'
		]);
		const marketRecurringId = await id(file, [
			'recurring',
			'add',
			'--type',
			'expense',
			'--name',
			'Groceries',
			'--amount',
			'15000',
			'--day',
			'25',
			'--start',
			'2020-01-01',
			'--account',
			cashId,
			'--category',
			'mercado'
		]);
		const cardId = await id(file, [
			'card',
			'open',
			'--name',
			'Visa',
			'--limit',
			'500000',
			'--closes',
			'20',
			'--due',
			'28',
			'--color',
			'blue'
		]);
		await id(file, [
			'card',
			'purchase',
			'--card',
			cardId,
			'--amount',
			'10000',
			'--date',
			'2026-12-18',
			'--description',
			'Market',
			'--category',
			'mercado'
		]);
		await id(file, [
			'card',
			'purchase',
			'--card',
			cardId,
			'--amount',
			'3000',
			'--date',
			'2026-12-19',
			'--description',
			'Apple',
			'--category',
			'assinaturas'
		]);
		await id(file, [
			'card',
			'pay',
			'--card',
			cardId,
			'--account',
			cashId,
			'--amount',
			'13000',
			'--reference',
			'2026-12',
			'--date',
			'2026-12-20'
		]);
		await id(file, ['budget', 'set', '--category', 'mercado', '--amount', '60000']);
		await id(file, ['budget', 'set', '--category', 'alimentacao', '--amount', '30000']);
		await id(file, ['budget', 'set', '--category', 'transporte', '--amount', '20000']);
		return {
			file,
			marketId,
			busId,
			marketRecurringId,
			close: async () => {
				console.log = log;
				await rm(dir, { recursive: true, force: true });
			}
		};
	} catch (error) {
		console.log = log;
		await rm(dir, { recursive: true, force: true });
		throw error;
	}
}

async function id(file: string, args: string[]): Promise<string> {
	const lines = await execute(file, args);
	return lines.at(-1) ?? '';
}

async function execute(file: string, args: string[]): Promise<string[]> {
	const lines: string[] = [];
	const log = console.log;
	console.log = (...parts: unknown[]) => {
		lines.push(parts.map(String).join(' '));
	};
	try {
		const code = await run(['--file', file, ...args]);
		if (code !== 0) throw new Error(`command failed: ${args.join(' ')}`);
		return lines;
	} finally {
		console.log = log;
	}
}

function remove(file: string, category: string): Promise<string[]> {
	return execute(file, ['budget', 'remove', '--category', category]);
}
