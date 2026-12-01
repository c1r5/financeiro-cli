import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SystemClock } from '../system-clock';
import { run } from './run';

test('projection keeps every day and can stop early or drop a day without events', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-tokens-projection-'));
	const file = join(dir, 'ledger.sqlite');
	const lines: string[] = [];
	const log = console.log;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	try {
		const today = new SystemClock().today();
		const dueDay = String(Number(today.slice(-2)));
		expect(
			await run([
				'--file',
				file,
				'account',
				'open',
				'--type',
				'checking',
				'--name',
				'Cash',
				'--balance',
				'100000'
			])
		).toBe(0);
		const accountId = lines.at(-1) ?? '';
		expect(
			await run([
				'--file',
				file,
				'recurring',
				'add',
				'--type',
				'expense',
				'--name',
				'Rent',
				'--amount',
				'1000',
				'--day',
				dueDay,
				'--start',
				'2020-01-01',
				'--account',
				accountId,
				'--category',
				'moradia'
			])
		).toBe(0);

		lines.length = 0;
		expect(await run(['--file', file, 'projection', 'show', '--days', '5'])).toBe(0);
		const full = lines.slice();
		const dayLines = full.filter((line) => /^\d{4}-\d{2}-\d{2} /.test(line));
		expect(dayLines[0]).toBe(`${today} 99000 Rent`);
		expect(dayLines.at(-1)).toBe(`${shiftDate(today, 5)} 99000 -`);
		expect(full.at(-1)).toMatch(/^daily-limit /);
		expect(dayLines.slice(1).every((line) => line.endsWith(' -'))).toBe(true);

		lines.length = 0;
		expect(
			await run(['--file', file, 'projection', 'show', '--days', '5', '--changes-only', '--json'])
		).toBe(0);
		const changed = JSON.parse(lines[0]) as {
			ok: boolean;
			data: { days: Array<{ date: string; balance: number; events: string[] }>; dailyLimit: number };
		};
		expect(changed.ok).toBe(true);
		expect(changed.data.days.every((day) => day.events.length > 0)).toBe(true);
		expect(changed.data.days[0]).toEqual({ date: today, balance: 99000, events: ['Rent'] });
		expect(changed.data.dailyLimit).toBe(Number(full.at(-1)?.slice('daily-limit '.length)));

		lines.length = 0;
		expect(await run(['--file', file, 'projection', 'show', '--until', today])).toBe(0);
		expect(lines[0]).toBe(`${today} 99000 Rent`);
		expect(lines).toHaveLength(2);
		expect(lines[1]).toMatch(/^daily-limit /);

		lines.length = 0;
		expect(
			await run(['--file', file, 'projection', 'show', '--days', '5', '--until', today])
		).toBe(0);
		expect(lines[0]).toBe(`${today} 99000 Rent`);
		expect(lines).toHaveLength(2);

		lines.length = 0;
		expect(await run(['--file', file, 'projection', 'show', '--json'])).toBe(1);
		expect(JSON.parse(lines[0])).toEqual({
			ok: false,
			error: { code: 'missing_flag', message: 'missing --days' }
		});
	} finally {
		console.log = log;
		await rm(dir, { recursive: true, force: true });
	}
});

function shiftDate(iso: string, days: number): string {
	const [year, month, day] = iso.split('-').map(Number);
	const shifted = new Date(Date.UTC(year, month - 1, day + days));
	const nextMonth = String(shifted.getUTCMonth() + 1).padStart(2, '0');
	const nextDay = String(shifted.getUTCDate()).padStart(2, '0');
	return `${shifted.getUTCFullYear()}-${nextMonth}-${nextDay}`;
}
