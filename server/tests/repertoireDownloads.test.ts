// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import { getGeneratedPgn, saveGeneratedPgn } from '../repertoireDownloads.ts';
import { parsePgn } from '../repertoirePgn.ts';
import { createSession } from '../sessions.ts';
import { createTestDb } from './helpers/testDb.ts';

describe('generated repertoire downloads', () => {
  it('serves private multi-chapter snapshots with truthful metadata and correct orientation', async () => {
    const db = await createTestDb();
    for (const user of ['alice', 'bob'])
      await db.execute({
        sql: 'INSERT INTO users (id, username, created_at, updated_at) VALUES (?, ?, ?, ?)',
        args: [user, user, Date.now(), Date.now()],
      });
    const roots = [
      parsePgn('1. e4 { Generated note } (1. d4 d5) e5 *')[0]!.root,
      parsePgn('1. c4 e5 *')[0]!.root,
    ];
    await saveGeneratedPgn(db, 'alice', 'black', roots, false);
    const config = loadConfig({ COOKIE_SECURE: 'false' });
    const app = createApp({ db, config, fetch: globalThis.fetch });
    const alice = `liu_session=${await createSession(db, 'alice', 60000)}`;
    const bob = `liu_session=${await createSession(db, 'bob', 60000)}`;

    expect((await app.request('/api/repertoire/generated-pgn/black')).status).toBe(401);
    expect(
      (await app.request('/api/repertoire/generated-pgn/black', { headers: { Cookie: bob } })).status,
    ).toBe(404);
    const metadata = await app.request('/api/repertoire/generated-pgn', { headers: { Cookie: alice } });
    expect(await metadata.json()).toMatchObject([{ color: 'black', complete: false }]);
    expect(metadata.headers.get('cache-control')).toContain('no-store');

    const response = await app.request('/api/repertoire/generated-pgn/black', { headers: { Cookie: alice } });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/x-chess-pgn');
    expect(response.headers.get('content-disposition')).toContain('chess-training-black-generated.pgn');
    expect(response.headers.get('cache-control')).toContain('no-store');
    const chapters = parsePgn(await response.text());
    expect(chapters).toHaveLength(2);
    expect(chapters.map(chapter => chapter.tags.ChapterName)).toEqual(['Chapter 1', 'Chapter 2']);
    expect(chapters[0]!.tags.Orientation).toBe('black');
    expect(chapters[0]!.tags.ChapterURL).toBeUndefined();
    expect(chapters[0]!.root.children[0]!.comments).toContain('Generated note');
    expect(chapters[0]!.root.children.map(child => child.san)).toEqual(['e4', 'd4']);
  });

  it('keeps the previous snapshot when a replacement exceeds the download limit', async () => {
    const db = await createTestDb();
    await db.execute({
      sql: 'INSERT INTO users (id, username, created_at, updated_at) VALUES (?, ?, ?, ?)',
      args: ['alice', 'alice', Date.now(), Date.now()],
    });
    const root = parsePgn('1. e4 e5 *')[0]!.root;
    await saveGeneratedPgn(db, 'alice', 'white', [root], true);
    const previous = await getGeneratedPgn(db, 'alice', 'white');
    expect(parsePgn(previous!)[0]!.tags.Orientation).toBe('white');
    root.comments.push('x'.repeat(512 * 1024));
    await expect(saveGeneratedPgn(db, 'alice', 'white', [root], false)).rejects.toThrow('512 KiB');
    expect(await getGeneratedPgn(db, 'alice', 'white')).toBe(previous);
    root.comments = ['invalid } comment'];
    await expect(saveGeneratedPgn(db, 'alice', 'white', [root], false)).rejects.toThrow(
      'could not be verified',
    );
    expect(await getGeneratedPgn(db, 'alice', 'white')).toBe(previous);
    await expect(
      saveGeneratedPgn(
        db,
        'alice',
        'white',
        Array.from({ length: 65 }, () => root),
        false,
      ),
    ).rejects.toThrow('between 1 and 64 chapters');
  });
});
