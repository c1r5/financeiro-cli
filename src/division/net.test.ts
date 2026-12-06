import { expect, test } from 'bun:test';
import type { Account, Card, Recurring, Transaction } from '../model';
import type { Settings } from '../settings/settings';
import { dailyBudget, DEFAULT_SOURCES, type DailyBudgetInput } from './daily';
import { debtsInCycle, reserveInCycle } from './net';

const SETTINGS: Settings = {
	currency: 'BRL',
	general: 70,
	debts: 20,
	reserve: 10,
	safetyMargin: 10000
};

const CARD: Card = {
	id: 'card',
	name: 'Visa',
	limit: 500000,
	closingDay: 20,
	dueDay: 28,
	color: 'blue',
	active: true,
	createdAt: '2020-01-01T00:00:00.000Z'
};

function reserveAccount(overrides: Partial<Account> = {}): Account {
	return {
		id: 'safe',
		type: 'savings',
		name: 'Safe',
		description: '',
		openingBalance: 0,
		active: true,
		category: 'reserve',
		createdAt: '2020-01-01T00:00:00.000Z',
		...overrides
	};
}

function salary(overrides: Partial<Recurring> = {}): Recurring {
	return {
		id: 'salary',
		name: 'Salary',
		category: 'salario',
		type: 'income',
		expectedAmount: 1000000,
		dueDay: 4,
		startsOn: '2020-01-01',
		accountId: 'cash',
		active: true,
		statusByMonth: {},
		paymentsByMonth: {},
		createdAt: '2020-01-01T00:00:00.000Z',
		...overrides
	};
}

function salaryPayment(): Transaction {
	return {
		id: 'salary-payment',
		date: '2026-12-04',
		description: 'Salary',
		type: 'income',
		amount: 1000000,
		category: 'salario',
		accountId: 'cash',
		createdAt: '2026-12-04T00:00:00.000Z'
	};
}

function debtRecurring(overrides: Partial<Recurring> = {}): Recurring {
	return {
		id: 'loan',
		name: 'Loan',
		category: 'divida',
		type: 'expense',
		expectedAmount: 200000,
		dueDay: 15,
		startsOn: '2020-01-01',
		accountId: 'cash',
		active: true,
		statusByMonth: {},
		paymentsByMonth: {},
		createdAt: '2020-01-01T00:00:00.000Z',
		...overrides
	};
}

function input(overrides: Partial<DailyBudgetInput> = {}): DailyBudgetInput {
	return {
		month: '2026-12',
		asOf: '2026-12-05',
		settings: SETTINGS,
		recurrings: [salary()],
		forecasts: [],
		transactions: [salaryPayment()],
		cards: [],
		accounts: [],
		sources: DEFAULT_SOURCES,
		...overrides
	};
}

test('the reference case discounts debt and reserve above their buckets', () => {
	const result = dailyBudget(
		input({
			recurrings: [
				salary(),
				debtRecurring({ id: 'loan', expectedAmount: 200000, dueDay: 15 }),
				debtRecurring({ id: 'card-bill', expectedAmount: 120000, dueDay: 25 }),
				{
					...debtRecurring(),
					id: 'rent',
					name: 'Rent',
					category: 'moradia',
					expectedAmount: 250000,
					dueDay: 20
				}
			],
			transactions: [
				salaryPayment(),
				{
					id: 'spent',
					date: '2026-12-05',
					description: 'Market',
					type: 'expense',
					amount: 175000,
					category: 'mercado',
					accountId: 'cash',
					createdAt: '2026-12-05T00:00:00.000Z'
				},
				{
					id: 'contribution',
					date: '2026-12-04',
					description: 'Transfer to the reserve',
					type: 'transfer',
					amount: 113000,
					category: 'outros',
					accountId: 'cash',
					destinationAccountId: 'safe',
					createdAt: '2026-12-04T00:00:00.000Z'
				}
			],
			accounts: [reserveAccount()]
		})
	);

	expect(result.cycle).toEqual({
		start: '2026-12-04',
		end: '2027-01-03',
		daysRemaining: 30,
		includesToday: true
	});
	expect(result.general.ceiling).toBe(700000);
	expect(result.committed).toBe(250000);
	expect(result.spent).toBe(175000);
	expect(result.remaining).toBe(275000);
	expect(result.dailyLimit).toBe(9166);
	expect(result.debts).toEqual({ total: 320000, ceiling: 200000, excess: 120000 });
	expect(result.reserve).toEqual({ contributed: 113000, ceiling: 100000, excess: 13000 });
	expect(result.netRemaining).toBe(142000);
	expect(result.dailyLimitNet).toBe(4733);
	expect(result.warnings).toEqual(['debt_excess', 'reserve_excess']);
});

