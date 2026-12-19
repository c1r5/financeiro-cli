import {
	advanceMonth,
	monthsBetween,
	orphanRollovers,
	registerTransaction,
	rolloverEnvelope,
	rolloverWindowStart,
	type Category,
	type RolloverSweep,
	type StoredRollover
} from 'financeiro-sdk';
import type { UuidGenerator } from '../uuid-generator';
import type { Storage } from 'financeiro-sdk/sqlite';
import { loadCatalog } from '../categories/catalog';
import {
	edgeToStorage,
	isBandEdgeCategory,
	isLegacyCategory,
	legacyToStorage,
	storageToLegacy
} from '../categories/labels';
import { flatOrDefault } from '../settings';
import type { SystemClock } from '../system-clock';
import {
	budgetStatus,
	parseBasis,
	type BudgetBasis,
	type BudgetShow
} from './budget-view';
import {
	dailyBudget,
	isIsoDate,
	isMonth,
	resolveAsOf,
	resolveCycleWindow,
	type DailyBudgetInput
} from './daily-view';
import { takeBoolean, type Reply } from './output';
import { recordLines } from './record';

export async function runBudget(
	args: string[],
	storage: Storage,
	clock: SystemClock,
	ids: UuidGenerator,
	reply: Reply
): Promise<void> {
	const action = args[1];
	const flags = args.slice(2);
	if (action === 'set') {
		const catalog = await loadCatalog(storage);
		const category = categoryFlag(flags, catalog);
		const amount = amountFlag(flags);
		const budget = {
			category: edgeToStorage(category, catalog),
			ceiling: amount,
			updatedAt: clock.now()
		};
		await storage.budgets.save(budget);
		reply([category], {
			category,
			amount: budget.ceiling,
			updatedAt: budget.updatedAt
		});
		return;
	}
	if (action === 'rollover') {
		await runRollover(flags, storage, clock, reply);
		return;
	}
	if (action === 'sweep') {
		await runBudgetSweep(flags, storage, clock, ids, reply);
		return;
	}
	if (action === 'list') {
		const listed = budgetData(await storage.budgets.list());
		reply(recordLines(listed), { budgets: listed });
		return;
	}
	if (action === 'remove') {
		const catalog = await loadCatalog(storage);
		const category = categoryFlag(flags, catalog);
		const key = edgeToStorage(category, catalog);
		if (!(await storage.budgets.find(key))) throw new Error(`unknown budget: ${category}`);
		await storage.budgets.remove(key);
		reply([], { category });
		return;
	}
	if (action === 'show') {
		await show(flags, storage, clock, reply);
		return;
	}
	throw new Error(`unknown budget command: ${action}`);
}

async function show(
	flags: string[],
	storage: Storage,
	clock: SystemClock,
	reply: Reply
): Promise<void> {
	const items = takeBoolean(flags, '--items');
	const withRollover = takeBoolean(flags, '--with-rollover');
	const monthFlag = option(flags, '--month');
	const dateFlag = option(flags, '--date');
	const until = option(flags, '--until');
	if (until !== undefined && !isIsoDate(until)) throw new Error(`invalid date: ${until}`);
	const daysFlag = option(flags, '--days');
	const days = daysFlag === undefined ? undefined : positive(daysFlag, 'days');
	if (until !== undefined && days !== undefined) throw new Error('use either --days or --until');
	const salaryDate = option(flags, '--salary-date');
	if (salaryDate !== undefined && !isIsoDate(salaryDate)) {
		throw new Error(`invalid date: ${salaryDate}`);
	}
	const basis = basisFlag(option(flags, '--basis'));
	const { month, asOf } = resolveAsOf(monthFlag, dateFlag, clock.today());
	const result = budgetStatus({
		month,
		asOf,
		settings: flatOrDefault(await storage.settings.read()),
		budgets: await storage.budgets.list(),
		recurrings: await storage.recurrings.list(),
		forecasts: await storage.forecasts.list(),
		transactions: await storage.ledger.listTransactions(),
		cards: await storage.cards.list(),
		accounts: await storage.ledger.listAccounts(),
		basis,
		salaryDate,
		until,
		days,
		items,
		catalog: await loadCatalog(storage),
		withRollover,
		...(withRollover ? { rollovers: await storage.rollovers.list() } : {})
	});
	reply(formatShow(result, items, withRollover), showData(result));
}

