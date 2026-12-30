import { createHash } from 'node:crypto';
import { Chess } from 'chess.js';
import type { RepertoireNode } from '../shared/repertoire.ts';
import { REPERTOIRE_MAX_PGN_BYTES } from '../shared/repertoire.ts';

export const digest = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function moveTreeDigest(root: RepertoireNode): string {
  const tree = (current: RepertoireNode): unknown => [
    current.uci ?? null,
    current.fen,
    current.children.map(tree),
  ];
  return digest(tree(root));
}

export interface ParsedPgn {
  tags: Record<string, string>;
  root: RepertoireNode;
  treeRevision: string;
  revision: string;
  pgn: string;
}

export const positionKey = (fen: string): string => fen.split(' ').slice(0, 4).join(' ');

const node = (fen: string, path: string, ply: number): RepertoireNode => ({
  path,
  ply,
  fen,
  positionKey: positionKey(fen),
  comments: [],
  leadingComments: [],
  nags: [],
  children: [],
});

/** Full RAV parser. chess.js validates each branch, not just its mainline. */
export function parsePgn(pgn: string): ParsedPgn[] {
  if (Buffer.byteLength(pgn) > REPERTOIRE_MAX_PGN_BYTES) throw new Error('PGN exceeds 512 KiB');
  const tokens: string[] = [];
  const lexer =
    /\s+|%[^\r\n]*|\[[A-Za-z0-9_]+\s+"(?:\\.|[^"\\])*"\s*\]|\{[^}]*\}|;[^\r\n]*|\(|\)|\$[0-9]+|[^\s()[\]{};]+/gy;
  let offset = 0;
  while (offset < pgn.length) {
    lexer.lastIndex = offset;
    const match = lexer.exec(pgn);
    if (!match) throw new Error(`Invalid PGN at character ${offset}`);
    offset = lexer.lastIndex;
    if (!/^\s|^%/.test(match[0])) tokens.push(match[0]);
  }
  if (tokens.length > 30000) throw new Error('PGN token limit exceeded');
  let cursor = 0;
  let nodes = 0;
  const games: ParsedPgn[] = [];
  while (cursor < tokens.length) {
    const tags: Record<string, string> = {};
    while (tokens[cursor]?.startsWith('[')) {
      const match = /^\[([A-Za-z0-9_]+)\s+"((?:\\.|[^"\\])*)"\s*\]$/.exec(tokens[cursor++]!)!;
      if (Object.hasOwn(tags, match[1]!)) throw new Error('Duplicate PGN tag');
      tags[match[1]!] = match[2]!.replace(/\\(["\\])/g, '$1');
    }
    if (tags.Variant && tags.Variant.toLowerCase() !== 'standard')
      throw new Error('Only standard chess is supported');
    const chess = new Chess(tags.FEN);
    const root = node(chess.fen(), '', 0);
    let result = '*';
    const sequence = (start: RepertoireNode, depth: number): void => {
      if (depth > 32) throw new Error('PGN variation depth exceeded');
      let current = start;
      let previous = start;
      const leading: string[] = [];
      while (cursor < tokens.length) {
        let token = tokens[cursor]!;
        if (token.startsWith('[')) {
          if (depth) throw new Error('Unclosed PGN variation');
          return;
        }
        cursor++;
        if (token === ')') {
          if (!depth) throw new Error('Unexpected variation close');
          if (current === start) throw new Error('Empty PGN variation');
          return;
        }
        if (token === '(') {
          if (current === start) throw new Error('Variation has no preceding move');
          sequence(previous, depth + 1);
          continue;
        }
        if (token.startsWith('{') || token.startsWith(';')) {
          const comment = token.startsWith('{') ? token.slice(1, -1).trim() : token.slice(1).trim();
          if (depth && current === start) leading.push(comment);
          else current.comments.push(comment);
          continue;
        }
        if (token.startsWith('$')) {
          if (current === start) throw new Error('PGN glyph has no preceding move');
          const nag = Number(token.slice(1));
          if (nag > 255) throw new Error('Invalid PGN annotation glyph');
          current.nags.push(nag);
          continue;
        }
        token = token.replace(/^\d+\.(?:\.\.)?/, '');
        if (!token || token === '...') continue;
        if (/^(1-0|0-1|1\/2-1\/2|\*)$/.test(token)) {
          if (depth) continue;
          result = token;
          while (tokens[cursor]?.startsWith('{') || tokens[cursor]?.startsWith(';')) {
            const comment = tokens[cursor++]!;
            current.comments.push(
              comment.startsWith('{') ? comment.slice(1, -1).trim() : comment.slice(1).trim(),
            );
          }
          return;
        }
        const glyph = /(\!\!|\?\?|\!\?|\?\!|\!|\?)$/.exec(token)?.[0];
        token = token.replace(/(\!\!|\?\?|\!\?|\?\!|\!|\?)$/, '');
        const board = new Chess(current.fen);
        const move = board.move(token, { strict: true });
        const child = node(
          board.fen(),
          current.path ? `${current.path}.${current.children.length}` : `${current.children.length}`,
          current.ply + 1,
        );
        if (child.ply > 512) throw new Error('PGN line exceeds 512 plies');
        child.san = move.san;
        child.leadingComments.push(...leading.splice(0));
        child.uci = move.from + move.to + (move.promotion ?? '');
        if (glyph) child.nags.push(['', '!', '?', '!!', '??', '!?', '?!'].indexOf(glyph));
        previous = current;
        current.children.push(child);
        current = child;
        if (++nodes > 10000) throw new Error('PGN node limit exceeded');
      }
      if (depth) throw new Error('Unclosed PGN variation');
    };
    sequence(root, 0);
    if (tags.Result && tags.Result !== result) throw new Error('PGN result tag differs from movetext');
    tags.Result = result;
    // The tree hash includes root comments, every variation, all annotations, and starting FEN.
    const semantic = (n: RepertoireNode): unknown => [
      n.uci ?? null,
      n.fen,
      n.leadingComments,
      n.comments,
      n.nags,
      n.children.map(semantic),
    ];
    const treeRevision = digest(semantic(root));
    const normalizedTags = Object.fromEntries(Object.entries(tags).sort(([a], [b]) => a.localeCompare(b)));
    games.push({
      tags,
      root,
      treeRevision,
      revision: digest([normalizedTags, treeRevision, result]),
      pgn: '',
    });
    if (games.length > 64) throw new Error('Study exceeds 64 chapters');
  }
  if (!games.length) throw new Error('PGN contains no games');
  for (const game of games) game.pgn = writePgn(game);
  return games;
}

export function writePgn(game: Pick<ParsedPgn, 'tags' | 'root'>): string {
  const escape = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const comments = (n: RepertoireNode) => n.comments.map(c => `{ ${c} }`).join(' ');
  const moveText = (n: RepertoireNode, parent: RepertoireNode): string => {
    const fields = parent.fen.split(' ');
    return `${n.leadingComments.map(c => `{ ${c} }`).join(' ')} ${fields[5]}${fields[1] === 'w' ? '.' : '...'} ${n.san} ${n.nags.map(g => `$${g}`).join(' ')} ${comments(n)}`.trim();
  };
  const line = (parent: RepertoireNode): string => {
    const main = parent.children[0];
    if (!main) return '';
    const alternatives = parent.children
      .slice(1)
      .map(n => `( ${moveText(n, parent)} ${line(n)} )`)
      .join(' ');
    return `${moveText(main, parent)} ${alternatives} ${line(main)}`.trim();
  };
  return `${Object.entries(game.tags)
    .map(([k, v]) => `[${k} "${escape(v)}"]`)
    .join('\n')}\n\n${comments(game.root)} ${line(game.root)} ${game.tags.Result ?? '*'}`.trim();
}
