import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStorage } from '../storage';
import { SystemClock } from '../system-clock';
import { run } from './run';

test('recurring pay and forecast pay record the real payment date and expose it in lists', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-paid-on-'));
	const file = join(dir, 'ledger.sqlite');
	const lines: string[] = [];
	const log = console.log;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	const invoke = async (args: string[]): Promise<number> => {
		lines.length = 0;
		return run(['--file', file, ...args]);
	};
	try {
		expect(await invoke(['account', 'open', '--type', 'checking', '--name', 'Cash', '--balance', '100000'])).toBe(0);
		const accountId = lines.at(-1) ?? '';
		const today = new SystemClock().today();
		const [year, monthNumber] = today.slice(0, 7).split('-').map(Number);
		const futureYear = monthNumber === 12 ? year + 1 : year;
		const futureMonth = monthNumber === 12 ? 1 : monthNumber + 1;
		const future = `${futureYear}-${String(futureMonth).padStart(2, '0')}-10`;
		const current = today.slice(0, 7);
		const currentDay = Number(today.slice(-2));
		const payDay = currentDay >= 2 ? 1 : 1;
		const early = `${current}-${String(payDay).padStart(2, '0')}`;
		const occurrence = `${current}-15`;
		const started = `${year - 1}-01-01`;

		expect(
			await invoke([
				'recurring',
				'add',
				'--type',
				'expense',
				'--name',
				'Aluguel',
				'--amount',
				'250000',
				'--day',
				'15',
				'--start',
				started,
				'--account',
				accountId,
				'--category',
				'moradia'
			])
		).toBe(0);
		const recurringId = lines.at(-1) ?? '';

		expect(
			await invoke([
				'recurring',
				'pay',
				'--json=v1',
				'--id',
				recurringId,
				'--month',
				current,
				'--date',
				early
			])
		).toBe(0);
		const paid = JSON.parse(lines[0] ?? '{}') as {
			ok: boolean;
			version?: string;
			data: { id: string; date: string; occurrenceDate: string; month: string };
		};
		expect(paid).toEqual({
			ok: true,
			version: 'v1',
			data: { id: expect.any(String), date: early, occurrenceDate: occurrence, month: current }
		});

		let storage = await openStorage(file);
		try {
			const recurring = await storage.recurrings.find(recurringId);
			expect(recurring?.statusByMonth[current]).toBe('paid');
			expect(recurring?.paymentsByMonth?.[current]).toBe(paid.data.id);
			expect(recurring?.paidOnByMonth?.[current]).toBe(early);
			const transaction = (await storage.ledger.listTransactions()).find(
				(row) => row.id === paid.data.id
			);
			expect(transaction?.date).toBe(early);
		} finally {
			await storage.close();
		}

		expect(await invoke(['recurring', 'list', '--json'])).toBe(0);
		const listedWithout = JSON.parse(lines[0] ?? '{}') as {
			data: { recurrings: Array<Record<string, unknown>> };
		};
		expect(listedWithout.data.recurrings[0]).not.toHaveProperty('paidOnByMonth');

		expect(await invoke(['recurring', 'list', '--with-paid-on', '--json=v1'])).toBe(0);
		const listedWith = JSON.parse(lines[0] ?? '{}') as {
			version?: string;
			data: { recurrings: Array<Record<string, unknown>> };
		};
		expect(listedWith.version).toBe('v1');
		expect(listedWith.data.recurrings[0]?.paidOnByMonth).toEqual({ [current]: early });

		const secondMonth = shiftMonth(current, 1);
		expect(
			await invoke([
				'recurring',
				'pay',
				'--json',
				'--id',
				recurringId,
				'--month',
				secondMonth,
				'--date',
				future
			])
		).toBe(1);
		expect(JSON.parse(lines[0] ?? '{}')).toEqual({
			ok: false,
			error: { code: 'invalid_value', message: 'future payment date' }
		});

		expect(
			await invoke([
				'recurring',
				'pay',
				'--json',
				'--id',
				recurringId,
				'--month',
				current,
				'--date',
				`${year - 2}-12-31`
			])
		).toBe(1);
		expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({
			ok: false,
			error: { code: 'invalid_value' }
		});

		expect(await invoke(['recurring', 'revert', '--id', recurringId, '--month', current])).toBe(0);
		expect(
			await invoke(['recurring', 'pay', '--id', recurringId, '--month', current, '--json'])
		).toBe(0);
		expect(JSON.parse(lines[0] ?? '{}')).toEqual({
			ok: true,
			data: { id: expect.any(String), date: occurrence, occurrenceDate: occurrence, month: current }
		});

		expect(
			await invoke(['recurring', 'pay', '--id', recurringId, '--month', current])
		).toBe(0);
		expect(lines.at(-1)).toMatch(/^[0-9a-f-]{36}$/);

		const weekday = civilWeekday(`${current}-10`);
		expect(
			await invoke([
				'forecast',
				'add',
				'--type',
				'expense',
				'--frequency',
				'daily',
				'--name',
				'Transporte',
				'--amount',
				'1500',
				'--date',
				`${current}-01`,
				'--category',
				'transporte',
				'--account',
				accountId,
				'--weekdays',
				String(weekday)
			])
		).toBe(0);
		const forecastId = lines.at(-1) ?? '';
		const forecastOccurrence = `${current}-10`;

		expect(
			await invoke([
				'forecast',
				'pay',
				'--json=v1',
				'--id',
				forecastId,
				'--date',
				forecastOccurrence,
				'--paid-on',
				early
			])
		).toBe(0);
		const forecastPaid = JSON.parse(lines[0] ?? '{}') as {
			ok: boolean;
			version?: string;
			data: { id: string; date: string; occurrenceDate: string; paidOn: string };
		};
		expect(forecastPaid).toEqual({
			ok: true,
			version: 'v1',
			data: {
				id: expect.any(String),
				date: early,
				occurrenceDate: forecastOccurrence,
				paidOn: early
			}
		});

		storage = await openStorage(file);
		try {
			const forecast = await storage.forecasts.find(forecastId);
			expect(forecast?.statusByDay?.[forecastOccurrence]).toBe('paid');
			expect(forecast?.paymentsByDay?.[forecastOccurrence]).toBe(forecastPaid.data.id);
			expect(forecast?.paidOnByDay?.[forecastOccurrence]).toBe(early);
			const transaction = (await storage.ledger.listTransactions()).find(
				(row) => row.id === forecastPaid.data.id
			);
			expect(transaction?.date).toBe(early);
		} finally {
			await storage.close();
		}

		expect(await invoke(['forecast', 'list', '--json'])).toBe(0);
		const forecastWithout = JSON.parse(lines[0] ?? '{}') as {
			data: { forecasts: Array<Record<string, unknown>> };
		};
		expect(forecastWithout.data.forecasts[0]).not.toHaveProperty('paidOnByDay');

		expect(await invoke(['forecast', 'list', '--with-paid-on', '--json'])).toBe(0);
		const forecastWith = JSON.parse(lines[0] ?? '{}') as {
			data: { forecasts: Array<Record<string, unknown>> };
		};
		expect(forecastWith.data.forecasts[0]?.paidOnByDay).toEqual({ [forecastOccurrence]: early });

		expect(
			await invoke([
				'forecast',
				'pay',
				'--json',
				'--id',
				forecastId,
				'--date',
				forecastOccurrence,
				'--paid-on',
				future
			])
		).toBe(1);
		expect(JSON.parse(lines[0] ?? '{}')).toEqual({
			ok: false,
			error: { code: 'invalid_value', message: 'future payment date' }
		});

		expect(
			await invoke([
				'forecast',
				'pay',
				'--json',
				'--id',
				forecastId,
				'--date',
				forecastOccurrence,
				'--paid-on',
				`${year - 1}-12-31`
			])
		).toBe(1);
		expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({
			ok: false,
			error: { code: 'invalid_value' }
		});

		expect(
			await invoke([
				'forecast',
				'pay',
				'--id',
				forecastId,
				'--date',
				forecastOccurrence
			])
		).toBe(0);
		expect(lines.at(-1)).toMatch(/^[0-9a-f-]{36}$/);
	} finally {
		console.log = log;
		await rm(dir, { recursive: true, force: true });
	}
});

