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
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-networth-'));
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

test('networth computes live balances, snapshots, history, exclusions and assets across the whole flow', async () => {
	const fixture = await setup();
	try {
		const checking = await fixture.json<Envelope<{ id: string }>>([
			'account', 'open', '--type', 'checking', '--name', 'Conta corrente', '--balance', '0'
		]);
		const savings = await fixture.json<Envelope<{ id: string }>>([
			'account', 'open', '--type', 'savings', '--name', 'Reserva', '--balance', '0'
		]);
		await fixture.json<Envelope>([
			'post', '--type', 'income', '--amount', '350000', '--date', '2026-10-01',
			'--description', 'Saldo conta', '--account', checking.data.id, '--category', 'outros'
		]);
		await fixture.json<Envelope>([
			'post', '--type', 'income', '--amount', '900000', '--date', '2026-10-01',
			'--description', 'Saldo reserva', '--account', savings.data.id, '--category', 'outros'
		]);
		const card = await fixture.json<Envelope<{ id: string }>>([
			'card', 'open', '--name', 'Cartão', '--limit', '500000', '--closes', '20', '--due', '25', '--color', '#333333'
		]);
		await fixture.json<Envelope>([
			'card', 'purchase', '--card', card.data.id, '--amount', '150000', '--date', '2026-10-10',
			'--description', 'Compra', '--category', 'lazer'
		]);
		const debt = await fixture.json<Envelope<{ id: string }>>([
			'debt', 'plan', 'add', '--name', 'Dívida', '--balance', '400000', '--monthly-rate-bps', '0', '--minimum', '10000'
		]);
		const car = await fixture.json<Envelope<{ id: string; name: string; kind: string; value: number; active: boolean; acquiredOn: string | null; note: string | null }>>([
			'networth', 'asset', 'add', '--name', 'Carro', '--kind', 'vehicle', '--value', '2600000',
			'--acquired-on', '2020-05-01', '--note', 'Valor informado'
		]);
		expect(car.data).toMatchObject({
			name: 'Carro', kind: 'vehicle', value: 2600000, active: true, acquiredOn: '2020-05-01', note: 'Valor informado'
		});
		const investment = await fixture.json<Envelope<{ id: string }>>([
			'networth', 'asset', 'add', '--name', 'Investimento fora', '--kind', 'investment', '--value', '500000'
		]);

		const october = await fixture.json<Envelope<Record<string, unknown>>>(['networth', 'snapshot', '--month', '2026-10', '--date', '2026-10-31']);
		expect(october.data).toMatchObject({
			month: '2026-10',
			asOf: '2026-10-31',
			assets: { ledger: 1250000, manual: 3100000, total: 4350000 },
			liabilities: { cards: 150000, debts: 400000, total: 550000 },
			net: 3800000,
			change: { amount: null, bps: null, previousMonth: null },
			history: [{ month: '2026-10', net: 3800000 }],
			snapshot: { month: '2026-10', forced: false }
		});
		expect(october.data.warnings).toEqual(['no_previous_snapshot']);

		await fixture.json<Envelope>([
			'networth', 'asset', 'update', '--id', car.data.id, '--value', '2800000'
		]);
		const november = await fixture.json<Envelope<Record<string, unknown>>>(['networth', 'snapshot', '--month', '2026-11', '--date', '2026-11-30']);
		expect(november.data).toMatchObject({
			month: '2026-11',
			net: 4000000,
			change: { amount: 200000, bps: 526, previousMonth: '2026-10' },
			history: [{ month: '2026-10', net: 3800000 }, { month: '2026-11', net: 4000000 }]
		});
		expect(november.data.warnings).toEqual([]);

		await fixture.json<Envelope>([
			'networth', 'asset', 'update', '--id', car.data.id, '--value', '3000000'
		]);
		const live = await fixture.json<Envelope<{
			assets: Record<string, number>;
			liabilities: Record<string, number>;
			net: number;
			change: Record<string, unknown>;
			history: Array<Record<string, unknown>>;
			warnings: string[];
			composition: Array<Record<string, unknown>>;
		}>>(['networth', 'show', '--date', '2026-12-05', '--items']);
		expect(live.data).toMatchObject({
			asOf: '2026-12-05',
			month: '2026-12',
			currency: 'BRL',
			assets: { ledger: 1250000, manual: 3500000, total: 4750000 },
			liabilities: { cards: 150000, debts: 400000, total: 550000 },
			net: 4200000,
			change: { amount: 200000, bps: 500, previousMonth: '2026-11' },
			history: [{ month: '2026-11', net: 4000000 }],
			warnings: []
		});
		expect(live.data.composition).toEqual(expect.arrayContaining([
			{ source: 'account', name: 'Conta corrente', amount: 350000 },
			{ source: 'account', name: 'Reserva', amount: 900000 },
			{ source: 'asset', id: car.data.id, name: 'Carro', kind: 'vehicle', amount: 3000000 },
			{ source: 'asset', id: investment.data.id, name: 'Investimento fora', kind: 'investment', amount: 500000 },
			{ source: 'card', id: card.data.id, name: 'Cartão', amount: -150000 },
			{ source: 'debt', id: debt.data.id, name: 'Dívida', amount: -400000 }
		]));

		const beforeRead = await readFile(fixture.file);
		await fixture.json<Envelope>(['networth', 'show', '--date', '2026-12-05']);
		await fixture.json<Envelope>(['networth', 'asset', 'list']);
		expect((await readFile(fixture.file)).equals(beforeRead)).toBe(true);

		const noCards = await fixture.json<Envelope<{ assets: Record<string, number>; liabilities: Record<string, number>; net: number; change: Record<string, unknown> }>>([
			'networth', 'show', '--date', '2026-12-05', '--exclude-cards', card.data.id
		]);
		expect(noCards.data).toMatchObject({
			assets: { ledger: 1250000, manual: 3500000, total: 4750000 },
			liabilities: { cards: 0, debts: 400000, total: 400000 },
			net: 4350000,
			change: { amount: 350000, bps: 875, previousMonth: '2026-11' }
		});
		const noDebts = await fixture.json<Envelope<{ liabilities: Record<string, number>; net: number }>>([
			'networth', 'show', '--date', '2026-12-05', '--exclude-debts'
		]);
		expect(noDebts.data).toMatchObject({
			liabilities: { cards: 150000, debts: 0, total: 150000 },
			net: 4600000
		});
		const noBoth = await fixture.json<Envelope<{ liabilities: Record<string, number>; net: number }>>([
			'networth', 'show', '--date', '2026-12-05', '--exclude-cards', card.data.id, '--exclude-debts'
		]);
		expect(noBoth.data).toMatchObject({ liabilities: { cards: 0, debts: 0, total: 0 }, net: 4750000 });
		const unknownCard = await fixture.json<Envelope>(['networth', 'show', '--date', '2026-12-05', '--exclude-cards', 'missing']);
		expect(unknownCard).toMatchObject({ ok: false, error: { code: 'not_found' } });

		const noPrevious = await fixture.json<Envelope<{ change: Record<string, unknown>; warnings: string[] }>>([
			'networth', 'show', '--date', '2026-09-30'
		]);
		expect(noPrevious.data.change).toEqual({ amount: null, bps: null, previousMonth: null });
		expect(noPrevious.data.warnings).toEqual(expect.arrayContaining(['no_previous_snapshot']));

		const december = await fixture.json<Envelope<Record<string, unknown>>>(['networth', 'snapshot', '--month', '2026-12', '--date', '2026-12-05', '--idempotency-key', 'snapshot-dec']);
		const decemberCreatedAt = (december.data.snapshot as { createdAt: string }).createdAt;
		expect(december.data).toMatchObject({
			month: '2026-12',
			asOf: '2026-12-05',
			assets: { ledger: 1250000, manual: 3500000, total: 4750000 },
			liabilities: { cards: 150000, debts: 400000, total: 550000 },
			net: 4200000,
			change: { amount: 200000, bps: 500, previousMonth: '2026-11' },
			snapshot: { month: '2026-12', forced: false }
		});
		expect(december.data.warnings).toEqual(expect.arrayContaining(['month_open']));
		const decemberText = await fixture.log(['networth', 'show', '--month', '2026-12', '--history', '3', '--items']);
		expect(decemberText.lines).toContain('month 2026-12');
		expect(decemberText.lines).toContain('net 4200000');
		expect(decemberText.lines).toContain('change 200000 500 2026-11');
		expect(decemberText.lines.some((line) => line.startsWith('composition card '))).toBe(true);
		const readDecember = await fixture.json<Envelope<{ net: number; history: Array<Record<string, unknown>>; composition: unknown[] }>>([
			'networth', 'show', '--month', '2026-12', '--history', '3', '--items'
		]);
		expect(readDecember.data.net).toBe(4200000);
		expect(readDecember.data.history).toEqual([
			{ month: '2026-10', net: 3800000 },
			{ month: '2026-11', net: 4000000 },
			{ month: '2026-12', net: 4200000 }
		]);
		expect(readDecember.data.composition).toHaveLength(6);

		await fixture.json<Envelope>([
			'post', '--type', 'expense', '--amount', '100000', '--date', '2026-12-06',
			'--description', 'Extra', '--account', checking.data.id, '--category', 'lazer'
		]);
		const existing = await fixture.json<Envelope<Record<string, unknown>>>(['networth', 'snapshot', '--month', '2026-12', '--date', '2026-12-06']);
		expect(existing.data).toMatchObject({
			net: 4200000,
			snapshot: { month: '2026-12', createdAt: decemberCreatedAt, forced: false }
		});
		expect(existing.data.warnings).toContain('snapshot_exists');
		const forced = await fixture.json<Envelope<Record<string, unknown>>>(['networth', 'snapshot', '--month', '2026-12', '--date', '2026-12-06', '--force']);
		expect(forced.data).toMatchObject({
			net: 4100000,
			change: { amount: 100000, bps: 250, previousMonth: '2026-11' },
			snapshot: { month: '2026-12', forced: true }
		});
		expect(forced.data.warnings).toContain('month_open');
		expect(forced.data.warnings).not.toContain('snapshot_exists');

		const replay = await fixture.json<Envelope<{ net: number; snapshot: Record<string, unknown> }>>(['networth', 'snapshot', '--month', '2026-12', '--date', '2026-12-05', '--idempotency-key', 'snapshot-dec']);
		expect(replay.data.net).toBe(4200000);
		expect(replay.data.snapshot).toMatchObject({ month: '2026-12', forced: false });

		await fixture.json<Envelope>([
			'post', '--type', 'expense', '--amount', '50000', '--date', '2026-12-07',
			'--description', 'Outra', '--account', checking.data.id, '--category', 'lazer'
		]);
		const stored = await fixture.json<Envelope<{ net: number; assets: Record<string, number> }>>(['networth', 'show', '--month', '2026-12']);
		expect(stored.data).toMatchObject({ net: 4100000, assets: { ledger: 1150000, manual: 3500000, total: 4650000 } });
		const missing = await fixture.json<Envelope>(['networth', 'show', '--month', '2026-09']);
		expect(missing).toMatchObject({ ok: false, error: { code: 'not_found' } });
		expect(missing.error?.message).toContain('networth snapshot');
		const future = await fixture.json<Envelope>(['networth', 'snapshot', '--month', '2027-01']);
		expect(future).toMatchObject({ ok: false, error: { code: 'invalid_value' } });
		const futureWithOtherDate = await fixture.json<Envelope>([
			'networth', 'snapshot', '--month', '2027-01', '--date', '2026-12-28'
		]);
		expect(futureWithOtherDate).toMatchObject({
			ok: false,
			error: { code: 'invalid_value', message: 'invalid month: 2027-01' }
		});

		const overviewBefore = await fixture.json<Envelope<Record<string, unknown>>>(['overview', '--month', '2026-12']);
		expect(overviewBefore.data).not.toHaveProperty('networth');
		const overviewWith = await fixture.json<Envelope<{ networth: Record<string, unknown> }>>(['overview', '--month', '2026-12', '--with-networth']);
		expect(overviewWith.data.networth).toMatchObject({
			month: '2026-12',
			net: 4100000,
			assets: { ledger: 1150000, manual: 3500000, total: 4650000 },
			liabilities: { cards: 150000, debts: 400000, total: 550000 },
			change: { amount: 100000, bps: 250, previousMonth: '2026-11' }
		});
		expect((overviewWith.data.networth.warnings as string[]).includes('no_snapshot')).toBe(false);
		const overviewLive = await fixture.json<Envelope<{ networth: { net: number; warnings: string[] } }>>(['overview', '--month', '2026-09', '--with-networth']);
		expect(overviewLive.data.networth.net).toBe(4050000);
		expect(overviewLive.data.networth.warnings).toContain('no_snapshot');
		const overviewWithoutAgain = await fixture.json<Envelope<Record<string, unknown>>>(['overview', '--month', '2026-12']);
		expect(overviewWithoutAgain.data).toEqual(overviewBefore.data);
		const overviewText = await fixture.log(['overview', '--month', '2026-12', '--with-networth']);
		expect(overviewText.lines.some((line) => line.startsWith('networth 4100000 '))).toBe(true);

		const invalidKind = await fixture.json<Envelope>(['networth', 'asset', 'add', '--name', 'X', '--kind', 'crypto', '--value', '100']);
		expect(invalidKind).toMatchObject({ ok: false, error: { code: 'invalid_value' } });
		const invalidValue = await fixture.json<Envelope>(['networth', 'asset', 'add', '--name', 'X', '--kind', 'cash', '--value', '-1']);
		expect(invalidValue).toMatchObject({ ok: false, error: { code: 'invalid_value' } });
		const added = await fixture.json<Envelope<{ id: string }>>([
			'networth', 'asset', 'add', '--name', 'Bicicleta', '--kind', 'vehicle', '--value', '100000', '--idempotency-key', 'bike-key'
		]);
		const addedReplay = await fixture.json<Envelope<{ id: string }>>([
			'networth', 'asset', 'add', '--name', 'Bicicleta', '--kind', 'vehicle', '--value', '100000', '--idempotency-key', 'bike-key'
		]);
		expect(addedReplay.data.id).toBe(added.data.id);
		const listed = await fixture.json<Envelope<{ assets: Array<{ id: string; active: boolean }> }>>(['networth', 'asset', 'list']);
		expect(listed.data.assets.filter((asset) => asset.id === added.data.id)).toHaveLength(1);
		const updated = await fixture.json<Envelope<{ id: string; name: string; kind: string; value: number; active: boolean }>>([
			'networth', 'asset', 'update', '--id', added.data.id, '--name', 'Bike', '--kind', 'other', '--value', '120000', '--active', 'false'
		]);
		expect(updated.data).toMatchObject({ id: added.data.id, name: 'Bike', kind: 'other', value: 120000, active: false });
		const hidden = await fixture.json<Envelope<{ assets: Array<{ id: string }> }>>(['networth', 'asset', 'list']);
		expect(hidden.data.assets.some((asset) => asset.id === added.data.id)).toBe(false);
		const all = await fixture.json<Envelope<{ assets: Array<{ id: string; active: boolean }> }>>(['networth', 'asset', 'list', '--all']);
		expect(all.data.assets.find((asset) => asset.id === added.data.id)).toMatchObject({ active: false });
		const removed = await fixture.json<Envelope<{ id: string; active: boolean }>>([
			'networth', 'asset', 'remove', '--id', added.data.id, '--idempotency-key', 'bike-remove'
		]);
		expect(removed.data).toMatchObject({ id: added.data.id, active: false });
		const stillThere = await fixture.json<Envelope<{ assets: Array<{ id: string; active: boolean }> }>>(['networth', 'asset', 'list', '--all']);
		expect(stillThere.data.assets.find((asset) => asset.id === added.data.id)).toMatchObject({ active: false });
		const noChanges = await fixture.json<Envelope>(['networth', 'asset', 'update', '--id', added.data.id]);
		expect(noChanges).toMatchObject({ ok: false, error: { code: 'invalid_value' } });
		const unknownAsset = await fixture.json<Envelope>(['networth', 'asset', 'remove', '--id', 'missing']);
		expect(unknownAsset).toMatchObject({ ok: false, error: { code: 'not_found' } });
	} finally {
		await fixture.close();
	}
});

