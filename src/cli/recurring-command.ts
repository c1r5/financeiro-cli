import {
	CivilDate,
	createRecurring,
	DomainError,
	editRecurring,
	markPaid,
	markScheduled,
	occurrenceDate,
	pendingInMonth,
	registerPurchase,
	registerTransaction,
	removeRecurring,
	type Recurring
} from 'financeiro-sdk';
import type { Storage } from 'financeiro-sdk/sqlite';
import { loadCatalog, resolveCategoryForWrite } from '../categories/catalog';
import { storageToLegacy } from '../categories/labels';
import type { SystemClock } from '../system-clock';
import type { UuidGenerator } from '../uuid-generator';
import { ensureNoFlags, takeBoolean, takeOption as option, type Reply } from './output';
import { recordLines } from './record';
import { flowType } from './vocabulary';

export async function runRecurring(
	args: string[],
	storage: Storage,
	clock: SystemClock,
	ids: UuidGenerator,
	reply: Reply
): Promise<void> {
	const action = args[1];
	const flags = args.slice(2);
	if (action === 'add') {
		const create = takeBoolean(flags, '--create-category');
		const flowFlag = option(flags, '--flow');
		const labelFlag = option(flags, '--label');
		const until = option(flags, '--until');
		const cardId = option(flags, '--card');
		const typeFlag = required(flags, '--type');
		const category = required(flags, '--category');
		const name = required(flags, '--name');
		const amountFlag = required(flags, '--amount');
		const dayFlag = required(flags, '--day');
		const startsOn = required(flags, '--start');
		const accountId = required(flags, '--account');
		ensureNoFlags(flags);
		const type = flowType(typeFlag);
		const expectedAmount = cents(amountFlag);
		const dueDay = cents(dayFlag);
		const catalog = await loadCatalog(storage);
		const resolved = resolveCategoryForWrite(category, catalog, type, {
			create,
			...(flowFlag !== undefined ? { flow: flowFlag } : {}),
			...(labelFlag !== undefined ? { label: labelFlag } : {})
		});
		const recurring = createRecurring({
			id: ids.newId(),
			createdAt: clock.now(),
			name,
			category: resolved.category,
			type,
			expectedAmount,
			dueDay,
			startsOn,
			endsOn: until,
			accountId,
			cardId
		});
		if (resolved.catalog !== catalog) {
			await storage.transaction(async (tx) => {
				await tx.categories.save(resolved.catalog);
				await tx.recurrings.save(recurring);
			});
		} else {
			await storage.recurrings.save(recurring);
		}
		reply([recurring.id], { id: recurring.id });
		return;
	}
	if (action === 'update') {
		const id = required(flags, '--id');
		const inactive = takeBoolean(flags, '--inactive');
		const activeFlag = option(flags, '--active');
		const name = option(flags, '--name');
		const amount = option(flags, '--amount');
		const day = option(flags, '--day');
		const account = option(flags, '--account');
		const card = option(flags, '--card');
		const category = option(flags, '--category');
		const start = option(flags, '--start');
		const until = option(flags, '--until');
		ensureNoFlags(flags);
		const recurring = await findRecurring(storage, id);
		if (activeFlag !== undefined && inactive) throw new Error('use either --active or --inactive');
		if (activeFlag !== undefined && activeFlag !== 'true' && activeFlag !== 'false') {
			throw new Error(`invalid active: ${activeFlag}`);
		}
		const changes: Parameters<typeof editRecurring>[1] = {};
		if (name !== undefined) changes.name = name;
		if (amount !== undefined) {
			const value = cents(amount);
			if (!Number.isSafeInteger(value)) throw new Error(`invalid amount: ${amount}`);
			changes.expectedAmount = value;
		}
		if (day !== undefined) changes.dueDay = dueDayNumber(day);
		if (account !== undefined) {
			await validateAccount(storage, account);
			changes.accountId = account;
		}
		if (card !== undefined) {
			await validateCard(storage, card);
			changes.cardId = card;
		}
		if (category !== undefined) {
			const catalog = await loadCatalog(storage);
			changes.category = resolveCategoryForWrite(category, catalog, recurring.type).category;
		}
		if (start !== undefined) changes.startsOn = civilDate(start);
		if (until !== undefined) changes.endsOn = civilDate(until);
		if (inactive) changes.active = false;
		if (activeFlag !== undefined) changes.active = activeFlag === 'true';
		if (Object.keys(changes).length === 0) throw new Error('nothing to update');
		const updated = editRecurring(recurring, changes);
		await storage.recurrings.save(updated);
		const data = recurringData(updated, false);
		reply(recordLines([data]), data);
		return;
	}
	if (action === 'remove') {
		const id = required(flags, '--id');
		ensureNoFlags(flags);
		const recurring = await findRecurring(storage, id);
		try {
			removeRecurring(recurring);
		} catch (error) {
			if (error instanceof DomainError && error.code === 'recurring_has_payments') {
				throw new Error(
					`invalid remove: recurring ${recurring.id} has payments; use --active false`
				);
			}
			throw error;
		}
		await storage.recurrings.remove(recurring.id);
		reply([], { removed: recurring.id });
		return;
	}
	if (action === 'list') {
		const withPaidOn = takeBoolean(flags, '--with-paid-on');
		const monthFlag = option(flags, '--month');
		ensureNoFlags(flags);
		if (monthFlag === undefined) {
			const listed = (await storage.recurrings.list()).map((recurring) =>
				recurringData(recurring, withPaidOn)
			);
			reply(recordLines(listed), { recurrings: listed });
			return;
		}
		const month = yearMonth(monthFlag);
		const pending = pendingInMonth(await storage.recurrings.list(), month)
			.map((recurring) => ({
				id: recurring.id,
				date: occurrenceDate(recurring, month) ?? '',
				name: recurring.name,
				amount: recurring.expectedAmount
			}))
			.sort((left, right) =>
				left.date < right.date ? -1 : left.date > right.date ? 1 : left.id < right.id ? -1 : 1
			);
		reply(
			pending.map((item) => `${item.id} ${item.date} ${item.name} ${item.amount}`),
			{ month, pending }
		);
		return;
	}
	if (action === 'pay') {
		const id = required(flags, '--id');
		const monthFlag = required(flags, '--month');
		const dateFlag = option(flags, '--date');
		const cardFlag = option(flags, '--card');
		const accountFlag = option(flags, '--account');
		const amount = option(flags, '--amount');
		ensureNoFlags(flags);
		const recurring = await findRecurring(storage, id);
		const month = yearMonth(monthFlag);
		const occurrence = occurrenceDate(recurring, month);
		if (!occurrence) throw new Error(`no occurrence in ${month}`);
		const today = clock.today();
		const date =
			dateFlag === undefined
				? occurrence
				: validatePaymentDate(dateFlag, today, recurring.startsOn);
		if (cardFlag && accountFlag) throw new Error('use either --card or --account');
		const paidAmount = amount === undefined ? recurring.expectedAmount : cents(amount);
		const cardId = cardFlag ?? (accountFlag ? undefined : recurring.cardId);
		const catalog = await loadCatalog(storage);
		let transactionId: string;
		if (cardId) {
			const card = await storage.cards.find(cardId);
			if (!card) throw new Error(`unknown card: ${cardId}`);
			const transaction = registerPurchase({
				id: ids.newId(),
				createdAt: clock.now(),
				card,
				date,
				description: recurring.name,
				amount: paidAmount,
				category: recurring.category,
				catalog
			});
			await storage.ledger.insertTransaction(transaction);
			transactionId = transaction.id;
		} else {
			const transaction = await registerTransaction(
				storage.ledger,
				sdkClock(clock),
				sdkIds(ids),
				{
					date,
					description: recurring.name,
					type: recurring.type,
					amount: paidAmount,
					category: recurring.category,
					accountId: accountFlag ?? recurring.accountId
				},
				catalog
			);
			transactionId = transaction.id;
		}
		await storage.recurrings.save(markPaid(recurring, month, transactionId, date, paidAmount, today));
		reply([transactionId], { id: transactionId, date, occurrenceDate: occurrence, month });
		return;
	}
	if (action === 'revert') {
		const id = required(flags, '--id');
		const monthFlag = required(flags, '--month');
		ensureNoFlags(flags);
		const recurring = await findRecurring(storage, id);
		const month = yearMonth(monthFlag);
		const paymentId = recurring.paymentsByMonth?.[month];
		if (paymentId) await storage.ledger.deleteTransaction(paymentId);
		await storage.recurrings.save(markScheduled(recurring, month));
		reply([], { id: recurring.id, month });
		return;
	}
	throw new Error(`unknown recurring command: ${action}`);
}

