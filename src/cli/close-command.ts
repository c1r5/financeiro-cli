import {
	closeMonth,
	type CloseBasis,
	type CloseCycleKind,
	type CloseRecord,
	type CloseStatus,
	type CloseSubtotalsRecord
} from 'financeiro-sdk';
import type { Storage } from 'financeiro-sdk/sqlite';
import { loadCatalog } from '../categories/catalog';
import { storageToLegacy } from '../categories/labels';
import type { SystemClock } from '../system-clock';
import { isIsoDate, isMonth, lastDayOfMonth } from './daily-view';
import { takeBoolean, type Reply } from './output';
import { recordLines } from './record';

interface CloseCategoryView {
	category: string;
	planned: number;
	actual: number;
	variance: number;
	varianceBps: number | null;
	status: 'on' | 'under' | 'over';
	plannedSource: 'budget' | 'recurring' | 'forecast' | 'mixed' | 'none';
}

interface CloseTransactionView {
	id: string;
	date: string;
	amount: number;
	description: string;
	source: 'transaction' | 'recurring' | 'forecast';
	category: string;
}

interface CloseCommitmentView {
	id: string;
	date: string;
	amount: number;
	name: string;
	source: 'transaction' | 'recurring' | 'forecast';
	category: string;
}

interface CloseView {
	month: string;
	basis: string;
	cycle: { start: string; end: string };
	status: CloseStatus;
	closedAt: string | null;
	planned: number;
	actual: number;
	variance: number;
	varianceBps: number | null;
	categories: CloseCategoryView[];
	subtotals: CloseSubtotalsRecord;
	note: string | null;
	openCommitments: number;
	warnings: string[];
	transactions?: CloseTransactionView[];
	commitments?: CloseCommitmentView[];
}

const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 120;

export async function runClose(
	args: string[],
	storage: Storage,
	clock: SystemClock,
	reply: Reply,
	idempotencyKey?: string
): Promise<void> {
	const action = args[1];
	const flags = args.slice(2);
	if (action === 'run') return run(flags, storage, clock, reply, idempotencyKey);
	if (action === 'show') return show(flags, storage, reply);
	if (action === 'list') return list(flags, storage, reply);
	if (action === 'reopen') return reopen(flags, storage, reply, idempotencyKey);
	throw new Error(`unknown close command: ${action ?? ''}`);
}

export async function closeOverview(
	storage: Storage,
	month: string
): Promise<Record<string, unknown> | null> {
	const record = await storage.closes.find(month);
	if (!record) return null;
	return {
		month: record.month,
		basis: record.basis,
		cycle: { start: record.cycle.start, end: record.cycle.end },
		status: record.status,
		planned: record.planned,
		actual: record.actual,
		variance: record.variance,
		varianceBps: record.varianceBps,
		openCommitments: record.openCommitments,
		note: record.note,
		closedAt: record.closedAt ?? null,
		warnings: warningCodes(record)
	};
}

async function run(
	flags: string[],
	storage: Storage,
	clock: SystemClock,
	reply: Reply,
	key?: string
): Promise<void> {
	const month = required(flags, '--month');
	if (!isMonth(month)) throw new Error(`invalid month: ${month}`);
	const cycleFlag = option(flags, '--cycle');
	const cycle = cycleOption(cycleFlag);
	const basisFlag = option(flags, '--basis');
	const basis = basisOption(basisFlag);
	const dateFlag = option(flags, '--date');
	const today = clock.today();
	const asOf = dateFlag ?? today;
	if (!isIsoDate(asOf)) throw new Error(`invalid date: ${asOf}`);
	const noteFlag = option(flags, '--note');
	const force = takeBoolean(flags, '--force');
	const items = takeBoolean(flags, '--items');
	ensureNoFlags(flags);
	if (month > today.slice(0, 7)) throw new Error(`invalid month: ${month}`);
	if (asOf.slice(0, 7) < month) throw new Error(`invalid date: ${asOf} before ${month}`);

	let data!: CloseView;
	const work = async (tx: Storage): Promise<CloseView> => {
		const existing = await tx.closes.find(month);
		if (existing && !force) {
			const storedCycle = inferCycle(existing);
			if (cycleFlag !== undefined && storedCycle !== cycle) {
				throw new Error(`invalid close: stored cycle is ${storedCycle}, use --force`);
			}
			if (basisFlag !== undefined && existing.basis !== basis) {
				throw new Error(`invalid close: stored basis is ${existing.basis}, use --force`);
			}
			const view = viewFromRecord(existing, items);
			view.warnings = [...view.warnings, 'close_exists'];
			return view;
		}
		const [accounts, transactions, recurrings, forecasts, budgets, catalog] = await Promise.all([
			tx.ledger.listAccounts(),
			tx.ledger.listTransactions(),
			tx.recurrings.list(),
			tx.forecasts.list(),
			tx.budgets.list(),
			loadCatalog(tx)
		]);
		const computed = closeMonth({
			month,
			cycle,
			basis,
			asOf,
			accounts,
			transactions,
			recurrings,
			forecasts,
			budgets,
			catalog,
			items: true,
			...(noteFlag ?? existing?.note) !== undefined
				? { note: (noteFlag ?? existing?.note) as string }
				: {}
		});
		const record = recordFromComputed(computed, clock.now());
		await tx.closes.save(record);
		return viewFromRecord(record, items);
	};
	if (key) {
		await storage.transaction(async (tx) => {
			data = await work(tx);
			await tx.idempotency.save(key, { command: 'close run', result: JSON.stringify(data) });
		});
	} else {
		data = await work(storage);
	}
	reply(formatClose(data), data);
}

