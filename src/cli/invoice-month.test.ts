import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SystemClock } from '../system-clock';
import { run } from './run';

test('overview uses the invoice due in the month when the card closes at the end', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-invoice-month-'));
	const file = join(dir, 'ledger.sqlite');
	const lines: string[] = [];
	const log = console.log;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	try {
		const cardId = await openCard(file, lines, 'Late', 31, 8);
		expect(await run(['--file', file, 'card', 'base', '--card', cardId, '--reference', '2026-11', '--amount', '100000'])).toBe(0);
		expect(await run(['--file', file, 'card', 'base', '--card', cardId, '--reference', '2026-12', '--amount', '5000'])).toBe(0);

		lines.length = 0;
		expect(await run(['--file', file, 'overview', '--month', '2026-12', '--json'])).toBe(0);
		const overview = JSON.parse(lines[0]) as {
			data: { cards: Array<{ invoice: number; due: string; used: number }> };
		};
		expect(overview.data.cards[0]).toEqual(
			expect.objectContaining({ invoice: 100000, due: '2026-12-08', used: 105000 })
		);

		lines.length = 0;
		expect(
			await run(['--file', file, 'card', 'invoice', '--card', cardId, '--reference', '2026-11', '--json'])
		).toBe(0);
		const invoice = JSON.parse(lines[0]) as { data: { balance: number; due: string } };
		expect(invoice.data).toEqual(expect.objectContaining({ balance: 100000, due: '2026-12-08' }));
	} finally {
		console.log = log;
		await rm(dir, { recursive: true, force: true });
	}
});

test('card list --with-usage uses the invoice due this month for a card that closes at the end', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-invoice-usage-'));
	const file = join(dir, 'ledger.sqlite');
	const lines: string[] = [];
	const log = console.log;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	try {
		const today = new SystemClock().today();
		const month = today.slice(0, 7);
		const previous = shiftMonth(month, -1);
		const cardId = await openCard(file, lines, 'Late', 31, 8);
		expect(await run(['--file', file, 'card', 'base', '--card', cardId, '--reference', previous, '--amount', '100000'])).toBe(0);
		expect(await run(['--file', file, 'card', 'base', '--card', cardId, '--reference', month, '--amount', '5000'])).toBe(0);

		lines.length = 0;
		expect(await run(['--file', file, 'card', 'list', '--with-usage', '--json'])).toBe(0);
		const listed = JSON.parse(lines[0]) as {
			data: {
				cards: Array<{ used: number; invoice: number; due: string; reference: string }>;
			};
		};
		expect(listed.data.cards[0]).toEqual(
			expect.objectContaining({
				used: 105000,
				invoice: 100000,
				due: `${month}-08`,
				reference: previous
			})
		);
	} finally {
		console.log = log;
		await rm(dir, { recursive: true, force: true });
	}
});

test('overview warns about an invoice of a card that closes at the end when it is due soon', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-invoice-alert-'));
	const file = join(dir, 'ledger.sqlite');
	const lines: string[] = [];
	const log = console.log;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	try {
		const today = new SystemClock().today();
		const month = today.slice(0, 7);
		const day = Number(today.slice(-2));
		const cardId = await openCard(file, lines, 'Late', 31, day);
		const previous = shiftMonth(month, -1);
		expect(await run(['--file', file, 'card', 'base', '--card', cardId, '--reference', previous, '--amount', '100000'])).toBe(0);

		lines.length = 0;
		expect(await run(['--file', file, 'overview', '--month', month, '--json'])).toBe(0);
		const overview = JSON.parse(lines[0]) as {
			data: {
				cards: Array<{ invoice: number; due: string }>;
				alerts: Array<{ code: string; name?: string; message: string }>;
			};
		};
		expect(overview.data.cards[0]).toEqual(
			expect.objectContaining({ invoice: 100000, due: today })
		);
		expect(overview.data.alerts).toContainEqual({
			code: 'invoice_due',
			name: 'Late',
			message: `vence ${today}`
		});
	} finally {
		console.log = log;
		await rm(dir, { recursive: true, force: true });
	}
});

test('a card that closes at the start keeps the invoice of the month', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-invoice-early-'));
	const file = join(dir, 'ledger.sqlite');
	const lines: string[] = [];
	const log = console.log;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	try {
		const cardId = await openCard(file, lines, 'Early', 3, 10);
		expect(await run(['--file', file, 'card', 'base', '--card', cardId, '--reference', '2026-12', '--amount', '7000'])).toBe(0);

		lines.length = 0;
		expect(await run(['--file', file, 'overview', '--month', '2026-12', '--json'])).toBe(0);
		const overview = JSON.parse(lines[0]) as {
			data: { month: string; cards: Array<{ invoice: number; due: string }> };
		};
		expect(overview.data.month).toBe('2026-12');
		expect(overview.data.cards[0]).toEqual(
			expect.objectContaining({ invoice: 7000, due: '2026-12-10' })
		);

		lines.length = 0;
		expect(
			await run(['--file', file, 'card', 'invoice', '--card', cardId, '--reference', '2026-12', '--json'])
		).toBe(0);
		const invoice = JSON.parse(lines[0]) as { data: { balance: number; due: string } };
		expect(overview.data.cards[0]?.invoice).toBe(invoice.data.balance);
		expect(overview.data.cards[0]?.due).toBe(invoice.data.due);
	} finally {
		console.log = log;
		await rm(dir, { recursive: true, force: true });
	}
});

async function openCard(
	file: string,
	lines: string[],
	name: string,
	closingDay: number,
	dueDay: number
): Promise<string> {
	expect(
		await run([
			'--file',
			file,
			'card',
			'open',
			'--name',
			name,
			'--limit',
			'1000000',
			'--closes',
			String(closingDay),
			'--due',
			String(dueDay),
			'--color',
			'blue'
		])
	).toBe(0);
	return lines.at(-1) ?? '';
}

function shiftMonth(month: string, months: number): string {
	const [year, number] = month.split('-').map(Number);
	const index = year * 12 + (number - 1) + months;
	const shiftedYear = Math.floor(index / 12);
	const shiftedMonth = index - shiftedYear * 12 + 1;
	return `${shiftedYear}-${String(shiftedMonth).padStart(2, '0')}`;
}
