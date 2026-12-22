import {
	budgetStatus as sdkBudgetStatus,
	budgetSummary,
	CATEGORIES,
	monthsBetween,
	orphanRollovers,
	rolloverEnvelope,
	rolloverWindowStart,
	type Account,
	type Card,
	type Category,
	type CategoryBudget as SdkCategoryBudget,
	type Forecast,
	type Recurring,
	type RolloverMode,
	type RolloverWarning,
	type StoredRollover,
	type Transaction
} from 'financeiro-sdk';
import { isLegacyCategory, legacyToStorage, storageToLegacy } from '../categories/labels';
import type { Settings } from '../settings';
import {
	dailyBudget,
	DEFAULT_SOURCES,
	resolveCycleWindow,
	type DailyBudget,
	type DailyBudgetInput
} from './daily-view';

export type BudgetStatus = 'ok' | 'near' | 'over';

export type BudgetBasis = 'cash' | 'cash+card';

export type BudgetWarning =
	| 'no_budget'
	| 'cycle_not_started'
	| 'over_ceiling'
	| 'near_ceiling'
	| 'budgets_exceed_band'
	| RolloverWarning
	| 'orphan_rollover';

export interface BudgetItem {
	date: string;
	kind: 'spent' | 'committed';
	amount: number;
	source: string;
	id: string;
}

export interface BudgetCategory {
	category: string;
	base?: number;
	carryIn?: number;
	ceiling: number;
	spent: number;
	committed: number;
	remaining: number;
	carryOut?: number;
	percent: number | null;
	status: BudgetStatus;
	rollover?: { mode: RolloverMode; cap: number; startMonth: string };
	items?: BudgetItem[];
}

export type BudgetInput = Omit<SdkCategoryBudget, 'ceiling'> & {
	ceiling?: number;
	amount?: number;
};

export interface BudgetShowInput {
	month: string;
	asOf: string;
	settings: Settings;
	budgets: BudgetInput[];
	recurrings: Recurring[];
	forecasts: Forecast[];
	transactions: Transaction[];
	cards: Card[];
	accounts: Account[];
	basis?: BudgetBasis;
	salaryDate?: string;
	until?: string;
	days?: number;
	items?: boolean;
	catalog?: Category[];
	withRollover?: boolean;
	rollovers?: StoredRollover[];
}

export interface BudgetShow {
	month: string;
	asOf: string;
	currency: string;
	cycle: { start: string; end: string; daysRemaining: number };
	basis: BudgetBasis;
	ceiling: number;
	spent: number;
	committed: number;
	remaining: number;
	percent: number | null;
	status: BudgetStatus;
	categories: BudgetCategory[];
	unbudgeted: Array<{ category: string; spent: number }>;
	warnings: BudgetWarning[];
}

export function statusFor(ceiling: number, spent: number, committed: number): {
	remaining: number;
	percent: number | null;
	status: BudgetStatus;
} {
	const remaining = ceiling - spent - committed;
	const percent = ceiling > 0 ? Math.round((spent * 100) / ceiling) : null;
	return { remaining, percent, status: sdkBudgetStatus(remaining, percent) };
}

export function budgetCategories(
	ceilings: Array<{ category: string; ceiling?: number; amount?: number }>,
	spent: Array<{ category: string; amount: number }>,
	committed: Array<{ category: string; amount: number }>
): BudgetCategory[] {
	const spentBy = sumByCategory(spent.map((line) => ({ ...line, category: storageToLegacy(line.category) })));
	const committedBy = sumByCategory(
		committed.map((line) => ({ ...line, category: storageToLegacy(line.category) }))
	);
	return [...ceilings]
		.map((ceiling) => ({
			category: storageToLegacy(ceiling.category),
			ceiling: ceiling.ceiling ?? ceiling.amount ?? 0
		}))
		.sort((left, right) => left.category.localeCompare(right.category))
		.map((ceiling) => {
			const rowSpent = spentBy.get(ceiling.category) ?? 0;
			const rowCommitted = committedBy.get(ceiling.category) ?? 0;
			const { remaining, percent, status } = statusFor(ceiling.ceiling, rowSpent, rowCommitted);
			return {
				category: ceiling.category,
				ceiling: ceiling.ceiling,
				spent: rowSpent,
				committed: rowCommitted,
				remaining,
				percent,
				status
			};
		});
}

function sumByCategory(items: Array<{ category: string; amount: number }>): Map<string, number> {
	const totals = new Map<string, number>();
	for (const item of items) {
		totals.set(item.category, (totals.get(item.category) ?? 0) + item.amount);
	}
	return totals;
}

