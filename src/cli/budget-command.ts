import { inBandCategory } from '../budget/band';
import { BudgetRepository } from '../budget/budgets';
import { budgetStatus, type BudgetBasis, type BudgetShow } from '../budget/show';
import { CardRepository } from '../cards/cards';
import { DEFAULT_SOURCES, isIsoDate, resolveAsOf } from '../division/daily';
import { ForecastRepository } from '../forecasts/forecasts';
import type { SqliteLedgerRepository } from '../ledger/sqlite-ledger-repository';
import type { CategoryBudget } from '../model';
import { RecurringRepository } from '../recurring/recurrings';
import { SettingsRepository } from '../settings/settings';
import type { SystemClock } from '../system-clock';
import { takeBoolean, type Reply } from './output';
import { recordLines } from './record';

export async function runBudget(
	args: string[],
	file: string,
	ledger: SqliteLedgerRepository,
	clock: SystemClock,
	reply: Reply
): Promise<void> {
	const action = args[1];
	const flags = args.slice(2);
	const budgets = new BudgetRepository(file);
	try {
		if (action === 'set') {
			const category = categoryFlag(flags);
			const amount = amountFlag(flags);
			const budget: CategoryBudget = { category, amount, updatedAt: clock.now() };
			budgets.save(budget);
			const [record] = budgetData([budget]);
			reply([category], record);
			return;
		}
		if (action === 'list') {
			const listed = budgetData(budgets.list());
			reply(recordLines(listed), { budgets: listed });
			return;
		}
		if (action === 'remove') {
			const category = categoryFlag(flags);
			if (!budgets.find(category)) throw new Error(`unknown budget: ${category}`);
			budgets.remove(category);
			reply([], { category });
			return;
		}
		if (action === 'show') {
			await show(flags, file, ledger, clock, reply, budgets);
			return;
		}
		throw new Error(`unknown budget command: ${action}`);
	} finally {
		budgets.close();
	}
}

const EMPTY_SOURCES = DEFAULT_SOURCES;

async function show(
	flags: string[],
	file: string,
	ledger: SqliteLedgerRepository,
	clock: SystemClock,
	reply: Reply,
	budgets: BudgetRepository
): Promise<void> {
	const items = takeBoolean(flags, '--items');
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
	const settings = new SettingsRepository(file);
	const cards = new CardRepository(file);
	const recurrings = new RecurringRepository(file);
	const forecasts = new ForecastRepository(file);
	try {
		const stored = budgets.list();
		const result = budgetStatus({
			month,
			asOf,
			settings: settings.read(),
			budgets: stored,
			recurrings: recurrings.list(),
			forecasts: forecasts.list(),
			transactions: await ledger.listTransactions(),
			cards: cards.list(),
			accounts: await ledger.listAccounts(),
			basis,
			salaryDate,
			until,
			days,
			items
		});
		reply(formatShow(result, items), showData(result));
	} finally {
		settings.close();
		cards.close();
		recurrings.close();
		forecasts.close();
	}
}

function showData(budget: BudgetShow): Record<string, unknown> {
	const { categories, unbudgeted, ...rest } = budget;
	return { ...rest, categories, unbudgeted };
}

function formatShow(budget: BudgetShow, items: boolean): string[] {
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
	if (value === 'cash' || value === 'cash+card') return value;
	throw new Error(`invalid basis: ${value}`);
}


export function budgetData(items: CategoryBudget[]): Array<Record<string, unknown>> {
	return items.map((item) => ({
		category: item.category,
		amount: item.amount,
		updatedAt: item.updatedAt
	}));
}

function categoryFlag(flags: string[]): string {
	const category = required(flags, '--category');
	if (!inBandCategory(category)) throw new Error(`invalid category: ${category}`);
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

function positive(value: string, name: string): number {
	if (!/^[1-9]\d*$/.test(value)) throw new Error(`invalid ${name}: ${value}`);
	return Number(value);
}
