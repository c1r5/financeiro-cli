import {
	lastDayOfMonth,
	netWorth,
	netWorthChange,
	type BreakdownLine,
	type NetWorthAsset,
	type NetWorthSnapshot
} from 'financeiro-sdk';
import type { Storage } from 'financeiro-sdk/sqlite';
import { flatOrDefault } from '../settings';
import type { SystemClock } from '../system-clock';
import type { UuidGenerator } from '../uuid-generator';
import { isIsoDate, isMonth } from './daily-view';
import { takeBoolean, type Reply } from './output';
import { recordLines } from './record';

const KINDS = ['cash', 'investment', 'property', 'vehicle', 'other'] as const;
type AssetKind = (typeof KINDS)[number];

interface ChangeView {
	amount: number | null;
	bps: number | null;
	previousMonth: string | null;
}

interface NetWorthView {
	asOf: string;
	month: string;
	currency: string;
	assets: { ledger: number; manual: number; total: number };
	liabilities: { cards: number; debts: number; total: number };
	net: number;
	change: ChangeView;
	history: Array<{ month: string; net: number }>;
	warnings: string[];
	composition?: Array<Record<string, unknown>>;
	snapshot?: { month: string; createdAt: string; forced: boolean };
}

export async function runNetworth(
	args: string[],
	storage: Storage,
	clock: SystemClock,
	ids: UuidGenerator,
	reply: Reply,
	idempotencyKey?: string
): Promise<void> {
	const action = args[1];
	if (action === 'show') return show(args.slice(2), storage, clock, reply);
	if (action === 'snapshot') return snapshot(args.slice(2), storage, clock, reply, idempotencyKey);
	if (action === 'asset') return asset(args.slice(2), storage, clock, ids, reply, idempotencyKey);
	throw new Error(`unknown networth command: ${action ?? ''}`);
}

export async function networthOverview(
	storage: Storage,
	clock: SystemClock,
	month: string
): Promise<Record<string, unknown>> {
	const snapshot = await storage.networthSnapshots.find(month);
	if (snapshot) {
		const reading = await buildSnapshotReading(storage, snapshot, 0, false);
		return summary(reading);
	}
	const reading = await buildLiveReading(storage, clock, {
		month,
		asOf: clock.today(),
		historyLimit: 0,
		items: false
	});
	return summary({ ...reading, warnings: [...new Set([...reading.warnings, 'no_snapshot'])] });
}

function summary(reading: NetWorthView): Record<string, unknown> {
	return {
		asOf: reading.asOf,
		month: reading.month,
		currency: reading.currency,
		assets: reading.assets,
		liabilities: reading.liabilities,
		net: reading.net,
		change: reading.change,
		warnings: reading.warnings
	};
}

async function show(flags: string[], storage: Storage, clock: SystemClock, reply: Reply): Promise<void> {
	const monthFlag = option(flags, '--month');
	const dateFlag = option(flags, '--date');
	const historyFlag = option(flags, '--history');
	const items = takeBoolean(flags, '--items');
	const excludeDebts = takeBoolean(flags, '--exclude-debts');
	const excludeCardsFlag = option(flags, '--exclude-cards');
	ensureNoFlags(flags);
	const historyLimit = historyFlag === undefined ? undefined : positiveInteger(historyFlag, 'history');
	if (monthFlag !== undefined) {
		if (!isMonth(monthFlag)) throw new Error(`invalid month: ${monthFlag}`);
		const snapshot = await storage.networthSnapshots.find(monthFlag);
		if (!snapshot) {
			throw new Error(`unknown networth snapshot: ${monthFlag} (run networth snapshot --month ${monthFlag})`);
		}
		const data = await buildSnapshotReading(storage, snapshot, historyLimit, items);
		reply(formatNetworth(data), data);
		return;
	}
	const asOf = dateFlag ?? clock.today();
	if (!isIsoDate(asOf)) throw new Error(`invalid date: ${asOf}`);
	const excludeCards = excludeCardsFlag === undefined ? undefined : await validCards(storage, excludeCardsFlag);
	const data = await buildLiveReading(storage, clock, {
		month: asOf.slice(0, 7),
		asOf,
		historyLimit,
		items,
		...(excludeCards !== undefined ? { excludeCards } : {}),
		excludeDebts
	});
	reply(formatNetworth(data), data);
}

