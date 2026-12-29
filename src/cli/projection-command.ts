import {
	dailySpendAvailable,
	projectBalance,
	queryBalances,
	type ProjectedDay
} from 'financeiro-sdk';
import type { Storage } from 'financeiro-sdk/sqlite';
import { flatOrDefault } from '../settings';
import type { SystemClock } from '../system-clock';
import { publicName } from './daily-view';
import { runwayOverview, runwaySummaryLines } from './runway-command';
import { ensureNoFlags, takeBoolean, type Reply } from './output';

export async function runProjection(
	args: string[],
	storage: Storage,
	clock: SystemClock,
	reply: Reply
): Promise<void> {
	if (args[1] !== 'show') throw new Error(`unknown projection command: ${args[1]}`);
	const flags = args.slice(2);
	const changesOnly = takeBoolean(flags, '--changes-only');
	const withRunway = takeBoolean(flags, '--runway');
	const until = option(flags, '--until');
	const daysFlag = daysOption(flags);
	ensureNoFlags(flags);
	if (until !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(until)) {
		throw new Error(`invalid date: ${until}`);
	}
	const today = clock.today();
	const days = windowDays(today, daysFlag, until);
	const settings = flatOrDefault(await storage.settings.read());
	const balances = await queryBalances(storage.ledger, sdkClock(clock));
	const projected = projectBalance({
		currentBalance: balances.totalChecking,
		transactions: await storage.ledger.listTransactions(),
		accounts: await storage.ledger.listAccounts(),
		startsOn: today,
		horizonDays: days,
		recurrings: await storage.recurrings.list(),
		cards: await storage.cards.list(),
		forecasts: [...(await storage.forecasts.list())].sort(byName),
		retroactiveDays: 0
	});
	const dailyLimit = dailySpendAvailable(projected, settings.safetyMargin)[0] ?? 0;
	const mapped = projected.map(toLegacyDay);
	const shown = changesOnly ? mapped.filter((day) => day.events.length > 0) : mapped;
	const runway = withRunway ? await runwayOverview(storage, clock) : undefined;
	reply(
		[
			...shown.map(formatDay),
			`daily-limit ${dailyLimit}`,
			...(runway ? runwaySummaryLines(runway) : [])
		],
		{
			days: shown,
			dailyLimit,
			...(runway ? { runway } : {})
		}
	);
}

interface LegacyDay {
	date: string;
	balance: number;
	events: string[];
}

function toLegacyDay(day: ProjectedDay): LegacyDay {
	return {
		date: day.date,
		balance: day.projectedBalance,
		events: day.events.map((event) => publicName(event.name))
	};
}

function sdkClock(clock: SystemClock) {
	return { today: () => clock.today(), now: () => clock.now() };
}

function byName(a: { name: string }, b: { name: string }): number {
	if (a.name < b.name) return -1;
	if (a.name > b.name) return 1;
	return 0;
}

function formatDay(day: LegacyDay): string {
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
