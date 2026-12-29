import {
	balanceAfterEach,
	listTransactions,
	openAccount,
	queryBalances,
	registerTransaction,
	removeTransaction,
	type Account,
	type Transaction,
	type TransactionType
} from 'financeiro-sdk';
import { SCHEMA_VERSION, type Storage } from 'financeiro-sdk/sqlite';
import { loadCatalog, resolveCategoryForWrite } from '../categories/catalog';
import { storageToLegacy } from '../categories/labels';
import { usage } from '../help';
import { openReadStorage, openStorage, openWriteStorage } from '../storage';
import { SystemClock } from '../system-clock';
import { UuidGenerator } from '../uuid-generator';
import { runBudget, sweepLines } from './budget-command';
import { runFund } from './fund-command';
import { runCard } from './card-command';
import { listCategories, runCategory } from './category-command';
import { runDebt, runDivision } from './division-command';
import { runDebtPlan } from './debt-plan-command';
import { formatClose, runClose } from './close-command';
import { runRunway } from './runway-command';
import { formatNetworth, runNetworth } from './networth-command';
import { runReserve } from './reserve-command';
import { executeExport } from './export-command';
import { runForecast } from './forecast-command';
import { executeImport } from './import-command';
import { ensureNoFlags, fail, okEnvelope, present, takeBoolean, takeOption, type Reply } from './output';
import { runOverview } from './overview-command';
import { runProjection } from './projection-command';
import { recordLines } from './record';
import { runRecurring } from './recurring-command';
import { formatSettings, showSettings, updateSettings } from './settings-command';
import { runSimples } from './simples-command';
import { runSkill } from './skill-command';
import { accountCategory, accountType, transactionType } from './vocabulary';
import pkg from '../../package.json';

export async function run(argv: string[]): Promise<number> {
	const args = [...argv];
	let jsonMode: JsonMode = 'off';
	try {
		jsonMode = takeJson(args);
	} catch (error) {
		return fail(true, error);
	}
	const json = jsonMode !== 'off';
	const version = jsonMode === 'v1' ? 'v1' : undefined;
	if (args.includes('--version') || args.includes('-V') || args[0] === 'version') {
		present(json, [pkg.version], { version: pkg.version }, version);
		return 0;
	}
	if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
		const text = usage(args);
		present(json, text.split('\n'), { usage: text }, version);
		return 0;
	}

	let data: unknown = {};
	const reply: Reply = (lines, payload) => {
		data = payload;
		if (!json) {
			for (const line of lines) console.log(line);
		}
	};

	try {
		const fromEnv = process.env.FINANCEIRO_FILE;
		const file = takeOption(args, '--file') ?? (fromEnv ? fromEnv : 'financeiro.sqlite');
		if (args[0] === 'import' || args[0] === 'export') {
			const key = takeOption(args, '--idempotency-key');
			if (key === '') throw new Error('missing value for --idempotency-key');
			if (key !== undefined) throw new Error('invalid idempotency command');
			if (args[0] === 'import') await executeImport(args, file, reply);
			else await executeExport(args, file, reply);
			if (json) console.log(JSON.stringify(okEnvelope(data, version)));
			return 0;
		}
		if (args[0] === 'skill') {
			const key = takeOption(args, '--idempotency-key');
			if (key !== undefined) throw new Error('invalid idempotency command');
			runSkill(args, reply);
			if (json) console.log(JSON.stringify(okEnvelope(data, version)));
			return 0;
		}
		if (args[0] === 'simples') {
			const key = takeOption(args, '--idempotency-key');
			if (key !== undefined) throw new Error('invalid idempotency command');
			runSimples(args, reply);
			if (json) console.log(JSON.stringify(okEnvelope(data, version)));
			return 0;
		}
		const key = takeOption(args, '--idempotency-key');
		if (key === '') throw new Error('missing value for --idempotency-key');
		const name = commandName(args);
		if ((name === 'budget sweep' || name === 'fund spend') && key === undefined) {
			throw new Error('missing --idempotency-key');
		}
		if (key !== undefined && !IDEMPOTENT.has(name)) {
			throw new Error('invalid idempotency command');
		}
		if (args[0]?.startsWith('--')) throw new Error(`invalid option: ${args[0]}`);
		if (args[0] === 'migrate') {
			if (args.length > 1) ensureNoFlags(args.slice(1));
			const storage = await openStorage(file);
			try {
				await storage.settings.read();
			} finally {
				await storage.close();
			}
			reply([`migrated ${file}`], { file, schemaVersion: SCHEMA_VERSION });
			if (json) console.log(JSON.stringify(okEnvelope(data, version)));
			return 0;
		}
		const readOnly = readOnlyCommand(args);
		const storage = readOnly ? await openReadStorage(file) : await openWriteStorage(file);
		const clock = new SystemClock();
		const ids = new UuidGenerator();
		try {
			const stored = key ? await storage.idempotency.find(key) : null;
			if (stored) {
				if (stored.command !== name) throw new Error('idempotency_conflict');
				const payload = JSON.parse(stored.result) as StoredResult;
				reply(storedLines(name, payload), payload);
			} else {
				const transactionalIdempotency = name.startsWith('fund ') || name.startsWith('debt plan ') || name.startsWith('reserve target ') || name.startsWith('networth ') || name.startsWith('close ');
				await execute(args, storage, clock, ids, reply, transactionalIdempotency ? key : undefined);
				if (key && !transactionalIdempotency) {
					await storage.idempotency.save(key, { command: name, result: JSON.stringify(data) });
				}
			}
		} finally {
			await storage.close();
		}
		if (json) console.log(JSON.stringify(okEnvelope(data, version)));
		return 0;
	} catch (error) {
		return fail(json, error);
	}
}

