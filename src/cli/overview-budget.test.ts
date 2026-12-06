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
		expect(budgets.data.budgets).toHaveLength(1);
		const [mercado] = budgets.data.budgets;
		expect(mercado).toMatchObject({ category: 'mercado', ceiling: 60000, remaining: 15000, status: 'ok' });
		expect(mercado?.spent).toBe(mercado?.committed === 0 ? 45000 : 0);
		expect((mercado?.spent ?? 0) + (mercado?.committed ?? 0)).toBe(45000);
		expect(mercado?.percent).toBe(mercado?.spent === 45000 ? 75 : 0);

		const text = await execute(file, ['overview', '--month', '2026-12', '--with-budgets']);
		expect(text).toContain('month 2026-12');
		expect(marketId).not.toBe('');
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
