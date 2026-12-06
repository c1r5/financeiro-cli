import { CardRepository } from '../cards/cards';
import { BudgetRepository } from '../budget/budgets';
import { budgetRows, budgetText, type BudgetBasis } from '../budget/show';
import {
	DEFAULT_SOURCES,
	dailyBudget,
	isIsoDate,
	parseBandCategories,
	parseSources,
	resolveAsOf,
	type DailyBudget,
	type DailyBudgetInput
} from '../division/daily';
import { ForecastRepository } from '../forecasts/forecasts';
import type { SqliteLedgerRepository } from '../ledger/sqlite-ledger-repository';
import { RecurringRepository } from '../recurring/recurrings';
import {
	debtHorizons,
	divideIncome,
	listDebts,
	savedReserve,
	type DebtHorizon,
	type DebtLine,
	type IncomeSplit
} from '../sdk';
import { SettingsRepository } from '../settings/settings';
import type { SystemClock } from '../system-clock';
import { takeBoolean, type Reply } from './output';

export async function runDivision(
	args: string[],
	file: string,
	ledger: SqliteLedgerRepository,
	clock: SystemClock,
	reply: Reply
): Promise<void> {
	const action = args[1];
	const loaded = load(file);
	try {
		if (action === 'daily') {
			await runDaily(args.slice(2), loaded, ledger, clock, reply);
			return;
		}
		if (action !== 'show') throw new Error(`unknown division command: ${action}`);
		const { month, year } = monthYear(args.slice(2));
		const split = divideIncome({
			recurrings: loaded.recurrings.list(),
			forecasts: loaded.forecasts.list(),
			month,
			year,
			settings: loaded.settings.read()
		});
		const saved = await savedReserve(ledger, clock);
		reply(formatSplit(split, saved), { ...split, saved });
	} finally {
		loaded.close();
	}
}

async function runDaily(
	flags: string[],
	loaded: ReturnType<typeof load>,
	ledger: SqliteLedgerRepository,
	clock: SystemClock,
	reply: Reply
): Promise<void> {
	const items = takeBoolean(flags, '--items');
	const net = takeBoolean(flags, '--net');
	const withBudgets = takeBoolean(flags, '--budgets');
	const basisFlag = option(flags, '--basis');
	if (basisFlag !== undefined && !withBudgets) throw new Error('invalid --basis: use --budgets');
	const basis = basisFlag === undefined ? 'cash' : parseBasis(basisFlag);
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
	const categoriesFlag = option(flags, '--categories');
	const categories =
		categoriesFlag === undefined ? undefined : parseBandCategories(categoriesFlag);
	const { month, asOf } = resolveAsOf(monthFlag, dateFlag, clock.today());
	const transactions = await ledger.listTransactions();
	const dailyInput: DailyBudgetInput = {
		month,
		asOf,
		settings: loaded.settings.read(),
		recurrings: loaded.recurrings.list(),
		forecasts: loaded.forecasts.list(),
		transactions,
		cards: loaded.cards.list(),
		accounts: await ledger.listAccounts(),
		income,
		general,
		salaryDate,
		until,
		days,
		sources,
		categories
	};
	const budget = dailyBudget(dailyInput);
	const rows = withBudgets
		? budgetRows(budget, dailyInput, {
				asOf,
				budgets: loaded.budgets.list(),
				transactions,
				basis
			})
		: undefined;
	const lines = formatDaily(
		budget,
		items,
		net,
		rows ? budgetText(rows.categories, basis) : undefined
	);
	const { commitments, expenses, debtLines, ...summary } = budget;
	const extra = rows ? { budgets: rows.categories, budgetsBasis: basis } : {};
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
	budgetLines?: string[]
): string[] {
	const lines = [
		`month ${budget.month}`,
		`asOf ${budget.asOf}`,
		`cycle ${budget.cycle.start} ${budget.cycle.end} ${budget.cycle.daysRemaining}`,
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

export async function runDebt(
	args: string[],
	file: string,
	ledger: SqliteLedgerRepository,
	clock: SystemClock,
	reply: Reply
): Promise<void> {
	const action = args[1];
	const flags = args.slice(2);
	const { month, year } = monthYear(flags);
	const loaded = load(file);
	try {
		if (action === 'list') {
			const lines = listDebts({
				recurrings: loaded.recurrings.list(),
				forecasts: loaded.forecasts.list(),
				cards: loaded.cards.list(),
				transactions: await ledger.listTransactions(),
				month,
				year,
				today: clock.today()
			});
			reply(lines.map(formatDebt), { debts: lines });
			return;
		}
		if (action === 'cost') {
			const horizons = parseHorizons(required(flags, '--horizons'));
			const rows = debtHorizons({
				recurrings: loaded.recurrings.list(),
				forecasts: loaded.forecasts.list(),
				month,
				year,
				settings: loaded.settings.read(),
				horizons
			});
			reply(rows.map(formatHorizon), { horizons: rows });
			return;
		}
		throw new Error(`unknown debt command: ${action}`);
	} finally {
		loaded.close();
	}
}

function load(file: string): {
	budgets: BudgetRepository;
	settings: SettingsRepository;
	cards: CardRepository;
	recurrings: RecurringRepository;
	forecasts: ForecastRepository;
	close: () => void;
} {
	const budgets = new BudgetRepository(file);
	const settings = new SettingsRepository(file);
	const cards = new CardRepository(file);
	const recurrings = new RecurringRepository(file);
	const forecasts = new ForecastRepository(file);
	return {
		budgets,
		settings,
		cards,
		recurrings,
		forecasts,
		close: () => {
			budgets.close();
			settings.close();
			cards.close();
			recurrings.close();
			forecasts.close();
		}
	};
}

function formatSplit(split: IncomeSplit, saved: number): string[] {
	return [
		`general ${split.general}`,
		`debts ${split.debts}`,
		`reserve ${split.reserve}`,
		`income ${split.income}`,
		`saved ${saved}`
	];
}

function formatDebt(line: DebtLine): string {
	return `${line.kind} ${line.date} ${line.amount} ${line.description} ${line.reference}`;
}

function formatHorizon(row: DebtHorizon): string {
	return `${row.months} ${row.cost} ${row.bucket} ${row.surplus}`;
}

function monthYear(flags: string[]): { month: number; year: number } {
	const month = Number(required(flags, '--month'));
	const year = Number(required(flags, '--year'));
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

function parseBasis(value: string): BudgetBasis {
	if (value === 'cash' || value === 'cash+card') return value;
	throw new Error(`invalid basis: ${value}`);
}

function percent(value: string): number {
	if (!/^\d+$/.test(value)) throw new Error(`invalid general: ${value}`);
	const number = Number(value);
	if (number > 100) throw new Error(`invalid general: ${value}`);
	return number;
}
