import { simples } from '../simples/simples';
import { ensureNoFlags, type Reply } from './output';

/**
 * Não abre o SQLite: é simulação tributária, não leitura do razão.
 */
export function runSimples(args: string[], reply: Reply): void {
	const flags = args.slice(1);
	const month = required(flags, '--month');
	if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error(`invalid month: ${month}`);
	const activityStart = option(flags, '--activity-start');
	if (activityStart !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(activityStart)) {
		throw new Error(`invalid activity-start: ${activityStart}`);
	}
	const annexFlag = option(flags, '--annex') ?? 'auto';
	if (annexFlag !== 'auto' && annexFlag !== 'iii' && annexFlag !== 'v') {
		throw new Error(`invalid annex: ${annexFlag}`);
	}
	const result = simples({
		month,
		revenueMonth: money(flags, '--revenue-month'),
		rbt12: money(flags, '--rbt12'),
		payroll12: money(flags, '--payroll12'),
		prolabore: money(flags, '--prolabore'),
		fees: optionalMoney(flags, '--fees'),
		license: optionalMoney(flags, '--license'),
		otherCosts: optionalMoney(flags, '--other-costs'),
		activityStart,
		annex: annexFlag
	});
	ensureNoFlags(flags);
	const lines = [
		`month ${result.month}`,
		`table ${result.tableYear}`,
		`start-of-activity ${result.startOfActivity}`,
		`annex ${result.annex}`,
		`factor-r ${result.factorR}`,
		`bracket ${result.bracket.index} ${result.bracket.from} ${result.bracket.to}`,
		`nominal ${result.bracket.nominal}`,
		`deduction ${result.bracket.deduction}`,
		`effective ${result.effective}`,
		`das ${result.das}`,
		`prolabore ${result.prolabore}`,
		`inss ${result.inss}`,
		`net-prolabore ${result.netProlabore}`,
		`fees ${result.fees}`,
		`license-monthly ${result.licenseMonthly}`,
		`other-costs ${result.otherCosts}`,
		`residual-profit ${result.residualProfit}`,
		`available ${result.available}`
	];
	if (result.minimumProlabore !== undefined) {
		lines.push(`minimum-prolabore ${result.minimumProlabore}`);
	}
	if (result.comparison) {
		lines.push(`compare ${result.comparison.annex} ${result.comparison.nominal} ${result.comparison.das}`);
	}
	for (const warning of result.warnings) lines.push(`warning ${warning}`);
	reply(lines, result);
}

function money(flags: string[], name: string): number {
	const value = required(flags, name);
	if (!/^\d+$/.test(value)) throw new Error(`invalid ${name}: ${value}`);
	return Number(value);
}

function optionalMoney(flags: string[], name: string): number | undefined {
	const value = option(flags, name);
	if (value === undefined) return undefined;
	if (!/^\d+$/.test(value)) throw new Error(`invalid ${name}: ${value}`);
	return Number(value);
}

function required(flags: string[], name: string): string {
	const value = option(flags, name);
	if (value === undefined) throw new Error(`missing ${name}`);
	return value;
}

function option(flags: string[], name: string): string | undefined {
	const index = flags.indexOf(name);
	if (index === -1) return undefined;
	const value = flags[index + 1];
	if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${name}`);
	flags.splice(index, 2);
	return value;
}