function showData(budget: BudgetShow): Record<string, unknown> {
	const { categories, unbudgeted, ...rest } = budget;
	return { ...rest, categories, unbudgeted };
}

function formatShow(budget: BudgetShow, items: boolean, withRollover: boolean): string[] {
	const lines = [
		`month ${budget.month}`,
		`asOf ${budget.asOf}`,
		`cycle ${budget.cycle.start} ${budget.cycle.end} ${budget.cycle.daysRemaining}`,
		`basis ${budget.basis}`,
		`total ${budget.ceiling} ${budget.spent} ${budget.committed} ${budget.remaining} ${budget.percent ?? '-'} ${budget.status}`
	];
	for (const row of budget.categories) {
		lines.push(
			`category ${row.category} ${row.ceiling} ${row.spent} ${row.committed} ${row.remaining} ${row.percent ?? '-'} ${row.status}`
		);
		if (withRollover) {
			lines.push(
				`rollover ${row.category} ${row.base ?? row.ceiling} ${row.carryIn ?? 0} ${row.carryOut ?? 0} ${row.rollover?.mode ?? 'none'} ${row.rollover?.cap ?? '-'} ${row.rollover?.startMonth ?? '-'}`
			);
		}
		if (!items) continue;
		for (const item of row.items ?? []) {
			lines.push(`${item.date} ${item.kind} ${item.amount} ${item.source} ${item.id}`);
		}
	}
	for (const row of budget.unbudgeted) {
		lines.push(`unbudgeted ${row.category} ${row.spent}`);
	}
	for (const warning of budget.warnings) lines.push(`warning ${warning}`);
	return lines;
}

function basisFlag(value: string | undefined): BudgetBasis {
	if (value === undefined) return 'cash';
	return parseBasis(value);
}

export function budgetData(
	items: Array<{ category: string; ceiling?: number; amount?: number; updatedAt?: string }>
): Array<Record<string, unknown>> {
	return items
		.map((item) => ({
			category: storageToLegacy(item.category),
			amount: item.ceiling ?? item.amount ?? 0,
			updatedAt: item.updatedAt
		}))
		.sort((left, right) => {
			if (left.category !== right.category) return left.category < right.category ? -1 : 1;
			return 0;
		});
}

function categoryFlag(flags: string[], catalog: Category[]): string {
	const category = required(flags, '--category');
	if (isLegacyCategory(category)) {
		if (!isBandEdgeCategory(category, catalog)) throw new Error(`invalid category: ${category}`);
		return category;
	}
	const custom = catalog.find((entry) => entry.value === category && !entry.builtin);
	if (!custom || !isBandEdgeCategory(category, catalog)) {
		throw new Error(`invalid category: ${category}`);
	}
	return category;
}

function amountFlag(flags: string[]): number {
	const value = required(flags, '--amount');
	if (!/^\d+$/.test(value)) throw new Error(`invalid amount: ${value}`);
	return Number(value);
}

