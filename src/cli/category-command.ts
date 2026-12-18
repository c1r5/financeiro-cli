import type { Category, CategoryFlow } from 'financeiro-sdk';
import type { Storage } from 'financeiro-sdk/sqlite';
import {
	categoryRow,
	createCategory,
	listCategoryRows,
	loadCatalog,
	parseCategoryFlow,
	removableCategory,
	renameCatalogCategory,
	type CategoryRow,
	type CategoryUsage
} from '../categories/catalog';
import { isLegacyCategory, legacyToStorage } from '../categories/labels';
import type { Reply } from './output';
import { recordLines } from './record';

export async function runCategory(args: string[], storage: Storage, reply: Reply): Promise<void> {
	const action = args[1];
	const flags = args.slice(2);
	if (action === 'list') {
		await listCategories(storage, reply);
		return;
	}
	if (action === 'add') {
		await add(flags, storage, reply);
		return;
	}
	if (action === 'rename') {
		await rename(flags, storage, reply);
		return;
	}
	if (action === 'remove') {
		await remove(flags, storage, reply);
		return;
	}
	throw new Error(`unknown category command: ${action}`);
}

export async function listCategories(storage: Storage, reply: Reply): Promise<void> {
	const rows = await listCategoryRows(storage);
	const text = rows.map(({ custom: _custom, ...rest }) => rest);
	reply(recordLines(text), { categories: rows });
}

async function add(flags: string[], storage: Storage, reply: Reply): Promise<void> {
	const name = required(flags, '--name');
	const label = option(flags, '--label');
	const flowFlag = option(flags, '--flow');
	const flow: CategoryFlow[] = flowFlag === undefined ? ['expense'] : parseCategoryFlow(flowFlag);
	const catalog = await loadCatalog(storage);
	const next = createCategory(catalog, { name, label: label ?? name, flow });
	await storage.categories.save(next);
	const created = next.find((category) => category.value === name);
	if (!created) throw new Error(`invalid category: ${name}`);
	const row = categoryRow(created);
	reply([row.value], row);
}

async function rename(flags: string[], storage: Storage, reply: Reply): Promise<void> {
	const name = required(flags, '--name');
	const to = required(flags, '--to');
	const label = option(flags, '--label');
	const catalog = await loadCatalog(storage);
	const from = existing(name, catalog);
	if (isLegacyCategory(from)) throw new Error(`category ${name} is builtin`);
	const next = renameCatalogCategory(catalog, from, to, label);
	const renamed = next.find((category) => category.value === to);
	if (!renamed) throw new Error(`invalid category: ${to}`);
	await storage.transaction(async (tx) => {
		for (const transaction of await tx.ledger.listTransactions()) {
			if (transaction.category !== from) continue;
			await tx.ledger.deleteTransaction(transaction.id);
			await tx.ledger.insertTransaction({ ...transaction, category: to });
		}
		for (const recurring of await tx.recurrings.list()) {
			if (recurring.category !== from) continue;
			await tx.recurrings.save({ ...recurring, category: to });
		}
		for (const forecast of await tx.forecasts.list()) {
			if (forecast.category !== from) continue;
			await tx.forecasts.save({ ...forecast, category: to });
		}
		const budget = await tx.budgets.find(from);
		if (budget) {
			await tx.budgets.remove(from);
			await tx.budgets.save({ ...budget, category: to });
		}
		await tx.categories.save(next);
	});
	const row = categoryRow(renamed);
	reply([row.value], row);
}

async function remove(flags: string[], storage: Storage, reply: Reply): Promise<void> {
	const name = required(flags, '--name');
	const catalog = await loadCatalog(storage);
	const target = existing(name, catalog);
	if (isLegacyCategory(target)) throw new Error(`category ${name} is builtin`);
	const usage = await countUsage(storage, target);
	const next = removableCategory(catalog, target, usage);
	await storage.categories.save(next);
	reply([], { value: name });
}

function existing(name: string, catalog: Category[]): string {
	if (isLegacyCategory(name)) return legacyToStorage(name);
	const current = catalog.find((category) => category.value === name);
	if (!current) throw new Error(`unknown category: ${name}`);
	return current.value;
}

async function countUsage(storage: Storage, value: string): Promise<CategoryUsage> {
	const [transactions, recurrings, forecasts, budget] = await Promise.all([
		storage.ledger.listTransactions(),
		storage.recurrings.list(),
		storage.forecasts.list(),
		storage.budgets.find(value)
	]);
	return {
		transactions: transactions.filter((row) => row.category === value).length,
		recurrings: recurrings.filter((row) => row.category === value).length,
		forecasts: forecasts.filter((row) => row.category === value).length,
		budgets: budget ? 1 : 0
	};
}

function option(args: string[], name: string): string | undefined {
	const index = args.indexOf(name);
	if (index === -1) return undefined;
	const value = args[index + 1];
	if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${name}`);
	args.splice(index, 2);
	return value;
}

function required(args: string[], name: string): string {
	const value = option(args, name);
	if (value === undefined) throw new Error(`missing ${name}`);
	return value;
}
