import { describe, it, expect } from 'vitest';
import { rngNext, rngInt, rngShuffle } from '@/lib/games/catan/rng';

describe('catan rng (mulberry32, pure)', () => {
  it('is deterministic: same state produces the same sequence', () => {
    let a = 12345;
    let b = 12345;
    for (let i = 0; i < 100; i++) {
      const [va, na] = rngNext(a);
      const [vb, nb] = rngNext(b);
      expect(va).toBe(vb);
      a = na;
      b = nb;
    }
  });

  it('produces values in [0, 1)', () => {
    let state = 42;
    for (let i = 0; i < 1000; i++) {
      const [value, next] = rngNext(state);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
      state = next;
    }
  });

  it('has a roughly uniform distribution', () => {
    let state = 7;
    let sum = 0;
    const samples = 5000;
    for (let i = 0; i < samples; i++) {
      const [value, next] = rngNext(state);
      sum += value;
      state = next;
    }
    const mean = sum / samples;
    expect(mean).toBeGreaterThan(0.45);
    expect(mean).toBeLessThan(0.55);
  });

  it('rngInt stays within [0, maxExclusive)', () => {
    let state = 99;
    for (let i = 0; i < 500; i++) {
      const [value, next] = rngInt(state, 6);
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(6);
      state = next;
    }
  });

  it('rngInt(max=1) always returns 0', () => {
    let state = 5;
    for (let i = 0; i < 50; i++) {
      const [value, next] = rngInt(state, 1);
      expect(value).toBe(0);
      state = next;
    }
  });

  it('shuffle is deterministic and preserves the multiset', () => {
    const items = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const [first, stateAfter] = rngShuffle(2024, items);
    const [second] = rngShuffle(2024, items);
    expect(first).toEqual(second);
    expect([...first].sort((a, b) => a - b)).toEqual(items);
    expect(stateAfter).toBeTypeOf('number');
  });

  it('shuffle actually reorders (does not return identity for large inputs)', () => {
    const items = Array.from({ length: 30 }, (_, i) => i);
    const [shuffled] = rngShuffle(1, items);
    const identity = items.every((v, i) => shuffled[i] === v);
    expect(identity).toBe(false);
  });

  it('different seeds diverge', () => {
    const [a] = rngShuffle(1, [1, 2, 3, 4, 5, 6]);
    const [b] = rngShuffle(2, [1, 2, 3, 4, 5, 6]);
    expect(a).not.toEqual(b);
  });

  it('does not mutate the input array', () => {
    const items = [1, 2, 3];
    rngShuffle(3, items);
    expect(items).toEqual([1, 2, 3]);
  });
});
