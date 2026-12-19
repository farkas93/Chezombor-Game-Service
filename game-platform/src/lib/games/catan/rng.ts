// src/lib/games/catan/rng.ts

// Pure mulberry32. Every function returns [value, newState] so the generator
// state can be serialized inside CatanState, making games fully reproducible
// from a snapshot. No external dependencies.

export function rngNext(state: number): [number, number] {
  const a = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), a | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return [value, a];
}

export function rngInt(state: number, maxExclusive: number): [number, number] {
  const [value, next] = rngNext(state);
  return [Math.floor(value * maxExclusive), next];
}

export function rngShuffle<T>(state: number, items: readonly T[]): [T[], number] {
  const result = [...items];
  let next = state;
  for (let i = result.length - 1; i > 0; i--) {
    const [j, afterJ] = rngInt(next, i + 1);
    next = afterJ;
    const tmp = result[i];
    result[i] = result[j];
    result[j] = tmp;
  }
  return [result, next];
}
