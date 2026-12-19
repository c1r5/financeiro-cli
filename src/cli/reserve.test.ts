import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SystemClock } from '../system-clock';
import { run } from './run';

interface Fixture {
	file: string;
	log(args: string[]): Promise<{ code: number; lines: string[] }>;
	json<T>(args: string[]): Promise<T>;
	close(): Promise<void>;
}

async function setup(): Promise<Fixture> {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-reserve-'));
	const file = join(dir, 'ledger.sqlite');
	const originalLog = console.log;
	const originalError = console.error;
	const execute = async (args: string[]) => {
		const lines: string[] = [];
		console.log = (...parts: unknown[]) => lines.push(parts.map(String).join(' '));
		console.error = (...parts: unknown[]) => lines.push(parts.map(String).join(' '));
		try {
			return { code: await run(['--file', file, ...args]), lines };
		} finally {
			console.log = originalLog;
			console.error = originalError;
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
			console.log = originalLog;
			console.error = originalError;
			await rm(dir, { recursive: true, force: true });
		}
	};
}

async function addHistory(
	fixture: Fixture,
	amounts: number[],
	months = ['2026-09', '2026-10', '2026-11'],
	checkingId?: string
): Promise<void> {
	const checking = checkingId === undefined
		? await fixture.json<{ data: { id: string } }>([
			'account', 'open', '--type', 'checking', '--name', 'Cash', '--balance', '0'
		])
		: { data: { id: checkingId } };
	for (const [index, month] of months.entries()) {
		await fixture.json([
			'post', '--type', 'expense', '--amount', String(amounts[index] ?? 0), '--date', `${month}-15`,
			'--description', `Essential ${month}`, '--account', checking.data.id, '--category', 'moradia'
		]);
	}
}

