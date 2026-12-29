import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, statSync } from 'node:fs';
import { openSqliteStorage, SCHEMA_VERSION, type Storage } from 'financeiro-sdk/sqlite';

/**
 * Abertura de escrita direta, usada pelos testes e pela migração explícita.
 * Os comandos normais passam por `openReadStorage` ou `openWriteStorage`.
 */
export async function openStorage(file: string): Promise<Storage> {
	return openSqliteStorage({ file, onBeforeMigrate: backupBeforeMigrate });
}

/**
 * Comandos de leitura abrem o arquivo existente em modo somente leitura, sem
 * migrar e sem alterar bytes, mtime ou `user_version`. Arquivo ausente continua
 * sendo inicializado vazio para manter o contrato de primeira leitura.
 */
export async function openReadStorage(file: string): Promise<Storage> {
	if (file === ':memory:' || !existsSync(file)) return openStorage(file);
	try {
		return await openSqliteStorage({ file, readOnly: true });
	} catch (error) {
		throw withMigrationGuidance(error);
	}
}

/**
 * Comandos de escrita só abrem o banco depois de conferir que o esquema já está
 * na versão deste build. Migração é um comando explícito (`financeiro migrate`).
 */
export async function openWriteStorage(file: string): Promise<Storage> {
	if (file !== ':memory:' && existsSync(file)) {
		try {
			const probe = await openSqliteStorage({ file, readOnly: true });
			await probe.close();
		} catch (error) {
			throw withMigrationGuidance(error);
		}
	}
	return openStorage(file);
}

function withMigrationGuidance(error: unknown): unknown {
	if (!(error instanceof Error)) return error;
	const code = (error as Error & { code?: string }).code;
	if (code !== 'storage_schema_older') return error;
	return new Error(`${error.message}; rode financeiro migrate para migrar (com backup)`);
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
