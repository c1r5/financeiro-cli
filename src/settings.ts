import {
	DomainError,
	validateSettings as validateSdkSettings,
	type Settings as SdkSettings
} from 'financeiro-sdk';

export type InstallmentPolicy = 'warn' | 'block';

export interface Settings {
	currency: string;
	general: number;
	debts: number;
	reserve: number;
	safetyMargin: number;
	installments?: InstallmentPolicy;
}

export const defaultSettings: Settings = {
	currency: 'BRL',
	general: 70,
	debts: 20,
	reserve: 10,
	safetyMargin: 10000,
	installments: 'block'
};

export function toSdkSettings(settings: Settings): SdkSettings {
	return {
		currency: settings.currency,
		split: {
			general: settings.general,
			debts: settings.debts,
			reserve: settings.reserve
		},
		safetyMargin: settings.safetyMargin,
		installments: settings.installments ?? 'block'
	};
}

export function fromSdkSettings(settings: SdkSettings): Settings {
	return {
		currency: settings.currency,
		general: settings.split.general,
		debts: settings.split.debts,
		reserve: settings.split.reserve,
		safetyMargin: settings.safetyMargin,
		installments: settings.installments
	};
}

export function validateFlatSettings(settings: Settings): Settings {
	try {
		return fromSdkSettings(validateSdkSettings(toSdkSettings(settings)));
	} catch (error) {
		if (error instanceof DomainError && error.code === 'settings_sum_invalid') {
			throw new Error('divisao_invalida');
		}
		throw error;
	}
}

export function flatOrDefault(settings: SdkSettings | null): Settings {
	return settings ? fromSdkSettings(settings) : { ...defaultSettings };
}
