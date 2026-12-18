import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, statSync } from 'node:fs';
import { openSqliteStorage, SCHEMA_VERSION, type Storage } from 'financeiro-sdk/sqlite';

export async function openStorage(file: string): Promise<Storage> {
	return openSqliteStorage({ file, onBeforeMigrate: backupBeforeMigrate });
}

function backupBeforeMigrate(file: string): void {
	if (file === ':memory:' || !existsSync(file)) return;
	let size = 0;
	try {
		size = statSync(file).size;
	} catch {
		return;
	}
	if (size === 0) return;
	let db: Database | undefined;
	try {
		db = new Database(file, { readonly: true });
		db.exec('PRAGMA busy_timeout = 5000');
		const row = db.query('PRAGMA user_version').get() as { user_version?: number } | undefined;
		const version = row?.user_version ?? 0;
		if (version < SCHEMA_VERSION) {
			const stamp = new Date().toISOString().slice(0, 10);
			copyFileSync(file, `${file}.bak-v18-${stamp}`);
		}
	} catch {
		// A falha na sonda deixa a abertura e a migração para o SDK.
	} finally {
		db?.close();
	}
}
