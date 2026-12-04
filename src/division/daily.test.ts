import { expect, test } from 'bun:test';
import type { Forecast, Recurring, Transaction } from '../model';
import type { Settings } from '../settings/settings';
import {
	dailyBudget,
	DEFAULT_SOURCES,
	parseBandCategories,
	parseSources,
	resolveAsOf,
	type DailyBudgetInput
} from './daily';

const SETTINGS: Settings = {
	currency: 'BRL',
	general: 70,
	debts: 20,
	reserve: 10,
	safetyMargin: 10000
};

function salary(overrides: Partial<Recurring> = {}): Recurring {
	return {
		id: 'salary',
		name: 'Salary',
		category: 'salario',
		type: 'income',
		expectedAmount: 1000000,
		dueDay: 5,
		startsOn: '2020-01-01',
		accountId: 'cash',
		active: true,
		statusByMonth: {},
		paymentsByMonth: {},
		createdAt: '2020-01-01T00:00:00.000Z',
		...overrides
	};
}

function recurring(overrides: Partial<Recurring> = {}): Recurring {
	return {
		id: 'rent',
		name: 'Rent',
		category: 'moradia',
		type: 'expense',
		expectedAmount: 200000,
		dueDay: 10,
		startsOn: '2020-01-01',
		accountId: 'cash',
		active: true,
		statusByMonth: {},
		paymentsByMonth: {},
		createdAt: '2020-01-01T00:00:00.000Z',
		...overrides
	};
}

function forecast(overrides: Partial<Forecast> = {}): Forecast {
	return {
		id: 'trip',
		name: 'Trip',
		amount: 5000,
		type: 'expense',
		frequency: 'once',
		date: '2026-12-15',
		category: 'lazer',
		accountId: 'cash',
		statusByDay: {},
		paymentsByDay: {},
		amountsByDay: {},
		excluded: [],
		...overrides
	};
}

function transaction(overrides: Partial<Transaction> & { id: string }): Transaction {
	return {
		date: '2026-12-02',
		description: 'Item',
		type: 'expense',
		amount: 1000,
		category: 'mercado',
		accountId: 'cash',
		createdAt: '2026-12-02T00:00:00.000Z',
		...overrides
	};
}

function input(overrides: Partial<DailyBudgetInput> = {}): DailyBudgetInput {
	return {
		month: '2026-12',
		asOf: '2026-12-04',
		settings: SETTINGS,
		recurrings: [salary()],
		forecasts: [],
		transactions: [],
		sources: DEFAULT_SOURCES,
		...overrides
	};
}

test('daily budget applies the general ceiling, commitments and realized expenses', () => {
	const result = dailyBudget(
		input({
			recurrings: [salary(), recurring()],
			transactions: [
				transaction({ id: 'spent', amount: 50000 }),
				transaction({ id: 'future', date: '2026-12-20', amount: 30000 })
			]
		})
	);

	expect(result.cycle).toEqual({
		start: '2026-12-01',
		end: '2027-01-04',
		daysRemaining: 32,
		includesToday: true
	});
	expect(result.income).toEqual({ amount: 1000000, source: 'planned' });
	expect(result.general).toEqual({ percent: 70, ceiling: 700000 });
	expect(result.committed).toBe(200000);
	expect(result.spent).toBe(50000);
	expect(result.remaining).toBe(450000);
	expect(result.dailyLimit).toBe(14062);
	expect(result.warnings).toEqual([]);
	expect(result.expenses.map((item) => item.id)).toEqual(['spent']);
});

test('a payment above or below the expected changes remaining and is not counted twice', () => {
	const paid = (amount: number) =>
		dailyBudget(
			input({
				recurrings: [
					salary(),
					recurring({
						statusByMonth: { '2026-12': 'paid' },
						paymentsByMonth: { '2026-12': 'payment' }
					})
				],
				transactions: [
					transaction({
						id: 'payment',
						date: '2026-12-10',
						description: 'Rent',
						amount,
						category: 'moradia'
					})
				]
			})
		);

	const above = paid(250000);
	expect(above.spent).toBe(250000);
	expect(above.committed).toBe(0);
	expect(above.remaining).toBe(450000);
	expect(above.expenses).toHaveLength(1);
	expect(above.expenses[0]).toMatchObject({ source: 'transaction', id: 'payment' });

	const below = paid(150000);
	expect(below.spent).toBe(150000);
	expect(below.remaining).toBe(550000);
	expect(below.expenses).toHaveLength(1);
});

