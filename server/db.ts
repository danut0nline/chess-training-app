import { createClient, type Client } from '@libsql/client';
import { SCHEMA } from './schema.ts';

export type Db = Client;

export function createDb(url: string, authToken?: string): Db {
  return createClient({ url, authToken });
}

export async function migrate(db: Db): Promise<void> {
  for (const statement of SCHEMA) await db.execute(statement);
}