test('a bucket that is not exceeded leaves the net figures equal to the gross ones', () => {
	const result = dailyBudget(
		input({
			recurrings: [salary(), debtRecurring({ expectedAmount: 50000 })],
			accounts: [reserveAccount()],
			transactions: [
				salaryPayment(),
				{
					id: 'contribution',
					date: '2026-12-04',
					description: 'Transfer to the reserve',
					type: 'transfer',
					amount: 15000,
					category: 'outros',
					accountId: 'cash',
					destinationAccountId: 'safe',
					createdAt: '2026-12-04T00:00:00.000Z'
				}
			]
		})
	);

	expect(result.debts.excess).toBe(0);
	expect(result.reserve.excess).toBe(0);
	expect(result.netRemaining).toBe(result.remaining);
	expect(result.dailyLimitNet).toBe(result.dailyLimit);
	expect(result.warnings).toEqual([]);
});

test('zero income keeps the buckets and the excesses at zero', () => {
	const result = dailyBudget(
		input({
			income: 0,
			recurrings: [salary(), debtRecurring()],
			transactions: [
				{
					id: 'contribution',
					date: '2026-12-04',
					description: 'Transfer to the reserve',
					type: 'transfer',
					amount: 50000,
					category: 'outros',
					accountId: 'cash',
					destinationAccountId: 'safe',
					createdAt: '2026-12-04T00:00:00.000Z'
				}
			],
			accounts: [reserveAccount()]
		})
	);

	expect(result.debts).toEqual({ total: 200000, ceiling: 0, excess: 0 });
	expect(result.reserve).toEqual({ contributed: 50000, ceiling: 0, excess: 0 });
	expect(result.netRemaining).toBe(0);
	expect(result.dailyLimitNet).toBe(0);
	expect(result.warnings).toEqual(['no_income']);
});

test('net remaining floors at zero and warns when the excesses eat the whole band', () => {
	const result = dailyBudget(
		input({
			income: 100000,
			recurrings: [salary(), debtRecurring({ expectedAmount: 120000 })],
			transactions: [
				{
					id: 'salary',
					date: '2026-12-04',
					description: 'Salary',
					type: 'income',
					amount: 100000,
					category: 'salario',
					accountId: 'cash',
					createdAt: '2026-12-04T00:00:00.000Z'
				}
			]
		})
	);

	expect(result.general.ceiling).toBe(70000);
	expect(result.remaining).toBe(70000);
	expect(result.debts.total).toBe(120000);
	expect(result.debts.ceiling).toBe(20000);
	expect(result.debts.excess).toBe(100000);
	expect(result.netRemaining).toBe(0);
	expect(result.dailyLimitNet).toBe(0);
	expect(result.warnings).toEqual(['debt_excess', 'net_negative']);
});