test('a paid recurring without a linked payment uses the expected amount and warns', () => {
	const result = dailyBudget(
		input({
			recurrings: [
				salary(),
				recurring({
					statusByMonth: { '2026-12': 'paid' },
					paymentsByMonth: {}
				})
			]
		})
	);

	expect(result.spent).toBe(200000);
	expect(result.expenses[0]).toMatchObject({ source: 'recurring', id: 'rent' });
	expect(result.warnings).toEqual(['missing_payment']);
});

test('asOf is inclusive for realized expenses', () => {
	const result = dailyBudget(
		input({
			transactions: [
				transaction({ id: 'today', date: '2026-12-04', amount: 1000 }),
				transaction({ id: 'tomorrow', date: '2026-12-05', amount: 2000 })
			]
		})
	);

	expect(result.spent).toBe(1000);
	expect(result.expenses.map((item) => item.id)).toEqual(['today']);
});

test('the default cycle ends before the next month income and includes today', () => {
	const result = dailyBudget(input());
	expect(result.cycle.end).toBe('2027-01-04');
	expect(result.cycle.daysRemaining).toBe(32);
});

test('the cycle ends at the month end without a next income and warns', () => {
	const result = dailyBudget(
		input({ recurrings: [salary({ endsOn: '2026-12-31' })] })
	);

	expect(result.cycle.end).toBe('2026-12-31');
	expect(result.cycle.daysRemaining).toBe(28);
	expect(result.warnings).toEqual(['no_next_income']);
});

test('--until and --days replace the cycle end', () => {
	const until = dailyBudget(input({ until: '2026-12-10' }));
	expect(until.cycle).toMatchObject({ end: '2026-12-10', daysRemaining: 7 });

	const days = dailyBudget(input({ days: 5 }));
	expect(days.cycle).toMatchObject({ end: '2026-12-08', daysRemaining: 5 });
});

test('variable percentages and the general override set the ceiling', () => {
	const settings: Settings = { ...SETTINGS, general: 60, debts: 25, reserve: 15 };
	const split = dailyBudget(input({ settings }));
	expect(split.general).toEqual({ percent: 60, ceiling: 600000 });

	const override = dailyBudget(input({ settings, general: 50 }));
	expect(override.general).toEqual({ percent: 50, ceiling: 500000 });
});

test('debt, savings and investment categories stay out of the general band', () => {
	const result = dailyBudget(
		input({
			transactions: [
				transaction({ id: 'market', amount: 1000, category: 'mercado' }),
				transaction({
					id: 'card',
					amount: 2000,
					type: 'card-expense',
					category: 'farmacia'
				}),
				transaction({ id: 'debt', amount: 4000, category: 'divida' }),
				transaction({ id: 'tax', amount: 8000, category: 'impostos' }),
				transaction({ id: 'savings', amount: 16000, category: 'poupanca' }),
				transaction({ id: 'investment', amount: 32000, category: 'investimento' }),
				transaction({ id: 'transfer', amount: 64000, type: 'transfer', category: 'outros' }),
				transaction({
					id: 'invoice',
					amount: 128000,
					type: 'invoice-payment',
					category: 'cartao-credito'
				})
			]
		})
	);

	expect(result.spent).toBe(3000);
	expect(result.expenses.map((item) => item.id)).toEqual(['card', 'market']);
});

test('--categories restricts the band', () => {
	const result = dailyBudget(
		input({
			categories: ['mercado'],
			transactions: [
				transaction({ id: 'market', amount: 1000, category: 'mercado' }),
				transaction({ id: 'card', amount: 2000, type: 'card-expense', category: 'farmacia' })
			]
		})
	);

	expect(result.spent).toBe(1000);
});

