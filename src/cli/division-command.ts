import {
	accumulatedReserve,
	calculateSplit,
	debtUsage,
	overtakeRule,
	projectDebtCost,
	queryBalances,
	registerTransaction,
	weekBounds as sdkWeekBounds,
	type SplitResult
} from 'financeiro-sdk';
import type { Storage } from 'financeiro-sdk/sqlite';
import { loadCatalog } from '../categories/catalog';
import { legacyToStorage } from '../categories/labels';
import { flatOrDefault } from '../settings';
import type { SystemClock } from '../system-clock';
import type { UuidGenerator } from '../uuid-generator';
import { budgetRows, budgetText, parseBasis, type BudgetBasis } from './budget-view';
import {
	DEFAULT_SOURCES,
	dailyBudget,
	isIsoDate,
	parseBandCategories,
	parseSources,
	publicName,
	resolveAsOf,
	type DailyBudget,
	type DailyBudgetInput
} from './daily-view';
import { takeBoolean, type Reply } from './output';
import { planForList } from './debt-plan-command';
import { reserveCoverageForCycle } from './reserve-command';

export async function runDivision(
	args: string[],
	storage: Storage,
	clock: SystemClock,
	ids: UuidGenerator,
	reply: Reply
): Promise<void> {
	const action = args[1];
	if (action === 'daily') {
		await runDaily(args.slice(2), storage, clock, reply);
		return;
	}
	if (action === 'weekly') {
		await runWeekly(args.slice(2), storage, clock, reply);
		return;
	}
	if (action === 'sweep') {
		await runSweep(args.slice(2), storage, clock, ids, reply);
		return;
	}
	if (action !== 'show') throw new Error(`unknown division command: ${action}`);
	const showFlags = args.slice(2);
	const withCoverage = takeBoolean(showFlags, '--coverage');
	const { month, year } = monthYear(showFlags);
	if (showFlags.length > 0) throw new Error(`invalid option: ${showFlags[0]}`);
	const settings = flatOrDefault(await storage.settings.read());
	const recurrings = await storage.recurrings.list();
	const forecasts = await storage.forecasts.list();
	const split = calculateSplit({
		recurrings,
		forecasts,
		month,
		year,
		split: {
			general: settings.general,
			debts: settings.debts,
			reserve: settings.reserve
		}
	});
	const balances = await queryBalances(storage.ledger, sdkClock(clock));
	const accounts = await storage.ledger.listAccounts();
	const saved = accumulatedReserve(accounts, balances.accounts);
	const result = {
		general: split.general,
		debts: split.debts,
		reserve: split.reserve,
		income: split.totalIncome
	};
	const coverage = withCoverage ? await reserveCoverageForCycle(storage, clock.today(), clock) : undefined;
	reply(
		[...formatSplit(result, saved), ...(coverage ? [`coverage-bps ${coverage.coverageBps ?? 'null'}`, `reserve-gap ${coverage.reserveGap ?? 'null'}`] : [])],
		{ ...result, saved, ...(coverage ?? {}) }
	);
}

