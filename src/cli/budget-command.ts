import type { Category } from 'financeiro-sdk';
import type { Storage } from 'financeiro-sdk/sqlite';
import { loadCatalog } from '../categories/catalog';
import {
	edgeToStorage,
	isBandEdgeCategory,
	isLegacyCategory,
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
import { isIsoDate, resolveAsOf } from './daily-view';
import { takeBoolean, type Reply } from './output';
import { recordLines } from './record';

export async function runBudget(
	args: string[],
	storage: Storage,
	clock: SystemClock,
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
		catalog: await loadCatalog(storage)
	});
	reply(formatShow(result, items), showData(result));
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

function positive(value: string, name: string): number {
	if (!/^[1-9]\d*$/.test(value)) throw new Error(`invalid ${name}: ${value}`);
	return Number(value);
}
