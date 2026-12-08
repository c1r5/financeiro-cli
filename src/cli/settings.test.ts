import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from './run';

test('settings starts at 70/20/10 and rejects a split that is not 100', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-settings-'));
	const file = join(dir, 'ledger.sqlite');
	const lines: string[] = [];
	const errors: string[] = [];
	const log = console.log;
	const error = console.error;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	console.error = (...args: unknown[]) => {
		errors.push(args.map(String).join(' '));
	};
	try {
		expect(await run(['--file', file, 'settings', 'show'])).toBe(0);
		expect(lines.slice(-6)).toEqual([
			'currency BRL',
			'general 70',
			'debts 20',
			'reserve 10',
			'margin 10000',
			'installments block'
		]);
		expect(
			await run(['--file', file, 'settings', 'set', '--debts', '30', '--general', '60'])
		).toBe(0);
		expect(lines.slice(-6)).toEqual([
			'currency BRL',
			'general 60',
			'debts 30',
			'reserve 10',
			'margin 10000',
			'installments block'
		]);
		expect(await run(['--file', file, 'settings', 'set', '--installments', 'warn'])).toBe(0);
		expect(lines.at(-1)).toBe('installments warn');
		expect(await run(['--file', file, 'settings', 'set', '--installments', 'maybe'])).toBe(1);
		expect(errors.at(-1)).toBe('invalid installments: maybe');
		expect(await run(['--file', file, 'settings', 'set', '--reserve', '20'])).toBe(1);
		expect(errors.at(-1)).toBe('divisao_invalida');
		expect(await run(['--file', file, 'settings', 'show'])).toBe(0);
		expect(lines.slice(-6)).toEqual([
			'currency BRL',
			'general 60',
			'debts 30',
			'reserve 10',
			'margin 10000',
			'installments warn'
		]);
	} finally {
		console.log = log;
		console.error = error;
		await rm(dir, { recursive: true, force: true });
	}
});

test('banco antigo ganha a coluna de parcelamento com block', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-migrate-'));
	const file = join(dir, 'ledger.sqlite');
	const lines: string[] = [];
	const log = console.log;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	try {
		const db = new Database(file);
		db.run(`CREATE TABLE settings (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			currency TEXT NOT NULL,
			general INTEGER NOT NULL,
			debts INTEGER NOT NULL,
			reserve INTEGER NOT NULL,
			safety_margin INTEGER NOT NULL
		)`);
		db.run(
			`INSERT INTO settings (id, currency, general, debts, reserve, safety_margin)
			VALUES (1, 'BRL', 70, 20, 10, 10000)`
		);
		db.close();

		expect(await run(['--file', file, 'settings', 'show'])).toBe(0);
		expect(lines.at(-1)).toBe('installments block');
		const backups = (await readdir(dir)).filter((name) => name.includes('.bak-pre-installments-'));
		expect(backups).toHaveLength(1);
	} finally {
		console.log = log;
		await rm(dir, { recursive: true, force: true });
	}
});
