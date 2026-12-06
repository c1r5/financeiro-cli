import type { Database } from 'bun:sqlite';
import { openDatabase } from '../db/open';
import { ensureSchema } from '../db/schema';
import type { CategoryBudget } from '../model';

interface BudgetRow {
	category: string;
	amount: number;
	updated_at: string;
}

export class BudgetRepository {
	private readonly db: Database;

	constructor(file: string) {
		this.db = openDatabase(file);
		ensureSchema(this.db);
	}

	list(): CategoryBudget[] {
		return this.db
			.query<BudgetRow, []>('SELECT * FROM category_budgets ORDER BY category')
			.all()
			.map(fromRow);
	}

	find(category: string): CategoryBudget | undefined {
		const row = this.db
			.query<BudgetRow, [string]>('SELECT * FROM category_budgets WHERE category = ?')
			.get(category);
		return row ? fromRow(row) : undefined;
	}

	save(budget: CategoryBudget): void {
		this.db
			.query(
				`INSERT INTO category_budgets (category, amount, updated_at)
				VALUES (?, ?, ?)
				ON CONFLICT(category) DO UPDATE SET
					amount = excluded.amount,
					updated_at = excluded.updated_at`
			)
			.run(budget.category, budget.amount, budget.updatedAt);
	}

	remove(category: string): void {
		this.db.query('DELETE FROM category_budgets WHERE category = ?').run(category);
	}

	close(): void {
		this.db.close();
	}
}

function fromRow(row: BudgetRow): CategoryBudget {
	return { category: row.category, amount: row.amount, updatedAt: row.updated_at };
}
