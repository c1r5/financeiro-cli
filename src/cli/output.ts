export type Reply = (lines: string[], data: unknown) => void;

export function present(json: boolean, lines: string[], data: unknown, version?: string): void {
	if (json) {
		console.log(JSON.stringify(okEnvelope(data, version)));
		return;
	}
	for (const line of lines) console.log(line);
}

export function okEnvelope(data: unknown, version?: string): { ok: true; version?: string; data: unknown } {
	if (version) return { ok: true, version, data };
	return { ok: true, data };
}

export function fail(json: boolean, error: unknown): number {
	const message = error instanceof Error ? error.message : 'unknown error';
	if (json) {
		console.log(JSON.stringify({ ok: false, error: { code: errorCode(message), message } }));
		return 1;
	}
	console.error(message);
	return 1;
}

export function errorCode(message: string): string {
	if (message === 'idempotency_conflict') return 'idempotency_conflict';
	if (message === 'installments_blocked') return 'installments_blocked';
	if (message.startsWith('storage_schema_older')) return 'storage_schema_older';
	if (message.startsWith('storage_schema_newer')) return 'storage_schema_newer';
	if (message === 'nothing to update' || message === 'duplicate fund name' || message === 'duplicate debt name' || message === 'budget_below_minimum') return 'invalid_value';
	if (message.startsWith('skill already installed')) return 'already_installed';
	if (message.startsWith('unknown skill: ')) return 'not_found';
	if (message.startsWith('missing value for ')) return 'missing_value';
	if (message.startsWith('missing ')) return 'missing_flag';
	if (
		/^unknown (command|card command|forecast command|projection command|division command|debt command|debt plan command|reserve command|reserve target command|budget command|budget rollover command|recurring command|category command|fund command|networth command|networth asset command|close command|runway command)\b/.test(
			message
		)
	) {
		return 'unknown_command';
	}
	if (/^category .*(already exists|is builtin|is in use)/.test(message)) return 'conflict';
	if (
		message.startsWith('no_base_budget: ') ||
		message.startsWith('invalid cycle:')
	) return 'invalid_value';
	if (
		/^unknown (card|forecast|recurring|budget|category|fund|debt plan|reserve target|reserve account|asset|networth snapshot|close): /.test(message) ||
		message === 'no active debts' ||
		message.startsWith('unknown rollover: ') ||
		message.startsWith('nothing to sweep: ')
	) return 'not_found';
	if (
		message.startsWith('unknown ') ||
		message.startsWith('invalid ') ||
		message === 'future payment date' ||
		message.startsWith('use either ') ||
		message.startsWith('no occurrence') ||
		message.includes('only for')
	) {
		return 'invalid_value';
	}
	return 'unknown_error';
}

export function takeBoolean(args: string[], name: string): boolean {
	let found = false;
	for (let index = args.length - 1; index >= 0; index--) {
		if (args[index] !== name) continue;
		args.splice(index, 1);
		found = true;
	}
	return found;
}

export function takeOption(args: string[], name: string): string | undefined {
	const index = args.indexOf(name);
	if (index === -1) return undefined;
	const value = args[index + 1];
	if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${name}`);
	args.splice(index, 2);
	return value;
}

export function requireOption(args: string[], name: string): string {
	const value = takeOption(args, name);
	if (value === undefined) throw new Error(`missing ${name}`);
	return value;
}

export function ensureNoFlags(args: string[]): void {
	if (args.length > 0) throw new Error(`invalid option: ${args[0]}`);
}
