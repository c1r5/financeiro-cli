import {
	advanceMonth,
	collectCommitted,
	essentialMonthly,
	monthsBetween,
	openingIncome,
	projectBalance,
	queryBalances,
	resolveCycle,
	runway as sdkRunway,
	salaryCalendar,
	type Category,
	type RunwayStatus,
	type RunwayWarning,
	type SpendingBasis
} from 'financeiro-sdk';
import type { Storage } from 'financeiro-sdk/sqlite';
import { isLegacyCategory, legacyToStorage } from '../categories/labels';
import { flatOrDefault } from '../settings';
import type { SystemClock } from '../system-clock';
import { isIsoDate } from './daily-view';
import { takeBoolean, type Reply } from './output';

interface RunwayOptions {
	asOf: string;
	horizonDays: number;
	essentials: string[];
	basis: SpendingBasis;
	items: boolean;
}

export interface RunwayView {
	asOf: string;
	currency: string;
	horizonDays: number;
	available: number;
	lowest: { date: string; balance: number; daysFromAsOf: number };
	status: RunwayStatus;
	safetyMargin: number;
	gap: number;
	dailyReduction: number;
	fixedMonthly: number;
	dailyFixed: number;
	cashDays: number | null;
	runwayDays: number | null;
	warnings: RunwayWarning[];
	belowMargin?: Array<{ date: string; balance: number }>;
	fixedCostCycles?: Array<{ start: string; end: string; spent: number }>;
}

const DEFAULT_MONTHS = 6;
const DAYS_PER_MONTH = 30;
const MAX_DAYS = 730;
const MAX_MONTHS = 24;
const DEFAULT_ESSENTIALS = [
	'moradia',
	'contas',
	'mercado',
	'alimentacao',
	'transporte',
	'saude',
	'farmacia',
	'educacao'
];

export async function runRunway(
	args: string[],
	storage: Storage,
	clock: SystemClock,
	reply: Reply
): Promise<void> {
	const action = args[1];
	if (action !== 'show') throw new Error(`unknown runway command: ${action ?? ''}`);
	const flags = args.slice(2);
	const monthsFlag = option(flags, '--months');
	const daysFlag = option(flags, '--days');
	if (monthsFlag !== undefined && daysFlag !== undefined) {
		throw new Error('use either --months or --days');
	}
	const horizonDays =
		daysFlag !== undefined
			? integerOption(daysFlag, '--days', 1, MAX_DAYS)
			: integerOption(monthsFlag ?? String(DEFAULT_MONTHS), '--months', 1, MAX_MONTHS) * DAYS_PER_MONTH;
	const asOf = option(flags, '--date') ?? clock.today();
	if (!isIsoDate(asOf)) throw new Error(`invalid date: ${asOf}`);
	const essentialsFlag = option(flags, '--essentials');
	const essentials = essentialsFlag === undefined ? [...DEFAULT_ESSENTIALS] : stringList(essentialsFlag);
	const basis = basisOption(option(flags, '--basis'));
	const items = takeBoolean(flags, '--items');
	ensureNoFlags(flags);
	const data = await calculateRunway(storage, clock, {
		asOf,
		horizonDays,
		essentials,
		basis,
		items
	});
	reply(formatRunway(data), data);
}

export async function runwayOverview(storage: Storage, clock: SystemClock): Promise<RunwayView> {
	const data = await calculateRunway(storage, clock, {
		asOf: clock.today(),
		horizonDays: DEFAULT_MONTHS * DAYS_PER_MONTH,
		essentials: [...DEFAULT_ESSENTIALS],
		basis: 'cash+card',
		items: false
	});
	return data;
}

export function formatRunway(data: RunwayView): string[] {
	return [
		`asOf ${data.asOf}`,
		`currency ${data.currency}`,
		`horizon-days ${data.horizonDays}`,
		`available ${data.available}`,
		`lowest ${data.lowest.date} ${data.lowest.balance} ${data.lowest.daysFromAsOf}`,
		`status ${data.status}`,
		`safety-margin ${data.safetyMargin}`,
		`gap ${data.gap}`,
		`daily-reduction ${data.dailyReduction}`,
		`fixed-monthly ${data.fixedMonthly}`,
		`daily-fixed ${data.dailyFixed}`,
		`cash-days ${data.cashDays ?? 'null'}`,
		`runway-days ${data.runwayDays ?? 'null'}`,
		...data.warnings.map((warning) => `warning ${warning}`),
		...(data.belowMargin ?? []).map((day) => `below-margin ${day.date} ${day.balance}`),
		...(data.fixedCostCycles ?? []).map(
			(cycle) => `fixed-cost-cycle ${cycle.start} ${cycle.end} ${cycle.spent}`
		)
	];
}

export function runwaySummaryLines(data: RunwayView): string[] {
	return [
		`runway ${data.status} ${data.lowest.date} ${data.lowest.balance} ${data.gap} ${data.runwayDays ?? 'null'} ${data.cashDays ?? 'null'}`,
		...data.warnings.map((warning) => `warning ${warning}`)
	];
}

