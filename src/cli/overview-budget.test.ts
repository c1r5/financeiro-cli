import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from './run';

test('overview adds the budget block only when the flag is present', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-overview-budget-'));
	const file = join(dir, 'ledger.sqlite');
	const lines: string[] = [];
	const log = console.log;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	try {
		const cashId = await id(file, [
			'account',
			'open',
			'--type',
			'checking',
			'--name',
			'Cash',
			'--balance',
			'0'
		]);
		const marketId = await id(file, [
			'post',
			'--type',
			'expense',
			'--amount',
			'45000',
			'--date',
			'2026-12-10',
			'--description',
			'Market',
			'--account',
			cashId,
			'--category',
			'mercado'
		]);

		const plain = await execute(file, ['overview', '--month', '2026-12', '--json']);
		const withoutFlag = JSON.parse(plain[0] ?? '') as { data: Record<string, unknown> };
		expect(withoutFlag.data).not.toHaveProperty('budgets');
		expect(Object.keys(withoutFlag.data)).toEqual([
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

		const withFlag = await execute(file, [
			'overview',
			'--month',
			'2026-12',
			'--with-budgets',
			'--json'
		]);
		const listed = JSON.parse(withFlag[0] ?? '') as { data: { budgets: unknown[] } };
		expect(listed.data.budgets).toEqual([]);

		await id(file, ['budget', 'set', '--category', 'mercado', '--amount', '60000']);
		const filled = await execute(file, [
			'overview',
			'--month',
			'2026-12',
			'--with-budgets',
			'--json'
		]);
		const budgets = JSON.parse(filled[0] ?? '') as {
			data: {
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
		expect(budgets.data.budgetsBasis).toBe('cash');
		expect(budgets.data.budgets).toHaveLength(1);
		const [mercado] = budgets.data.budgets;
		expect(mercado).toMatchObject({ category: 'mercado', ceiling: 60000, remaining: 15000, status: 'ok' });
		expect(mercado?.spent).toBe(mercado?.committed === 0 ? 45000 : 0);
		expect((mercado?.spent ?? 0) + (mercado?.committed ?? 0)).toBe(45000);
		expect(mercado?.percent).toBe(mercado?.spent === 45000 ? 75 : 0);

		const plainText = await execute(file, ['overview', '--month', '2026-12']);
		expect(plainText.some((line) => line.startsWith('budgets '))).toBe(false);

		const text = await execute(file, ['overview', '--month', '2026-12', '--with-budgets']);
		const split = text.findIndex((line) => line.startsWith('split '));
		expect(split).toBeGreaterThan(-1);
		expect(text.slice(split + 1, split + 4)).toEqual([
			`budgets ${mercado?.spent} ${mercado?.ceiling} ${mercado?.status}`,
			'budgets-basis cash',
			`budget mercado ${mercado?.spent} ${mercado?.ceiling} ${mercado?.percent} ${mercado?.status}`
		]);
		expect(marketId).not.toBe('');
	} finally {
		console.log = log;
		await rm(dir, { recursive: true, force: true });
	}
});

test('overview --with-budgets --basis cash+card changes only the budget block', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-overview-basis-'));
	const file = join(dir, 'ledger.sqlite');
	const lines: string[] = [];
	const log = console.log;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	try {
		await id(file, [
			'account',
			'open',
			'--type',
			'checking',
			'--name',
			'Cash',
			'--balance',
			'0'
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
			'25',
			'--color',
			'blue'
		]);
		await id(file, [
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
		]);
		await id(file, [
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
		]);
		await id(file, ['budget', 'set', '--category', 'farmacia', '--amount', '30000']);
		await id(file, ['budget', 'set', '--category', 'transporte', '--amount', '33967']);

		const cash = JSON.parse(
			(await execute(file, ['overview', '--month', '2026-12', '--with-budgets', '--json']))[0] ?? ''
		) as {
			data: {
				available: number;
				split: unknown;
				budgetsBasis: string;
				budgets: Array<{ category: string; spent: number; committed: number }>;
			};
		};
		const card = JSON.parse(
			(
				await execute(file, [
					'overview',
					'--month',
					'2026-12',
					'--with-budgets',
					'--basis',
					'cash+card',
					'--json'
				])
			)[0] ?? ''
		) as typeof cash;
		const sum = (rows: Array<{ spent: number; committed: number }>) =>
			rows.reduce((total, row) => total + row.spent + row.committed, 0);

		expect(cash.data.budgetsBasis).toBe('cash');
		expect(card.data.budgetsBasis).toBe('cash+card');
		expect(sum(cash.data.budgets)).toBe(0);
		expect(sum(card.data.budgets)).toBe(20130);
		expect(card.data.budgets.map((row) => [row.category, row.spent + row.committed])).toEqual([
			['farmacia', 16671],
			['transporte', 3459]
		]);
		expect(card.data.available).toBe(cash.data.available);
		expect(card.data.split).toEqual(cash.data.split);

		const text = await execute(file, [
			'overview',
			'--month',
			'2026-12',
			'--with-budgets',
			'--basis',
			'cash+card'
		]);
		const basisLine = text.indexOf('budgets-basis cash+card');
		expect(basisLine).toBeGreaterThan(text.findIndex((line) => line.startsWith('budgets ')));
		expect(text).toContain('budget farmacia 16671 30000 56 ok');
		expect(text).toContain('budget transporte 3459 33967 10 ok');

		const errors: string[] = [];
		console.log = (...args: unknown[]) => {
			errors.push(args.map(String).join(' '));
		};
		expect(
			await run(['--file', file, 'overview', '--month', '2026-12', '--basis', 'cash', '--json'])
		).toBe(1);
		expect(JSON.parse(errors[0] ?? '')).toEqual({
			ok: false,
			error: { code: 'invalid_value', message: 'invalid --basis: use --with-budgets' }
		});
	} finally {
		console.log = log;
		await rm(dir, { recursive: true, force: true });
	}
});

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
