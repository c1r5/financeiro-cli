import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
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

test('a 0.4.3 database opens with backup and keeps legacy output', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-v18-'));
	const file = join(dir, 'ledger.sqlite');
	const target = join(dir, 'export.json');
	const lines: string[] = [];
	const original = console.log;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	try {
		const db = new Database(file);
		legacySchema(db);
		db.run(
			`INSERT INTO settings (id, currency, general, debts, reserve, safety_margin, installments)
			 VALUES (1, 'BRL', 70, 20, 10, 10000, 'warn')`
		);
		db.run(
			`INSERT INTO accounts (id, type, name, description, opening_balance, active, linked_account_id, category, created_at)
			 VALUES ('acc-1', 'checking', 'Nubank', 'Conta', 100000, 1, NULL, NULL, '2026-01-01T00:00:00.000Z')`
		);
		db.run(
			`INSERT INTO cards (id, name, credit_limit, closing_day, due_day, color, active, created_at)
			 VALUES ('card-1', 'Cartao', 50000, 1, 10, '#000', 1, '2026-01-01T00:00:00.000Z')`
		);
		db.run(
			`INSERT INTO transactions (id, date, description, type, amount, category, account_id, created_at)
			 VALUES ('tx-1', '2026-01-05', 'Mercado', 'expense', 5000, 'mercado', 'acc-1', '2026-01-05T00:00:00.000Z')`
		);
		db.run(
			`INSERT INTO recurrings (id, name, category, type, expected_amount, due_day, starts_on, account_id, active, status_by_month, payments_by_month, created_at)
			 VALUES ('rec-1', 'Aluguel', 'moradia', 'expense', 10000, 5, '2026-01-01', 'acc-1', 1, '{"2026-01":"prevista"}', '{}', '2026-01-01T00:00:00.000Z')`
		);
		db.run(
			`INSERT INTO forecasts (id, name, amount, type, frequency, status_by_day, payments_by_day, amounts_by_day, excluded_dates, date, category, account_id)
			 VALUES ('fc-1', 'Extra', 2000, 'expense', 'once', '{"2026-01-06":"paga"}', '{}', '{}', '[]', '2026-01-06', 'lazer', 'acc-1')`
		);
		db.run(
			`INSERT INTO category_budgets (category, amount, updated_at)
			 VALUES ('mercado', 15000, '2026-01-01T00:00:00.000Z')`
		);
		db.close();

		expect(await run(['--file', file, 'settings', 'show'])).toBe(0);
		expect(lines.at(-1)).toBe('installments warn');
		const backups = (await readdir(dir)).filter((name) => name.startsWith('ledger.sqlite.bak-v18-'));
		expect(backups).toHaveLength(1);

		lines.length = 0;
		expect(await run(['--file', file, '--json', 'balance'])).toBe(0);
		expect(JSON.parse(lines.at(-1) ?? '{}')).toEqual({
			ok: true,
			data: { available: 95000, savings: 0, total: 95000 }
		});

		lines.length = 0;
		expect(await run(['--file', file, '--json', 'list'])).toBe(0);
		const listed = JSON.parse(lines.at(-1) ?? '{}') as {
			data: { transactions: Array<{ id: string; category: string }> };
		};
		expect(listed.data.transactions).toHaveLength(1);
		expect(listed.data.transactions[0]?.category).toBe('mercado');

		lines.length = 0;
		expect(await run(['--file', file, '--json', 'recurring', 'list'])).toBe(0);
		const recurring = JSON.parse(lines.at(-1) ?? '{}') as {
			data: { recurrings: Array<{ id: string; category: string; statusByMonth: Record<string, string> }> };
		};
		expect(recurring.data.recurrings[0]?.category).toBe('moradia');
		expect(recurring.data.recurrings[0]?.statusByMonth).toEqual({ '2026-01': 'expected' });

		lines.length = 0;
		expect(await run(['--file', file, '--json', 'forecast', 'list'])).toBe(0);
		const forecast = JSON.parse(lines.at(-1) ?? '{}') as {
			data: { forecasts: Array<{ id: string; category: string; statusByDay: Record<string, string> }> };
		};
		expect(forecast.data.forecasts[0]?.category).toBe('lazer');
		expect(forecast.data.forecasts[0]?.statusByDay).toEqual({ '2026-01-06': 'paid' });

		lines.length = 0;
		expect(await run(['--file', file, '--json', 'budget', 'list'])).toBe(0);
		const budget = JSON.parse(lines.at(-1) ?? '{}') as {
			data: { budgets: Array<{ category: string; amount: number; updatedAt?: string }> };
		};
		expect(budget.data.budgets).toEqual([
			{ category: 'mercado', amount: 15000, updatedAt: '2026-01-01T00:00:00.000Z' }
		]);

		lines.length = 0;
		expect(await run(['--file', file, '--json', 'export', '--to', target])).toBe(0);
		const exported = JSON.parse(lines.at(-1) ?? '{}') as {
			data: { path: string; version: number };
		};
		expect(exported.data.version).toBe(18);
	} finally {
		console.log = original;
		await rm(dir, { recursive: true, force: true });
	}
});
