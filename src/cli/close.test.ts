import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from './run';

interface Fixture {
	file: string;
	log(args: string[]): Promise<{ code: number; lines: string[] }>;
	json<T>(args: string[]): Promise<T>;
	close(): Promise<void>;
}

async function setup(): Promise<Fixture> {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-close-'));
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

interface Envelope<T = Record<string, unknown>> {
	ok: boolean;
	version?: string;
	data: T;
	error?: { code: string; message: string };
}

test('close runs the RFC example, snapshots the month, lists, reopens and integrates with overview', async () => {
	const fixture = await setup();
	try {
		const checking = await fixture.json<Envelope<{ id: string }>>([
			'account', 'open', '--type', 'checking', '--name', 'Conta corrente', '--balance', '0'
		]);
		for (const [category, amount] of [['mercado', '60000'], ['alimentacao', '30000'], ['transporte', '20000']] as const) {
			await fixture.json(['budget', 'set', '--category', category, '--amount', amount]);
		}
		for (const [category, amount, date, description] of [
			['mercado', '42000', '2026-12-05', 'Mercado'],
			['alimentacao', '33000', '2026-12-06', 'Almoço'],
			['transporte', '18000', '2026-12-07', 'Ônibus']
		] as const) {
			await fixture.json([
				'post', '--type', 'expense', '--amount', amount, '--date', date,
				'--description', description, '--account', checking.data.id, '--category', category
			]);
		}
		const card = await fixture.json<Envelope<{ id: string }>>([
			'card', 'open', '--name', 'Cartão', '--limit', '500000', '--closes', '20', '--due', '25', '--color', '#333333'
		]);
		await fixture.json([
			'card', 'purchase', '--card', card.data.id, '--amount', '25000', '--date', '2026-12-10',
			'--description', 'Cinema', '--category', 'lazer'
		]);
		await fixture.json([
			'recurring', 'add', '--type', 'income', '--name', 'Salário', '--amount', '500000',
			'--day', '5', '--start', '2026-01-05', '--account', checking.data.id, '--category', 'salario'
		]);

		const initial = await fixture.json<Envelope<{
			month: string;
			basis: string;
			cycle: { start: string; end: string };
			status: string;
			closedAt: string;
			planned: number;
			actual: number;
			variance: number;
			varianceBps: number;
			categories: Array<Record<string, unknown>>;
			subtotals: Record<string, Record<string, number>>;
			note: string | null;
			openCommitments: number;
			warnings: string[];
			transactions: Array<Record<string, unknown>>;
			commitments: Array<Record<string, unknown>>;
		}>>(['close', 'run', '--month', '2026-12', '--date', '2027-01-02', '--items', '--idempotency-key', 'close-dec']);
		expect(initial.data).toMatchObject({
			month: '2026-12',
			basis: 'cash',
			cycle: { start: '2026-12-01', end: '2026-12-31' },
			status: 'closed',
			planned: 110000,
			actual: 93000,
			variance: 17000,
			varianceBps: 1545,
			subtotals: {
				cash: { planned: 110000, actual: 93000 },
				card: { planned: 0, actual: 25000 },
				total: { planned: 110000, actual: 118000 }
			},
			note: null,
			openCommitments: 0,
			warnings: []
		});
		expect(initial.data.categories).toHaveLength(3);
		expect(initial.data.categories).toEqual(expect.arrayContaining([
			{ category: 'mercado', planned: 60000, actual: 42000, variance: 18000, varianceBps: 3000, status: 'under', plannedSource: 'budget' },
			{ category: 'alimentacao', planned: 30000, actual: 33000, variance: -3000, varianceBps: -1000, status: 'over', plannedSource: 'budget' },
			{ category: 'transporte', planned: 20000, actual: 18000, variance: 2000, varianceBps: 1000, status: 'under', plannedSource: 'budget' }
		]));
		expect(initial.data.categories.some((row) => row.category === 'lazer')).toBe(false);
		expect(initial.data.transactions).toHaveLength(3);
		expect(initial.data.commitments).toEqual([]);
		expect(typeof initial.data.closedAt).toBe('string');

		const storedWithItems = await fixture.json<Envelope<Record<string, unknown>>>(['close', 'show', '--month', '2026-12', '--items']);
		expect(storedWithItems.data).toEqual(initial.data);
		const showText = await fixture.log(['close', 'show', '--month', '2026-12', '--items']);
		expect(showText.lines).toContain('month 2026-12');
		expect(showText.lines).toContain('variance 17000 1545');
		expect(showText.lines.some((line) => line.startsWith('category mercado 60000 42000 18000 3000 under budget'))).toBe(true);
		expect(showText.lines.some((line) => line.startsWith('transaction '))).toBe(true);
		const withoutItems = await fixture.json<Envelope<Record<string, unknown>>>(['close', 'show', '--month', '2026-12']);
		expect(withoutItems.data).not.toHaveProperty('transactions');
		expect(withoutItems.data).not.toHaveProperty('commitments');
		expect(withoutItems.data.actual).toBe(93000);

		await fixture.json([
			'post', '--type', 'expense', '--amount', '5000', '--date', '2026-12-08',
			'--description', 'Feira', '--account', checking.data.id, '--category', 'mercado'
		]);
		const beforeReads = await readFile(fixture.file);
		await fixture.json(['close', 'show', '--month', '2026-12', '--items']);
		await fixture.json(['close', 'list']);
		expect((await readFile(fixture.file)).equals(beforeReads)).toBe(true);

		const replay = await fixture.json<Envelope<Record<string, unknown>>>(['close', 'run', '--month', '2026-12', '--date', '2027-01-02', '--items', '--idempotency-key', 'close-dec']);
		expect(replay.data).toEqual(initial.data);
		const repeated = await fixture.json<Envelope<{ actual: number; closedAt: string; warnings: string[] }>>([
			'close', 'run', '--month', '2026-12', '--date', '2027-01-02'
		]);
		expect(repeated.data).toMatchObject({ actual: 93000, closedAt: initial.data.closedAt });
		expect(repeated.data.warnings).toContain('close_exists');
		expect(repeated.data).not.toHaveProperty('transactions');

		const conflicting = await fixture.json<Envelope>(['close', 'run', '--month', '2026-12', '--basis', 'all']);
		expect(conflicting).toMatchObject({ ok: false, error: { code: 'invalid_value' } });
		expect(conflicting.error?.message).toContain('--force');

		const forced = await fixture.json<Envelope<{
			actual: number;
			planned: number;
			variance: number;
			varianceBps: number;
			categories: Array<Record<string, unknown>>;
			subtotals: Record<string, Record<string, number>>;
			note: string | null;
			warnings: string[];
			transactions: Array<Record<string, unknown>>;
		}>>([
			'close', 'run', '--month', '2026-12', '--basis', 'all', '--date', '2027-01-03',
			'--note', 'fim do ano', '--force', '--items'
		]);
		expect(forced.data).toMatchObject({
			planned: 110000,
			actual: 123000,
			variance: -13000,
			varianceBps: -1182,
			note: 'fim do ano',
			warnings: [],
			subtotals: {
				cash: { planned: 110000, actual: 98000 },
				card: { planned: 0, actual: 25000 },
				total: { planned: 110000, actual: 123000 }
			}
		});
		expect(forced.data.categories).toEqual(expect.arrayContaining([
			{ category: 'mercado', planned: 60000, actual: 47000, variance: 13000, varianceBps: 2167, status: 'under', plannedSource: 'budget' },
			{ category: 'lazer', planned: 0, actual: 25000, variance: -25000, varianceBps: null, status: 'over', plannedSource: 'none' }
		]));
		expect(forced.data.transactions).toHaveLength(5);
		expect(forced.data.transactions.some((item) => item.category === 'lazer' && item.amount === 25000)).toBe(true);
		expect(forced.data.warnings).not.toContain('close_exists');

		await fixture.json([
			'post', '--type', 'expense', '--amount', '1000', '--date', '2026-12-09',
			'--description', 'Café', '--account', checking.data.id, '--category', 'mercado'
		]);
		const frozen = await fixture.json<Envelope<{ actual: number; planned: number }>>(['close', 'show', '--month', '2026-12']);
		expect(frozen.data).toMatchObject({ planned: 110000, actual: 123000 });

		const november = await fixture.json<Envelope<{ month: string; planned: number; actual: number; variance: number }>>([
			'close', 'run', '--month', '2026-11', '--date', '2026-12-05'
		]);
		expect(november.data).toMatchObject({ month: '2026-11', planned: 110000, actual: 0, variance: 110000 });

		const listed = await fixture.json<Envelope<{ closes: Array<Record<string, unknown>> }>>(['close', 'list']);
		expect(listed.data.closes.map((row) => row.month)).toEqual(['2026-12', '2026-11']);
		expect(listed.data.closes[0]).toMatchObject({
			month: '2026-12', basis: 'all', planned: 110000, actual: 123000, variance: -13000, closedAt: expect.any(String)
		});
		expect(listed.data.closes[1]).toMatchObject({
			month: '2026-11', basis: 'cash', planned: 110000, actual: 0, variance: 110000
		});
		const limited = await fixture.json<Envelope<{ closes: Array<Record<string, unknown>> }>>(['close', 'list', '--limit', '1']);
		expect(limited.data.closes).toHaveLength(1);
		expect(limited.data.closes[0]?.month).toBe('2026-12');
		for (const limit of ['0', '121', 'abc']) {
			const invalid = await fixture.json<Envelope>(['close', 'list', '--limit', limit]);
			expect(invalid).toMatchObject({ ok: false, error: { code: 'invalid_value' } });
		}

		const overviewBefore = await fixture.json<Envelope<Record<string, unknown>>>(['overview', '--month', '2026-11']);
		expect(overviewBefore.data).not.toHaveProperty('close');
		const overviewWith = await fixture.json<Envelope<{ close: Record<string, unknown>; warnings: string[] }>>([
			'overview', '--month', '2026-11', '--with-close'
		]);
		expect(overviewWith.data.close).toMatchObject({
			month: '2026-11', basis: 'cash', status: 'closed', planned: 110000, actual: 0, variance: 110000, varianceBps: 10000
		});
		expect(overviewWith.data.warnings).toEqual([]);
		const overviewText = await fixture.log(['overview', '--month', '2026-11', '--with-close']);
		expect(overviewText.lines).toContain('close 2026-11 cash 110000 0 110000 10000 closed');
		const overviewMissing = await fixture.json<Envelope<{ close: unknown; warnings: string[] }>>([
			'overview', '--month', '2026-08', '--with-close'
		]);
		expect(overviewMissing.data.close).toBeNull();
		expect(overviewMissing.data.warnings).toContain('no_close');
		const overviewMissingText = await fixture.log(['overview', '--month', '2026-08', '--with-close']);
		expect(overviewMissingText.lines).toContain('close none');
		expect(overviewMissingText.lines).toContain('warning no_close');
		const overviewWithoutAgain = await fixture.json<Envelope<Record<string, unknown>>>(['overview', '--month', '2026-11']);
		expect(overviewWithoutAgain.data).toEqual(overviewBefore.data);

		const missing = await fixture.json<Envelope>(['close', 'show', '--month', '2026-09']);
		expect(missing).toMatchObject({ ok: false, error: { code: 'not_found' } });
		expect(missing.error?.message).toContain('close');

		const transactionsBeforeReopen = await fixture.json<Envelope>(['list']);
		const reopened = await fixture.json<Envelope<{ month: string; reopened: boolean }>>([
			'close', 'reopen', '--month', '2026-12', '--idempotency-key', 'reopen-dec'
		]);
		expect(reopened.data).toEqual({ month: '2026-12', reopened: true });
		const reopenReplay = await fixture.json<Envelope<{ month: string; reopened: boolean }>>([
			'close', 'reopen', '--month', '2026-12', '--idempotency-key', 'reopen-dec'
		]);
		expect(reopenReplay.data).toEqual(reopened.data);
		const gone = await fixture.json<Envelope>(['close', 'show', '--month', '2026-12']);
		expect(gone).toMatchObject({ ok: false, error: { code: 'not_found' } });
		const reopenMissing = await fixture.json<Envelope>(['close', 'reopen', '--month', '2026-12']);
		expect(reopenMissing).toMatchObject({ ok: false, error: { code: 'not_found' } });
		const transactionsAfterReopen = await fixture.json<Envelope>(['list']);
		expect(transactionsAfterReopen.data).toEqual(transactionsBeforeReopen.data);

		const provisional = await fixture.json<Envelope<{ status: string; warnings: string[]; note: string | null; cycle: Record<string, string> }>>([
			'close', 'run', '--month', '2026-10', '--date', '2026-10-15', '--note', 'meio do mês'
		]);
		expect(provisional.data).toMatchObject({
			status: 'provisional',
			warnings: ['month_open'],
			note: 'meio do mês',
			cycle: { start: '2026-10-01', end: '2026-10-31' }
		});
		const salary = await fixture.json<Envelope<{ cycle: Record<string, string>; status: string; warnings: string[] }>>([
			'close', 'run', '--month', '2026-09', '--cycle', 'salary', '--date', '2026-10-10'
		]);
		expect(salary.data).toMatchObject({
			cycle: { start: '2026-09-05', end: '2026-10-04' },
			status: 'closed',
			warnings: []
		});

		const future = await fixture.json<Envelope>(['close', 'run', '--month', '2099-01']);
		expect(future).toMatchObject({ ok: false, error: { code: 'invalid_value' } });
		const invalidCycle = await fixture.json<Envelope>(['close', 'run', '--month', '2026-08', '--cycle', 'week']);
		expect(invalidCycle).toMatchObject({ ok: false, error: { code: 'invalid_value' } });
		const invalidBasis = await fixture.json<Envelope>(['close', 'run', '--month', '2026-08', '--basis', 'mixed']);
		expect(invalidBasis).toMatchObject({ ok: false, error: { code: 'invalid_value' } });
		const unknownCommand = await fixture.json<Envelope>(['close', 'wat']);
		expect(unknownCommand).toMatchObject({ ok: false, error: { code: 'unknown_command' } });
	} finally {
		await fixture.close();
	}
});

test('close plans unpaid recurrings and forecasts from the SDK and returns items', async () => {
	const fixture = await setup();
	try {
		const account = await fixture.json<Envelope<{ id: string }>>([
			'account', 'open', '--type', 'checking', '--name', 'Conta', '--balance', '0'
		]);
		const recurring = await fixture.json<Envelope<{ id: string }>>([
			'recurring', 'add', '--type', 'expense', '--name', 'Academia', '--amount', '9000',
			'--day', '10', '--start', '2026-12-10', '--account', account.data.id, '--category', 'lazer'
		]);
		const forecast = await fixture.json<Envelope<{ id: string }>>([
			'forecast', 'add', '--type', 'expense', '--frequency', 'monthly', '--name', 'Luz',
			'--amount', '5000', '--date', '2026-12-12', '--category', 'contas', '--account', account.data.id
		]);
		const closed = await fixture.json<Envelope<{
			planned: number;
			actual: number;
			variance: number;
			varianceBps: number;
			openCommitments: number;
			warnings: string[];
			categories: Array<Record<string, unknown>>;
		}>>(['close', 'run', '--month', '2026-12', '--date', '2027-01-02']);
		expect(closed.data).toMatchObject({
			planned: 14000,
			actual: 0,
			variance: 14000,
			varianceBps: 10000,
			openCommitments: 14000,
			warnings: ['open_commitments']
		});
		expect(closed.data).not.toHaveProperty('transactions');
		expect(closed.data).not.toHaveProperty('commitments');
		expect(closed.data.categories).toEqual(expect.arrayContaining([
			{ category: 'lazer', planned: 9000, actual: 0, variance: 9000, varianceBps: 10000, status: 'under', plannedSource: 'recurring' },
			{ category: 'contas', planned: 5000, actual: 0, variance: 5000, varianceBps: 10000, status: 'under', plannedSource: 'forecast' }
		]));
		const stored = await fixture.json<Envelope<{
			transactions: Array<Record<string, unknown>>;
			commitments: Array<Record<string, unknown>>;
			warnings: string[];
		}>>(['close', 'show', '--month', '2026-12', '--items']);
		expect(stored.data.transactions).toEqual([]);
		expect(stored.data.commitments).toEqual([
			{ id: recurring.data.id, date: '2026-12-10', amount: 9000, name: 'Academia', source: 'recurring', category: 'lazer' },
			{ id: forecast.data.id, date: '2026-12-12', amount: 5000, name: 'Luz', source: 'forecast', category: 'contas' }
		]);
		expect(stored.data.warnings).toEqual(['open_commitments']);
		const hidden = await fixture.json<Envelope<Record<string, unknown>>>(['close', 'show', '--month', '2026-12']);
		expect(hidden.data).not.toHaveProperty('transactions');
		expect(hidden.data).not.toHaveProperty('commitments');
	} finally {
		await fixture.close();
	}
});