async function runDaily(
	flags: string[],
	storage: Storage,
	clock: SystemClock,
	reply: Reply
): Promise<void> {
	const items = takeBoolean(flags, '--items');
	const net = takeBoolean(flags, '--net');
	const withBudgets = takeBoolean(flags, '--budgets');
	const basisFlag = option(flags, '--basis');
	const basis: BudgetBasis | undefined =
		basisFlag === undefined ? undefined : parseBasis(basisFlag);
	const budgetsBasis: BudgetBasis = basis ?? 'cash';
	const monthFlag = option(flags, '--month');
	const dateFlag = option(flags, '--date');
	const until = option(flags, '--until');
	if (until !== undefined && !isIsoDate(until)) throw new Error(`invalid date: ${until}`);
	const daysFlag = option(flags, '--days');
	const days = daysFlag === undefined ? undefined : positive(daysFlag, 'days');
	if (until !== undefined && days !== undefined) throw new Error('use either --days or --until');
	const incomeFlag = option(flags, '--income');
	const income = incomeFlag === undefined ? undefined : cents(incomeFlag, 'income');
	const salaryDate = option(flags, '--salary-date');
	if (salaryDate !== undefined && !isIsoDate(salaryDate)) {
		throw new Error(`invalid date: ${salaryDate}`);
	}
	const generalFlag = option(flags, '--general');
	const general = generalFlag === undefined ? undefined : percent(generalFlag);
	const sourcesFlag = option(flags, '--sources');
	const sources = sourcesFlag === undefined ? DEFAULT_SOURCES : parseSources(sourcesFlag);
	const catalog = await loadCatalog(storage);
	const categoriesFlag = option(flags, '--categories');
	const categories =
		categoriesFlag === undefined ? undefined : parseBandCategories(categoriesFlag, catalog);
	const { month, asOf } = resolveAsOf(monthFlag, dateFlag, clock.today());
	const transactions = await storage.ledger.listTransactions();
	const dailyInput: DailyBudgetInput = {
		month,
		asOf,
		settings: flatOrDefault(await storage.settings.read()),
		recurrings: await storage.recurrings.list(),
		forecasts: await storage.forecasts.list(),
		transactions,
		cards: await storage.cards.list(),
		accounts: await storage.ledger.listAccounts(),
		income,
		general,
		salaryDate,
		until,
		days,
		sources,
		categories,
		basis,
		catalog
	};
	const budget = dailyBudget(dailyInput);
	const rows = withBudgets
		? budgetRows(budget, dailyInput, {
				asOf,
				budgets: await storage.budgets.list(),
				transactions,
				basis
			})
		: undefined;
	const lines = formatDaily(
		budget,
		items,
		net,
		rows ? budgetText(rows.categories, budgetsBasis) : undefined,
		basisFlag !== undefined
	);
	const { commitments, expenses, debtLines, ...summary } = budget;
	const extra = rows ? { budgets: rows.categories, budgetsBasis } : {};
	if (items) {
		reply(lines, { ...summary, commitments, expenses, debtLines, ...extra });
		return;
	}
	reply(lines, { ...summary, ...extra });
}

const NET_WARNINGS = new Set<string>(['debt_excess', 'reserve_excess', 'net_negative']);

function formatDaily(
	budget: DailyBudget,
	items: boolean,
	net: boolean,
	budgetLines?: string[],
	showBasis = false
): string[] {
	const lines = [
		`month ${budget.month}`,
		`asOf ${budget.asOf}`,
		`cycle ${budget.cycle.start} ${budget.cycle.end} ${budget.cycle.daysRemaining}`,
		...(showBasis ? [`basis ${budget.basis}`] : []),
		`income ${budget.income.amount} ${budget.income.source}`,
		`general ${budget.general.percent} ${budget.general.ceiling}`,
		`committed ${budget.committed}`,
		`spent ${budget.spent}`,
		`remaining ${budget.remaining}`,
		`daily-limit ${budget.dailyLimit}`
	];
	if (net) {
		lines.push(
			`debts ${budget.debts.total} ${budget.debts.ceiling} ${budget.debts.excess}`,
			`reserve ${budget.reserve.contributed} ${budget.reserve.ceiling} ${budget.reserve.excess}`,
			`net-remaining ${budget.netRemaining}`,
			`daily-limit-net ${budget.dailyLimitNet}`
		);
	}
	if (budgetLines) lines.push(...budgetLines);
	// Os avisos novos ficam no JSON e só ganham linha no texto com `--net`.
	for (const warning of budget.warnings) {
		if (!net && NET_WARNINGS.has(warning)) continue;
		lines.push(`warning ${warning}`);
	}
	if (!items) return lines;
	lines.push('commitments');
	for (const item of budget.commitments) {
		lines.push(
			`${item.date} ${item.source} ${item.amount} ${item.category} ${item.name} ${item.id}`
		);
	}
	lines.push('expenses');
	for (const item of budget.expenses) {
		lines.push(
			`${item.date} ${item.source} ${item.amount} ${item.category} ${item.description} ${item.id}`
		);
	}
	lines.push('debts');
	for (const line of budget.debtLines) {
		lines.push(`${line.date} ${line.kind} ${line.amount} ${line.description} ${line.id}`);
	}
	return lines;
}

