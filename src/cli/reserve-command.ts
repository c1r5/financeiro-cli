import {
	advanceMonth,
	collectCommitted,
	collectRealized,
	essentialMonthly,
	monthsBetween,
	openingIncome,
	queryBalances,
	reserveCoverage,
	resolveCycle,
	salaryCalendar,
	type ReserveTarget,
	type SpendingBasis
} from 'financeiro-sdk';
import type { Storage } from 'financeiro-sdk/sqlite';
import { legacyToStorage, isLegacyCategory, storageToLegacy } from '../categories/labels';
import { flatOrDefault } from '../settings';
import type { SystemClock } from '../system-clock';
import { isIsoDate } from './daily-view';
import { recordLines } from './record';
import { takeBoolean, type Reply } from './output';

interface ReserveCalculationInput {
	asOf: string;
	months: number;
	basis: SpendingBasis;
	categories: string[];
	accountIds: string[];
	items: boolean;
	monthlyContribution?: number;
	targetMonths?: number;
}

const DEFAULT_MONTHS = 3;
const DEFAULT_ESSENTIALS = ['housing', 'utilities', 'groceries', 'food', 'transport', 'health', 'pharmacy', 'education'];

export async function runReserve(
	args: string[],
	storage: Storage,
	clock: SystemClock,
	reply: Reply,
	idempotencyKey?: string
): Promise<void> {
	const action = args[1];
	if (action === 'show') return show(args.slice(2), storage, clock, reply);
	if (action === 'target') return target(args.slice(2), storage, clock, reply, idempotencyKey);
	throw new Error(`unknown reserve command: ${action ?? ''}`);
}

export async function reserveOverview(storage: Storage, asOf: string, clock: SystemClock): Promise<Record<string, unknown>> {
	const target = (await storage.reserves.read())[0] ?? null;
	const result = await calculate(storage, {
		asOf,
		months: DEFAULT_MONTHS,
		basis: 'cash+card',
		categories: [...DEFAULT_ESSENTIALS],
		accountIds: [],
		items: false
	}, target, clock);
	return { ...result, configured: target !== null };
}

export async function reserveCoverageForCycle(storage: Storage, asOf: string, clock: SystemClock) {
	const summary = await reserveOverview(storage, asOf, clock);
	return {
		coverageBps: summary.coverageBps,
		reserveGap: summary.gap,
		status: summary.status
	};
}

async function show(flags: string[], storage: Storage, clock: SystemClock, reply: Reply): Promise<void> {
	const items = takeBoolean(flags, '--items');
	const months = integerOption(flags, '--months', DEFAULT_MONTHS, 1, 24) ?? DEFAULT_MONTHS;
	const monthlyContribution = integerOption(flags, '--monthly', undefined, 1, Number.MAX_SAFE_INTEGER);
	const targetMonths = integerOption(flags, '--target-months', undefined, 1, 24);
	const asOf = option(flags, '--date') ?? clock.today();
	if (!isIsoDate(asOf)) throw new Error(`invalid date: ${asOf}`);
	const basis = basisOption(option(flags, '--basis'));
	const categories = stringList(option(flags, '--essentials'));
	const accountIds = stringList(option(flags, '--accounts'));
	ensureNoFlags(flags);
	const target = (await storage.reserves.read())[0] ?? null;
	const data = await calculate(storage, {
		asOf,
		months,
		basis,
		categories: categories ?? [...DEFAULT_ESSENTIALS],
		accountIds: accountIds ?? [],
		items,
		monthlyContribution,
		...(targetMonths !== undefined ? { targetMonths } : {})
	}, target, clock);
	const result = { ...data, currency: flatOrDefault(await storage.settings.read()).currency, configured: target !== null };
	reply(formatReserve(result), result);
}

