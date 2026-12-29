import {
	fundAccrue,
	fundSpend,
	fundStatus,
	possibleDuplicate,
	registerTransaction,
	type Fund,
	type FundMovement
} from 'financeiro-sdk';
import type { Storage } from 'financeiro-sdk/sqlite';
import { isLegacyCategory, legacyToStorage, storageToLegacy } from '../categories/labels';
import { loadCatalog } from '../categories/catalog';
import { flatOrDefault } from '../settings';
import type { SystemClock } from '../system-clock';
import type { UuidGenerator } from '../uuid-generator';
import { isIsoDate, isMonth } from './daily-view';
import { ensureNoFlags, takeBoolean, takeOption as option, type Reply } from './output';
import { recordLines } from './record';

export async function runFund(
	args: string[],
	storage: Storage,
	clock: SystemClock,
	ids: UuidGenerator,
	reply: Reply,
	idempotencyKey?: string
): Promise<void> {
	const action = args[1];
	const flags = args.slice(2);
	if (action === 'add') return add(flags, storage, clock, ids, reply, idempotencyKey);
	if (action === 'list') return list(flags, storage, clock, reply);
	if (action === 'show') return show(flags, storage, clock, reply);
	if (action === 'update') return update(flags, storage, clock, reply, idempotencyKey);
	if (action === 'accrue') return accrue(flags, storage, clock, ids, reply, idempotencyKey);
	if (action === 'spend') return spend(flags, storage, clock, ids, reply, idempotencyKey);
	if (action === 'remove') return remove(flags, storage, clock, reply, idempotencyKey);
	throw new Error(`unknown fund command: ${action ?? ''}`);
}

export async function fundOverview(
	storage: Storage,
	asOf: string
): Promise<{ funds: FundRow[]; targetTotal: number; balanceTotal: number; monthlyNeededTotal: number }> {
	const { funds, targetTotal, balanceTotal, monthlyNeededTotal } = await summarize(
		await storage.funds.list(), asOf, false
	);
	return { funds, targetTotal, balanceTotal, monthlyNeededTotal };
}

async function add(
	flags: string[],
	storage: Storage,
	clock: SystemClock,
	ids: UuidGenerator,
	reply: Reply,
	idempotencyKey?: string
): Promise<void> {
	const nameFlag = required(flags, '--name');
	const amountFlag = required(flags, '--amount');
	const dueFlag = required(flags, '--due');
	const startFlag = option(flags, '--start');
	const categoryFlag = required(flags, '--category');
	const accountFlag = option(flags, '--account');
	ensureNoFlags(flags);
	const name = nameFlag.trim();
	if (!name) throw new Error('invalid name: ');
	const target = positive(amountFlag, 'amount');
	const due = validDate(dueFlag, 'due');
	const start = validDate(startFlag ?? clock.today(), 'start');
	if (due <= start) throw new Error('invalid date: due must be after start');
	const category = await categoryValue(categoryFlag, storage);
	const accountId = accountFlag === undefined ? undefined : await validAccount(storage, accountFlag);
	const current = await storage.funds.list();
	assertUniqueName(name, current);
	const now = clock.now();
	const fund: Fund = {
		id: ids.newId(),
		name,
		category,
		target,
		due,
		start,
		...(accountId !== undefined ? { accountId } : {}),
		active: true,
		createdAt: now,
		updatedAt: now,
		movements: []
	};
	const duplicate = possibleDuplicate(name, category, await storage.recurrings.list());
	if (idempotencyKey) {
		const result = await summarize([...current, fund], clock.today(), true);
		const payload = addData(fund, result, clock.today(), await currency(storage), duplicate);
		await storage.transaction(async (tx) => {
			await tx.funds.save(fund);
			await tx.idempotency.save(idempotencyKey, {
				command: 'fund add',
				result: JSON.stringify(payload)
			});
		});
	} else {
		await storage.funds.save(fund);
	}
	const data = await summarize([...current, fund], clock.today(), true);
	const warnings = duplicate ? [...new Set([...data.warnings, 'possible_duplicate'])] : data.warnings;
	reply([fund.id], addData(fund, data, clock.today(), await currency(storage), duplicate));
}

