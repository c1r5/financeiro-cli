import { generateInvoice, generateSummary, type Card, type Transaction } from 'financeiro-sdk';

export interface LegacyInvoice {
	reference: string;
	balance: number;
	closed: boolean;
	due: string;
	expected?: number;
}

export interface LegacyCardSummary {
	used: number;
	available: number;
	reference: string;
}

export function readInvoice(
	card: Card,
	transactions: Transaction[],
	reference: string,
	today: string
): LegacyInvoice {
	const invoice = generateInvoice(card, transactions, reference, today);
	const result: LegacyInvoice = {
		reference: invoice.reference,
		balance: invoice.balance,
		closed: invoice.closed,
		due: invoice.dueDate
	};
	if (invoice.expectedAmount !== undefined) result.expected = invoice.expectedAmount;
	return result;
}

export function invoiceDueInMonth(
	card: Card,
	transactions: Transaction[],
	month: string,
	today: string
): LegacyInvoice {
	const candidates = [month, previousMonth(month)]
		.map((reference) => readInvoice(card, transactions, reference, today))
		.filter((invoice) => invoice.due.slice(0, 7) === month);
	return candidates[0] ?? readInvoice(card, transactions, month, today);
}

export function summarizeCard(
	card: Card,
	transactions: Transaction[],
	today: string
): LegacyCardSummary {
	const summary = generateSummary(card, transactions, today);
	return {
		used: summary.usedLimit,
		available: summary.availableLimit,
		reference: summary.currentInvoice.reference
	};
}

export function previousMonth(month: string): string {
	const [year, number] = month.split('-').map(Number);
	const index = year * 12 + (number - 1) - 1;
	const previousYear = Math.floor(index / 12);
	const previousNumber = index - previousYear * 12 + 1;
	return `${previousYear}-${String(previousNumber).padStart(2, '0')}`;
}
