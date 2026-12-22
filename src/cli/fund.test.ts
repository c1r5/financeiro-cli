import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Fund } from 'financeiro-sdk';
import { openStorage } from '../storage';
import { run } from './run';

interface Fixture {
	file: string;
	accountId: string;
	run(args: string[]): Promise<{ code: number; lines: string[] }>;
	json<T>(args: string[]): Promise<T>;
	close(): Promise<void>;
}

async function setup(): Promise<Fixture> {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-fund-'));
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
		const account = await runCli([
			'account', 'open', '--type', 'checking', '--name', 'Cash', '--balance', '500000'
		]);
		const accountId = account.lines.at(-1) ?? '';
		await runCli([
			'recurring', 'add', '--type', 'expense', '--name', 'IPVA 2027', '--amount', '1000',
			'--day', '10', '--start', '2026-01-01', '--account', accountId, '--category', 'impostos'
		]);
		return {
			file,
			accountId,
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

test('fund commands preserve the IPVA accrual, ledger spend and movement history', async () => {
	const fixture = await setup();
	try {
		const added = await fixture.json<{ data: { id: string; warnings: string[]; funds: Array<Record<string, unknown>> } }>([
			'fund', 'add', '--name', 'IPVA 2027', '--amount', '180000', '--due', '2027-01-10',
			'--category', 'impostos', '--account', fixture.accountId, '--start', '2026-12-05',
			'--idempotency-key', 'fund-add'
		]);
		expect(added.data.funds[0]).toMatchObject({
			id: added.data.id, name: 'IPVA 2027', category: 'impostos', targetAmount: 180000,
			dueOn: '2027-01-10', startsOn: '2026-12-05', accountId: fixture.accountId,
			funded: 0, balance: 0, remaining: 180000, monthsLeft: 2, monthlyNeeded: 90000,
			progressBps: 0, status: 'funding', active: true
		});
		expect(added.data.warnings).toContain('possible_duplicate');
		const replay = await fixture.json<{ data: { id: string; funds: Array<Record<string, unknown>> } }>([
			'fund', 'add', '--name', 'Different', '--amount', '1000', '--due', '2027-01-10',
			'--category', 'impostos', '--idempotency-key', 'fund-add'
		]);
		expect(replay.data.id).toBe(added.data.id);
		expect(replay.data.funds).toEqual(added.data.funds);

		const insurance = await fixture.json<{ data: { funds: Array<Record<string, unknown>> } }>([
			'fund', 'add', '--name', 'Seguro 2027', '--amount', '240000', '--due', '2027-04-15',
			'--category', 'impostos', '--start', '2026-12-05'
		]);
		expect(insurance.data.funds.find((fund) => fund.name === 'Seguro 2027')).toMatchObject({
			monthsLeft: 5, monthlyNeeded: 48000
		});
		await fixture.run([
			'fund', 'accrue', '--id', String(insurance.data.funds.find((fund) => fund.name === 'Seguro 2027')?.id),
			'--amount', '48000', '--date', '2026-12-05'
		]);
		const afterInsuranceAccrue = await fixture.json<{ data: { funds: Array<Record<string, unknown>> } }>([
			'fund', 'show', '--date', '2026-12-05'
		]);
		expect(afterInsuranceAccrue.data.funds.find((fund) => fund.name === 'Seguro 2027')).toMatchObject({
			balance: 48000, monthsLeft: 4, monthlyNeeded: 48000
		});
		const updatedInsurance = await fixture.json<{ data: { name: string; targetAmount: number; active: boolean } }>([
			'fund', 'update', '--id', String(insurance.data.funds.find((fund) => fund.name === 'Seguro 2027')?.id),
			'--name', 'Seguro do carro', '--amount', '250000', '--active', 'false', '--idempotency-key', 'fund-update'
		]);
		expect(updatedInsurance.data).toMatchObject({ name: 'Seguro do carro', targetAmount: 250000, active: false });
		const updateReplay = await fixture.json<{ data: { name: string; targetAmount: number; active: boolean } }>([
			'fund', 'update', '--id', String(insurance.data.funds.find((fund) => fund.name === 'Seguro 2027')?.id),
			'--name', 'Different', '--amount', '1', '--active', 'true', '--idempotency-key', 'fund-update'
		]);
		expect(updateReplay.data).toEqual(updatedInsurance.data);

		const accrued = await fixture.json<{ data: Record<string, unknown> }>([
			'fund', 'accrue', '--id', added.data.id, '--amount', '90000', '--date', '2026-12-05',
			'--note', 'Dezembro', '--idempotency-key', 'fund-accrue-dec'
		]);
		expect(accrued.data).toMatchObject({ funded: 90000, remaining: 90000, monthsLeft: 1, monthlyNeeded: 90000 });
		const afterAccrue = await fixture.json<{ data: { transactions: Array<{ type: string }> } }>(['list']);
		expect(afterAccrue.data.transactions).toHaveLength(1);
		expect(afterAccrue.data.transactions[0]?.type).toBe('income');

		await fixture.run([
			'fund', 'accrue', '--id', added.data.id, '--amount', '90000', '--date', '2027-01-02',
			'--idempotency-key', 'fund-accrue-jan'
		]);
		const met = await fixture.json<{ data: { funds: Array<Record<string, unknown>> } }>([
			'fund', 'show', '--date', '2027-01-10'
		]);
		expect(met.data.funds[0]).toMatchObject({ balance: 180000, remaining: 0, monthlyNeeded: 0, status: 'met' });

		const beforeShow = await readFile(fixture.file);
		const plainShow = await fixture.run(['fund', 'show', '--date', '2027-01-10']);
		expect((await readFile(fixture.file)).equals(beforeShow)).toBe(true);
		expect(plainShow.lines.join(' ')).not.toContain('moves');
		const filteredMoves = await fixture.json<{ data: { funds: Array<{ balance: number; moves: Array<Record<string, unknown>> }> } }>([
			'fund', 'show', '--date', '2027-01-10', '--month', '2026-12', '--items'
		]);
		expect(filteredMoves.data.funds[0]?.balance).toBe(180000);
		expect(filteredMoves.data.funds[0]?.moves).toHaveLength(1);

		const spent = await fixture.json<{ data: Record<string, unknown> & { posted: { id: string }; warnings: string[] } }>([
			'fund', 'spend', '--id', added.data.id, '--amount', '195000', '--date', '2027-01-10',
			'--idempotency-key', 'fund-spend'
		]);
		expect(spent.data).toMatchObject({ spent: 195000, balance: -15000, status: 'overspent' });
		expect(spent.data.warnings).toContain('fund_overspent');
		const ledger = await fixture.json<{ data: { transactions: Array<{ id: string; type: string; amount: number; accountId: string; category: string }> } }>(['list']);
		const expenses = ledger.data.transactions.filter((transaction) => transaction.type === 'expense');
		expect(expenses).toHaveLength(1);
		expect(expenses[0]).toMatchObject({ id: spent.data.posted.id, amount: 195000, accountId: fixture.accountId, category: 'impostos' });
		await fixture.json(['fund', 'spend', '--id', added.data.id, '--amount', '195000', '--date', '2027-01-10', '--idempotency-key', 'fund-spend']);
		const replayedLedger = await fixture.json<{ data: { transactions: Array<{ type: string }> } }>(['list']);
		expect(replayedLedger.data.transactions.filter((transaction) => transaction.type === 'expense')).toHaveLength(1);

		const all = await fixture.json<{ data: { funds: Array<{ balance: number; moves: Array<Record<string, unknown>> }> } }>([
			'fund', 'show', '--date', '2027-01-10', '--month', '2026-12', '--items'
		]);
		expect(all.data.funds[0]?.balance).toBe(-15000);
		expect(all.data.funds[0]?.moves).toHaveLength(1);
		expect(all.data.funds[0]?.moves[0]).toMatchObject({ kind: 'accrue', date: '2026-12-05' });

		const archived = await fixture.json<{ data: { active: boolean } }>([
			'fund', 'remove', '--id', added.data.id, '--idempotency-key', 'fund-remove'
		]);
		expect(archived.data.active).toBe(false);
		const archivedReplay = await fixture.json<{ data: { active: boolean; id: string } }>([
			'fund', 'remove', '--id', added.data.id, '--idempotency-key', 'fund-remove'
		]);
		expect(archivedReplay.data).toMatchObject({ active: false, id: added.data.id });
		const visible = await fixture.json<{ data: { funds: Array<{ name: string }> } }>(['fund', 'list']);
		expect(visible.data.funds).toEqual([]);
		const includingInactive = await fixture.json<{ data: { funds: Array<{ active: boolean }> } }>(['fund', 'list', '--all']);
		expect(includingInactive.data.funds).toHaveLength(2);
		expect(includingInactive.data.funds.find((fund) => !fund.active)).toBeDefined();
		const storage = await openStorage(fixture.file);
		try {
			const stored = await storage.funds.find(added.data.id);
			expect(stored?.movements).toHaveLength(3);
		} finally {
			await storage.close();
		}
	} finally {
		await fixture.close();
	}
});

test('fund input validation rejects duplicate names, invalid dates and non-expense categories', async () => {
	const fixture = await setup();
	try {
		const first = await fixture.json<{ data: { id: string } }>([
			'fund', 'add', '--name', 'Seguro', '--amount', '10000', '--due', '2027-04-15',
			'--category', 'impostos', '--start', '2026-12-05'
		]);
		const duplicate = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
			'fund', 'add', '--name', ' seguro ', '--amount', '10000', '--due', '2027-04-15',
			'--category', 'impostos', '--start', '2026-12-05'
		]);
		expect(duplicate).toMatchObject({ ok: false, error: { code: 'invalid_value', message: 'duplicate fund name' } });
		const reversed = await fixture.json<{ ok: boolean; error: { code: string } }>([
			'fund', 'add', '--name', 'Bad dates', '--amount', '10000', '--due', '2026-12-04',
			'--category', 'impostos', '--start', '2026-12-05'
		]);
		expect(reversed).toMatchObject({ ok: false, error: { code: 'invalid_value' } });
		const wrongCategory = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
			'fund', 'add', '--name', 'Income fund', '--amount', '10000', '--due', '2027-04-15',
			'--category', 'salario'
		]);
		expect(wrongCategory).toMatchObject({ ok: false, error: { code: 'invalid_value', message: 'invalid category: salario' } });
		const overdue = await fixture.json<{ data: { funds: Array<Record<string, unknown>> } }>([
			'fund', 'add', '--name', 'Past due', '--amount', '20000', '--due', '2026-11-10',
			'--category', 'impostos', '--start', '2026-10-01'
		]);
		expect(overdue.data.funds.find((fund) => fund.name === 'Past due')).toMatchObject({
			monthsLeft: 1, monthlyNeeded: 20000, status: 'overdue'
		});
		const stored = await fixture.json<{ data: { funds: Array<{ id: string }> } }>(['fund', 'list']);
		expect(stored.data.funds.map((fund) => fund.id)).toContain(first.data.id);
		const idempotentArchive = await fixture.json<{ data: { active: boolean } }>([
			'fund', 'remove', '--id', first.data.id, '--idempotency-key', 'archive-fund'
		]);
		expect(idempotentArchive.data.active).toBe(false);
		const archiveReplay = await fixture.json<{ data: { active: boolean } }>([
			'fund', 'remove', '--id', 'missing', '--idempotency-key', 'archive-fund'
		]);
		expect(archiveReplay.data.active).toBe(false);
	} finally {
		await fixture.close();
	}
});

