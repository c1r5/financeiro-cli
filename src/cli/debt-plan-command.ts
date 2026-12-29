import { advanceMonth, simulatePayoff, type PayoffStrategy, type PlannedDebt } from 'financeiro-sdk';
import type { Storage } from 'financeiro-sdk/sqlite';
import { flatOrDefault } from '../settings';
import type { SystemClock } from '../system-clock';
import type { UuidGenerator } from '../uuid-generator';
import { isIsoDate } from './daily-view';
import { takeBoolean, type Reply } from './output';
import { recordLines } from './record';

interface DebtView {
	id: string;
	name: string;
	balance: number;
	monthlyRateBps: number;
	minimum: number;
	active: boolean;
	dueDay: number | null;
	recurringId: string | null;
	warnings: string[];
}

interface Summary {
	months: number | null;
	payoffMonth: string | null;
	totalInterest: number;
	interestSaved: number | null;
}

export async function runDebtPlan(
	args: string[],
	storage: Storage,
	clock: SystemClock,
	ids: UuidGenerator,
	reply: Reply,
	idempotencyKey?: string
): Promise<void> {
	const action = args[2];
	const flags = args.slice(3);
	if (action === 'add') return add(flags, storage, clock, ids, reply, idempotencyKey);
	if (action === 'list') return list(flags, storage, clock, reply);
	if (action === 'update') return update(flags, storage, clock, reply, idempotencyKey);
	if (action === 'remove') return remove(flags, storage, clock, reply, idempotencyKey);
	if (action === 'run') return runPlan(flags, storage, clock, reply);
	throw new Error(`unknown debt plan command: ${action ?? ''}`);
}

export async function debtPlanSummary(storage: Storage, asOf: string): Promise<Summary> {
	const debts = (await storage.debtPlans.list()).filter((debt) => debt.active !== false);
	if (debts.length === 0) return { months: 0, payoffMonth: advanceMonth(asOf.slice(0, 7), 0), totalInterest: 0, interestSaved: 0 };
	const plan = simulatePayoff({ debts, monthlySurplus: 0, strategy: 'avalanche' });
	return {
		months: plan.payoffMonth === null ? null : plan.months.length,
		payoffMonth: plan.payoffMonth === null ? null : advanceMonth(asOf.slice(0, 7), plan.payoffMonth - 1),
		totalInterest: plan.totalInterest,
		interestSaved: plan.baseline.totalInterest - plan.totalInterest
	};
}

async function add(
	flags: string[], storage: Storage, clock: SystemClock, ids: UuidGenerator, reply: Reply,
	key?: string
): Promise<void> {
	const nameFlag = required(flags, '--name');
	const balanceFlag = required(flags, '--balance');
	const rateFlag = required(flags, '--monthly-rate-bps');
	const minimumFlag = required(flags, '--minimum');
	const dueDay = option(flags, '--due-day');
	const recurringId = option(flags, '--recurring');
	ensureNoFlags(flags);
	const name = nameFlag.trim();
	if (!name) throw new Error('invalid name: ');
	const debt: PlannedDebt = {
		id: ids.newId(),
		name,
		balance: nonnegative(balanceFlag, 'balance'),
		monthlyRateBps: nonnegative(rateFlag, 'monthly-rate-bps'),
		minimumPayment: positive(minimumFlag, 'minimum'),
		active: true
	};
	if (dueDay !== undefined) debt.dueDay = boundedInteger(dueDay, 'due-day', 1, 31);
	if (recurringId !== undefined) {
		if (!(await storage.recurrings.find(recurringId))) throw new Error(`unknown recurring: ${recurringId}`);
		debt.recurringId = recurringId;
	}
	const existing = await storage.debtPlans.list();
	if (existing.some((item) => normalize(item.name) === normalize(name))) throw new Error('duplicate debt name');
	const debts = [...existing, debt];
	const data = await listData(debts, storage, clock.today(), true);
	const payload = { id: debt.id, currency: await currency(storage), ...data };
	await save(storage, debt, 'debt plan add', key, payload);
	reply([debt.id], payload);
}