export function budgetStatus(input: BudgetShowInput): BudgetShow {
	const basis = input.basis ?? 'cash';
	const dailyInput: DailyBudgetInput = {
		month: input.month,
		asOf: input.asOf,
		settings: input.settings,
		recurrings: input.recurrings,
		forecasts: input.forecasts,
		transactions: input.transactions,
		cards: input.cards,
		accounts: input.accounts,
		salaryDate: input.salaryDate,
		until: input.until,
		days: input.days,
		sources: DEFAULT_SOURCES,
		basis,
		catalog: input.catalog
	};
	const daily = dailyBudget(dailyInput);
	const cycle = {
		start: daily.cycle.start,
		end: daily.cycle.end,
		daysRemaining: daily.cycle.daysRemaining
	};
	const warnings: BudgetWarning[] = [];
	const rows = budgetRows(daily, dailyInput, {
		asOf: input.asOf,
		budgets: input.budgets,
		transactions: input.transactions,
		basis,
		items: input.items
	});
	const rollover = input.withRollover
		? applyRollover(input, dailyInput, daily, rows.categories)
		: undefined;
	const categories = rollover?.categories ?? rows.categories;
	const { unbudgeted } = rows;
	if (input.asOf < daily.cycle.start) warnings.push('cycle_not_started');

	const summary = budgetSummary(categories);
	const status = summary.status;
	if (categories.length === 0) warnings.push('no_budget');
	if (status === 'over') warnings.push('over_ceiling');
	else if (status === 'near') warnings.push('near_ceiling');
	if (summary.ceiling > daily.general.ceiling) warnings.push('budgets_exceed_band');
	if (rollover) warnings.push(...rollover.warnings);

	return {
		month: input.month,
		asOf: input.asOf,
		currency: input.settings.currency,
		cycle,
		basis,
		ceiling: summary.ceiling,
		spent: summary.spent,
		committed: summary.committed,
		remaining: summary.remaining,
		percent: summary.percent,
		status,
		categories,
		unbudgeted,
		warnings
	};
}

function applyRollover(
	input: BudgetShowInput,
	dailyInput: DailyBudgetInput,
	daily: DailyBudget,
	rows: BudgetCategory[]
): { categories: BudgetCategory[]; warnings: BudgetWarning[] } {
	const rollovers = input.rollovers ?? [];
	const known = new Set((input.catalog ?? CATEGORIES).map((category) => category.value));
	const orphans = orphanRollovers(rollovers, known);
	const asOfMonth = daily.cycle.start.slice(0, 7);
	const closed = daily.cycle.end < input.asOf;
	const historyCache = new Map<string, Map<string, number>>();
	let hasCapped = false;
	let hasFloored = false;
	let hasTruncated = false;

	const historicalSpent = (month: string): Map<string, number> => {
		const cached = historyCache.get(month);
		if (cached) return cached;
		const cycle = resolveCycleWindow({
			month,
			asOf: `${month}-01`,
			recurrings: dailyInput.recurrings,
			forecasts: dailyInput.forecasts,
			transactions: dailyInput.transactions
		});
		const historical = dailyBudget({
			...dailyInput,
			month,
			asOf: cycle.end,
			salaryDate: undefined,
			until: undefined,
			days: undefined
		});
		const totals = new Map<string, number>();
		for (const expense of historical.expenses) {
			const category = isLegacyCategory(expense.category)
				? legacyToStorage(expense.category)
				: expense.category;
			totals.set(category, (totals.get(category) ?? 0) + expense.amount);
		}
		historyCache.set(month, totals);
		return totals;
	};

	const categories = rows.map((row): BudgetCategory => {
		const category = isLegacyCategory(row.category) ? legacyToStorage(row.category) : row.category;
		const rollover = rollovers.find((candidate) => candidate.category === category);
		if (rollover === undefined || orphans.includes(rollover.category)) {
			return {
				category: row.category,
				base: row.ceiling,
				carryIn: 0,
				ceiling: row.ceiling,
				spent: row.spent,
				committed: row.committed,
				remaining: row.remaining,
				carryOut: 0,
				percent: row.percent,
				status: row.status,
				...(row.items !== undefined ? { items: row.items } : {})
			};
		}

		const window = rolloverWindowStart(rollover.startMonth, asOfMonth);
		hasTruncated ||= window.truncated;
		const history = monthsBetween(window.startMonth, asOfMonth).map((month) => ({
			month,
			spent: month === asOfMonth ? row.spent : historicalSpent(month).get(category) ?? 0,
			committed: month === asOfMonth && !closed ? row.committed : 0
		}));
		const envelope = rolloverEnvelope({
			mode: rollover.mode,
			baseCeiling: row.ceiling,
			...(rollover.cap !== undefined ? { cap: rollover.cap } : {}),
			startMonth: rollover.startMonth,
			asOfMonth,
			history,
			...(rollover.sweeps !== undefined ? { sweeps: rollover.sweeps } : {})
		});
		hasCapped ||= envelope.warnings.includes('carry_capped');
		hasFloored ||= envelope.warnings.includes('carry_floored');
		const { remaining, percent, status } = statusFor(envelope.available, row.spent, row.committed);
		return {
			category: row.category,
			base: row.ceiling,
			carryIn: envelope.carryIn,
			ceiling: envelope.available,
			spent: row.spent,
			committed: row.committed,
			remaining,
			carryOut: envelope.carryOut,
			percent,
			status,
			rollover: { mode: rollover.mode, cap: envelope.cap, startMonth: rollover.startMonth },
			...(row.items !== undefined ? { items: row.items } : {})
		};
	});
	const warnings: BudgetWarning[] = [];
	if (hasCapped) warnings.push('carry_capped');
	if (hasFloored) warnings.push('carry_floored');
	if (hasTruncated) warnings.push('rollover_window_truncated');
	if (orphans.length > 0) warnings.push('orphan_rollover');
	return { categories, warnings };
}