test('reserve target CRUD and coverage reproduce the RFC table and stay out of the ledger', async () => {
	const fixture = await setup();
	const clock = new SystemClock();
	const originalToday = clock.today.bind(clock);
	clock.today = () => '2026-12-19';
	try {
		const checking = await fixture.json<{ data: { id: string } }>([
			'account', 'open', '--type', 'checking', '--name', 'Cash', '--balance', '0'
		]);
		const reserveAccount = await fixture.json<{ data: { id: string } }>([
			'account', 'open', '--type', 'savings', '--name', 'Reserva', '--balance', '0', '--category', 'reserve'
		]);
		await fixture.json([
			'post', '--type', 'income', '--amount', '900000', '--date', '2026-12-04', '--description', 'Existing savings',
			'--account', checking.data.id, '--category', 'outros'
		]);
		await fixture.json([
			'post', '--type', 'transfer', '--amount', '900000', '--date', '2026-12-05', '--description', 'Initial reserve',
			'--account', checking.data.id, '--to', reserveAccount.data.id
		]);
		await fixture.json([
			'post', '--type', 'income', '--amount', '100000', '--date', '2026-12-05', '--description', 'December salary',
			'--account', checking.data.id, '--category', 'salario'
		]);
		for (const [monthIndex, month] of ['2026-08', '2026-09', '2026-10', '2026-11'].entries()) {
			await fixture.json([
				'post', '--type', 'income', '--amount', '100000', '--date', `${month}-05`,
				'--description', `Salary ${month}`, '--account', checking.data.id, '--category', 'salario'
			]);
			await fixture.json([
				'post', '--type', 'expense', '--amount', String([990000, 280000, 310000, 310000][monthIndex]), '--date', `${month}-15`,
				'--description', `Essential ${month}`, '--account', checking.data.id, '--category', 'moradia'
			]);
		}
		const before = await readFile(fixture.file);
		const noTarget = await fixture.json<{ data: Record<string, unknown> }>(['reserve', 'show', '--date', '2026-12-05']);
		expect(noTarget.data).toMatchObject({
			reserveBalance: 900000,
			essentialMonthly: 300000,
			coverageBps: 300,
			targetMonths: 6,
			targetAmount: 1800000,
			gap: 900000,
			monthlyContribution: 0,
			monthsToTarget: null,
			status: 'insufficient'
		});
		expect(noTarget.data.accounts).toContain(reserveAccount.data.id);
		expect(noTarget.data.history).toMatchObject({ requestedCycles: 3, usedCycles: 3, from: '2026-09-05', to: '2026-12-04' });
		const beforeTransfer = await fixture.json<{ data: { reserveBalance: number } }>([
			'reserve', 'show', '--date', '2026-12-04'
		]);
		expect(beforeTransfer.data.reserveBalance).toBe(0);
		expect((await readFile(fixture.file)).equals(before)).toBe(true);

		const customAccount = await fixture.json<{ data: { id: string } }>([
			'account', 'open', '--type', 'savings', '--name', 'Meta customizada', '--balance', '0'
		]);
		await fixture.json([
			'post', '--type', 'income', '--amount', '400000', '--date', '2026-12-05', '--description', 'Other savings',
			'--account', checking.data.id, '--category', 'outros'
		]);
		await fixture.json([
			'post', '--type', 'transfer', '--amount', '400000', '--date', '2026-12-05', '--description', 'Outra reserva',
			'--account', checking.data.id, '--to', customAccount.data.id
		]);
		const extraAccount = await fixture.json<{ data: { reserveBalance: number; accounts: string[] } }>([
			'reserve', 'show', '--date', '2026-12-05', '--accounts', customAccount.data.id, '--basis', 'cash'
		]);
		expect(extraAccount.data.reserveBalance).toBe(1300000);
		expect(extraAccount.data.accounts).toContain(customAccount.data.id);
		const includedBalances = await fixture.json<{ data: { reserveBalance: number } }>([
			'reserve', 'show', '--date', '2026-12-05', '--accounts', customAccount.data.id
		]);
		expect(includedBalances.data.reserveBalance).toBe(1300000);
		const defaultBalances = await fixture.json<{ data: { reserveBalance: number } }>([
			'reserve', 'show', '--date', '2026-12-05'
		]);
		expect(defaultBalances.data.reserveBalance).toBe(900000);
		const set = await fixture.json<{ data: Record<string, unknown> }>([
			'reserve', 'target', 'set', '--months', '6', '--by', '2027-12-31', '--monthly', '50000', '--idempotency-key', 'reserve-target'
		]);
		expect(set.data).toMatchObject({ targetMonths: 6, targetDate: '2027-12-31', monthlyContribution: 50000, configured: true });
		const replay = await fixture.json<{ data: Record<string, unknown> }>([
			'reserve', 'target', 'set', '--months', '3', '--idempotency-key', 'reserve-target'
		]);
		expect(replay.data).toEqual(set.data);
		const unknownAccount = await fixture.json<{ ok: boolean; error: { code: string } }>([
			'reserve', 'show', '--date', '2026-12-05', '--accounts', 'missing-account'
		]);
		expect(unknownAccount).toMatchObject({ ok: false, error: { code: 'not_found' } });

		const target = await fixture.json<{ data: Record<string, unknown> }>(['reserve', 'target', 'show']);
		expect(target.data).toMatchObject({ configured: true, targetMonths: 6, targetDate: '2027-12-31', monthlyContribution: 50000 });
		const result = await fixture.json<{ data: {
			reserveBalance: number;
			accounts: string[];
			essentialMonthly: number;
			coverageBps: number;
			targetAmount: number;
			gap: number;
			monthlyContribution: number;
			monthsToTarget: number;
			targetDate: string;
			requiredMonthly: number;
			status: string;
			categories: Array<Record<string, unknown>>;
			cycles: Array<Record<string, unknown>>;
		} }>([
			'reserve', 'show', '--date', '2026-12-05', '--items', '--essentials', 'moradia'
		]);
		expect(result.data).toMatchObject({
			reserveBalance: 900000,
			essentialMonthly: 300000,
			coverageBps: 300,
			targetAmount: 1800000,
			gap: 900000,
			monthlyContribution: 50000,
			monthsToTarget: 18,
			targetDate: '2027-12-31',
			requiredMonthly: 75000,
			status: 'insufficient'
		});
		expect(result.data.categories).toEqual(expect.arrayContaining([
			expect.objectContaining({ category: 'moradia', monthlyAverage: 300000 })
		]));
		expect(result.data.cycles).toHaveLength(3);
		expect(result.data.cycles[0]).toMatchObject({ start: '2026-09-05', end: '2026-10-04', spent: 280000 });
		expect(result.data.reserveBalance).toBe(900000);
		expect(result.data.accounts).toContain(reserveAccount.data.id);
		const override = await fixture.json<{ data: { monthlyContribution: number; targetMonths: number; monthsToTarget: number; targetDate: string | null } }>([
			'reserve', 'show', '--date', '2026-12-05', '--monthly', '100000', '--target-months', '3'
		]);
		expect(override.data).toMatchObject({ monthlyContribution: 100000, targetMonths: 3, monthsToTarget: 0, targetDate: '2027-12-31' });
		expect((await fixture.json<{ data: { targetMonths: number } }>(['reserve', 'target', 'show'])).data.targetMonths).toBe(6);
		expect((await fixture.json<{ data: { monthlyContribution: number } }>(['reserve', 'target', 'show'])).data.monthlyContribution).toBe(50000);
		await fixture.json([
			'post', '--type', 'income', '--amount', '1200000', '--date', '2026-12-04', '--description', 'Additional savings',
			'--account', checking.data.id, '--category', 'outros'
		]);
		await fixture.json([
			'post', '--type', 'transfer', '--amount', '1200000', '--date', '2026-12-05', '--description', 'Additional reserve',
			'--account', checking.data.id, '--to', reserveAccount.data.id
		]);
		const met = await fixture.json<{ data: Record<string, unknown> }>(['reserve', 'show', '--date', '2026-12-05']);
		expect(met.data).toMatchObject({ reserveBalance: 2100000, coverageBps: 700, gap: 0, status: 'met', monthsToTarget: 0 });
		const removed = await fixture.json<{ data: { removed: boolean; configured: boolean } }>([
			'reserve', 'target', 'remove', '--idempotency-key', 'reserve-remove'
		]);
		expect(removed.data).toEqual({ removed: true, configured: false });
		const reset = await fixture.json<{ data: { targetMonths: number; targetDate: null; monthlyContribution: number } }>([
			'reserve', 'target', 'show'
		]);
		expect(reset.data).toMatchObject({ targetMonths: 6, targetDate: null, monthlyContribution: 0 });
	} finally {
		clock.today = originalToday;
		await fixture.close();
	}
});

