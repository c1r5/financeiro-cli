import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from './run';

function legacySchema(db: Database): void {
	db.exec(`
		CREATE TABLE accounts (
			id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL,
			description TEXT NOT NULL, opening_balance INTEGER NOT NULL, active INTEGER NOT NULL,
			linked_account_id TEXT, category TEXT, created_at TEXT NOT NULL
		);
		CREATE TABLE transactions (
			id TEXT PRIMARY KEY, date TEXT NOT NULL, description TEXT NOT NULL,
			type TEXT NOT NULL, amount INTEGER NOT NULL, category TEXT NOT NULL,
			account_id TEXT NOT NULL, destination_account_id TEXT, card_id TEXT,
			invoice_reference TEXT, installment_current INTEGER, installment_total INTEGER,
			installment_group_id TEXT, created_at TEXT NOT NULL
		);
		CREATE TABLE cards (
			id TEXT PRIMARY KEY, name TEXT NOT NULL, credit_limit INTEGER NOT NULL,
			closing_day INTEGER NOT NULL, due_day INTEGER NOT NULL, color TEXT NOT NULL,
			active INTEGER NOT NULL, created_at TEXT NOT NULL
		);
		CREATE TABLE recurrings (
			id TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL,
			type TEXT NOT NULL, expected_amount INTEGER NOT NULL, due_day INTEGER NOT NULL,
			starts_on TEXT NOT NULL, ends_on TEXT, account_id TEXT NOT NULL,
			card_id TEXT, active INTEGER NOT NULL, status_by_month TEXT NOT NULL,
			payments_by_month TEXT NOT NULL, created_at TEXT NOT NULL
		);
		CREATE TABLE forecasts (
			id TEXT PRIMARY KEY, name TEXT NOT NULL, amount INTEGER NOT NULL,
			type TEXT NOT NULL, frequency TEXT NOT NULL, weekdays TEXT, ends_on TEXT,
			status_by_day TEXT NOT NULL, payments_by_day TEXT NOT NULL,
			amounts_by_day TEXT NOT NULL, excluded_dates TEXT NOT NULL,
			date TEXT NOT NULL, category TEXT NOT NULL, account_id TEXT NOT NULL
		);
		CREATE TABLE idempotency_keys (
			key TEXT PRIMARY KEY, command TEXT NOT NULL, result TEXT NOT NULL
		);
		CREATE TABLE category_budgets (
			category TEXT PRIMARY KEY, amount INTEGER NOT NULL CHECK (amount >= 0),
			updated_at TEXT NOT NULL
		);
		CREATE TABLE settings (
			id INTEGER PRIMARY KEY CHECK (id = 1), currency TEXT NOT NULL,
			general INTEGER NOT NULL, debts INTEGER NOT NULL, reserve INTEGER NOT NULL,
			safety_margin INTEGER NOT NULL, installments TEXT NOT NULL DEFAULT 'block'
		);
	`);
}