function required(args: string[], name: string): string {
	const index = args.indexOf(name);
	const value = index === -1 ? undefined : args[index + 1];
	if (value === undefined || value.startsWith('--')) throw new Error(`missing ${name}`);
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

async function runRollover(
	flags: string[],
	storage: Storage,
	clock: SystemClock,
	reply: Reply
): Promise<void> {
	const action = flags[0];
	const rest = flags.slice(1);
	if (action === 'set') {
		const catalog = await loadCatalog(storage);
		const category = categoryFlag(rest, catalog);
		const key = edgeToStorage(category, catalog);
		const budget = await storage.budgets.find(key);
		if (!budget) throw new Error(`no_base_budget: ${category}`);
		const mode = rolloverMode(option(rest, '--mode') ?? 'none');
		const capFlag = option(rest, '--cap');
		const cap = capFlag === undefined ? undefined : nonNegative(capFlag, 'cap');
		const reserveId = option(rest, '--reserve-account');
		if (reserveId !== undefined) await validReserveAccount(storage, reserveId);
		const startFlag = option(rest, '--start');
		if (startFlag !== undefined && !isMonth(startFlag)) throw new Error(`invalid month: ${startFlag}`);
		const startMonth = startFlag ?? clock.today().slice(0, 7);
		const existing = await storage.rollovers.find(key);
		const record: StoredRollover = {
			category: key,
			mode,
			baseCeiling: budget.ceiling,
			startMonth,
			history: existing?.history ?? [],
			...(cap !== undefined ? { cap } : {}),
			...(reserveId !== undefined ? { reserveAccountId: reserveId } : {}),
			...(existing?.sweeps !== undefined ? { sweeps: existing.sweeps } : {})
		};
		await storage.rollovers.save(record);
		reply([category], {
			category,
			mode,
			base: budget.ceiling,
			cap: cap ?? budget.ceiling,
			reserveAccountId: reserveId ?? null,
			startMonth
		});
		return;
	}
	if (action === 'list') {
		const [records, budgets, catalog] = await Promise.all([
			storage.rollovers.list(),
			storage.budgets.list(),
			loadCatalog(storage)
		]);
		const orphans = new Set(orphanRollovers(records, catalog.map((category) => category.value)));
		const budgetByCategory = new Map(budgets.map((budget) => [budget.category, budget.ceiling]));
		const listed: Array<Record<string, unknown>> = records.map((record) => {
			const base = budgetByCategory.get(record.category) ?? record.baseCeiling;
			return {
				category: storageToLegacy(record.category),
				mode: record.mode,
				base,
				cap: record.cap ?? base,
				reserveAccountId: record.reserveAccountId ?? null,
				startMonth: record.startMonth,
				orphan: orphans.has(record.category)
			};
		});
		reply(recordLines(listed), { rollovers: listed });
		return;
	}
	if (action === 'remove') {
		const category = required(rest, '--category');
		const key = isLegacyCategory(category) ? legacyToStorage(category) : category;
		const record = await storage.rollovers.find(key);
		if (!record) throw new Error(`unknown rollover: ${category}`);
		await storage.rollovers.remove(key);
		reply([], { category: storageToLegacy(record.category) });
		return;
	}
	throw new Error(`unknown budget rollover command: ${action ?? ''}`);
}

async function runBudgetSweep(
	flags: string[],
	storage: Storage,
	clock: SystemClock,
	ids: UuidGenerator,
	reply: Reply
): Promise<void> {
	const catalog = await loadCatalog(storage);
	const category = categoryFlag(flags, catalog);
	const categoryKey = edgeToStorage(category, catalog);
	const from = required(flags, '--from');
	const date = required(flags, '--date');
	if (!isIsoDate(date)) throw new Error(`invalid date: ${date}`);
	const selectedMonth = option(flags, '--month');
	if (selectedMonth !== undefined && !isMonth(selectedMonth)) throw new Error(`invalid month: ${selectedMonth}`);
	const rollover = await storage.rollovers.find(categoryKey);
	if (!rollover) throw new Error(`nothing to sweep: ${category}`);
	const budget = await storage.budgets.find(categoryKey);
	if (!budget) throw new Error(`no_base_budget: ${category}`);
	const reserveFlag = option(flags, '--reserve-account');
	const reserveId = reserveFlag ?? rollover.reserveAccountId;
	if (!reserveId) throw new Error('invalid reserve account: not configured');
	const accounts = await storage.ledger.listAccounts();
	const source = accounts.find((account) => account.id === from && account.active);
	if (!source) throw new Error(`invalid account: ${from}`);
	const reserve = accounts.find((account) => account.id === reserveId && account.active && account.category === 'reserve');
	if (!reserve) throw new Error(`invalid reserve account: ${reserveId}`);
	if (from === reserve.id) throw new Error('invalid --from: same account');

	const recurrings = await storage.recurrings.list();
	const forecasts = await storage.forecasts.list();
	const transactions = await storage.ledger.listTransactions();
	const cards = await storage.cards.list();
	const settings = flatOrDefault(await storage.settings.read());
	const dailyInput: DailyBudgetInput = {
		month: date.slice(0, 7),
		asOf: date,
		settings,
		recurrings,
		forecasts,
		transactions,
		cards,
		accounts,
		sources: { recurrings: true, transactions: true, forecasts: false },
		basis: 'cash',
		catalog
	};
	let targetMonth = selectedMonth ?? date.slice(0, 7);
	let targetCycle = cycleFor(dailyInput, targetMonth);
	if (selectedMonth === undefined) {
		const candidates = monthsBetween(advanceMonth(date.slice(0, 7), -60), date.slice(0, 7))
			.map((month) => cycleFor(dailyInput, month))
			.filter((cycle) => cycle.end < date)
			.sort((left, right) => left.end.localeCompare(right.end));
		const latest = candidates.at(-1);
		if (!latest) throw new Error(`invalid cycle: not closed (${targetMonth})`);
		targetCycle = latest;
		targetMonth = latest.start.slice(0, 7);
	}
	if (targetCycle.end >= date) throw new Error(`invalid cycle: not closed (${targetMonth})`);
	const asOfMonth = targetCycle.start.slice(0, 7);
	if (asOfMonth < rollover.startMonth) throw new Error(`nothing to sweep: ${category} ${asOfMonth}`);
	const window = rolloverWindowStart(rollover.startMonth, asOfMonth);
	const history = monthsBetween(window.startMonth, asOfMonth).map((month) => {
		const cycle = cycleFor(dailyInput, month);
		const result = dailyBudget({ ...dailyInput, month, asOf: cycle.end });
		const spent = result.expenses
			.filter((expense) => (isLegacyCategory(expense.category) ? legacyToStorage(expense.category) : expense.category) === categoryKey)
			.reduce((total, expense) => total + expense.amount, 0);
		return { month, spent, committed: 0 };
	});
	const envelope = rolloverEnvelope({
		mode: rollover.mode,
		baseCeiling: budget.ceiling,
		...(rollover.cap !== undefined ? { cap: rollover.cap } : {}),
		startMonth: rollover.startMonth,
		asOfMonth,
		history,
		...(rollover.sweeps !== undefined ? { sweeps: rollover.sweeps } : {})
	});
	if (envelope.sweepable <= 0) throw new Error(`nothing to sweep: ${category} ${asOfMonth}`);
	const nextCycle = cycleFor(dailyInput, advanceMonth(asOfMonth, 1));
	const warnings = nextCycle.start <= date ? ['current_cycle_adjusted'] : [];
	let transactionId = '';
	const sweep: RolloverSweep = { month: asOfMonth, amount: envelope.sweepable };
	await storage.transaction(async (tx) => {
		const transaction = await registerTransaction(
			tx.ledger,
			sdkClock(clock),
			sdkIds(ids),
			{
				date,
				description: `Rollover ${category} ${asOfMonth}`,
				type: 'transfer',
				amount: envelope.sweepable,
				category: legacyToStorage('transferencia'),
				accountId: from,
				destinationAccountId: reserve.id
			},
			catalog
		);
		transactionId = transaction.id;
		await tx.rollovers.save({
			...rollover,
			sweeps: [...(rollover.sweeps ?? []), { ...sweep, transactionId }]
		});
	});
	const data = {
		category,
		month: asOfMonth,
		amount: envelope.sweepable,
		date,
		from,
		reserveAccountId: reserve.id,
		posted: { id: transactionId, amount: envelope.sweepable },
		warnings
	};
	reply(sweepLines(data), data);
}

export function sweepLines(data: {
	category: string;
	month: string;
	amount: number;
	date: string;
	from: string;
	reserveAccountId: string;
	posted: { id: string; amount: number };
	warnings: string[];
}): string[] {
	return [
		`category ${data.category}`,
		`month ${data.month}`,
		`amount ${data.amount}`,
		`date ${data.date}`,
		`from ${data.from}`,
		`reserveAccountId ${data.reserveAccountId}`,
		`posted ${data.posted.id}`,
		...data.warnings.map((warning) => `warning ${warning}`)
	];
}

function cycleFor(input: DailyBudgetInput, month: string) {
	return resolveCycleWindow({
		month,
		asOf: input.asOf,
		recurrings: input.recurrings,
		forecasts: input.forecasts,
		transactions: input.transactions
	});
}

async function validReserveAccount(storage: Storage, id: string): Promise<void> {
	const account = (await storage.ledger.listAccounts()).find((candidate) => candidate.id === id);
	if (!account || !account.active || account.category !== 'reserve') {
		throw new Error(`invalid reserve account: ${id}`);
	}
}

function rolloverMode(value: string): StoredRollover['mode'] {
	if (value === 'none' || value === 'surplus' || value === 'full') return value;
	throw new Error(`invalid mode: ${value}`);
}

function nonNegative(value: string, name: string): number {
	if (!/^\d+$/.test(value)) throw new Error(`invalid ${name}: ${value}`);
	return Number(value);
}

function sdkClock(clock: SystemClock) {
	return { today: () => clock.today(), now: () => clock.now() };
}

function sdkIds(ids: UuidGenerator) {
	return { newId: () => ids.newId() };
}

function positive(value: string, name: string): number {
	if (!/^[1-9]\d*$/.test(value)) throw new Error(`invalid ${name}: ${value}`);
	return Number(value);
}
