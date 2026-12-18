import {
	createRecurring,
	markPaid,
	markScheduled,
	occurrenceDate,
	pendingInMonth,
	registerPurchase,
	registerTransaction,
	type Recurring
} from 'financeiro-sdk';
import type { Storage } from 'financeiro-sdk/sqlite';
import { legacyToStorage, storageToLegacy } from '../categories/labels';
import type { SystemClock } from '../system-clock';
import type { UuidGenerator } from '../uuid-generator';
import type { Reply } from './output';
import { takeBoolean } from './output';
import { recordLines } from './record';
import { flowType, transactionCategory } from './vocabulary';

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
		const until = option(flags, '--until');
		const cardId = option(flags, '--card');
		const recurring = createRecurring({
			id: ids.newId(),
			createdAt: clock.now(),
			name: required(flags, '--name'),
			category: legacyToStorage(transactionCategory(required(flags, '--category'))),
			type: flowType(required(flags, '--type')),
			expectedAmount: cents(required(flags, '--amount')),
			dueDay: cents(required(flags, '--day')),
			startsOn: required(flags, '--start'),
			endsOn: until,
			accountId: required(flags, '--account'),
			cardId
		});
		await storage.recurrings.save(recurring);
		reply([recurring.id], { id: recurring.id });
		return;
	}
	if (action === 'list') {
		const withPaidOn = takeBoolean(flags, '--with-paid-on');
		const monthFlag = option(flags, '--month');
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
		const recurring = await findRecurring(storage, required(flags, '--id'));
		const month = yearMonth(required(flags, '--month'));
		const occurrence = occurrenceDate(recurring, month);
		if (!occurrence) throw new Error(`no occurrence in ${month}`);
		const dateFlag = option(flags, '--date');
		const today = clock.today();
		const date =
			dateFlag === undefined
				? occurrence
				: validatePaymentDate(dateFlag, today, recurring.startsOn);
		const cardFlag = option(flags, '--card');
		const accountFlag = option(flags, '--account');
		if (cardFlag && accountFlag) throw new Error('use either --card or --account');
		const amount = option(flags, '--amount');
		const paidAmount = amount === undefined ? recurring.expectedAmount : cents(amount);
		const cardId = cardFlag ?? (accountFlag ? undefined : recurring.cardId);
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
				category: recurring.category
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
				}
			);
			transactionId = transaction.id;
		}
		await storage.recurrings.save(markPaid(recurring, month, transactionId, date, paidAmount, today));
		reply([transactionId], { id: transactionId, date, occurrenceDate: occurrence, month });
		return;
	}
	if (action === 'revert') {
		const recurring = await findRecurring(storage, required(flags, '--id'));
		const month = yearMonth(required(flags, '--month'));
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
