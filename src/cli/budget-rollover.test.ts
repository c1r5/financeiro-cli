import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStorage } from '../storage';
import { run } from './run';

interface Fixture {
	file: string;
	cashId: string;
	reserveId: string;
	run(args: string[]): Promise<{ code: number; lines: string[] }>;
	json<T>(args: string[]): Promise<T>;
	close(): Promise<void>;
}

async function setup(): Promise<Fixture> {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-budget-rollover-'));
	const file = join(dir, 'ledger.sqlite');
	const log = console.log;
	const error = console.error;
	const runCli = async (args: string[]): Promise<{ code: number; lines: string[] }> => {
		const lines: string[] = [];
		console.log = (...parts: unknown[]) => lines.push(parts.map(String).join(' '));
		console.error = (...parts: unknown[]) => lines.push(parts.map(String).join(' '));
		try {
			return { code: await run(['--file', file, ...args]), lines };
		} finally {
			console.log = log;
			console.error = error;
		}
	};
	try {
		const cash = await runCli(['account', 'open', '--type', 'checking', '--name', 'Cash', '--balance', '1000000']);
		const cashId = cash.lines.at(-1) ?? '';
		const reserve = await runCli([
			'account', 'open', '--type', 'savings', '--name', 'Reserve', '--balance', '0', '--category', 'reserve'
		]);
		const reserveId = reserve.lines.at(-1) ?? '';
		for (const date of ['2026-11-04', '2026-12-04', '2027-01-04', '2027-02-04', '2027-03-04']) {
			await runCli(['post', '--type', 'income', '--amount', '1000000', '--date', date, '--description', 'Salary', '--account', cashId, '--category', 'salario']);
		}
		for (const [date, amount] of [['2026-11-10', '50000'], ['2026-12-10', '42000'], ['2027-01-10', '72000']] as const) {
			await runCli(['post', '--type', 'expense', '--amount', amount, '--date', date, '--description', 'Market', '--account', cashId, '--category', 'mercado']);
		}
		for (const date of ['2026-12-25', '2027-01-25']) {
			await runCli(['post', '--type', 'expense', '--amount', '15000', '--date', date, '--description', 'Market plan', '--account', cashId, '--category', 'mercado']);
		}
		await runCli(['budget', 'set', '--category', 'mercado', '--amount', '60000']);
		return {
			file,
			cashId,
			reserveId,
			run: runCli,
			json: async <T,>(args: string[]) => {
				const result = await runCli([...args, '--json=v1']);
				return JSON.parse(result.lines[0] ?? '{}') as T;
			},
			close: async () => {
				console.log = log;
				console.error = error;
				await rm(dir, { recursive: true, force: true });
			}
		};
	} catch (cause) {
		console.log = log;
		console.error = error;
		await rm(dir, { recursive: true, force: true });
		throw cause;
	}
}