export interface BudgetRowsInput {
	asOf: string;
	budgets: BudgetInput[];
	transactions: Transaction[];
	basis?: BudgetBasis;
	items?: boolean;
}

export function budgetRows(
	daily: DailyBudget,
	_dailyInput: DailyBudgetInput,
	input: BudgetRowsInput
): { categories: BudgetCategory[]; unbudgeted: Array<{ category: string; spent: number }> } {
	const basis = input.basis ?? 'cash';
	const spentByCategory = new Map<string, BudgetItem[]>();
	const committedByCategory = new Map<string, BudgetItem[]>();
	const cardIds = new Set(
		input.transactions
			.filter(
				(transaction) =>
					transaction.type === 'card-expense' && transaction.category !== 'credit-card'
			)
			.map((transaction) => transaction.id)
	);
	const keep = (id: string): boolean => basis === 'cash+card' || !cardIds.has(id);
	if (input.asOf >= daily.cycle.start) {
		for (const expense of daily.expenses) {
			if (!keep(expense.id)) continue;
			pushItem(spentByCategory, expense.category, {
				date: expense.date,
				kind: 'spent',
				amount: expense.amount,
				source: expense.source,
				id: expense.id
			});
		}
		for (const item of daily.commitments) {
			if (!keep(item.id)) continue;
			pushItem(committedByCategory, item.category, {
				date: item.date,
				kind: 'committed',
				amount: item.amount,
				source: item.source,
				id: item.id
			});
		}
	}

	const normalized = input.budgets.map((budget) => ({
		category: storageToLegacy(budget.category),
		ceiling: budget.ceiling ?? budget.amount ?? 0
	}));
	const categories = [...normalized]
		.sort((left, right) => left.category.localeCompare(right.category))
		.map((budget) => categoryRow(budget, spentByCategory, committedByCategory, input.items));

	const budgeted = new Set(normalized.map((budget) => budget.category));
	const unbudgeted: Array<{ category: string; spent: number }> = [];
	for (const [category, items] of spentByCategory) {
		if (budgeted.has(category)) continue;
		const spent = items.reduce((sum, item) => sum + item.amount, 0);
		if (spent <= 0) continue;
		unbudgeted.push({ category, spent });
	}
	unbudgeted.sort((left, right) => left.category.localeCompare(right.category));
	return { categories, unbudgeted };
}

function categoryRow(
	budget: { category: string; ceiling: number },
	spentByCategory: Map<string, BudgetItem[]>,
	committedByCategory: Map<string, BudgetItem[]>,
	withItems: boolean | undefined
): BudgetCategory {
	const spentItems = spentByCategory.get(budget.category) ?? [];
	const committedItems = committedByCategory.get(budget.category) ?? [];
	const spent = spentItems.reduce((sum, item) => sum + item.amount, 0);
	const committed = committedItems.reduce((sum, item) => sum + item.amount, 0);
	const { remaining, percent, status } = statusFor(budget.ceiling, spent, committed);
	const row: BudgetCategory = {
		category: budget.category,
		ceiling: budget.ceiling,
		spent,
		committed,
		remaining,
		percent,
		status
	};
	if (withItems) {
		row.items = [...spentItems, ...committedItems].sort(byDateThenId);
	}
	return row;
}

export function parseBasis(value: string): BudgetBasis {
	if (value === 'cash' || value === 'cash+card') return value;
	throw new Error(`invalid basis: ${value}`);
}

export function budgetText(categories: BudgetCategory[], basis: BudgetBasis = 'cash'): string[] {
	const spent = categories.reduce((sum, row) => sum + row.spent, 0);
	const ceiling = categories.reduce((sum, row) => sum + row.ceiling, 0);
	const lines = [
		`budgets ${spent} ${ceiling} ${totalStatus(categories)}`,
		`budgets-basis ${basis}`
	];
	for (const row of categories) {
		lines.push(
			`budget ${row.category} ${row.spent} ${row.ceiling} ${row.percent ?? '-'} ${row.status}`
		);
	}
	return lines;
}

function totalStatus(categories: BudgetCategory[]): BudgetStatus {
	if (categories.some((row) => row.status === 'over')) return 'over';
	if (categories.some((row) => row.status === 'near')) return 'near';
	return 'ok';
}

function pushItem(map: Map<string, BudgetItem[]>, category: string, item: BudgetItem): void {
	const items = map.get(category);
	if (items) items.push(item);
	else map.set(category, [item]);
}

function byDateThenId(left: BudgetItem, right: BudgetItem): number {
	if (left.date < right.date) return -1;
	if (left.date > right.date) return 1;
	if (left.id < right.id) return -1;
	if (left.id > right.id) return 1;
	return 0;
}
