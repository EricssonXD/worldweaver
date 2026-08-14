import type { Database } from 'bun:sqlite';
import { runEmbeddedMigrations } from '../../src/lib/server/startup/init';

/** Use the same embedded production migrations as startup for isolated tests. */
export function applyTestMigrations(db: Database): void {
	runEmbeddedMigrations(db, `/tmp/worldweaver-test-migrations-${process.pid}`);
}