async function list(flags: string[], storage: Storage, clock: SystemClock, reply: Reply): Promise<void> {
	const all = takeBoolean(flags, '--all');
	ensureNoFlags(flags);
	const data = await listData(await storage.debtPlans.list(), storage, clock.today(), all);
	reply(recordLines(data.debtPlans.map((debt) => ({ ...debt }))), { asOf: clock.today(), currency: await currency(storage), ...data });
}

async function listData(debts: PlannedDebt[], storage: Storage, asOf: string, all: boolean) {
	const selected = debts
		.filter((debt) => all || debt.active !== false)
		.sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
	return { debtPlans: await Promise.all(selected.map((debt) => debtView(debt, storage))), warnings: await recurringWarnings(selected, storage) };
}

async function update(
	flags: string[], storage: Storage, clock: SystemClock, reply: Reply, key?: string
): Promise<void> {
	const id = required(flags, '--id');
	const balance = option(flags, '--balance');
	const rate = option(flags, '--monthly-rate-bps');
	const minimum = option(flags, '--minimum');
	const dueDay = option(flags, '--due-day');
	const active = option(flags, '--active');
	ensureNoFlags(flags);
	const debt = await findDebt(storage, id);
	const changes: Partial<PlannedDebt> = {};
	if (balance !== undefined) changes.balance = nonnegative(balance, 'balance');
	if (rate !== undefined) changes.monthlyRateBps = nonnegative(rate, 'monthly-rate-bps');
	if (minimum !== undefined) changes.minimumPayment = positive(minimum, 'minimum');
	if (dueDay !== undefined) changes.dueDay = boundedInteger(dueDay, 'due-day', 1, 31);
	if (active !== undefined) {
		if (active !== 'true' && active !== 'false') throw new Error(`invalid active: ${active}`);
		changes.active = active === 'true';
	}
	if (Object.keys(changes).length === 0) throw new Error('nothing to update');
	const next = { ...debt, ...changes };
	const view = await debtView(next, storage);
	const payload = { ...view, currency: await currency(storage), asOf: clock.today() };
	await save(storage, next, 'debt plan update', key, payload);
	reply(recordLines([{ ...view }]), payload);
}

async function remove(
	flags: string[], storage: Storage, clock: SystemClock, reply: Reply, key?: string
): Promise<void> {
	const id = required(flags, '--id');
	ensureNoFlags(flags);
	const debt = await findDebt(storage, id);
	const archived = { ...debt, active: false };
	const data = await debtView(archived, storage);
	const payload = { ...data, asOf: clock.today(), currency: await currency(storage) };
	await save(storage, archived, 'debt plan remove', key, payload);
	reply([], payload);
}