test('fund spend rolls back its ledger entry and idempotency key when saving the fund fails', async () => {
	const fixture = await setup();
	try {
		const created = await fixture.json<{ data: { id: string } }>([
			'fund', 'add', '--name', 'Atomic fund', '--amount', '50000', '--due', '2027-01-10',
			'--category', 'impostos', '--account', fixture.accountId
		]);
		const db = new Database(fixture.file);
		db.exec(`CREATE TRIGGER fail_idempotency_write BEFORE INSERT ON idempotency_keys BEGIN SELECT RAISE(ABORT, 'idempotency_write_failed'); END`);
		db.close();
		const failed = await fixture.json<{ ok: boolean; error: { message: string } }>([
			'fund', 'spend', '--id', created.data.id, '--amount', '1000', '--date', '2026-12-19',
			'--idempotency-key', 'atomic-spend'
		]);
		expect(failed).toMatchObject({ ok: false, error: { message: 'idempotency_write_failed' } });
		const ledger = await fixture.json<{ data: { transactions: Array<{ type: string }> } }>(['list']);
		expect(ledger.data.transactions.filter((transaction) => transaction.type === 'expense')).toEqual([]);
		const dbAfterFailure = new Database(fixture.file);
		dbAfterFailure.exec('DROP TRIGGER fail_idempotency_write');
		dbAfterFailure.close();
		const retry = await fixture.json<{ data: { posted: { id: string } } }>([
			'fund', 'spend', '--id', created.data.id, '--amount', '1000', '--date', '2026-12-19',
			'--idempotency-key', 'atomic-spend'
		]);
		expect(retry.data.posted.id.length).toBeGreaterThan(0);
	} finally {
		await fixture.close();
	}
});