async function snapshot(
	flags: string[],
	storage: Storage,
	clock: SystemClock,
	reply: Reply,
	key?: string
): Promise<void> {
	const force = takeBoolean(flags, '--force');
	const monthFlag = option(flags, '--month');
	const dateFlag = option(flags, '--date');
	ensureNoFlags(flags);
	if (monthFlag !== undefined && !isMonth(monthFlag)) throw new Error(`invalid month: ${monthFlag}`);
	if (dateFlag !== undefined && !isIsoDate(dateFlag)) throw new Error(`invalid date: ${dateFlag}`);
	const today = clock.today();
	if (monthFlag !== undefined && monthFlag > today.slice(0, 7)) {
		throw new Error(`invalid month: ${monthFlag}`);
	}
	let month: string;
	let asOf: string;
	if (monthFlag !== undefined) {
		month = monthFlag;
		if (dateFlag !== undefined) {
			if (dateFlag.slice(0, 7) !== month) throw new Error(`invalid date: ${dateFlag}`);
			asOf = dateFlag;
		} else {
			asOf = month === today.slice(0, 7) ? today : lastDayOfMonth(month);
		}
	} else {
		asOf = dateFlag ?? today;
		month = asOf.slice(0, 7);
	}
	if (month > today.slice(0, 7)) throw new Error(`invalid month: ${month}`);
	let data!: NetWorthView;
	const work = async (tx: Storage): Promise<NetWorthView> => {
		const existing = await tx.networthSnapshots.find(month);
		if (existing && !force) {
			const reading = await buildSnapshotReading(tx, existing, undefined, false);
			return {
				...reading,
				warnings: [...new Set([...reading.warnings, 'snapshot_exists'])],
				snapshot: { month, createdAt: existing.createdAt, forced: false }
			};
		}
		const live = await computeLive(tx, asOf);
		const stored: NetWorthSnapshot = {
			month,
			asOf,
			assets: live.assets,
			liabilities: live.liabilityBreakdown,
			net: live.net,
			breakdown: live.breakdown.map((line) => ({ ...line, source: line.source ?? 'account' })),
			createdAt: clock.now()
		};
		await tx.networthSnapshots.save(stored);
		const reading = await buildSnapshotReading(tx, stored, undefined, false);
		const extra = month === today.slice(0, 7) ? ['month_open'] : [];
		return {
			...reading,
			warnings: [...new Set([...reading.warnings, ...extra])],
			snapshot: { month, createdAt: stored.createdAt, forced: force }
		};
	};
	if (key) {
		await storage.transaction(async (tx) => {
			data = await work(tx);
			await tx.idempotency.save(key, { command: 'networth snapshot', result: JSON.stringify(data) });
		});
	} else {
		data = await work(storage);
	}
	reply(formatNetworth(data), data);
}

async function asset(
	flags: string[],
	storage: Storage,
	clock: SystemClock,
	ids: UuidGenerator,
	reply: Reply,
	key?: string
): Promise<void> {
	const action = flags[0];
	const rest = flags.slice(1);
	if (action === 'add') return addAsset(rest, storage, clock, ids, reply, key);
	if (action === 'list') return listAssets(rest, storage, clock, reply);
	if (action === 'update') return updateAsset(rest, storage, clock, reply, key);
	if (action === 'remove') return removeAsset(rest, storage, clock, reply, key);
	throw new Error(`unknown networth asset command: ${action ?? ''}`);
}

async function addAsset(
	flags: string[],
	storage: Storage,
	clock: SystemClock,
	ids: UuidGenerator,
	reply: Reply,
	key?: string
): Promise<void> {
	const name = required(flags, '--name').trim();
	if (!name) throw new Error('invalid name: ');
	const kind = parseKind(required(flags, '--kind'));
	const value = nonnegative(required(flags, '--value'));
	const acquiredOn = option(flags, '--acquired-on');
	if (acquiredOn !== undefined && !isIsoDate(acquiredOn)) throw new Error(`invalid date: ${acquiredOn}`);
	const note = option(flags, '--note');
	ensureNoFlags(flags);
	const asset: NetWorthAsset = {
		id: ids.newId(),
		name,
		kind,
		value,
		active: true,
		...(acquiredOn !== undefined ? { acquiredOn } : {}),
		...(note !== undefined ? { note } : {})
	};
	const payload = { ...assetData(asset), currency: await currency(storage) };
	if (key) {
		await storage.transaction(async (tx) => {
			await tx.networth.save(asset);
			await tx.idempotency.save(key, { command: 'networth asset add', result: JSON.stringify(payload) });
		});
	} else {
		await storage.networth.save(asset);
	}
	reply([asset.id], payload);
}

async function listAssets(flags: string[], storage: Storage, clock: SystemClock, reply: Reply): Promise<void> {
	const all = takeBoolean(flags, '--all');
	ensureNoFlags(flags);
	const rows = (await storage.networth.list())
		.filter((asset) => all || asset.active)
		.map(assetData);
	const data = {
		asOf: clock.today(),
		currency: await currency(storage),
		assets: rows
	};
	reply(recordLines(rows), data);
}

