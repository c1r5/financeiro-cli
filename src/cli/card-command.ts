import { CardRepository } from '../cards/cards';
import { invoiceDueInMonth } from '../cards/invoices';
import type { SqliteLedgerRepository } from '../ledger/sqlite-ledger-repository';
import type { Card, Invoice } from '../model';
import {
	createCard,
	installmentOnCard,
	invoiceBase,
	payInvoice,
	purchaseOnCard,
	readInvoice,
	summarizeCard
} from '../sdk';
import type { Transaction } from '../model';
import type { SystemClock } from '../system-clock';
import type { UuidGenerator } from '../uuid-generator';
import { SettingsRepository } from '../settings/settings';
import { takeBoolean, type Reply } from './output';
import { recordLines } from './record';
import { transactionCategory } from './vocabulary';

export async function runCard(
	args: string[],
	file: string,
	ledger: SqliteLedgerRepository,
	clock: SystemClock,
	ids: UuidGenerator,
	reply: Reply
): Promise<void> {
	const action = args[1];
	const flags = args.slice(2);
	const cards = new CardRepository(file);
	const settings = new SettingsRepository(file);
	try {
		if (action === 'list') {
			const withUsage = takeBoolean(flags, '--with-usage');
			if (!withUsage) {
				const listed = cards.list().map(cardData);
				reply(recordLines(listed), { cards: listed });
				return;
			}
			const transactions = await ledger.listTransactions();
			const today = clock.today();
			const month = today.slice(0, 7);
			const listed = cards.list().map((card) => {
				const summary = summarizeCard(card, transactions, today);
				const invoice = invoiceDueInMonth(card, transactions, month, today);
				return {
					...cardData(card),
					used: summary.used,
					available: summary.available,
					invoice: invoice.balance,
					due: invoice.due,
					reference: invoice.reference
				};
			});
			reply(recordLines(listed), { cards: listed });
			return;
		}
		if (action === 'open') {
			const card = createCard({
				id: ids.newId(),
				createdAt: clock.now(),
				name: required(flags, '--name'),
				limit: cents(required(flags, '--limit')),
				closingDay: cents(required(flags, '--closes')),
				dueDay: cents(required(flags, '--due')),
				color: required(flags, '--color')
			});
			cards.save(card);
			reply([card.id], { id: card.id });
			return;
		}
		const card = cards.find(required(flags, '--card'));
		if (action === 'base') {
			const transaction = invoiceBase({
				id: ids.newId(),
				createdAt: clock.now(),
				card,
				reference: required(flags, '--reference'),
				amount: cents(required(flags, '--amount'))
			});
			await ledger.insertTransaction(transaction);
			reply([transaction.id], { id: transaction.id });
			return;
		}
		if (action === 'purchase') {
			const transaction = purchaseOnCard({
				id: ids.newId(),
				createdAt: clock.now(),
				card,
				date: required(flags, '--date'),
				description: required(flags, '--description'),
				amount: cents(required(flags, '--amount')),
				category: transactionCategory(required(flags, '--category'))
			});
			await ledger.insertTransaction(transaction);
			reply([transaction.id], { id: transaction.id });
			return;
		}
		if (action === 'installment') {
			const count = cents(required(flags, '--count'));
			const force = takeBoolean(flags, '--force');
			const policy = settings.read().installments ?? 'block';
			const parcelIds = Array.from({ length: count }, () => ids.newId());
			const parcels = installmentOnCard({
				groupId: ids.newId(),
				ids: parcelIds,
				createdAt: clock.now(),
				card,
				date: required(flags, '--date'),
				description: required(flags, '--description'),
				amount: cents(required(flags, '--amount')),
				count,
				category: transactionCategory(required(flags, '--category'))
			});
			const impact = installmentImpact(parcels);
			if (policy === 'block' && !force) {
				throw new Error('installments_blocked');
			}
			for (const parcel of parcels) await ledger.insertTransaction(parcel);
			reply(
				[
					...parcels.map((parcel) => `${parcel.id} ${parcel.amount}`),
					`impact ${impact.total} ${impact.months.length} ${impact.dailyCost}`
				],
				{
					parcels: parcels.map((parcel) => ({ id: parcel.id, amount: parcel.amount })),
					impact,
					policy
				}
			);
			return;
		}
		if (action === 'invoice') {
			const invoice = readInvoice(
				card,
				await ledger.listTransactions(),
				required(flags, '--reference'),
				clock.today()
			);
			reply(formatInvoice(invoice), invoice);
			return;
		}
		if (action === 'pay') {
			const transaction = payInvoice({
				id: ids.newId(),
				createdAt: clock.now(),
				card,
				accountId: required(flags, '--account'),
				date: required(flags, '--date'),
				amount: cents(required(flags, '--amount')),
				reference: required(flags, '--reference')
			});
			await ledger.insertTransaction(transaction);
			reply([`${transaction.id} ${transaction.type}`], {
				id: transaction.id,
				type: transaction.type
			});
			return;
		}
		if (action === 'summary') {
			const summary = summarizeCard(card, await ledger.listTransactions(), clock.today());
			reply(
				[
					`used ${summary.used}`,
					`available ${summary.available}`,
					`reference ${summary.reference}`
				],
				summary
			);
			return;
		}
		throw new Error(`unknown card command: ${action}`);
	} finally {
		cards.close();
		settings.close();
	}
}

function cardData(card: Card): Record<string, unknown> {
	return {
		id: card.id,
		name: card.name,
		limit: card.limit,
		closingDay: card.closingDay,
		dueDay: card.dueDay,
		color: card.color,
		active: card.active,
		createdAt: card.createdAt
	};
}

function formatInvoice(invoice: Invoice): string[] {
	const lines = [
		`reference ${invoice.reference}`,
		`balance ${invoice.balance}`,
		`closed ${invoice.closed}`,
		`due ${invoice.due}`
	];
	if (invoice.expected !== undefined) lines.push(`expected ${invoice.expected}`);
	return lines;
}

function option(args: string[], name: string): string | undefined {
	const index = args.indexOf(name);
	if (index === -1) return undefined;
	const value = args[index + 1];
	if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${name}`);
	return value;
}

function required(args: string[], name: string): string {
	const value = option(args, name);
	if (value === undefined) throw new Error(`missing ${name}`);
	return value;
}

function cents(value: string): number {
	if (!/^-?\d+$/.test(value)) throw new Error(`invalid amount: ${value}`);
	return Number(value);
}

/**
 * Impacto de um parcelamento: em que faturas ele encosta e quanto sai do
 * limite diário. O custo por dia usa 31 dias como referência de ciclo, a mesma
 * régua da regra de R$ 100 = R$ 3,20/dia.
 */
export function installmentImpact(parcels: Transaction[]): {
	total: number;
	months: Array<{ reference: string; amount: number }>;
	dailyCost: number;
	days: number;
} {
	const MONTH = new Map<string, number>();
	const total = parcels.reduce((sum, parcel) => sum + parcel.amount, 0);
	for (const parcel of parcels) {
		const reference = parcel.invoiceReference ?? '';
		MONTH.set(reference, (MONTH.get(reference) ?? 0) + parcel.amount);
	}
	const months = [...MONTH.entries()]
		.sort((left, right) => (left[0] < right[0] ? -1 : 1))
		.map(([reference, amount]) => ({ reference, amount }));
	const days = 31;
	return { total, months, dailyCost: Math.ceil(total / days), days };
}