test('a card invoice keeps the total and only changes composition when paid', () => {
	const base: Transaction[] = [
		salaryPayment(),
		{
			id: 'purchase',
			date: '2026-12-02',
			description: 'Card purchase',
			type: 'card-expense',
			amount: 300000,
			category: 'mercado',
			accountId: 'card',
			cardId: 'card',
			invoiceReference: '2026-12',
			createdAt: '2026-12-02T00:00:00.000Z'
		}
	];
	const before = debtsInCycle({
		recurrings: [salary()],
		forecasts: [],
		cards: [CARD],
		transactions: base,
		income: 1000000,
		percent: 20,
		window: { start: '2026-12-04', end: '2027-01-03' },
		today: '2026-12-05'
	});
	expect(before.total).toBe(300000);
	expect(before.lines).toHaveLength(1);
	expect(before.lines[0]).toMatchObject({ kind: 'payable', amount: 300000 });

	const paid = debtsInCycle({
		recurrings: [salary()],
		forecasts: [],
		cards: [CARD],
		transactions: [
			...base,
			{
				id: 'invoice-payment',
				date: '2026-12-06',
				description: 'Invoice payment',
				type: 'invoice-payment',
				amount: 120000,
				category: 'cartao-credito',
				accountId: 'cash',
				cardId: 'card',
				invoiceReference: '2026-12',
				createdAt: '2026-12-06T00:00:00.000Z'
			}
		],
		income: 1000000,
		percent: 20,
		window: { start: '2026-12-04', end: '2027-01-03' },
		today: '2026-12-06'
	});
	expect(paid.total).toBe(300000);
	expect(paid.lines).toHaveLength(2);
	expect(paid.lines.reduce((sum, line) => sum + line.amount, 0)).toBe(300000);
	expect(paid.lines.find((line) => line.kind === 'payable')?.amount).toBe(180000);
	expect(paid.lines.find((line) => line.kind === 'paid')).toMatchObject({
		id: 'invoice-payment',
		date: '2026-12-06',
		amount: 120000
	});
});

test('an invoice payment counts in the cycle of its date, once, even from another month', () => {
	const payment: Transaction = {
		id: 'invoice-payment',
		date: '2026-12-05',
		description: 'Invoice payment',
		type: 'invoice-payment',
		amount: 50000,
		category: 'cartao-credito',
		accountId: 'cash',
		cardId: 'card',
		invoiceReference: '2026-11',
		createdAt: '2026-12-05T00:00:00.000Z'
	};
	const cycle = { start: '2026-12-04', end: '2027-01-03' };
	const first = debtsInCycle({
		recurrings: [],
		forecasts: [],
		cards: [CARD],
		transactions: [payment],
		income: 1000000,
		percent: 20,
		window: cycle,
		today: '2026-12-05'
	});
	const again = debtsInCycle({
		recurrings: [],
		forecasts: [],
		cards: [CARD],
		transactions: [payment],
		income: 1000000,
		percent: 20,
		window: cycle,
		today: '2026-12-05'
	});

	expect(first.total).toBe(50000);
	expect(first.lines).toEqual([
		{
			id: 'invoice-payment',
			kind: 'paid',
			date: '2026-12-05',
			amount: 50000,
			description: 'Invoice payment'
		}
	]);
	expect(again).toEqual(first);

	const outside = debtsInCycle({
		recurrings: [],
		forecasts: [],
		cards: [CARD],
		transactions: [{ ...payment, id: 'old', date: '2026-11-30' }],
		income: 1000000,
		percent: 20,
		window: cycle,
		today: '2026-12-05'
	});
	expect(outside.total).toBe(0);
	expect(outside.lines).toEqual([]);
});

test('a paid debt recurring is counted once with the real payment', () => {
	const recurring = debtRecurring({
		statusByMonth: { '2026-12': 'paid' },
		paymentsByMonth: { '2026-12': 'payment' }
	});
	const debts = debtsInCycle({
		recurrings: [recurring],
		forecasts: [],
		cards: [],
		transactions: [
			{
				id: 'payment',
				date: '2026-12-10',
				description: 'Loan',
				type: 'expense',
				amount: 250000,
				category: 'divida',
				accountId: 'cash',
				createdAt: '2026-12-10T00:00:00.000Z'
			}
		],
		income: 1000000,
		percent: 20,
		window: { start: '2026-12-04', end: '2027-01-03' },
		today: '2026-12-10'
	});

	expect(debts.total).toBe(250000);
	expect(debts.lines.map((line) => line.id)).toEqual(['rec:loan']);
});