async function runWeekly(
	flags: string[],
	storage: Storage,
	clock: SystemClock,
	reply: Reply
): Promise<void> {
	const monthFlag = option(flags, '--month');
	const dateFlag = option(flags, '--date');
	const weekStartFlag = option(flags, '--week-start') ?? 'mon';
	if (weekStartFlag !== 'mon' && weekStartFlag !== 'cycle') {
		throw new Error(`invalid week-start: ${weekStartFlag}`);
	}
	const salaryDate = option(flags, '--salary-date');
	if (salaryDate !== undefined && !isIsoDate(salaryDate)) {
		throw new Error(`invalid date: ${salaryDate}`);
	}
	const thresholdFlag = option(flags, '--threshold');
	const threshold = thresholdFlag === undefined ? 7000 : cents(thresholdFlag, 'threshold');
	if (threshold <= 0) throw new Error(`invalid threshold: ${threshold}`);
	const sourcesFlag = option(flags, '--sources');
	const sources = sourcesFlag === undefined ? DEFAULT_SOURCES : parseSources(sourcesFlag);
	const { month, asOf } = resolveAsOf(monthFlag, dateFlag, clock.today());
	const budget = dailyBudget({
		month,
		asOf,
		settings: flatOrDefault(await storage.settings.read()),
		recurrings: await storage.recurrings.list(),
		forecasts: await storage.forecasts.list(),
		transactions: await storage.ledger.listTransactions(),
		cards: await storage.cards.list(),
		accounts: await storage.ledger.listAccounts(),
		salaryDate,
		sources,
		catalog: await loadCatalog(storage)
	});
	const week = sdkWeekBounds({ start: budget.cycle.start, end: budget.cycle.end }, asOf, weekStartFlag);
	const days = week.days;
	const spent = budget.expenses
		.filter((item) => item.date >= week.start && item.date <= week.end)
		.reduce((total, item) => total + item.amount, 0);
	const committed = budget.commitments
		.filter((item) => item.date >= week.start && item.date <= week.end)
		.reduce((total, item) => total + item.amount, 0);
	const cap = budget.dailyLimitNet * days;
	const remaining = cap - spent - committed;
	const percent = cap > 0 ? Math.round((spent * 100) / cap) : null;
	const rule = overtakeRule({
		spent,
		days,
		dailyLimitNet: budget.dailyLimitNet,
		committed,
		threshold
	});
	reply(
		[
			`month ${budget.month}`,
			`week ${week.start} ${week.end} ${days}`,
			`cap ${cap}`,
			`spent ${spent}`,
			`committed ${committed}`,
			`remaining ${remaining}`,
			`status ${rule.status}`,
			`average ${rule.average}`,
			`threshold ${threshold}`,
			`overage ${rule.overage}`,
			`next-week-deduction ${rule.overage}`,
			`next-week-cap ${rule.nextWeekCap}`,
			`daily-limit-net ${budget.dailyLimitNet}`
		],
		{
			month: budget.month,
			asOf: budget.asOf,
			weekStart: week.start,
			weekEnd: week.end,
			days,
			cap,
			spent,
			committed,
			remaining,
			percent,
			status: rule.status,
			average: rule.average,
			threshold,
			overage: rule.overage,
			nextWeekDeduction: rule.overage,
			nextWeekCap: rule.nextWeekCap,
			dailyLimitNet: budget.dailyLimitNet,
			weekStartMode: weekStartFlag
		}
	);
}

