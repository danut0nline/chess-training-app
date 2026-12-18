// Deterministic PRNG so a run's round order is reproducible from its seed.
const hashSeed = (seed: string): number => {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return h >>> 0;
};

export function seededShuffle<T>(items: T[], seed: string): T[] {
  let s = hashSeed(seed) || 1;
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
