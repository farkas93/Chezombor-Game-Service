import { describe, it, expect } from 'vitest';
import { createInitialState, applyAction, computeVictoryPoints } from '@/lib/games/catan/engine';
import { CatanGame } from '@/lib/games/catan';
import { getBoardGeometry } from '@/lib/games/catan/board';
import {
  completeSetup,
  handOf,
  legalRoadEdge,
  legalSettlementVertex,
  pickLegalVertex,
} from './helpers';
import { CatanState, CatanResources } from '@/types';
import { CATAN_RESOURCES } from '@/lib/games/catan/rules';

const TOTAL_CARDS = 25;
const SUPPLY_PER_RESOURCE = 19;

function greedyDiscard(state: CatanState): CatanState {
  if (state.pendingDiscard === null) return state;
  const counts: Partial<CatanResources> = {};
  let remaining = state.pendingDiscard;
  const order = [...CATAN_RESOURCES].sort(
    (a, b) => state.players[state.currentPlayer].resources[b] - state.players[state.currentPlayer].resources[a],
  );
  for (const resource of order) {
    const held = state.players[state.currentPlayer].resources[resource];
    while (remaining > 0 && (counts[resource] ?? 0) < held) {
      counts[resource] = (counts[resource] ?? 0) + 1;
      remaining--;
    }
  }
  const result = applyAction(state, { type: 'discard_resources', counts });
  expect(result.ok, `discard failed: ${result.error}`).toBe(true);
  return result.state;
}

function resolveRobber(state: CatanState): CatanState {
  if (!state.pendingRobberMove) return state;
  const geo = getBoardGeometry();
  const hasBuilding = (p: { settlements: string[]; cities: string[] }, h: number) =>
    p.settlements.some((v) => (geo.vertexHexes.get(v) ?? []).includes(h)) ||
    p.cities.some((v) => (geo.vertexHexes.get(v) ?? []).includes(h));
  let target = (state.robberHex + 1) % state.hexes.length;
  let stealFrom: number | undefined;
  for (let h = 0; h < state.hexes.length; h++) {
    if (h === state.robberHex) continue;
    const victim = state.players.find(
      (p) => p.seat !== state.currentPlayer && handOf(state, p.seat) > 0 && hasBuilding(p, h),
    );
    if (victim) {
      target = h;
      stealFrom = victim.seat;
      break;
    }
  }
  const result = applyAction(state, { type: 'move_robber', toHex: target, stealFrom });
  expect(result.ok).toBe(true);
  return result.state;
}

function tryBuild(state: CatanState): CatanState {
  const seat = state.currentPlayer;
  const settlementVertex = legalSettlementVertex(state, seat);
  if (settlementVertex) {
    const result = applyAction(state, { type: 'build_settlement', vertex: settlementVertex });
    if (result.ok) return result.state;
  }
  const roadEdge = legalRoadEdge(state, seat);
  if (roadEdge) {
    const result = applyAction(state, { type: 'build_road', edge: roadEdge });
    if (result.ok) return result.state;
  }
  return state;
}

function checkInvariants(state: CatanState) {
  // Resource conservation: supply + all hands == 19 per resource.
  for (const resource of CATAN_RESOURCES) {
    const total =
      state.supply[resource] +
      state.players.reduce((sum, p) => sum + p.resources[resource], 0);
    expect(total).toBe(SUPPLY_PER_RESOURCE);
  }
  // Card conservation: deck + discard + all hands == 25.
  const cards =
    state.deck.length +
    state.deckDiscard.length +
    state.players.reduce((sum, p) => sum + p.devCards.length, 0);
  expect(cards).toBe(TOTAL_CARDS);
  // Piece limits.
  for (const p of state.players) {
    expect(p.roads.length).toBeLessThanOrEqual(15);
    expect(p.settlements.length).toBeLessThanOrEqual(5);
    expect(p.cities.length).toBeLessThanOrEqual(4);
  }
  // Board shape.
  expect(state.hexes).toHaveLength(19);
  expect(state.ports).toHaveLength(9);
  // Ended games have a legitimate winner.
  if (state.phase === 'ended') {
    expect(state.winner).not.toBeNull();
    expect(computeVictoryPoints(state, state.winner!)).toBeGreaterThanOrEqual(10);
  } else {
    for (const p of state.players) {
      expect(computeVictoryPoints(state, p.seat)).toBeLessThan(10);
    }
  }
}