test('legacy paid entries without recorded paid-on dates return empty maps', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-paid-on-legacy-'));
	const file = join(dir, 'ledger.sqlite');
	const lines: string[] = [];
	const log = console.log;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	const invoke = async (args: string[]): Promise<number> => {
		lines.length = 0;
		return run(['--file', file, ...args]);
	};
	try {
		expect(
			await invoke([
				'account', 'open', '--type', 'checking', '--name', 'Cash', '--balance', '100000'
			])
		).toBe(0);
		const accountId = lines.at(-1) ?? '';
		expect(
			await invoke([
				'recurring', 'add', '--type', 'expense', '--name', 'Aluguel', '--amount', '1000',
				'--day', '5', '--start', '2026-01-01', '--account', accountId, '--category', 'moradia'
			])
		).toBe(0);
		const recurringId = lines.at(-1) ?? '';
		expect(
			await invoke([
				'forecast', 'add', '--type', 'expense', '--frequency', 'daily', '--name', 'Onibus',
				'--amount', '500', '--date', '2026-01-01', '--category', 'transporte',
				'--account', accountId, '--weekdays', '0,1,2,3,4,5,6'
			])
		).toBe(0);
		const forecastId = lines.at(-1) ?? '';
		const db = new Database(file);
		db.run(
			`UPDATE recurrings SET status_by_month = '{"2026-01":"paid"}',
			 payments_by_month = '{"2026-01":"tx-legacy"}', paid_on_by_month = '{}' WHERE id = ?`,
			[recurringId]
		);
		db.run(
			`UPDATE forecasts SET status_by_day = '{"2026-01-05":"paid"}',
			 payments_by_day = '{"2026-01-05":"tx-legacy"}', paid_on_by_day = '{}' WHERE id = ?`,
			[forecastId]
		);
		db.close();

		expect(await invoke(['recurring', 'list', '--with-paid-on', '--json=v1'])).toBe(0);
		const recurring = JSON.parse(lines[0] ?? '{}') as {
			data: { recurrings: Array<{ id: string; statusByMonth: Record<string, string>; paidOnByMonth: Record<string, string> }> };
		};
		const storedRecurring = recurring.data.recurrings.find((row) => row.id === recurringId);
		expect(storedRecurring?.statusByMonth).toEqual({ '2026-01': 'paid' });
		expect(storedRecurring?.paidOnByMonth).toEqual({});

		expect(await invoke(['forecast', 'list', '--with-paid-on', '--json=v1'])).toBe(0);
		const forecast = JSON.parse(lines[0] ?? '{}') as {
			data: { forecasts: Array<{ id: string; statusByDay: Record<string, string>; paidOnByDay: Record<string, string> }> };
		};
		const storedForecast = forecast.data.forecasts.find((row) => row.id === forecastId);
		expect(storedForecast?.statusByDay).toEqual({ '2026-01-05': 'paid' });
		expect(storedForecast?.paidOnByDay).toEqual({});
	} finally {
		console.log = log;
		await rm(dir, { recursive: true, force: true });
	}
});

function shiftMonth(month: string, delta: number): string {
	const [year, monthNumber] = month.split('-').map(Number);
	const index = year * 12 + (monthNumber - 1) + delta;
	const nextYear = Math.floor(index / 12);
	const nextMonth = index - nextYear * 12;
	return `${nextYear}-${String(nextMonth + 1).padStart(2, '0')}`;
}

function civilWeekday(iso: string): number {
	const [year, month, day] = iso.split('-').map(Number);
	return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}
