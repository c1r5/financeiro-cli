import { inBandCategory } from '../budget/band';
import { BudgetRepository } from '../budget/budgets';
import type { CategoryBudget } from '../model';
import type { SystemClock } from '../system-clock';
import { recordLines } from './record';
import type { Reply } from './output';

export function runBudget(
	args: string[],
	file: string,
	clock: SystemClock,
	reply: Reply
): void {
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
		}		throw new Error(`unknown budget command: ${action}`);
	} finally {
		budgets.close();
	}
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