test('budget rollover reports the RFC envelope while legacy show stays byte-identical and read-only', async () => {
	const fixture = await setup();
	try {
		const baseResponse = await fixture.run([
			'budget', 'show', '--month', '2026-12', '--date', '2026-12-20', '--json=v1'
		]);
		const base = JSON.parse(baseResponse.lines[0] ?? '{}') as { data: unknown };
		const before = await readFile(fixture.file);
		const missingBase = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
			'budget', 'rollover', 'set', '--category', 'transporte', '--mode', 'surplus'
		]);
		expect(missingBase.ok).toBe(false);
		expect(missingBase.error).toEqual({ code: 'invalid_value', message: 'no_base_budget: transporte' });

		const configured = await fixture.json<{ data: { category: string; mode: string; base: number; cap: number; startMonth: string } }>([
			'budget', 'rollover', 'set', '--category', 'mercado', '--mode', 'surplus', '--start', '2026-11', '--idempotency-key', 'rollover-set-1'
		]);
		expect(configured.data).toMatchObject({ category: 'mercado', mode: 'surplus', base: 60000, cap: 60000, startMonth: '2026-11' });
		const replayedSet = await fixture.json<{ data: unknown }>([
			'budget', 'rollover', 'set', '--category', 'mercado', '--mode', 'full', '--start', '2027-01', '--idempotency-key', 'rollover-set-1'
		]);
		expect(replayedSet.data).toEqual(configured.data);
		const listed = await fixture.json<{ data: { rollovers: Array<Record<string, unknown>> } }>(['budget', 'rollover', 'list']);
		expect(listed.data.rollovers).toEqual([
			{ category: 'mercado', mode: 'surplus', base: 60000, cap: 60000, reserveAccountId: null, startMonth: '2026-11', orphan: false }
		]);

		const textReport = await fixture.run([
			'budget', 'show', '--month', '2026-12', '--date', '2026-12-20', '--with-rollover'
		]);
		expect(textReport.lines).toContain('rollover mercado 60000 10000 13000 surplus 60000 2026-11');
		const report = await fixture.json<{ data: { ceiling: number; categories: Array<Record<string, unknown>>; warnings: string[] } }>([
			'budget', 'show', '--month', '2026-12', '--date', '2026-12-20', '--with-rollover'
		]);
		expect(report.data.ceiling).toBe(70000);
		expect(report.data.categories).toEqual([
			{ category: 'mercado', base: 60000, carryIn: 10000, ceiling: 70000, spent: 42000, committed: 15000, remaining: 13000, carryOut: 13000, percent: 60, status: 'ok', rollover: { mode: 'surplus', cap: 60000, startMonth: '2026-11' } }
		]);
		expect(report.data.warnings).toEqual([]);
		const capZero = await fixture.json<{ data: { category: string; cap: number } }>([
			'budget', 'rollover', 'set', '--category', 'mercado', '--mode', 'surplus', '--cap', '0', '--start', '2026-11', '--idempotency-key', 'cap-zero'
		]);
		expect(capZero.data).toMatchObject({ category: 'mercado', cap: 0 });
		const zeroCarry = await fixture.json<{ data: { categories: Array<Record<string, unknown>> } }>([
			'budget', 'show', '--month', '2026-12', '--date', '2026-12-20', '--with-rollover'
		]);
		expect(zeroCarry.data.categories[0]).toMatchObject({ carryIn: 0, ceiling: 60000, rollover: { cap: 0 } });
		await fixture.run(['budget', 'rollover', 'set', '--category', 'mercado', '--mode', 'surplus', '--cap', '5000', '--start', '2026-11', '--idempotency-key', 'cap-limited']);
		const capped = await fixture.json<{ data: { warnings: string[]; categories: Array<Record<string, unknown>> } }>([
			'budget', 'show', '--month', '2026-12', '--date', '2026-12-20', '--with-rollover'
		]);
		expect(capped.data.categories[0]).toMatchObject({ carryIn: 5000, ceiling: 65000 });
		expect(capped.data.warnings).toContain('carry_capped');
		await fixture.run(['budget', 'rollover', 'set', '--category', 'mercado', '--mode', 'surplus', '--start', '2027-01', '--idempotency-key', 'future-start']);
		const futureStart = await fixture.json<{ data: { categories: Array<Record<string, unknown>> } }>([
			'budget', 'show', '--month', '2026-12', '--date', '2026-12-20', '--with-rollover'
		]);
		expect(futureStart.data.categories[0]).toMatchObject({ carryIn: 0, ceiling: 60000 });
		await fixture.run(['budget', 'rollover', 'set', '--category', 'mercado', '--mode', 'surplus', '--start', '2010-01', '--idempotency-key', 'old-start']);
		const truncated = await fixture.json<{ data: { warnings: string[] } }>([
			'budget', 'show', '--month', '2026-12', '--date', '2026-12-20', '--with-rollover'
		]);
		expect(truncated.data.warnings).toContain('rollover_window_truncated');

		const sameWithoutFlag = await fixture.run([
			'budget', 'show', '--month', '2026-12', '--date', '2026-12-20', '--json=v1'
		]);
		expect(sameWithoutFlag.lines[0]).toBe(baseResponse.lines[0]);
		expect((await readFile(fixture.file)).equals(before)).toBe(false);
		await fixture.run(['budget', 'rollover', 'set', '--category', 'mercado', '--mode', 'surplus', '--start', '2026-11', '--idempotency-key', 'cache-reset']);
		const storage = await openStorage(fixture.file);
		try {
			const stored = await storage.rollovers.find('groceries');
			expect(stored).not.toBeNull();
			if (stored) await storage.rollovers.save({ ...stored, history: [{ month: '2026-11', spent: 1, committed: 0 }] });
		} finally {
			await storage.close();
		}
		const beforeRecalculation = await readFile(fixture.file);
		const recalculated = await fixture.json<{ data: { categories: Array<Record<string, unknown>> } }>([
			'budget', 'show', '--month', '2026-12', '--date', '2026-12-20', '--with-rollover'
		]);
		expect(recalculated.data.categories[0]).toMatchObject({ carryIn: 10000, carryOut: 13000 });
		expect((await readFile(fixture.file)).equals(beforeRecalculation)).toBe(true);
	} finally {
		await fixture.close();
	}
});