function addData(
	fund: Fund,
	data: Awaited<ReturnType<typeof summarize>>,
	asOf: string,
	currencyCode: string,
	duplicate: boolean
) {
	const warnings = duplicate ? [...new Set([...data.warnings, 'possible_duplicate'])] : data.warnings;
	const funds = data.funds.map((item) => item.id === fund.id && duplicate
		? { ...item, warnings: [...new Set([...item.warnings, 'possible_duplicate'])] }
		: item);
	return { id: fund.id, asOf, currency: currencyCode, ...data, funds, warnings };
}

async function list(flags: string[], storage: Storage, clock: SystemClock, reply: Reply): Promise<void> {
	const all = takeBoolean(flags, '--all');
	ensureNoFlags(flags);
	const result = await summarize(await storage.funds.list(), clock.today(), all);
	const currencyCode = await currency(storage);
	const data = { asOf: clock.today(), currency: currencyCode, ...result };
	reply(recordLines(result.funds.map((fund) => ({ ...fund }))), data);
}

async function show(flags: string[], storage: Storage, clock: SystemClock, reply: Reply): Promise<void> {
	const items = takeBoolean(flags, '--items');
	const month = option(flags, '--month');
	const dateFlag = option(flags, '--date');
	ensureNoFlags(flags);
	if (month !== undefined && !isMonth(month)) throw new Error(`invalid month: ${month}`);
	const asOf = dateFlag ?? clock.today();
	validDate(asOf, 'date');
	const result = await summarize(await storage.funds.list(), asOf, false, items, month);
	reply(recordLines(result.funds.map((fund) => ({ ...fund }))), { asOf, currency: await currency(storage), ...result });
}

async function update(
	flags: string[],
	storage: Storage,
	clock: SystemClock,
	reply: Reply,
	idempotencyKey?: string
): Promise<void> {
	const id = required(flags, '--id');
	const name = option(flags, '--name');
	const amount = option(flags, '--amount');
	const due = option(flags, '--due');
	const category = option(flags, '--category');
	const account = option(flags, '--account');
	const active = option(flags, '--active');
	ensureNoFlags(flags);
	const fund = await findFund(storage, id);
	const changes: Partial<Pick<Fund, 'name' | 'target' | 'due' | 'category' | 'accountId' | 'active'>> = {};
	if (name !== undefined) {
		const normalized = name.trim();
		if (!normalized) throw new Error('invalid name: ');
		changes.name = normalized;
	}
	if (amount !== undefined) changes.target = positive(amount, 'amount');
	if (due !== undefined) changes.due = validDate(due, 'due');
	if (category !== undefined) changes.category = await categoryValue(category, storage);
	if (account !== undefined) changes.accountId = await validAccount(storage, account);
	if (active !== undefined) {
		if (active !== 'true' && active !== 'false') throw new Error(`invalid active: ${active}`);
		changes.active = active === 'true';
	}
	if (Object.keys(changes).length === 0) throw new Error('nothing to update');
	const next = { ...fund, ...changes, updatedAt: clock.now() };
	if (next.due <= next.start) throw new Error('invalid date: due must be after start');
	assertUniqueName(next.name, await storage.funds.list(), fund.id);
	await saveFund(storage, next, 'fund update', idempotencyKey, { ...row(next, clock.today(), false) });
	const result = await summarize([next], clock.today(), true);
	const data = result.funds[0];
	if (!data) throw new Error(`unknown fund: ${fund.id}`);
	reply(recordLines([{ ...data }]), data);
}

