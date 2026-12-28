import {
	occurrenceDate,
	pendingInMonth,
	projectBalance,
	queryBalances,
	type Card,
	type Transaction
} from 'financeiro-sdk';
import type { Storage } from 'financeiro-sdk/sqlite';
import { loadCatalog } from '../categories/catalog';
import { storageToLegacy } from '../categories/labels';
import { flatOrDefault } from '../settings';
import type { SystemClock } from '../system-clock';
import {
	budgetStatus,
	budgetText,
	parseBasis,
	type BudgetBasis,
	type BudgetCategory
} from './budget-view';
import { invoiceDueInMonth, summarizeCard } from './card-view';
import { takeBoolean, type Reply } from './output';
import { fundOverview } from './fund-command';
import { debtPlanSummary } from './debt-plan-command';
import { closeOverview } from './close-command';
import { networthOverview } from './networth-command';
import { reserveOverview } from './reserve-command';
import { runwayOverview, runwaySummaryLines } from './runway-command';

export async function runOverview(
	args: string[],
	storage: Storage,
	clock: SystemClock,
	reply: Reply
): Promise<void> {
	const month = option(args.slice(1), '--month');
	if (month === undefined) throw new Error('missing --month');
	if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error(`invalid month: ${month}`);
	const withBudgets = takeBoolean(args.slice(1), '--with-budgets');
	const withFunds = takeBoolean(args.slice(1), '--with-funds');
	const withDebtPlan = takeBoolean(args.slice(1), '--with-debt-plan');
	const withReserve = takeBoolean(args.slice(1), '--with-reserve');
	const withNetworth = takeBoolean(args.slice(1), '--with-networth');
	const withClose = takeBoolean(args.slice(1), '--with-close');
	const withRunway = takeBoolean(args.slice(1), '--with-runway');
	const basisFlag = option(args.slice(1), '--basis');
	if (basisFlag !== undefined && !withBudgets) {
		throw new Error('invalid --basis: use --with-budgets');
	}
	const basis = basisFlag === undefined ? 'cash' : parseBasis(basisFlag);
	const today = clock.today();
	const settings = flatOrDefault(await storage.settings.read());
	const balances = await queryBalances(storage.ledger, sdkClock(clock));
	const transactions = await storage.ledger.listTransactions();
	const storedCards = await storage.cards.list();
	const storedRecurrings = await storage.recurrings.list();
	const storedForecasts = await storage.forecasts.list();
	const accounts = await storage.ledger.listAccounts();
	const accountRows = balances.accounts
		.map((row) => row.account)
		.filter((account) => account.active)
		.sort((left, right) => left.name.localeCompare(right.name))
		.map((account) => ({
			name: account.name,
			type: account.type,
			balance: balances.accounts.find((row) => row.account.id === account.id)?.balance ?? 0,
			category: account.category ?? null
		}));
	const activeCards = storedCards
		.filter((card) => card.active)
		.sort((left, right) => left.name.localeCompare(right.name));
	const cardRows = activeCards.map((card) => cardRow(card, transactions, today, month));
	const recurringPending = pendingInMonth(storedRecurrings, month)
		.flatMap((item) => {
			const date = occurrenceDate(item, month);
			return date === null ? [] : [{ id: item.id, date, item }];
		})
		.sort((left, right) => {
			if (left.date !== right.date) return left.date < right.date ? -1 : 1;
			if (left.id !== right.id) return left.id < right.id ? -1 : 1;
			return 0;
		})
		.map(({ item }) => ({
			name: item.name,
			amount: item.expectedAmount,
			dueDay: item.dueDay,
			category: storageToLegacy(item.category)
		}));
	const projected = projectBalance({
		currentBalance: balances.totalChecking,
		transactions,
		accounts,
		startsOn: today,
		horizonDays: 30,
		recurrings: storedRecurrings,
		cards: storedCards,
		forecasts: [...storedForecasts].sort(byName),
		retroactiveDays: 0
	});
	const alerts = [
		...cardAlerts(cardRows, today),
		...projectedAlerts(projected.map((day) => day.projectedBalance))
	];
	const budgetRows = withBudgets
		? budgetStatus({
				month,
				asOf: today,
				settings,
				budgets: await storage.budgets.list(),
				recurrings: storedRecurrings,
				forecasts: storedForecasts,
				transactions,
				cards: storedCards,
				accounts,
				basis,
				catalog: await loadCatalog(storage)
			}).categories
		: undefined;
	const funds = withFunds ? await fundOverview(storage, today) : undefined;
	const debtPlan = withDebtPlan ? await debtPlanSummary(storage, today) : undefined;
	const reserve = withReserve ? await reserveOverview(storage, today, clock) : undefined;
	const networth = withNetworth ? await networthOverview(storage, clock, month) : undefined;
	const close = withClose ? await closeOverview(storage, month) : undefined;
	const runway = withRunway ? await runwayOverview(storage, clock) : undefined;
	const data: OverviewData = {
		month,
		asOf: today,
		currency: settings.currency,
		available: balances.totalChecking,
		accounts: accountRows,
		cards: cardRows,
		recurringPending,
		split: {
			general: settings.general,
			debts: settings.debts,
			reserve: settings.reserve,
			margin: settings.safetyMargin
		},
		alerts
	};
	reply(formatOverview(data, budgetRows, basis, funds, debtPlan, reserve, networth, withClose ? (close ?? null) : undefined, runway), {
		...data,
		...(budgetRows ? { budgets: budgetRows, budgetsBasis: basis } : {}),
		...(funds ? { funds } : {}),
		...(debtPlan ? { debtPlan } : {}),
		...(reserve ? { reserve } : {}),
		...(networth ? { networth } : {}),
		...(withClose ? { close: close ?? null, warnings: close ? [] : ['no_close'] } : {}),
		...(runway ? { runway } : {})
	});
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
		if (card.limit > 0 && card.used * 100 > card.limit * 80) {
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
	budgetRows: BudgetCategory[] | undefined,
	basis: BudgetBasis = 'cash',
	funds?: Awaited<ReturnType<typeof fundOverview>>,
	debtPlan?: Awaited<ReturnType<typeof debtPlanSummary>>,
	reserve?: Awaited<ReturnType<typeof reserveOverview>>,
	networth?: Record<string, unknown>,
	close?: Record<string, unknown> | null,
	runway?: Awaited<ReturnType<typeof runwayOverview>>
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
		...(funds ? [`funds ${funds.targetTotal} ${funds.balanceTotal} ${funds.monthlyNeededTotal}`] : []),
		...(debtPlan ? [`debt-plan ${debtPlan.months ?? 'null'} ${debtPlan.payoffMonth ?? 'null'} ${debtPlan.totalInterest} ${debtPlan.interestSaved ?? 'null'}`] : []),
		...(reserve ? [`reserve ${reserve.reserveBalance} ${reserve.essentialMonthly} ${reserve.coverageBps ?? 'null'} ${reserve.status}`] : []),
		...(networth ? [`networth ${networth.net} ${(networth.assets as { total: number }).total} ${(networth.liabilities as { total: number }).total} ${(networth.change as { amount: number | null }).amount ?? 'null'}`] : []),
		...(close ? [`close ${close.month} ${close.basis} ${close.planned} ${close.actual} ${close.variance} ${close.varianceBps ?? 'null'} ${close.status}`] : []),
		...(close === null ? ['close none', 'warning no_close'] : []),
		...(runway ? runwaySummaryLines(runway) : []),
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

function sdkClock(clock: SystemClock) {
	return { today: () => clock.today(), now: () => clock.now() };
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
	budgets?: BudgetCategory[];
}