async function target(
	flags: string[], storage: Storage, clock: SystemClock, reply: Reply,
	idempotencyKey?: string
): Promise<void> {
	const action = flags[0];
	const values = flags.slice(1);
	if (action === 'show') {
		ensureNoFlags(values);
		const saved = (await storage.reserves.read())[0] ?? defaultTarget();
		const configured = (await storage.reserves.read()).length > 0;
		const data = { ...targetData(saved, configured), currency: flatOrDefault(await storage.settings.read()).currency };
		return reply(recordLines([data]), data);
	}
	if (action === 'set') {
		const months = integerOption(values, '--months', undefined, 1, 24);
		const by = option(values, '--by');
		if (by !== undefined && !isIsoDate(by)) throw new Error(`invalid date: ${by}`);
		if (by !== undefined && by <= clock.today()) throw new Error('invalid target date: must be future');
		const monthly = integerOption(values, '--monthly', undefined, 1, Number.MAX_SAFE_INTEGER);
		ensureNoFlags(values);
		const current = (await storage.reserves.read())[0] ?? defaultTarget();
		if (months === undefined && by === undefined && monthly === undefined) throw new Error('nothing to update');
		const next: ReserveTarget = {
			targetMonths: months ?? current.targetMonths,
			monthlyContribution: monthly ?? current.monthlyContribution ?? 0,
			updatedAt: clock.now()
		};
		const targetDate = by ?? current.targetDate;
		if (targetDate !== undefined) next.targetDate = targetDate;
		const data = { ...targetData(next, true), currency: flatOrDefault(await storage.settings.read()).currency };
		await saveTarget(storage, next, 'reserve target set', idempotencyKey, data);
		return reply(recordLines([data]), data);
	}
	if (action === 'remove') {
		ensureNoFlags(values);
		const existing = await storage.reserves.read();
		if (existing.length === 0) throw new Error('reserve target not found');
		const data = { removed: true, configured: false };
		if (idempotencyKey === undefined) await storage.reserves.save([]);
		else await storage.transaction(async (tx) => {
			await tx.reserves.save([]);
			await tx.idempotency.save(idempotencyKey, { command: 'reserve target remove', result: JSON.stringify(data) });
		});
		return reply([], data);
	}
	throw new Error(`unknown reserve target command: ${action ?? ''}`);
}

function targetData(target: ReserveTarget, configured: boolean) {
	return {
		configured,
		targetMonths: target.targetMonths,
		targetDate: target.targetDate ?? null,
		monthlyContribution: target.monthlyContribution ?? 0,
		updatedAt: target.updatedAt ?? ''
	};
}

function defaultTarget(): ReserveTarget {
	return { targetMonths: 6, monthlyContribution: 0, updatedAt: '' };
}