async function updateAsset(
	flags: string[],
	storage: Storage,
	clock: SystemClock,
	reply: Reply,
	key?: string
): Promise<void> {
	const id = required(flags, '--id');
	const name = option(flags, '--name');
	const kind = option(flags, '--kind');
	const value = option(flags, '--value');
	const active = option(flags, '--active');
	ensureNoFlags(flags);
	const existing = await storage.networth.find(id);
	if (!existing) throw new Error(`unknown asset: ${id}`);
	const changes: Partial<Pick<NetWorthAsset, 'name' | 'kind' | 'value' | 'active'>> = {};
	if (name !== undefined) {
		const normalized = name.trim();
		if (!normalized) throw new Error('invalid name: ');
		changes.name = normalized;
	}
	if (kind !== undefined) changes.kind = parseKind(kind);
	if (value !== undefined) changes.value = nonnegative(value);
	if (active !== undefined) {
		if (active !== 'true' && active !== 'false') throw new Error(`invalid active: ${active}`);
		changes.active = active === 'true';
	}
	if (Object.keys(changes).length === 0) throw new Error('nothing to update');
	const next = { ...existing, ...changes };
	const row = assetData(next);
	const payload = { ...row, currency: await currency(storage) };
	if (key) {
		await storage.transaction(async (tx) => {
			await tx.networth.save(next);
			await tx.idempotency.save(key, { command: 'networth asset update', result: JSON.stringify(payload) });
		});
	} else {
		await storage.networth.save(next);
	}
	reply(recordLines([row]), payload);
}

async function removeAsset(
	flags: string[],
	storage: Storage,
	clock: SystemClock,
	reply: Reply,
	key?: string
): Promise<void> {
	const id = required(flags, '--id');
	ensureNoFlags(flags);
	const existing = await storage.networth.find(id);
	if (!existing) throw new Error(`unknown asset: ${id}`);
	const archived = { ...existing, active: false };
	const payload = { ...assetData(archived), currency: await currency(storage) };
	if (key) {
		await storage.transaction(async (tx) => {
			await tx.networth.save(archived);
			await tx.idempotency.save(key, { command: 'networth asset remove', result: JSON.stringify(payload) });
		});
	} else {
		await storage.networth.save(archived);
	}
	reply([], payload);
}

async function buildLiveReading(
	storage: Storage,
	clock: SystemClock,
	options: {
		month: string;
		asOf: string;
		historyLimit: number | undefined;
		items: boolean;
		excludeCards?: string[];
		excludeDebts?: boolean;
	}
): Promise<NetWorthView> {
	const result = await computeLive(storage, options.asOf, options.excludeCards, options.excludeDebts);
	const snapshots = await storage.networthSnapshots.list();
	const previous = previousSnapshot(snapshots, options.month);
	const warnings: string[] = [];
	if (!previous) warnings.push('no_previous_snapshot');
	if (possibleDoubleCount(result.breakdown)) warnings.push('possible_double_count');
	return {
		asOf: options.asOf,
		month: options.month,
		currency: await currency(storage),
		assets: result.assets,
		liabilities: result.liabilityBreakdown,
		net: result.net,
		change: changeView(result.net, previous),
		history: selectHistory(snapshots, options.month, options.historyLimit),
		warnings,
		...(options.items ? { composition: composition(result.breakdown) } : {})
	};
}

async function buildSnapshotReading(
	storage: Storage,
	snapshot: NetWorthSnapshot,
	historyLimit: number | undefined,
	items: boolean
): Promise<NetWorthView> {
	const snapshots = await storage.networthSnapshots.list();
	const previous = previousSnapshot(snapshots, snapshot.month);
	const warnings: string[] = [];
	if (!previous) warnings.push('no_previous_snapshot');
	if (possibleDoubleCount(snapshot.breakdown)) warnings.push('possible_double_count');
	return {
		asOf: snapshot.asOf,
		month: snapshot.month,
		currency: await currency(storage),
		assets: snapshot.assets,
		liabilities: snapshot.liabilities,
		net: snapshot.net,
		change: changeView(snapshot.net, previous),
		history: selectHistory(snapshots, snapshot.month, historyLimit),
		warnings,
		...(items ? { composition: composition(snapshot.breakdown) } : {})
	};
}