type JsonMode = 'off' | 'current' | 'v1';

function takeJson(args: string[]): JsonMode {
	let mode: JsonMode = 'off';
	for (let index = args.length - 1; index >= 0; index--) {
		const token = args[index];
		if (token === '--json') {
			args.splice(index, 1);
			if (mode === 'off') mode = 'current';
			continue;
		}
		if (!token?.startsWith('--json=')) continue;
		const value = token.slice('--json='.length);
		if (value !== 'v1') throw new Error(`invalid json version: ${value}`);
		args.splice(index, 1);
		mode = 'v1';
	}
	return mode;
}

function readOnlyCommand(args: string[]): boolean {
	const command = args[0] ?? '';
	const sub = args[1] ?? '';
	if (command === 'account' || command === 'category' || command === 'settings') return sub === 'list' || sub === 'show';
	if (command === 'balance' || command === 'list' || command === 'overview') return true;
	if (command === 'card') return sub === 'list' || sub === 'invoice' || sub === 'summary';
	if (command === 'recurring' || command === 'forecast') return sub === 'list';
	if (command === 'projection') return sub === 'show';
	if (command === 'division') {
		return sub === 'show' || sub === 'daily' || sub === 'weekly' || (sub === 'sweep' && !args.includes('--post'));
	}
	if (command === 'debt') {
		return sub === 'list' || sub === 'cost' || (sub === 'plan' && (args[2] === 'list' || args[2] === 'run'));
	}
	if (command === 'budget') {
		return sub === 'list' || sub === 'show' || (sub === 'rollover' && args[2] === 'list');
	}
	if (command === 'fund') return sub === 'list' || sub === 'show';
	if (command === 'reserve') return sub === 'show' || (sub === 'target' && args[2] === 'show');
	if (command === 'networth') return sub === 'show' || (sub === 'asset' && args[2] === 'list');
	if (command === 'close') return sub === 'show' || sub === 'list';
	if (command === 'runway') return sub === 'show';
	return false;
}

const IDEMPOTENT = new Set([
	'account open',
	'post',
	'card open',
	'card base',
	'card purchase',
	'card installment',
	'card pay',
	'recurring add',
	'recurring update',
	'recurring remove',
	'recurring pay',
	'forecast add',
	'forecast pay',
	'budget set',
	'budget rollover set',
	'budget rollover remove',
	'budget sweep',
	'fund add',
	'fund update',
	'fund accrue',
	'fund spend',
	'fund remove',
	'reserve target set',
	'reserve target remove',
	'networth snapshot',
	'networth asset add',
	'networth asset update',
	'networth asset remove',
	'close run',
	'close reopen',
	'debt plan add',
	'debt plan update',
	'debt plan remove',
	'division sweep',
	'category add',
	'category rename',
	'category remove'
]);

function commandName(args: string[]): string {
	const head = args[0] ?? '';
	const sub = args[1];
	if ((head === 'budget' && sub === 'rollover') || (head === 'debt' && sub === 'plan') || (head === 'reserve' && sub === 'target') || (head === 'networth' && sub === 'asset')) {
		const action = args[2];
		if (action && !action.startsWith('--')) return `${head} ${sub} ${action}`;
	}
	if (sub && !sub.startsWith('--')) return `${head} ${sub}`;
	return head;
}

