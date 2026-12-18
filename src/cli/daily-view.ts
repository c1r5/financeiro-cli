import {
	addDays,
	appliesInMonth,
	bandCategories,
	cardWindow,
	collectCommitted,
	collectRealized,
	dailyLimit as sdkDailyLimit,
	daysBetween as sdkDaysBetween,
	daysInMonth,
	debtsInCycle,
	limitWarnings,
	monthsBetween,
	netLimit,
	occurrenceDate,
	openingIncome,
	parts,
	reserveInCycle,
	resolveCycle as sdkResolveCycle,
	salaryCalendar,
	salaryDatesInMonth as sdkSalaryDatesInMonth,
	weekday,
	CATEGORIES,
	type Account,
	type BandInput,
	type Card,
	type Category,
	type Cycle,
	type Forecast,
	type Recurring,
	type SpendingBasis,
	type Transaction
} from 'financeiro-sdk';
import {
	bandStorageCategories,
	isBandEdgeCategory,
	storageToLegacy
} from '../categories/labels';
import type { Settings } from '../settings';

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
	catalog?: Category[];
}

export interface DailyCommitment {
	date: string;
	name: string;
	amount: number;
	category: string;
	source: ItemSource;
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

export interface NetDebtLine {
	id: string;
	kind: 'payable' | 'paid';
	date: string;
	amount: number;
	description: string;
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

export interface CycleWindow {
	start: string;
	end: string;
	daysRemaining: number;
	noNextIncome: boolean;
}

export const DEFAULT_SOURCES: DailySources = {
	recurrings: true,
	transactions: true,
	forecasts: false
};

export function dailyBudget(input: DailyBudgetInput): DailyBudget {
	const cycle = resolveCycleWindow(input);
	const start = cycle.start;
	const end = cycle.end;
	const daysRemaining = cycle.daysRemaining;
	const income = baseIncome(input, cycle.opening);
	const percent = input.general ?? input.settings.general;
	const ceiling = ceilingFor(income.amount, input.settings, input.general);
	const basis: SpendingBasis = input.basis ?? 'cash+card';
	const band = collectBand(input, start, end, daysRemaining, basis);
	const spentCard = cardSpending(input, start, end, basis);
	const spent = band.realizedTotal;
	const committed = band.commitments.reduce((total, item) => total + item.amount, 0);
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
	const net = netLimit({
		remaining,
		debtsExcess: debts.excess,
		reserveExcess: reserve.excess,
		daysRemaining
	});
	const warnings = limitWarnings({
		income: income.amount,
		remaining,
		debtsExcess: debts.excess,
		reserveExcess: reserve.excess,
		cycle: { start, end, daysRemaining },
		asOf: input.asOf,
		missingPayment: band.missingPayment,
		noNextIncome: cycle.noNextIncome
	});
	const dailyLimit = sdkDailyLimit(remaining, daysRemaining);
	const debtLines: NetDebtLine[] = debts.lines.map((line) => ({
		id: line.id,
		kind: line.kind,
		date: line.date,
		amount: line.amount,
		description: publicName(line.description)
	}));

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
		spentCash: spent - spentCard,
		spentCard,
		remaining,
		dailyLimit,
		debts: { total: debts.total, ceiling: debts.ceiling, excess: debts.excess },
		reserve: {
			contributed: reserve.contributed,
			ceiling: reserve.ceiling,
			excess: reserve.excess
		},
		netRemaining: net.netRemaining,
		dailyLimitNet: net.dailyLimitNet,
		warnings,
		commitments: band.commitments,
		expenses: band.expenses,
		debtLines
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

export function parseBandCategories(value: string, catalog: Category[] = CATEGORIES): string[] {
	const values = value.split(',').filter((token) => token !== '');
	if (values.length === 0) throw new Error('invalid category: ');
	for (const category of values) {
		if (!isBandEdgeCategory(category, catalog)) throw new Error(`invalid category: ${category}`);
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
	return day <= daysInMonth(year, month);
}

export function lastDayOfMonth(month: string): string {
	const [year, number] = month.split('-').map(Number);
	return `${year}-${String(number).padStart(2, '0')}-${String(daysInMonth(year, number)).padStart(2, '0')}`;
}

export function daysBetween(from: string, to: string): number {
	return sdkDaysBetween(from, to);
}

export function salaryDatesInMonth(input: DailyBudgetInput, month: string): string[] {
	return sdkSalaryDatesInMonth(
		{
			recurrings: input.recurrings,
			forecasts: input.forecasts,
			transactions: input.transactions
		},
		month
	);
}

export function publicName(name: string): string {
	if (name.startsWith('Fatura ')) return `Invoice ${name.slice('Fatura '.length)}`;
	return name;
}

interface ResolvedCycleWindow extends CycleWindow {
	opening: { amount: number; source: 'real' | 'planned' | 'none' };
	salary: string | null;
}

export function resolveCycleWindow(
	input: Pick<
		DailyBudgetInput,
		'month' | 'asOf' | 'recurrings' | 'forecasts' | 'transactions' | 'salaryDate' | 'until' | 'days'
	>
): ResolvedCycleWindow {
	const cycleInput = {
		month: input.month,
		asOf: input.asOf,
		recurrings: input.recurrings,
		forecasts: input.forecasts,
		transactions: input.transactions,
		...(input.salaryDate !== undefined ? { salaryDate: input.salaryDate } : {})
	};
	const opening = openingIncome(cycleInput);
	const dates = salaryCalendar(cycleInput);
	const resolved = sdkResolveCycle({
		month: input.month,
		asOf: input.asOf,
		income: opening,
		salaryDates: dates
	});
	const start = resolved.start;
	let end = resolved.end;
	let noNextIncome = resolved.noNextIncome;
	if (input.until !== undefined) {
		end = input.until;
		noNextIncome = false;
	} else if (input.days !== undefined) {
		end = addDays(input.asOf, input.days - 1);
		noNextIncome = false;
	}
	const countingFrom = input.asOf < start ? start : input.asOf;
	const daysRemaining = Math.max(0, sdkDaysBetween(countingFrom, end) + 1);
	return {
		start,
		end,
		daysRemaining,
		noNextIncome,
		opening,
		salary: resolved.salary
	};
}

function baseIncome(
	input: DailyBudgetInput,
	opening: { amount: number; source: 'real' | 'planned' | 'none' }
): { amount: number; source: IncomeSource } {
	if (input.income !== undefined) return { amount: input.income, source: 'override' };
	return {
		amount: opening.amount,
		source: opening.source === 'planned' ? 'planned' : 'actual'
	};
}

function ceilingFor(income: number, settings: Settings, general: number | undefined): number {
	if (general !== undefined) return Math.round((income * general) / 100);
	const debts = Math.round((income * settings.debts) / 100);
	const reserve = Math.round((income * settings.reserve) / 100);
	return income - debts - reserve;
}

interface CollectedBand {
	realizedTotal: number;
	missingPayment: boolean;
	commitments: DailyCommitment[];
	expenses: DailyExpense[];
}

function collectBand(
	input: DailyBudgetInput,
	start: string,
	end: string,
	daysRemaining: number,
	basis: SpendingBasis
): CollectedBand {
	const catalog = input.catalog ?? CATEGORIES;
	const band = bandCategories(catalog);
	const allowed = bandStorageCategories(input.categories, catalog);
	const recurrings = input.recurrings.filter((recurring) => {
		if (recurring.type !== 'expense') return true;
		if (!input.sources.recurrings) return false;
		if (!recurring.active || recurring.cardId !== undefined) return false;
		return band.has(recurring.category) && allowed.has(recurring.category);
	});
	const forecasts = input.forecasts.filter((forecast) => {
		if (forecast.type !== 'expense') return true;
		if (!input.sources.forecasts) return false;
		if (forecast.category === undefined) return false;
		return band.has(forecast.category) && allowed.has(forecast.category);
	});
	const transactionsById = new Map(input.transactions.map((transaction) => [transaction.id, transaction]));
	const linked = new Set<string>();
	const months = monthsBetween(start.slice(0, 7), end.slice(0, 7));
	for (const recurring of input.sources.recurrings ? recurrings : []) {
		if (!recurring.active || recurring.type !== 'expense') continue;
		if (recurring.cardId !== undefined) continue;
		for (const month of months) {
			const date = recurringDate(recurring, month);
			if (date === null || date < start || date > end) continue;
			if (recurring.statusByMonth[month] !== 'paid') continue;
			const paymentId = recurring.paymentsByMonth?.[month];
			if (paymentId === undefined) continue;
			const payment = transactionsById.get(paymentId);
			if (payment !== undefined) linked.add(payment.id);
		}
	}
	for (const forecast of input.sources.forecasts ? forecasts : []) {
		if (forecast.type !== 'expense' || forecast.category === undefined) continue;
		if (forecast.frequency === 'daily') {
			for (const date of datesBetween(start, end)) {
				if (!forecastOccurs(forecast, date)) continue;
				if (forecast.statusByDay?.[date] !== 'paid') continue;
				const paymentId = forecast.paymentsByDay?.[date];
				if (paymentId === undefined) continue;
				const payment = transactionsById.get(paymentId);
				if (payment !== undefined) linked.add(payment.id);
			}
			continue;
		}
		for (const month of months) {
			const date = forecastMonthDate(forecast, month);
			if (date === null || date < start || date > end) continue;
			if (forecast.statusByDay?.[date] !== 'paid') continue;
			const paymentId = forecast.paymentsByDay?.[date];
			if (paymentId === undefined) continue;
			const payment = transactionsById.get(paymentId);
			if (payment !== undefined) linked.add(payment.id);
		}
	}
	const transactions = input.transactions.filter((transaction) => {
		if (transaction.type === 'card-expense') return true;
		if (transaction.type !== 'expense') return true;
		if (linked.has(transaction.id)) return true;
		if (!input.sources.transactions) return false;
		return band.has(transaction.category) && allowed.has(transaction.category);
	});
	const cycle: Cycle = {
		start,
		end,
		daysRemaining,
		salary: input.salaryDate ?? null,
		noNextIncome: false
	};
	const bandInput: BandInput = {
		accounts: input.accounts,
		transactions,
		recurrings,
		forecasts,
		cards: input.cards,
		cycle,
		basis,
		asOf: input.asOf,
		catalog
	};
	const realized = collectRealized(bandInput);
	const committed = collectCommitted(bandInput);
	return {
		realizedTotal: realized.total,
		missingPayment: realized.missingPayment,
		expenses: realized.expenses.map((expense) => ({
			date: expense.date,
			description: expense.description,
			amount: expense.amount,
			category: storageToLegacy(expense.category),
			source: expense.source,
			id: expense.id
		})),
		commitments: committed.commitments.map((commitment) => ({
			date: commitment.date,
			name: commitment.name,
			amount: commitment.amount,
			category: storageToLegacy(commitment.category),
			source: commitment.source,
			id: commitment.id
		}))
	};
}

function cardSpending(
	input: DailyBudgetInput,
	start: string,
	end: string,
	basis: SpendingBasis
): number {
	if (basis !== 'cash+card' || input.asOf < start) return 0;
	const month = start.slice(0, 7);
	const salaryDates = sdkSalaryDatesInMonth(
		{
			recurrings: input.recurrings,
			forecasts: input.forecasts,
			transactions: input.transactions
		},
		month
	);
	const cycle: Cycle = {
		start,
		end,
		daysRemaining: 0,
		salary: input.salaryDate ?? null,
		noNextIncome: false
	};
	const window = cardWindow({ cycle, salaryDates, month });
	let total = 0;
	for (const transaction of input.transactions) {
		if (transaction.type !== 'card-expense') continue;
		if (transaction.category === 'credit-card') continue;
		if (transaction.date < window.start || transaction.date > window.end) continue;
		if (transaction.date <= input.asOf) total += transaction.amount;
	}
	return total;
}

function recurringDate(recurring: Recurring, month: string): string | null {
	if (!appliesInMonth(recurring, month)) return null;
	return occurrenceDate(recurring, month);
}

function forecastMonthDate(forecast: Forecast, month: string): string | null {
	if (forecast.frequency === 'once') {
		return forecast.date.slice(0, 7) === month ? forecast.date : null;
	}
	if (forecast.frequency !== 'monthly') return null;
	const [year, number] = month.split('-').map(Number);
	const day = parts(forecast.date).day;
	if (day > daysInMonth(year, number)) return null;
	const date = `${month}-${String(day).padStart(2, '0')}`;
	if (date < forecast.date) return null;
	if (forecast.endsOn !== undefined && date > forecast.endsOn) return null;
	if (forecast.excludedDates?.includes(date)) return null;
	return date;
}

function forecastOccurs(forecast: Forecast, date: string): boolean {
	if (date < forecast.date) return false;
	if (forecast.endsOn !== undefined && date > forecast.endsOn) return false;
	if (forecast.excludedDates?.includes(date)) return false;
	return (forecast.weekdays ?? []).includes(weekday(date));
}

function datesBetween(start: string, end: string): string[] {
	if (end < start) return [];
	const dates: string[] = [];
	let cursor = start;
	while (cursor <= end && dates.length < 4000) {
		dates.push(cursor);
		cursor = addDays(cursor, 1);
	}
	return dates;
}
