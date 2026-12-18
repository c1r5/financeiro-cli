import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStorage } from '../storage';
import { SystemClock } from '../system-clock';
import { run } from './run';

test('recurring update edits only supplied fields and preserves paid history', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-recurring-edit-'));
	const file = join(dir, 'ledger.sqlite');
	const lines: string[] = [];
	const log = console.log;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	const invoke = async (args: string[]): Promise<number> => {
		lines.length = 0;
		return run(['--file', file, ...args]);
	};
	try {
		expect(
			await invoke(['account', 'open', '--type', 'checking', '--name', 'X', '--balance', '100000'])
		).toBe(0);
		const accountX = lines.at(-1) ?? '';
		expect(
			await invoke(['account', 'open', '--type', 'checking', '--name', 'Y', '--balance', '50000'])
		).toBe(0);
		const accountY = lines.at(-1) ?? '';
		expect(
			await invoke([
				'card',
				'open',
				'--name',
				'A',
				'--limit',
				'500000',
				'--closes',
				'20',
				'--due',
				'10',
				'--color',
				'blue'
			])
		).toBe(0);
		const cardA = lines.at(-1) ?? '';
		expect(
			await invoke([
				'card',
				'open',
				'--name',
				'B',
				'--limit',
				'500000',
				'--closes',
				'20',
				'--due',
				'10',
				'--color',
				'green'
			])
		).toBe(0);
		const cardB = lines.at(-1) ?? '';
		expect(await invoke(['account', 'open', '--type', 'savings', '--name', 'Old', '--balance', '0'])).toBe(0);
		const inactiveAccount = lines.at(-1) ?? '';
		expect(
			await invoke(['card', 'open', '--name', 'Old', '--limit', '1000', '--closes', '1', '--due', '2', '--color', 'red'])
		).toBe(0);
		const inactiveCard = lines.at(-1) ?? '';

		const today = new SystemClock().today();
		const current = today.slice(0, 7);
		const previous = shiftMonth(current, -1);
		const next = shiftMonth(current, 1);
		const started = `${shiftMonth(current, -2)}-01`;

		expect(
			await invoke([
				'recurring',
				'add',
				'--type',
				'expense',
				'--name',
				'aluguel',
				'--amount',
				'12000',
				'--day',
				'1',
				'--start',
				started,
				'--account',
				accountX,
				'--card',
				cardA,
				'--category',
				'moradia'
			])
		).toBe(0);
		const recurringId = lines.at(-1) ?? '';

		expect(
			await invoke(['recurring', 'pay', '--id', recurringId, '--month', previous])
		).toBe(0);
		const paymentId = lines.at(-1) ?? '';

		let storage = await openStorage(file);
		try {
			const inactiveAcc = (await storage.ledger.listAccounts()).find(
				(item) => item.id === inactiveAccount
			);
			if (!inactiveAcc) throw new Error('missing inactive account fixture');
			await storage.ledger.saveAccount({ ...inactiveAcc, active: false });
			const inactiveC = await storage.cards.find(inactiveCard);
			if (!inactiveC) throw new Error('missing inactive card fixture');
			await storage.cards.save({ ...inactiveC, active: false });
			const before = await storage.recurrings.find(recurringId);
			expect(before?.statusByMonth[previous]).toBe('paid');
			expect(before?.paymentsByMonth?.[previous]).toBe(paymentId);
			const invoiceBefore = JSON.stringify(
				await invoiceOf(storage, cardA, previous)
			);
			const transactionsBefore = JSON.stringify(await storage.ledger.listTransactions());
			const cardsBefore = JSON.stringify(await storage.cards.list());
			const accountsBefore = JSON.stringify(await storage.ledger.listAccounts());

			expect(
				await invoke(['recurring', 'update', '--id', recurringId, '--card', cardB, '--json=v1'])
			).toBe(0);
			const updated = JSON.parse(lines[0] ?? '{}') as {
				ok: boolean;
				version?: string;
				data: Record<string, unknown>;
			};
			expect(updated.ok).toBe(true);
			expect(updated.version).toBe('v1');
			expect(updated.data).toMatchObject({
				id: recurringId,
				name: 'aluguel',
				category: 'moradia',
				type: 'expense',
				expectedAmount: 12000,
				dueDay: 1,
				startsOn: started,
				accountId: accountX,
				cardId: cardB,
				active: true,
				paymentsByMonth: { [previous]: paymentId }
			});
			expect(updated.data).not.toHaveProperty('paidOnByMonth');

			expect(await invoke(['recurring', 'list', '--json'])).toBe(0);
			const listed = JSON.parse(lines[0] ?? '{}') as {
				data: { recurrings: Array<Record<string, unknown>> };
			};
			expect(listed.data.recurrings[0]).toEqual(updated.data);

			const after = await storage.recurrings.find(recurringId);
			expect(after?.statusByMonth[previous]).toBe('paid');
			expect(after?.paymentsByMonth?.[previous]).toBe(paymentId);
			expect(JSON.stringify(await invoiceOf(storage, cardA, previous))).toBe(invoiceBefore);
			expect(JSON.stringify(await storage.ledger.listTransactions())).toBe(transactionsBefore);
			expect(JSON.stringify(await storage.cards.list())).toBe(cardsBefore);
			expect(JSON.stringify(await storage.ledger.listAccounts())).toBe(accountsBefore);
		} finally {
			await storage.close();
		}

		expect(
			await invoke([
				'recurring',
				'update',
				'--id',
				recurringId,
				'--amount',
				'15000',
				'--day',
				'10',
				'--json'
			])
		).toBe(0);
		const second = JSON.parse(lines[0] ?? '{}') as {
			version?: string;
			data: Record<string, unknown>;
		};
		expect(second.version).toBeUndefined();
		expect(second.data.expectedAmount).toBe(15000);
		expect(second.data.dueDay).toBe(10);
		expect(second.data.paymentsByMonth).toEqual({ [previous]: paymentId });

		storage = await openStorage(file);
		try {
			const paidTransaction = (await storage.ledger.listTransactions()).find(
				(row) => row.id === paymentId
			);
			expect(paidTransaction?.amount).toBe(12000);
			expect(paidTransaction?.date).toBe(`${previous}-01`);
		} finally {
			await storage.close();
		}

		expect(await invoke(['recurring', 'list', '--month', next, '--json'])).toBe(0);
		const pending = JSON.parse(lines[0] ?? '{}') as {
			data: { pending: Array<{ id: string; date: string; amount: number }> };
		};
		expect(pending.data.pending[0]).toMatchObject({ id: recurringId, date: `${next}-10`, amount: 15000 });

		expect(
			await invoke(['recurring', 'update', '--id', recurringId, '--account', accountY, '--json'])
		).toBe(0);
		const moved = JSON.parse(lines[0] ?? '{}') as { data: Record<string, unknown> };
		expect(moved.data.accountId).toBe(accountY);

		const snapshotBeforeInvalid = await snapshot(file);
		for (const args of [
			['--account', 'missing-account'],
			['--card', 'missing-card'],
			['--account', inactiveAccount],
			['--card', inactiveCard],
			['--category', 'desconhecida'],
			['--day', '0'],
			['--day', '32'],
			['--start', '2026-13-01'],
			['--until', 'nope'],
			['--active', 'talvez']
		]) {
			expect(await invoke(['recurring', 'update', '--id', recurringId, ...args, '--json'])).toBe(1);
			const failed = JSON.parse(lines[0] ?? '{}') as {
				ok: boolean;
				error: { code: string; message: string };
			};
			expect(failed.ok).toBe(false);
			expect(failed.error.code).toBe('invalid_value');
			if (args[0] === '--account' || args[0] === '--card') {
				expect(failed.error.message).toContain(args[1] ?? '');
			}
		}
		expect(await snapshot(file)).toBe(snapshotBeforeInvalid);

		expect(await invoke(['recurring', 'update', '--id', recurringId, '--json'])).toBe(1);
		expect(JSON.parse(lines[0] ?? '{}')).toEqual({
			ok: false,
			error: { code: 'invalid_value', message: 'nothing to update' }
		});

		expect(
			await invoke(['recurring', 'update', '--id', 'missing-id', '--name', 'x', '--json'])
		).toBe(1);
		expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({
			ok: false,
			error: { code: 'not_found' }
		});

		expect(
			await invoke(['recurring', 'update', '--id', recurringId, '--active', 'false', '--json'])
		).toBe(0);
		const deactivated = JSON.parse(lines[0] ?? '{}') as { data: Record<string, unknown> };
		expect(deactivated.data.active).toBe(false);

		expect(await invoke(['recurring', 'list', '--json'])).toBe(0);
		const stillListed = JSON.parse(lines[0] ?? '{}') as {
			data: { recurrings: Array<Record<string, unknown>> };
		};
		expect(stillListed.data.recurrings.some((row) => row.id === recurringId)).toBe(true);

		expect(await invoke(['recurring', 'list', '--month', next, '--json'])).toBe(0);
		const afterDeactivate = JSON.parse(lines[0] ?? '{}') as {
			data: { pending: Array<Record<string, unknown>> };
		};
		expect(afterDeactivate.data.pending.some((row) => row.id === recurringId)).toBe(false);

		expect(
			await invoke(['recurring', 'update', '--id', recurringId, '--inactive', '--json'])
		).toBe(0);
		expect(
			await invoke(['recurring', 'update', '--id', recurringId, '--active', 'true', '--json'])
		).toBe(0);
		expect(await invoke(['recurring', 'list', '--month', next, '--json'])).toBe(0);
		const reactivated = JSON.parse(lines[0] ?? '{}') as {
			data: { pending: Array<Record<string, unknown>> };
		};
		expect(reactivated.data.pending.some((row) => row.id === recurringId)).toBe(true);

		const afterNext = shiftMonth(next, 1);
		expect(
			await invoke(['recurring', 'update', '--id', recurringId, '--start', `${afterNext}-01`, '--json'])
		).toBe(0);
		expect(await invoke(['recurring', 'list', '--month', next, '--json'])).toBe(0);
		const bounded = JSON.parse(lines[0] ?? '{}') as {
			data: { pending: Array<{ id: string; date: string }> };
		};
		expect(bounded.data.pending).toEqual([]);
		expect(await invoke(['recurring', 'list', '--month', afterNext, '--json'])).toBe(0);
		const boundedLater = JSON.parse(lines[0] ?? '{}') as {
			data: { pending: Array<{ id: string; date: string }> };
		};
		expect(boundedLater.data.pending[0]?.date).toBe(`${afterNext}-10`);

		expect(
			await invoke(['recurring', 'remove', '--id', recurringId, '--json'])
		).toBe(1);
		const blocked = JSON.parse(lines[0] ?? '{}') as {
			ok: boolean;
			error: { code: string; message: string };
		};
		expect(blocked.ok).toBe(false);
		expect(blocked.error.code).toBe('invalid_value');
		expect(blocked.error.message).toContain('--active false');
		expect(await invoke(['recurring', 'list', '--json'])).toBe(0);
		const stillThere = JSON.parse(lines[0] ?? '{}') as {
			data: { recurrings: Array<Record<string, unknown>> };
		};
		expect(stillThere.data.recurrings.some((row) => row.id === recurringId)).toBe(true);

		expect(
			await invoke([
				'recurring',
				'add',
				'--type',
				'expense',
				'--name',
				'temp',
				'--amount',
				'100',
				'--day',
				'5',
				'--start',
				started,
				'--account',
				accountX,
				'--category',
				'moradia'
			])
		).toBe(0);
		const tempId = lines.at(-1) ?? '';
		expect(await invoke(['recurring', 'remove', '--id', tempId, '--json=v1'])).toBe(0);
		expect(JSON.parse(lines[0] ?? '{}')).toEqual({
			ok: true,
			version: 'v1',
			data: { removed: tempId }
		});
		expect(await invoke(['recurring', 'list', '--json'])).toBe(0);
		const removedList = JSON.parse(lines[0] ?? '{}') as {
			data: { recurrings: Array<Record<string, unknown>> };
		};
		expect(removedList.data.recurrings.some((row) => row.id === tempId)).toBe(false);
	} finally {
		console.log = log;
		await rm(dir, { recursive: true, force: true });
	}
});