function storedLines(command: string, data: StoredResult): string[] {
	if (command === 'recurring update') return recordLines([data]);
	if (command === 'recurring remove') return [];
	if (command === 'category add' || command === 'category rename') {
		return [String(data.value ?? '')];
	}
	if (command === 'category remove') return [];
	if (command === 'card installment') {
		return (data.parcels ?? []).map((parcel) => `${parcel.id} ${parcel.amount}`);
	}
	if (command === 'card pay') return [`${data.id} ${data.type}`];
	if (command === 'budget set' || command === 'budget rollover set') return [String(data.category ?? '')];
	if (command === 'fund add') return [String(data.id ?? '')];
	if (command === 'fund list' || command === 'fund show') return recordLines((data.funds as Array<Record<string, unknown>> | undefined) ?? []);
	if (command === 'reserve target show') return recordLines([data]);
	if (command === 'reserve target set') return recordLines([data]);
	if (command === 'reserve target remove') return [];
	if (command === 'networth snapshot') return formatNetworth(data as unknown as Parameters<typeof formatNetworth>[0]);
	if (command === 'networth asset add') return [String(data.id ?? '')];
	if (command === 'networth asset update') {
		const { currency: _currency, ...row } = data;
		return recordLines([row]);
	}
	if (command === 'networth asset remove') return [];
	if (command === 'close run') return formatClose(data as unknown as Parameters<typeof formatClose>[0]);
	if (command === 'close reopen') return [String(data.month ?? '')];
	if (command === 'debt plan list') return recordLines((data.debtPlans as Array<Record<string, unknown>> | undefined) ?? []);
	if (command === 'debt plan add') return [String(data.id ?? '')];
	if (command === 'debt plan update') return recordLines([data]);
	if (command === 'debt plan remove') return [];
	if (command === 'fund accrue') return [String(data.movement?.id ?? '')];
	if (command === 'fund spend') return [String(data.posted?.id ?? '')];
	if (command === 'fund update') return recordLines([data]);
	if (command === 'fund remove') return [];
	if (command === 'budget rollover remove') return [];
	if (command === 'budget sweep') return sweepLines(data as Parameters<typeof sweepLines>[0]);
	if (command === 'division sweep') {
		const posted = data.posted as { id: string } | null;
		return posted ? [`posted ${posted.id}`] : ['posted none'];
	}
	return [String(data.id)];
}

interface StoredResult {
	[key: string]: unknown;
	id?: string;
	type?: string;
	category?: string;
	parcels?: Array<{ id: string; amount: number }>;
	posted?: { id: string; amount: number } | null;
	movement?: { id?: string };
}