async function runSweep(
	flags: string[],
	storage: Storage,
	clock: SystemClock,
	ids: UuidGenerator,
	reply: Reply
): Promise<void> {
	const monthFlag = option(flags, '--month');
	const dateFlag = option(flags, '--date');
	const post = takeBoolean(flags, '--post');
	const account = option(flags, '--account');
	const destination = option(flags, '--to');
	const amountFlag = option(flags, '--amount');
	const salaryDate = option(flags, '--salary-date');
	if (salaryDate !== undefined && !isIsoDate(salaryDate)) {
		throw new Error(`invalid date: ${salaryDate}`);
	}
	const { month, asOf } = resolveAsOf(monthFlag, dateFlag, clock.today());
	const catalog = await loadCatalog(storage);
	const input: DailyBudgetInput = {
		month,
		asOf,
		settings: flatOrDefault(await storage.settings.read()),
		recurrings: await storage.recurrings.list(),
		forecasts: await storage.forecasts.list(),
		transactions: await storage.ledger.listTransactions(),
		cards: await storage.cards.list(),
		accounts: await storage.ledger.listAccounts(),
		salaryDate,
		sources: DEFAULT_SOURCES,
		catalog
	};
	const probe = dailyBudget(input);
	const close = probe.cycle.end;
	const budget = probe.asOf >= close ? probe : dailyBudget({ ...input, asOf: close });
	const surplus = budget.netRemaining;
	const lines = [
		`cycle ${budget.cycle.start} ${budget.cycle.end}`,
		`date ${close}`,
		`surplus ${surplus}`,
		`debts ${budget.debts.excess}`,
		`reserve ${budget.reserve.excess}`
	];
	if (!post) {
		reply(lines, {
			month: budget.month,
			date: close,
			surplus,
			debtsExcess: budget.debts.excess,
			reserveExcess: budget.reserve.excess,
			posted: null
		});
		return;
	}
	if (account === undefined) throw new Error('missing --account');
	if (destination === undefined) throw new Error('missing --to');
	if (account === destination) throw new Error('invalid --to: same account');
	const amount = amountFlag === undefined ? surplus : cents(amountFlag, 'amount');
	if (amount <= 0) throw new Error(`invalid amount: ${amount}`);
	const transaction = await registerTransaction(
		storage.ledger,
		sdkClock(clock),
		sdkIds(ids),
		{
			date: close,
			description: 'Sobra do ciclo para antecipacao',
			type: 'transfer',
			amount,
			category: legacyToStorage('transferencia'),
			accountId: account,
			destinationAccountId: destination
		},
		catalog
	);
	reply([...lines, `posted ${transaction.id}`], {
		month: budget.month,
		date: close,
		surplus,
		debtsExcess: budget.debts.excess,
		reserveExcess: budget.reserve.excess,
		posted: { id: transaction.id, amount }
	});
}

export async function runDebt(
	args: string[],
	storage: Storage,
	clock: SystemClock,
	reply: Reply
): Promise<void> {
	const action = args[1];
	const flags = args.slice(2);
	if (action === 'list') {
		const withPlan = takeBoolean(flags, '--plan');
		const { month, year } = monthYear(flags);
		const usage = debtUsage({
			recurrings: await storage.recurrings.list(),
			forecasts: await storage.forecasts.list(),
			cards: await storage.cards.list(),
			transactions: await storage.ledger.listTransactions(),
			month,
			year,
			today: clock.today()
		});
		const lines = [
			...usage.toPay.map((line) => ({
				kind: 'payable' as const,
				date: line.date,
				amount: line.amount,
				description: publicName(line.description),
				reference: line.id
			})),
			...usage.paid.map((line) => ({
				kind: 'paid' as const,
				date: line.date,
				amount: line.amount,
				description: publicName(line.description),
				reference: line.id
			}))
		];
		const plan = withPlan
			? await planForList(storage, `${year}-${String(month).padStart(2, '0')}-01`)
			: undefined;
		const summaries: Record<string, unknown> | undefined = plan ? { ...plan } : undefined;
		reply(
			[...lines.map(formatDebt), ...(summaries ? [`plan ${summaries.months ?? 'null'} ${summaries.payoffMonth ?? 'null'} ${summaries.totalInterest} ${summaries.interestSaved ?? 'null'}`] : [])],
			{ debts: lines, ...(summaries ? { plan: summaries } : {}) }
		);
		return;
	}
	if (action === 'cost') {
		const { month, year } = monthYear(flags);
		const horizons = parseHorizons(required(flags, '--horizons'));
		const settings = flatOrDefault(await storage.settings.read());
		const rows = projectDebtCost({
			recurrings: await storage.recurrings.list(),
			forecasts: await storage.forecasts.list(),
			split: {
				general: settings.general,
				debts: settings.debts,
				reserve: settings.reserve
			},
			month,
			year,
			horizons
		}).map((row) => ({
			months: row.months,
			cost: row.debtCost,
			bucket: row.bucketAccumulated,
			surplus: row.excess
		}));
		reply(rows.map(formatHorizon), { horizons: rows });
		return;
	}
	throw new Error(`unknown debt command: ${action}`);
}