async function show(flags: string[], storage: Storage, reply: Reply): Promise<void> {
	const month = required(flags, '--month');
	if (!isMonth(month)) throw new Error(`invalid month: ${month}`);
	const items = takeBoolean(flags, '--items');
	ensureNoFlags(flags);
	const record = await storage.closes.find(month);
	if (!record) throw new Error(`unknown close: ${month}`);
	const data = viewFromRecord(record, items);
	reply(formatClose(data), data);
}

async function list(flags: string[], storage: Storage, reply: Reply): Promise<void> {
	const limitFlag = option(flags, '--limit');
	ensureNoFlags(flags);
	const limit = limitFlag === undefined ? DEFAULT_LIMIT : limitOption(limitFlag);
	const closes = (await storage.closes.list())
		.sort((left, right) => right.month.localeCompare(left.month))
		.slice(0, limit)
		.map(recordListItem);
	reply(recordLines(closes), { closes });
}

async function reopen(
	flags: string[],
	storage: Storage,
	reply: Reply,
	key?: string
): Promise<void> {
	const month = required(flags, '--month');
	if (!isMonth(month)) throw new Error(`invalid month: ${month}`);
	ensureNoFlags(flags);
	const data = { month, reopened: true };
	const work = async (tx: Storage): Promise<void> => {
		const existing = await tx.closes.find(month);
		if (!existing) throw new Error(`unknown close: ${month}`);
		await tx.closes.remove(month);
	};
	if (key) {
		await storage.transaction(async (tx) => {
			await work(tx);
			await tx.idempotency.save(key, { command: 'close reopen', result: JSON.stringify(data) });
		});
	} else {
		await work(storage);
	}
	reply([month], data);
}

function recordFromComputed(
	computed: ReturnType<typeof closeMonth>,
	closedAt: string
): CloseRecord {
	return {
		month: computed.month,
		cycle: { start: computed.cycle.start, end: computed.cycle.end },
		basis: computed.basis,
		status: computed.status,
		planned: computed.planned,
		actual: computed.actual,
		variance: computed.variance,
		varianceBps: computed.varianceBps,
		categories: computed.categories.map((row) => ({ ...row })),
		subtotals: computed.subtotals,
		note: computed.note,
		openCommitments: computed.openCommitments,
		warnings: computed.warnings.map((code) => ({ code })),
		closedAt,
		...(computed.transactions !== undefined
			? { transactions: computed.transactions.map((item) => ({ ...item })) }
			: {}),
		...(computed.commitments !== undefined
			? { commitments: computed.commitments.map((item) => ({ ...item })) }
			: {})
	};
}