async function accrue(
	flags: string[],
	storage: Storage,
	clock: SystemClock,
	ids: UuidGenerator,
	reply: Reply,
	idempotencyKey?: string
): Promise<void> {
	const id = required(flags, '--id');
	const amountFlag = required(flags, '--amount');
	const dateFlag = required(flags, '--date');
	const note = option(flags, '--note');
	ensureNoFlags(flags);
	const fund = await findFund(storage, id);
	const amount = positive(amountFlag, 'amount');
	const date = validDate(dateFlag, 'date');
	const { fund: updated, movement } = fundAccrue(fund, amount, date, ids.newId(), note);
	updated.updatedAt = clock.now();
	const result = await summarize([updated], date, true);
	const payload = { ...result.funds[0], asOf: date, movement };
	await saveFund(storage, updated, 'fund accrue', idempotencyKey, payload);
	reply([movement.id ?? updated.id], payload);
}

async function spend(
	flags: string[],
	storage: Storage,
	clock: SystemClock,
	ids: UuidGenerator,
	reply: Reply,
	idempotencyKey?: string
): Promise<void> {
	const id = required(flags, '--id');
	const amountFlag = required(flags, '--amount');
	const dateFlag = required(flags, '--date');
	const accountOption = option(flags, '--account');
	const descriptionOption = option(flags, '--description');
	ensureNoFlags(flags);
	const fund = await findFund(storage, id);
	const amount = positive(amountFlag, 'amount');
	const date = validDate(dateFlag, 'date');
	const accountIdFlag = accountOption ?? fund.accountId;
	const description = descriptionOption ?? fund.name;
	if (!accountIdFlag) throw new Error('missing --account');
	const accountId = await validAccount(storage, accountIdFlag);
	if (!fund.active) throw new Error(`invalid fund: inactive (${fund.id})`);
	const category = fund.category;
	const catalog = await loadCatalog(storage);
	let transactionId = '';
	let updatedFund!: Fund;
	let movement!: FundMovement;
	await storage.transaction(async (tx) => {
		const transaction = await registerTransaction(
			tx.ledger,
			sdkClock(clock),
			sdkIds(ids),
			{ date, description, type: 'expense', amount, category, accountId },
			catalog
		);
		transactionId = transaction.id;
		({ fund: updatedFund, movement } = fundSpend(fund, amount, date, ids.newId(), undefined, transaction.id));
		updatedFund.updatedAt = clock.now();
		await tx.funds.save(updatedFund);
		if (idempotencyKey) {
			const payload = {
				...row(updatedFund, date, true),
				asOf: date,
				posted: { id: transactionId, amount }
			};
			await tx.idempotency.save(idempotencyKey, {
				command: 'fund spend',
				result: JSON.stringify(payload)
			});
		}
	});
	const result = await summarize([updatedFund], date, true);
	const fundRow = result.funds[0];
	if (!fundRow) throw new Error(`unknown fund: ${fund.id}`);
	const data = { ...fundRow, asOf: date, posted: { id: transactionId, amount } };
	reply([transactionId], data);
}

async function remove(
	flags: string[],
	storage: Storage,
	clock: SystemClock,
	reply: Reply,
	idempotencyKey?: string
): Promise<void> {
	const id = required(flags, '--id');
	ensureNoFlags(flags);
	const fund = await findFund(storage, id);
	const updated = { ...fund, active: false, updatedAt: clock.now() };
	const data = (await summarize([updated], clock.today(), true)).funds[0];
	if (!data) throw new Error(`unknown fund: ${fund.id}`);
	await saveFund(storage, updated, 'fund remove', idempotencyKey, data);
	reply([], data);
}

async function summarize(
	funds: Fund[],
	asOf: string,
	includeInactive: boolean,
	items = false,
	month?: string
): Promise<{ funds: FundRow[]; targetTotal: number; balanceTotal: number; remainingTotal: number; monthlyNeededTotal: number; warnings: string[] }> {
	const selected = funds
		.filter((fund) => includeInactive || fund.active)
		.sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
	const rows = selected.map((fund) => row(fund, asOf, items, month));
	const active = rows.filter((fund) => fund.active);
	return {
		funds: rows,
		targetTotal: active.reduce((total, fund) => total + fund.targetAmount, 0),
		balanceTotal: active.reduce((total, fund) => total + fund.balance, 0),
		remainingTotal: active.reduce((total, fund) => total + fund.remaining, 0),
		monthlyNeededTotal: active.reduce((total, fund) => total + fund.monthlyNeeded, 0),
		warnings: [...new Set(rows.flatMap((fund) => fund.warnings))]
	};
}