async function runPlan(flags: string[], storage: Storage, clock: SystemClock, reply: Reply): Promise<void> {
	const strategyFlag = option(flags, '--strategy');
	if (strategyFlag === undefined) throw new Error('missing --strategy');
	if (strategyFlag !== 'avalanche' && strategyFlag !== 'snowball') throw new Error(`invalid strategy: ${strategyFlag}`);
	const strategy = strategyFlag as PayoffStrategy;
	const budgetFlag = option(flags, '--monthly-budget');
	const extraFlag = option(flags, '--extra');
	if (budgetFlag !== undefined && extraFlag !== undefined) throw new Error('use either --monthly-budget or --extra');
	const dateFlag = option(flags, '--date');
	const asOf = dateFlag ?? clock.today();
	if (!isIsoDate(asOf)) throw new Error(`invalid date: ${asOf}`);
	const compare = takeBoolean(flags, '--compare');
	const items = takeBoolean(flags, '--items');
	ensureNoFlags(flags);
	const debts = (await storage.debtPlans.list()).filter((debt) => debt.active !== false);
	if (debts.length === 0) throw new Error('no active debts');
	const minimumTotal = debts.reduce((total, debt) => total + debt.minimumPayment, 0);
	const extra = extraFlag === undefined ? (budgetFlag === undefined ? 0 : nonnegative(budgetFlag, 'monthly-budget') - minimumTotal) : nonnegative(extraFlag, 'extra');
	if (budgetFlag !== undefined && extra < 0) throw new Error('budget_below_minimum');
	const monthlyBudget = budgetFlag === undefined ? minimumTotal + extra : nonnegative(budgetFlag, 'monthly-budget');
	const plan = simulatePayoff({ debts, monthlySurplus: extra, strategy });
	const baseline = plan.baseline;
	const payoffMonth = calendarMonth(asOf, plan.payoffMonth);
	const baselinePayoff = calendarMonth(asOf, baseline.payoffMonth);
	const months = plan.payoffMonth === null ? null : plan.months.length;
	const data: Record<string, unknown> = {
		asOf,
		currency: await currency(storage),
		strategy,
		monthlyBudget,
		extra,
		months,
		payoffMonth,
		principal: debts.reduce((total, debt) => total + debt.balance, 0),
		totalInterest: plan.totalInterest,
		baseline: {
			months: baseline.payoffMonth === null ? null : baseline.months,
			payoffMonth: baselinePayoff,
			totalInterest: baseline.totalInterest
		},
		interestSaved: baseline.totalInterest - plan.totalInterest,
		timeSavedMonths: baseline.payoffMonth === null || months === null ? null : baseline.months - months,
		order: plan.order.map((id) => {
			const debt = debts.find((item) => item.id === id);
			if (!debt) return { id };
			return {
				id, name: debt.name, balance: debt.balance, monthlyRateBps: debt.monthlyRateBps,
				minimum: debt.minimumPayment, payoffMonth: calendarMonth(asOf, plan.debts.find((item) => item.id === id)?.payoffMonth ?? null),
				interestPaid: plan.debts.find((item) => item.id === id)?.interestPaid ?? 0
			};
		}),
		debts: debts.map((debt) => ({
			id: debt.id, name: debt.name, balance: debt.balance, monthlyRateBps: debt.monthlyRateBps,
			minimum: debt.minimumPayment,
			payoffMonth: calendarMonth(asOf, plan.debts.find((item) => item.id === debt.id)?.payoffMonth ?? null),
			interestPaid: plan.debts.find((item) => item.id === debt.id)?.interestPaid ?? 0
		})),
		warnings: await recurringWarnings(debts, storage)
	};
	if (plan.notRepayable.length > 0) (data.warnings as string[]).push('not_repayable');
	if (compare) {
		const otherStrategy: PayoffStrategy = strategy === 'avalanche' ? 'snowball' : 'avalanche';
		const other = simulatePayoff({ debts, monthlySurplus: extra, strategy: otherStrategy });
		const otherMonths = other.payoffMonth === null ? null : other.months.length;
		(data as { comparison?: unknown }).comparison = {
			strategy: otherStrategy,
			months: otherMonths,
			payoffMonth: calendarMonth(asOf, other.payoffMonth),
			totalInterest: other.totalInterest,
			interestSaved: baseline.totalInterest - other.totalInterest,
			strategyGain: other.totalInterest - plan.totalInterest
		};
	}
	if (items) {
		(data as { schedule?: unknown }).schedule = plan.schedule.map((month) => ({
			month: advanceMonth(asOf.slice(0, 7), month.month - 1),
			payments: Object.entries(month.payments).map(([id, amount]) => ({ id, amount })),
			balances: Object.entries(month.balances).map(([id, balance]) => ({ id, balance }))
		}));
	}
	reply(formatPlan(data), data);
}

export async function planForList(storage: Storage, asOf: string): Promise<Record<string, unknown>> {
	const summary = await debtPlanSummary(storage, asOf);
	return { ...summary };
}

