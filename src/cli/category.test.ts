import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from './run';

interface Fixture {
	file: string;
	accountId: string;
	run(args: string[]): Promise<{ code: number; lines: string[] }>;
	json<T = Record<string, unknown>>(args: string[]): Promise<T>;
	close(): Promise<void>;
}

async function setup(): Promise<Fixture> {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-category-'));
	const file = join(dir, 'ledger.sqlite');
	const log = console.log;
	const error = console.error;
	const runCli = async (args: string[]): Promise<{ code: number; lines: string[] }> => {
		const lines: string[] = [];
		console.log = (...parts: unknown[]) => {
			lines.push(parts.map(String).join(' '));
		};
		console.error = () => {};
		try {
			const code = await run(['--file', file, ...args]);
			return { code, lines };
		} finally {
			console.log = log;
			console.error = error;
		}
	};
	const opened = await runCli(['account', 'open', '--type', 'checking', '--name', 'Cash', '--balance', '1000000']);
	const accountId = opened.lines.at(-1) ?? '';
	return {
		file,
		accountId,
		run: runCli,
		json: async <T,>(args: string[]) => {
			const result = await runCli(args);
			return JSON.parse(result.lines[0] ?? '{}') as T;
		},
		close: async () => {
			await rm(dir, { recursive: true, force: true });
		}
	};
}

test('category add stores a custom category and category list shows custom true', async () => {
	const fixture = await setup();
	try {
		const added = await fixture.run([
			'category',
			'add',
			'--name',
			'presentes',
			'--label',
			'Presentes',
			'--flow',
			'expense'
		]);
		expect(added.code).toBe(0);
		expect(added.lines).toEqual(['presentes']);

		const listed = await fixture.json<{
			ok: boolean;
			data: {
				categories: Array<{
					value: string;
					label: string;
					flow: string[];
					group: string | null;
					custom: boolean;
				}>;
			};
		}>(['category', 'list', '--json']);
		expect(listed.ok).toBe(true);
		expect(listed.data.categories).toHaveLength(21);
		expect(listed.data.categories.at(-1)).toEqual({
			value: 'presentes',
			label: 'Presentes',
			flow: ['expense'],
			group: null,
			custom: true
		});

		const text = await fixture.run(['category', 'list']);
		expect(text.lines).toContain('value presentes');
		expect(text.lines).toContain('label Presentes');
		expect(text.lines).not.toContain('custom true');
		expect(text.lines).not.toContain('custom false');
	} finally {
		await fixture.close();
	}
});

test('category list text stays byte-identical for a builtin-only ledger and JSON adds custom', async () => {
	const fixture = await setup();
	try {
		const listed = await fixture.run(['category', 'list', '--json=v1']);
		const payload = JSON.parse(listed.lines[0] ?? '') as {
			ok: boolean;
			version: string;
			data: {
				categories: Array<{
					value: string;
					label: string;
					flow: string[];
					group: string | null;
					custom: boolean;
				}>;
			};
		};
		expect(payload.version).toBe('v1');
		expect(payload.data.categories.every((category) => category.custom === false)).toBe(true);
		expect(payload.data.categories.map((category) => category.value)).toEqual([
			'salario',
			'freelance',
			'rendimentos',
			'alimentacao',
			'mercado',
			'farmacia',
			'saude',
			'transporte',
			'moradia',
			'contas',
			'assinaturas',
			'lazer',
			'educacao',
			'investimento',
			'poupanca',
			'divida',
			'impostos',
			'outros',
			'transferencia',
			'cartao-credito'
		]);

		const text = await fixture.run(['category', 'list']);
		expect(text.lines.slice(0, 8)).toEqual([
			'value salario',
			'label Salário',
			'flow ["income"]',
			'',
			'value freelance',
			'label Freelance',
			'flow ["income"]',
			''
		]);
		expect(text.lines).not.toContain('custom false');
	} finally {
		await fixture.close();
	}
});

