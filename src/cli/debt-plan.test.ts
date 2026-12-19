import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStorage } from '../storage';
import { run } from './run';

interface Fixture {
	file: string;
	log(args: string[]): Promise<{ code: number; lines: string[] }>;
	json<T>(args: string[]): Promise<T>;
	close(): Promise<void>;
}

async function setup(): Promise<Fixture> {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-debt-plan-'));
	const file = join(dir, 'ledger.sqlite');
	const log = console.log;
	const error = console.error;
	const execute = async (args: string[]) => {
		const lines: string[] = [];
		console.log = (...parts: unknown[]) => lines.push(parts.map(String).join(' '));
		console.error = (...parts: unknown[]) => lines.push(parts.map(String).join(' '));
		try {
			return { code: await run(['--file', file, ...args]), lines };
		} finally {
			console.log = log;
			console.error = error;
		}
	};
	return {
		file,
		log: execute,
		json: async <T,>(args: string[]) => {
			const result = await execute([...args, '--json=v1']);
			return JSON.parse(result.lines[0] ?? '{}') as T;
		},
		close: async () => {
			console.log = log;
			console.error = error;
			await rm(dir, { recursive: true, force: true });
		}
	};
}

test('debt plan CRUD stores active debt metadata and supports idempotent replay', async () => {
	const fixture = await setup();
	try {
		const recurringStorage = await openStorage(fixture.file);
		await recurringStorage.recurrings.save({
			id: 'rec_debt',
			name: 'Cartão',
			category: 'debt',
			type: 'expense',
			expectedAmount: 5000,
			dueDay: 12,
			startsOn: '2026-01-01',
			accountId: 'acc_missing',
			active: true,
			statusByMonth: {},
			paymentsByMonth: {},
			paidOnByMonth: {},
			paidAmountByMonth: {},
			createdAt: '2026-01-01T00:00:00.000Z'
		});
		await recurringStorage.close();

		const added = await fixture.json<{ data: { id: string; debtPlans: Array<Record<string, unknown>> } }>([
			'debt', 'plan', 'add', '--name', 'Cartão', '--balance', '30000', '--monthly-rate-bps', '500',
			'--minimum', '4000', '--due-day', '12', '--recurring', 'rec_debt', '--idempotency-key', 'debt-add'
		]);
		expect(added.data.debtPlans).toContainEqual(expect.objectContaining({
			id: added.data.id, name: 'Cartão', balance: 30000, monthlyRateBps: 500,
			minimum: 4000, active: true, dueDay: 12, recurringId: 'rec_debt'
		}));
		expect(added.data.debtPlans[0]?.warnings).toContain('recurring_mismatch');

		const replay = await fixture.json<{ data: { id: string; debtPlans: unknown[] } }>([
			'debt', 'plan', 'add', '--name', 'Other', '--balance', '1', '--monthly-rate-bps', '0',
			'--minimum', '1', '--idempotency-key', 'debt-add'
		]);
		expect(replay.data).toEqual(added.data);

		const updated = await fixture.json<{ data: Record<string, unknown> }>([
			'debt', 'plan', 'update', '--id', added.data.id, '--balance', '25000', '--active', 'false'
		]);
		expect(updated.data).toMatchObject({ id: added.data.id, balance: 25000, active: false, dueDay: 12 });
		const visible = await fixture.json<{ data: { debtPlans: Array<{ id: string }> } }>(['debt', 'plan', 'list']);
		expect(visible.data.debtPlans).toEqual([]);
		const all = await fixture.json<{ data: { debtPlans: Array<{ active: boolean }> } }>(['debt', 'plan', 'list', '--all']);
		expect(all.data.debtPlans).toHaveLength(1);
		expect(all.data.debtPlans[0]?.active).toBe(false);

		const archived = await fixture.json<{ data: { active: boolean } }>([
			'debt', 'plan', 'remove', '--id', added.data.id, '--idempotency-key', 'debt-remove'
		]);
		expect(archived.data.active).toBe(false);
		const storage = await openStorage(fixture.file);
		try {
			expect(await storage.debtPlans.find(added.data.id)).toMatchObject({ active: false, balance: 25000 });
		} finally {
			await storage.close();
		}
	} finally {
		await fixture.close();
	}
});