async function findRecurring(storage: Storage, id: string): Promise<Recurring> {
	const recurring = await storage.recurrings.find(id);
	if (!recurring) throw new Error(`unknown recurring: ${id}`);
	return recurring;
}

async function validateAccount(storage: Storage, id: string): Promise<void> {
	const account = (await storage.ledger.listAccounts()).find((item) => item.id === id);
	if (!account) throw new Error(`invalid account: ${id}`);
	if (!account.active) throw new Error(`invalid account: ${id} is inactive`);
}

async function validateCard(storage: Storage, id: string): Promise<void> {
	const card = await storage.cards.find(id);
	if (!card) throw new Error(`invalid card: ${id}`);
	if (!card.active) throw new Error(`invalid card: ${id} is inactive`);
}

function civilDate(value: string): string {
	if (!CivilDate.isValid(value)) throw new Error(`invalid date: ${value}`);
	return value;
}

function dueDayNumber(value: string): number {
	if (!/^\d+$/.test(value)) throw new Error(`invalid day: ${value}`);
	const day = Number(value);
	if (day < 1 || day > 31) throw new Error(`invalid day: ${value}`);
	return day;
}

function recurringData(recurring: Recurring, withPaidOn: boolean): Record<string, unknown> {
	const statusByMonth: Record<string, string> = {};
	for (const [month, status] of Object.entries(recurring.statusByMonth)) {
		statusByMonth[month] = status === 'paid' ? 'paid' : 'expected';
	}
	const data: Record<string, unknown> = {
		id: recurring.id,
		name: recurring.name,
		category: storageToLegacy(recurring.category),
		type: recurring.type,
		expectedAmount: recurring.expectedAmount,
		dueDay: recurring.dueDay,
		startsOn: recurring.startsOn,
		endsOn: recurring.endsOn ?? null,
		accountId: recurring.accountId,
		cardId: recurring.cardId ?? null,
		active: recurring.active,
		statusByMonth,
		paymentsByMonth: recurring.paymentsByMonth ?? {},
		createdAt: recurring.createdAt
	};
	if (withPaidOn) data.paidOnByMonth = recurring.paidOnByMonth ?? {};
	return data;
}

function validatePaymentDate(value: string, today: string, notBefore: string): string {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(`invalid date: ${value}`);
	if (value > today) throw new Error('future payment date');
	if (value < notBefore) throw new Error(`invalid date: ${value}`);
	return value;
}

function sdkClock(clock: SystemClock) {
	return { today: () => clock.today(), now: () => clock.now() };
}

function sdkIds(ids: UuidGenerator) {
	return { newId: () => ids.newId() };
}

function yearMonth(value: string): string {
	if (!/^\d{4}-\d{2}$/.test(value)) throw new Error(`invalid month: ${value}`);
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