function row(fund: Fund, asOf: string, items: boolean, month?: string): FundRow {
	const status = fundStatus(fund, asOf);
	const moves = items
		? [...fund.movements]
			.filter((movement) => month === undefined || movement.date.slice(0, 7) === month)
			.sort((left, right) => right.date.localeCompare(left.date) || (right.id ?? '').localeCompare(left.id ?? ''))
			.map((movement) => ({ ...movement }))
		: undefined;
	return {
		id: fund.id,
		name: fund.name,
		category: storageToLegacy(fund.category),
		targetAmount: fund.target,
		dueOn: fund.due,
		startsOn: fund.start,
		accountId: fund.accountId ?? null,
		funded: status.funded,
		spent: status.spent,
		balance: status.balance,
		remaining: status.remaining,
		monthsLeft: status.monthsLeft,
		monthlyNeeded: status.monthlyNeeded,
		progressBps: status.progressBps,
		status: status.status,
		active: fund.active,
		warnings: status.warnings,
		...(moves !== undefined ? { moves } : {})
	};
}

interface FundRow {
	id: string;
	name: string;
	category: string;
	targetAmount: number;
	dueOn: string;
	startsOn: string;
	accountId: string | null;
	funded: number;
	spent: number;
	balance: number;
	remaining: number;
	monthsLeft: number;
	monthlyNeeded: number;
	progressBps: number;
	status: string;
	active: boolean;
	warnings: string[];
	moves?: Array<FundMovement & { id?: string }>;
}

async function categoryValue(value: string, storage: Storage): Promise<string> {
	const catalog = await loadCatalog(storage);
	const category = isLegacyCategory(value) ? legacyToStorage(value) : value;
	const found = catalog.find((entry) => entry.value === category);
	if (!found || !found.flow.includes('expense') || ['savings', 'investment', 'transfer', 'credit-card'].includes(category)) {
		throw new Error(`invalid category: ${value}`);
	}
	return category;
}

async function validAccount(storage: Storage, id: string): Promise<string> {
	const account = (await storage.ledger.listAccounts()).find((candidate) => candidate.id === id && candidate.active);
	if (!account) throw new Error(`invalid account: ${id}`);
	return account.id;
}

async function saveFund(
	storage: Storage,
	fund: Fund,
	command: 'fund update' | 'fund accrue' | 'fund remove',
	idempotencyKey: string | undefined,
	result: unknown
): Promise<void> {
	if (!idempotencyKey) {
		await storage.funds.save(fund);
		return;
	}
	await storage.transaction(async (tx) => {
		await tx.funds.save(fund);
		await tx.idempotency.save(idempotencyKey, { command, result: JSON.stringify(result) });
	});
}

async function findFund(storage: Storage, id: string): Promise<Fund> {
	const fund = await storage.funds.find(id);
	if (!fund) throw new Error(`unknown fund: ${id}`);
	return fund;
}

function assertUniqueName(name: string, funds: Fund[], exceptId?: string): void {
	const normalized = normalize(name);
	if (funds.some((fund) => fund.id !== exceptId && normalize(fund.name) === normalized)) {
		throw new Error('duplicate fund name');
	}
}

function normalize(value: string): string {
	return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function validDate(value: string, name: string): string {
	if (!isIsoDate(value)) throw new Error(`invalid date: ${value}`);
	return value;
}

function positive(value: string, name: string): number {
	if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) <= 0) {
		throw new Error(`invalid ${name}: ${value}`);
	}
	return Number(value);
}

async function currency(storage: Storage): Promise<string> {
	return flatOrDefault(await storage.settings.read()).currency;
}

function required(args: string[], name: string): string {
	const value = option(args, name);
	if (value === undefined) throw new Error(`missing ${name}`);
	return value;
}

function sdkClock(clock: SystemClock) {
	return { today: () => clock.today(), now: () => clock.now() };
}

function sdkIds(ids: UuidGenerator) {
	return { newId: () => ids.newId() };
}
