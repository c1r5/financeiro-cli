import { CardRepository } from '../cards/cards';
import { ForecastRepository } from '../forecasts/forecasts';
import type { SqliteLedgerRepository } from '../ledger/sqlite-ledger-repository';
import { RecurringRepository } from '../recurring/recurrings';
import { projectBalance, readBalances, type ProjectedDay } from '../sdk';
import { SettingsRepository } from '../settings/settings';
import type { SystemClock } from '../system-clock';
import { takeBoolean, type Reply } from './output';

export async function runProjection(
	args: string[],
	file: string,
	ledger: SqliteLedgerRepository,
	clock: SystemClock,
	reply: Reply
): Promise<void> {
	if (args[1] !== 'show') throw new Error(`unknown projection command: ${args[1]}`);
	const flags = args.slice(2);
	const changesOnly = takeBoolean(flags, '--changes-only');
	const until = option(flags, '--until');
	const daysFlag = daysOption(flags);
	if (until !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(until)) {
		throw new Error(`invalid date: ${until}`);
	}
	const today = clock.today();
	const days = windowDays(today, daysFlag, until);
	const settings = new SettingsRepository(file);
	const cards = new CardRepository(file);
	const recurrings = new RecurringRepository(file);
	const forecasts = new ForecastRepository(file);
	try {
		const balances = await readBalances(ledger, clock);
		const projected = projectBalance({
			available: balances.available,
			transactions: await ledger.listTransactions(),
			accounts: await ledger.listAccounts(),
			today,
			days,
			recurrings: recurrings.list(),
			cards: cards.list(),
			forecasts: [...forecasts.list()].sort(byName),
			margin: settings.read().safetyMargin
		});
		const shown = changesOnly
			? projected.days.filter((day) => day.events.length > 0)
			: projected.days;
		reply([...shown.map(formatDay), `daily-limit ${projected.dailyLimit}`], {
			days: shown,
			dailyLimit: projected.dailyLimit
		});
	} finally {
		settings.close();
		cards.close();
		recurrings.close();
		forecasts.close();
	}
}

function byName(a: { name: string }, b: { name: string }): number {
	if (a.name < b.name) return -1;
	if (a.name > b.name) return 1;
	return 0;
}

function formatDay(day: ProjectedDay): string {
	const events = day.events.length === 0 ? '-' : day.events.join(',');
	return `${day.date} ${day.balance} ${events}`;
}

function windowDays(today: string, daysFlag: string | undefined, until: string | undefined): number {
	const byDays = daysFlag === undefined ? undefined : cents(daysFlag);
	const byUntil = until === undefined ? undefined : daysThrough(today, until);
	if (byDays === undefined && byUntil === undefined) throw new Error('missing --days');
	if (byDays === undefined) return byUntil as number;
	if (byUntil === undefined) return byDays;
	return Math.min(byDays, byUntil);
}

function daysThrough(today: string, until: string): number {
	const start = Date.parse(`${today}T00:00:00Z`);
	const end = Date.parse(`${until}T00:00:00Z`);
	const diff = Math.round((end - start) / 86_400_000);
	if (!Number.isFinite(diff) || diff < 0) throw new Error(`invalid until: ${until}`);
	return diff;
}

function daysOption(args: string[]): string | undefined {
	const index = args.indexOf('--days');
	if (index === -1) return undefined;
	const value = args[index + 1];
	if (value === undefined || value.startsWith('--')) throw new Error('missing --days');
	args.splice(index, 2);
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

function cents(value: string): number {
	if (!/^\d+$/.test(value)) throw new Error(`invalid amount: ${value}`);
	return Number(value);
}
