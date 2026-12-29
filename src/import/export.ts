import { existsSync, writeFileSync } from 'node:fs';
import type {
	Account as SdkAccount,
	Card as SdkCard,
	Forecast as SdkForecast,
	Recurring as SdkRecurring,
	Transaction as SdkTransaction
} from 'financeiro-sdk';
import { storageToLegacy } from '../categories/labels';
import type { Account, Card, Forecast, Recurring, RecurringStatus, Transaction } from '../model';
import { defaultSettings, fromSdkSettings, type Settings } from '../settings';
import { openReadStorage } from '../storage';

export const EXPORT_VERSION = 18;

export interface ExportCounts {
	accounts: number;
	cards: number;
	transactions: number;
	recurrings: number;
	forecasts: number;
}

export interface ExportResult {
	path: string;
	version: number;
	counts: ExportCounts;
}

export async function exportLedger(file: string, target: string, force: boolean): Promise<ExportResult> {
	if (!force && existsSync(target)) throw new Error('invalid export path: exists');
	const snapshot = await readLedger(file);
	const body = {
		configuracao: configuracao(snapshot.settings),
		contas: snapshot.accounts.map(conta),
		transacoes: snapshot.transactions.map(transacao),
		cartoes: snapshot.cards.map(cartao),
		recorrentes: snapshot.recurrings.map(recorrente),
		historicoSimulacoes: snapshot.forecasts.map(simulacao),
		versao: EXPORT_VERSION
	};
	try {
		writeFileSync(target, `${JSON.stringify(body, null, 2)}\n`);
	} catch {
		throw new Error(`invalid export path: ${target}`);
	}
	return {
		path: target,
		version: EXPORT_VERSION,
		counts: {
			accounts: snapshot.accounts.length,
			cards: snapshot.cards.length,
			transactions: snapshot.transactions.length,
			recurrings: snapshot.recurrings.length,
			forecasts: snapshot.forecasts.length
		}
	};
}

function configuracao(settings: Settings): Record<string, unknown> {
	return {
		moeda: settings.currency,
		divisao: {
			geral: settings.general,
			dividas: settings.debts,
			reserva: settings.reserve
		},
		margemSeguranca: settings.safetyMargin
	};
}

function conta(account: Account): Record<string, unknown> {
	return keep({
		id: account.id,
		tipo: account.type === 'checking' ? 'corrente' : 'poupanca',
		nome: account.name,
		descricao: account.description,
		saldoInicial: account.openingBalance,
		ativa: account.active,
		contaVinculadaId: account.linkedAccountId,
		categoria: account.category === 'goal' ? 'objetivo' : account.category === 'reserve' ? 'reserva' : undefined,
		criadoEm: account.createdAt
	});
}

function transacao(transaction: Transaction): Record<string, unknown> {
	return keep({
		id: transaction.id,
		data: transaction.date,
		descricao: transaction.description,
		tipo: tipoTransacao(transaction.type),
		valor: transaction.amount,
		categoria: transaction.category,
		contaId: transaction.accountId,
		contaDestinoId: transaction.destinationAccountId,
		cartaoId: transaction.cardId,
		faturaReferencia: transaction.invoiceReference,
		parcela: transaction.installment
			? { atual: transaction.installment.current, total: transaction.installment.total }
			: undefined,
		grupoParcelamentoId: transaction.installmentGroupId,
		criadoEm: transaction.createdAt
	});
}

function cartao(card: Card): Record<string, unknown> {
	return {
		id: card.id,
		nome: card.name,
		limite: card.limit,
		diaFechamento: card.closingDay,
		diaVencimento: card.dueDay,
		cor: card.color,
		ativo: card.active,
		criadoEm: card.createdAt
	};
}

function recorrente(recurring: Recurring): Record<string, unknown> {
	return keep({
		id: recurring.id,
		nome: recurring.name,
		categoria: recurring.category,
		tipo: recurring.type === 'income' ? 'entrada' : 'saida',
		valorEsperado: recurring.expectedAmount,
		diaVencimento: recurring.dueDay,
		dataInicio: recurring.startsOn,
		dataFim: recurring.endsOn,
		contaId: recurring.accountId,
		cartaoId: recurring.cardId,
		ativa: recurring.active,
		statusPorMes: mapStatus(recurring.statusByMonth),
		pagamentosPorMes: recurring.paymentsByMonth,
		criadoEm: recurring.createdAt
	});
}

function simulacao(forecast: Forecast): Record<string, unknown> {
	const statusPorDia: Record<string, string> = {};
	for (const [day, status] of Object.entries(forecast.statusByDay)) {
		if (status === 'paid') statusPorDia[day] = 'paga';
	}
	return keep({
		id: forecast.id,
		nome: forecast.name,
		valor: forecast.amount,
		tipo: forecast.type === 'income' ? 'entrada' : 'saida',
		frequencia: frequencia(forecast.frequency),
		diasSemana: forecast.weekdays,
		dataFim: forecast.endsOn,
		statusPorDia,
		pagamentosPorDia: forecast.paymentsByDay,
		valoresPorDia: forecast.amountsByDay,
		ocorrenciasExcluidas: forecast.excluded,
		data: forecast.date,
		categoria: forecast.category
	});
}