async function calculate(
	storage: Storage,
	input: ReserveCalculationInput,
	target: ReserveTarget | null,
	clock: SystemClock
): Promise<Record<string, unknown>> {
	const [allAccounts, transactions, recurrings, forecasts, cards, catalog] = await Promise.all([
		storage.ledger.listAccounts(), storage.ledger.listTransactions(), storage.recurrings.list(),
		storage.forecasts.list(), storage.cards.list(), storage.categories.read()
	]);
	const accounts = allAccounts.filter((account) => account.active);
	const additionalIds = new Set(input.accountIds);
	for (const id of additionalIds) {
		if (!accounts.some((account) => account.id === id)) throw new Error(`unknown reserve account: ${id}`);
	}
	const reserveAccounts = accounts.filter((account) => account.type === 'savings' && account.category === 'reserve');
	const included = new Set([...reserveAccounts.map((account) => account.id), ...additionalIds]);
	const balances = await queryBalances(storage.ledger, { today: () => input.asOf, now: () => clock.now() });
	const reserveBalance = balances.accounts
		.filter((row) => included.has(row.account.id))
		.reduce((total, row) => total + row.balance, 0);
	const history = closedHistory(input.asOf, input.months, recurrings, forecasts, transactions);
	const closedCycles = history.cycles;
	let base: {
		essentialMonthly: number;
		perCategory: Array<{ category: string; average: number }>;
		cycles: Array<{ start: string; end: string; spent: number }>;
	};
	if (closedCycles.length > 0) {
		const essential = essentialMonthly({
			closedCycles,
			transactions,
			recurrings,
			forecasts,
			categories: input.categories.map(toStorageCategory),
			basis: input.basis
		});
		const spentByCycle = closedCycles.map((cycle) => {
			const month = cycle.start.slice(0, 7);
			const cycleInput = { month, asOf: cycle.end, recurrings, forecasts, transactions };
			const resolvedCycle = resolveCycle({
				month,
				asOf: cycle.end,
				income: openingIncome(cycleInput),
				salaryDates: salaryCalendar(cycleInput)
			});
			const collected = collectRealized({
				accounts,
				transactions,
				recurrings,
				forecasts,
				cards,
				cycle: { ...resolvedCycle, start: cycle.start, end: cycle.end },
				basis: input.basis,
				asOf: cycle.end,
				catalog
			});
			return collected.total;
		});
		base = {
			essentialMonthly: essential.essentialMonthly,
			perCategory: essential.perCategory,
			cycles: closedCycles.map((cycle, index) => ({ ...cycle, spent: spentByCycle[index] ?? 0 }))
		};
	} else {
		const month = input.asOf.slice(0, 7);
		const cycleInput = { month, asOf: input.asOf, recurrings, forecasts, transactions };
		const cycle = resolveCycle({
			month,
			asOf: input.asOf,
			income: openingIncome(cycleInput),
			salaryDates: salaryCalendar(cycleInput)
		});
		const planned = collectCommitted({
			accounts,
			transactions,
			recurrings,
			forecasts,
			cards,
			cycle,
			basis: input.basis,
			asOf: input.asOf,
			catalog
		});
		const selected = essentialMonthly({
			closedCycles: [],
			transactions,
			recurrings,
			forecasts,
			categories: input.categories.map(toStorageCategory),
			basis: input.basis,
			catalog
		}).perCategory.map((row) => row.category);
		const sums = new Map(selected.map((category) => [category, 0]));
		const transactionTypes = new Map(transactions.map((transaction) => [transaction.id, transaction.type]));
		for (const item of planned.commitments) {
			if (!sums.has(item.category)) continue;
			if (input.basis === 'cash' && transactionTypes.get(item.id) === 'card-expense') continue;
			sums.set(item.category, (sums.get(item.category) ?? 0) + item.amount);
		}
		const perCategory = selected.map((category) => ({ category, average: sums.get(category) ?? 0 }));
		base = { essentialMonthly: perCategory.reduce((total, row) => total + row.average, 0), perCategory, cycles: [] };
	}
	const effectiveTarget = {
		...(target ?? defaultTarget()),
		...(input.monthlyContribution !== undefined ? { monthlyContribution: input.monthlyContribution } : {}),
		...(input.targetMonths !== undefined ? { targetMonths: input.targetMonths } : {})
	};
	const result = reserveCoverage({
		reserveBalance,
		essentialMonthly: base.essentialMonthly,
		target: effectiveTarget,
		asOf: input.asOf,
		requestedCycles: input.months,
		usedCycles: closedCycles.length
	});
	const warnings = [...result.warnings] as string[];
	if (reserveAccounts.length === 0) warnings.push('accounts_missing');
	return {
		asOf: input.asOf,
		currency: flatOrDefault(await storage.settings.read()).currency,
		reserveBalance,
		accounts: [...included],
		essentialMonthly: base.essentialMonthly,
		basis: input.basis,
		history: {
			requestedCycles: input.months,
			usedCycles: closedCycles.length,
			from: closedCycles[0]?.start ?? null,
			to: closedCycles.at(-1)?.end ?? null
		},
		coverageBps: result.coverageBps,
		targetMonths: result.targetMonths,
		targetAmount: result.targetAmount,
		gap: result.gap,
		monthlyContribution: result.monthlyContribution,
		monthsToTarget: result.monthsToTarget,
		targetDate: result.targetDate,
		requiredMonthly: result.requiredMonthly,
		status: result.status,
		warnings: [...new Set(warnings)],
		...(input.items ? {
			categories: base.perCategory.map((row) => ({
				category: displayCategory(row.category),
				monthlyAverage: row.average,
				shareBps: base.essentialMonthly === 0 ? null : Math.round((row.average * 10000) / base.essentialMonthly)
			})),
			cycles: base.cycles
		} : {})
	};
}

