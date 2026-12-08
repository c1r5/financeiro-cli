import {
	avancarMes,
	dataUtc,
	diaDaSemana,
	diasNoMes,
	partes,
	somarDias
} from 'financeiro-sdk';
import { BAND_CATEGORIES } from '../budget/band';
import type { Account, Card, Forecast, Recurring, Transaction } from '../model';
import type { Settings } from '../settings/settings';
import {
	debtsInCycle,
	reserveInCycle,
	type NetDebtLine
} from './net';

export type IncomeSource = 'override' | 'planned' | 'actual';

export type DailyWarning =
	| 'no_income'
	| 'negative_remaining'
	| 'cycle_not_started'
	| 'cycle_ended'
	| 'missing_payment'
	| 'no_next_income'
	| 'debt_excess'
	| 'reserve_excess'
	| 'net_negative';

export type ItemSource = 'transaction' | 'recurring' | 'forecast';

export interface DailySources {
	recurrings: boolean;
	transactions: boolean;
	forecasts: boolean;
}

export interface DailyBudgetInput {
	month: string;
	asOf: string;
	settings: Settings;
	recurrings: Recurring[];
	forecasts: Forecast[];
	transactions: Transaction[];
	cards: Card[];
	accounts: Account[];
	income?: number;
	general?: number;
	salaryDate?: string;
	until?: string;
	days?: number;
	sources: DailySources;
	categories?: string[];
	basis?: SpendingBasis;
}

export type SpendingBasis = 'cash' | 'cash+card';

export interface DailyCommitment {
	date: string;
	name: string;
	amount: number;
	category: string;
	source: 'recurring' | 'forecast' | 'transaction';
	id: string;
}

export interface DailyExpense {
	date: string;
	description: string;
	amount: number;
	category: string;
	source: ItemSource;
	id: string;
}

export interface DailyCycle {
	start: string;
	end: string;
	daysRemaining: number;
	includesToday: true;
}

export interface DailyBudget {
	month: string;
	asOf: string;
	currency: string;
	cycle: DailyCycle;
	basis: SpendingBasis;
	income: { amount: number; source: IncomeSource };
	general: { percent: number; ceiling: number };
	committed: number;
	spent: number;
	spentCash: number;
	spentCard: number;
	remaining: number;
	dailyLimit: number;
	debts: { total: number; ceiling: number; excess: number };
	reserve: { contributed: number; ceiling: number; excess: number };
	netRemaining: number;
	dailyLimitNet: number;
	warnings: DailyWarning[];
	commitments: DailyCommitment[];
	expenses: DailyExpense[];
	debtLines: NetDebtLine[];
}

interface SalaryPick {
	date: string;
	amount: number;
	source: 'actual' | 'planned';
}

interface ResolvedCycle {
	start: string;
	end: string;
	noNextIncome: boolean;
	opening: SalaryPick;
}

export const DEFAULT_SOURCES: DailySources = {
	recurrings: true,
	transactions: true,
	forecasts: false
};