test('post rejects an unknown category before add, accepts after add and creates with --create-category', async () => {
	const fixture = await setup();
	try {
		const before = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
			'post',
			'--type',
			'expense',
			'--amount',
			'5000',
			'--date',
			'2026-12-10',
			'--description',
			'Gift',
			'--account',
			fixture.accountId,
			'--category',
			'presentes',
			'--json'
		]);
		expect(before).toEqual({
			ok: false,
			error: { code: 'invalid_value', message: 'invalid category: presentes' }
		});

		expect(
			(
				await fixture.run([
					'category',
					'add',
					'--name',
					'presentes',
					'--label',
					'Presentes',
					'--flow',
					'expense'
				])
			).code
		).toBe(0);

		const after = await fixture.json<{ ok: boolean; data: { id: string } }>([
			'post',
			'--type',
			'expense',
			'--amount',
			'5000',
			'--date',
			'2026-12-10',
			'--description',
			'Gift',
			'--account',
			fixture.accountId,
			'--category',
			'presentes',
			'--json'
		]);
		expect(after.ok).toBe(true);

		const created = await fixture.json<{ ok: boolean; data: { id: string } }>([
			'post',
			'--type',
			'expense',
			'--amount',
			'1000',
			'--date',
			'2026-12-11',
			'--description',
			'Paper',
			'--account',
			fixture.accountId,
			'--category',
			'papelaria',
			'--create-category',
			'--label',
			'Papelaria',
			'--json'
		]);
		expect(created.ok).toBe(true);

		const listed = await fixture.json<{
			data: {
				transactions: Array<{ description: string; category: string; amount: number }>;
			};
		}>(['list', '--json']);
		const paper = listed.data.transactions.find((row) => row.description === 'Paper');
		expect(paper?.category).toBe('papelaria');
		expect(paper?.amount).toBe(1000);

		const categories = await fixture.json<{
			data: {
				categories: Array<{
					value: string;
					label: string;
					flow: string[];
					group: string | null;
					custom: boolean;
				}>;
			};
		}>(['category', 'list', '--json']);
		const custom = categories.data.categories.filter((row) => row.value === 'papelaria');
		expect(custom).toEqual([
			{ value: 'papelaria', label: 'Papelaria', flow: ['expense'], group: null, custom: true }
		]);
	} finally {
		await fixture.close();
	}
});

test('--create-category rejects a flow incompatible with the transaction type', async () => {
	const fixture = await setup();
	try {
		const mismatch = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
			'post',
			'--type',
			'expense',
			'--amount',
			'1000',
			'--date',
			'2026-12-10',
			'--description',
			'Bonus',
			'--account',
			fixture.accountId,
			'--category',
			'bonus',
			'--create-category',
			'--flow',
			'income',
			'--json'
		]);
		expect(mismatch).toEqual({
			ok: false,
			error: { code: 'invalid_value', message: 'invalid flow: income for expense' }
		});

		expect((await fixture.run(['category', 'add', '--name', 'bonus', '--flow', 'income'])).code).toBe(0);
		const wrongUse = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
			'post',
			'--type',
			'expense',
			'--amount',
			'1000',
			'--date',
			'2026-12-10',
			'--description',
			'Bonus',
			'--account',
			fixture.accountId,
			'--category',
			'bonus',
			'--json'
		]);
		expect(wrongUse).toEqual({
			ok: false,
			error: { code: 'invalid_value', message: 'invalid category: bonus for expense' }
		});

		const rightUse = await fixture.json<{ ok: boolean; data: { id: string } }>([
			'post',
			'--type',
			'income',
			'--amount',
			'1000',
			'--date',
			'2026-12-10',
			'--description',
			'Bonus',
			'--account',
			fixture.accountId,
			'--category',
			'bonus',
			'--json'
		]);
		expect(rightUse.ok).toBe(true);
	} finally {
		await fixture.close();
	}
});

test('recurring add and forecast add accept --create-category', async () => {
	const fixture = await setup();
	try {
		const recurring = await fixture.json<{ ok: boolean; data: { id: string } }>([
			'recurring',
			'add',
			'--type',
			'expense',
			'--name',
			'Clube',
			'--amount',
			'2000',
			'--day',
			'10',
			'--start',
			'2026-12-01',
			'--account',
			fixture.accountId,
			'--category',
			'clube',
			'--create-category',
			'--json'
		]);
		expect(recurring.ok).toBe(true);

		const forecast = await fixture.json<{ ok: boolean; data: { id: string } }>([
			'forecast',
			'add',
			'--type',
			'expense',
			'--frequency',
			'once',
			'--name',
			'Feira',
			'--amount',
			'3000',
			'--date',
			'2026-12-10',
			'--account',
			fixture.accountId,
			'--category',
			'feira',
			'--create-category',
			'--json'
		]);
		expect(forecast.ok).toBe(true);

		const recurrings = await fixture.json<{
			data: { recurrings: Array<{ name: string; category: string }> };
		}>(['recurring', 'list', '--json']);
		expect(recurrings.data.recurrings.map((row) => [row.name, row.category])).toEqual([
			['Clube', 'clube']
		]);
		const forecasts = await fixture.json<{
			data: { forecasts: Array<{ name: string; category: string }> };
		}>(['forecast', 'list', '--json']);
		expect(forecasts.data.forecasts.map((row) => [row.name, row.category])).toEqual([
			['Feira', 'feira']
		]);
	} finally {
		await fixture.close();
	}
});

