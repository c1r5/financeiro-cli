import type { Storage } from 'financeiro-sdk/sqlite';
import {
	flatOrDefault,
	toSdkSettings,
	validateFlatSettings,
	type InstallmentPolicy,
	type Settings
} from '../settings';

export function formatSettings(settings: Settings): string[] {
	return [
		`currency ${settings.currency}`,
		`general ${settings.general}`,
		`debts ${settings.debts}`,
		`reserve ${settings.reserve}`,
		`margin ${settings.safetyMargin}`,
		`installments ${settings.installments}`
	];
}

export async function showSettings(storage: Storage): Promise<Settings> {
	return flatOrDefault(await storage.settings.read());
}

export async function updateSettings(storage: Storage, flags: string[]): Promise<Settings> {
	const current = await showSettings(storage);
	const next: Settings = {
		currency: option(flags, '--currency') ?? current.currency,
		general: numberOption(flags, '--general') ?? current.general,
		debts: numberOption(flags, '--debts') ?? current.debts,
		reserve: numberOption(flags, '--reserve') ?? current.reserve,
		safetyMargin: numberOption(flags, '--margin') ?? current.safetyMargin,
		installments: installmentOption(option(flags, '--installments')) ?? current.installments ?? 'block'
	};
	const checked = validateFlatSettings(next);
	await storage.settings.save(toSdkSettings(checked));
	return checked;
}

function option(args: string[], name: string): string | undefined {
	const index = args.indexOf(name);
	if (index === -1) return undefined;
	const value = args[index + 1];
	if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${name}`);
	return value;
}

function numberOption(args: string[], name: string): number | undefined {
	const value = option(args, name);
	if (value === undefined) return undefined;
	if (!/^-?\d+$/.test(value)) throw new Error(`invalid number: ${value}`);
	return Number(value);
}

function installmentOption(value: string | undefined): InstallmentPolicy | undefined {
	if (value === undefined) return undefined;
	if (value === 'warn' || value === 'block') return value;
	throw new Error(`invalid installments: ${value}`);
}