test('forecasts stay out by default and enter as commitments when enabled', () => {
	const once = forecast();
	const off = dailyBudget(input({ forecasts: [once] }));
	expect(off.committed).toBe(0);

	const on = dailyBudget(
		input({
			forecasts: [once],
			sources: { ...DEFAULT_SOURCES, forecasts: true }
		})
	);
	expect(on.committed).toBe(5000);
	expect(on.commitments[0]).toMatchObject({ source: 'forecast', id: 'trip' });

	const daily = dailyBudget(
		input({
			forecasts: [
				forecast({
					id: 'coffee',
					frequency: 'daily',
					date: '2026-12-01',
					amount: 700,
					weekdays: [0, 1, 2, 3, 4, 5, 6]
				})
			],
			sources: { ...DEFAULT_SOURCES, forecasts: true }
		})
	);
	expect(daily.committed).toBe(0);
	expect(daily.spent).toBe(0);
});

test('a paid daily forecast counts the linked payment once', () => {
	const result = dailyBudget(
		input({
			forecasts: [
				forecast({
					id: 'coffee',
					frequency: 'daily',
					date: '2026-12-01',
					amount: 700,
					weekdays: [0, 1, 2, 3, 4, 5, 6],
					statusByDay: { '2026-12-03': 'paid' },
					paymentsByDay: { '2026-12-03': 'coffee-payment' }
				})
			],
			transactions: [
				transaction({
					id: 'coffee-payment',
					date: '2026-12-03',
					description: 'Coffee',
					amount: 800,
					category: 'alimentacao'
				})
			],
			sources: { ...DEFAULT_SOURCES, forecasts: true }
		})
	);

	expect(result.spent).toBe(800);
	expect(result.expenses).toHaveLength(1);
});

test('zero income keeps the ceiling and limit at zero and warns', () => {
	const result = dailyBudget(input({ recurrings: [], transactions: [] }));
	expect(result.income).toEqual({ amount: 0, source: 'actual' });
	expect(result.general.ceiling).toBe(0);
	expect(result.dailyLimit).toBe(0);
	expect(result.warnings).toEqual(['no_income', 'no_next_income']);
});

test('negative remaining is preserved and zeroes the daily limit', () => {
	const result = dailyBudget(
		input({
			income: 100000,
			transactions: [transaction({ id: 'big', amount: 80000 })]
		})
	);

	expect(result.general.ceiling).toBe(70000);
	expect(result.remaining).toBe(-10000);
	expect(result.dailyLimit).toBe(0);
	expect(result.warnings).toEqual(['negative_remaining']);
});

test('a cycle already ended warns and zeroes the daily limit', () => {
	const result = dailyBudget(input({ until: '2026-12-03' }));
	expect(result.cycle.daysRemaining).toBe(0);
	expect(result.dailyLimit).toBe(0);
	expect(result.warnings).toEqual(['cycle_ended']);
});

test('resolveAsOf clamps a past or future month and rejects an explicit date outside it', () => {
	expect(resolveAsOf(undefined, undefined, '2026-12-04')).toEqual({
		month: '2026-12',
		asOf: '2026-12-04'
	});
	expect(resolveAsOf('2026-11', undefined, '2026-12-04')).toEqual({
		month: '2026-11',
		asOf: '2026-11-30'
	});
	expect(resolveAsOf('2027-01', undefined, '2026-12-04')).toEqual({
		month: '2027-01',
		asOf: '2027-01-01'
	});
	expect(resolveAsOf('2026-12', '2026-12-10', '2026-12-04')).toEqual({
		month: '2026-12',
		asOf: '2026-12-10'
	});
	expect(() => resolveAsOf('2026-12', '2026-11-30', '2026-12-04')).toThrow('invalid value');
	expect(() => resolveAsOf('2026-13', undefined, '2026-12-04')).toThrow('invalid month');
	expect(() => resolveAsOf(undefined, '2026-02-30', '2026-12-04')).toThrow('invalid date');
});

test('--sources accepts known tokens and rejects others', () => {
	expect(parseSources('recurrings,transactions')).toEqual(DEFAULT_SOURCES);
	expect(parseSources('forecasts')).toEqual({
		recurrings: false,
		transactions: false,
		forecasts: true
	});
	expect(() => parseSources('transactions,extra')).toThrow('invalid source');
});

test('--categories accepts only categories in the general band', () => {
	expect(parseBandCategories('mercado,farmacia')).toEqual(['mercado', 'farmacia']);
	for (const category of ['divida', 'impostos', 'poupanca', 'investimento', 'salario']) {
		expect(() => parseBandCategories(category)).toThrow('invalid category');
	}
	expect(() => parseBandCategories('')).toThrow('invalid category');
});
