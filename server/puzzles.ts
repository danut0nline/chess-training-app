import type { Db } from './db.ts';
import type { LibraryInfo } from '../shared/woodpecker.ts';

export interface PuzzleRow {
  id: string;
  fen: string;
  moves: string;
  rating: number;
  ratingDeviation: number;
}

export interface PickOptions {
  themes: string[];
  ratingMin: number;
  ratingMax: number;
  count: number;
}

// Bounds how many candidate rows SQLite materializes before randomizing, so a
// broad theme filter stays cheap on a multi-million row Turso database.
const CANDIDATE_CAP = 20000;

export async function countPuzzles(db: Db): Promise<number> {
  const res = await db.execute({ sql: `SELECT value FROM meta WHERE key = 'puzzle_count'` });
  if (res.rows[0]) return Number(res.rows[0].value);
  const fallback = await db.execute({ sql: 'SELECT COUNT(*) AS n FROM puzzles' });
  return Number(fallback.rows[0]?.n ?? 0);
}

export async function libraryInfo(db: Db): Promise<LibraryInfo> {
  const res = await db.execute({
    sql: `SELECT key, value FROM meta WHERE key IN ('puzzle_count', 'themes', 'imported_at')`,
  });
  const meta = Object.fromEntries(res.rows.map(r => [String(r.key), String(r.value)]));
  return {
    puzzles: Number(meta.puzzle_count ?? 0),
    themes: meta.themes ? (JSON.parse(meta.themes) as string[]) : [],
    importedAt: meta.imported_at ? Number(meta.imported_at) : undefined,
  };
}

export async function pickPuzzles(db: Db, opts: PickOptions): Promise<string[]> {
  const { themes, ratingMin, ratingMax, count } = opts;
  const source = themes.length ? 'puzzles p JOIN puzzle_themes t ON t.puzzle_id = p.id' : 'puzzles p';
  const themeFilter = themes.length ? `AND t.theme IN (${themes.map(() => '?').join(',')})` : '';
  const res = await db.execute({
    sql: `SELECT id FROM (
            SELECT p.id FROM ${source}
            WHERE p.rating BETWEEN ? AND ? ${themeFilter}
            GROUP BY p.id
            LIMIT ${CANDIDATE_CAP}
          ) ORDER BY random() LIMIT ?`,
    args: [ratingMin, ratingMax, ...themes, count],
  });
  return res.rows.map(r => String(r.id));
}

export async function pickPuzzlesExcludingReviewCards(
  db: Db,
  opts: {
    ratingMin: number;
    ratingMax: number;
    count: number;
    userId: string;
    // Optional narrowing used by weakness training.
    themes?: string[];
    excludeIds?: string[];
    requireGameUrl?: boolean;
  },
): Promise<string[]> {
  const themes = opts.themes ?? [];
  const excludeIds = opts.excludeIds ?? [];
  const themeJoin = themes.length ? 'JOIN puzzle_themes t ON t.puzzle_id = p.id' : '';
  const themeFilter = themes.length ? `AND t.theme IN (${themes.map(() => '?').join(',')})` : '';
  const excludeFilter = excludeIds.length ? `AND p.id NOT IN (${excludeIds.map(() => '?').join(',')})` : '';
  const gameUrlFilter = opts.requireGameUrl
    ? `AND (p.game_url LIKE 'https://lichess.org/%' OR p.game_url LIKE 'https://www.lichess.org/%')`
    : '';
  const groupBy = themes.length ? 'GROUP BY p.id' : '';
  const res = await db.execute({
    sql: `SELECT id FROM (
            SELECT p.id FROM puzzles p ${themeJoin}
            WHERE p.rating BETWEEN ? AND ?
              AND NOT EXISTS (
                SELECT 1 FROM review_cards rc WHERE rc.user_id = ? AND rc.puzzle_id = p.id
              )
              ${themeFilter} ${excludeFilter} ${gameUrlFilter}
            ${groupBy}
            LIMIT ${CANDIDATE_CAP}
          ) ORDER BY random() LIMIT ?`,
    args: [opts.ratingMin, opts.ratingMax, opts.userId, ...themes, ...excludeIds, opts.count],
  });
  return res.rows.map(r => String(r.id));
}

export async function setPuzzleIds(db: Db, setId: string): Promise<string[]> {
  const res = await db.execute({
    sql: 'SELECT puzzle_id FROM set_puzzles WHERE set_id = ? ORDER BY position',
    args: [setId],
  });
  return res.rows.map(r => String(r.puzzle_id));
}

const chunksOf = <T>(items: T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
};

export async function puzzlesByIds(db: Db, ids: string[]): Promise<PuzzleRow[]> {
  const out: PuzzleRow[] = [];
  for (const chunk of chunksOf(ids, 500)) {
    const res = await db.execute({
      sql: `SELECT id, fen, moves, rating, rating_deviation FROM puzzles WHERE id IN (${chunk.map(() => '?').join(',')})`,
      args: chunk,
    });
    for (const row of res.rows)
      out.push({
        id: String(row.id),
        fen: String(row.fen),
        moves: String(row.moves),
        rating: Number(row.rating),
        ratingDeviation: Number(row.rating_deviation ?? 0),
      });
  }
  return out;
}

export async function themesForPuzzles(db: Db, ids: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  for (const chunk of chunksOf(ids, 500)) {
    const res = await db.execute({
      sql: `SELECT puzzle_id, theme FROM puzzle_themes WHERE puzzle_id IN (${chunk.map(() => '?').join(',')})`,
      args: chunk,
    });
    for (const row of res.rows) {
      const id = String(row.puzzle_id);
      const themes = map.get(id) ?? [];
      themes.push(String(row.theme));
      map.set(id, themes);
    }
  }
  return map;
}
