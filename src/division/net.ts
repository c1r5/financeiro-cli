import {
	avancarMes,
	dataUtc,
	diasNoMes
} from 'financeiro-sdk';
import type { Account, Card, Forecast, Recurring, Transaction } from '../model';
import { monthDebtLines } from '../sdk';

export interface NetDebtLine {
	id: string;
	kind: 'payable' | 'paid';
	date: string;
	amount: number;
	description: string;
}

export interface CycleDebts {
	total: number;
	ceiling: number;
	excess: number;
	lines: NetDebtLine[];
}

export interface CycleReserve {
	contributed: number;
	ceiling: number;
	excess: number;
}

export interface CycleWindow {
	start: string;
	end: string;
}

export function debtsInCycle(input: {
	recurrings: Recurring[];
	forecasts: Forecast[];
	cards: Card[];
	transactions: Transaction[];
	income: number;
	percent: number;
	window: CycleWindow;
	today: string;
}): CycleDebts {
	const lines: NetDebtLine[] = [];
	const seen = new Set<string>();
	for (const month of monthsBetween(input.window.start, input.window.end)) {
		const [year, number] = month.split('-').map(Number);
		for (const line of monthDebtLines({
			recurrings: input.recurrings,
			forecasts: input.forecasts,
			cards: input.cards,
			transactions: input.transactions,
			month: number,
			year,
			today: input.today
		})) {
			if (line.date < input.window.start || line.date > input.window.end) continue;
			// Um pagamento vinculado vale uma vez só, mesmo quando o mês civil da
			// recorrência e a data do pagamento caem em meses diferentes.
			const key = line.paymentId ?? line.fingerprint;
			if (seen.has(key)) continue;
			seen.add(key);
			lines.push({
				id: line.reference,
				kind: line.kind,
				date: line.date,
				amount: line.amount,
				description: line.description
			});
		}
	}
	// A fatura em aberto entra pelo saldo restante; o pagamento entra pelo que
	// já saiu. Juntos, somam o gasto da fatura uma vez só e o total não cai no
	// dia do pagamento.
	for (const transaction of input.transactions) {
		if (transaction.type !== 'invoice-payment') continue;
		if (transaction.date < input.window.start || transaction.date > input.window.end) continue;
		if (seen.has(transaction.id)) continue;
		seen.add(transaction.id);
		lines.push({
			id: transaction.id,
			kind: 'paid',
			date: transaction.date,
			amount: transaction.amount,
			description: transaction.description
		});
	}
	lines.sort(byDateThenId);
	const total = lines.reduce((sum, line) => sum + line.amount, 0);
	const ceiling = bucket(input.income, input.percent);
	return { total, ceiling, excess: excessOf(total, ceiling, input.income), lines };
}

export function reserveInCycle(input: {
	accounts: Account[];
	transactions: Transaction[];
	income: number;
	percent: number;
	window: CycleWindow;
}): CycleReserve {
	const reserveIds = new Set(
		input.accounts
			.filter((account) => account.type === 'savings' && account.category === 'reserve')
			.map((account) => account.id)
	);
	let contributed = 0;
	for (const transaction of input.transactions) {
		if (transaction.type !== 'transfer') continue;
		if (!transaction.destinationAccountId) continue;
		if (!reserveIds.has(transaction.destinationAccountId)) continue;
		if (transaction.date < input.window.start || transaction.date > input.window.end) continue;
		contributed += transaction.amount;
	}
	const ceiling = bucket(input.income, input.percent);
	return { contributed, ceiling, excess: excessOf(contributed, ceiling, input.income) };
}

export function bucket(income: number, percent: number): number {
	return Math.round((income * percent) / 100);
}

export function excessOf(total: number, ceiling: number, income: number): number {
	if (income <= 0) return 0;
	return Math.max(0, total - ceiling);
}

export function monthsBetween(start: string, end: string): string[] {
	const first = start.slice(0, 7);
	const last = end.slice(0, 7);
	const months: string[] = [];
	let cursor = first;
	while (cursor <= last && months.length < 1200) {
		months.push(cursor);
		cursor = avancarMes(cursor, 1);
	}
	return months;
}

export function lastDayOfMonth(month: string): string {
	const [year, number] = month.split('-').map(Number);
	return dataUtc(year, number, diasNoMes(year, number));
}

function byDateThenId(left: NetDebtLine, right: NetDebtLine): number {
	if (left.date < right.date) return -1;
	if (left.date > right.date) return 1;
	if (left.id < right.id) return -1;
	if (left.id > right.id) return 1;
	return 0;
}