function formatSplit(split: Omit<SplitResult, 'totalIncome'> & { income: number }, saved: number): string[] {
	return [
		`general ${split.general}`,
		`debts ${split.debts}`,
		`reserve ${split.reserve}`,
		`income ${split.income}`,
		`saved ${saved}`
	];
}

interface LegacyDebtLine {
	kind: 'payable' | 'paid';
	date: string;
	amount: number;
	description: string;
	reference: string;
}

function formatDebt(line: LegacyDebtLine): string {
	return `${line.kind} ${line.date} ${line.amount} ${line.description} ${line.reference}`;
}

interface LegacyDebtHorizon {
	months: number;
	cost: number;
	bucket: number;
	surplus: number;
}

function formatHorizon(row: LegacyDebtHorizon): string {
	return `${row.months} ${row.cost} ${row.bucket} ${row.surplus}`;
}

function monthYear(flags: string[]): { month: number; year: number } {
	const monthValue = required(flags, '--month');
	const yearValue = required(flags, '--year');
	const month = Number(monthValue);
	const year = Number(yearValue);
	flags.splice(flags.indexOf('--month'), 2);
	flags.splice(flags.indexOf('--year'), 2);
	if (!Number.isInteger(month) || month < 1 || month > 12) {
		throw new Error(`invalid month: ${month}`);
	}
	if (!Number.isInteger(year)) throw new Error(`invalid year: ${year}`);
	return { month, year };
}

function parseHorizons(value: string): number[] {
	const horizons = value.split(',').filter((part) => part !== '');
	if (horizons.length === 0) throw new Error('invalid horizons');
	return horizons.map((part) => {
		if (!/^\d+$/.test(part) || Number(part) === 0) throw new Error(`invalid horizon: ${part}`);
		return Number(part);
	});
}

function required(args: string[], name: string): string {
	const index = args.indexOf(name);
	const value = index === -1 ? undefined : args[index + 1];
	if (value === undefined || value.startsWith('--')) throw new Error(`missing ${name}`);
	return value;
}

function option(args: string[], name: string): string | undefined {
	const index = args.indexOf(name);
	if (index === -1) return undefined;
	const value = args[index + 1];
	if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${name}`);
	args.splice(index, 2);
	return value;
}

function positive(value: string, name: string): number {
	if (!/^[1-9]\d*$/.test(value)) throw new Error(`invalid ${name}: ${value}`);
	return Number(value);
}

function cents(value: string, name: string): number {
	if (!/^\d+$/.test(value)) throw new Error(`invalid ${name}: ${value}`);
	return Number(value);
}

function percent(value: string): number {
	if (!/^\d+$/.test(value)) throw new Error(`invalid general: ${value}`);
	const number = Number(value);
	if (number > 100) throw new Error(`invalid general: ${value}`);
	return number;
}

function sdkClock(clock: SystemClock) {
	return { today: () => clock.today(), now: () => clock.now() };
}

function sdkIds(ids: UuidGenerator) {
	return { newId: () => ids.newId() };
}