function viewFromRecord(record: CloseRecord, items: boolean): CloseView {
	const view: CloseView = {
		month: record.month,
		basis: record.basis,
		cycle: { start: record.cycle.start, end: record.cycle.end },
		status: record.status,
		closedAt: record.closedAt ?? null,
		planned: record.planned,
		actual: record.actual,
		variance: record.variance,
		varianceBps: record.varianceBps,
		categories: record.categories.map((row) => ({
			category: storageToLegacy(row.category),
			planned: row.planned,
			actual: row.actual,
			variance: row.variance,
			varianceBps: row.varianceBps,
			status: row.status,
			plannedSource: row.plannedSource
		})),
		subtotals: {
			cash: { ...record.subtotals.cash },
			card: { ...record.subtotals.card },
			total: { ...record.subtotals.total }
		},
		note: record.note,
		openCommitments: record.openCommitments,
		warnings: warningCodes(record)
	};
	if (items && record.transactions !== undefined) {
		view.transactions = record.transactions.map((item) => ({
			id: item.id,
			date: item.date,
			amount: item.amount,
			description: item.description,
			source: item.source,
			category: storageToLegacy(item.category)
		}));
	}
	if (items && record.commitments !== undefined) {
		view.commitments = record.commitments.map((item) => ({
			id: item.id,
			date: item.date,
			amount: item.amount,
			name: item.name,
			source: item.source,
			category: storageToLegacy(item.category)
		}));
	}
	return view;
}

function warningCodes(record: CloseRecord): string[] {
	return (record.warnings as unknown[]).map((entry) => {
		if (typeof entry === 'string') return entry;
		if (entry && typeof entry === 'object' && 'code' in entry) {
			return String((entry as { code: unknown }).code);
		}
		return String(entry);
	});
}

function recordListItem(record: CloseRecord): Record<string, unknown> {
	return {
		month: record.month,
		basis: record.basis,
		planned: record.planned,
		actual: record.actual,
		variance: record.variance,
		closedAt: record.closedAt ?? null
	};
}

export function formatClose(data: CloseView): string[] {
	const lines = [
		`month ${data.month}`,
		`basis ${data.basis}`,
		`cycle ${data.cycle.start} ${data.cycle.end}`,
		`status ${data.status}`,
		`closedAt ${data.closedAt ?? 'null'}`,
		`planned ${data.planned}`,
		`actual ${data.actual}`,
		`variance ${data.variance} ${data.varianceBps ?? 'null'}`,
		...data.categories.map(
			(row) =>
				`category ${row.category} ${row.planned} ${row.actual} ${row.variance} ${row.varianceBps ?? 'null'} ${row.status} ${row.plannedSource}`
		),
		`subtotal cash ${data.subtotals.cash.planned} ${data.subtotals.cash.actual}`,
		`subtotal card ${data.subtotals.card.planned} ${data.subtotals.card.actual}`,
		`subtotal total ${data.subtotals.total.planned} ${data.subtotals.total.actual}`,
		`note ${data.note ?? 'null'}`,
		`open-commitments ${data.openCommitments}`,
		...data.warnings.map((warning) => `warning ${warning}`),
		...(data.transactions ?? []).map(
			(item) =>
				`transaction ${item.id} ${item.date} ${item.amount} ${item.description} ${item.source} ${item.category}`
		),
		...(data.commitments ?? []).map(
			(item) =>
				`commitment ${item.id} ${item.date} ${item.amount} ${item.name} ${item.source} ${item.category}`
		)
	];
	return lines;
}

function inferCycle(record: CloseRecord): CloseCycleKind {
	if (record.cycle.start === `${record.month}-01` && record.cycle.end === lastDayOfMonth(record.month)) {
		return 'month';
	}
	return 'salary';
}

function cycleOption(value: string | undefined): CloseCycleKind {
	if (value === undefined || value === 'month') return 'month';
	if (value === 'salary') return 'salary';
	throw new Error(`invalid cycle: ${value}`);
}

function basisOption(value: string | undefined): CloseBasis {
	if (value === undefined || value === 'cash') return 'cash';
	if (value === 'card' || value === 'all') return value;
	throw new Error(`invalid basis: ${value}`);
}

function limitOption(value: string): number {
	if (!/^[1-9]\d*$/.test(value)) throw new Error(`invalid limit: ${value}`);
	const limit = Number(value);
	if (!Number.isSafeInteger(limit) || limit > MAX_LIMIT) throw new Error(`invalid limit: ${value}`);
	return limit;
}

function required(args: string[], name: string): string {
	const value = option(args, name);
	if (value === undefined) throw new Error(`missing ${name}`);
	return value;
}

function option(args: string[], name: string): string | undefined {
	const index = args.indexOf(name);
	if (index === -1) return undefined;
	const value = args[index + 1];
	if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${name}`);
	args.splice(index, 2);
	return value;
}

function ensureNoFlags(args: string[]): void {
	if (args.length > 0) throw new Error(`invalid option: ${args[0]}`);
}
