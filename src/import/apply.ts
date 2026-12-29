import type {
	Account as SdkAccount,
	Card as SdkCard,
	Forecast as SdkForecast,
	Recurring as SdkRecurring,
	Transaction as SdkTransaction
} from 'financeiro-sdk';
import { legacyToStorage } from '../categories/labels';
import type { Recurring } from '../model';
import { toSdkSettings, validateFlatSettings, type Settings } from '../settings';
import { openWriteStorage } from '../storage';
import { planImport, type PlanRef } from './plan';
import type { ParsedImport } from './source';
import type { ImportEntity } from './select';

export interface AppliedImport {
	inserted: PlanRef[];
	unchanged: PlanRef[];
}

const ORDER: ImportEntity[] = ['account', 'card', 'transaction', 'recurring', 'forecast', 'settings'];

export async function applyImport(
	source: ParsedImport,
	file: string,
	entity: ImportEntity,
	selected: unknown[],
	withDeps: boolean,
	onAccount: string | undefined,
	allowDangling: boolean
): Promise<AppliedImport> {
	const planned = await planImport(source, file, entity, selected, withDeps, onAccount);
	if (planned.conflict.length > 0) {
		throw new Error(`invalid import conflict: ${planned.conflict.map((row) => row.id).join(' ')}`);
	}
	const blocked = planned.blocked.filter((row) => !allowDangling || !storable(source, row, onAccount));
	if (blocked.length > 0) {
		throw new Error(`invalid import blocked: ${blocked[0].id} ${blocked[0].missing}`);
	}
	const writing = [
		...planned.insert,
		...(allowDangling ? planned.blocked.filter((row) => storable(source, row, onAccount)) : [])
	];
	if (writing.length === 0) return { inserted: [], unchanged: planned.unchanged };
	const storage = await openWriteStorage(file);
	try {
		await storage.transaction(async (tx) => {
			for (const row of sort(writing)) {
				if (row.entity === 'account') await tx.ledger.saveAccount(must(source.accounts, row.id));
				else if (row.entity === 'card') await tx.cards.save(must(source.cards, row.id));
				else if (row.entity === 'transaction') await insertTransaction(tx, must(source.transactions, row.id));
				else if (row.entity === 'recurring') await insertRecurring(tx, must(source.recurrings, row.id));
				else if (row.entity === 'forecast') {
					await tx.forecasts.save(forecastFrom(source, row.id, onAccount));
				} else await insertSettings(tx, source.settings);
			}
		});
	} finally {
		await storage.close();
	}
	return { inserted: sort(writing), unchanged: planned.unchanged };
}

function storable(source: ParsedImport, row: PlanRef, onAccount: string | undefined): boolean {
	if (row.entity === 'forecast') {
		const forecast = source.forecasts.find((item) => item.id === row.id);
		return Boolean(forecast && (forecast.accountId || onAccount));
	}
	if (row.entity === 'account') return source.accounts.some((item) => item.id === row.id);
	if (row.entity === 'card') return source.cards.some((item) => item.id === row.id);
	if (row.entity === 'transaction') return source.transactions.some((item) => item.id === row.id);
	if (row.entity === 'recurring') return source.recurrings.some((item) => item.id === row.id);
	return row.entity === 'settings';
}

function forecastFrom(source: ParsedImport, id: string, onAccount: string | undefined): SdkForecast {
	const forecast = must(source.forecasts, id);
	const accountId = forecast.accountId ?? onAccount;
	if (!accountId) throw new Error(`invalid import blocked: ${id} account`);
	return {
		id: forecast.id,
		name: forecast.name,
		amount: forecast.amount,
		type: forecast.type,
		frequency: forecast.frequency,
		...(forecast.weekdays !== null ? { weekdays: forecast.weekdays } : {}),
		...(forecast.endsOn !== null ? { endsOn: forecast.endsOn } : {}),
		statusByDay: {},
		paymentsByDay: {},
		amountsByDay: {},
		excludedDates: [],
		date: forecast.date,
		category: legacyToStorage(forecast.category),
		accountId
	};
}

function must<T extends { id: string }>(rows: T[], id: string): T {
	const found = rows.find((row) => row.id === id);
	if (!found) throw new Error(`invalid import blocked: ${id}`);
	return found;
}

function sort(rows: PlanRef[]): PlanRef[] {
	return [...rows].sort(
		(left, right) => ORDER.indexOf(left.entity) - ORDER.indexOf(right.entity) || left.id.localeCompare(right.id)
	);
}

async function insertTransaction(tx: { ledger: { insertTransaction(transaction: SdkTransaction): Promise<void> } }, transaction: SdkTransaction): Promise<void> {
	await tx.ledger.insertTransaction({
		id: transaction.id,
		date: transaction.date,
		description: transaction.description,
		type: transaction.type,
		amount: transaction.amount,
		category: legacyToStorage(transaction.category),
		accountId: transaction.accountId,
		createdAt: transaction.createdAt,
		...(transaction.destinationAccountId !== undefined
			? { destinationAccountId: transaction.destinationAccountId }
			: {}),
		...(transaction.cardId !== undefined ? { cardId: transaction.cardId } : {}),
		...(transaction.invoiceReference !== undefined
			? { invoiceReference: transaction.invoiceReference }
			: {}),
		...(transaction.installment !== undefined ? { installment: transaction.installment } : {}),
		...(transaction.installmentGroupId !== undefined
			? { installmentGroupId: transaction.installmentGroupId }
			: {})
	});
}

async function insertRecurring(tx: { recurrings: { save(recurring: SdkRecurring): Promise<void> } }, recurring: Recurring): Promise<void> {
	const statusByMonth: Record<string, 'scheduled' | 'paid'> = {};
	for (const [month, status] of Object.entries(recurring.statusByMonth)) {
		statusByMonth[month] = status === 'paid' ? 'paid' : 'scheduled';
	}
	const stored: SdkRecurring = {
		id: recurring.id,
		name: recurring.name,
		category: legacyToStorage(recurring.category),
		type: recurring.type,
		expectedAmount: recurring.expectedAmount,
		dueDay: recurring.dueDay,
		startsOn: recurring.startsOn,
		accountId: recurring.accountId,
		active: recurring.active,
		statusByMonth,
		paymentsByMonth: recurring.paymentsByMonth,
		createdAt: recurring.createdAt,
		...(recurring.endsOn !== undefined ? { endsOn: recurring.endsOn } : {}),
		...(recurring.cardId !== undefined ? { cardId: recurring.cardId } : {})
	};
	await tx.recurrings.save(stored);
}

async function insertSettings(
	tx: { settings: { save(settings: ReturnType<typeof toSdkSettings>): Promise<void> } },
	settings: Settings
): Promise<void> {
	let checked: Settings;
	try {
		checked = validateFlatSettings(settings);
	} catch (error) {
		const message = error instanceof Error ? error.message : 'settings';
		throw new Error(`invalid import file: ${message}`);
	}
	await tx.settings.save(toSdkSettings(checked));
}
