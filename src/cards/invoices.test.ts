import { expect, test } from 'bun:test';
import type { Card } from '../model';
import { readInvoice } from '../sdk';
import { invoiceDueInMonth, previousMonth } from './invoices';

test('previousMonth crosses the year', () => {
	expect(previousMonth('2026-12')).toBe('2026-11');
	expect(previousMonth('2026-01')).toBe('2025-12');
	expect(previousMonth('2026-03')).toBe('2026-02');
});

test('exactly one candidate reference is due in the month', () => {
	const pairs: Array<[number, number]> = [
		[31, 8],
		[3, 10],
		[20, 2],
		[3, 3],
		[31, 31]
	];
	for (const [closingDay, dueDay] of pairs) {
		const card = makeCard(closingDay, dueDay);
		for (let index = 0; index < 24; index++) {
			const month = shiftMonth('2026-01', index);
			const dues = [month, previousMonth(month)].map((reference) =>
				readInvoice(card, [], reference, '2026-01-01').due.slice(0, 7)
			);
			expect(dues.filter((due) => due === month)).toHaveLength(1);
		}
	}
});

test('the invoice due in the month is not the open invoice of the next month', () => {
	const card = makeCard(31, 8);
	const invoice = invoiceDueInMonth(card, [], '2026-12', '2026-12-01');
	expect(invoice.reference).toBe('2026-11');
	expect(invoice.due).toBe('2026-12-08');
});

function makeCard(closingDay: number, dueDay: number): Card {
	return {
		id: 'card',
		name: 'Card',
		limit: 1000000,
		closingDay,
		dueDay,
		color: 'blue',
		active: true,
		createdAt: '2026-01-01T00:00:00.000Z'
	};
}

function shiftMonth(month: string, months: number): string {
	const [year, number] = month.split('-').map(Number);
	const index = year * 12 + (number - 1) + months;
	const shiftedYear = Math.floor(index / 12);
	const shiftedMonth = index - shiftedYear * 12 + 1;
	return `${shiftedYear}-${String(shiftedMonth).padStart(2, '0')}`;
}
