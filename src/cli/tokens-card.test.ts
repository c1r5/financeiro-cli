import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SystemClock } from '../system-clock';
import { run } from './run';

test('card list stays the same and --with-usage matches the invoice due this month', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-tokens-card-'));
	const file = join(dir, 'ledger.sqlite');
	const lines: string[] = [];
	const log = console.log;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	try {
		const today = new SystemClock().today();
		const month = today.slice(0, 7);
		expect(
			await run([
				'--file',
				file,
				'card',
				'open',
				'--name',
				'Itau',
				'--limit',
				'100000',
				'--closes',
				'3',
				'--due',
				'10',
				'--color',
				'blue'
			])
		).toBe(0);
		const cardId = lines.at(-1) ?? '';
		expect(
			await run([
				'--file',
				file,
				'card',
				'purchase',
				'--card',
				cardId,
				'--amount',
				'95000',
				'--date',
				today,
				'--description',
				'Market',
				'--category',
				'mercado'
			])
		).toBe(0);

		lines.length = 0;
		expect(await run(['--file', file, 'card', 'list', '--json'])).toBe(0);
		const plain = JSON.parse(lines[0]) as { data: { cards: Array<Record<string, unknown>> } };
		expect(plain.data.cards).toHaveLength(1);
		expect(plain.data.cards[0]?.name).toBe('Itau');
		expect(plain.data.cards[0]).not.toHaveProperty('used');
		expect(plain.data.cards[0]).not.toHaveProperty('invoice');

		lines.length = 0;
		expect(await run(['--file', file, 'card', 'summary', '--card', cardId, '--json'])).toBe(0);
		const summary = JSON.parse(lines[0]) as {
			data: { used: number; available: number; reference: string };
		};

		lines.length = 0;
		expect(
			await run([
				'--file',
				file,
				'card',
				'invoice',
				'--card',
				cardId,
				'--reference',
				month,
				'--json'
			])
		).toBe(0);
		const invoice = JSON.parse(lines[0]) as { data: { balance: number; due: string } };

		lines.length = 0;
		expect(await run(['--file', file, 'card', 'list', '--with-usage', '--json'])).toBe(0);
		const rich = JSON.parse(lines[0]) as {
			data: {
				cards: Array<{
					id: string;
					name: string;
					used: number;
					available: number;
					invoice: number;
					due: string;
					reference: string;
				}>;
			};
		};
		expect(rich.data.cards).toEqual([
			expect.objectContaining({
				id: cardId,
				name: 'Itau',
				limit: 100000,
				closingDay: 3,
				used: summary.data.used,
				available: summary.data.available,
				invoice: invoice.data.balance,
				due: invoice.data.due,
				reference: month
			})
		]);
		expect(summary.data.used).toBe(95000);
		expect(summary.data.available).toBe(5000);

		lines.length = 0;
		expect(await run(['--file', file, 'card', 'list', '--with-usage'])).toBe(0);
		expect(lines).toContain(`used ${summary.data.used}`);
		expect(lines).toContain(`invoice ${invoice.data.balance}`);
		expect(lines).toContain(`due ${invoice.data.due}`);
	} finally {
		console.log = log;
		await rm(dir, { recursive: true, force: true });
	}
});