test('a recurring paid in the next cycle month keeps a single line at the payment date', () => {
	const recurring = debtRecurring({
		dueDay: 28,
		statusByMonth: { '2026-12': 'paid' },
		paymentsByMonth: { '2026-12': 'payment' }
	});
	const debts = debtsInCycle({
		recurrings: [recurring],
		forecasts: [],
		cards: [],
		transactions: [
			{
				id: 'payment',
				date: '2027-01-02',
				description: 'Loan',
				type: 'expense',
				amount: 180000,
				category: 'divida',
				accountId: 'cash',
				createdAt: '2027-01-02T00:00:00.000Z'
			}
		],
		income: 1000000,
		percent: 20,
		window: { start: '2026-12-04', end: '2027-01-03' },
		today: '2027-01-02'
	});

	expect(debts.total).toBe(180000);
	expect(debts.lines).toHaveLength(1);
	expect(debts.lines[0]?.date).toBe('2027-01-02');
});

test('the reserve counts transfers in, ignores withdrawals and income posted to it', () => {
	const reserve = reserveInCycle({
		accounts: [reserveAccount(), { ...reserveAccount(), id: 'wallet', name: 'Wallet' }],
		transactions: [
			{
				id: 'in',
				date: '2026-12-04',
				description: 'Transfer to the reserve',
				type: 'transfer',
				amount: 60000,
				category: 'outros',
				accountId: 'cash',
				destinationAccountId: 'safe',
				createdAt: '2026-12-04T00:00:00.000Z'
			},
			{
				id: 'in-wallet',
				date: '2026-12-04',
				description: 'Transfer to the wallet',
				type: 'transfer',
				amount: 53000,
				category: 'outros',
				accountId: 'cash',
				destinationAccountId: 'wallet',
				createdAt: '2026-12-04T00:00:00.000Z'
			},
			{
				id: 'out',
				date: '2026-12-05',
				description: 'Withdrawal',
				type: 'transfer',
				amount: 20000,
				category: 'outros',
				accountId: 'safe',
				destinationAccountId: 'cash',
				createdAt: '2026-12-05T00:00:00.000Z'
			},
			{
				id: 'income',
				date: '2026-12-05',
				description: 'Yield',
				type: 'income',
				amount: 9000,
				category: 'outros',
				accountId: 'safe',
				createdAt: '2026-12-05T00:00:00.000Z'
			},
			{
				id: 'before',
				date: '2026-11-20',
				description: 'Transfer before the cycle',
				type: 'transfer',
				amount: 40000,
				category: 'outros',
				accountId: 'cash',
				destinationAccountId: 'safe',
				createdAt: '2026-11-20T00:00:00.000Z'
			}
		],
		income: 1000000,
		percent: 10,
		window: { start: '2026-12-04', end: '2027-01-03' }
	});

	expect(reserve).toEqual({ contributed: 113000, ceiling: 100000, excess: 13000 });
});

test('a debt outside the window stays out of the cycle total', () => {
	const debts = debtsInCycle({
		recurrings: [debtRecurring({ dueDay: 2 })],
		forecasts: [],
		cards: [],
		transactions: [],
		income: 1000000,
		percent: 20,
		window: { start: '2026-12-04', end: '2026-12-31' },
		today: '2026-12-05'
	});

	expect(debts.total).toBe(0);
	expect(debts.lines).toEqual([]);
});

test('a cycle that crosses months sums both months without repeating a line', () => {
	const debts = debtsInCycle({
		recurrings: [debtRecurring({ dueDay: 15 })],
		forecasts: [],
		cards: [],
		transactions: [],
		income: 1000000,
		percent: 20,
		window: { start: '2026-12-04', end: '2027-01-03' },
		today: '2026-12-05'
	});

	expect(debts.total).toBe(200000);
	expect(debts.lines.map((line) => line.date)).toEqual(['2026-12-15']);
});