test('full rollover carries January overflow into February and zero cap only blocks surplus', async () => {
	const fixture = await setup();
	try {
		await fixture.run(['budget', 'rollover', 'set', '--category', 'mercado', '--mode', 'full', '--start', '2026-11', '--idempotency-key', 'full-1']);
		const january = await fixture.json<{ data: { categories: Array<Record<string, unknown>> } }>([
			'budget', 'show', '--month', '2027-01', '--date', '2027-01-20', '--with-rollover'
		]);
		expect(january.data.categories[0]).toMatchObject({ base: 60000, carryIn: 13000, ceiling: 73000, spent: 72000, committed: 15000, remaining: -14000, carryOut: -14000, status: 'over' });
		const february = await fixture.json<{ data: { categories: Array<Record<string, unknown>> } }>([
			'budget', 'show', '--month', '2027-02', '--date', '2027-02-20', '--with-rollover'
		]);
		expect(february.data.categories[0]).toMatchObject({ base: 60000, carryIn: -14000, ceiling: 46000 });
		await fixture.run(['post', '--type', 'expense', '--amount', '200000', '--date', '2027-01-15', '--description', 'Large market shop', '--account', fixture.cashId, '--category', 'mercado']);
		const floored = await fixture.json<{ data: { categories: Array<Record<string, unknown>>; warnings: string[] } }>([
			'budget', 'show', '--month', '2027-02', '--date', '2027-02-20', '--with-rollover'
		]);
		expect(floored.data.categories[0]).toMatchObject({ carryIn: -60000, ceiling: 0 });
		expect(floored.data.warnings).toContain('carry_floored');

		await fixture.run(['budget', 'rollover', 'set', '--category', 'mercado', '--mode', 'full', '--cap', '0', '--start', '2026-11', '--idempotency-key', 'full-zero-cap']);
		const zeroCap = await fixture.json<{ data: { categories: Array<Record<string, unknown>> } }>([
			'budget', 'show', '--month', '2027-01', '--date', '2027-01-20', '--with-rollover'
		]);
		expect(zeroCap.data.categories[0]).toMatchObject({ carryIn: 0, ceiling: 60000, carryOut: -227000 });
	} finally {
		await fixture.close();
	}
});