async function debtView(debt: PlannedDebt, storage: Storage): Promise<DebtView> {
	return {
		id: debt.id,
		name: debt.name,
		balance: debt.balance,
		monthlyRateBps: debt.monthlyRateBps,
		minimum: debt.minimumPayment,
		active: debt.active !== false,
		dueDay: debt.dueDay ?? null,
		recurringId: debt.recurringId ?? null,
		warnings: await recurringWarnings([debt], storage)
	};
}

async function recurringWarnings(debts: PlannedDebt[], storage: Storage): Promise<string[]> {
	const warnings = new Set<string>();
	for (const debt of debts) {
		if (!debt.recurringId) continue;
		const recurring = await storage.recurrings.find(debt.recurringId);
		if (recurring && recurring.expectedAmount !== debt.minimumPayment) warnings.add('recurring_mismatch');
	}
	return [...warnings];
}

async function save(
	storage: Storage, debt: PlannedDebt, command: string, key: string | undefined, result: unknown
): Promise<void> {
	if (!key) return storage.debtPlans.save(debt);
	await storage.transaction(async (tx) => {
		await tx.debtPlans.save(debt);
		await tx.idempotency.save(key, { command, result: JSON.stringify(result) });
	});
}

async function findDebt(storage: Storage, id: string): Promise<PlannedDebt> {
	const debt = await storage.debtPlans.find(id);
	if (!debt) throw new Error(`unknown debt plan: ${id}`);
	return debt;
}

function formatPlan(data: Record<string, unknown>): string[] {
	const lines = [
		`month ${String(data.asOf).slice(0, 7)}`,
		`asOf ${data.asOf}`,
		`currency ${data.currency}`,
		`strategy ${data.strategy}`,
		`monthly-budget ${data.monthlyBudget}`,
		`extra ${data.extra}`,
		`months ${data.months ?? 'null'}`,
		`payoff-month ${data.payoffMonth ?? 'null'}`,
		`principal ${data.principal}`,
		`total-interest ${data.totalInterest}`,
		`baseline ${JSON.stringify(data.baseline)}`,
		`interest-saved ${data.interestSaved}`,
		`time-saved-months ${data.timeSavedMonths ?? 'null'}`,
		...((data.order as Array<Record<string, unknown>>).map((debt) => `order ${debt.id} ${debt.name} ${debt.balance} ${debt.monthlyRateBps} ${debt.minimum} ${debt.payoffMonth ?? 'null'} ${debt.interestPaid}`)),
		...((data.comparison ? [`comparison ${JSON.stringify(data.comparison)}`] : [])),
		...((data.schedule as Array<Record<string, unknown>> | undefined)?.map((month) => `schedule ${month.month} ${JSON.stringify(month.payments)} ${JSON.stringify(month.balances)}`) ?? []),
		...((data.warnings as string[]).map((warning) => `warning ${warning}`))
	];
	return lines;
}

function calendarMonth(asOf: string, relativeMonth: number | null): string | null {
	return relativeMonth === null ? null : advanceMonth(asOf.slice(0, 7), relativeMonth - 1);
}

function required(args: string[], name: string): string {
	const value = option(args, name);
	if (value === undefined) throw new Error(`missing ${name}`);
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

function ensureNoFlags(args: string[]): void {
	if (args.length > 0) throw new Error(`invalid option: ${args[0]}`);
}

function normalize(value: string): string {
	return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function nonnegative(value: string, name: string): number {
	return integer(value, name, 0);
}

function positive(value: string, name: string): number {
	return integer(value, name, 1);
}

function boundedInteger(value: string, name: string, min: number, max: number): number {
	const amount = integer(value, name, min);
	if (amount > max) throw new Error(`invalid ${name}: ${value}`);
	return amount;
}

function integer(value: string, name: string, min: number): number {
	if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < min) {
		throw new Error(`invalid ${name}: ${value}`);
	}
	return Number(value);
}

async function currency(storage: Storage): Promise<string> {
	return flatOrDefault(await storage.settings.read()).currency;
}