async function execute(
	args: string[],
	storage: Storage,
	clock: SystemClock,
	ids: UuidGenerator,
	reply: Reply,
	idempotencyKey?: string
): Promise<void> {
	const command = args[0];
	if (command === 'account' && args[1] === 'list') {
		ensureNoFlags(args.slice(2));
		const accounts = (await storage.ledger.listAccounts()).map(accountData);
		reply(recordLines(accounts), { accounts });
		return;
	}
	if (command === 'category') {
		if (args[1] === 'list') {
			ensureNoFlags(args.slice(2));
			await listCategories(storage, reply);
		} else await runCategory(args, storage, reply);
		return;
	}
	if (command === 'account' && args[1] === 'open') {
		await open(args.slice(2), storage, clock, ids, reply);
		return;
	}
	if (command === 'balance') {
		ensureNoFlags(args.slice(1));
		const balances = await queryBalances(storage.ledger, sdkClock(clock));
		const result = {
			available: balances.totalChecking,
			savings: balances.totalSavings,
			total: balances.total
		};
		reply(
			[
				`available ${result.available}`,
				`savings ${result.savings}`,
				`total ${result.total}`
			],
			result
		);
		return;
	}
	if (command === 'post') {
		await post(args.slice(1), storage, clock, ids, reply);
		return;
	}
	if (command === 'list') {
		await list(args.slice(1), storage, reply);
		return;
	}
	if (command === 'remove') {
		const id = args[1];
		if (!id) throw new Error('missing id');
		if (id.startsWith('--')) throw new Error(`invalid option: ${id}`);
		ensureNoFlags(args.slice(2));
		await removeTransaction(storage.ledger, id);
		reply([], { id });
		return;
	}
	if (command === 'card') {
		await runCard(args, storage, clock, ids, reply);
		return;
	}
	if (command === 'recurring') {
		await runRecurring(args, storage, clock, ids, reply);
		return;
	}
	if (command === 'forecast') {
		await runForecast(args, storage, clock, ids, reply);
		return;
	}
	if (command === 'projection') {
		await runProjection(args, storage, clock, reply);
		return;
	}
	if (command === 'overview') {
		await runOverview(args, storage, clock, reply);
		return;
	}
	if (command === 'division') {
		await runDivision(args, storage, clock, ids, reply);
		return;
	}
	if (command === 'debt' && args[1] === 'plan') {
		await runDebtPlan(args, storage, clock, ids, reply, idempotencyKey);
		return;
	}
	if (command === 'reserve') {
		await runReserve(args, storage, clock, reply, idempotencyKey);
		return;
	}
	if (command === 'networth') {
		await runNetworth(args, storage, clock, ids, reply, idempotencyKey);
		return;
	}
	if (command === 'close') {
		await runClose(args, storage, clock, reply, idempotencyKey);
		return;
	}
	if (command === 'runway') {
		await runRunway(args, storage, clock, reply);
		return;
	}
	if (command === 'debt') {
		await runDebt(args, storage, clock, reply);
		return;
	}
	if (command === 'budget') {
		await runBudget(args, storage, clock, ids, reply);
		return;
	}
	if (command === 'fund') {
		await runFund(args, storage, clock, ids, reply, idempotencyKey);
		return;
	}
	if (command === 'settings' && args[1] === 'show') {
		ensureNoFlags(args.slice(2));
		const settings = await showSettings(storage);
		reply(formatSettings(settings), settingsData(settings));
		return;
	}
	if (command === 'settings' && args[1] === 'set') {
		const saved = await updateSettings(storage, args.slice(2));
		reply(formatSettings(saved), settingsData(saved));
		return;
	}
	throw new Error(`unknown command: ${command}`);
}

function accountData(account: Account): Record<string, unknown> {
	return {
		id: account.id,
		type: account.type,
		name: account.name,
		description: account.description,
		openingBalance: account.openingBalance,
		active: account.active,
		linkedAccountId: account.linkedAccountId ?? null,
		category: account.category ?? null
	};
}

function settingsData(settings: {
	currency: string;
	general: number;
	debts: number;
	reserve: number;
	safetyMargin: number;
	installments?: string;
}): {
	currency: string;
	general: number;
	debts: number;
	reserve: number;
	margin: number;
	installments: string;
} {
	return {
		currency: settings.currency,
		general: settings.general,
		debts: settings.debts,
		reserve: settings.reserve,
		margin: settings.safetyMargin,
		installments: settings.installments ?? 'block'
	};
}

async function open(
	flags: string[],
	storage: Storage,
	clock: SystemClock,
	ids: UuidGenerator,
	reply: Reply
): Promise<void> {
	const category = option(flags, '--category');
	const linked = option(flags, '--linked');
	const type = accountType(required(flags, '--type'));
	const name = required(flags, '--name');
	const openingBalance = cents(required(flags, '--balance'));
	ensureNoFlags(flags);
	const opened = openAccount({
		id: ids.newId(),
		entryId: ids.newId(),
		createdAt: clock.now(),
		today: clock.today(),
		type,
		name,
		description: '',
		openingBalance,
		linkedAccountId: linked,
		category: category ? accountCategory(category) : undefined
	});
	await storage.ledger.saveAccount(opened.account);
	if (opened.entry) await storage.ledger.insertTransaction(opened.entry);
	reply([opened.account.id], { id: opened.account.id });
}

