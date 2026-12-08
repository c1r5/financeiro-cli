import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from './run';

interface Fixture {
	file: string;
	cashId: string;
	safeId: string;
	cardId: string;
	close: () => Promise<void>;
}

async function setup(): Promise<Fixture> {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-cycle-'));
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
		const cli = (args: string[]) => run(['--file', file, ...args]);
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
		const safeId = lines.at(-1) ?? '';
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
				cashId,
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
				'20000',
				'--date',
				'2026-12-05',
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
				'10000',
				'--date',
				'2026-12-06',
				'--description',
				'Uber',
				'--category',
				'transporte'
			])
		).toBe(0);
		return {
			file,
			cashId,
			safeId,
			cardId,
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

async function json(
	file: string,
	args: string[]
): Promise<{ data: Record<string, unknown> }> {
	const lines: string[] = [];
	const log = console.log;
	console.log = (...values: unknown[]) => {
		lines.push(values.map(String).join(' '));
	};
	try {
		expect(await run(['--file', file, ...args, '--json=v1'])).toBe(0);
		return JSON.parse(lines[0] ?? '') as { data: Record<string, unknown> };
	} finally {
		console.log = log;
	}
}

test('division weekly checks the average and carries the excess to next week', async () => {
	const fixture = await setup();
	try {
		const result = await json(fixture.file, [
			'division',
			'weekly',
			'--month',
			'2026-12',
			'--date',
			'2026-12-06'
		]);
		const data = result.data as {
			weekStart: string;
			weekEnd: string;
			days: number;
			cap: number;
			spent: number;
			committed: number;
			remaining: number;
			average: number;
			threshold: number;
			overage: number;
			nextWeekDeduction: number;
			nextWeekCap: number;
			dailyLimitNet: number;
			status: string;
		};
		expect([data.weekStart, data.weekEnd, data.days]).toEqual(['2026-12-04', '2026-12-10', 7]);
		expect(data.spent).toBe(30000);
		expect(data.committed).toBe(0);
		expect(data.cap).toBe(data.dailyLimitNet * 7);
		expect(data.remaining).toBe(data.cap - 30000);
		expect(data.average).toBe(4286);
		expect(data.threshold).toBe(7000);
		expect(data.overage).toBe(0);
		expect(data.nextWeekDeduction).toBe(0);
		expect(data.nextWeekCap).toBe(data.dailyLimitNet * 7);
		expect(data.status).toBe('ok');

		const stricter = await json(fixture.file, [
			'division',
			'weekly',
			'--month',
			'2026-12',
			'--date',
			'2026-12-06',
			'--threshold',
			'3000'
		]);
		const strictData = stricter.data as { overage: number; nextWeekCap: number; dailyLimitNet: number };
		expect(strictData.overage).toBe(9000);
		expect(strictData.nextWeekCap).toBe(strictData.dailyLimitNet * 7 - 9000);
	} finally {
		await fixture.close();
	}
});

test('division sweep reads the surplus and posts only with --post', async () => {
	const fixture = await setup();
	try {
		const before = await readFile(fixture.file);
		const probe = await json(fixture.file, [
			'division',
			'sweep',
			'--month',
			'2026-12',
			'--date',
			'2026-12-06'
		]);
		const data = probe.data as { date: string; surplus: number; posted: unknown };
		expect(data.date).toBe('2027-01-04');
		expect(data.posted).toBeNull();
		expect(await readFile(fixture.file)).toEqual(before);

		const posted = await json(fixture.file, [
			'division',
			'sweep',
			'--month',
			'2026-12',
			'--date',
			'2026-12-06',
			'--post',
			'--account',
			fixture.cashId,
			'--to',
			fixture.safeId
		]);
		const postedData = posted.data as {
			posted: { id: string; amount: number };
			surplus: number;
		};
		expect(postedData.posted.amount).toBe(postedData.surplus);
		expect(postedData.posted.id).toMatch(/\S/);

		const replay = await json(fixture.file, [
			'division',
			'sweep',
			'--month',
			'2026-12',
			'--date',
			'2026-12-06',
			'--post',
			'--account',
			fixture.cashId,
			'--to',
			fixture.safeId,
			'--idempotency-key',
			'cycle-sweep-1'
		]);
		const replayData = replay.data as { posted: { id: string; amount: number } };
		const again = await json(fixture.file, [
			'division',
			'sweep',
			'--month',
			'2026-12',
			'--date',
			'2026-12-06',
			'--post',
			'--account',
			fixture.cashId,
			'--to',
			fixture.safeId,
			'--idempotency-key',
			'cycle-sweep-1'
		]);
		const againData = again.data as { posted: { id: string; amount: number } };
		expect(againData.posted).toEqual(replayData.posted);
	} finally {
		await fixture.close();
	}
});

test('card installment obeys the policy and reports its impact', async () => {
	const fixture = await setup();
	try {
		const blocked: string[] = [];
		const error = console.error;
		console.error = (...values: unknown[]) => {
			blocked.push(values.map(String).join(' '));
		};
		try {
			expect(
				await run([
					'--file',
					fixture.file,
					'card',
					'installment',
					'--card',
					fixture.cardId,
					'--amount',
					'9000',
					'--date',
					'2026-12-07',
					'--description',
					'Notebook',
					'--category',
					'lazer',
					'--count',
					'3'
				])
			).toBe(1);
		} finally {
			console.error = error;
		}
		expect(blocked.at(-1)).toBe('installments_blocked');

		const lines: string[] = [];
		const log = console.log;
		console.log = (...values: unknown[]) => {
			lines.push(values.map(String).join(' '));
		};
		try {
			expect(
				await run([
					'--file',
					fixture.file,
					'settings',
					'set',
					'--installments',
					'warn'
				])
			).toBe(0);
			expect(
				await run([
					'--file',
					fixture.file,
					'card',
					'installment',
					'--card',
					fixture.cardId,
					'--amount',
					'9000',
					'--date',
					'2026-12-07',
					'--description',
					'Notebook',
					'--category',
					'lazer',
					'--count',
					'3'
				])
			).toBe(0);
		} finally {
			console.log = log;
		}
		const impact = lines.find((line) => line.startsWith('impact '));
		expect(impact).toMatch(/^impact 9000 3 \d+$/);

		expect(
			await run([
				'--file',
				fixture.file,
				'settings',
				'set',
				'--installments',
				'block'
			])
		).toBe(0);
		const forced: string[] = [];
		console.log = (...values: unknown[]) => {
			forced.push(values.map(String).join(' '));
		};
		try {
			expect(
				await run([
					'--file',
					fixture.file,
					'card',
					'installment',
					'--card',
					fixture.cardId,
					'--amount',
					'3000',
					'--date',
					'2026-12-08',
					'--description',
					'Headphone',
					'--category',
					'lazer',
					'--count',
					'3',
					'--force'
				])
			).toBe(0);
		} finally {
			console.log = log;
		}
		expect(forced.filter((line) => line.startsWith('impact '))).toHaveLength(1);
	} finally {
		await fixture.close();
	}
});