test('division daily and overview count a custom expense in the general band', async () => {
	const fixture = await setup();
	try {
		await fixture.run([
			'post',
			'--type',
			'income',
			'--amount',
			'1000000',
			'--date',
			'2026-12-04',
			'--description',
			'Salary',
			'--account',
			fixture.accountId,
			'--category',
			'salario'
		]);
		await fixture.run(['category', 'add', '--name', 'presentes', '--label', 'Presentes']);
		const before = await fixture.json<{
			data: { spent: number; dailyLimit: number; dailyLimitNet: number; remaining: number };
		}>(['division', 'daily', '--month', '2026-12', '--date', '2026-12-15', '--json']);
		expect(before.data.spent).toBe(0);

		await fixture.run([
			'post',
			'--type',
			'expense',
			'--amount',
			'5000',
			'--date',
			'2026-12-10',
			'--description',
			'Gift',
			'--account',
			fixture.accountId,
			'--category',
			'presentes'
		]);
		const after = await fixture.json<{
			data: { spent: number; dailyLimit: number; remaining: number };
		}>(['division', 'daily', '--month', '2026-12', '--date', '2026-12-15', '--json']);
		expect(after.data.spent).toBe(5000);
		expect(after.data.remaining).toBe(before.data.remaining - 5000);
		expect(after.data.dailyLimit).toBeLessThan(before.data.dailyLimit);

		const filtered = await fixture.json<{ data: { spent: number } }>([
			'division',
			'daily',
			'--month',
			'2026-12',
			'--date',
			'2026-12-15',
			'--categories',
			'presentes',
			'--json'
		]);
		expect(filtered.data.spent).toBe(5000);

		const overview = await fixture.json<{
			data: {
				recurringPending: Array<{ category: string }>;
				budgets?: Array<{ category: string }>;
			};
		}>(['overview', '--month', '2026-12', '--json']);
		expect(overview.data.recurringPending).toEqual([]);

		await fixture.run(['budget', 'set', '--category', 'presentes', '--amount', '10000']);
		const withBudget = await fixture.json<{
			data: { budgets: Array<{ category: string; spent: number }> };
		}>(['overview', '--month', '2026-12', '--with-budgets', '--json']);
		expect(withBudget.data.budgets).toEqual([
			expect.objectContaining({ category: 'presentes', spent: 5000 })
		]);
	} finally {
		await fixture.close();
	}
});

test('budget set accepts a custom expense category and still refuses embedded ones', async () => {
	const fixture = await setup();
	try {
		await fixture.run(['category', 'add', '--name', 'presentes', '--label', 'Presentes']);
		const accepted = await fixture.json<{
			ok: boolean;
			data: { category: string; amount: number; updatedAt: string };
		}>([
			'budget',
			'set',
			'--category',
			'presentes',
			'--amount',
			'10000',
			'--json'
		]);
		expect(accepted).toEqual({
			ok: true,
			data: {
				category: 'presentes',
				amount: 10000,
				updatedAt: expect.any(String) as unknown as string
			}
		});

		for (const category of ['divida', 'impostos', 'poupanca', 'investimento', 'transferencia', 'cartao-credito']) {
			const refused = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
				'budget',
				'set',
				'--category',
				category,
				'--amount',
				'10000',
				'--json'
			]);
			expect(refused).toEqual({
				ok: false,
				error: { code: 'invalid_value', message: `invalid category: ${category}` }
			});
		}

		await fixture.run(['category', 'add', '--name', 'bonus', '--flow', 'income']);
		const incomeRefused = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
			'budget',
			'set',
			'--category',
			'bonus',
			'--amount',
			'10000',
			'--json'
		]);
		expect(incomeRefused).toEqual({
			ok: false,
			error: { code: 'invalid_value', message: 'invalid category: bonus' }
		});
	} finally {
		await fixture.close();
	}
});

