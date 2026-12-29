import { expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from './run';

interface Fixture {
	file: string;
	accountId: string;
	cardId: string;
	recurringId: string;
	forecastId: string;
	fundId: string;
	debtId: string;
	assetId: string;
	importFile: string;
	exportFile: string;
	call(args: string[]): Promise<{ code: number; lines: string[] }>;
	close(): Promise<void>;
}

async function setup(): Promise<Fixture> {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-flags-'));
	const file = join(dir, 'ledger.sqlite');
	const importFile = join(dir, 'import.json');
	const exportFile = join(dir, 'export.json');
	const originalLog = console.log;
	const originalError = console.error;
	let lines: string[] = [];
	console.log = (...parts: unknown[]) => lines.push(parts.map(String).join(' '));
	console.error = (...parts: unknown[]) => lines.push(parts.map(String).join(' '));
	const call = async (args: string[]): Promise<{ code: number; lines: string[] }> => {
		lines = [];
		const code = await run(['--file', file, '--json=v1', ...args]);
		return { code, lines };
	};
	const json = async <T,>(args: string[]): Promise<T> => {
		const result = await call(args);
		if (result.code !== 0) {
			throw new Error(`${args.join(' ')} failed: ${result.lines.join('\n')}`);
		}
		const payload = JSON.parse(result.lines.at(-1) ?? '{}') as { ok: boolean; data: T };
		if (!payload.ok) throw new Error(`${args.join(' ')} did not return ok`);
		return payload.data;
	};
	const close = async () => {
		console.log = originalLog;
		console.error = originalError;
		await rm(dir, { recursive: true, force: true });
	};
	try {
		const account = await json<{ id: string }>([
			'account', 'open', '--type', 'checking', '--name', 'Cash', '--balance', '100000'
		]);
		const card = await json<{ id: string }>([
			'card', 'open', '--name', 'Cartao', '--limit', '50000', '--closes', '1',
			'--due', '10', '--color', '#000'
		]);
		const recurring = await json<{ id: string }>([
			'recurring', 'add', '--type', 'expense', '--name', 'Aluguel', '--amount', '1000',
			'--day', '5', '--start', '2026-01-01', '--account', account.id, '--category', 'moradia'
		]);
		const forecast = await json<{ id: string }>([
			'forecast', 'add', '--type', 'expense', '--frequency', 'daily', '--name', 'Onibus',
			'--amount', '500', '--date', '2026-12-01', '--category', 'transporte',
			'--account', account.id, '--weekdays', '0,1,2,3,4,5,6'
		]);
		await json(['budget', 'set', '--category', 'mercado', '--amount', '10000']);
		await json(['budget', 'rollover', 'set', '--category', 'mercado', '--mode', 'surplus']);
		const fund = await json<{ id: string }>([
			'fund', 'add', '--name', 'Viagem', '--amount', '100000', '--due', '2027-06-01',
			'--category', 'lazer'
		]);
		const debt = await json<{ id: string }>([
			'debt', 'plan', 'add', '--name', 'Cartao', '--balance', '100000',
			'--monthly-rate-bps', '100', '--minimum', '1000'
		]);
		const asset = await json<{ id: string }>([
			'networth', 'asset', 'add', '--name', 'Bike', '--kind', 'vehicle', '--value', '50000'
		]);
		await json(['reserve', 'target', 'set', '--months', '6']);
		await writeFile(
			importFile,
			JSON.stringify({
				configuracao: { moeda: 'BRL', divisao: { geral: 70, dividas: 20, reserva: 10 }, margemSeguranca: 10000 },
				contas: [],
				transacoes: [],
				cartoes: [],
				recorrentes: [],
				historicoSimulacoes: [],
				versao: 18
			})
		);
		return {
			file,
			accountId: account.id,
			cardId: card.id,
			recurringId: recurring.id,
			forecastId: forecast.id,
			fundId: fund.id,
			debtId: debt.id,
			assetId: asset.id,
			importFile,
			exportFile,
			call,
			close
		};
	} catch (error) {
		await close();
		throw error;
	}
}

function cases(f: Fixture): Array<{ name: string; args: string[]; outOfContext: string[] }> {
	return [
		{ name: 'overview', args: ['overview', '--month', '2026-12'], outOfContext: ['--items'] },
		{ name: 'balance', args: ['balance'], outOfContext: ['--limit', '1'] },
		{ name: 'list', args: ['list', '--limit', '1'], outOfContext: ['--with-usage'] },
		{ name: 'remove', args: ['remove', 'missing'], outOfContext: ['--month', '2026-12'] },
		{
			name: 'account list',
			args: ['account', 'list'],
			outOfContext: ['--name', 'Outra']
		},
		{
			name: 'account open',
			args: ['account', 'open', '--type', 'checking', '--name', 'Nova', '--balance', '0'],
			outOfContext: ['--date', '2026-12-01']
		},
		{
			name: 'post',
			args: [
				'post', '--type', 'expense', '--amount', '100', '--date', '2026-12-01',
				'--description', 'Teste', '--account', f.accountId, '--category', 'mercado'
			],
			outOfContext: ['--card', f.cardId]
		},
		{ name: 'card list', args: ['card', 'list'], outOfContext: ['--card', f.cardId] },
		{
			name: 'card open',
			args: ['card', 'open', '--name', 'Outro', '--limit', '1000', '--closes', '1', '--due', '10', '--color', '#fff'],
			outOfContext: ['--with-usage']
		},
		{
			name: 'card base',
			args: ['card', 'base', '--card', f.cardId, '--reference', '2026-12', '--amount', '100'],
			outOfContext: ['--category', 'mercado']
		},
		{
			name: 'card purchase',
			args: [
				'card', 'purchase', '--card', f.cardId, '--category', 'mercado', '--date', '2026-12-01',
				'--description', 'Teste', '--amount', '100'
			],
			outOfContext: ['--reference', '2026-12']
		},
		{
			name: 'card installment',
			args: [
				'card', 'installment', '--card', f.cardId, '--count', '2', '--date', '2026-12-01',
				'--category', 'mercado', '--description', 'Teste', '--amount', '1000'
			],
			outOfContext: ['--reference', '2026-12']
		},
		{
			name: 'card invoice',
			args: ['card', 'invoice', '--card', f.cardId, '--reference', '2026-12'],
			outOfContext: ['--amount', '100']
		},
		{
			name: 'card pay',
			args: [
				'card', 'pay', '--card', f.cardId, '--account', f.accountId, '--date', '2026-12-01',
				'--amount', '100', '--reference', '2026-12'
			],
			outOfContext: ['--category', 'mercado']
		},
		{
			name: 'card summary',
			args: ['card', 'summary', '--card', f.cardId],
			outOfContext: ['--reference', '2026-12']
		},
		{ name: 'recurring list', args: ['recurring', 'list'], outOfContext: ['--date', '2026-12-01'] },
		{
			name: 'recurring add',
			args: [
				'recurring', 'add', '--type', 'expense', '--name', 'Nova', '--amount', '100',
				'--day', '5', '--start', '2026-01-01', '--account', f.accountId, '--category', 'moradia'
			],
			outOfContext: ['--month', '2026-12']
		},
		{
			name: 'recurring update',
			args: ['recurring', 'update', '--id', f.recurringId, '--name', 'Novo'],
			outOfContext: ['--flow', 'expense']
		},
		{
			name: 'recurring remove',
			args: ['recurring', 'remove', '--id', f.recurringId],
			outOfContext: ['--month', '2026-12']
		},
		{
			name: 'recurring pay',
			args: ['recurring', 'pay', '--id', f.recurringId, '--month', '2026-12'],
			outOfContext: ['--name', 'Novo']
		},
		{
			name: 'recurring revert',
			args: ['recurring', 'revert', '--id', f.recurringId, '--month', '2026-12'],
			outOfContext: ['--date', '2026-12-01']
		},
		{ name: 'forecast list', args: ['forecast', 'list'], outOfContext: ['--date', '2026-12-01'] },
		{
			name: 'forecast add',
			args: [
				'forecast', 'add', '--type', 'expense', '--frequency', 'daily', '--name', 'Novo',
				'--amount', '100', '--date', '2026-12-01', '--category', 'transporte',
				'--account', f.accountId, '--weekdays', '0'
			],
			outOfContext: ['--with-paid-on']
		},
		{
			name: 'forecast exclude',
			args: ['forecast', 'exclude', '--id', f.forecastId, '--date', '2026-12-01'],
			outOfContext: ['--amount', '100']
		},
		{
			name: 'forecast pay',
			args: ['forecast', 'pay', '--id', f.forecastId, '--date', '2026-12-01'],
			outOfContext: ['--all']
		},
		{
			name: 'forecast edit',
			args: ['forecast', 'edit', '--id', f.forecastId, '--amount', '100', '--all'],
			outOfContext: ['--with-paid-on']
		},
		{
			name: 'projection show',
			args: ['projection', 'show', '--days', '5'],
			outOfContext: ['--compact']
		},
		{
			name: 'division show',
			args: ['division', 'show', '--month', '12', '--year', '2026'],
			outOfContext: ['--items']
		},
		{ name: 'division daily', args: ['division', 'daily'], outOfContext: ['--post'] },
		{ name: 'division weekly', args: ['division', 'weekly'], outOfContext: ['--items'] },
		{
			name: 'division sweep',
			args: ['division', 'sweep'],
			outOfContext: ['--account', f.accountId]
		},
		{
			name: 'debt list',
			args: ['debt', 'list', '--month', '12', '--year', '2026'],
			outOfContext: ['--horizons', '1']
		},
		{
			name: 'debt cost',
			args: ['debt', 'cost', '--month', '12', '--year', '2026', '--horizons', '1'],
			outOfContext: ['--plan']
		},
		{
			name: 'debt plan list',
			args: ['debt', 'plan', 'list'],
			outOfContext: ['--strategy', 'avalanche']
		},
		{
			name: 'debt plan add',
			args: [
				'debt', 'plan', 'add', '--name', 'Outra', '--balance', '1000',
				'--monthly-rate-bps', '100', '--minimum', '100'
			],
			outOfContext: ['--strategy', 'avalanche']
		},
		{
			name: 'debt plan update',
			args: ['debt', 'plan', 'update', '--id', f.debtId, '--balance', '900'],
			outOfContext: ['--recurring', f.recurringId]
		},
		{
			name: 'debt plan remove',
			args: ['debt', 'plan', 'remove', '--id', f.debtId],
			outOfContext: ['--balance', '100']
		},
		{
			name: 'debt plan run',
			args: ['debt', 'plan', 'run', '--strategy', 'avalanche'],
			outOfContext: ['--active', 'false']
		},
		{ name: 'settings show', args: ['settings', 'show'], outOfContext: ['--currency', 'BRL'] },
		{
			name: 'settings set',
			args: ['settings', 'set', '--currency', 'BRL'],
			outOfContext: ['--force']
		},
		{ name: 'category list', args: ['category', 'list'], outOfContext: ['--name', 'x'] },
		{
			name: 'category add',
			args: ['category', 'add', '--name', 'temp-cat', '--label', 'Temp', '--flow', 'expense'],
			outOfContext: ['--to', 'other']
		},
		{
			name: 'category rename',
			args: ['category', 'rename', '--name', 'temp-cat', '--to', 'temp-cat2'],
			outOfContext: ['--flow', 'expense']
		},
		{
			name: 'category remove',
			args: ['category', 'remove', '--name', 'temp-cat'],
			outOfContext: ['--label', 'Temp']
		},
		{
			name: 'budget set',
			args: ['budget', 'set', '--category', 'mercado', '--amount', '10000'],
			outOfContext: ['--from', f.accountId]
		},
		{ name: 'budget list', args: ['budget', 'list'], outOfContext: ['--amount', '100'] },
		{
			name: 'budget show',
			args: ['budget', 'show'],
			outOfContext: ['--category', 'mercado']
		},
		{
			name: 'budget remove',
			args: ['budget', 'remove', '--category', 'mercado'],
			outOfContext: ['--amount', '100']
		},
		{
			name: 'budget rollover set',
			args: ['budget', 'rollover', 'set', '--category', 'mercado', '--mode', 'surplus'],
			outOfContext: ['--from', f.accountId]
		},
		{
			name: 'budget rollover list',
			args: ['budget', 'rollover', 'list'],
			outOfContext: ['--mode', 'surplus']
		},
		{
			name: 'budget rollover remove',
			args: ['budget', 'rollover', 'remove', '--category', 'mercado'],
			outOfContext: ['--mode', 'surplus']
		},
		{
			name: 'budget sweep',
			args: [
				'budget', 'sweep', '--category', 'mercado', '--from', f.accountId,
				'--date', '2026-11-30', '--idempotency-key', 'sweep-flag-test'
			],
			outOfContext: ['--force']
		},
		{ name: 'fund list', args: ['fund', 'list'], outOfContext: ['--items'] },
		{ name: 'fund show', args: ['fund', 'show'], outOfContext: ['--all'] },
		{
			name: 'fund add',
			args: [
				'fund', 'add', '--name', 'Outro', '--amount', '1000', '--due', '2027-06-01',
				'--category', 'lazer'
			],
			outOfContext: ['--active', 'false']
		},
		{
			name: 'fund update',
			args: ['fund', 'update', '--id', f.fundId, '--name', 'Novo'],
			outOfContext: ['--note', 'x']
		},
		{
			name: 'fund accrue',
			args: ['fund', 'accrue', '--id', f.fundId, '--amount', '100', '--date', '2026-12-01'],
			outOfContext: ['--account', f.accountId]
		},
		{
			name: 'fund spend',
			args: [
				'fund', 'spend', '--id', f.fundId, '--amount', '100', '--date', '2026-12-01',
				'--account', f.accountId, '--idempotency-key', 'spend-flag-test'
			],
			outOfContext: ['--note', 'x']
		},
		{
			name: 'fund remove',
			args: ['fund', 'remove', '--id', f.fundId],
			outOfContext: ['--amount', '100']
		},
		{
			name: 'reserve show',
			args: ['reserve', 'show'],
			outOfContext: ['--by', '2027-01-01']
		},
		{
			name: 'reserve target show',
			args: ['reserve', 'target', 'show'],
			outOfContext: ['--months', '6']
		},
		{
			name: 'reserve target set',
			args: ['reserve', 'target', 'set', '--months', '6'],
			outOfContext: ['--date', '2026-12-01']
		},
		{
			name: 'reserve target remove',
			args: ['reserve', 'target', 'remove'],
			outOfContext: ['--months', '6']
		},
		{
			name: 'networth show',
			args: ['networth', 'show'],
			outOfContext: ['--force']
		},
		{
			name: 'networth snapshot',
			args: ['networth', 'snapshot', '--month', '2026-11'],
			outOfContext: ['--history', '2']
		},
		{
			name: 'networth asset add',
			args: ['networth', 'asset', 'add', '--name', 'Outro', '--kind', 'cash', '--value', '100'],
			outOfContext: ['--active', 'false']
		},
		{
			name: 'networth asset list',
			args: ['networth', 'asset', 'list'],
			outOfContext: ['--id', f.assetId]
		},
		{
			name: 'networth asset update',
			args: ['networth', 'asset', 'update', '--id', f.assetId, '--value', '60000'],
			outOfContext: ['--acquired-on', '2026-01-01']
		},
		{
			name: 'networth asset remove',
			args: ['networth', 'asset', 'remove', '--id', f.assetId],
			outOfContext: ['--value', '100']
		},
		{
			name: 'close run',
			args: ['close', 'run', '--month', '2026-11'],
			outOfContext: ['--limit', '2']
		},
		{
			name: 'close show',
			args: ['close', 'show', '--month', '2026-11'],
			outOfContext: ['--force']
		},
		{ name: 'close list', args: ['close', 'list'], outOfContext: ['--month', '2026-11'] },
		{
			name: 'close reopen',
			args: ['close', 'reopen', '--month', '2026-11'],
			outOfContext: ['--force']
		},
		{ name: 'runway show', args: ['runway', 'show'], outOfContext: ['--plan'] },
		{
			name: 'import inspect',
			args: ['import', 'inspect', '--from', f.importFile],
			outOfContext: ['--with-deps']
		},
		{
			name: 'import plan',
			args: ['import', 'plan', '--from', f.importFile, '--entity', 'account'],
			outOfContext: ['--reference', '2026-12']
		},
		{
			name: 'import apply',
			args: ['import', 'apply', '--from', f.importFile, '--entity', 'account'],
			outOfContext: ['--reference', '2026-12']
		},
		{
			name: 'export',
			args: ['export', '--to', f.exportFile],
			outOfContext: ['--month', '2026-12']
		},
		{ name: 'skill list', args: ['skill', 'list'], outOfContext: ['--force'] },
		{
			name: 'skill show',
			args: ['skill', 'show', 'financeiro'],
			outOfContext: ['--force']
		},
		{
			name: 'skill install',
			args: ['skill', 'install', 'financeiro', '--to', join(tmpdir(), 'unused-skills'), '--dry-run'],
			outOfContext: ['--month', '2026-12']
		},
		{ name: 'skill path', args: ['skill', 'path'], outOfContext: ['--force'] },
		{
			name: 'simples',
			args: [
				'simples', '--month', '2026-12', '--revenue-month', '100000',
				'--rbt12', '1200000', '--payroll12', '300000', '--prolabore', '200000'
			],
			outOfContext: ['--days', '1']
		},
		{ name: 'migrate', args: ['migrate'], outOfContext: ['--month', '2026-12'] }
	];
}

test('all commands reject unknown flags with invalid option', async () => {
	const fixture = await setup();
	try {
		for (const item of cases(fixture)) {
			const result = await fixture.call([...item.args, '--foo']);
			expect({
				name: item.name,
				code: result.code,
				payload: JSON.parse(result.lines.at(-1) ?? '{}')
			}).toEqual({
				name: item.name,
				code: 1,
				payload: { ok: false, error: { code: 'invalid_value', message: 'invalid option: --foo' } }
			});
		}
	} finally {
		await fixture.close();
	}
});

test('all commands reject out-of-context flags with invalid option', async () => {
	const fixture = await setup();
	try {
		for (const item of cases(fixture)) {
			const result = await fixture.call([...item.args, ...item.outOfContext]);
			expect({
				name: item.name,
				code: result.code,
				payload: JSON.parse(result.lines.at(-1) ?? '{}')
			}).toEqual({
				name: item.name,
				code: 1,
				payload: {
					ok: false,
					error: {
						code: 'invalid_value',
						message: `invalid option: ${item.outOfContext[0]}`
					}
				}
			});
		}
	} finally {
		await fixture.close();
	}
});