function closedHistory(
	asOf: string,
	requested: number,
	recurrings: Awaited<ReturnType<Storage['recurrings']['list']>>,
	forecasts: Awaited<ReturnType<Storage['forecasts']['list']>>,
	transactions: Awaited<ReturnType<Storage['ledger']['listTransactions']>>
): { cycles: Array<{ start: string; end: string }> } {
	const currentMonth = asOf.slice(0, 7);
	const observedDates = [
		...transactions.map((transaction) => transaction.date),
		...recurrings.map((recurring) => recurring.startsOn),
		...forecasts.map((forecast) => forecast.date)
	];
	const oldestMonth = observedDates.map((date) => date.slice(0, 7)).sort()[0] ?? currentMonth;
	const startMonth = oldestMonth < advanceMonth(currentMonth, -36) ? advanceMonth(currentMonth, -36) : oldestMonth;
	const months = monthsBetween(startMonth, currentMonth);
	const candidates = new Map<string, { start: string; end: string }>();
	for (const month of [...months].reverse()) {
		const input = { month, asOf, recurrings, forecasts, transactions };
		const salaryDates = salaryCalendar(input);
		if (!salaryDates.some((date) => date.slice(0, 7) === month)) continue;
		const cycle = resolveCycle({ month, asOf, income: openingIncome(input), salaryDates });
		if (cycle.end >= asOf) continue;
		candidates.set(`${cycle.start}..${cycle.end}`, { start: cycle.start, end: cycle.end });
	}
	const cycles = [...candidates.values()].sort((left, right) => left.end.localeCompare(right.end));
	return { cycles: cycles.slice(-requested) };
}

function formatReserve(data: Record<string, unknown>): string[] {
	return [
		`asOf ${data.asOf}`,
		`currency ${data.currency}`,
		`reserve-balance ${data.reserveBalance}`,
		`essential-monthly ${data.essentialMonthly}`,
		`coverage-bps ${data.coverageBps ?? 'null'}`,
		`target-months ${data.targetMonths}`,
		`target-amount ${data.targetAmount ?? 'null'}`,
		`gap ${data.gap ?? 'null'}`,
		`monthly-contribution ${data.monthlyContribution}`,
		`months-to-target ${data.monthsToTarget ?? 'null'}`,
		`target-date ${data.targetDate ?? 'null'}`,
		`required-monthly ${data.requiredMonthly ?? 'null'}`,
		`status ${data.status}`,
		...((data.warnings as string[]).map((warning) => `warning ${warning}`)),
		...((data.cycles as Array<{ start: string; end: string; spent: number }> | undefined)?.map((cycle) => `cycle ${cycle.start} ${cycle.end} ${cycle.spent}`) ?? [])
	];
}

async function saveTarget(
	storage: Storage, target: ReserveTarget, command: string, key: string | undefined, result: unknown
): Promise<void> {
	if (!key) return storage.reserves.save([target]);
	await storage.transaction(async (tx) => {
		await tx.reserves.save([target]);
		await tx.idempotency.save(key, { command, result: JSON.stringify(result) });
	});
}

function toStorageCategory(category: string): string {
	return isLegacyCategory(category) ? legacyToStorage(category) : category;
}

function displayCategory(category: string): string {
	return storageToLegacy(category);
}

function basisOption(value: string | undefined): SpendingBasis {
	if (value === undefined || value === 'cash+card') return 'cash+card';
	if (value === 'cash') return 'cash';
	throw new Error(`invalid basis: ${value}`);
}

function stringList(value: string | undefined): string[] | undefined {
	if (value === undefined) return undefined;
	const list = value.split(',').filter(Boolean);
	if (list.length === 0) throw new Error('invalid list: ');
	return list;
}

function integerOption(
	args: string[], name: string, fallback: number | undefined, min: number, max: number
): number | undefined {
	const value = option(args, name);
	if (value === undefined) return fallback;
	if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < min || Number(value) > max) {
		throw new Error(`invalid ${name}: ${value}`);
	}
	return Number(value);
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