export function dailyBudget(input: DailyBudgetInput): DailyBudget {
	const resolved = resolveCycle(input);
	const start = resolved.start;
	const end = resolved.end;
	// Antes do início o ciclo não tem mais dias do que o próprio tamanho: sem o
	// piso em `start`, uma consulta antecipada inflava os dias e derrubava os dois
	// limites diários.
	const countingFrom = input.asOf < start ? start : input.asOf;
	const daysRemaining = Math.max(0, daysBetween(countingFrom, end) + 1);
	const income = baseIncome(input, resolved);
	const percent = input.general ?? input.settings.general;
	const ceiling = ceilingFor(income.amount, input.settings, input.general);
	const realized = collectRealized(input, start, end);
	const basis: SpendingBasis = input.basis ?? 'cash+card';
	const card =
		basis === 'cash+card' && input.asOf >= start
			? cardSpending(input, start, end, input.asOf)
			: emptyCard();
	const commitments = [...realized.commitments, ...card.commitments].sort(byDateThenId);
	const expenses = [...realized.expenses, ...card.expenses].sort(byDateThenId);
	const committed = commitments.reduce((total, item) => total + item.amount, 0);
	const spent = realized.total + card.spent;
	const remaining = ceiling - spent - committed;
	const debts = debtsInCycle({
		recurrings: input.recurrings,
		forecasts: input.forecasts,
		cards: input.cards,
		transactions: input.transactions,
		income: income.amount,
		percent: input.settings.debts,
		window: { start, end },
		today: input.asOf
	});
	const reserve = reserveInCycle({
		accounts: input.accounts,
		transactions: input.transactions,
		income: income.amount,
		percent: input.settings.reserve,
		window: { start, end }
	});
	const netRemaining = Math.max(0, remaining - debts.excess - reserve.excess);
	const dailyLimitNet =
		netRemaining > 0 && daysRemaining > 0 ? Math.floor(netRemaining / daysRemaining) : 0;

	const warnings: DailyWarning[] = [];
	if (income.amount === 0) warnings.push('no_income');
	if (remaining < 0) warnings.push('negative_remaining');
	if (input.asOf < start) warnings.push('cycle_not_started');
	if (daysRemaining <= 0) warnings.push('cycle_ended');
	if (realized.missingPayment) warnings.push('missing_payment');
	if (resolved.noNextIncome) warnings.push('no_next_income');
	if (debts.excess > 0) warnings.push('debt_excess');
	if (reserve.excess > 0) warnings.push('reserve_excess');
	// Sem excesso, o líquido é igual à sobra e `negative_remaining` já avisa.
	if (debts.excess + reserve.excess > 0 && remaining - debts.excess - reserve.excess < 0) {
		warnings.push('net_negative');
	}

	const dailyLimit =
		remaining > 0 && daysRemaining > 0 ? Math.floor(remaining / daysRemaining) : 0;

	return {
		month: input.month,
		asOf: input.asOf,
		currency: input.settings.currency,
		cycle: { start, end, daysRemaining, includesToday: true },
		basis,
		income,
		general: { percent, ceiling },
		committed,
		spent,
		spentCash: realized.total,
		spentCard: card.spent,
		remaining,
		dailyLimit,
		debts: { total: debts.total, ceiling: debts.ceiling, excess: debts.excess },
		reserve: {
			contributed: reserve.contributed,
			ceiling: reserve.ceiling,
			excess: reserve.excess
		},
		netRemaining,
		dailyLimitNet,
		warnings,
		commitments,
		expenses,
		debtLines: debts.lines
	};
}

export function resolveAsOf(
	monthFlag: string | undefined,
	dateFlag: string | undefined,
	today: string
): { month: string; asOf: string } {
	if (monthFlag !== undefined && !isMonth(monthFlag)) {
		throw new Error(`invalid month: ${monthFlag}`);
	}
	if (dateFlag !== undefined && !isIsoDate(dateFlag)) {
		throw new Error(`invalid date: ${dateFlag}`);
	}
	const month = monthFlag ?? (dateFlag ?? today).slice(0, 7);
	if (dateFlag !== undefined) {
		if (dateFlag.slice(0, 7) !== month) {
			throw new Error('invalid value: --date outside --month');
		}
		return { month, asOf: dateFlag };
	}
	if (monthFlag !== undefined) {
		const current = today.slice(0, 7);
		if (monthFlag < current) return { month, asOf: lastDayOfMonth(monthFlag) };
		if (monthFlag > current) return { month, asOf: `${monthFlag}-01` };
	}
	return { month, asOf: today };
}

