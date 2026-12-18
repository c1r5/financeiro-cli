import { bandCategories, isDebt, isBandCategory, CATEGORIES, type Category } from 'financeiro-sdk';

export type LegacyCategory = {
	value: string;
	label: string;
	fluxo: Array<'entrada' | 'saida'>;
	grupo?: 'divida';
};

export const LEGACY_CATEGORIES: readonly LegacyCategory[] = [
	{ value: 'salario', label: 'Salário', fluxo: ['entrada'] },
	{ value: 'freelance', label: 'Freelance', fluxo: ['entrada'] },
	{ value: 'rendimentos', label: 'Rendimentos', fluxo: ['entrada'] },
	{ value: 'alimentacao', label: 'Alimentação', fluxo: ['saida'] },
	{ value: 'mercado', label: 'Mercado', fluxo: ['saida'] },
	{ value: 'farmacia', label: 'Farmácia', fluxo: ['saida'] },
	{ value: 'saude', label: 'Saúde', fluxo: ['saida'] },
	{ value: 'transporte', label: 'Transporte', fluxo: ['saida'] },
	{ value: 'moradia', label: 'Moradia', fluxo: ['saida'] },
	{ value: 'contas', label: 'Contas & Consumo', fluxo: ['saida'] },
	{ value: 'assinaturas', label: 'Assinaturas', fluxo: ['saida'] },
	{ value: 'lazer', label: 'Lazer', fluxo: ['saida'] },
	{ value: 'educacao', label: 'Educação', fluxo: ['saida'] },
	{ value: 'investimento', label: 'Investimento', fluxo: ['saida'] },
	{ value: 'poupanca', label: 'Poupança', fluxo: ['saida'] },
	{ value: 'divida', label: 'Dívida', fluxo: ['saida'], grupo: 'divida' },
	{ value: 'impostos', label: 'Impostos', fluxo: ['saida'], grupo: 'divida' },
	{ value: 'outros', label: 'Outros', fluxo: ['entrada', 'saida'] },
	{ value: 'transferencia', label: 'Transferência', fluxo: [] },
	{ value: 'cartao-credito', label: 'Cartão de Crédito', fluxo: [] }
] as const;

const PT_TO_EN: Record<string, string> = {
	salario: 'salary',
	freelance: 'freelance',
	rendimentos: 'earnings',
	alimentacao: 'food',
	mercado: 'groceries',
	farmacia: 'pharmacy',
	saude: 'health',
	transporte: 'transport',
	moradia: 'housing',
	contas: 'utilities',
	assinaturas: 'subscriptions',
	lazer: 'leisure',
	educacao: 'education',
	investimento: 'investment',
	poupanca: 'savings',
	divida: 'debt',
	impostos: 'taxes',
	outros: 'other',
	transferencia: 'transfer',
	'cartao-credito': 'credit-card'
};

const EN_TO_PT = new Map(Object.entries(PT_TO_EN).map(([pt, en]) => [en, pt]));

const BAND_PT = new Set<string>(
	LEGACY_CATEGORIES.filter(
		(category) =>
			category.fluxo.includes('saida') &&
			category.grupo !== 'divida' &&
			category.value !== 'poupanca' &&
			category.value !== 'investimento'
	).map((category) => category.value)
);

export function isLegacyCategory(value: string): boolean {
	return value in PT_TO_EN;
}

export function isBandEdgeCategory(value: string, catalog: Category[]): boolean {
	if (isLegacyCategory(value)) return BAND_PT.has(value);
	const custom = catalog.find((category) => category.value === value && !category.builtin);
	if (!custom) return false;
	return isBandCategory(value, catalog);
}

export function legacyToStorage(value: string): string {
	const mapped = PT_TO_EN[value];
	if (mapped === undefined) throw new Error(`invalid category: ${value}`);
	return mapped;
}

export function storageToLegacy(value: string): string {
	return EN_TO_PT.get(value) ?? value;
}

export function bandStorageCategories(
	categories: string[] | undefined,
	catalog: Category[] = CATEGORIES
): Set<string> {
	if (categories === undefined) return new Set(bandCategories(catalog));
	return new Set(
		categories.map((category) => (isLegacyCategory(category) ? legacyToStorage(category) : category))
	);
}

export function edgeToStorage(value: string, catalog: Category[]): string {
	if (isLegacyCategory(value)) return legacyToStorage(value);
	if (catalog.some((category) => category.value === value && !category.builtin)) return value;
	throw new Error(`invalid category: ${value}`);
}

export function legacyCategoryLabel(value: string): string {
	return LEGACY_CATEGORIES.find((category) => category.value === value)?.label ?? value;
}

export type { Category };
export { CATEGORIES, isDebt };