async function computeLive(
	storage: Storage,
	asOf: string,
	excludeCards?: string[],
	excludeDebts?: boolean
) {
	const [accounts, transactions, cards, manualAssets, debts] = await Promise.all([
		storage.ledger.listAccounts(),
		storage.ledger.listTransactions(),
		storage.cards.list(),
		storage.networth.list(),
		storage.debtPlans.list()
	]);
	return netWorth({
		accounts,
		cards,
		transactions,
		manualAssets,
		today: asOf,
		debts,
		...(excludeCards !== undefined ? { excludeCards } : {}),
		...(excludeDebts ? { excludeDebts: true } : {})
	});
}

function previousSnapshot(snapshots: NetWorthSnapshot[], month: string): NetWorthSnapshot | null {
	for (let index = snapshots.length - 1; index >= 0; index--) {
		const snapshot = snapshots[index];
		if (snapshot && snapshot.month < month) return snapshot;
	}
	return null;
}

function changeView(current: number, previous: NetWorthSnapshot | null): ChangeView {
	const change = netWorthChange(current, previous?.net ?? null);
	return { ...change, previousMonth: previous?.month ?? null };
}

function selectHistory(
	snapshots: NetWorthSnapshot[],
	month: string,
	limit: number | undefined
): Array<{ month: string; net: number }> {
	const eligible = snapshots.filter((snapshot) => snapshot.month <= month);
	if (limit === 0) return [];
	if (limit !== undefined) {
		return eligible.slice(-limit).map(({ month: entryMonth, net }) => ({ month: entryMonth, net }));
	}
	const latest = eligible.at(-1);
	if (!latest) return [];
	const selected = latest.month === month ? eligible.slice(-2) : [latest];
	return selected.map(({ month: entryMonth, net }) => ({ month: entryMonth, net }));
}

function composition(breakdown: BreakdownLine[]): Array<Record<string, unknown>> {
	return breakdown.map((line) => {
		const source = line.source ?? 'account';
		const base: Record<string, unknown> = {
			source,
			...(source === 'account' ? {} : { id: line.id }),
			name: line.name,
			...(line.kind !== undefined ? { kind: line.kind } : {}),
			amount: line.amount
		};
		return base;
	});
}

function possibleDoubleCount(breakdown: BreakdownLine[]): boolean {
	const accountNames = new Set(
		breakdown
			.filter((line) => line.source === 'account')
			.map((line) => normalizeName(line.name))
	);
	return breakdown.some(
		(line) => line.source === 'asset' && accountNames.has(normalizeName(line.name))
	);
}

function normalizeName(value: string): string {
	return value.trim().toLowerCase();
}

async function validCards(storage: Storage, value: string): Promise<string[]> {
	const ids = value.split(',').map((id) => id.trim()).filter(Boolean);
	if (ids.length === 0) throw new Error('invalid list: ');
	const cards = await storage.cards.list();
	const known = new Set(cards.map((card) => card.id));
	for (const id of ids) {
		if (!known.has(id)) throw new Error(`unknown card: ${id}`);
	}
	return ids;
}

function assetData(asset: NetWorthAsset): Record<string, unknown> {
	return {
		id: asset.id,
		name: asset.name,
		kind: asset.kind,
		value: asset.value,
		active: asset.active,
		acquiredOn: asset.acquiredOn ?? null,
		note: asset.note ?? null
	};
}

export function formatNetworth(data: NetWorthView): string[] {
	const lines = [
		`asOf ${data.asOf}`,
		`month ${data.month}`,
		`currency ${data.currency}`,
		`assets-ledger ${data.assets.ledger}`,
		`assets-manual ${data.assets.manual}`,
		`assets-total ${data.assets.total}`,
		`liabilities-cards ${data.liabilities.cards}`,
		`liabilities-debts ${data.liabilities.debts}`,
		`liabilities-total ${data.liabilities.total}`,
		`net ${data.net}`,
		`change ${data.change.amount ?? 'null'} ${data.change.bps ?? 'null'} ${data.change.previousMonth ?? 'null'}`,
		...data.history.map((entry) => `history ${entry.month} ${entry.net}`),
		...data.warnings.map((warning) => `warning ${warning}`),
		...((data.composition ?? []).map(
			(line) => `composition ${line.source} ${line.id ?? '-'} ${line.name} ${line.amount}`
		)),
		...(data.snapshot
			? [`snapshot ${data.snapshot.month} ${data.snapshot.createdAt} ${data.snapshot.forced}`]
			: [])
	];
	return lines;
}

function parseKind(value: string): AssetKind {
	if (!(KINDS as readonly string[]).includes(value)) throw new Error(`invalid kind: ${value}`);
	return value as AssetKind;
}

function nonnegative(value: string): number {
	if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
		throw new Error(`invalid value: ${value}`);
	}
	return Number(value);
}

function positiveInteger(value: string, name: string): number {
	if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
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
