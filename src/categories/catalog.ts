import {
	addCategory,
	bandCategories,
	CATEGORIES,
	DomainError,
	removeCategory,
	renameCategory,
	type Category,
	type CategoryFlow
} from 'financeiro-sdk';
import type { Storage } from 'financeiro-sdk/sqlite';
import {
	isLegacyCategory,
	legacyCategoryLabel,
	legacyToStorage,
	storageToLegacy
} from './labels';

export type CategoryRow = {
	value: string;
	label: string;
	flow: CategoryFlow[];
	group: 'debt' | null;
	custom: boolean;
};

export type CategoryUsage = {
	transactions: number;
	recurrings: number;
	forecasts: number;
	budgets: number;
};

const SLUG = /^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$/;
const LABEL_MAX = 60;
const RESERVED_LEGACY = new Set([
	'transferencia',
	'cartao-credito',
	'poupanca',
	'investimento',
	'salario',
	'divida',
	'impostos',
	'outros'
]);

export async function loadCatalog(storage: Storage): Promise<Category[]> {
	const stored = await storage.categories.read();
	return stored.length > 0 ? stored : CATEGORIES;
}

export function parseCategoryFlow(value: string): CategoryFlow[] {
	if (value === 'expense') return ['expense'];
	if (value === 'income') return ['income'];
	if (value === 'both') return ['income', 'expense'];
	throw new Error(`unknown flow: ${value}`);
}

export function validateCategoryLabel(label: string): string {
	if (label.trim().length === 0 || label.length > LABEL_MAX) {
		throw new Error(`invalid label: ${label}`);
	}
	return label;
}

export function categoryRow(category: Category): CategoryRow {
	const builtin = category.builtin;
	const value = builtin ? storageToLegacy(category.value) : category.value;
	const label = builtin
		? isLegacyCategory(value)
			? legacyCategoryLabel(value)
			: (category.label ?? category.value)
		: (category.label ?? category.value);
	return {
		value,
		label,
		flow: [...category.flow],
		group: category.group === 'debt' ? 'debt' : null,
		custom: !builtin
	};
}

export async function listCategoryRows(storage: Storage): Promise<CategoryRow[]> {
	const catalog = await loadCatalog(storage);
	const builtins = catalog.filter((category) => category.builtin).map(categoryRow);
	const customs = catalog
		.filter((category) => !category.builtin)
		.map(categoryRow)
		.sort((left, right) => (left.value < right.value ? -1 : left.value > right.value ? 1 : 0));
	return [...builtins, ...customs];
}

export function resolveCategory(value: string, catalog: Category[], flow?: CategoryFlow): string {
	if (isLegacyCategory(value)) return legacyToStorage(value);
	const custom = catalog.find((category) => category.value === value && !category.builtin);
	if (!custom) throw new Error(`invalid category: ${value}`);
	if (flow !== undefined && !custom.flow.includes(flow)) {
		throw new Error(`invalid category: ${value} for ${flow}`);
	}
	return value;
}

export function assertNewCategory(name: string, catalog: Category[]): void {
	if (RESERVED_LEGACY.has(name)) throw new Error(`invalid category: ${name}`);
	if (isLegacyCategory(name) || catalog.some((category) => category.value === name)) {
		throw new Error(`category ${name} already exists`);
	}
	if (!SLUG.test(name)) throw new Error(`invalid category: ${name}`);
}

export function createCategory(
	catalog: Category[],
	input: { name: string; label?: string; flow: CategoryFlow[] }
): Category[] {
	assertNewCategory(input.name, catalog);
	const label = input.label === undefined ? undefined : validateCategoryLabel(input.label);
	try {
		return addCategory(catalog, {
			value: input.name,
			flow: [...input.flow],
			...(label !== undefined ? { label } : {})
		});
	} catch (error) {
		if (error instanceof DomainError) throw new Error(`invalid category: ${input.name}`);
		throw error;
	}
}

