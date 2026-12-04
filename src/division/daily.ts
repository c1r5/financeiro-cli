import {
	avancarMes,
	CATEGORIAS,
	dataUtc,
	diaDaSemana,
	diasNoMes,
	partes,
	somarDias
} from 'financeiro-sdk';
import type { Forecast, Recurring, Transaction } from '../model';
import { divideIncome, isDebtCategory } from '../sdk';
import type { Settings } from '../settings/settings';

export type IncomeSource = 'override' | 'planned' | 'actual';

export type DailyWarning =
	| 'no_income'
	| 'negative_remaining'
	| 'cycle_ended'
	| 'missing_payment'
	| 'no_next_income';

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
	income?: number;
	general?: number;
	until?: string;
	days?: number;
	sources: DailySources;
	categories?: string[];
}

export interface DailyCommitment {
	date: string;
	name: string;
	amount: number;
	category: string;
	source: 'recurring' | 'forecast';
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
	income: { amount: number; source: IncomeSource };
	general: { percent: number; ceiling: number };
	committed: number;
	spent: number;
	remaining: number;
	dailyLimit: number;
	warnings: DailyWarning[];
	commitments: DailyCommitment[];
	expenses: DailyExpense[];
}

export const DEFAULT_SOURCES: DailySources = {
	recurrings: true,
	transactions: true,
	forecasts: false
};

export function dailyBudget(input: DailyBudgetInput): DailyBudget {
	const start = `${input.month}-01`;
	const cycleEnd = resolveCycleEnd(input);
	const end = cycleEnd.end;
	const daysRemaining = daysBetween(input.asOf, end) + 1;
	const income = baseIncome(input);
	const percent = input.general ?? input.settings.general;
	const ceiling = ceilingFor(income.amount, input.settings, input.general);
	const realized = collectRealized(input, start, end);
	const committed = realized.commitments.reduce((total, item) => total + item.amount, 0);
	const spent = realized.total;
	const remaining = ceiling - spent - committed;

	const warnings: DailyWarning[] = [];
	if (income.amount === 0) warnings.push('no_income');
	if (remaining < 0) warnings.push('negative_remaining');
	if (daysRemaining <= 0) warnings.push('cycle_ended');
	if (realized.missingPayment) warnings.push('missing_payment');
	if (cycleEnd.noNextIncome) warnings.push('no_next_income');

	const dailyLimit =
		remaining > 0 && daysRemaining > 0 ? Math.floor(remaining / daysRemaining) : 0;

	return {
		month: input.month,
		asOf: input.asOf,
		currency: input.settings.currency,
		cycle: { start, end, daysRemaining, includesToday: true },
		income,
		general: { percent, ceiling },
		committed,
		spent,
		remaining,
		dailyLimit,
		warnings,
		commitments: realized.commitments,
		expenses: realized.expenses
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
	const allowed = new Set<string>(
		CATEGORIAS.filter(
			(category) =>
				category.fluxo.includes('saida') &&
				!isDebtCategory(category.value) &&
				category.value !== 'poupanca' &&
				category.value !== 'investimento'
		).map((category) => category.value)
	);
	for (const category of values) {
		if (!allowed.has(category)) throw new Error(`invalid category: ${category}`);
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

function baseIncome(input: DailyBudgetInput): { amount: number; source: IncomeSource } {
	if (input.income !== undefined) return { amount: input.income, source: 'override' };
	const [year, month] = input.month.split('-').map(Number);
	const split = divideIncome({
		recurrings: input.recurrings,
		forecasts: input.forecasts,
		month,
		year,
		settings: input.settings
	});
	if (split.income > 0) return { amount: split.income, source: 'planned' };
	const start = `${input.month}-01`;
	const end = lastDayOfMonth(input.month);
	const actual = input.transactions
		.filter(
			(transaction) =>
				transaction.type === 'income' && transaction.date >= start && transaction.date <= end
		)
		.reduce((total, transaction) => total + transaction.amount, 0);
	return { amount: actual, source: 'actual' };
}

function resolveCycleEnd(input: DailyBudgetInput): { end: string; noNextIncome: boolean } {
	if (input.until !== undefined) return { end: input.until, noNextIncome: false };
	if (input.days !== undefined) {
		return { end: somarDias(input.asOf, input.days - 1), noNextIncome: false };
	}
	const monthEnd = lastDayOfMonth(input.month);
	const inMonth = incomeDatesInMonth(input.month, input.recurrings, input.forecasts).sort();
	const last = inMonth.at(-1);
	if (last === undefined) return { end: monthEnd, noNextIncome: true };
	let cursor = avancarMes(input.month, 1);
	for (let index = 0; index < 600; index++) {
		const next = incomeDatesInMonth(cursor, input.recurrings, input.forecasts).sort();
		if (next.length > 0) return { end: somarDias(next[0], -1), noNextIncome: false };
		cursor = avancarMes(cursor, 1);
	}
	return { end: monthEnd, noNextIncome: true };
}

function incomeDatesInMonth(
	month: string,
	recurrings: Recurring[],
	forecasts: Forecast[]
): string[] {
	const dates: string[] = [];
	for (const recurring of recurrings) {
		if (!recurring.active || recurring.type !== 'income') continue;
		const date = recurringOccurrence(recurring, month);
		if (date) dates.push(date);
	}
	for (const forecast of forecasts) {
		if (forecast.type !== 'income' || forecast.frequency === 'daily') continue;
		const date = forecastMonthDate(forecast, month);
		if (date) dates.push(date);
	}
	return dates;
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

	if (input.sources.recurrings) {
		for (const recurring of input.recurrings) {
			if (!recurring.active || recurring.type !== 'expense') continue;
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
						linked.add(payment.id);
						result.total += payment.amount;
						result.expenses.push({
							date: payment.date,
							description: payment.description,
							amount: payment.amount,
							category: payment.category,
							source: 'transaction',
							id: payment.id
						});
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
				for (const date of datesBetween(start, cutoff)) {
					if (!occursOn(forecast, date)) continue;
					if (forecast.statusByDay[date] !== 'paid') continue;
					addForecastPaid(input, forecast, date, result, linked);
				}
				continue;
			}
			for (const month of months) {
				const date = forecastMonthDate(forecast, month);
				if (!date || date < start || date > end) continue;
				if (forecast.statusByDay[date] === 'paid') {
					addForecastPaid(input, forecast, date, result, linked);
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
			if (transaction.type !== 'expense' && transaction.type !== 'card-expense') continue;
			if (transaction.date < start || transaction.date > cutoff) continue;
			if (linked.has(transaction.id)) continue;
			if (!inBand(transaction.category, input.categories)) continue;
			result.total += transaction.amount;
			result.expenses.push({
				date: transaction.date,
				description: transaction.description,
				amount: transaction.amount,
				category: transaction.category,
				source: 'transaction',
				id: transaction.id
			});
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
	result: Realized,
	linked: Set<string>
): void {
	const paymentId = forecast.paymentsByDay[date];
	const payment =
		paymentId === undefined
			? undefined
			: input.transactions.find((transaction) => transaction.id === paymentId);
	if (payment) {
		linked.add(payment.id);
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

function inBand(category: string, categories: string[] | undefined): boolean {
	if (categories !== undefined) return categories.includes(category);
	return !isDebtCategory(category) && category !== 'poupanca' && category !== 'investimento';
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