function playTurn(state: CatanState): CatanState {
  const roll = applyAction(state, { type: 'roll' });
  expect(roll.ok).toBe(true);
  let s = greedyDiscard(roll.state);
  s = resolveRobber(s);
  s = tryBuild(s);
  const end = applyAction(s, { type: 'end_turn' });
  expect(end.ok).toBe(true);
  return end.state;
}

function playGame(seed: number, maxTurns: number): { state: CatanState; turns: number } {
  let s = completeSetup(createInitialState(3, seed));
  checkInvariants(s);
  let turns = 0;
  while (s.phase === 'action' && turns < maxTurns) {
    s = playTurn(s);
    checkInvariants(s);
    turns++;
  }
  return { state: s, turns };
}

describe('catan replay and invariants', () => {
  it('replays identically from the same seed', () => {
    const a = playGame(123, 120);
    const b = playGame(123, 120);
    expect(JSON.stringify(a.state)).toBe(JSON.stringify(b.state));
    expect(a.turns).toBe(b.turns);
  });

  it('different seeds produce different boards', () => {
    const a = createInitialState(3, 1);
    const b = createInitialState(3, 2);
    expect(JSON.stringify(a.hexes)).not.toBe(JSON.stringify(b.hexes));
  });

  it('a seeded game runs many turns without breaking invariants', () => {
    const { state, turns } = playGame(777, 60);
    expect(turns).toBe(60);
    expect(state.phase).toBe('action');
  });

  it('builds accumulate victory points toward a win', () => {
    // Greedy building should eventually push someone to 10 VP or plateau;
    // either way VP never exceeds the piece/award maximum mid-game.
    const { state } = playGame(2024, 150);
    for (const p of state.players) {
      const vp = computeVictoryPoints(state, p.seat);
      expect(vp).toBeGreaterThanOrEqual(0);
      if (state.phase !== 'ended') {
        expect(vp).toBeLessThan(10);
      }
    }
  });

  it('the facade matches the engine contract', () => {
    const state = CatanGame.createInitialState(3, 5);
    expect(state.phase).toBe('setup');
    expect(CatanGame.checkGameEnd(state)).toBeNull();

    // Illegal actions throw, like ChessGame.processMove.
    expect(() => CatanGame.processMove(state, { type: 'roll' })).toThrow();

    const vertex = pickLegalVertex(state);
    const next = CatanGame.processMove(state, { type: 'place_settlement', vertex });
    expect(next.setup!.stepKind).toBe('road');
    expect(CatanGame.victoryPoints(next, state.setup!.order[0])).toBe(1);
  });

  it('the facade reports the winner once the game ended', () => {
    // Drive a quick win: 9 VP + one city upgrade.
    let s = completeSetup(createInitialState(3, 9));
    const seat = s.currentPlayer;
    const vertices = [...new Set(s.hexes.flatMap((_, i) => [`v${i}a`, `v${i}b`]))];
    s.players[seat].settlements = vertices.slice(0, 5);
    s.players[seat].cities = vertices.slice(5, 7);
    s.players[seat].resources = { brick: 0, lumber: 0, wool: 0, grain: 2, ore: 3 };
    expect(computeVictoryPoints(s, seat)).toBe(9);

    const after = CatanGame.processMove(s, { type: 'build_city', vertex: s.players[seat].settlements[0] });
    expect(CatanGame.checkGameEnd(after)).toEqual({ winner: seat });
  });
});