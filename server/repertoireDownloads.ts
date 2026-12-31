import type { RepertoireColor, RepertoireGeneratedPgn, RepertoireNode } from '../shared/repertoire.ts';
import { REPERTOIRE_MAX_CHAPTERS, REPERTOIRE_MAX_PGN_BYTES } from '../shared/repertoire.ts';
import type { Db } from './db.ts';
import { parsePgn, writePgn } from './repertoirePgn.ts';
import { StudyError } from './repertoireRemote.ts';

export async function saveGeneratedPgn(
  db: Db,
  userId: string,
  color: RepertoireColor,
  chapters: RepertoireNode[],
  complete: boolean,
): Promise<void> {
  if (!chapters.length || chapters.length > REPERTOIRE_MAX_CHAPTERS)
    throw new StudyError('Generated PGN must contain between 1 and 64 chapters.', 'invalid', 400);
  const studyName = `Generated ${color === 'white' ? 'White' : 'Black'} repertoire`;
  const pgn = chapters
    .map((root, index) =>
      writePgn({
        tags: {
          Event: `${studyName}: Chapter ${index + 1}`,
          Result: '*',
          Variant: 'Standard',
          StudyName: studyName,
          ChapterName: `Chapter ${index + 1}`,
          Orientation: color,
        },
        root,
      }),
    )
    .join('\n\n\n');
  if (Buffer.byteLength(pgn, 'utf8') > REPERTOIRE_MAX_PGN_BYTES)
    throw new StudyError(
      'Generated PGN exceeds the 512 KiB download limit; the previous download remains available.',
      'invalid',
      400,
    );
  let parsedChapters: number;
  try {
    parsedChapters = parsePgn(pgn).length;
  } catch {
    throw new StudyError(
      'Generated PGN could not be verified; the previous download remains available.',
      'invalid',
      400,
    );
  }
  if (parsedChapters !== chapters.length)
    throw new StudyError(
      'Generated PGN could not be verified; the previous download remains available.',
      'invalid',
      400,
    );
  await db.execute({
    sql: `INSERT INTO repertoire_generated_pgn (user_id, color, pgn, complete, created_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (user_id, color) DO UPDATE SET pgn = excluded.pgn, complete = excluded.complete, created_at = excluded.created_at`,
    args: [userId, color, pgn, complete ? 1 : 0, Date.now()],
  });
}

export async function listGeneratedPgn(db: Db, userId: string): Promise<RepertoireGeneratedPgn[]> {
  const result = await db.execute<{ color: RepertoireColor; complete: number; created_at: string | number }>({
    sql: 'SELECT color, complete, created_at FROM repertoire_generated_pgn WHERE user_id = ? ORDER BY color',
    args: [userId],
  });
  return result.rows.map(row => ({
    color: row.color,
    complete: row.complete === 1,
    createdAt: Number(row.created_at),
  }));
}

export async function getGeneratedPgn(
  db: Db,
  userId: string,
  color: RepertoireColor,
): Promise<string | undefined> {
  const result = await db.execute<{ pgn: string }>({
    sql: 'SELECT pgn FROM repertoire_generated_pgn WHERE user_id = ? AND color = ?',
    args: [userId, color],
  });
  return result.rows[0]?.pgn;
}
