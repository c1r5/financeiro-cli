import {
	createBaseValue,
	createCard,
	payInvoice,
	registerInstallmentPurchase,
	registerPurchase,
	type Card,
	type Transaction
} from 'financeiro-sdk';
import type { Storage } from 'financeiro-sdk/sqlite';
import { loadCatalog, resolveCategoryForWrite } from '../categories/catalog';
import { flatOrDefault } from '../settings';
import type { SystemClock } from '../system-clock';
import type { UuidGenerator } from '../uuid-generator';
import { invoiceDueInMonth, readInvoice, summarizeCard, type LegacyInvoice } from './card-view';
import { resolveCycleWindow } from './daily-view';
import { ensureNoFlags, takeBoolean, takeOption as option, type Reply } from './output';
import { recordLines } from './record';

export async function runCard(
	args: string[],
	storage: Storage,
	clock: SystemClock,
	ids: UuidGenerator,
	reply: Reply
): Promise<void> {
	const action = args[1];
	const flags = args.slice(2);
	if (action === 'list') {
		const withUsage = takeBoolean(flags, '--with-usage');
		ensureNoFlags(flags);
		const cards = await storage.cards.list();
		if (!withUsage) {
			const listed = cards.map(cardData);
			reply(recordLines(listed), { cards: listed });
			return;
		}
		const transactions = await storage.ledger.listTransactions();
		const today = clock.today();
		const month = today.slice(0, 7);
		const listed = cards.map((card) => {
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
		const name = required(flags, '--name');
		const limit = cents(required(flags, '--limit'));
		const closingDay = cents(required(flags, '--closes'));
		const dueDay = cents(required(flags, '--due'));
		const color = required(flags, '--color');
		ensureNoFlags(flags);
		const card = createCard({
			id: ids.newId(),
			createdAt: clock.now(),
			name,
			limit,
			closingDay,
			dueDay,
			color
		});
		await storage.cards.save(card);
		reply([card.id], { id: card.id });
		return;
	}
	if (action === 'base') {
		const cardId = required(flags, '--card');
		const reference = required(flags, '--reference');
		const amount = cents(required(flags, '--amount'));
		ensureNoFlags(flags);
		const card = await findCard(storage, cardId);
		const transaction = createBaseValue({
			id: ids.newId(),
			createdAt: clock.now(),
			card,
			reference,
			amount
		});
		await storage.ledger.insertTransaction(transaction);
		reply([transaction.id], { id: transaction.id });
		return;
	}
	if (action === 'purchase') {
		const cardId = required(flags, '--card');
		const category = required(flags, '--category');
		const date = required(flags, '--date');
		const description = required(flags, '--description');
		const amount = cents(required(flags, '--amount'));
		ensureNoFlags(flags);
		const card = await findCard(storage, cardId);
		const catalog = await loadCatalog(storage);
		const resolved = resolveCategoryForWrite(category, catalog, 'expense');
		const transaction = registerPurchase({
			id: ids.newId(),
			createdAt: clock.now(),
			card,
			date,
			description,
			amount,
			category: resolved.category,
			catalog: resolved.catalog
		});
		await storage.ledger.insertTransaction(transaction);
		reply([transaction.id], { id: transaction.id });
		return;
	}
	if (action === 'installment') {
		const cardId = required(flags, '--card');
		const count = cents(required(flags, '--count'));
		const force = takeBoolean(flags, '--force');
		const date = required(flags, '--date');
		const category = required(flags, '--category');
		const description = required(flags, '--description');
		const totalAmount = cents(required(flags, '--amount'));
		ensureNoFlags(flags);
		const card = await findCard(storage, cardId);
		const policy = flatOrDefault(await storage.settings.read()).installments ?? 'block';
		const parcelIds = Array.from({ length: count }, () => ids.newId());
		const catalog = await loadCatalog(storage);
		const resolved = resolveCategoryForWrite(category, catalog, 'expense');
		const parcels = registerInstallmentPurchase({
			groupId: ids.newId(),
			ids: parcelIds,
			createdAt: clock.now(),
			card,
			date,
			description,
			totalAmount,
			totalInstallments: count,
			category: resolved.category,
			catalog: resolved.catalog
		});
		const days = await cycleDays(storage, date);
		const impact = installmentImpact(parcels, days);
		if (policy === 'block' && !force) {
			throw new Error('installments_blocked');
		}
		await storage.transaction(async (tx) => {
			for (const parcel of parcels) await tx.ledger.insertTransaction(parcel);
		});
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
		const cardId = required(flags, '--card');
		const reference = required(flags, '--reference');
		ensureNoFlags(flags);
		const card = await findCard(storage, cardId);
		const invoice = readInvoice(
			card,
			await storage.ledger.listTransactions(),
			reference,
			clock.today()
		);
		reply(formatInvoice(invoice), invoice);
		return;
	}
	if (action === 'pay') {
		const cardId = required(flags, '--card');
		const accountId = required(flags, '--account');
		const date = required(flags, '--date');
		const amount = cents(required(flags, '--amount'));
		const invoiceReference = required(flags, '--reference');
		ensureNoFlags(flags);
		const card = await findCard(storage, cardId);
		const transaction = payInvoice({
			id: ids.newId(),
			createdAt: clock.now(),
			card,
			accountId,
			date,
			amount,
			invoiceReference
		});
		await storage.ledger.insertTransaction(transaction);
		reply([`${transaction.id} ${transaction.type}`], {
			id: transaction.id,
			type: transaction.type
		});
		return;
	}
	if (action === 'summary') {
		const cardId = required(flags, '--card');
		ensureNoFlags(flags);
		const card = await findCard(storage, cardId);
		const summary = summarizeCard(card, await storage.ledger.listTransactions(), clock.today());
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
}

async function findCard(storage: Storage, id: string): Promise<Card> {
	const card = await storage.cards.find(id);
	if (!card) throw new Error(`unknown card: ${id}`);
	return card;
}

async function cycleDays(storage: Storage, date: string): Promise<number> {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return 31;
	const window = resolveCycleWindow({
		month: date.slice(0, 7),
		asOf: date,
		recurrings: await storage.recurrings.list(),
		forecasts: await storage.forecasts.list(),
		transactions: await storage.ledger.listTransactions()
	});
	return window.daysRemaining;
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

function formatInvoice(invoice: LegacyInvoice): string[] {
	const lines = [
		`reference ${invoice.reference}`,
		`balance ${invoice.balance}`,
		`closed ${invoice.closed}`,
		`due ${invoice.due}`
	];
	if (invoice.expected !== undefined) lines.push(`expected ${invoice.expected}`);
	return lines;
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
 * limite diário. O custo por dia usa os dias restantes do ciclo.
 */
export function installmentImpact(
	parcels: Transaction[],
	days = 31
): {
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
	return { total, months, dailyCost: days > 0 ? Math.ceil(total / days) : 0, days };
}
