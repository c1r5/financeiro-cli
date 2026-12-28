import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SystemClock } from '../system-clock';
import { run } from './run';

interface Fixture {
	file: string;
	log(args: string[]): Promise<{ code: number; lines: string[] }>;
	envJson<T>(args: string[]): Promise<T>;
	envLog(args: string[]): Promise<{ code: number; lines: string[] }>;
	json<T>(args: string[]): Promise<T>;
	close(): Promise<void>;
}

async function setup(): Promise<Fixture> {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-runway-'));
	const file = join(dir, 'ledger.sqlite');
	const originalLog = console.log;
	const originalError = console.error;
	const execute = async (args: string[], useFile = true) => {
		const lines: string[] = [];
		console.log = (...parts: unknown[]) => lines.push(parts.map(String).join(' '));
		console.error = (...parts: unknown[]) => lines.push(parts.map(String).join(' '));
		try {
			return { code: await run(useFile ? ['--file', file, ...args] : args), lines };
		} finally {
			console.log = originalLog;
			console.error = originalError;
		}
	};
	return {
		file,
		log: (args) => execute(args),
		envLog: async (args: string[]) => {
			const previous = process.env.FINANCEIRO_FILE;
			process.env.FINANCEIRO_FILE = file;
			try {
				return await execute(args, false);
			} finally {
				if (previous === undefined) delete process.env.FINANCEIRO_FILE;
				else process.env.FINANCEIRO_FILE = previous;
			}
		},
		envJson: async <T,>(args: string[]) => {
			const previous = process.env.FINANCEIRO_FILE;
			process.env.FINANCEIRO_FILE = file;
			try {
				const result = await execute(args, false);
				return JSON.parse(result.lines[0] ?? '{}') as T;
			} finally {
				if (previous === undefined) delete process.env.FINANCEIRO_FILE;
				else process.env.FINANCEIRO_FILE = previous;
			}
		},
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

interface Envelope<T = Record<string, unknown>> {
	ok: boolean;
	version?: string;
	data: T;
	error?: { code: string; message: string };
}

interface RunwayData {
	asOf: string;
	currency: string;
	horizonDays: number;
	available: number;
	lowest: { date: string; balance: number; daysFromAsOf: number };
	status: string;
	safetyMargin: number;
	gap: number;
	dailyReduction: number;
	fixedMonthly: number;
	dailyFixed: number;
	cashDays: number | null;
	runwayDays: number | null;
	warnings: string[];
	belowMargin?: Array<{ date: string; balance: number }>;
	fixedCostCycles?: Array<{ start: string; end: string; spent: number }>;
}

async function openChecking(fixture: Fixture): Promise<string> {
	const account = await fixture.json<Envelope<{ id: string }>>([
		'account', 'open', '--type', 'checking', '--name', 'Conta', '--balance', '0'
	]);
	expect(account.ok).toBe(true);
	return account.data.id;
}

async function post(
	fixture: Fixture,
	accountId: string,
	type: 'income' | 'expense',
	amount: number,
	date: string,
	description: string,
	category: string
): Promise<void> {
	const result = await fixture.json<Envelope<{ id: string }>>([
		'post', '--type', type, '--amount', String(amount), '--date', date,
		'--description', description, '--account', accountId, '--category', category
	]);
	expect(result.ok).toBe(true);
}

async function seedClosedHistory(
	fixture: Fixture,
	accountId: string,
	extraIncome: number,
	expenses: Array<[string, number]> = [
		['2026-09', 230000],
		['2026-10', 240000],
		['2026-11', 250000]
	]
): Promise<void> {
	await post(fixture, accountId, 'income', extraIncome, '2026-09-01', 'Aporte', 'outros');
	for (const month of ['2026-09', '2026-10', '2026-11', '2026-12']) {
		await post(fixture, accountId, 'income', 100000, `${month}-05`, `Salário ${month}`, 'salario');
	}
	for (const [month, amount] of expenses) {
		await post(fixture, accountId, 'expense', amount, `${month}-15`, `Moradia ${month}`, 'moradia');
	}
}

test('runway reproduces the RFC shortfall example, horizon flags, items and read-only behavior', async () => {
	const fixture = await setup();
	try {
		const accountId = await openChecking(fixture);
		await seedClosedHistory(fixture, accountId, 620000);
		await post(fixture, accountId, 'expense', 350000, '2027-01-10', 'Conta extra', 'outros');

		const before = await readFile(fixture.file);
		const defaultResult = await fixture.json<Envelope<RunwayData>>([
			'runway', 'show', '--date', '2026-12-05'
		]);
		expect(defaultResult.data).toMatchObject({
			asOf: '2026-12-05',
			currency: 'BRL',
			horizonDays: 180,
			available: 300000,
			lowest: { date: '2027-01-10', balance: -50000, daysFromAsOf: 37 },
			status: 'shortfall',
			safetyMargin: 10000,
			gap: 60000,
			dailyReduction: 1622,
			fixedMonthly: 240000,
			dailyFixed: 8000,
			cashDays: 37,
			runwayDays: 37,
			warnings: []
		});
		expect((await readFile(fixture.file)).equals(before)).toBe(true);

		const text = await fixture.log(['runway', 'show', '--date', '2026-12-05']);
		expect(text.code).toBe(0);
		expect(text.lines).toContain('lowest 2027-01-10 -50000 37');
		expect(text.lines).toContain('status shortfall');
		expect(text.lines).toContain('gap 60000');
		expect(text.lines).toContain('daily-reduction 1622');
		expect(text.lines).toContain('cash-days 37');
		expect(text.lines).toContain('runway-days 37');

		const items = await fixture.json<Envelope<RunwayData>>([
			'runway', 'show', '--date', '2026-12-05', '--items'
		]);
		expect(items.data.belowMargin?.[0]).toEqual({ date: '2027-01-10', balance: -50000 });
		expect(items.data.belowMargin?.at(-1)).toEqual({ date: '2027-06-03', balance: -50000 });
		expect(items.data.belowMargin).toHaveLength(145);
		expect(items.data.fixedCostCycles).toEqual([
			{ start: '2026-09-05', end: '2026-10-04', spent: 230000 },
			{ start: '2026-10-05', end: '2026-11-04', spent: 240000 },
			{ start: '2026-11-05', end: '2026-12-04', spent: 250000 }
		]);
		const itemsText = await fixture.log(['runway', 'show', '--date', '2026-12-05', '--items']);
		expect(itemsText.lines).toContain('below-margin 2027-01-10 -50000');
		expect(itemsText.lines).toContain('fixed-cost-cycle 2026-09-05 2026-10-04 230000');

		const byMonths = await fixture.json<Envelope<RunwayData>>([
			'runway', 'show', '--date', '2026-12-05', '--months', '6'
		]);
		const byDays = await fixture.json<Envelope<RunwayData>>([
			'runway', 'show', '--date', '2026-12-05', '--days', '180'
		]);
		expect(byMonths.data).toEqual(defaultResult.data);
		expect(byDays.data).toEqual(defaultResult.data);
		expect((await fixture.json<Envelope>(['runway', 'show', '--months', '6', '--days', '180']))).toMatchObject({
			ok: false, error: { code: 'invalid_value' }
		});
		for (const args of [
			['--days', '0'], ['--days', '731'], ['--months', '0'], ['--months', '25']
		]) {
			const invalid = await fixture.json<Envelope>(['runway', 'show', '--date', '2026-12-05', ...args]);
			expect(invalid).toMatchObject({ ok: false, error: { code: 'invalid_value' } });
		}
		expect(await fixture.json<Envelope>(['runway', 'show', '--date', '2026-13-40'])).toMatchObject({
			ok: false, error: { code: 'invalid_value' }
		});
		expect(await fixture.json<Envelope>(['runway', 'show', '--basis', 'mixed'])).toMatchObject({
			ok: false, error: { code: 'invalid_value' }
		});

		const narrowed = await fixture.json<Envelope<RunwayData>>([
			'runway', 'show', '--date', '2026-12-05', '--essentials', 'transporte'
		]);
		expect(narrowed.data).toMatchObject({
			fixedMonthly: 0, dailyFixed: 0, cashDays: null,
			warnings: ['no_fixed_costs']
		});
		const onlyHousing = await fixture.json<Envelope<RunwayData>>([
			'runway', 'show', '--date', '2026-12-05', '--essentials', 'moradia', '--items'
		]);
		expect(onlyHousing.data.fixedMonthly).toBe(240000);
		expect(onlyHousing.data.fixedCostCycles?.[0]).toEqual({
			start: '2026-09-05', end: '2026-10-04', spent: 230000
		});
		const unknownCategory = await fixture.json<Envelope>(['runway', 'show', '--essentials', 'inexistente']);
		expect(unknownCategory).toMatchObject({ ok: false, error: { code: 'invalid_value' } });
		expect(unknownCategory.error?.message).toContain('invalid category');

		const envResult = await fixture.envJson<Envelope<RunwayData>>(['runway', 'show', '--json=v1']);
		expect(envResult.data.horizonDays).toBe(180);
		expect(envResult.data.asOf).toBe(new SystemClock().today());
		const envText = await fixture.envLog(['runway', 'show']);
		expect(envText.code).toBe(0);
		expect(envText.lines).toContain('horizon-days 180');
	} finally {
		await fixture.close();
	}
});

test('runway handles safe, tight, negative and lowest-at-horizon examples', async () => {
	const safeFixture = await setup();
	try {
		const accountId = await openChecking(safeFixture);
		await seedClosedHistory(safeFixture, accountId, 1220000);
		await post(safeFixture, accountId, 'expense', 650000, '2027-03-01', 'Conta grande', 'outros');
		const safe = await safeFixture.json<Envelope<RunwayData>>([
			'runway', 'show', '--date', '2026-12-05'
		]);
		expect(safe.data).toMatchObject({
			available: 900000,
			lowest: { date: '2027-03-01', balance: 250000 },
			status: 'safe',
			gap: 0,
			dailyReduction: 0,
			fixedMonthly: 240000,
			dailyFixed: 8000,
			cashDays: 112,
			runwayDays: null,
			warnings: []
		});
	} finally {
		await safeFixture.close();
	}

	const tightFixture = await setup();
	try {
		const accountId = await openChecking(tightFixture);
		await post(tightFixture, accountId, 'income', 405000, '2026-12-01', 'Aporte', 'outros');
		await post(tightFixture, accountId, 'expense', 400000, '2027-01-10', 'Conta', 'outros');
		const tight = await tightFixture.json<Envelope<RunwayData>>([
			'runway', 'show', '--date', '2026-12-05'
		]);
		expect(tight.data).toMatchObject({
			available: 405000,
			lowest: { date: '2027-01-10', balance: 5000, daysFromAsOf: 37 },
			status: 'tight',
			gap: 5000,
			dailyReduction: 136,
			runwayDays: null,
			warnings: ['no_history', 'no_fixed_costs']
		});
	} finally {
		await tightFixture.close();
	}

	const negativeFixture = await setup();
	try {
		const accountId = await openChecking(negativeFixture);
		await post(negativeFixture, accountId, 'income', 20000, '2026-12-01', 'Aporte', 'outros');
		await post(negativeFixture, accountId, 'expense', 40000, '2026-12-02', 'Conta', 'outros');
		await negativeFixture.json([
			'recurring', 'add', '--type', 'expense', '--name', 'Moradia', '--amount', '300000',
			'--day', '10', '--start', '2026-12-01', '--account', accountId, '--category', 'moradia'
		]);
		const negative = await negativeFixture.json<Envelope<RunwayData>>([
			'runway', 'show', '--date', '2026-12-05'
		]);
		expect(negative.data).toMatchObject({
			available: -20000,
			status: 'shortfall',
			fixedMonthly: 300000,
			dailyFixed: 10000,
			cashDays: 0,
			runwayDays: 0
		});
		expect(negative.data.warnings).toContain('negative_available');
	} finally {
		await negativeFixture.close();
	}

	const horizonFixture = await setup();
	try {
		const accountId = await openChecking(horizonFixture);
		await post(horizonFixture, accountId, 'income', 100000, '2026-12-01', 'Aporte', 'outros');
		await post(horizonFixture, accountId, 'expense', 10000, '2026-12-06', 'Conta', 'outros');
		const horizon = await horizonFixture.json<Envelope<RunwayData>>([
			'runway', 'show', '--date', '2026-12-05', '--days', '1'
		]);
		expect(horizon.data).toMatchObject({
			lowest: { date: '2026-12-06', balance: 90000, daysFromAsOf: 2 },
			status: 'safe'
		});
		expect(horizon.data.warnings).toContain('lowest_at_horizon');
	} finally {
		await horizonFixture.close();
	}
});

test('runway uses planned essentials without history and respects cash versus card basis', async () => {
	const plannedFixture = await setup();
	try {
		const accountId = await openChecking(plannedFixture);
		await post(plannedFixture, accountId, 'income', 900000, '2026-12-01', 'Aporte', 'outros');
		await plannedFixture.json([
			'recurring', 'add', '--type', 'expense', '--name', 'Moradia', '--amount', '300000',
			'--day', '10', '--start', '2026-12-01', '--account', accountId, '--category', 'moradia'
		]);
		await plannedFixture.json([
			'forecast', 'add', '--type', 'expense', '--frequency', 'monthly', '--name', 'Mercado',
			'--amount', '50000', '--date', '2026-12-15', '--category', 'mercado', '--account', accountId
		]);
		const planned = await plannedFixture.json<Envelope<RunwayData>>([
			'runway', 'show', '--date', '2026-12-05', '--days', '1', '--items'
		]);
		expect(planned.data).toMatchObject({
			available: 900000,
			status: 'safe',
			fixedMonthly: 350000,
			dailyFixed: 11667,
			cashDays: 77,
			runwayDays: null,
			warnings: ['no_history'],
			belowMargin: [],
			fixedCostCycles: []
		});
		expect(planned.data.fixedCostCycles).toEqual([]);
	} finally {
		await plannedFixture.close();
	}

	const emptyFixture = await setup();
	try {
		const accountId = await openChecking(emptyFixture);
		await post(emptyFixture, accountId, 'income', 900000, '2026-12-01', 'Aporte', 'outros');
		const empty = await emptyFixture.json<Envelope<RunwayData>>([
			'runway', 'show', '--date', '2026-12-05', '--days', '1'
		]);
		expect(empty.data).toMatchObject({
			fixedMonthly: 0,
			dailyFixed: 0,
			cashDays: null,
			warnings: ['no_history', 'no_fixed_costs']
		});
	} finally {
		await emptyFixture.close();
	}

	const cardFixture = await setup();
	try {
		const accountId = await openChecking(cardFixture);
		await cardFixture.json(['post', '--type', 'income', '--amount', '100000', '--date', '2026-09-01', '--description', 'Aporte', '--account', accountId, '--category', 'outros']);
		for (const month of ['2026-09', '2026-10', '2026-11', '2026-12']) {
			await post(cardFixture, accountId, 'income', 100000, `${month}-05`, `Salário ${month}`, 'salario');
		}
		const card = await cardFixture.json<Envelope<{ id: string }>>([
			'card', 'open', '--name', 'Cartão', '--limit', '500000', '--closes', '20', '--due', '25', '--color', '#333333'
		]);
		await cardFixture.json([
			'card', 'purchase', '--card', card.data.id, '--amount', '90000', '--date', '2026-09-15',
			'--description', 'Moradia no cartão', '--category', 'moradia'
		]);
		const withCard = await cardFixture.json<Envelope<RunwayData>>([
			'runway', 'show', '--date', '2026-12-05', '--basis', 'cash+card', '--days', '1', '--items'
		]);
		expect(withCard.data).toMatchObject({
			available: 500000,
			fixedMonthly: 30000,
			dailyFixed: 1000,
			cashDays: 500,
			warnings: []
		});
		expect(withCard.data.fixedCostCycles).toEqual([
			{ start: '2026-09-05', end: '2026-10-04', spent: 90000 },
			{ start: '2026-10-05', end: '2026-11-04', spent: 0 },
			{ start: '2026-11-05', end: '2026-12-04', spent: 0 }
		]);
		const cashOnly = await cardFixture.json<Envelope<RunwayData>>([
			'runway', 'show', '--date', '2026-12-05', '--basis', 'cash', '--days', '1'
		]);
		expect(cashOnly.data).toMatchObject({
			available: 500000,
			fixedMonthly: 0,
			dailyFixed: 0,
			cashDays: null,
			warnings: ['no_fixed_costs']
		});
	} finally {
		await cardFixture.close();
	}
});

test('overview and projection add runway only with their opt-in flags', async () => {
	const fixture = await setup();
	try {
		const accountId = await openChecking(fixture);
		await seedClosedHistory(fixture, accountId, 620000);
		await post(fixture, accountId, 'expense', 350000, '2027-01-10', 'Conta extra', 'outros');

		const today = new SystemClock().today();
		const direct = await fixture.json<Envelope<RunwayData>>(['runway', 'show', '--date', today]);
		expect(direct.data.horizonDays).toBe(180);

		const overviewBefore = await fixture.json<Envelope<Record<string, unknown>>>(['overview', '--month', '2026-12']);
		expect(overviewBefore.data).not.toHaveProperty('runway');
		const overviewWith = await fixture.json<Envelope<{ runway: RunwayData }>>([
			'overview', '--month', '2026-12', '--with-runway'
		]);
		expect(overviewWith.data.runway).toEqual(direct.data);
		const overviewAfter = await fixture.json<Envelope<Record<string, unknown>>>(['overview', '--month', '2026-12']);
		expect(overviewAfter.data).toEqual(overviewBefore.data);
		const overviewText = await fixture.log(['overview', '--month', '2026-12', '--with-runway']);
		expect(overviewText.lines.some((line) => line.startsWith('runway '))).toBe(true);

		const projectionBefore = await fixture.json<Envelope<{ days: unknown[]; dailyLimit: number }>>([
			'projection', 'show', '--days', '3'
		]);
		expect(projectionBefore.data).not.toHaveProperty('runway');
		const projectionWith = await fixture.json<Envelope<{
			days: unknown[];
			dailyLimit: number;
			runway: RunwayData;
		}>>(['projection', 'show', '--days', '3', '--runway']);
		expect(projectionWith.data.days).toEqual(projectionBefore.data.days);
		expect(projectionWith.data.dailyLimit).toBe(projectionBefore.data.dailyLimit);
		expect(projectionWith.data.runway).toEqual(direct.data);
		const projectionAfter = await fixture.json<Envelope<{ days: unknown[]; dailyLimit: number }>>([
			'projection', 'show', '--days', '3'
		]);
		expect(projectionAfter.data).toEqual(projectionBefore.data);
		const projectionText = await fixture.log(['projection', 'show', '--days', '3', '--runway']);
		expect(projectionText.lines.some((line) => line.startsWith('runway '))).toBe(true);

		expect(await fixture.json<Envelope>(['runway', 'wat'])).toMatchObject({
			ok: false, error: { code: 'unknown_command' }
		});
	} finally {
		await fixture.close();
	}
});
