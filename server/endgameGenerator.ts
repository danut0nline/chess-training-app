import {
  isGeneratedMaterialFamily,
  validateEndgameChallenge,
  type EndgameChallenge,
  type GeneratedMaterialFamily,
  type EndgameObjective,
  type EndgameSide,
} from '../shared/endgame.ts';
import { createSyzygyClient, type SyzygyQueryResult } from './syzygy.ts';

export type { GeneratedMaterialFamily } from '../shared/endgame.ts';
export const ENDGAME_GENERATOR_MAX_CANDIDATES = 8;
export const ENDGAME_GENERATOR_DEFAULT_CANDIDATES = 8;

export interface EndgameGeneratorOptions {
  materialFamily: GeneratedMaterialFamily;
  objective: EndgameObjective;
  sideToTrain?: EndgameSide;
  seed: string;
  maxCandidates?: number;
}

export type EndgameGenerationResult =
  | {
      kind: 'found';
      challenge: EndgameChallenge;
      seed: string;
      candidatesGenerated: number;
      probes: number;
    }
  | {
      kind: 'no-candidate';
      reason: 'budget-exhausted' | 'invalid-request';
      seed: string;
      candidatesGenerated: number;
      probes: number;
    }
  | {
      kind: 'upstream-error';
      reason: 'timeout' | 'failure';
      seed: string;
      candidatesGenerated: number;
      probes: number;
    };

export type EndgameProbe = (fen: string) => Promise<SyzygyQueryResult>;

const defaultProbe = createSyzygyClient(globalThis.fetch);

function hashSeed(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function randomGenerator(seed: string): () => number {
  let state = hashSeed(seed);
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function defaultTrainingSide(family: GeneratedMaterialFamily): EndgameSide {
  const [white, black] = family.split('v');
  const whiteExtras = (white?.length ?? 1) - 1;
  const blackExtras = (black?.length ?? 1) - 1;
  return whiteExtras >= blackExtras ? 'white' : 'black';
}

function randomSquare(piece: string, occupied: Set<number>, random: () => number): number {
  const available: number[] = [];
  for (let square = 0; square < 64; square++) {
    const rank = Math.floor(square / 8);
    if (occupied.has(square) || (piece.toLowerCase() === 'p' && (rank === 0 || rank === 7))) continue;
    available.push(square);
  }
  return available[Math.floor(random() * available.length)]!;
}

function fenFor(family: GeneratedMaterialFamily, turn: EndgameSide, random: () => number): string {
  const [white, black] = family.split('v') as [string, string];
  const pieces = new Map<number, string>();
  const occupied = new Set<number>();
  const placeSide = (material: string, color: 'w' | 'b') => {
    for (const piece of material) {
      const square = randomSquare(piece, occupied, random);
      occupied.add(square);
      pieces.set(square, color === 'w' ? piece : piece.toLowerCase());
    }
  };
  placeSide(white, 'w');
  placeSide(black, 'b');

  const ranks: string[] = [];
  for (let rank = 7; rank >= 0; rank--) {
    let row = '';
    let empty = 0;
    for (let file = 0; file < 8; file++) {
      const piece = pieces.get(rank * 8 + file);
      if (piece) {
        if (empty > 0) row += empty;
        row += piece;
        empty = 0;
      } else {
        empty++;
      }
    }
    if (empty > 0) row += empty;
    ranks.push(row);
  }
  return `${ranks.join('/')} ${turn === 'white' ? 'w' : 'b'} - - 0 1`;
}

function validRequest(options: EndgameGeneratorOptions): boolean {
  return (
    isGeneratedMaterialFamily(options.materialFamily) &&
    (options.objective === 'win' || options.objective === 'draw') &&
    (options.sideToTrain === undefined ||
      options.sideToTrain === 'white' ||
      options.sideToTrain === 'black') &&
    typeof options.seed === 'string' &&
    options.seed.length > 0 &&
    options.seed.length <= 128 &&
    (options.maxCandidates === undefined ||
      (Number.isSafeInteger(options.maxCandidates) &&
        options.maxCandidates > 0 &&
        options.maxCandidates <= ENDGAME_GENERATOR_MAX_CANDIDATES))
  );
}

/**
 * Samples a reproducible, bounded set of legal pawn-versus-king positions and
 * retains only Syzygy-supported positions whose WDL meets the requested goal.
 */
export async function generateEndgameChallenge(
  options: EndgameGeneratorOptions,
  probe: EndgameProbe = defaultProbe,
): Promise<EndgameGenerationResult> {
  if (!validRequest(options)) {
    return {
      kind: 'no-candidate',
      reason: 'invalid-request',
      seed: typeof options.seed === 'string' ? options.seed.slice(0, 128) : '',
      candidatesGenerated: 0,
      probes: 0,
    };
  }

  const budget = options.maxCandidates ?? ENDGAME_GENERATOR_DEFAULT_CANDIDATES;
  const sideToTrain = options.sideToTrain ?? defaultTrainingSide(options.materialFamily);
  const random = randomGenerator(options.seed);
  const seen = new Set<string>();
  let probes = 0;
  let sawTimeout = false;
  let sawFailure = false;

  for (let candidatesGenerated = 1; candidatesGenerated <= budget; candidatesGenerated++) {
    const fen = fenFor(options.materialFamily, sideToTrain, random);
    if (seen.has(fen)) continue;
    seen.add(fen);

    // Validate legality and family before making any upstream request. A
    // placeholder result is used only for the contract's structural checks;
    // the returned challenge is always rebuilt using the actual Syzygy result.
    const structurallyValid = validateEndgameChallenge({
      materialFamily: options.materialFamily,
      fen,
      objective: options.objective,
      sideToTrain,
      tablebase: { source: 'syzygy', wdl: options.objective === 'win' ? 2 : 0, dtz: 0 },
    });
    if (!structurallyValid.ok) continue;

    probes++;
    const result = await probe(structurallyValid.value.normalizedFen);
    if (result.kind === 'timeout') {
      sawTimeout = true;
      continue;
    }
    if (result.kind === 'failure') {
      sawFailure = true;
      continue;
    }
    if (result.kind === 'unsupported') continue;

    const challenge = validateEndgameChallenge({
      materialFamily: options.materialFamily,
      fen: structurallyValid.value.normalizedFen,
      objective: options.objective,
      sideToTrain,
      tablebase: {
        source: 'syzygy',
        wdl: result.evaluation.wdl,
        dtz: result.evaluation.dtz,
      },
    });
    if (!challenge.ok) continue;

    return {
      kind: 'found',
      challenge: challenge.value,
      seed: options.seed,
      candidatesGenerated,
      probes,
    };
  }

  if (sawTimeout || sawFailure) {
    return {
      kind: 'upstream-error',
      reason: sawTimeout ? 'timeout' : 'failure',
      seed: options.seed,
      candidatesGenerated: budget,
      probes,
    };
  }

  return {
    kind: 'no-candidate',
    reason: 'budget-exhausted',
    seed: options.seed,
    candidatesGenerated: budget,
    probes,
  };
}
