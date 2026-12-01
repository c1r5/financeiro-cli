import type { Card, Invoice, Transaction } from '../model';
import { readInvoice } from '../sdk';

/**
 * Fatura cujo vencimento cai no mês pedido (`YYYY-MM`).
 *
 * O SDK vence a fatura da referência no mesmo mês quando o dia de vencimento
 * passa o de fechamento, e no mês seguinte quando não passa. Por isso as
 * referências do mês e do mês anterior bastam: cada referência vence num mês,
 * então no máximo uma das duas vence no mês pedido. A fatura aberta do mês
 * corrente pode vencer no mês seguinte e não entra no total do mês.
 */
export function invoiceDueInMonth(
	card: Card,
	transactions: Transaction[],
	month: string,
	today: string
): Invoice {
	const candidates = [month, previousMonth(month)]
		.map((reference) => readInvoice(card, transactions, reference, today))
		.filter((invoice) => invoice.due.slice(0, 7) === month);
	return candidates[0] ?? readInvoice(card, transactions, month, today);
}

export function previousMonth(month: string): string {
	const [year, number] = month.split('-').map(Number);
	const index = year * 12 + (number - 1) - 1;
	const previousYear = Math.floor(index / 12);
	const previousNumber = index - previousYear * 12 + 1;
	return `${previousYear}-${String(previousNumber).padStart(2, '0')}`;
}
