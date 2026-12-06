import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SystemClock } from '../system-clock';
import { run } from './run';

test('budget set, list and remove keep the ceiling per category', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-budget-store-'));
	const file = join(dir, 'ledger.sqlite');
	const lines: string[] = [];
	const log = console.log;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	try {
		const now = new SystemClock().now();
		lines.length = 0;
		expect(
			await run([
				'--file',
				file,
				'budget',
				'set',
				'--category',
				'mercado',
				'--amount',
				'60000',
				'--json'
			])
		).toBe(0);
		const created = JSON.parse(lines[0] ?? '') as {
			ok: boolean;
			data: { category: string; amount: number; updatedAt: string };
		};
		expect(created.ok).toBe(true);
		expect(created.data.category).toBe('mercado');
		expect(created.data.amount).toBe(60000);
		expect(created.data.updatedAt >= now).toBe(true);

		lines.length = 0;
		expect(
			await run([
				'--file',
				file,
				'budget',
				'set',
				'--category',
				'transporte',
				'--amount',
				'20000',
				'--json'
			])
		).toBe(0);

		const before = await readFile(file);
		lines.length = 0;
		expect(await run(['--file', file, 'budget', 'list', '--json'])).toBe(0);
		expect(JSON.parse(lines[0] ?? '')).toEqual({
			ok: true,
			data: {
				budgets: [
					{ category: 'mercado', amount: 60000, updatedAt: created.data.updatedAt },
					{
						category: 'transporte',
						amount: 20000,
						updatedAt: expect.any(String) as unknown as string
					}
				]
			}
		});
		expect((await readFile(file)).equals(before)).toBe(true);

		lines.length = 0;
		expect(await run(['--file', file, 'budget', 'list'])).toBe(0);
		expect(lines).toEqual([
			'category mercado',
			'amount 60000',
			`updatedAt ${created.data.updatedAt}`,
			'',
			'category transporte',
			'amount 20000',
			expect.stringMatching(/^updatedAt \d{4}-\d{2}-\d{2}T/) as unknown as string
		]);

		lines.length = 0;
		expect(
			await run([
				'--file',
				file,
				'budget',
				'set',
				'--category',
				'mercado',
				'--amount',
				'70000',
				'--idempotency-key',
				'k1',
				'--json'
			])
		).toBe(0);
		const firstRun = lines[0] ?? '';
		lines.length = 0;
		expect(
			await run([
				'--file',
				file,
				'budget',
				'set',
				'--category',
				'mercado',
				'--amount',
				'90000',
				'--idempotency-key',
				'k1',
				'--json'
			])
		).toBe(0);
		expect(lines[0]).toBe(firstRun);
		lines.length = 0;
		expect(await run(['--file', file, 'budget', 'list', '--json'])).toBe(0);
		const afterReplay = JSON.parse(lines[0] ?? '') as {
			data: { budgets: Array<{ category: string; amount: number }> };
		};
		expect(afterReplay.data.budgets).toContainEqual(
			expect.objectContaining({ category: 'mercado', amount: 70000 })
		);

		lines.length = 0;
		expect(
			await run([
				'--file',
				file,
				'budget',
				'remove',
				'--category',
				'mercado',
				'--idempotency-key',
				'k2',
				'--json'
			])
		).toBe(1);
		expect(JSON.parse(lines[0] ?? '')).toEqual({
			ok: false,
			error: { code: 'invalid_value', message: 'invalid idempotency command' }
		});

		lines.length = 0;
		expect(await run(['--file', file, 'budget', 'remove', '--category', 'mercado', '--json'])).toBe(0);
		expect(JSON.parse(lines[0] ?? '')).toEqual({ ok: true, data: { category: 'mercado' } });
		lines.length = 0;
		expect(await run(['--file', file, 'budget', 'list', '--json'])).toBe(0);
		const remaining = JSON.parse(lines[0] ?? '') as {
			data: { budgets: Array<{ category: string }> };
		};
		expect(remaining.data.budgets.map((item) => item.category)).toEqual(['transporte']);

		for (const [args, error] of [
			[['--category', 'mercado'], { code: 'missing_flag', message: 'missing --amount' }],
			[
				['--category', 'divida', '--amount', '1000'],
				{ code: 'invalid_value', message: 'invalid category: divida' }
			],
			[
				['--category', 'poupanca', '--amount', '1000'],
				{ code: 'invalid_value', message: 'invalid category: poupanca' }
			],
			[
				['--category', 'transferencia', '--amount', '1000'],
				{ code: 'invalid_value', message: 'invalid category: transferencia' }
			],
			[
				['--category', 'cartao-credito', '--amount', '1000'],
				{ code: 'invalid_value', message: 'invalid category: cartao-credito' }
			],
			[
				['--category', 'inexistente', '--amount', '1000'],
				{ code: 'invalid_value', message: 'invalid category: inexistente' }
			],
			[
				['--category', 'mercado', '--amount', '-1'],
				{ code: 'invalid_value', message: 'invalid amount: -1' }
			],
			[
				['--category', 'mercado', '--amount', '10.5'],
				{ code: 'invalid_value', message: 'invalid amount: 10.5' }
			]
		] as const) {
			lines.length = 0;
			expect(await run(['--file', file, 'budget', 'set', ...args, '--json'])).toBe(1);
			expect(JSON.parse(lines[0] ?? '')).toEqual({ ok: false, error });
		}

		lines.length = 0;
		expect(await run(['--file', file, 'budget', 'set', '--category', 'mercado', '--amount', '0'])).toBe(0);
		expect(lines).toEqual(['mercado']);
		lines.length = 0;
		expect(await run(['--file', file, 'budget', 'list', '--json'])).toBe(0);
		const zero = JSON.parse(lines[0] ?? '') as {
			data: { budgets: Array<{ category: string; amount: number }> };
		};
		expect(zero.data.budgets).toContainEqual(expect.objectContaining({ category: 'mercado', amount: 0 }));

		lines.length = 0;
		expect(await run(['--file', file, 'budget', 'remove', '--category', 'lazer', '--json'])).toBe(1);
		expect(JSON.parse(lines[0] ?? '')).toEqual({
			ok: false,
			error: { code: 'not_found', message: 'unknown budget: lazer' }
		});

		lines.length = 0;
		expect(await run(['--file', file, 'budget', 'unknown', '--json'])).toBe(1);
		expect(JSON.parse(lines[0] ?? '')).toEqual({
			ok: false,
			error: { code: 'unknown_command', message: 'unknown budget command: unknown' }
		});
	} finally {
		console.log = log;
		await rm(dir, { recursive: true, force: true });
	}
});
