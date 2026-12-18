import {
	amountOnDay,
	applyToSeries,
	excludeOccurrence,
	markDayPaid,
	registerTransaction,
	setDayAmount,
	type Forecast
} from 'financeiro-sdk';
import type { Storage } from 'financeiro-sdk/sqlite';
import { loadCatalog, resolveCategoryForWrite } from '../categories/catalog';
import { storageToLegacy } from '../categories/labels';
import type { SystemClock } from '../system-clock';
import type { UuidGenerator } from '../uuid-generator';
import type { Reply } from './output';
import { takeBoolean } from './output';
import { recordLines } from './record';
import { flowType, forecastFrequency } from './vocabulary';

export async function runForecast(
	args: string[],
	storage: Storage,
	clock: SystemClock,
	ids: UuidGenerator,
	reply: Reply
): Promise<void> {
	const action = args[1];
	const flags = args.slice(2);
	if (action === 'list') {
		const withPaidOn = takeBoolean(flags, '--with-paid-on');
		const listed = (await storage.forecasts.list()).map((forecast) =>
			forecastData(forecast, withPaidOn)
		);
		reply(recordLines(listed), { forecasts: listed });
		return;
	}
	if (action === 'add') {
		const create = takeBoolean(flags, '--create-category');
		const flowFlag = option(flags, '--flow');
		const labelFlag = option(flags, '--label');
		const frequency = forecastFrequency(required(flags, '--frequency'));
		const weekdays = option(flags, '--weekdays');
		const days = weekdays === undefined ? undefined : parseWeekdays(weekdays);
		if (frequency === 'daily' && (!days || days.length === 0)) {
			throw new Error('missing --weekdays');
		}
		const until = option(flags, '--until');
		const type = flowType(required(flags, '--type'));
		const catalog = await loadCatalog(storage);
		const resolved = resolveCategoryForWrite(
			required(flags, '--category'),
			catalog,
			type,
			{
				create,
				...(flowFlag !== undefined ? { flow: flowFlag } : {}),
				...(labelFlag !== undefined ? { label: labelFlag } : {})
			}
		);
		const forecast: Forecast = {
			id: ids.newId(),
			name: required(flags, '--name'),
			amount: cents(required(flags, '--amount')),
			type,
			frequency,
			date: required(flags, '--date'),
			category: resolved.category,
			accountId: required(flags, '--account'),
			statusByDay: {},
			paymentsByDay: {},
			amountsByDay: {},
			excludedDates: []
		};
		if (days !== undefined) forecast.weekdays = days;
		if (until !== undefined) forecast.endsOn = until;
		if (resolved.catalog !== catalog) {
			await storage.transaction(async (tx) => {
				await tx.categories.save(resolved.catalog);
				await tx.forecasts.save(forecast);
			});
		} else {
			await storage.forecasts.save(forecast);
		}
		reply([forecast.id], { id: forecast.id });
		return;
	}
	if (action === 'exclude') {
		const forecast = await findForecast(storage, required(flags, '--id'));
		await storage.forecasts.save(excludeOccurrence(forecast, required(flags, '--date')));
		reply([], { id: forecast.id });
		return;
	}
	if (action === 'pay') {
		const forecast = await findForecast(storage, required(flags, '--id'));
		if (forecast.frequency !== 'daily') throw new Error('forecast pay is only for a daily series');
		const occurrence = required(flags, '--date');
		const paidOnFlag = option(flags, '--paid-on');
		const today = clock.today();
		const paidOn =
			paidOnFlag === undefined
				? occurrence
				: validatePaymentDate(paidOnFlag, today, forecast.date);
		const amount = amountOnDay(forecast, occurrence);
		const catalog = await loadCatalog(storage);
		const transaction = await registerTransaction(
			storage.ledger,
			sdkClock(clock),
			sdkIds(ids),
			{
				date: paidOn,
				description: forecast.name,
				type: forecast.type,
				amount,
				category: forecast.category ?? 'other',
				accountId: option(flags, '--account') ?? forecast.accountId ?? ''
			},
			catalog
		);
		await storage.forecasts.save(
			markDayPaid(forecast, occurrence, transaction.id, paidOn, amount, today)
		);
		reply([transaction.id], {
			id: transaction.id,
			date: paidOn,
			occurrenceDate: occurrence,
			paidOn
		});
		return;
	}
	if (action === 'edit') {
		const forecast = await findForecast(storage, required(flags, '--id'));
		const amount = cents(required(flags, '--amount'));
		const all = hasFlag(flags, '--all');
		const date = option(flags, '--date');
		if (all && date) throw new Error('use either --date or --all');
		if (all) {
			await storage.forecasts.save(applyToSeries(forecast, { ...forecast, amount }));
			reply([], { id: forecast.id });
			return;
		}
		if (!date) throw new Error('missing --date');
		if (forecast.frequency !== 'daily') {
			throw new Error('a per-day amount is only for a daily series');
		}
		await storage.forecasts.save(setDayAmount(forecast, date, amount));
		reply([], { id: forecast.id });
		return;
	}
	throw new Error(`unknown forecast command: ${action}`);
}

async function findForecast(storage: Storage, id: string): Promise<Forecast> {
	const forecast = await storage.forecasts.find(id);
	if (!forecast) throw new Error(`unknown forecast: ${id}`);
	return forecast;
}

function forecastData(forecast: Forecast, withPaidOn: boolean): Record<string, unknown> {
	const data: Record<string, unknown> = {
		id: forecast.id,
		name: forecast.name,
		amount: forecast.amount,
		type: forecast.type,
		frequency: forecast.frequency,
		weekdays: forecast.weekdays ?? null,
		endsOn: forecast.endsOn ?? null,
		statusByDay: forecast.statusByDay ?? {},
		paymentsByDay: forecast.paymentsByDay ?? {},
		amountsByDay: forecast.amountsByDay ?? {},
		excluded: forecast.excludedDates ?? [],
		date: forecast.date,
		category: storageToLegacy(forecast.category ?? ''),
		accountId: forecast.accountId ?? ''
	};
	if (withPaidOn) data.paidOnByDay = forecast.paidOnByDay ?? {};
	return data;
}

function validatePaymentDate(value: string, today: string, notBefore: string): string {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(`invalid date: ${value}`);
	if (value > today) throw new Error('future payment date');
	if (value < notBefore) throw new Error(`invalid date: ${value}`);
	return value;
}

function parseWeekdays(value: string): number[] {
	const days = value.split(',').filter((part) => part !== '');
	if (days.length === 0) throw new Error('invalid weekdays');
	return days.map((part) => {
		if (!/^[0-6]$/.test(part)) throw new Error(`invalid weekday: ${part}`);
		return Number(part);
	});
}

function hasFlag(args: string[], name: string): boolean {
	return args.includes(name);
}

function option(args: string[], name: string): string | undefined {
	const index = args.indexOf(name);
	if (index === -1) return undefined;
	const value = args[index + 1];
	if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${name}`);
	return value;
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

function sdkClock(clock: SystemClock) {
	return { today: () => clock.today(), now: () => clock.now() };
}

function sdkIds(ids: UuidGenerator) {
	return { newId: () => ids.newId() };
}