test('reserve uses planned essentials without closed cycles and reports unknown when no basis exists', async () => {
	const fixture = await setup();
	try {
		const cash = await fixture.json<{ data: { id: string } }>([
			'account', 'open', '--type', 'checking', '--name', 'Cash', '--balance', '0'
		]);
		const reserve = await fixture.json<{ data: { id: string } }>([
			'account', 'open', '--type', 'savings', '--name', 'Reserva', '--balance', '0', '--category', 'reserve'
		]);
		await fixture.json([
			'post', '--type', 'transfer', '--amount', '900000', '--date', '2026-12-05', '--description', 'Initial reserve',
			'--account', cash.data.id, '--to', reserve.data.id
		]);
		const account = await fixture.json<{ data: { accounts: Array<{ id: string; name: string }> } }>(['account', 'list']);
		const accountId = account.data.accounts.find((row) => row.name === 'Cash')?.id;
		if (!accountId) throw new Error('missing checking account');
		await fixture.json([
			'recurring', 'add', '--type', 'expense', '--name', 'Moradia', '--amount', '300000', '--day', '10',
			'--start', '2026-12-01', '--account', accountId, '--category', 'moradia'
		]);
		await fixture.json([
			'forecast', 'add', '--type', 'expense', '--frequency', 'monthly', '--name', 'Mercado', '--amount', '50000',
			'--date', '2026-12-15', '--category', 'mercado', '--account', accountId
		]);
		const planned = await fixture.json<{ data: Record<string, unknown> }>(['reserve', 'show', '--date', '2026-12-05']);
		expect(planned.data).toMatchObject({
			essentialMonthly: 350000,
			coverageBps: 257,
			warnings: ['no_history']
		});

		const unknownFixture = await setup();
		try {
			const unknown = await unknownFixture.json<{ data: Record<string, unknown> }>(['reserve', 'show', '--date', '2026-12-05']);
			expect(unknown.data).toMatchObject({ essentialMonthly: 0, coverageBps: null, gap: null, status: 'unknown' });
			expect(unknown.data.warnings).toEqual(['no_history', 'no_basis', 'accounts_missing']);
		} finally {
			await unknownFixture.close();
		}
	} finally {
		await fixture.close();
	}
});

test('overview and division coverage are opt-in and preserve existing payloads', async () => {
	const fixture = await setup();
	try {
		const account = await fixture.json<{ data: { id: string } }>([
			'account', 'open', '--type', 'checking', '--name', 'Cash', '--balance', '0'
		]);
		await fixture.json([
			'post', '--type', 'income', '--amount', '100000', '--date', '2026-12-05',
			'--description', 'Salário', '--account', account.data.id, '--category', 'salario'
		]);
		const reserve = await fixture.json<{ data: { id: string } }>([
			'account', 'open', '--type', 'savings', '--name', 'Reserva', '--balance', '0', '--category', 'reserve'
		]);
		await fixture.json([
			'post', '--type', 'transfer', '--amount', '900000', '--date', '2026-12-05', '--description', 'Initial reserve',
			'--account', account.data.id, '--to', reserve.data.id
		]);
		const reserveBefore = await fixture.json<{ data: Record<string, unknown> }>(['overview', '--month', '2026-12']);
		expect(reserveBefore.data).not.toHaveProperty('reserve');
		expect(reserveBefore.data).not.toHaveProperty('networth');
		const beforeBytes = await readFile(fixture.file);
		const withReserve = await fixture.json<{ data: { reserve: Record<string, unknown> } }>([
			'overview', '--month', '2026-12', '--with-reserve'
		]);
		expect((await readFile(fixture.file)).equals(beforeBytes)).toBe(true);
		expect(withReserve.data.reserve).toMatchObject({ targetMonths: 6, status: 'unknown', coverageBps: null, reserveBalance: 900000 });
		expect(withReserve.data.reserve.warnings).toContain('no_basis');
		const after = await fixture.json<{ data: Record<string, unknown> }>(['overview', '--month', '2026-12']);
		expect(after.data).toEqual(reserveBefore.data);

		const division = await fixture.json<{ data: Record<string, unknown> }>(['division', 'show', '--month', '12', '--year', '2026']);
		expect(division.data).not.toHaveProperty('coverageBps');
		const coverage = await fixture.json<{ data: Record<string, unknown> }>([
			'division', 'show', '--month', '12', '--year', '2026', '--coverage'
		]);
		expect(coverage.data).toMatchObject({ coverageBps: null, reserveGap: null });
	} finally {
		await fixture.close();
	}
});