async function post(
	flags: string[],
	storage: Storage,
	clock: SystemClock,
	ids: UuidGenerator,
	reply: Reply
): Promise<void> {
	const create = takeBoolean(flags, '--create-category');
	const flowFlag = option(flags, '--flow');
	const labelFlag = option(flags, '--label');
	const type = transactionType(required(flags, '--type'));
	const categoryFlag = option(flags, '--category') ?? 'outros';
	const input = {
		date: required(flags, '--date'),
		description: required(flags, '--description'),
		type,
		amount: cents(required(flags, '--amount')),
		accountId: required(flags, '--account')
	};
	const destination = option(flags, '--to');
	ensureNoFlags(flags);
	const catalog = await loadCatalog(storage);
	const resolved = resolveCategoryForWrite(
		categoryFlag,
		catalog,
		input.type === 'income' || input.type === 'expense' ? input.type : undefined,
		{
			create,
			...(flowFlag !== undefined ? { flow: flowFlag } : {}),
			...(labelFlag !== undefined ? { label: labelFlag } : {})
		}
	);
	if (resolved.catalog !== catalog) {
		let transactionId = '';
		await storage.transaction(async (tx) => {
			await tx.categories.save(resolved.catalog);
			const transaction = await registerTransaction(
				tx.ledger,
				sdkClock(clock),
				sdkIds(ids),
				{
					date: input.date,
					description: input.description,
					type: input.type,
					amount: input.amount,
					category: resolved.category,
					accountId: input.accountId,
					...(destination ? { destinationAccountId: destination } : {})
				},
				resolved.catalog
			);
			transactionId = transaction.id;
		});
		reply([transactionId], { id: transactionId });
		return;
	}
	const transaction = await registerTransaction(
		storage.ledger,
		sdkClock(clock),
		sdkIds(ids),
		{
			date: input.date,
			description: input.description,
			type: input.type,
			amount: input.amount,
			category: resolved.category,
			accountId: input.accountId,
			...(destination ? { destinationAccountId: destination } : {})
		},
		resolved.catalog
	);
	reply([transaction.id], { id: transaction.id });
}

function sdkClock(clock: SystemClock) {
	return { today: () => clock.today(), now: () => clock.now() };
}

function sdkIds(ids: UuidGenerator) {
	return { newId: () => ids.newId() };
}

const COMPACT_FIELDS = ['date', 'type', 'amount', 'description', 'category'] as const;

const TRANSACTION_FIELDS = [
	'id',
	'date',
	'description',
	'type',
	'amount',
	'category',
	'accountId',
	'destinationAccountId',
	'cardId',
	'invoiceReference',
	'installment',
	'installmentGroupId',
	'createdAt',
	'balanceAfter'
] as const;

type TransactionField = (typeof TRANSACTION_FIELDS)[number];

interface ListRow {
	transaction: Transaction;
	balanceAfter?: number | null;
}

async function list(flags: string[], storage: Storage, reply: Reply): Promise<void> {
	const compact = takeBoolean(flags, '--compact');
	const withBalance = takeBoolean(flags, '--with-balance');
	const fieldsFlag = option(flags, '--fields');
	if (compact && fieldsFlag !== undefined) throw new Error('use either --compact or --fields');
	const limitFlag = option(flags, '--limit');
	const since = option(flags, '--since');
	const until = option(flags, '--until');
	if (since !== undefined && !isoDate(since)) throw new Error(`invalid date: ${since}`);
	if (until !== undefined && !isoDate(until)) throw new Error(`invalid date: ${until}`);
	const fields = compact
		? withBalance
			? [...COMPACT_FIELDS, 'balanceAfter' as const]
			: [...COMPACT_FIELDS]
		: parseFields(fieldsFlag, withBalance);
	const limit = parseLimit(limitFlag);
	const filter: { month?: number; year?: number; type?: TransactionType } = {};
	const month = option(flags, '--month');
	const year = option(flags, '--year');
	if (month !== undefined && year !== undefined) {
		filter.month = Number(month);
		filter.year = Number(year);
	}
	const type = option(flags, '--type');
	if (type) filter.type = transactionType(type);
	const text = option(flags, '--text');
	ensureNoFlags(flags);
	let rows = await listTransactions(storage.ledger, filter);
	if (text) {
		const lower = text.toLowerCase();
		rows = rows.filter(
			(row) =>
				row.description.toLowerCase().includes(lower) ||
				storageToLegacy(row.category).toLowerCase().includes(lower)
		);
	}
	if (since) rows = rows.filter((row) => row.date >= since);
	if (until) rows = rows.filter((row) => row.date <= until);
	let listRows: ListRow[];
	if (withBalance) {
		const [accounts, ledger] = await Promise.all([
			storage.ledger.listAccounts(),
			storage.ledger.listTransactions()
		]);
		const balances = balanceAfterEach(accounts, ledger);
		const position = new Map(ledger.map((row, index) => [row.id, index]));
		listRows = rows
			.map((transaction) => ({ transaction, balanceAfter: balances.get(transaction.id) ?? null }))
			.sort(
				(a, b) =>
					(position.get(a.transaction.id) ?? 0) - (position.get(b.transaction.id) ?? 0)
			);
	} else {
		listRows = rows.map((transaction) => ({ transaction }));
	}
	if (limit !== undefined) listRows = listRows.slice(0, limit);
	if (!fields) {
		reply(
			listRows.map((row) => formatTransaction(row)),
			{ transactions: listRows.map((row) => transactionData(row)) }
		);
		return;
	}
	const picked = listRows.map((row) => pickTransaction(row, fields));
	reply(
		picked.map((row) => formatPicked(row, fields)),
		{ transactions: picked }
	);
}