export interface CategoryWriteOptions {
	create?: boolean;
	flow?: string;
	label?: string;
}

export function resolveCategoryForWrite(
	value: string,
	catalog: Category[],
	flow: CategoryFlow | undefined,
	options: CategoryWriteOptions = {}
): { category: string; catalog: Category[] } {
	const create = options.create === true;
	if (options.flow !== undefined && !create) {
		throw new Error('invalid --flow: requires --create-category');
	}
	if (options.label !== undefined && !create) {
		throw new Error('invalid --label: requires --create-category');
	}
	if (options.flow !== undefined) {
		const requested = parseCategoryFlow(options.flow);
		if (flow === undefined) throw new Error(`invalid flow: ${options.flow} for transfer`);
		if (!requested.includes(flow)) {
			throw new Error(`invalid flow: ${options.flow} for ${flow}`);
		}
	}
	if (isLegacyCategory(value)) {
		return { category: legacyToStorage(value), catalog };
	}
	const custom = catalog.find((category) => category.value === value && !category.builtin);
	if (custom) {
		if (flow === undefined) throw new Error(`invalid category: ${value} for transfer`);
		if (!custom.flow.includes(flow)) throw new Error(`invalid category: ${value} for ${flow}`);
		return { category: value, catalog };
	}
	if (!create) throw new Error(`invalid category: ${value}`);
	if (flow === undefined) throw new Error(`invalid category: ${value} for transfer`);
	if (RESERVED_LEGACY.has(value)) throw new Error(`invalid category: ${value}`);
	if (!SLUG.test(value)) throw new Error(`invalid category: ${value}`);
	if (catalog.some((category) => category.value === value)) {
		throw new Error(`invalid category: ${value}`);
	}
	const requested: CategoryFlow[] = options.flow === undefined ? [flow] : parseCategoryFlow(options.flow);
	const next = createCategory(catalog, {
		name: value,
		...(options.label !== undefined ? { label: options.label } : {}),
		flow: requested
	});
	return { category: value, catalog: next };
}

export function renameCatalogCategory(
	catalog: Category[],
	from: string,
	to: string,
	label?: string
): Category[] {
	const current = catalog.find((category) => category.value === from);
	if (!current) throw new Error(`unknown category: ${from}`);
	if (current.builtin) throw new Error(`category ${from} is builtin`);
	if (RESERVED_LEGACY.has(to)) throw new Error(`invalid category: ${to}`);
	if (isLegacyCategory(to) || catalog.some((category) => category.value === to)) {
		throw new Error(`category ${to} already exists`);
	}
	if (!SLUG.test(to)) throw new Error(`invalid category: ${to}`);
	const checked = label === undefined ? undefined : validateCategoryLabel(label);
	try {
		return renameCategory(catalog, from, to, checked).catalog;
	} catch (error) {
		if (error instanceof DomainError) {
			if (error.code === 'unknown_category') throw new Error(`unknown category: ${from}`);
			throw new Error(`invalid category: ${to}`);
		}
		throw error;
	}
}

export function removableCategory(
	catalog: Category[],
	value: string,
	usage: CategoryUsage
): Category[] {
	const current = catalog.find((category) => category.value === value);
	if (!current) throw new Error(`unknown category: ${value}`);
	if (current.builtin) throw new Error(`category ${value} is builtin`);
	if (usage.transactions + usage.recurrings + usage.forecasts + usage.budgets > 0) {
		throw new Error(
			`category ${value} is in use: transactions ${usage.transactions}, recurrings ${usage.recurrings}, forecasts ${usage.forecasts}, budgets ${usage.budgets}; rename it or run budget remove`
		);
	}
	try {
		return removeCategory(catalog, value, usage);
	} catch (error) {
		if (error instanceof DomainError) throw new Error(`category ${value} is in use`);
		throw error;
	}
}

export { bandCategories };