test('overview adds the active fund summary only when requested', async () => {
	const fixture = await setup();
	try {
		await fixture.json([
			'fund', 'add', '--name', 'IPVA 2027', '--amount', '180000', '--due', '2027-01-10',
			'--category', 'impostos', '--start', '2026-12-05'
		]);
		const before = await fixture.json<{ data: Record<string, unknown> }>(['overview', '--month', '2026-12']);
		expect(before.data).not.toHaveProperty('funds');
		const withFunds = await fixture.json<{
			data: { funds: { targetTotal: number; balanceTotal: number; monthlyNeededTotal: number; funds: unknown[] } };
		}>(['overview', '--month', '2026-12', '--with-funds']);
		expect(withFunds.data.funds).toMatchObject({ targetTotal: 180000, balanceTotal: 0, monthlyNeededTotal: 90000 });
		expect(withFunds.data.funds.funds).toHaveLength(1);
		const text = await fixture.run(['overview', '--month', '2026-12', '--with-funds']);
		const split = text.lines.findIndex((line) => line.startsWith('split '));
		expect(text.lines.slice(split + 1)[0]).toBe('funds 180000 0 90000');
		const after = await fixture.json<{ data: Record<string, unknown> }>(['overview', '--month', '2026-12']);
		expect(after.data).toEqual(before.data);
	} finally {
		await fixture.close();
	}
});
