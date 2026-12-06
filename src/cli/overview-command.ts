import {
	budgetStatus,
	budgetText,
	parseBasis,
	type BudgetBasis,
	type BudgetCategory
} from '../budget/show';
import { BudgetRepository } from '../budget/budgets';
import { CardRepository } from '../cards/cards';
import { invoiceDueInMonth } from '../cards/invoices';
import { ForecastRepository } from '../forecasts/forecasts';
import type { SqliteLedgerRepository } from '../ledger/sqlite-ledger-repository';
import type { Card, Transaction } from '../model';
import { RecurringRepository } from '../recurring/recurrings';
import {
	pendingRecurrings,
	projectBalance,
	readLedgerBalances,
	summarizeCard
} from '../sdk';
import { SettingsRepository } from '../settings/settings';
import type { SystemClock } from '../system-clock';
import type { Reply } from './output';
import { takeBoolean } from './output';

export async function runOverview(
	args: string[],
	file: string,
	ledger: SqliteLedgerRepository,
	clock: SystemClock,
	reply: Reply
): Promise<void> {
	const month = option(args.slice(1), '--month');
	if (month === undefined) throw new Error('missing --month');
	if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error(`invalid month: ${month}`);
	const withBudgets = takeBoolean(args.slice(1), '--with-budgets');
	const basisFlag = option(args.slice(1), '--basis');
	if (basisFlag !== undefined && !withBudgets) {
		throw new Error('invalid --basis: use --with-budgets');
	}
	const basis = basisFlag === undefined ? 'cash' : parseBasis(basisFlag);
	const settings = new SettingsRepository(file);
	const cards = new CardRepository(file);
	const recurrings = new RecurringRepository(file);
	const forecasts = new ForecastRepository(file);
	const budgets = new BudgetRepository(file);
	try {
		const today = clock.today();
		const balances = await readLedgerBalances(ledger, clock);
		const transactions = await ledger.listTransactions();
		const stored = settings.read();
		const accounts = balances.accounts
			.filter((account) => account.active)
			.sort((left, right) => left.name.localeCompare(right.name))
			.map((account) => ({
				name: account.name,
				type: account.type,
				balance: account.balance,
				category: account.category ?? null
			}));
		const activeCards = cards
			.list()
			.filter((card) => card.active)
			.sort((left, right) => left.name.localeCompare(right.name));
		const cardRows = activeCards.map((card) => cardRow(card, transactions, today, month));
		const storedRecurrings = recurrings.list();
		const recurringPending = pendingRecurrings(storedRecurrings, month).map((item) => {
			const source = storedRecurrings.find((recurring) => recurring.id === item.id);
			return {
				name: item.name,
				amount: item.amount,
				dueDay: source?.dueDay ?? 0,
				category: source?.category ?? ''
			};
		});
		const projected = projectBalance({
			available: balances.available,
			transactions,
			accounts: await ledger.listAccounts(),
			today,
			days: 30,
			recurrings: storedRecurrings,
			cards: cards.list(),
			forecasts: [...forecasts.list()].sort(byName),
			margin: stored.safetyMargin
		});
		const alerts = [
			...cardAlerts(cardRows, today),
			...projectedAlerts(projected.days.map((day) => day.balance))
		];
		const budgetRows = withBudgets
			? budgetStatus({
					month,
					asOf: today,
					settings: stored,
					budgets: budgets.list(),
					recurrings: storedRecurrings,
					forecasts: forecasts.list(),
					transactions,
					cards: cards.list(),
					accounts: await ledger.listAccounts(),
					basis
				}).categories
			: undefined;
		const data = {
			month,
			asOf: today,
			currency: stored.currency,
			available: balances.available,
			accounts,
			cards: cardRows,
			recurringPending,
			split: {
				general: stored.general,
				debts: stored.debts,
				reserve: stored.reserve,
				margin: stored.safetyMargin
			},
			alerts,
			...(budgetRows ? { budgets: budgetRows, budgetsBasis: basis } : {})
		};
		reply(formatOverview(data, budgetRows, basis), data);
	} finally {
		settings.close();
		cards.close();
		recurrings.close();
		forecasts.close();
		budgets.close();
	}
}

function cardRow(card: Card, transactions: Transaction[], today: string, month: string) {
	const summary = summarizeCard(card, transactions, today);
	const invoice = invoiceDueInMonth(card, transactions, month, today);
	return {
		name: card.name,
		limit: card.limit,
		used: summary.used,
		available: summary.available,
		invoice: invoice.balance,
		due: invoice.due,
		closes: card.closingDay
	};
}

function cardAlerts(
	cards: Array<{ name: string; limit: number; used: number; due: string }>,
	today: string
): OverviewAlert[] {
	const alerts: OverviewAlert[] = [];
	for (const card of cards) {
		if (card.limit > 0 && card.used * 100 > card.limit * 90) {
			const percent = Math.round((card.used * 100) / card.limit);
			alerts.push({
				code: 'card_usage',
				name: card.name,
				message: `fatura em ${percent}% do limite`
			});
		}
		const distance = dayDistance(today, card.due);
		if (distance >= 0 && distance <= 3) {
			alerts.push({
				code: 'invoice_due',
				name: card.name,
				message: `vence ${card.due}`
			});
		}
	}
	return alerts;
}

function projectedAlerts(balances: number[]): OverviewAlert[] {
	if (!balances.some((balance) => balance < 0)) return [];
	return [{ code: 'projected_negative', message: 'saldo projetado negativo em 30 dias' }];
}

function formatOverview(
	data: OverviewData,
	budgetRows?: BudgetCategory[],
	basis: BudgetBasis = 'cash'
): string[] {
	return [
		`month ${data.month}`,
		`asOf ${data.asOf}`,
		`currency ${data.currency}`,
		`available ${data.available}`,
		...data.accounts.map(
			(account) => `account ${account.name} ${account.type} ${account.balance} ${account.category ?? '-'}`
		),
		...data.cards.map(
			(card) =>
				`card ${card.name} ${card.limit} ${card.used} ${card.available} ${card.invoice} ${card.due} ${card.closes}`
		),
		...data.recurringPending.map(
			(item) => `recurring ${item.name} ${item.amount} ${item.dueDay} ${item.category}`
		),
		`split ${data.split.general} ${data.split.debts} ${data.split.reserve} ${data.split.margin}`,
		...(budgetRows ? budgetText(budgetRows, basis) : []),
		...data.alerts.map((alert) => `alert ${alert.code} ${alert.name ?? '-'} ${alert.message}`)
	];
}

function dayDistance(from: string, to: string): number {
	const start = Date.parse(`${from}T00:00:00Z`);
	const end = Date.parse(`${to}T00:00:00Z`);
	return Math.round((end - start) / 86_400_000);
}

function byName(left: { name: string }, right: { name: string }): number {
	return left.name.localeCompare(right.name);
}

function option(args: string[], name: string): string | undefined {
	const index = args.indexOf(name);
	if (index === -1) return undefined;
	const value = args[index + 1];
	if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${name}`);
	return value;
}

interface OverviewAlert {
	code: string;
	name?: string;
	message: string;
}

interface OverviewData {
	month: string;
	asOf: string;
	currency: string;
	available: number;
	accounts: Array<{ name: string; type: string; balance: number; category: string | null }>;
	cards: Array<{
		name: string;
		limit: number;
		used: number;
		available: number;
		invoice: number;
		due: string;
		closes: number;
	}>;
	recurringPending: Array<{ name: string; amount: number; dueDay: number; category: string }>;
	split: { general: number; debts: number; reserve: number; margin: number };
	alerts: OverviewAlert[];
}
