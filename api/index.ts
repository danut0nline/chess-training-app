import { handle } from '@hono/vercel';
import { createApp } from '../server/app.ts';
import { loadConfig } from '../server/config.ts';
import { createDb } from '../server/db.ts';

const config = loadConfig();
const db = createDb(config.databaseUrl, config.databaseAuthToken);

export default handle(createApp({ db, config }));
