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
import { legacyToStorage, storageToLegacy } from '../categories/labels';
import type { SystemClock } from '../system-clock';
import type { UuidGenerator } from '../uuid-generator';
import type { Reply } from './output';
import { recordLines } from './record';
import { flowType, forecastFrequency, transactionCategory } from './vocabulary';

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
		const listed = (await storage.forecasts.list()).map(forecastData);
		reply(recordLines(listed), { forecasts: listed });
		return;
	}
	if (action === 'add') {
		const frequency = forecastFrequency(required(flags, '--frequency'));
		const weekdays = option(flags, '--weekdays');
		const days = weekdays === undefined ? undefined : parseWeekdays(weekdays);
		if (frequency === 'daily' && (!days || days.length === 0)) {
			throw new Error('missing --weekdays');
		}
		const until = option(flags, '--until');
		const forecast: Forecast = {
			id: ids.newId(),
			name: required(flags, '--name'),
			amount: cents(required(flags, '--amount')),
			type: flowType(required(flags, '--type')),
			frequency,
			date: required(flags, '--date'),
			category: legacyToStorage(transactionCategory(required(flags, '--category'))),
			accountId: required(flags, '--account'),
			statusByDay: {},
			paymentsByDay: {},
			amountsByDay: {},
			excludedDates: []
		};
		if (days !== undefined) forecast.weekdays = days;
		if (until !== undefined) forecast.endsOn = until;
		await storage.forecasts.save(forecast);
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
		const date = required(flags, '--date');
		const amount = amountOnDay(forecast, date);
		const transaction = await registerTransaction(
			storage.ledger,
			sdkClock(clock),
			sdkIds(ids),
			{
				date,
				description: forecast.name,
				type: forecast.type,
				amount,
				category: forecast.category ?? 'other',
				accountId: option(flags, '--account') ?? forecast.accountId ?? ''
			}
		);
		const paidOn = date < forecast.date ? forecast.date : date;
		const today = clock.today();
		await storage.forecasts.save(
			markDayPaid(
				forecast,
				date,
				transaction.id,
				paidOn,
				amount,
				paidOn > today ? paidOn : today
			)
		);
		reply([transaction.id], { id: transaction.id });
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

function forecastData(forecast: Forecast): Record<string, unknown> {
	return {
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
