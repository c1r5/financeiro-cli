import type { Account, Card, CategoryBudget, Forecast, Recurring, Transaction } from '../model';
import type { Settings } from '../settings/settings';
import {
	dailyBudget,
	DEFAULT_SOURCES,
	salaryDatesInMonth,
	type DailyBudget,
	type DailyBudgetInput,
	type DailyCycle
} from '../division/daily';

export type BudgetStatus = 'ok' | 'near' | 'over';

export type BudgetBasis = 'cash' | 'cash+card';

export type BudgetWarning =
	| 'no_budget'
	| 'cycle_not_started'
	| 'over_ceiling'
	| 'near_ceiling'
	| 'budgets_exceed_band';

export interface BudgetItem {
	date: string;
	kind: 'spent' | 'committed';
	amount: number;
	source: string;
	id: string;
}

export interface BudgetCategory {
	category: string;
	ceiling: number;
	spent: number;
	committed: number;
	remaining: number;
	percent: number | null;
	status: BudgetStatus;
	items?: BudgetItem[];
}

export interface BudgetShowInput {
	month: string;
	asOf: string;
	settings: Settings;
	budgets: CategoryBudget[];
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
}

export interface BudgetShow {
	month: string;
	asOf: string;
	currency: string;
	cycle: Omit<DailyCycle, 'includesToday'>;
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

const NEAR_PERCENT = 90;

/**
 * Status de uma categoria ou de um teto. `remaining` negativo vence o
 * percentual, então estourar com teto zero continua `over`.
 */
export function statusFor(ceiling: number, spent: number, committed: number): {
	remaining: number;
	percent: number | null;
	status: BudgetStatus;
} {
	const remaining = ceiling - spent - committed;
	const percent = ceiling > 0 ? Math.round((spent * 100) / ceiling) : null;
	return { remaining, percent, status: statusOf(remaining, percent) };
}

/**
 * Reaproveita o bloco do `budget show` a partir de um ciclo já calculado,
 * sem refazer a leitura do banco.
 */
export function budgetCategories(
	ceilings: CategoryBudget[],
	spent: Array<{ category: string; amount: number }>,
	committed: Array<{ category: string; amount: number }>
): BudgetCategory[] {
	const spentBy = sumByCategory(spent);
	const committedBy = sumByCategory(committed);
	return [...ceilings]
		.sort((left, right) => left.category.localeCompare(right.category))
		.map((ceiling) => {
			const rowSpent = spentBy.get(ceiling.category) ?? 0;
			const rowCommitted = committedBy.get(ceiling.category) ?? 0;
			const { remaining, percent, status } = statusFor(ceiling.amount, rowSpent, rowCommitted);
			return {
				category: ceiling.category,
				ceiling: ceiling.amount,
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
		sources: DEFAULT_SOURCES
	};
	const daily = dailyBudget(dailyInput);
	const cycle = {
		start: daily.cycle.start,
		end: daily.cycle.end,
		daysRemaining: daily.cycle.daysRemaining
	};
	const warnings: BudgetWarning[] = [];
	const { categories, unbudgeted } = budgetRows(daily, dailyInput, {
		asOf: input.asOf,
		budgets: input.budgets,
		transactions: input.transactions,
		basis,
		items: input.items
	});
	if (input.asOf < daily.cycle.start) warnings.push('cycle_not_started');

	const total = categories.reduce(
		(acc, row) => ({
			ceiling: acc.ceiling + row.ceiling,
			spent: acc.spent + row.spent,
			committed: acc.committed + row.committed
		}),
		{ ceiling: 0, spent: 0, committed: 0 }
	);
	const remaining = total.ceiling - total.spent - total.committed;
	const percent = total.ceiling > 0 ? Math.round((total.spent * 100) / total.ceiling) : null;
	const status = totalStatus(categories);

	if (categories.length === 0) warnings.push('no_budget');
	if (status === 'over') warnings.push('over_ceiling');
	else if (status === 'near') warnings.push('near_ceiling');
	if (total.ceiling > daily.general.ceiling) warnings.push('budgets_exceed_band');

	return {
		month: input.month,
		asOf: input.asOf,
		currency: input.settings.currency,
		cycle,
		basis,
		ceiling: total.ceiling,
		spent: total.spent,
		committed: total.committed,
		remaining,
		percent,
		status,
		categories,
		unbudgeted,
		warnings
	};
}

export interface BudgetRowsInput {
	asOf: string;
	budgets: CategoryBudget[];
	transactions: Transaction[];
	basis?: BudgetBasis;
	items?: boolean;
}

/**
 * Monta as linhas do bloco de tetos a partir de um ciclo já calculado. A base
 * `cash+card` usa a janela do cartão da rev. 2; o resto do `division daily`
 * continua em caixa.
 */
export function budgetRows(
	daily: DailyBudget,
	dailyInput: DailyBudgetInput,
	input: BudgetRowsInput
): { categories: BudgetCategory[]; unbudgeted: Array<{ category: string; spent: number }> } {
	const basis = input.basis ?? 'cash';
	const spentByCategory = new Map<string, BudgetItem[]>();
	const committedByCategory = new Map<string, BudgetItem[]>();
	if (input.asOf >= daily.cycle.start) {
		for (const expense of daily.expenses) {
			pushItem(spentByCategory, expense.category, {
				date: expense.date,
				kind: 'spent',
				amount: expense.amount,
				source: expense.source,
				id: expense.id
			});
		}
		for (const item of daily.commitments) {
			pushItem(committedByCategory, item.category, {
				date: item.date,
				kind: 'committed',
				amount: item.amount,
				source: item.source,
				id: item.id
			});
		}
		if (basis === 'cash+card') {
			const futureStart = nextDay(input.asOf);
			const cardWindow = cardWindowFor(dailyInput, daily.cycle.start, daily.cycle.end);
			for (const transaction of input.transactions) {
				if (transaction.type !== 'card-expense') continue;
				if (transaction.category === 'cartao-credito') continue;
				if (transaction.date < cardWindow.start || transaction.date > cardWindow.end) continue;
				if (transaction.date <= input.asOf) {
					pushItem(spentByCategory, transaction.category, {
						date: transaction.date,
						kind: 'spent',
						amount: transaction.amount,
						source: 'transaction',
						id: transaction.id
					});
				} else if (transaction.date >= futureStart) {
					pushItem(committedByCategory, transaction.category, {
						date: transaction.date,
						kind: 'committed',
						amount: transaction.amount,
						source: 'transaction',
						id: transaction.id
					});
				}
			}
		}
	}

	const categories = [...input.budgets]
		.sort((left, right) => left.category.localeCompare(right.category))
		.map((budget) => categoryRow(budget, spentByCategory, committedByCategory, input.items));

	const budgeted = new Set(input.budgets.map((budget) => budget.category));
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
	budget: CategoryBudget,
	spentByCategory: Map<string, BudgetItem[]>,
	committedByCategory: Map<string, BudgetItem[]>,
	withItems: boolean | undefined
): BudgetCategory {
	const spentItems = spentByCategory.get(budget.category) ?? [];
	const committedItems = committedByCategory.get(budget.category) ?? [];
	const spent = spentItems.reduce((sum, item) => sum + item.amount, 0);
	const committed = committedItems.reduce((sum, item) => sum + item.amount, 0);
	const { remaining, percent, status } = statusFor(budget.amount, spent, committed);
	const row: BudgetCategory = {
		category: budget.category,
		ceiling: budget.amount,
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

function statusOf(remaining: number, percent: number | null): BudgetStatus {
	if (remaining < 0) return 'over';
	if (percent !== null && percent >= NEAR_PERCENT) return 'near';
	return 'ok';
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

function nextDay(date: string): string {
	const parsed = new Date(`${date}T00:00:00Z`);
	parsed.setUTCDate(parsed.getUTCDate() + 1);
	return parsed.toISOString().slice(0, 10);
}

/**
 * Compra no cartão conta pela competência do mês civil do salário que abre o
 * ciclo. Quando o mesmo mês tem um segundo ciclo (salário antecipado), o
 * primeiro já termina na véspera dele e o segundo começa no próprio dia, para
 * a mesma compra não entrar nos dois.
 */
function cardWindowFor(
	input: DailyBudgetInput,
	start: string,
	end: string
): { start: string; end: string } {
	const month = start.slice(0, 7);
	const firstSalary = salaryDatesInMonth(input, month)[0];
	const firstDay = `${month}-01`;
	const opensMonth = firstSalary === undefined || firstSalary >= start;
	return { start: opensMonth ? firstDay : start, end };
}
