// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { Chess } from 'chess.js';
import { createTestDb } from './helpers/testDb.ts';
import { createApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import { encrypt } from '../crypto.ts';
import { createSession } from '../sessions.ts';
import { withStudyService, type StudyService } from '../repertoireStudies.ts';
import { parsePgn, writePgn } from '../repertoirePgn.ts';
import { annotateMoves, maintainNotes } from '../repertoireNotes.ts';
import { STUDY_USER_AGENT } from '../repertoireRemote.ts';
import { DEFAULT_REPERTOIRE_SETTINGS, REPERTOIRE_MAX_PGN_BYTES } from '../../shared/repertoire.ts';
import type { RepertoireGeneration } from '../../shared/repertoire.ts';

const generation = async (response: Response) => (await response.json()) as RepertoireGeneration;
const chapterPgn = (
  study: string,
  chapter: string,
  moves = '1. e4 { Original } (1. d4 { Queen pawn } d5) e5 *',
  name = 'Chapter',
) =>
  `[Event "Repertoire"]\n[Result "*"]\n[Variant "Standard"]\n[ChapterName "${name}"]\n[ChapterURL "https://lichess.org/study/${study}/${chapter}"]\n\n${moves}`;

async function setup() {
  const db = await createTestDb();
  const config = loadConfig({ COOKIE_SECURE: 'false', OAUTH_SCOPES: 'puzzle:read' });
  for (const user of ['alice', 'bob'])
    await db.execute({
      sql: 'INSERT INTO users (id, username, access_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      args: [user, user, encrypt(`token-${user}`, config.tokenEncryptionKey), Date.now(), Date.now()],
    });
  const studies = new Map<string, { name: string; owner: string; shareable: string; chapters: string[] }>();
  const remote = {
    scopes: 'study:read,study:write',
    timeoutCreate: false,
    timeoutImport: false,
    timeoutUpdate: false,
    editAfterImport: false,
    readFailures: 0,
    dropComments: false,
    rejection: 0,
    metadataRejection: false,
    active: 0,
    maxActive: 0,
  };
  let nextStudy = 1;
  let nextChapter = 1;
  const fetchMock = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const headers = new Headers(init.headers);
    expect(headers.get('User-Agent')).toBe(STUDY_USER_AGENT);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const owner = headers.get('Authorization')!.replace('Bearer token-', '');
    remote.active++;
    remote.maxActive = Math.max(remote.maxActive, remote.active);
    await new Promise(resolve => setTimeout(resolve, 2));
    try {
      if (url.origin === 'https://explorer.lichess.org') {
        expect(url.pathname).toBe('/lichess');
        return Response.json({
          white: 20,
          draws: 0,
          black: 0,
          moves: [{ uci: 'e7e5', white: 20, draws: 0, black: 0 }],
        });
      }
      if (url.pathname === '/api/token/test') {
        expect(headers.get('Accept')).toBe('application/json');
        return Response.json({ [`token-${owner}`]: { userId: owner, scopes: remote.scopes } });
      }
      if (remote.rejection)
        return new Response('', { status: remote.rejection, headers: { 'Retry-After': '1' } });
      if (url.pathname.startsWith('/api/study/by/')) {
        if (remote.metadataRejection || headers.get('Accept') !== 'application/x-ndjson')
          return new Response('token-alice PRIVATE_STUDY_CONTENT', { status: 406 });
        return new Response(
          [...studies]
            .filter(([, s]) => s.owner === owner)
            .map(([id, s]) => JSON.stringify({ id, name: s.name }))
            .join('\n'),
          { headers: { 'Content-Type': 'application/x-ndjson' } },
        );
      }
      const body = new URLSearchParams(String(init.body ?? ''));
      if (url.pathname === '/api/study') {
        expect(headers.get('Accept')).toBe('application/json');
        expect(body.get('visibility')).toBe('private');
        expect(body.get('cloneable')).toBe('nobody');
        expect(body.get('shareable')).toBe('owner');
        const id = `study${String(nextStudy++).padStart(3, '0')}`;
        studies.set(id, {
          name: body.get('name')!,
          owner,
          shareable: body.get('shareable')!,
          chapters: [chapterPgn(id, 'initial1', '*')],
        });
        if (remote.timeoutCreate) throw new Error('Timed out after remote create');
        return Response.json({ id });
      }
      const studyId = url.pathname.split('/')[3]!.replace(/\.pgn$/, '');
      const study = studies.get(studyId);
      if (!study || study.owner !== owner) return new Response('', { status: 403 });
      if (url.pathname.endsWith('.pgn')) {
        expect(headers.get('Accept')).toBe('application/x-chess-pgn');
        expect(url.searchParams.get('comments')).toBe('true');
        expect(url.searchParams.get('variations')).toBe('true');
        if (study.shareable !== 'owner')
          return new Response('token-alice PRIVATE_STUDY_CONTENT', { status: 406 });
        if (remote.readFailures-- > 0) throw new Error('Export temporarily unavailable');
        const exported = study.chapters.join('\n\n\n');
        if (remote.editAfterImport && study.chapters.length > 1) {
          remote.editAfterImport = false;
          const changed = parsePgn(study.chapters[1]!)[0]!;
          changed.root.children[0]!.comments.push('Concurrent human note');
          study.chapters[1] = writePgn(changed);
        }
        return new Response(exported, {
          headers: { 'Content-Type': 'application/x-chess-pgn' },
        });
      }
      if (url.pathname.endsWith('/import-pgn')) {
        expect(headers.get('Accept')).toBe('application/json');
        const game = parsePgn(body.get('pgn')!)[0]!;
        const id = `chap${String(nextChapter++).padStart(4, '0')}`;
        game.tags.ChapterName = body.get('name')!;
        game.tags.ChapterURL = `https://lichess.org/study/${studyId}/${id}`;
        study.chapters.push(writePgn(game));
        if (remote.timeoutImport) throw new Error('Timed out after remote import');
        return Response.json({ chapters: [{ id }] });
      }
      if (url.pathname.endsWith('/moves')) {
        expect(headers.get('Accept')).toBe('application/json');
        const chapterId = url.pathname.split('/')[4]!;
        const index = study.chapters.findIndex(pgn => parsePgn(pgn)[0]!.tags.ChapterURL!.endsWith(chapterId));
        if (index < 0) return new Response('', { status: 400 });
        const before = parsePgn(study.chapters[index]!)[0]!;
        const after = parsePgn(body.get('pgn')!)[0]!;
        if (remote.dropComments) after.root.children[0]!.comments = [];
        before.root = after.root;
        study.chapters[index] = writePgn(before);
        if (remote.timeoutUpdate) throw new Error('Timed out after remote update');
        return new Response(null, { status: 204 });
      }
      throw new Error('Unexpected request');
    } finally {
      remote.active--;
    }
  });
  const run = <T>(fn: (service: StudyService) => Promise<T>, user = 'alice') =>
    withStudyService(db, config, fetchMock as typeof fetch, user, fn);
  const app = createApp({ db, config, fetch: fetchMock as typeof fetch });
  const cookie = `liu_session=${await createSession(db, 'alice', 60000)}`;
  const init = (body?: unknown) => ({
    method: body ? 'POST' : 'GET',
    headers: { Cookie: cookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { db, run, app, init, cookie, studies, remote, fetchMock };
}

describe('study-backed repertoire', () => {
  it('maintains missing notes through verified study writes without replacing direct human edits', async () => {
    const { run, studies } = await setup();
    await run(s => s.create('white', 'create001'));
    const remote = studies.get('study001')!;
    remote.chapters[0] = chapterPgn(
      'study001',
      'initial1',
      '1. e4 { My own idea } (1. d4 { [%eval 0.3] } d5) e5 *',
    );
    const first = await run(maintainNotes);
    expect(first.complete).toBe(true);
    expect(first.receipts[0]!.state).toBe('verified');
    let game = parsePgn(remote.chapters[0]!)[0]!;
    expect(game.root.children[0]!.comments).toEqual(['My own idea']);
    expect(game.root.children[1]!.comments.join(' ')).toContain('places a pawn on the central square d4');
    expect((await run(maintainNotes)).receipts).toHaveLength(0);
    game.root.children[1]!.comments = ['Edited directly'];
    game.root.children[0]!.children[0]!.comments = [];
    remote.chapters[0] = writePgn(game);
    expect((await run(maintainNotes)).complete).toBe(true);
    game = parsePgn(remote.chapters[0]!)[0]!;
    expect(game.root.children[1]!.comments).toEqual(['Edited directly']);
    expect(game.root.children[0]!.children[0]!.comments.join(' ')).toContain(
      'places a pawn on the central square e5',
    );
  });

  it('does not claim coverage when remote note readback loses comments', async () => {
    const { run, studies, remote } = await setup();
    await run(s => s.create('white', 'create001'));
    studies.get('study001')!.chapters[0] = chapterPgn('study001', 'initial1', '1. e4 e5 *');
    remote.dropComments = true;
    const result = await run(maintainNotes);
    expect(result.complete).toBe(false);
    expect(result.remainingChapters).toBe(1);
    expect(result.receipts[0]!.state).not.toBe('verified');
  });

  it('requires authentication and reports note maintenance through the API', async () => {
    const { app, init, run, studies } = await setup();
    await run(s => s.create('black', 'create001'));
    studies.get('study001')!.chapters[0] = chapterPgn('study001', 'initial1', '1. e4 e5 *');
    expect(
      (
        await app.request('/api/repertoire/notes/refresh', {
          method: 'POST',
          headers: { 'X-Requested-With': 'fetch' },
        })
      ).status,
    ).toBe(401);
    const response = await app.request('/api/repertoire/notes/refresh', init({}));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ complete: true, moves: 2, annotated: 2 });
  });

  it('retains incomplete note coverage in the initial publication and saved generation status', async () => {
    const { app, init, run, db } = await setup();
    await run(s => s.create('white', 'create001'));
    await run(s => s.saveSettings({ ...DEFAULT_REPERTOIRE_SETTINGS, depthFullMoves: 1 }));
    const board = new Chess();
    const fenBefore = board.fen();
    const move = board.move('a3');
    await db.execute({
      sql: `INSERT INTO chesscom_games
        (id, user_id, game_url, pgn, end_time, time_class, white_username, white_result, black_username, black_result, imported_at, analyzed_at)
        VALUES ('quiet001', 'alice', 'https://lichess.org/quiet001', ?, 1, 'rapid', 'alice', 'draw', 'bob', 'draw', 1, 1)`,
      args: [board.pgn()],
    });
    await db.execute({
      sql: `INSERT INTO chesscom_analyses (user_id, game_id, analysis_json, engine, depth, analyzed_at)
        VALUES ('alice', 'quiet001', ?, 'test', 1, 1)`,
      args: [
        JSON.stringify({
          moves: [
            {
              ply: 1,
              san: move.san,
              uci: move.from + move.to,
              fenBefore,
              fenAfter: board.fen(),
              classification: 'good',
              bestUci: null,
            },
          ],
        }),
      ],
    });
    const attackers = vi.spyOn(Chess.prototype, 'attackers').mockReturnValue([]);
    try {
      const response = await app.request('/api/repertoire/generate', init({ operationId: 'generatequiet' }));
      const result = await generation(response);
      expect(result.coverage[0]!.publication!.state).toBe('verified');
      expect(result.coverage[0]!.unresolved.join(' ')).toContain(
        'No useful grounded explanation is available for 1 move.',
      );
      const saved = await generation(await app.request('/api/repertoire/generation', init()));
      expect(saved.coverage[0]!.unresolved).toEqual(result.coverage[0]!.unresolved);
    } finally {
      attackers.mockRestore();
    }
  });

  it('publishes generated games through authenticated routes and preserves manual edits and undo on regeneration', async () => {
    const { app, init, run, studies, db, remote } = await setup();
    await run(s => s.create('white', 'create001'));
    await run(s => s.saveSettings({ ...DEFAULT_REPERTOIRE_SETTINGS, depthFullMoves: 1 }));
    const insertGame = async (id: string, san: string) => {
      const board = new Chess();
      const fenBefore = board.fen();
      const move = board.move(san);
      await db.execute({
        sql: `INSERT INTO chesscom_games
          (id, user_id, game_url, pgn, end_time, time_class, white_username, white_result, black_username, black_result, imported_at, analyzed_at)
          VALUES (?, 'alice', ?, ?, 1, 'rapid', 'alice', 'draw', 'bob', 'draw', 1, 1)`,
        args: [id, `https://lichess.org/${id}`, board.pgn()],
      });
      await db.execute({
        sql: `INSERT INTO chesscom_analyses (user_id, game_id, analysis_json, engine, depth, analyzed_at) VALUES ('alice', ?, ?, 'test', 1, 1)`,
        args: [
          id,
          JSON.stringify({
            moves: [
              {
                ply: 1,
                san: move.san,
                uci: move.from + move.to,
                fenBefore,
                fenAfter: board.fen(),
                classification: 'good',
                bestUci: null,
              },
            ],
          }),
        ],
      });
    };
    await insertGame('game0001', 'e4');
    remote.timeoutImport = true;
    const first = await app.request(
      'http://localhost/api/repertoire/generate',
      init({ operationId: 'generate001' }),
    );
    expect(first.status).toBe(200);
    const firstResult = await generation(first);
    expect(firstResult.selectedGames).toBe(1);
    expect(firstResult.coverage[0]!.publication!.state).toBe('pending');
    const saved = await app.request('http://localhost/api/repertoire/generation', init());
    expect((await generation(saved)).coverage[0]!.publication!.state).toBe('pending');
    const study = [...studies.values()][0]!;
    expect(study.chapters).toHaveLength(2);
    const pending = await app.request(
      'http://localhost/api/repertoire/generate',
      init({ operationId: 'generate001' }),
    );
    expect((await generation(pending)).coverage[0]!.unresolved.join(' ')).toContain('prevented this run');
    expect(study.chapters).toHaveLength(2);
    remote.timeoutImport = false;
    expect((await run(s => s.reconcile(firstResult.coverage[0]!.publication!.id))).state).toBe('verified');
    const reconciled = await app.request('http://localhost/api/repertoire/generation', init());
    expect((await generation(reconciled)).coverage[0]!.publication!.state).toBe('verified');
    const edited = parsePgn(study.chapters[1]!)[0]!;
    edited.root.children[0]!.comments.push('My personal note');
    study.chapters[1] = writePgn(edited);
    const repeat = await app.request(
      'http://localhost/api/repertoire/generate',
      init({ operationId: 'generate002' }),
    );
    expect(repeat.status).toBe(200);
    expect(study.chapters).toHaveLength(2);
    expect(parsePgn(study.chapters[1]!)[0]!.root.children[0]!.comments).toContain('My personal note');
    await insertGame('game0002', 'd4');
    const update = await app.request(
      'http://localhost/api/repertoire/generate',
      init({ operationId: 'generate003' }),
    );
    expect(update.status).toBe(200);
    const receipt = (await generation(update)).coverage[0]!.publication!;
    expect(receipt.state).toBe('verified');
    expect(parsePgn(study.chapters[1]!)[0]!.root.children.map(n => n.san)).toEqual(['e4', 'd4']);
    await db.execute(`UPDATE chesscom_analyses
      SET analysis_json = jsonb_set(jsonb_set(analysis_json::jsonb, '{moves,0,classification}', '"mistake"'), '{moves,0,bestUci}', '"d2d4"')::text
      WHERE user_id = 'alice' AND game_id = 'game0001'`);
    const guarded = await app.request(
      'http://localhost/api/repertoire/generate',
      init({ operationId: 'generate005' }),
    );
    expect((await generation(guarded)).coverage[0]!.unresolved.join(' ')).toContain('manually edited');
    expect(parsePgn(study.chapters[1]!)[0]!.root.children.map(n => n.san)).toEqual(['e4', 'd4']);
    expect((await run(s => s.undo(receipt.id, 'undo00001'))).state).toBe('verified');
    const afterUndo = await app.request(
      'http://localhost/api/repertoire/generate',
      init({ operationId: 'generate004' }),
    );
    expect((await generation(afterUndo)).coverage[0]!.unresolved.join(' ')).toContain('undone');
    expect(parsePgn(study.chapters[1]!)[0]!.root.children.map(n => n.san)).toEqual(['e4']);
    expect(parsePgn(study.chapters[1]!)[0]!.root.children[0]!.comments).toContain('My personal note');
  });

  it('replaces a verified mistake in an untouched generated chapter and permits guarded undo', async () => {
    const { app, init, run, studies, db } = await setup();
    await run(s => s.create('white', 'create001'));
    await run(s => s.saveSettings({ ...DEFAULT_REPERTOIRE_SETTINGS, depthFullMoves: 1 }));
    const board = new Chess();
    const before = board.fen();
    const move = board.move('e4');
    await db.execute({
      sql: `INSERT INTO chesscom_games
        (id, user_id, game_url, pgn, end_time, time_class, white_username, white_result, black_username, black_result, imported_at, analyzed_at)
        VALUES ('game0001', 'alice', 'https://lichess.org/game0001', ?, 1, 'rapid', 'alice', 'draw', 'bob', 'draw', 1, 1)`,
      args: [board.pgn()],
    });
    await db.execute({
      sql: `INSERT INTO chesscom_analyses (user_id, game_id, analysis_json, engine, depth, analyzed_at) VALUES ('alice', 'game0001', ?, 'test', 1, 1)`,
      args: [
        JSON.stringify({
          moves: [
            {
              ply: 1,
              san: move.san,
              uci: 'e2e4',
              fenBefore: before,
              fenAfter: board.fen(),
              classification: 'good',
              bestUci: null,
            },
          ],
        }),
      ],
    });
    const initial = await app.request(
      'http://localhost/api/repertoire/generate',
      init({ operationId: 'generate101' }),
    );
    expect((await generation(initial)).coverage[0]!.publication!.state).toBe('verified');
    const generatedChapter = (await run(s => s.read('white'))).chapters.find(
      chapter => chapter.root.children.length > 0,
    )!;
    const annotation = parsePgn(generatedChapter.pgn)[0]!;
    annotation.root.children[0]!.comments.push('A human explanation for this move.');
    const annotationUpdate = await run(s =>
      s.updateChapter(
        'white',
        'noteedit1',
        generatedChapter.id,
        generatedChapter.revision,
        writePgn(annotation),
      ),
    );
    expect(annotationUpdate.state).toBe('verified');
    expect((await run(s => s.undo(annotationUpdate.id, 'noteundo1'))).state).toBe('verified');
    await db.execute(`UPDATE chesscom_analyses
      SET analysis_json = jsonb_set(jsonb_set(analysis_json::jsonb, '{moves,0,classification}', '"blunder"'), '{moves,0,bestUci}', '"d2d4"')::text
      WHERE user_id = 'alice' AND game_id = 'game0001'`);
    const updated = await app.request(
      'http://localhost/api/repertoire/generate',
      init({ operationId: 'generate102' }),
    );
    const receipt = (await generation(updated)).coverage[0]!.publication!;
    expect(receipt.state).toBe('verified');
    const study = [...studies.values()][0]!;
    expect(parsePgn(study.chapters[1]!)[0]!.root.children.map(n => n.san)).toEqual(['d4']);
    expect((await run(s => s.undo(receipt.id, 'undo00102'))).state).toBe('verified');
    expect(parsePgn(study.chapters[1]!)[0]!.root.children.map(n => n.san)).toEqual(['e4']);
  });

  it.each([false, true])(
    'preserves initial repair undo and concurrent human edits (edited: %s)',
    async edited => {
      const { app, init, run, studies, db, remote } = await setup();
      await run(s => s.create('white', 'create001'));
      await run(s => s.saveSettings({ ...DEFAULT_REPERTOIRE_SETTINGS, depthFullMoves: 1 }));
      const board = new Chess();
      const before = board.fen();
      board.move('e4');
      await db.execute({
        sql: `INSERT INTO chesscom_games
        (id, user_id, game_url, pgn, end_time, time_class, white_username, white_result, black_username, black_result, imported_at, analyzed_at)
        VALUES ('game0001', 'alice', 'https://lichess.org/game0001', ?, 1, 'rapid', 'alice', 'draw', 'bob', 'draw', 1, 1)`,
        args: [board.pgn()],
      });
      await db.execute({
        sql: `INSERT INTO chesscom_analyses (user_id, game_id, analysis_json, engine, depth, analyzed_at)
        VALUES ('alice', 'game0001', ?, 'test', 1, 1)`,
        args: [
          JSON.stringify({
            moves: [
              {
                ply: 1,
                san: 'e4',
                uci: 'e2e4',
                fenBefore: before,
                fenAfter: board.fen(),
                classification: 'mistake',
                bestUci: 'd2d4',
              },
            ],
          }),
        ],
      });
      remote.editAfterImport = edited;
      const response = await app.request(
        'http://localhost/api/repertoire/generate',
        init({ operationId: 'generate201' }),
      );
      const receipt = (await generation(response)).coverage[0]!.publication!;
      expect(receipt.kind).toBe('update');
      expect(receipt.state).toBe('verified');
      const study = [...studies.values()][0]!;
      const children = parsePgn(study.chapters[1]!)[0]!.root.children;
      expect(children.map(n => n.san)).toEqual(edited ? ['e4', 'd4'] : ['d4']);
      if (edited) expect(children[0]!.comments).toContain('Concurrent human note');
      expect((await run(s => s.undo(receipt.id, 'undo00201'))).state).toBe('verified');
      expect(parsePgn(study.chapters[1]!)[0]!.root.children.map(n => n.san)).toEqual(['e4']);
    },
  );

  it('requires explicit study consent without broadening normal OAuth login', async () => {
    const { app, run, remote, studies } = await setup();
    const normal = await app.request('http://localhost/api/auth/login');
    expect(new URL(normal.headers.get('location')!).searchParams.get('scope')).toBe('puzzle:read');
    const consent = await app.request('http://localhost/api/auth/login?repertoire=1');
    expect(new URL(consent.headers.get('location')!).searchParams.get('scope')).toBe(
      'puzzle:read study:read study:write',
    );
    remote.scopes = 'study:read';
    await expect(run(s => s.create('white', 'create001'))).rejects.toMatchObject({ code: 'reconnect' });
    expect(studies.size).toBe(0);
  });

  it('creates private White and Black studies once and displays direct remote edits on every read', async () => {
    const { run, studies, db } = await setup();
    expect((await run(s => s.create('white', 'create001'))).state).toBe('verified');
    expect((await run(s => s.create('black', 'create002'))).state).toBe('verified');
    expect((await run(s => s.create('white', 'create001'))).state).toBe('verified');
    expect(studies.size).toBe(2);
    const first = await run(s => s.display());
    const white = first.studies.find(s => s.color === 'white')!;
    studies.get(white.id)!.chapters[0] = chapterPgn(white.id, 'initial1', '1. d4 { Edited on Lichess } d5 *');
    const next = await run(s => s.display());
    expect(next.studies.find(s => s.color === 'white')!.chapters[0]!.root.children[0]!.comments).toEqual([
      'Edited on Lichess',
    ]);
    expect(next.studies.find(s => s.color === 'white')!.revision).not.toBe(white.revision);
    const metadata = await db.execute('SELECT * FROM repertoire_chapters');
    expect(Object.keys(metadata.rows[0]!)).toEqual(['user_id', 'study_id', 'chapter_id', 'revision']);
  });

  it('isolates users and unrelated studies, requires auth and CSRF, and never accepts client study IDs', async () => {
    const { app, init, run, studies, db } = await setup();
    studies.set('unrelate', { name: 'Personal study', owner: 'alice', shareable: 'owner', chapters: [] });
    await run(s => s.create('white', 'create001'));
    expect((await run(s => s.display(), 'bob')).studies).toEqual([]);
    await expect(run(s => s.reconcile('create001'), 'bob')).rejects.toMatchObject({ code: 'invalid' });
    expect(studies.get('unrelate')!.chapters).toEqual([]);
    expect((await app.request('http://localhost/api/repertoire')).status).toBe(401);
    expect((await app.request('http://localhost/api/repertoire/studies', { method: 'POST' })).status).toBe(
      403,
    );
    expect(
      (
        await app.request(
          'http://localhost/api/repertoire/studies',
          init({ color: 'red', operationId: 'create003' }),
        )
      ).status,
    ).toBe(400);
    expect((await db.execute("SELECT * FROM repertoire_studies WHERE user_id = 'bob'")).rows).toHaveLength(0);
  });

  it('reconciles ambiguous creates and remote-success/local-failure without repeating creation', async () => {
    const { run, remote, studies } = await setup();
    remote.timeoutCreate = true;
    expect((await run(s => s.create('white', 'create001'))).state).toBe('pending');
    expect((await run(s => s.create('white', 'create001'))).state).toBe('verified');
    expect(studies.size).toBe(1);
    remote.timeoutCreate = false;
    expect(
      (
        await run(async s => {
          const original = s.db.execute.bind(s.db);
          vi.spyOn(s.db, 'execute').mockImplementation(async (stmt, args) => {
            if (typeof stmt !== 'string' && stmt.sql.startsWith('INSERT INTO repertoire_studies'))
              throw new Error('Local storage unavailable');
            return original(stmt, args);
          });
          return s.create('black', 'create002');
        })
      ).state,
    ).toBe('pending');
    expect((await run(s => s.reconcile('create002'))).state).toBe('verified');
    expect(studies.size).toBe(2);
  });

  it('reconciles NDJSON metadata after 406 retries without repeating either creation', async () => {
    const { run, remote, studies, fetchMock } = await setup();
    remote.timeoutCreate = true;
    expect((await run(s => s.create('white', 'create001'))).state).toBe('pending');
    expect((await run(s => s.create('black', 'create002'))).state).toBe('pending');
    const originalStudies = [...studies.values()].map(study => [...study.chapters]);
    const before = fetchMock.mock.calls.length;

    remote.metadataRejection = true;
    for (const result of [
      await run(s => s.reconcile('create001')),
      await run(s => s.create('white', 'create001')),
      await run(s => s.reconcile('create002')),
    ]) {
      expect(result.state).toBe('pending');
      expect(result.error).toContain('response format (406)');
      expect(result.error).toContain('retry reconciliation');
      expect(result.error).toContain('Mutation will not be repeated');
      expect(result.error).not.toContain('token-alice');
      expect(result.error).not.toContain('PRIVATE_STUDY_CONTENT');
    }

    remote.metadataRejection = false;
    expect((await run(s => s.reconcile('create001'))).state).toBe('verified');
    const partial = await run(s => s.display());
    expect(partial.studies.map(study => study.color)).toEqual(['white']);
    expect(partial.receipts).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'create002', state: 'pending' })]),
    );
    expect((await run(s => s.reconcile('create002'))).state).toBe('verified');
    const complete = await run(s => s.display());
    expect(complete.studies.map(study => study.color).sort()).toEqual(['black', 'white']);
    expect(complete.receipts.every(receipt => receipt.state !== 'pending')).toBe(true);
    expect([...studies.values()].map(study => study.chapters)).toEqual(originalStudies);
    expect(
      fetchMock.mock.calls
        .slice(before)
        .filter(
          ([input, options]) =>
            options?.method === 'POST' && new URL(String(input)).pathname !== '/api/token/test',
        ),
    ).toHaveLength(0);
    expect(
      fetchMock.mock.calls.filter(([input]) => new URL(String(input)).pathname === '/api/study'),
    ).toHaveLength(2);
  });

  it('recovers legacy studies after their owner manually permits exports', async () => {
    const { run, remote, studies, fetchMock } = await setup();
    remote.timeoutCreate = true;
    expect((await run(s => s.create('white', 'create001'))).state).toBe('pending');
    expect((await run(s => s.create('black', 'create002'))).state).toBe('pending');
    const white = studies.get('study001')!;
    const black = studies.get('study002')!;
    expect([white.shareable, black.shareable]).toEqual(['owner', 'owner']);
    white.shareable = 'nobody';
    black.shareable = 'nobody';
    const originalChapters = [white.chapters.slice(), black.chapters.slice()];
    const before = fetchMock.mock.calls.length;

    for (const result of [
      await run(s => s.reconcile('create001')),
      await run(s => s.create('white', 'create001')),
      await run(s => s.reconcile('create002')),
    ]) {
      expect(result.state).toBe('pending');
      expect(result.error).toContain('study export (406)');
      expect(result.error).toContain('Chess Training White or Chess Training Black');
      expect(result.error).toContain('Share & export to Only me');
      expect(result.error).toContain('private/invite-only');
      expect(result.error).toContain('Mutation will not be repeated');
      expect(result.error).not.toContain('token-alice');
      expect(result.error).not.toContain('PRIVATE_STUDY_CONTENT');
    }

    expect([white.shareable, black.shareable]).toEqual(['nobody', 'nobody']);
    white.shareable = 'owner';
    expect((await run(s => s.reconcile('create001'))).state).toBe('verified');
    const partial = await run(s => s.display());
    expect(partial.studies.map(study => study.color)).toEqual(['white']);
    expect(partial.receipts).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'create002', state: 'pending' })]),
    );
    black.shareable = 'owner';
    expect((await run(s => s.reconcile('create002'))).state).toBe('verified');
    const complete = await run(s => s.display());
    expect(complete.studies.map(study => study.color).sort()).toEqual(['black', 'white']);
    expect(complete.receipts.every(receipt => receipt.state !== 'pending')).toBe(true);
    expect([white.chapters, black.chapters]).toEqual(originalChapters);
    expect(
      fetchMock.mock.calls
        .slice(before)
        .filter(
          ([input, options]) =>
            options?.method &&
            options.method !== 'GET' &&
            new URL(String(input)).pathname !== '/api/token/test',
        ),
    ).toHaveLength(0);
    expect(
      fetchMock.mock.calls.filter(([input]) => new URL(String(input)).pathname === '/api/study'),
    ).toHaveLength(2);
  });

  it('recovers pending setup from official legacy Site identities without another remote mutation', async () => {
    const { run, remote, studies, fetchMock, app, init } = await setup();
    remote.readFailures = 1;
    expect((await run(s => s.create('white', 'create001'))).state).toBe('pending');
    const study = studies.get('study001')!;
    study.chapters[0] = `[Event "${study.name}: Chapter 1"]
[Site "https://lichess.org/study/study001/initial1"]
[StudyName "${study.name}"]
[ChapterName "Chapter 1"]
[Result "*"]
[Variant "Standard"]

{ Human setup note } 1. e4 { Keep this } (1. d4 d5) e5 *`;
    expect((await app.request('/api/repertoire', init())).status).toBe(200);
    expect((await run(s => s.display())).studies).toHaveLength(0);
    const before = fetchMock.mock.calls.length;
    expect((await run(s => s.reconcile('create001'))).state).toBe('verified');
    expect((await run(s => s.reconcile('create001'))).state).toBe('verified');
    const displayed = (await run(s => s.display())).studies[0]!;
    expect(displayed.chapters[0]).toMatchObject({ id: 'initial1', name: 'Chapter 1' });
    expect(displayed.chapters[0]!.root.comments).toEqual(['Human setup note']);
    expect(displayed.chapters[0]!.root.children[0]!.comments).toEqual(['Keep this']);
    expect(displayed.chapters[0]!.root.children).toHaveLength(2);
    // Token verification is the only POST during read-only reconciliation.
    expect(
      fetchMock.mock.calls
        .slice(before)
        .filter(
          ([input, options]) =>
            options?.method === 'POST' && new URL(String(input)).pathname !== '/api/token/test',
        ),
    ).toHaveLength(0);
    expect(studies.size).toBe(1);
    expect((await run(s => s.create('black', 'create002'))).state).toBe('verified');
    expect((await run(s => s.display())).studies).toHaveLength(2);
  });

  it('keeps sanitized actionable readback failures pending and never falls back from invalid identities', async () => {
    const { run, remote, studies, fetchMock } = await setup();
    remote.readFailures = 1;
    const network = await run(s => s.create('white', 'create001'));
    expect(network).toMatchObject({ state: 'pending' });
    expect(network.error).toContain('Lichess connection failed or timed out');
    expect(network.error).not.toContain('Export temporarily unavailable');
    remote.rejection = 404;
    expect((await run(s => s.reconcile('create001'))).error).toContain('Lichess study request failed (404)');
    remote.rejection = 0;
    const study = studies.get('study001')!;
    const original = study.chapters[0]!;
    study.chapters[0] = original + ' PRIVATE_SECRET_INVALID_MOVE';
    const malformed = await run(s => s.reconcile('create001'));
    expect(malformed.state).toBe('pending');
    expect(malformed.error).toContain('not supported standard-chess PGN');
    expect(malformed.error).not.toContain('PRIVATE_SECRET');
    study.chapters[0] = original
      .replace('study001/initial1', 'other001/initial1')
      .replace('[Result "*"]', '[Site "https://lichess.org/study/study001/initial1"]\n[Result "*"]');
    const identity = await run(s => s.reconcile('create001'));
    expect(identity.state).toBe('pending');
    expect(identity.error).toContain('missing matching chapter identities');
    expect(identity.error).toContain('Mutation will not be repeated');
    study.chapters[0] = original;
    expect((await run(s => s.reconcile('create001'))).state).toBe('verified');
    expect(
      fetchMock.mock.calls.filter(([input]) => new URL(String(input)).pathname === '/api/study'),
    ).toHaveLength(1);
  });

  it('refuses to replace another managed study while reconciling a pending create', async () => {
    const { run, remote, db, studies } = await setup();
    remote.readFailures = 1;
    await run(s => s.create('white', 'create001'));
    await db.execute({
      sql: 'INSERT INTO repertoire_studies (user_id, color, study_id, name, revision) VALUES (?, ?, ?, ?, ?)',
      args: ['alice', 'white', 'other001', 'Existing study', 'untouched'],
    });
    expect(await run(s => s.reconcile('create001'))).toMatchObject({
      state: 'conflict',
      error: 'Another dedicated study already exists. No replacement is safe.',
    });
    expect(
      (await db.execute("SELECT study_id, revision FROM repertoire_studies WHERE user_id = 'alice'")).rows,
    ).toEqual([{ study_id: 'other001', revision: 'untouched' }]);
    expect(studies.size).toBe(1);
  });

  it('never blindly repeats an unconfirmed create and blocks later writes for that color', async () => {
    const { run, fetchMock } = await setup();
    fetchMock
      .mockImplementationOnce(async () =>
        Response.json({ 'token-alice': { userId: 'alice', scopes: 'study:read,study:write' } }),
      )
      .mockImplementationOnce(async () => {
        throw new Error('Timeout before outcome known');
      });
    expect((await run(s => s.create('white', 'create001'))).state).toBe('pending');
    expect((await run(s => s.reconcile('create001'))).state).toBe('pending');
    await expect(run(s => s.create('white', 'create002'))).rejects.toMatchObject({ code: 'pending' });
  });

  it('imports one legal chapter with all comments and variations and reconciles timeouts idempotently', async () => {
    const { run, remote } = await setup();
    await run(s => s.create('white', 'create001'));
    const study = await run(s => s.read('white'));
    const pgn = '[Result "*"]\n\n{ Root } 1. e4 { Main } (1. d4 { Variation } d5 (1... Nf6 { Nested })) e5 *';
    remote.timeoutImport = true;
    expect((await run(s => s.importChapter('white', 'import001', study.revision, pgn))).state).toBe(
      'pending',
    );
    const result = await run(s => s.importChapter('white', 'import001', study.revision, pgn));
    expect(result.state).toBe('verified');
    const after = await run(s => s.read('white'));
    expect(after.chapters).toHaveLength(2);
    expect(after.chapters[1]!.treeRevision).toBe(parsePgn(pgn)[0]!.treeRevision);
    await expect(
      run(s => s.importChapter('white', 'import001', study.revision, '1. c4 *')),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(run(s => s.importChapter('white', 'illegal1', after.revision, '1. e5 *'))).rejects.toThrow();
  });

  it('records an explicit empty import result without leaking the remote error or repeating the write', async () => {
    const { run, studies, fetchMock } = await setup();
    await run(s => s.create('white', 'create001'));
    const study = await run(s => s.read('white'));
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) =>
      String(input).endsWith('/import-pgn')
        ? Response.json({ chapters: [], error: 'PRIVATE_REMOTE_ERROR' })
        : original(input, init),
    );

    const result = await run(s => s.importChapter('white', 'import001', study.revision, '1. e4 *'));
    expect(result.state).toBe('failed');
    expect(result.error).toContain('no chapter was imported');
    expect(result.error).not.toContain('PRIVATE_REMOTE_ERROR');
    expect((await run(s => s.reconcile('import001'))).state).toBe('failed');
    expect(studies.get(study.id)!.chapters).toHaveLength(1);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/import-pgn'))).toHaveLength(1);
  });

  it('keeps an import pending when a successful response does not identify its outcome', async () => {
    const { run, fetchMock } = await setup();
    await run(s => s.create('white', 'create001'));
    const study = await run(s => s.read('white'));
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) =>
      String(input).endsWith('/import-pgn') ? Response.json({}) : original(input, init),
    );

    const result = await run(s => s.importChapter('white', 'import001', study.revision, '1. e4 *'));
    expect(result.state).toBe('pending');
    expect(result.error).toContain('Inspect the study on Lichess');
    expect((await run(s => s.reconcile('import001'))).state).toBe('pending');
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/import-pgn'))).toHaveLength(1);
  });

  it('enforces the 64-chapter ceiling and stale study preflight before importing', async () => {
    const { run, studies, fetchMock } = await setup();
    await run(s => s.create('white', 'create001'));
    const study = await run(s => s.read('white'));
    studies.get(study.id)!.chapters = Array.from({ length: 64 }, (_, i) =>
      chapterPgn(study.id, `chap${String(i).padStart(4, '0')}`, '*'),
    );
    expect((await run(s => s.importChapter('white', 'import001', study.revision, '1. e4 *'))).state).toBe(
      'conflict',
    );
    const current = await run(s => s.read('white'));
    expect((await run(s => s.importChapter('white', 'import002', current.revision, '1. e4 *'))).state).toBe(
      'failed',
    );
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/import-pgn'))).toBe(false);
  });

  it('budgets note writes against the exact whole-study export size across chapters', async () => {
    const { run, studies, fetchMock } = await setup();
    await run(s => s.create('white', 'create001'));
    const study = await run(s => s.read('white'));
    const first = parsePgn(chapterPgn(study.id, 'initial1', '1. e4 *'))[0]!;
    const secondPgn = parsePgn(chapterPgn(study.id, 'chapter2', '1. d4 *'))[0]!.pgn;
    const candidateForPadding = parsePgn(writePgn(first))[0]!;
    annotateMoves(candidateForPadding.root);
    const targetChapterBytes =
      REPERTOIRE_MAX_PGN_BYTES -
      1024 -
      Buffer.byteLength(secondPgn, 'utf8') -
      Buffer.byteLength('\n\n\n', 'utf8');
    const oneBytePadding = parsePgn(writePgn(first))[0]!;
    oneBytePadding.root.comments.push('x');
    annotateMoves(oneBytePadding.root);
    const padding =
      1 +
      targetChapterBytes -
      Buffer.byteLength(writePgn(candidateForPadding), 'utf8') -
      (Buffer.byteLength(writePgn(oneBytePadding), 'utf8') -
        Buffer.byteLength(writePgn(candidateForPadding), 'utf8'));
    expect(padding).toBeGreaterThan(0);
    first.root.comments.push('x'.repeat(padding));
    const firstPgn = writePgn(first);
    const chapters = studies.get(study.id)!.chapters;
    chapters[0] = firstPgn;
    chapters.push(secondPgn);
    const expected = parsePgn(firstPgn)[0]!;
    annotateMoves(expected.root);
    expect(Buffer.byteLength([writePgn(expected), secondPgn].join('\n\n\n'), 'utf8') + 1024).toBe(
      REPERTOIRE_MAX_PGN_BYTES,
    );

    const result = await run(maintainNotes);
    expect(result.complete).toBe(false);
    expect(result.receipts.map(receipt => receipt.state)).toEqual(['verified', 'failed']);
    expect(result.errors.join(' ')).toContain('no remote write was sent');
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/moves'))).toHaveLength(1);
    expect(studies.get(study.id)!.chapters).toHaveLength(2);
  });

  it('refuses generated chapter imports that exceed the whole-study export budget with metadata', async () => {
    const { run, studies, fetchMock } = await setup();
    await run(s => s.create('white', 'create001'));
    const study = await run(s => s.read('white'));
    const existing = parsePgn(chapterPgn(study.id, 'initial1', '1. e4 *'))[0]!;
    existing.root.comments.push('x'.repeat(REPERTOIRE_MAX_PGN_BYTES - 1100));
    studies.get(study.id)!.chapters[0] = writePgn(existing);
    const current = await run(s => s.read('white'));
    expect(Buffer.byteLength(current.chapters[0]!.pgn, 'utf8')).toBeLessThan(REPERTOIRE_MAX_PGN_BYTES);
    const receipt = await run(s => s.importChapter('white', 'import003', current.revision, '1. d4 *'));
    expect(receipt.state).toBe('failed');
    expect(receipt.error).toContain('Projected whole-study export');
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/import-pgn'))).toBe(false);
    expect(studies.get(study.id)!.chapters).toHaveLength(1);
  });

  it('preserves annotation/variation associations on updates and guarded undo', async () => {
    const { run, studies, db } = await setup();
    await run(s => s.create('white', 'create001'));
    const study = await run(s => s.read('white'));
    studies.get(study.id)!.chapters[0] = chapterPgn(study.id, 'initial1');
    const chapter = (await run(s => s.read('white'))).chapters[0]!;
    const modified = chapter.pgn
      .replace('Original', 'Repaired plan')
      .replace('Queen pawn', 'Preserved variation');
    expect(
      (await run(s => s.updateChapter('white', 'update001', chapter.id, chapter.revision, modified))).state,
    ).toBe('verified');
    const updated = (await run(s => s.read('white'))).chapters[0]!;
    expect(updated.root.children[1]!.comments).toEqual(['Preserved variation']);
    expect((await run(s => s.undo('update001', 'undo0001'))).state).toBe('verified');
    expect((await run(s => s.read('white'))).chapters[0]!.treeRevision).toBe(chapter.treeRevision);
    const rows = await db.execute(
      "SELECT before_pgn, target_revision FROM repertoire_operations WHERE kind = 'update'",
    );
    expect(rows.rows[0]!.before_pgn).toBe(chapter.pgn);
    expect(rows.rows[0]!.target_revision).toBe(updated.treeRevision);
  });

  it('refuses comment-only concurrent edits, tag changes, foreign chapter IDs, and stale undo', async () => {
    const { run, studies, fetchMock } = await setup();
    await run(s => s.create('white', 'create001'));
    const study = await run(s => s.read('white'));
    studies.get(study.id)!.chapters[0] = chapterPgn(study.id, 'initial1');
    const chapter = (await run(s => s.read('white'))).chapters[0]!;
    studies.get(study.id)!.chapters[0] = chapter.pgn.replace('Original', 'Manual note');
    expect(
      (await run(s => s.updateChapter('white', 'update001', chapter.id, chapter.revision, chapter.pgn)))
        .state,
    ).toBe('conflict');
    const current = (await run(s => s.read('white'))).chapters[0]!;
    expect(
      (
        await run(s =>
          s.updateChapter(
            'white',
            'update002',
            current.id,
            current.revision,
            current.pgn.replace('Repertoire', 'Changed tag'),
          ),
        )
      ).state,
    ).toBe('failed');
    expect(
      (await run(s => s.updateChapter('white', 'update003', 'foreign1', current.revision, current.pgn)))
        .state,
    ).toBe('conflict');
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/moves'))).toBe(false);
    expect(
      (
        await run(s =>
          s.updateChapter(
            'white',
            'update004',
            current.id,
            current.revision,
            current.pgn.replace('Manual note', 'App repair'),
          ),
        )
      ).state,
    ).toBe('verified');
    studies.get(study.id)!.chapters[0] = current.pgn.replace('Manual note', 'Newer manual edit');
    expect((await run(s => s.undo('update004', 'undo0001'))).state).toBe('conflict');
  });

  it('exposes incomplete readback and detects annotation loss rather than silently claiming success', async () => {
    const { run, studies, remote } = await setup();
    await run(s => s.create('white', 'create001'));
    const study = await run(s => s.read('white'));
    studies.get(study.id)!.chapters[0] = chapterPgn(study.id, 'initial1');
    const chapter = (await run(s => s.read('white'))).chapters[0]!;
    remote.timeoutUpdate = true;
    expect(
      (
        await run(s =>
          s.updateChapter(
            'white',
            'update001',
            chapter.id,
            chapter.revision,
            chapter.pgn.replace('Original', 'Repair'),
          ),
        )
      ).state,
    ).toBe('pending');
    remote.readFailures = 1;
    expect((await run(s => s.reconcile('update001'))).state).toBe('pending');
    expect((await run(s => s.reconcile('update001'))).state).toBe('verified');
    const current = (await run(s => s.read('white'))).chapters[0]!;
    remote.timeoutUpdate = false;
    remote.dropComments = true;
    expect(
      (
        await run(s =>
          s.updateChapter(
            'white',
            'update002',
            current.id,
            current.revision,
            current.pgn.replace('Repair', 'Next repair'),
          ),
        )
      ).state,
    ).toBe('conflict');
  });

  it('serializes remote requests across users and deduplicates simultaneous creates', async () => {
    const { run, remote, studies } = await setup();
    const results = await Promise.all([
      run(s => s.create('white', 'create001')),
      run(s => s.create('white', 'create001')),
      run(s => s.create('black', 'create002'), 'bob'),
    ]);
    expect(results.every(r => r.state === 'verified')).toBe(true);
    expect(studies.size).toBe(2);
    expect(remote.maxActive).toBe(1);
  });

  it('persists 429 cooldowns across service instances and leaves receipts readable without remote access', async () => {
    const { run, app, init, remote, db, fetchMock } = await setup();
    remote.rejection = 429;
    expect((await run(s => s.create('white', 'create001'))).state).toBe('failed');
    const calls = fetchMock.mock.calls.length;
    await expect(run(s => s.create('black', 'create002'))).rejects.toMatchObject({ code: 'cooldown' });
    expect(fetchMock.mock.calls).toHaveLength(calls);
    expect(
      Number(
        (await db.execute('SELECT cooldown_until FROM repertoire_remote_state')).rows[0]!.cooldown_until,
      ),
    ).toBeGreaterThan(Date.now() + 50000);
    const response = await app.request('http://localhost/api/repertoire/operations', init());
    expect(response.status).toBe(200);
    expect(((await response.json()) as Array<{ state: string }>)[0]!.state).toBe('failed');
  });

  it('provides validated downstream settings without adding generation, training, or daily behavior', async () => {
    const { run } = await setup();
    expect(await run(s => s.settings())).toEqual(DEFAULT_REPERTOIRE_SETTINGS);
    expect(
      await run(s => s.saveSettings({ ...DEFAULT_REPERTOIRE_SETTINGS, depthFullMoves: 20 })),
    ).toMatchObject({ depthFullMoves: 20, dailyEnabled: false });
    await expect(
      run(s => s.saveSettings({ ...DEFAULT_REPERTOIRE_SETTINGS, depthFullMoves: 31 })),
    ).rejects.toMatchObject({ code: 'invalid' });
  });

  it('recovers imports by returned ID after a chapter rename and rejects tag loss in readback', async () => {
    const { run, studies, remote, fetchMock } = await setup();
    await run(s => s.create('white', 'create001'));
    const study = await run(s => s.read('white'));
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      const response = await original(input, init);
      if (String(input).endsWith('/import-pgn')) {
        studies.get(study.id)!.chapters[1] = studies
          .get(study.id)!
          .chapters[1]!.replace(/\[ChapterName "[^"]*"\]/, '[ChapterName "Renamed on Lichess"]');
        remote.readFailures = 1;
      }
      return response;
    });
    expect(
      (
        await run(s =>
          s.importChapter('white', 'import001', study.revision, '[Event "Original event"]\n\n1. e4 *'),
        )
      ).state,
    ).toBe('pending');
    expect((await run(s => s.reconcile('import001'))).state).toBe('verified');
    const current = await run(s => s.read('white'));
    fetchMock.mockImplementation(async (input, init) => {
      const response = await original(input, init);
      if (String(input).endsWith('/import-pgn'))
        studies.get(study.id)!.chapters[2] = studies
          .get(study.id)!
          .chapters[2]!.replace('Original event', 'Lost event');
      return response;
    });
    expect(
      (
        await run(s =>
          s.importChapter('white', 'import002', current.revision, '[Event "Original event"]\n\n1. d4 *'),
        )
      ).state,
    ).toBe('conflict');
  });

  it('safely fails undispatched receipts and never exposes historical PGN to another user', async () => {
    const { db, run, app } = await setup();
    await db.execute({
      sql: `INSERT INTO repertoire_operations (id, user_id, color, kind, state, marker, created_at, before_pgn)
        VALUES ('stopped1', 'alice', 'white', 'create', 'pending', 'Stopped marker', ?, 'Private history')`,
      args: [Date.now()],
    });
    expect((await run(s => s.reconcile('stopped1'))).state).toBe('failed');
    expect((await run(s => s.create('white', 'create001'))).state).toBe('verified');
    const bobCookie = `liu_session=${await createSession(db, 'bob', 60000)}`;
    const other = await app.request('http://localhost/api/repertoire/operations', {
      headers: { Cookie: bobCookie },
    });
    expect(await other.json()).toEqual([]);
    const aliceCookie = `liu_session=${await createSession(db, 'alice', 60000)}`;
    const own = await app.request('http://localhost/api/repertoire/operations', {
      headers: { Cookie: aliceCookie },
    });
    expect(await own.text()).not.toContain('Private history');
  });

  it('treats oversized success responses as ambiguous instead of enabling duplicate creation', async () => {
    const { run, studies, fetchMock } = await setup();
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      const response = await original(input, init);
      return String(input).endsWith('/api/study') ? new Response('x'.repeat(512 * 1024 + 1)) : response;
    });
    expect((await run(s => s.create('white', 'create001'))).state).toBe('pending');
    expect((await run(s => s.create('white', 'create001'))).state).toBe('verified');
    expect(studies.size).toBe(1);
  });
});
