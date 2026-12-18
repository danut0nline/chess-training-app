import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createDb, migrate } from './db.ts';

const config = loadConfig();
const db = createDb(config.databaseUrl, config.databaseAuthToken);
if (config.migrateOnStart) await migrate(db);

const app = createApp({ db, config });
serve({ fetch: app.fetch, port: Number(process.env.PORT ?? 8080) }, info =>
  console.log(`API listening on http://localhost:${info.port}`),
);