test('category remove blocks a category in use and deletes an unused one', async () => {
	const fixture = await setup();
	try {
		await fixture.run(['category', 'add', '--name', 'presentes', '--label', 'Presentes']);
		await fixture.run([
			'post',
			'--type',
			'expense',
			'--amount',
			'5000',
			'--date',
			'2026-12-10',
			'--description',
			'Gift',
			'--account',
			fixture.accountId,
			'--category',
			'presentes'
		]);
		const blocked = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
			'category',
			'remove',
			'--name',
			'presentes',
			'--json'
		]);
		expect(blocked).toEqual({
			ok: false,
			error: {
				code: 'conflict',
				message:
					'category presentes is in use: transactions 1, recurrings 0, forecasts 0, budgets 0; rename it or run budget remove'
			}
		});
		const stillThere = await fixture.json<{
			data: { categories: Array<{ value: string }> };
		}>(['category', 'list', '--json']);
		expect(stillThere.data.categories.some((row) => row.value === 'presentes')).toBe(true);

		await fixture.run(['category', 'add', '--name', 'temp']);
		const removed = await fixture.json<{ ok: boolean; data: { value: string } }>([
			'category',
			'remove',
			'--name',
			'temp',
			'--json'
		]);
		expect(removed).toEqual({ ok: true, data: { value: 'temp' } });
		const after = await fixture.json<{
			data: { categories: Array<{ value: string }> };
		}>(['category', 'list', '--json']);
		expect(after.data.categories.some((row) => row.value === 'temp')).toBe(false);
	} finally {
		await fixture.close();
	}
});

test('category rename rewrites transactions, recurrings, forecasts and budgets in one transaction', async () => {
	const fixture = await setup();
	try {
		await fixture.run(['category', 'add', '--name', 'presentes', '--label', 'Presentes']);
		await fixture.run([
			'post',
			'--type',
			'expense',
			'--amount',
			'5000',
			'--date',
			'2026-12-10',
			'--description',
			'Gift',
			'--account',
			fixture.accountId,
			'--category',
			'presentes'
		]);
		await fixture.run([
			'recurring',
			'add',
			'--type',
			'expense',
			'--name',
			'Clube',
			'--amount',
			'2000',
			'--day',
			'10',
			'--start',
			'2026-12-01',
			'--account',
			fixture.accountId,
			'--category',
			'presentes'
		]);
		await fixture.run([
			'forecast',
			'add',
			'--type',
			'expense',
			'--frequency',
			'once',
			'--name',
			'Feira',
			'--amount',
			'3000',
			'--date',
			'2026-12-10',
			'--account',
			fixture.accountId,
			'--category',
			'presentes'
		]);
		await fixture.run(['budget', 'set', '--category', 'presentes', '--amount', '10000']);

		const totalBefore = await fixture.json<{
			data: { spent: number; dailyLimit: number };
		}>(['division', 'daily', '--month', '2026-12', '--date', '2026-12-15', '--json']);

		const renamed = await fixture.json<{ ok: boolean; data: { value: string; label: string } }>([
			'category',
			'rename',
			'--name',
			'presentes',
			'--to',
			'gifts',
			'--json'
		]);
		expect(renamed.ok).toBe(true);
		expect(renamed.data.value).toBe('gifts');
		expect(renamed.data.label).toBe('Presentes');

		const listed = await fixture.json<{
			data: { categories: Array<{ value: string; custom: boolean; label: string }> };
		}>(['category', 'list', '--json']);
		expect(listed.data.categories.find((row) => row.value === 'gifts')).toEqual(
			expect.objectContaining({ value: 'gifts', label: 'Presentes', custom: true })
		);
		expect(listed.data.categories.some((row) => row.value === 'presentes')).toBe(false);

		const transactions = await fixture.json<{
			data: { transactions: Array<{ description: string; category: string }> };
		}>(['list', '--json']);
		expect(transactions.data.transactions.find((row) => row.description === 'Gift')?.category).toBe(
			'gifts'
		);
		const recurrings = await fixture.json<{
			data: { recurrings: Array<{ category: string }> };
		}>(['recurring', 'list', '--json']);
		expect(recurrings.data.recurrings[0]?.category).toBe('gifts');
		const forecasts = await fixture.json<{
			data: { forecasts: Array<{ category: string }> };
		}>(['forecast', 'list', '--json']);
		expect(forecasts.data.forecasts[0]?.category).toBe('gifts');
		const budgets = await fixture.json<{
			data: { budgets: Array<{ category: string }> };
		}>(['budget', 'list', '--json']);
		expect(budgets.data.budgets.map((row) => row.category)).toEqual(['gifts']);

		const totalAfter = await fixture.json<{
			data: { spent: number; dailyLimit: number };
		}>(['division', 'daily', '--month', '2026-12', '--date', '2026-12-15', '--json']);
		expect(totalAfter.data.spent).toBe(totalBefore.data.spent);
		expect(totalAfter.data.dailyLimit).toBe(totalBefore.data.dailyLimit);
	} finally {
		await fixture.close();
	}
});