test('list --with-balance calcula o saldo por conta e preserva a saída sem a flag', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-list-balance-'));
	const file = join(dir, 'ledger.sqlite');
	const lines: string[] = [];
	const original = console.log;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	const invoke = async (args: string[]): Promise<number> => {
		lines.length = 0;
		return run(['--file', file, ...args]);
	};
	const json = <T = Record<string, unknown>>(index = 0): T => JSON.parse(lines[index] ?? '{}') as T;
	try {
		const db = new Database(file);
		legacySchema(db);
		db.run(
			`INSERT INTO settings (id, currency, general, debts, reserve, safety_margin, installments)
			 VALUES (1, 'BRL', 70, 20, 10, 10000, 'block')`
		);
		db.run(
			`INSERT INTO accounts (id, type, name, description, opening_balance, active, linked_account_id, category, created_at)
			 VALUES ('A', 'checking', 'Conta A', '', 100000, 1, NULL, NULL, '2026-01-01T00:00:00.000Z')`
		);
		db.run(
			`INSERT INTO accounts (id, type, name, description, opening_balance, active, linked_account_id, category, created_at)
			 VALUES ('B', 'savings', 'Conta B', '', 50000, 1, NULL, NULL, '2026-01-01T00:00:00.000Z')`
		);
		db.run(
			`INSERT INTO cards (id, name, credit_limit, closing_day, due_day, color, active, created_at)
			 VALUES ('card-1', 'Cartão', 200000, 20, 28, '#000', 1, '2026-01-01T00:00:00.000Z')`
		);
		const insertTransaction = db.prepare(
			`INSERT INTO transactions (
				id, date, description, type, amount, category, account_id,
				destination_account_id, card_id, invoice_reference, created_at
			 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
		);
		insertTransaction.run(
			't1',
			'2026-12-01',
			'Salário',
			'income',
			20000,
			'salary',
			'A',
			null,
			null,
			null,
			'2026-12-01T09:00:00.000Z'
		);
		insertTransaction.run(
			't2',
			'2026-12-02',
			'Mercado',
			'expense',
			15000,
			'groceries',
			'A',
			null,
			null,
			null,
			'2026-12-02T09:00:00.000Z'
		);
		insertTransaction.run(
			't3',
			'2026-12-03',
			'Reserva do mês',
			'transfer',
			30000,
			'transfer',
			'A',
			'B',
			null,
			null,
			'2026-12-03T09:00:00.000Z'
		);
		insertTransaction.run(
			't4',
			'2026-12-04',
			'Curso',
			'card-expense',
			40000,
			'education',
			'card-1',
			null,
			'card-1',
			'2026-12',
			'2026-12-04T09:00:00.000Z'
		);
		insertTransaction.run(
			't5',
			'2026-12-05',
			'Pix recebido',
			'income',
			5000,
			'freelance',
			'B',
			null,
			null,
			null,
			'2026-12-05T09:00:00.000Z'
		);
		insertTransaction.run(
			't6',
			'2026-12-06',
			'Pgto fatura',
			'invoice-payment',
			40000,
			'credit-card',
			'A',
			null,
			'card-1',
			'2026-12',
			'2026-12-06T09:00:00.000Z'
		);
		insertTransaction.run(
			't7',
			'2026-11-01',
			'Reembolso',
			'income',
			1000,
			'other',
			'A',
			null,
			null,
			null,
			'2026-12-07T09:00:00.000Z'
		);
		db.close();
		expect(await run(['--file', file, 'migrate'])).toBe(0);
		lines.length = 0;

		const expectedKeys = [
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
		];

		expect(await invoke(['list', '--json'])).toBe(0);
		const plain = json<{ ok: boolean; version?: string; data: { transactions: Array<Record<string, unknown>> } }>();
		expect(plain.version).toBeUndefined();
		expect(plain.data.transactions.map((row) => row.id)).toEqual([
			't7',
			't1',
			't2',
			't3',
			't4',
			't5',
			't6'
		]);
		expect(Object.keys(plain.data.transactions[0] ?? {})).toEqual(expectedKeys);

		expect(await invoke(['list', '--json=v1'])).toBe(0);
		const plainV1 = json<{ ok: boolean; version?: string; data: { transactions: Array<Record<string, unknown>> } }>();
		expect(plainV1.version).toBe('v1');
		expect(plainV1.data).toEqual(plain.data);

		expect(await invoke(['list', '--with-balance', '--json=v1'])).toBe(0);
		const withBalance = json<{
			ok: boolean;
			version?: string;
			data: { transactions: Array<Record<string, unknown>> };
		}>();
		expect(withBalance.ok).toBe(true);
		expect(withBalance.version).toBe('v1');
		expect(withBalance.data.transactions.map((row) => row.id)).toEqual([
			't1',
			't2',
			't3',
			't4',
			't5',
			't6',
			't7'
		]);
		expect(withBalance.data.transactions.map((row) => row.balanceAfter)).toEqual([
			120000,
			105000,
			75000,
			null,
			85000,
			35000,
			36000
		]);
		expect(Object.keys(withBalance.data.transactions[0] ?? {})).toEqual([
			...expectedKeys,
			'balanceAfter'
		]);

		expect(await invoke(['list', '--with-balance', '--since', '2026-12-05', '--json'])).toBe(0);
		const since = json<{ data: { transactions: Array<{ id: string; balanceAfter: number | null }> } }>();
		expect(since.data.transactions).toEqual([
			expect.objectContaining({ id: 't5', balanceAfter: 85000 }),
			expect.objectContaining({ id: 't6', balanceAfter: 35000 })
		]);

		expect(await invoke(['list', '--with-balance', '--since', '2026-12-03', '--limit', '1', '--json'])).toBe(0);
		const limitOne = json<{ data: { transactions: Array<{ id: string; balanceAfter: number | null }> } }>();
		expect(limitOne.data.transactions).toEqual([expect.objectContaining({ id: 't3', balanceAfter: 75000 })]);

		expect(await invoke(['list', '--with-balance', '--since', '2026-12-03', '--limit', '2', '--json'])).toBe(0);
		const limitTwo = json<{ data: { transactions: Array<{ id: string; balanceAfter: number | null }> } }>();
		expect(limitTwo.data.transactions).toEqual([
			expect.objectContaining({ id: 't3', balanceAfter: 75000 }),
			expect.objectContaining({ id: 't4', balanceAfter: null })
		]);

		expect(await invoke(['list'])).toBe(0);
		expect(lines[0]?.startsWith('t7 ')).toBe(true);
		expect(lines[0]).toBe('t7 2026-11-01 income 1000 Reembolso');

		expect(await invoke(['list', '--with-balance'])).toBe(0);
		expect(lines[0]).toBe('t1 2026-12-01 income 20000 120000 Salário');
		expect(lines[3]).toBe('t4 2026-12-04 card-expense 40000  Curso');
		expect(lines.at(-1)).toBe('t7 2026-11-01 income 1000 36000 Reembolso');

		expect(await invoke(['list', '--compact', '--json', '--since', '2026-12-01', '--limit', '1'])).toBe(0);
		expect(json<{ data: { transactions: unknown[] } }>().data.transactions).toEqual([
			{
				date: '2026-12-01',
				type: 'income',
				amount: 20000,
				description: 'Salário',
				category: 'salario'
			}
		]);

		expect(
			await invoke(['list', '--compact', '--with-balance', '--json', '--since', '2026-12-01', '--limit', '1'])
		).toBe(0);
		expect(json<{ data: { transactions: unknown[] } }>().data.transactions).toEqual([
			{
				date: '2026-12-01',
				type: 'income',
				amount: 20000,
				description: 'Salário',
				category: 'salario',
				balanceAfter: 120000
			}
		]);

		expect(
			await invoke(['list', '--compact', '--with-balance', '--since', '2026-12-01', '--limit', '1'])
		).toBe(0);
		expect(lines).toEqual(['2026-12-01 income 20000 Salário salario 120000']);

		expect(
			await invoke(['list', '--with-balance', '--fields', 'id,balanceAfter', '--json', '--limit', '1'])
		).toBe(0);
		expect(json()).toEqual({
			ok: true,
			data: { transactions: [{ id: 't1', balanceAfter: 120000 }] }
		});

		expect(await invoke(['list', '--with-balance', '--fields', 'id', '--json', '--limit', '1'])).toBe(0);
		expect(json()).toEqual({ ok: true, data: { transactions: [{ id: 't1' }] } });

		expect(await invoke(['list', '--with-balance', '--fields', 'id', '--limit', '1'])).toBe(0);
		expect(lines).toEqual(['t1']);

		expect(await invoke(['list', '--fields', 'balanceAfter', '--json'])).toBe(1);
		expect(json()).toEqual({
			ok: false,
			error: {
				code: 'invalid_value',
				message: 'invalid balanceAfter: requires --with-balance'
			}
		});

		expect(await invoke(['list', '--compact', '--with-balance', '--fields', 'date', '--json'])).toBe(1);
		expect(json()).toEqual({
			ok: false,
			error: {
				code: 'invalid_value',
				message: 'use either --compact or --fields'
			}
		});

		const before = createHash('sha256').update(await readFile(file)).digest('hex');
		expect(await invoke(['list', '--with-balance', '--json'])).toBe(0);
		const after = createHash('sha256').update(await readFile(file)).digest('hex');
		expect(after).toBe(before);
	} finally {
		console.log = original;
		await rm(dir, { recursive: true, force: true });
	}
});