async function calculateRunway(
	storage: Storage,
	clock: SystemClock,
	options: RunwayOptions
): Promise<RunwayView> {
	const [allAccounts, transactions, recurrings, forecasts, cards, catalog, settings] = await Promise.all([
		storage.ledger.listAccounts(),
		storage.ledger.listTransactions(),
		storage.recurrings.list(),
		storage.forecasts.list(),
		storage.cards.list(),
		storage.categories.read(),
		storage.settings.read()
	]);
	const activeAccounts = allAccounts.filter((account) => account.active);
	const categories = resolveEssentials(options.essentials, catalog);
	const balances = await queryBalances(storage.ledger, {
		today: () => options.asOf,
		now: () => clock.now()
	});
	const available = balances.totalChecking;
	const projected = projectBalance({
		currentBalance: available,
		transactions,
		accounts: allAccounts,
		startsOn: options.asOf,
		horizonDays: options.horizonDays,
		recurrings,
		cards,
		forecasts: [...forecasts].sort(byName),
		retroactiveDays: 0
	});
	const history = closedHistory(options.asOf, 3, recurrings, forecasts, transactions);
	let essentialValue: number;
	let fixedCostCycles: Array<{ start: string; end: string; spent: number }> = [];
	const hasHistory = history.cycles.length > 0;
	if (hasHistory) {
		const essential = essentialMonthly({
			closedCycles: history.cycles,
			transactions,
			recurrings,
			forecasts,
			categories,
			basis: options.basis,
			catalog
		});
		essentialValue = essential.essentialMonthly;
		fixedCostCycles = essential.perCycle.map((cycle) => ({ ...cycle }));
	} else {
		essentialValue = plannedEssential(
			options,
			activeAccounts,
			transactions,
			recurrings,
			forecasts,
			cards,
			categories,
			catalog
		);
	}
	const parsedSettings = flatOrDefault(settings);
	const summary = sdkRunway({
		projected,
		available,
		essentialMonthly: essentialValue,
		safetyMargin: parsedSettings.safetyMargin,
		asOf: options.asOf,
		hasHistory
	});
	const data: RunwayView = {
		asOf: options.asOf,
		currency: parsedSettings.currency,
		horizonDays: options.horizonDays,
		available,
		lowest: { ...summary.lowest },
		status: summary.status,
		safetyMargin: parsedSettings.safetyMargin,
		gap: summary.gap,
		dailyReduction: summary.dailyReduction,
		fixedMonthly: summary.fixedMonthly,
		dailyFixed: summary.dailyFixed,
		cashDays: summary.cashDays,
		runwayDays: summary.runwayDays,
		warnings: [...summary.warnings]
	};
	if (options.items) {
		data.belowMargin = projected
			.filter((day) => day.projectedBalance < parsedSettings.safetyMargin)
			.map((day) => ({ date: day.date, balance: day.projectedBalance }));
		data.fixedCostCycles = fixedCostCycles;
	}
	return data;
}

function plannedEssential(
	options: RunwayOptions,
	accounts: Awaited<ReturnType<Storage['ledger']['listAccounts']>>,
	transactions: Awaited<ReturnType<Storage['ledger']['listTransactions']>>,
	recurrings: Awaited<ReturnType<Storage['recurrings']['list']>>,
	forecasts: Awaited<ReturnType<Storage['forecasts']['list']>>,
	cards: Awaited<ReturnType<Storage['cards']['list']>>,
	categories: string[],
	catalog: Category[]
): number {
	const month = options.asOf.slice(0, 7);
	const cycleInput = { month, asOf: options.asOf, recurrings, forecasts, transactions };
	const cycle = resolveCycle({
		month,
		asOf: options.asOf,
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
		basis: options.basis,
		asOf: options.asOf,
		catalog
	});
	const selected = essentialMonthly({
		closedCycles: [],
		transactions,
		recurrings,
		forecasts,
		categories,
		basis: options.basis,
		catalog
	}).perCategory.map((row) => row.category);
	const sums = new Map(selected.map((category) => [category, 0]));
	const transactionTypes = new Map(transactions.map((transaction) => [transaction.id, transaction.type]));
	for (const item of planned.commitments) {
		if (!sums.has(item.category)) continue;
		if (options.basis === 'cash' && transactionTypes.get(item.id) === 'card-expense') continue;
		sums.set(item.category, (sums.get(item.category) ?? 0) + item.amount);
	}
	return [...sums.values()].reduce((total, amount) => total + amount, 0);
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

function resolveEssentials(raw: string[], catalog: Category[]): string[] {
	return raw.map((token) => {
		const value = isLegacyCategory(token) ? legacyToStorage(token) : token;
		const category = catalog.find((candidate) => candidate.value === value);
		if (!category || !category.flow.includes('expense')) {
			throw new Error(`invalid category: ${token}`);
		}
		return value;
	});
}

function basisOption(value: string | undefined): SpendingBasis {
	if (value === undefined || value === 'cash+card') return 'cash+card';
	if (value === 'cash') return 'cash';
	throw new Error(`invalid basis: ${value}`);
}

function stringList(value: string): string[] {
	const list = value.split(',').filter(Boolean);
	if (list.length === 0) throw new Error('invalid list: ');
	return list;
}

function integerOption(value: string, name: string, min: number, max: number): number {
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

function byName(left: { name: string }, right: { name: string }): number {
	return left.name.localeCompare(right.name);
}
