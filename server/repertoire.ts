import { Hono } from 'hono';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { requireUser, type Env } from './middleware.ts';
import type { RepertoireColor, RepertoireGeneration, RepertoireSettings } from '../shared/repertoire.ts';
import { StudyError } from './repertoireRemote.ts';
import { getStudyReceipt, listStudyReceipts, withStudyService } from './repertoireStudies.ts';
import { generateRepertoire } from './repertoireGeneration.ts';
import { maintainNotes } from './repertoireNotes.ts';
import { getGeneratedPgn, listGeneratedPgn } from './repertoireDownloads.ts';

export function repertoireRoutes({
  db,
  config,
  fetch,
}: {
  db: Db;
  config: Config;
  fetch: typeof globalThis.fetch;
}): Hono<Env> {
  const app = new Hono<Env>();
  app.use('*', requireUser(db));
  app.onError((error, c) => {
    if (error instanceof StudyError) return c.json({ error: error.message, code: error.code }, error.status);
    return c.json(
      { error: 'Study operation unavailable. Check operation receipts before retrying.', code: 'remote' },
      502,
    );
  });
  const color = (value: unknown): RepertoireColor => {
    if (value !== 'white' && value !== 'black')
      throw new StudyError('Choose White or Black.', 'invalid', 400);
    return value;
  };
  const text = (value: unknown): string => {
    if (typeof value !== 'string') throw new StudyError('Missing string field.', 'invalid', 400);
    return value;
  };
  app.get('/', c =>
    withStudyService(db, config, fetch, c.get('user').id, async service => c.json(await service.display())),
  );
  app.get('/operations', async c => c.json(await listStudyReceipts(db, c.get('user').id)));
  app.get('/generated-pgn', async c => {
    c.header('Cache-Control', 'private, no-store');
    return c.json(await listGeneratedPgn(db, c.get('user').id));
  });
  app.get('/generated-pgn/:color', async c => {
    const selectedColor = color(c.req.param('color'));
    const pgn = await getGeneratedPgn(db, c.get('user').id, selectedColor);
    c.header('Cache-Control', 'private, no-store');
    if (!pgn) return c.json({ error: 'No generated PGN is available for this color.' }, 404);
    c.header('Content-Type', 'application/x-chess-pgn; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="chess-training-${selectedColor}-generated.pgn"`);
    c.header('X-Content-Type-Options', 'nosniff');
    return c.body(pgn);
  });
  app.get('/generation', async c => {
    const userId = c.get('user').id;
    const rows = await db.execute<{ summary: string }>({
      sql: 'SELECT summary FROM repertoire_generation_receipts WHERE user_id = ?',
      args: [userId],
    });
    if (!rows.rows[0]) return c.json(null);
    const summary = JSON.parse(rows.rows[0].summary) as RepertoireGeneration;
    for (const coverage of summary.coverage) {
      if (coverage.publication)
        coverage.publication =
          (await getStudyReceipt(db, userId, coverage.publication.id)) ?? coverage.publication;
    }
    return c.json(summary);
  });
  app.put('/settings', async c => {
    const body = await c.req.json<RepertoireSettings>().catch(() => null);
    if (!body) return c.json({ error: 'Invalid JSON body.' }, 400);
    return withStudyService(db, config, fetch, c.get('user').id, async service =>
      c.json(await service.saveSettings(body)),
    );
  });
  app.post('/studies', async c => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || Array.isArray(body)) return c.json({ error: 'Invalid JSON body.' }, 400);
    const selectedColor = color(body.color);
    const operationId = text(body.operationId);
    return withStudyService(db, config, fetch, c.get('user').id, async service =>
      c.json(await service.create(selectedColor, operationId)),
    );
  });
  app.post('/generate', async c => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || Array.isArray(body)) return c.json({ error: 'Invalid JSON body.' }, 400);
    const operationId = text(body.operationId);
    return withStudyService(db, config, fetch, c.get('user').id, async service =>
      c.json(await generateRepertoire(service, operationId)),
    );
  });
  app.post('/notes/refresh', c =>
    withStudyService(db, config, fetch, c.get('user').id, async service =>
      c.json(await maintainNotes(service)),
    ),
  );
  app.post('/reconcile/:id', c =>
    withStudyService(db, config, fetch, c.get('user').id, async service =>
      c.json(await service.reconcile(c.req.param('id'))),
    ),
  );
  app.post('/undo/:id', async c => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || Array.isArray(body)) return c.json({ error: 'Invalid JSON body.' }, 400);
    const operationId = text(body.operationId);
    return withStudyService(db, config, fetch, c.get('user').id, async service =>
      c.json(await service.undo(c.req.param('id'), operationId)),
    );
  });
  // Mutations are service contracts for generation/repair, not a local PGN editor.
  return app;
}