export function parseSources(value: string): DailySources {
	const tokens = value.split(',').filter((token) => token !== '');
	if (tokens.length === 0) throw new Error('invalid source: ');
	const sources: DailySources = { recurrings: false, transactions: false, forecasts: false };
	for (const token of tokens) {
		if (token === 'recurrings') sources.recurrings = true;
		else if (token === 'transactions') sources.transactions = true;
		else if (token === 'forecasts') sources.forecasts = true;
		else throw new Error(`invalid source: ${token}`);
	}
	return sources;
}

export function parseBandCategories(value: string): string[] {
	const values = value.split(',').filter((token) => token !== '');
	if (values.length === 0) throw new Error('invalid category: ');
	for (const category of values) {
		if (!BAND_CATEGORIES.has(category)) throw new Error(`invalid category: ${category}`);
	}
	return values;
}

export function isMonth(value: string): boolean {
	return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

export function isIsoDate(value: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
	const [year, month, day] = value.split('-').map(Number);
	if (month < 1 || month > 12 || day < 1) return false;
	return day <= diasNoMes(year, month);
}

export function lastDayOfMonth(month: string): string {
	const [year, number] = month.split('-').map(Number);
	return dataUtc(year, number, diasNoMes(year, number));
}

export function daysBetween(from: string, to: string): number {
	return Math.round((utc(to) - utc(from)) / 86_400_000);
}

function utc(date: string): number {
	const { ano, mes, dia } = partes(date);
	return Date.UTC(ano, mes - 1, dia);
}

function ceilingFor(income: number, settings: Settings, general: number | undefined): number {
	if (general !== undefined) return Math.round((income * general) / 100);
	const debts = Math.round((income * settings.debts) / 100);
	const reserve = Math.round((income * settings.reserve) / 100);
	return income - debts - reserve;
}

function resolveCycle(input: DailyBudgetInput): ResolvedCycle {
	const opening = openingSalary(input);
	if (input.until !== undefined) {
		return { start: opening.date, end: input.until, noNextIncome: false, opening };
	}
	if (input.days !== undefined) {
		return {
			start: opening.date,
			end: somarDias(input.asOf, input.days - 1),
			noNextIncome: false,
			opening
		};
	}
	const next = nextSalaryDate(input, opening.date);
	if (next !== undefined) {
		return { start: opening.date, end: somarDias(next, -1), noNextIncome: false, opening };
	}
	return {
		start: opening.date,
		end: lastDayOfMonth(input.month),
		noNextIncome: true,
		opening
	};
}

function openingSalary(input: DailyBudgetInput): SalaryPick {
	const real = salariesInMonth(input, input.month);
	const planned = plannedSalariesInMonth(input, input.month);
	const salaryDate = input.salaryDate;
	if (salaryDate !== undefined) {
		const exact = real.find((transaction) => transaction.date === salaryDate);
		const before = real.filter((transaction) => transaction.date <= salaryDate).at(-1);
		const chosen = exact ?? before ?? real[0];
		if (chosen !== undefined) {
			return { date: salaryDate, amount: chosen.amount, source: 'actual' };
		}
		const plan = planned[0];
		if (plan !== undefined) {
			return { date: salaryDate, amount: plan.amount, source: 'planned' };
		}
		return { date: salaryDate, amount: 0, source: 'actual' };
	}
	const transaction = real[0];
	if (transaction !== undefined) {
		return { date: transaction.date, amount: transaction.amount, source: 'actual' };
	}
	const plan = planned[0];
	if (plan !== undefined) {
		return { date: plan.date, amount: plan.amount, source: 'planned' };
	}
	return { date: `${input.month}-01`, amount: 0, source: 'actual' };
}

function baseIncome(
	input: DailyBudgetInput,
	resolved: ResolvedCycle
): { amount: number; source: IncomeSource } {
	if (input.income !== undefined) return { amount: input.income, source: 'override' };
	return { amount: resolved.opening.amount, source: resolved.opening.source };
}

export function salaryDatesInMonth(input: DailyBudgetInput, month: string): string[] {
	const real = salariesInMonth(input, month).map((transaction) => transaction.date);
	const dates =
		real.length > 0 ? real : plannedSalariesInMonth(input, month).map((planned) => planned.date);
	return [...new Set(dates)].sort();
}

function salariesInMonth(input: DailyBudgetInput, month: string): Transaction[] {
	return input.transactions
		.filter(
			(transaction) =>
				transaction.type === 'income' &&
				transaction.category === 'salario' &&
				transaction.date.slice(0, 7) === month
		)
		.sort((left, right) => {
			if (left.date < right.date) return -1;
			if (left.date > right.date) return 1;
			return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
		});
}

function plannedSalariesInMonth(
	input: DailyBudgetInput,
	month: string
): Array<{ date: string; amount: number }> {
	const dates: Array<{ date: string; amount: number }> = [];
	for (const recurring of input.recurrings) {
		if (!recurring.active || recurring.type !== 'income' || recurring.category !== 'salario') {
			continue;
		}
		const date = recurringOccurrence(recurring, month);
		if (date) dates.push({ date, amount: recurring.expectedAmount });
	}
	for (const forecast of input.forecasts) {
		if (forecast.type !== 'income' || forecast.category !== 'salario') continue;
		if (forecast.frequency === 'daily') continue;
		const date = forecastMonthDate(forecast, month);
		if (date) dates.push({ date, amount: forecast.amountsByDay[date] ?? forecast.amount });
	}
	return dates.sort((left, right) => (left.date < right.date ? -1 : left.date > right.date ? 1 : 0));
}

function nextSalaryDate(input: DailyBudgetInput, start: string): string | undefined {
	const after = input.salaryDate !== undefined ? lastDayOfMonth(input.month) : start;
	let nextReal: string | undefined;
	for (const transaction of input.transactions) {
		if (transaction.type !== 'income' || transaction.category !== 'salario') continue;
		if (transaction.date <= after) continue;
		if (nextReal === undefined || transaction.date < nextReal) nextReal = transaction.date;
	}
	if (nextReal !== undefined) return nextReal;
	let cursor = avancarMes(input.month, 1);
	for (let index = 0; index < 600; index++) {
		const planned = plannedSalariesInMonth(input, cursor);
		if (planned.length > 0) return planned[0]?.date;
		cursor = avancarMes(cursor, 1);
	}
	return undefined;
}

interface Realized {
	total: number;
	missingPayment: boolean;
	commitments: DailyCommitment[];
	expenses: DailyExpense[];
}

function collectRealized(input: DailyBudgetInput, start: string, end: string): Realized {
	const result: Realized = {
		total: 0,
		missingPayment: false,
		commitments: [],
		expenses: []
	};
	const linked = new Set<string>();
	const months = monthsBetween(start, end);
	const cutoff = input.asOf < end ? input.asOf : end;
	const futureStart = somarDias(input.asOf, 1) > start ? somarDias(input.asOf, 1) : start;

	if (input.sources.recurrings) {
		for (const recurring of input.recurrings) {
			if (!recurring.active || recurring.type !== 'expense') continue;
			if (recurring.cardId !== undefined) continue;
			if (!inBand(recurring.category, input.categories)) continue;
			for (const month of months) {
				const date = recurringOccurrence(recurring, month);
				if (!date || date < start || date > end) continue;
				if (recurring.statusByMonth[month] === 'paid') {
					const paymentId = recurring.paymentsByMonth[month];
					const payment =
						paymentId === undefined
							? undefined
							: input.transactions.find((transaction) => transaction.id === paymentId);
					if (payment) {
						applyPaidPayment(
							input,
							payment,
							start,
							end,
							{
								name: recurring.name,
								category: recurring.category,
								source: 'recurring',
								id: recurring.id
							},
							result,
							linked
						);
					} else {
						result.total += recurring.expectedAmount;
						result.missingPayment = true;
						result.expenses.push({
							date,
							description: recurring.name,
							amount: recurring.expectedAmount,
							category: recurring.category,
							source: 'recurring',
							id: recurring.id
						});
					}
				} else {
					result.commitments.push({
						date,
						name: recurring.name,
						amount: recurring.expectedAmount,
						category: recurring.category,
						source: 'recurring',
						id: recurring.id
					});
				}
			}
		}
	}

	if (input.sources.forecasts) {
		for (const forecast of input.forecasts) {
			if (forecast.type !== 'expense') continue;
			if (!inBand(forecast.category, input.categories)) continue;
			if (forecast.frequency === 'daily') {
				for (const date of datesBetween(start, end)) {
					if (!occursOn(forecast, date)) continue;
					if (forecast.statusByDay[date] !== 'paid') continue;
					addForecastPaid(input, forecast, date, start, end, result, linked);
				}
				continue;
			}
			for (const month of months) {
				const date = forecastMonthDate(forecast, month);
				if (!date || date < start || date > end) continue;
				if (forecast.statusByDay[date] === 'paid') {
					addForecastPaid(input, forecast, date, start, end, result, linked);
				} else {
					result.commitments.push({
						date,
						name: forecast.name,
						amount: forecast.amount,
						category: forecast.category,
						source: 'forecast',
						id: forecast.id
					});
				}
			}
		}
	}

	if (input.sources.transactions) {
		for (const transaction of input.transactions) {
			if (transaction.type !== 'expense') continue;
			if (linked.has(transaction.id)) continue;
			if (!inBand(transaction.category, input.categories)) continue;
			if (transaction.date >= start && transaction.date <= cutoff) {
				result.total += transaction.amount;
				result.expenses.push({
					date: transaction.date,
					description: transaction.description,
					amount: transaction.amount,
					category: transaction.category,
					source: 'transaction',
					id: transaction.id
				});
				continue;
			}
			if (transaction.date >= futureStart && transaction.date <= end) {
				result.commitments.push({
					date: transaction.date,
					name: transaction.description,
					amount: transaction.amount,
					category: transaction.category,
					source: 'transaction',
					id: transaction.id
				});
			}
		}
	}

	result.commitments.sort(byDateThenId);
	result.expenses.sort(byDateThenId);
	return result;
}

function addForecastPaid(
	input: DailyBudgetInput,
	forecast: Forecast,
	date: string,
	start: string,
	end: string,
	result: Realized,
	linked: Set<string>
): void {
	const paymentId = forecast.paymentsByDay[date];
	const payment =
		paymentId === undefined
			? undefined
			: input.transactions.find((transaction) => transaction.id === paymentId);
	if (payment) {
		applyPaidPayment(
			input,
			payment,
			start,
			end,
			{
				name: forecast.name,
				category: forecast.category,
				source: 'forecast',
				id: forecast.id
			},
			result,
			linked
		);
		return;
	}
	const amount = forecast.amountsByDay[date] ?? forecast.amount;
	result.total += amount;
	result.expenses.push({
		date,
		description: forecast.name,
		amount,
		category: forecast.category,
		source: 'forecast',
		id: forecast.id
	});
}

function applyPaidPayment(
	input: DailyBudgetInput,
	payment: Transaction,
	start: string,
	end: string,
	fallback: {
		name: string;
		category: string;
		source: 'recurring' | 'forecast';
		id: string;
	},
	result: Realized,
	linked: Set<string>
): void {
	linked.add(payment.id);
	if (payment.type !== 'expense') return;
	if (payment.date < start || payment.date > end) return;
	if (payment.date <= input.asOf) {
		result.total += payment.amount;
		result.expenses.push({
			date: payment.date,
			description: payment.description,
			amount: payment.amount,
			category: payment.category,
			source: 'transaction',
			id: payment.id
		});
		return;
	}
	result.commitments.push({
		date: payment.date,
		name: fallback.name,
		amount: payment.amount,
		category: fallback.category,
		source: fallback.source,
		id: fallback.id
	});
}

function inBand(category: string, categories: string[] | undefined): boolean {
	if (categories !== undefined) return categories.includes(category);
	return BAND_CATEGORIES.has(category);
}

function monthsBetween(start: string, end: string): string[] {
	const first = start.slice(0, 7);
	const last = end.slice(0, 7);
	const months: string[] = [];
	let cursor = first;
	while (cursor <= last && months.length < 1200) {
		months.push(cursor);
		cursor = avancarMes(cursor, 1);
	}
	return months;
}

function datesBetween(start: string, end: string): string[] {
	if (end < start) return [];
	const dates: string[] = [];
	let cursor = start;
	while (cursor <= end && dates.length < 4000) {
		dates.push(cursor);
		cursor = somarDias(cursor, 1);
	}
	return dates;
}

function recurringOccurrence(recurring: Recurring, month: string): string | null {
	const [year, number] = month.split('-').map(Number);
	if (recurring.dueDay > diasNoMes(year, number)) return null;
	const date = `${month}-${String(recurring.dueDay).padStart(2, '0')}`;
	if (date < recurring.startsOn) return null;
	if (recurring.endsOn && date > recurring.endsOn) return null;
	return date;
}

function forecastMonthDate(forecast: Forecast, month: string): string | null {
	if (forecast.frequency === 'once') return forecast.date.slice(0, 7) === month ? forecast.date : null;
	if (forecast.frequency !== 'monthly') return null;
	const [year, number] = month.split('-').map(Number);
	const day = partes(forecast.date).dia;
	if (day > diasNoMes(year, number)) return null;
	const date = `${month}-${String(day).padStart(2, '0')}`;
	if (date < forecast.date) return null;
	if (forecast.endsOn && date > forecast.endsOn) return null;
	if (forecast.excluded.includes(date)) return null;
	return date;
}

function occursOn(forecast: Forecast, date: string): boolean {
	if (date < forecast.date) return false;
	if (forecast.endsOn && date > forecast.endsOn) return false;
	if (forecast.excluded.includes(date)) return false;
	return (forecast.weekdays ?? []).includes(diaDaSemana(date));
}

function byDateThenId(left: { date: string; id: string }, right: { date: string; id: string }): number {
	if (left.date < right.date) return -1;
	if (left.date > right.date) return 1;
	if (left.id < right.id) return -1;
	if (left.id > right.id) return 1;
	return 0;
}

interface CardSlice {
	spent: number;
	commitments: DailyCommitment[];
	expenses: DailyExpense[];
}

function emptyCard(): CardSlice {
	return { spent: 0, commitments: [], expenses: [] };
}

/**
 * Compra no cartão entra na faixa pela competência do mês civil do salário que
 * abre o ciclo, nunca pelo pagamento da fatura. É a mesma janela do bloco de
 * tetos, para os dois números contarem a mesma compra do mesmo jeito.
 */
function cardSpending(
	input: DailyBudgetInput,
	start: string,
	end: string,
	asOf: string
): CardSlice {
	const result = emptyCard();
	const window = cardWindowFor(input, start, end);
	const futureStart = somarDias(asOf, 1) > start ? somarDias(asOf, 1) : start;
	for (const transaction of input.transactions) {
		if (transaction.type !== 'card-expense') continue;
		if (transaction.category === 'cartao-credito') continue;
		if (transaction.date < window.start || transaction.date > window.end) continue;
		if (transaction.date <= asOf) {
			result.spent += transaction.amount;
			result.expenses.push({
				date: transaction.date,
				description: transaction.description,
				amount: transaction.amount,
				category: transaction.category,
				source: 'transaction',
				id: transaction.id
			});
			continue;
		}
		if (transaction.date >= futureStart) {
			result.commitments.push({
				date: transaction.date,
				name: transaction.description,
				amount: transaction.amount,
				category: transaction.category,
				source: 'transaction',
				id: transaction.id
			});
		}
	}
	return result;
}

export function cardWindowFor(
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
