/**
 * Simples Nacional — Anexos III e V.
 *
 * Tabelas da LC 123/2006, Anexo III e Anexo V, na redação vigente desde 2018.
 * Alíquotas em pontos-base: 600 = 6,00%. O Fator R é comparado em pontos-base
 * (1800 = 18%).
 *
 * A tabela é um dado datado: `TABLE_YEAR` acompanha o ano da última revisão
 * conferida e sai no JSON. Revisar quando a Resolução CGSN mudar as faixas.
 */

export const TABLE_YEAR = 2026;

export interface Bracket {
	from: number;
	to: number;
	nominal: number;
	deduction: number;
}

export const ANNEX_III: Bracket[] = [
	{ from: 0, to: 18_000_000, nominal: 600, deduction: 0 },
	{ from: 18_000_000, to: 36_000_000, nominal: 1120, deduction: 936_000 },
	{ from: 36_000_000, to: 72_000_000, nominal: 1350, deduction: 1_764_000 },
	{ from: 72_000_000, to: 180_000_000, nominal: 1600, deduction: 3_564_000 },
	{ from: 180_000_000, to: 360_000_000, nominal: 2100, deduction: 12_564_000 },
	{ from: 360_000_000, to: 480_000_000, nominal: 3300, deduction: 64_800_000 }
];

export const ANNEX_V: Bracket[] = [
	{ from: 0, to: 18_000_000, nominal: 1550, deduction: 0 },
	{ from: 18_000_000, to: 36_000_000, nominal: 1800, deduction: 450_000 },
	{ from: 36_000_000, to: 72_000_000, nominal: 1950, deduction: 990_000 },
	{ from: 72_000_000, to: 180_000_000, nominal: 2050, deduction: 1_710_000 },
	{ from: 180_000_000, to: 360_000_000, nominal: 2300, deduction: 6_210_000 },
	{ from: 360_000_000, to: 480_000_000, nominal: 3050, deduction: 54_000_000 }
];

export const FACTOR_R = 1800;

export type Annex = 'iii' | 'v';

export type SimplesWarning =
	| 'start_of_activity'
	| 'factor_r_below_iii'
	| 'prolabore_below_floor'
	| 'above_rbt12_limit';

export interface SimplesInput {
	month: string;
	revenueMonth: number;
	rbt12: number;
	payroll12: number;
	prolabore: number;
	fees?: number;
	license?: number;
	otherCosts?: number;
	activityStart?: string;
	annex?: 'auto' | Annex;
}

export interface SimplesResult {
	month: string;
	tableYear: number;
	startOfActivity: boolean;
	annex: Annex;
	factorR: number;
	bracket: { index: number; from: number; to: number; nominal: number; deduction: number };
	effective: number;
	das: number;
	comparison?: { annex: Annex; nominal: number; das: number };
	prolabore: number;
	inss: number;
	netProlabore: number;
	fees: number;
	licenseMonthly: number;
	otherCosts: number;
	residualProfit: number;
	available: number;
	minimumProlabore?: number;
	warnings: SimplesWarning[];
}

/**
 * Início de atividade usa a alíquota nominal da primeira faixa do Anexo III,
 * sem parcela a deduzir, nos dois primeiros meses. O Anexo V entra só como
 * comparação de tributo, nunca como caixa.
 */
export function simples(input: SimplesInput): SimplesResult {
	const warnings: SimplesWarning[] = [];
	const fees = input.fees ?? 0;
	const licenseMonthly = Math.round((input.license ?? 0) / 12);
	const otherCosts = input.otherCosts ?? 0;
	const factorR = input.rbt12 > 0 ? Math.round((input.payroll12 * 10_000) / input.rbt12) : 0;
	const startOfActivity = isStartOfActivity(input.month, input.activityStart);
	if (startOfActivity) warnings.push('start_of_activity');
	if (input.rbt12 > 480_000_000) warnings.push('above_rbt12_limit');

	const annex: Annex = startOfActivity
		? input.annex === 'v'
			? 'v'
			: 'iii'
		: input.annex === 'iii' || input.annex === 'v'
			? input.annex
			: factorR >= FACTOR_R
				? 'iii'
				: 'v';

	if (annex === 'iii' && factorR < FACTOR_R && !startOfActivity) {
		warnings.push('factor_r_below_iii');
	}

	const table = annex === 'iii' ? ANNEX_III : ANNEX_V;
	const index = bracketIndex(table, input.rbt12);
	const bracket = table[index]!;
	const effective = startOfActivity
		? bracket.nominal
		: input.rbt12 > 0
			? Math.round((input.rbt12 * bracket.nominal - bracket.deduction * 10_000) / input.rbt12)
			: bracket.nominal;
	const das = Math.round((input.revenueMonth * effective) / 10_000);
	const inss = Math.round((input.prolabore * 1100) / 10_000);
	const netProlabore = input.prolabore - inss;
	const residualProfit =
		input.revenueMonth - das - input.prolabore - fees - licenseMonthly - otherCosts;
	const available = netProlabore + residualProfit;

	const comparison =
		startOfActivity || annex === 'v'
			? startOfActivity
				? { annex: 'v' as Annex, nominal: 1550, das: Math.round((input.revenueMonth * 1550) / 10_000) }
				: undefined
			: undefined;

	const result: SimplesResult = {
		month: input.month,
		tableYear: TABLE_YEAR,
		startOfActivity,
		annex,
		factorR,
		bracket: {
			index: index + 1,
			from: bracket.from,
			to: bracket.to,
			nominal: bracket.nominal,
			deduction: bracket.deduction
		},
		effective,
		das,
		prolabore: input.prolabore,
		inss,
		netProlabore,
		fees,
		licenseMonthly,
		otherCosts,
		residualProfit,
		available,
		warnings
	};
	if (comparison) result.comparison = comparison;
	if (annex === 'v' && !startOfActivity && input.rbt12 > 0) {
		const minimum = Math.round((FACTOR_R * input.rbt12) / 10_000 / 12);
		result.minimumProlabore = minimum;
		if (input.prolabore < minimum) warnings.push('prolabore_below_floor');
	}
	return result;
}

function bracketIndex(table: Bracket[], rbt12: number): number {
	for (let index = 0; index < table.length; index++) {
		if (rbt12 <= table[index]!.to) return index;
	}
	return table.length - 1;
}

function isStartOfActivity(month: string, start: string | undefined): boolean {
	if (start === undefined) return false;
	const [year, number] = start.split('-').map(Number);
	const first = `${year}-${String(number).padStart(2, '0')}`;
	const next = number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, '0')}`;
	return month === first || month === next;
}