test('debt plan run matches RFC-011, compares strategies, emits schedule and stays read-only', async () => {
	const fixture = await setup();
	try {
		const a = await fixture.json<{ data: { id: string } }>([
			'debt', 'plan', 'add', '--name', 'Loja', '--balance', '20000', '--monthly-rate-bps', '0', '--minimum', '5000'
		]);
		const b = await fixture.json<{ data: { id: string } }>([
			'debt', 'plan', 'add', '--name', 'Cartão', '--balance', '30000', '--monthly-rate-bps', '500', '--minimum', '5000'
		]);
		const before = await readFile(fixture.file);
		const avalanche = await fixture.json<{ data: Record<string, unknown> & {
			order: Array<Record<string, unknown>>;
			debts: Array<Record<string, unknown>>;
			baseline: Record<string, unknown>;
			comparison: Record<string, unknown>;
			schedule: Array<Record<string, unknown>>;
		} }>([
			'debt', 'plan', 'run', '--strategy', 'avalanche', '--extra', '5000', '--date', '2026-12-05', '--compare', '--items'
		]);
		expect(avalanche.data).toMatchObject({
			asOf: '2026-12-05', strategy: 'avalanche', monthlyBudget: 15000, extra: 5000,
			months: 4, payoffMonth: '2027-03', principal: 50000, totalInterest: 3363,
			baseline: { months: 8, payoffMonth: '2027-07', totalInterest: 6575 },
			interestSaved: 3212, timeSavedMonths: 4,
			comparison: { strategy: 'snowball', months: 4, totalInterest: 4414, interestSaved: 2161, strategyGain: 1051 }
		});
		expect(avalanche.data.order.map((row) => row.id)).toEqual([b.data.id, a.data.id]);
		expect(avalanche.data.debts).toEqual(expect.arrayContaining([
			expect.objectContaining({ id: a.data.id, payoffMonth: '2027-03', interestPaid: 0 }),
			expect.objectContaining({ id: b.data.id, payoffMonth: '2027-03', interestPaid: 3363 })
		]));
		expect(avalanche.data.schedule).toHaveLength(4);
		expect(avalanche.data.schedule[0]).toMatchObject({ month: '2026-12', payments: expect.any(Array), balances: expect.any(Array) });
		const text = await fixture.log(['debt', 'plan', 'run', '--strategy', 'avalanche', '--extra', '5000', '--date', '2026-12-05', '--compare', '--items']);
		expect(text.lines.some((line) => line.startsWith('order '))).toBe(true);
		expect(text.lines.some((line) => line.startsWith('comparison '))).toBe(true);
		expect(text.lines.some((line) => line.startsWith('schedule 2026-12 '))).toBe(true);
		expect((await readFile(fixture.file)).equals(before)).toBe(true);

		const snowball = await fixture.json<{ data: { order: Array<{ id: string }>; totalInterest: number } }>([
			'debt', 'plan', 'run', '--strategy', 'snowball', '--extra', '5000', '--date', '2026-12-05'
		]);
		expect(snowball.data.order.map((row) => row.id)).toEqual([a.data.id, b.data.id]);
		expect(snowball.data.totalInterest).toBe(4414);
		const compact = await fixture.json<{ data: Record<string, unknown> }>([
			'debt', 'plan', 'run', '--strategy', 'avalanche', '--extra', '5000', '--date', '2026-12-05'
		]);
		expect(compact.data).not.toHaveProperty('schedule');
		expect(compact.data).not.toHaveProperty('comparison');
	} finally {
		await fixture.close();
	}
});

test('debt plan validation and opt-in debt summaries preserve existing output shapes', async () => {
	const fixture = await setup();
	try {
		const invalid = await fixture.json<{ ok: boolean; error: { code: string } }>([
			'debt', 'plan', 'add', '--name', 'Bad', '--balance', '-1', '--monthly-rate-bps', '0', '--minimum', '1'
		]);
		expect(invalid).toMatchObject({ ok: false, error: { code: 'invalid_value' } });
		const missingStrategy = await fixture.json<{ ok: boolean; error: { code: string } }>(['debt', 'plan', 'run']);
		expect(missingStrategy).toMatchObject({ ok: false, error: { code: 'missing_flag' } });
		const missingDebts = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
			'debt', 'plan', 'run', '--strategy', 'avalanche'
		]);
		expect(missingDebts).toMatchObject({ ok: false, error: { code: 'not_found', message: 'no active debts' } });

		const created = await fixture.json<{ data: { id: string } }>([
			'debt', 'plan', 'add', '--name', 'Debt', '--balance', '10000', '--monthly-rate-bps', '100', '--minimum', '1000'
		]);
		const invalidBudget = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
			'debt', 'plan', 'run', '--strategy', 'avalanche', '--monthly-budget', '999'
		]);
		expect(invalidBudget).toMatchObject({ ok: false, error: { code: 'invalid_value', message: 'budget_below_minimum' } });
		const duplicateBudgetFlags = await fixture.json<{ ok: boolean; error: { code: string } }>([
			'debt', 'plan', 'run', '--strategy', 'avalanche', '--monthly-budget', '1000', '--extra', '1'
		]);
		expect(duplicateBudgetFlags).toMatchObject({ ok: false, error: { code: 'invalid_value' } });

		const debtList = await fixture.json<{ data: Record<string, unknown> }>(['debt', 'list', '--month', '12', '--year', '2026']);
		expect(debtList.data).not.toHaveProperty('plan');
		const plannedList = await fixture.json<{ data: { plan: Record<string, unknown> } }>([
			'debt', 'list', '--month', '12', '--year', '2026', '--plan'
		]);
		expect(plannedList.data.plan).toMatchObject({ months: expect.any(Number), totalInterest: expect.any(Number) });
		const overview = await fixture.json<{ data: Record<string, unknown> }>(['overview', '--month', '2026-12']);
		expect(overview.data).not.toHaveProperty('debtPlan');
		const withPlan = await fixture.json<{ data: { debtPlan: Record<string, unknown> } }>([
			'overview', '--month', '2026-12', '--with-debt-plan'
		]);
		expect(withPlan.data.debtPlan).toMatchObject({ months: expect.any(Number), totalInterest: expect.any(Number) });
		const remove = await fixture.json<{ data: { active: boolean } }>([
			'debt', 'plan', 'remove', '--id', created.data.id
		]);
		expect(remove.data.active).toBe(false);
	} finally {
		await fixture.close();
	}
});
