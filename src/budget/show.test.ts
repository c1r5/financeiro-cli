import { expect, test } from 'bun:test';
import type { Card, Transaction } from '../model';
import type { Settings } from '../settings/settings';
import { budgetCategories, budgetStatus, budgetText } from './show';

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
	dueDay: 10,
	color: 'blue',
	active: true,
	createdAt: '2020-01-01T00:00:00.000Z'
};

function salary(id: string, date: string): Transaction {
	return {
		id,
		date,
		description: 'Salary',
		type: 'income',
		amount: 1000000,
		category: 'salario',
		accountId: 'cash',
		createdAt: `${date}T00:00:00.000Z`
	};
}

function cardExpense(id: string, date: string, amount: number, category: string): Transaction {
	return {
		id,
		date,
		description: id,
		type: 'card-expense',
		amount,
		category,
		accountId: CARD.id,
		cardId: CARD.id,
		createdAt: `${date}T00:00:00.000Z`
	};
}

function budget(overrides: {
	month: string;
	asOf: string;
	until?: string;
	salaryDate?: string;
	transactions: Transaction[];
}) {
	return budgetStatus({
		month: overrides.month,
		asOf: overrides.asOf,
		settings: SETTINGS,
		budgets: [
			{ category: 'farmacia', amount: 100000, updatedAt: '2026-12-01T00:00:00.000Z' },
			{ category: 'transporte', amount: 100000, updatedAt: '2026-12-01T00:00:00.000Z' }
		],
		recurrings: [],
		forecasts: [],
		transactions: overrides.transactions,
		cards: [CARD],
		accounts: [],
		basis: 'cash+card',
		salaryDate: overrides.salaryDate,
		until: overrides.until
	});
}

test('card purchases count by the civil month of the salary that opens the cycle', () => {
	const result = budget({
		month: '2026-12',
		asOf: '2026-12-20',
		until: '2027-01-04',
		transactions: [
			salary('dec', '2026-12-04'),
			cardExpense('pharmacy', '2026-12-03', 16671, 'farmacia'),
			cardExpense('uber', '2026-12-03', 3459, 'transporte'),
			cardExpense('november', '2026-11-30', 9999, 'farmacia')
		]
	});

	expect(result.cycle).toMatchObject({ start: '2026-12-04', end: '2027-01-04' });
	expect(result.categories.find((row) => row.category === 'farmacia')?.spent).toBe(16671);
	expect(result.categories.find((row) => row.category === 'transporte')?.spent).toBe(3459);
});

test('a purchase after the salary cycle stays out of it', () => {
	const result = budget({
		month: '2026-12',
		asOf: '2026-12-20',
		transactions: [
			salary('dec', '2026-12-04'),
			salary('jan', '2027-01-04'),
			cardExpense('before-start', '2026-12-03', 2000, 'farmacia'),
			cardExpense('inside', '2027-01-03', 3000, 'farmacia'),
			cardExpense('after-end', '2027-02-01', 5000, 'farmacia')
		]
	});

	expect(result.cycle).toMatchObject({ start: '2026-12-04', end: '2027-01-03' });
	const farmacia = result.categories.find((row) => row.category === 'farmacia');
	expect(farmacia?.spent).toBe(2000);
	expect(farmacia?.committed).toBe(3000);
});

test('two cycles starting in the same month split the card window without repeating a purchase', () => {
	const transactions = [
		salary('dec-first', '2026-12-04'),
		salary('dec-second', '2026-12-20'),
		salary('jan', '2027-01-05'),
		cardExpense('before-second', '2026-12-10', 5000, 'farmacia'),
		cardExpense('after-second', '2026-12-25', 7000, 'farmacia')
	];
	const first = budget({
		month: '2026-12',
		asOf: '2026-12-26',
		transactions
	});
	const second = budget({
		month: '2026-12',
		asOf: '2026-12-26',
		salaryDate: '2026-12-20',
		transactions
	});

	expect(first.cycle).toMatchObject({ start: '2026-12-04', end: '2026-12-19' });
	expect(second.cycle).toMatchObject({ start: '2026-12-20', end: '2027-01-04' });
	expect(first.categories.find((row) => row.category === 'farmacia')?.spent).toBe(5000);
	expect(second.categories.find((row) => row.category === 'farmacia')?.spent).toBe(7000);
});

test('the budget text prints the total and one alphabetical line per category', () => {
	const rows = budgetCategories(
		[
			{ category: 'transporte', amount: 0, updatedAt: '2026-12-01T00:00:00.000Z' },
			{ category: 'mercado', amount: 60000, updatedAt: '2026-12-01T00:00:00.000Z' },
			{ category: 'alimentacao', amount: 30000, updatedAt: '2026-12-01T00:00:00.000Z' }
		],
		[
			{ category: 'mercado', amount: 45000 },
			{ category: 'alimentacao', amount: 33000 }
		],
		[]
	);

	expect(budgetText(rows)).toEqual([
		'budgets 78000 90000 over',
		'budgets-basis cash',
		'budget alimentacao 33000 30000 110 over',
		'budget mercado 45000 60000 75 ok',
		'budget transporte 0 0 - ok'
	]);
	expect(budgetText(rows, 'cash+card')[1]).toBe('budgets-basis cash+card');
});