function parseFields(
	value: string | undefined,
	withBalance: boolean
): TransactionField[] | undefined {
	if (value === undefined) return undefined;
	const fields = value.split(',').filter((field) => field.length > 0);
	if (fields.length === 0) throw new Error('invalid field: ');
	for (const field of fields) {
		if (!TRANSACTION_FIELDS.includes(field as TransactionField)) {
			throw new Error(`invalid field: ${field}`);
		}
		if (field === 'balanceAfter' && !withBalance) {
			throw new Error('invalid balanceAfter: requires --with-balance');
		}
	}
	return fields as TransactionField[];
}

function parseLimit(value: string | undefined): number | undefined {
	if (value === undefined) return undefined;
	if (!/^[1-9]\d*$/.test(value)) throw new Error(`invalid limit: ${value}`);
	return Number(value);
}

function isoDate(value: string): boolean {
	return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function pickTransaction(
	row: ListRow,
	fields: readonly TransactionField[]
): Record<string, unknown> {
	const full = transactionData(row);
	const picked: Record<string, unknown> = {};
	for (const field of fields) picked[field] = full[field];
	return picked;
}

function formatPicked(row: Record<string, unknown>, fields: readonly string[]): string {
	return fields
		.map((field) => {
			const value = row[field];
			if (value === null || value === undefined) return '';
			if (typeof value === 'object') return JSON.stringify(value);
			return String(value);
		})
		.join(' ');
}

function transactionData(row: ListRow): {
	id: string;
	date: string;
	description: string;
	type: TransactionType;
	amount: number;
	category: string;
	accountId: string;
	destinationAccountId: string | null;
	cardId: string | null;
	invoiceReference: string | null;
	installment: Transaction['installment'] | null;
	installmentGroupId: string | null;
	createdAt: string;
	balanceAfter?: number | null;
} {
	const transaction = row.transaction;
	const data: {
		id: string;
		date: string;
		description: string;
		type: TransactionType;
		amount: number;
		category: string;
		accountId: string;
		destinationAccountId: string | null;
		cardId: string | null;
		invoiceReference: string | null;
		installment: Transaction['installment'] | null;
		installmentGroupId: string | null;
		createdAt: string;
		balanceAfter?: number | null;
	} = {
		id: transaction.id,
		date: transaction.date,
		description: transaction.description,
		type: transaction.type,
		amount: transaction.amount,
		category: storageToLegacy(transaction.category),
		accountId: transaction.accountId,
		destinationAccountId: transaction.destinationAccountId ?? null,
		cardId: transaction.cardId ?? null,
		invoiceReference: transaction.invoiceReference ?? null,
		installment: transaction.installment ?? null,
		installmentGroupId: transaction.installmentGroupId ?? null,
		createdAt: transaction.createdAt
	};
	if (row.balanceAfter !== undefined) data.balanceAfter = row.balanceAfter;
	return data;
}

function formatTransaction(row: ListRow): string {
	const { id, date, type, amount, description } = row.transaction;
	if (row.balanceAfter === undefined) return `${id} ${date} ${type} ${amount} ${description}`;
	const balance = row.balanceAfter === null ? '' : String(row.balanceAfter);
	return `${id} ${date} ${type} ${amount} ${balance} ${description}`;
}

function option(args: string[], name: string): string | undefined {
	return takeOption(args, name);
}

function required(args: string[], name: string): string {
	const value = option(args, name);
	if (value === undefined) throw new Error(`missing ${name}`);
	return value;
}

function cents(value: string): number {
	if (!/^-?\d+$/.test(value)) throw new Error(`invalid amount: ${value}`);
	return Number(value);
}