test('category add, rename and remove validate names and protect builtin categories', async () => {
	const fixture = await setup();
	try {
		expect((await fixture.run(['category', 'add', '--name', 'presentes'])).code).toBe(0);

		const duplicate = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
			'category',
			'add',
			'--name',
			'presentes',
			'--json'
		]);
		expect(duplicate).toEqual({
			ok: false,
			error: { code: 'conflict', message: 'category presentes already exists' }
		});

		for (const reserved of [
			'transferencia',
			'cartao-credito',
			'poupanca',
			'investimento',
			'salario',
			'divida',
			'impostos',
			'outros'
		]) {
			const refused = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
				'category',
				'add',
				'--name',
				reserved,
				'--json'
			]);
			expect(refused).toEqual({
				ok: false,
				error: { code: 'invalid_value', message: `invalid category: ${reserved}` }
			});
		}

		for (const invalid of ['x', 'a', 'Presentes', '-abc', 'abc-', 'com espaço']) {
			const refused = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
				'category',
				'add',
				'--name',
				invalid,
				'--json'
			]);
			expect(refused.ok).toBe(false);
			expect(refused.error.code).toBe('invalid_value');
		}

		const badLabel = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
			'category',
			'add',
			'--name',
			'valido',
			'--label',
			'x'.repeat(61),
			'--json'
		]);
		expect(badLabel).toEqual({
			ok: false,
			error: { code: 'invalid_value', message: `invalid label: ${'x'.repeat(61)}` }
		});

		for (const builtin of ['alimentacao', 'food']) {
			const renamed = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
				'category',
				'rename',
				'--name',
				builtin,
				'--to',
				'novo',
				'--json'
			]);
			expect(renamed.error.code).toBe('conflict');

			const removed = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
				'category',
				'remove',
				'--name',
				builtin,
				'--json'
			]);
			expect(removed.error.code).toBe('conflict');
		}

		const unknownRename = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
			'category',
			'rename',
			'--name',
			'nao-existe',
			'--to',
			'outro',
			'--json'
		]);
		expect(unknownRename).toEqual({
			ok: false,
			error: { code: 'not_found', message: 'unknown category: nao-existe' }
		});

		const targetExists = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
			'category',
			'rename',
			'--name',
			'presentes',
			'--to',
			'presentes',
			'--json'
		]);
		expect(targetExists.error.code).toBe('conflict');

		const unknownRemove = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
			'category',
			'remove',
			'--name',
			'nao-existe',
			'--json'
		]);
		expect(unknownRemove).toEqual({
			ok: false,
			error: { code: 'not_found', message: 'unknown category: nao-existe' }
		});

		const unknownCommand = await fixture.json<{ ok: boolean; error: { code: string; message: string } }>([
			'category',
			'desconhecido',
			'--json'
		]);
		expect(unknownCommand).toEqual({
			ok: false,
			error: { code: 'unknown_command', message: 'unknown category command: desconhecido' }
		});
	} finally {
		await fixture.close();
	}
});

test('category commands accept idempotency keys and replay the first result', async () => {
	const fixture = await setup();
	try {
		const addArgs = ['category', 'add', '--name', 'presentes', '--idempotency-key', 'c1', '--json'];
		expect((await fixture.json(addArgs)).ok).toBe(true);
		const replayAdd = await fixture.json(addArgs);
		expect(replayAdd).toEqual(expect.objectContaining({ ok: true }));

		const renameArgs = [
			'category',
			'rename',
			'--name',
			'presentes',
			'--to',
			'gifts',
			'--idempotency-key',
			'c2',
			'--json'
		];
		const firstRename = await fixture.json(renameArgs);
		expect(firstRename.ok).toBe(true);
		expect(await fixture.json(renameArgs)).toEqual(firstRename);

		const removeArgs = ['category', 'remove', '--name', 'gifts', '--idempotency-key', 'c3', '--json'];
		expect(await fixture.json(removeArgs)).toEqual({ ok: true, data: { value: 'gifts' } });
		expect(await fixture.json(removeArgs)).toEqual({ ok: true, data: { value: 'gifts' } });
	} finally {
		await fixture.close();
	}
});