test('budget sweep rejects an open cycle and atomically posts a closed cycle once', async () => {
	const fixture = await setup();
	try {
		await fixture.run(['budget', 'rollover', 'set', '--category', 'mercado', '--mode', 'surplus', '--start', '2026-11', '--reserve-account', fixture.reserveId, '--idempotency-key', 'sweep-config']);
		const noKey = await fixture.json<{ ok: boolean; error: { code: string } }>([
			'budget', 'sweep', '--category', 'mercado', '--from', fixture.cashId, '--date', '2027-01-05'
		]);
		expect(noKey).toMatchObject({ ok: false, error: { code: 'missing_flag' } });
		const open = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
			'budget', 'sweep', '--category', 'mercado', '--from', fixture.cashId, '--month', '2026-12', '--date', '2026-12-20', '--idempotency-key', 'open-sweep'
		]);
		expect(open.ok).toBe(false);
		expect(open.error).toEqual({ code: 'invalid_value', message: 'invalid cycle: not closed (2026-12)' });

		const beforeTransactions = await fixture.json<{ data: { transactions: unknown[] } }>(['list']);
		const swept = await fixture.json<{ data: { category: string; month: string; amount: number; date: string; posted: { id: string; amount: number }; warnings: string[] } }>([
			'budget', 'sweep', '--category', 'mercado', '--from', fixture.cashId, '--date', '2027-01-05', '--idempotency-key', 'december-sweep'
		]);
		expect(swept.data).toMatchObject({ category: 'mercado', month: '2026-12', amount: 13000, date: '2027-01-05', warnings: ['current_cycle_adjusted'] });
		expect(swept.data.posted.id).toMatch(/\S/);
		expect(swept.data.posted.amount).toBe(13000);

		const countAfterPost = await fixture.json<{ data: { transactions: Array<{ type: string; amount: number; destinationAccountId: string | null }> } }>(['list']);
		expect(countAfterPost.data.transactions).toHaveLength(beforeTransactions.data.transactions.length + 1);
		expect(countAfterPost.data.transactions.find((transaction) => transaction.type === 'transfer')).toMatchObject({ amount: 13000, destinationAccountId: fixture.reserveId });
		const replay = await fixture.json<{ data: { posted: { id: string; amount: number } } }>([
			'budget', 'sweep', '--category', 'mercado', '--from', fixture.cashId, '--date', '2027-01-05', '--idempotency-key', 'december-sweep'
		]);
		expect(replay.data.posted).toEqual(swept.data.posted);
		const empty = await fixture.json<{ ok: boolean; error: { code: string } }>([
			'budget', 'sweep', '--category', 'mercado', '--from', fixture.cashId, '--month', '2026-12', '--date', '2027-01-05', '--idempotency-key', 'december-sweep-new'
		]);
		expect(empty).toMatchObject({ ok: false, error: { code: 'not_found' } });
		const next = await fixture.json<{ data: { categories: Array<Record<string, unknown>> } }>([
			'budget', 'show', '--month', '2027-01', '--date', '2027-01-20', '--with-rollover'
		]);
		expect(next.data.categories[0]).toMatchObject({ carryIn: 0, ceiling: 60000 });
	} finally {
		await fixture.close();
	}
});

test('rollover list exposes orphans and sweep requires a reserve account', async () => {
	const fixture = await setup();
	try {
		const storage = await openStorage(fixture.file);
		try {
			await storage.rollovers.save({ category: 'removed-category', mode: 'surplus', baseCeiling: 1000, startMonth: '2026-11', history: [] });
		} finally {
			await storage.close();
		}
		const list = await fixture.json<{ data: { rollovers: Array<Record<string, unknown>> } }>(['budget', 'rollover', 'list']);
		expect(list.data.rollovers).toContainEqual(expect.objectContaining({ category: 'removed-category', orphan: true }));
		const report = await fixture.json<{ data: { warnings: string[] } }>([
			'budget', 'show', '--month', '2026-12', '--date', '2026-12-20', '--with-rollover'
		]);
		expect(report.data.warnings).toContain('orphan_rollover');
		const removed = await fixture.json<{ data: { category: string } }>([
			'budget', 'rollover', 'remove', '--category', 'removed-category', '--idempotency-key', 'remove-orphan'
		]);
		expect(removed.data.category).toBe('removed-category');

		await fixture.run(['budget', 'rollover', 'set', '--category', 'mercado', '--mode', 'surplus', '--start', '2026-11', '--reserve-account', fixture.reserveId, '--idempotency-key', 'valid-reserve']);
		const invalidReserve = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
			'budget', 'sweep', '--category', 'mercado', '--from', fixture.cashId, '--month', '2026-12', '--date', '2027-01-05', '--reserve-account', fixture.cashId, '--idempotency-key', 'bad-reserve'
		]);
		expect(invalidReserve).toMatchObject({ ok: false, error: { code: 'invalid_value', message: `invalid reserve account: ${fixture.cashId}` } });
	} finally {
		await fixture.close();
	}
});