test('networth keeps negative net and warns about a manual asset with the same name as an account', async () => {
	const fixture = await setup();
	try {
		const account = await fixture.json<Envelope<{ id: string }>>([
			'account', 'open', '--type', 'checking', '--name', 'Carteira', '--balance', '0'
		]);
		await fixture.json<Envelope>([
			'post', '--type', 'expense', '--amount', '50000', '--date', '2026-12-01',
			'--description', 'Gasto', '--account', account.data.id, '--category', 'lazer'
		]);
		await fixture.json<Envelope>([
			'networth', 'asset', 'add', '--name', 'carteira', '--kind', 'cash', '--value', '0'
		]);
		const result = await fixture.json<Envelope<{
			net: number;
			assets: Record<string, number>;
			liabilities: Record<string, number>;
			change: Record<string, unknown>;
			warnings: string[];
		}>>(['networth', 'show', '--date', '2026-12-05']);
		expect(result.data).toMatchObject({
			net: -50000,
			assets: { ledger: -50000, manual: 0, total: -50000 },
			liabilities: { cards: 0, debts: 0, total: 0 },
			change: { amount: null, bps: null, previousMonth: null }
		});
		expect(result.data.warnings).toEqual(expect.arrayContaining(['no_previous_snapshot', 'possible_double_count']));
		const invalidHistory = await fixture.json<Envelope>(['networth', 'show', '--history', '0']);
		expect(invalidHistory).toMatchObject({ ok: false, error: { code: 'invalid_value' } });
	} finally {
		await fixture.close();
	}
});