test('recurring update and remove accept idempotency keys', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'financeiro-recurring-edit-idem-'));
	const file = join(dir, 'ledger.sqlite');
	const lines: string[] = [];
	const log = console.log;
	console.log = (...args: unknown[]) => {
		lines.push(args.map(String).join(' '));
	};
	const invoke = async (args: string[]): Promise<number> => {
		lines.length = 0;
		return run(['--file', file, ...args]);
	};
	try {
		expect(
			await invoke(['account', 'open', '--type', 'checking', '--name', 'X', '--balance', '0'])
		).toBe(0);
		const accountId = lines.at(-1) ?? '';
		expect(
			await invoke([
				'recurring',
				'add',
				'--type',
				'expense',
				'--name',
				'aluguel',
				'--amount',
				'12000',
				'--day',
				'5',
				'--start',
				'2020-01-01',
				'--account',
				accountId,
				'--category',
				'moradia'
			])
		).toBe(0);
		const recurringId = lines.at(-1) ?? '';

		expect(
			await invoke([
				'recurring',
				'update',
				'--id',
				recurringId,
				'--amount',
				'13000',
				'--idempotency-key',
				'edit-1',
				'--json'
			])
		).toBe(0);
		const firstUpdate = lines[0] ?? '';
		expect(
			await invoke([
				'recurring',
				'update',
				'--id',
				recurringId,
				'--amount',
				'14000',
				'--idempotency-key',
				'edit-1',
				'--json'
			])
		).toBe(0);
		expect(lines[0]).toBe(firstUpdate);

		expect(
			await invoke([
				'recurring',
				'update',
				'--id',
				recurringId,
				'--amount',
				'14000',
				'--idempotency-key',
				'edit-2'
			])
		).toBe(0);
		const textLines = lines.slice();
		expect(
			await invoke([
				'recurring',
				'update',
				'--id',
				recurringId,
				'--amount',
				'15000',
				'--idempotency-key',
				'edit-2'
			])
		).toBe(0);
		expect(lines.slice()).toEqual(textLines);

		expect(
			await invoke([
				'recurring',
				'remove',
				'--id',
				recurringId,
				'--idempotency-key',
				'remove-1',
				'--json'
			])
		).toBe(0);
		const firstRemove = lines[0] ?? '';
		expect(
			await invoke([
				'recurring',
				'remove',
				'--id',
				recurringId,
				'--idempotency-key',
				'remove-1',
				'--json'
			])
		).toBe(0);
		expect(lines[0]).toBe(firstRemove);

		expect(
			await invoke([
				'recurring',
				'remove',
				'--id',
				'other',
				'--idempotency-key',
				'edit-1',
				'--json'
			])
		).toBe(1);
		expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({
			ok: false,
			error: { code: 'idempotency_conflict' }
		});
	} finally {
		console.log = log;
		await rm(dir, { recursive: true, force: true });
	}
});

async function snapshot(file: string): Promise<string> {
	const storage = await openStorage(file);
	try {
		return JSON.stringify({
			recurrings: await storage.recurrings.list(),
			transactions: await storage.ledger.listTransactions(),
			cards: await storage.cards.list(),
			accounts: await storage.ledger.listAccounts()
		});
	} finally {
		await storage.close();
	}
}

async function invoiceOf(
	storage: Awaited<ReturnType<typeof openStorage>>,
	cardId: string,
	reference: string
): Promise<unknown> {
	const transactions = await storage.ledger.listTransactions();
	return transactions
		.filter((row) => row.cardId === cardId && row.invoiceReference === reference)
		.map((row) => ({ id: row.id, amount: row.amount, date: row.date }));
}

function shiftMonth(month: string, delta: number): string {
	const [year, monthNumber] = month.split('-').map(Number);
	const index = year * 12 + (monthNumber - 1) + delta;
	const nextYear = Math.floor(index / 12);
	const nextMonth = index - nextYear * 12;
	return `${nextYear}-${String(nextMonth + 1).padStart(2, '0')}`;
}
