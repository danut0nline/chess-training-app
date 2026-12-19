// Runs the schema migrations against TURSO_DATABASE_URL (local file or Turso).
import { loadConfig } from '../server/config.ts';
import { createDb, migrate } from '../server/db.ts';

const config = loadConfig();
const db = createDb(config.databaseUrl, config.databaseAuthToken);
await migrate(db);
console.log(`Migrated ${config.databaseUrl}`);