function mapStatus(status: Record<string, string>): Record<string, string> {
	const mapped: Record<string, string> = {};
	for (const [month, value] of Object.entries(status)) {
		mapped[month] = value === 'paid' ? 'paga' : 'prevista';
	}
	return mapped;
}

function tipoTransacao(type: Transaction['type']): string {
	if (type === 'income') return 'entrada';
	if (type === 'expense') return 'saida';
	if (type === 'transfer') return 'transferencia';
	if (type === 'card-expense') return 'gasto-cartao';
	return 'pagamento-fatura';
}

function frequencia(frequency: Forecast['frequency']): string {
	if (frequency === 'once') return 'pontual';
	if (frequency === 'daily') return 'diario';
	return 'mensal';
}

function keep(record: Record<string, unknown>): Record<string, unknown> {
	const kept: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(record)) {
		if (value === undefined || value === null) continue;
		if (Array.isArray(value) && value.length === 0) continue;
		if (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0) continue;
		kept[key] = value;
	}
	return kept;
}

async function readLedger(file: string): Promise<{
	settings: Settings;
	accounts: Account[];
	cards: Card[];
	transactions: Transaction[];
	recurrings: Recurring[];
	forecasts: Forecast[];
}> {
	if (!existsSync(file)) {
		return {
			settings: { ...defaultSettings },
			accounts: [],
			cards: [],
			transactions: [],
			recurrings: [],
			forecasts: []
		};
	}
	const storage = await openReadStorage(file);
	try {
		const settings = await storage.settings.read();
		const accounts = await storage.ledger.listAccounts();
		const cards = await storage.cards.list();
		const transactions = await storage.ledger.listTransactions();
		const recurrings = await storage.recurrings.list();
		const forecasts = await storage.forecasts.list();
		return {
			settings: settings ? fromSdkSettings(settings) : { ...defaultSettings },
			accounts: accounts.map(fromSdkAccount),
			cards: cards.map(fromSdkCard),
			transactions: transactions.map(fromSdkTransaction),
			recurrings: recurrings.map(fromSdkRecurring),
			forecasts: forecasts.map(fromSdkForecast)
		};
	} finally {
		await storage.close();
	}
}

function fromSdkAccount(account: SdkAccount): Account {
	return {
		id: account.id,
		type: account.type,
		name: account.name,
		description: account.description,
		openingBalance: account.openingBalance,
		active: account.active,
		createdAt: account.createdAt,
		...(account.linkedAccountId !== undefined ? { linkedAccountId: account.linkedAccountId } : {}),
		...(account.category !== undefined ? { category: account.category } : {})
	};
}

function fromSdkCard(card: SdkCard): Card {
	return {
		id: card.id,
		name: card.name,
		limit: card.limit,
		closingDay: card.closingDay,
		dueDay: card.dueDay,
		color: card.color,
		active: card.active,
		createdAt: card.createdAt
	};
}

function fromSdkTransaction(transaction: SdkTransaction): Transaction {
	return {
		id: transaction.id,
		date: transaction.date,
		description: transaction.description,
		type: transaction.type,
		amount: transaction.amount,
		category: storageToLegacy(transaction.category),
		accountId: transaction.accountId,
		createdAt: transaction.createdAt,
		...(transaction.destinationAccountId !== undefined
			? { destinationAccountId: transaction.destinationAccountId }
			: {}),
		...(transaction.cardId !== undefined ? { cardId: transaction.cardId } : {}),
		...(transaction.invoiceReference !== undefined
			? { invoiceReference: transaction.invoiceReference }
			: {}),
		...(transaction.installment !== undefined ? { installment: transaction.installment } : {}),
		...(transaction.installmentGroupId !== undefined
			? { installmentGroupId: transaction.installmentGroupId }
			: {})
	};
}

function fromSdkRecurring(recurring: SdkRecurring): Recurring {
	const statusByMonth: Record<string, RecurringStatus> = {};
	for (const [month, status] of Object.entries(recurring.statusByMonth)) {
		statusByMonth[month] = status === 'paid' ? 'paid' : 'expected';
	}
	return {
		id: recurring.id,
		name: recurring.name,
		category: storageToLegacy(recurring.category),
		type: recurring.type,
		expectedAmount: recurring.expectedAmount,
		dueDay: recurring.dueDay,
		startsOn: recurring.startsOn,
		accountId: recurring.accountId,
		active: recurring.active,
		statusByMonth,
		paymentsByMonth: recurring.paymentsByMonth ?? {},
		createdAt: recurring.createdAt,
		...(recurring.endsOn !== undefined ? { endsOn: recurring.endsOn } : {}),
		...(recurring.cardId !== undefined ? { cardId: recurring.cardId } : {})
	};
}

function fromSdkForecast(forecast: SdkForecast): Forecast {
	return {
		id: forecast.id,
		name: forecast.name,
		amount: forecast.amount,
		type: forecast.type,
		frequency: forecast.frequency,
		statusByDay: forecast.statusByDay ?? {},
		paymentsByDay: forecast.paymentsByDay ?? {},
		amountsByDay: forecast.amountsByDay ?? {},
		excluded: forecast.excludedDates ?? [],
		date: forecast.date,
		category: storageToLegacy(forecast.category ?? ''),
		accountId: forecast.accountId ?? '',
		...(forecast.weekdays !== undefined ? { weekdays: forecast.weekdays } : {}),
		...(forecast.endsOn !== undefined ? { endsOn: forecast.endsOn } : {})
	};
}
