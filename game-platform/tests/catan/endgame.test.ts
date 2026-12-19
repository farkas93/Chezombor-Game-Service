import { describe, it, expect } from 'vitest';
import { createInitialState, applyAction, computeVictoryPoints } from '@/lib/games/catan/engine';
import { completeSetup, giveResources, clearAllHands, findRoadChain } from './helpers';
import { CatanState } from '@/types';
import { WINNING_VP, BUILD_COSTS } from '@/lib/games/catan/rules';

function inActionPhase(seed = 42): CatanState {
  return completeSetup(createInitialState(3, seed));
}

// Builds a seat up to `vp` using settlements/cities/dev cards/awards directly.
function setVictoryPoints(
  state: CatanState,
  seat: number,
  settlements: number,
  cities: number,
): void {
  const vertices = [...new Set(
    state.hexes.flatMap((_, i) => [`${i}:0`, `${i}:1`]),
  )];
  state.players[seat].settlements = vertices.slice(0, settlements);
  state.players[seat].cities = vertices.slice(settlements, settlements + cities);
}

describe('catan victory points', () => {
  it('sums buildings, victory-point cards and awards', () => {
    const state = inActionPhase();
    const seat = state.currentPlayer;
    clearAllHands(state);
    state.players[seat].settlements = ['v1', 'v2'];
    state.players[seat].cities = ['v3'];
    state.players[seat].devCards.push('victoryPoint');
    state.longestRoad = { holder: seat, length: 5 };
    state.largestArmy = { holder: seat, size: 3 };
    // 2 settlements + 1 city + 1 VP card + longest road + largest army
    expect(computeVictoryPoints(state, seat)).toBe(2 + 2 + 1 + 2 + 2);
  });
});

describe('catan longest road award', () => {
  it('awards at 5 roads, keeps the incumbent on ties, and drops below 5', () => {
    const state = inActionPhase();
    const seat = state.currentPlayer;
    const chain = findRoadChain(5);
    expect(chain).not.toBeNull();
    state.players[seat].roads = [...chain!];
    state.hasRolled = true; // end_turn only needs the flag; awards run on any action

    let s = applyAction(state, { type: 'end_turn' }).state;
    expect(s.longestRoad.holder).toBe(seat);
    expect(s.longestRoad.length).toBe(5);

    // A tied challenger does not take the award from the incumbent.
    const rival = (seat + 1) % s.players.length;
    const rivalChain = findRoadChain(5, new Set(chain!));
    expect(rivalChain).not.toBeNull();
    s.players[rival].roads = [...rivalChain!];
    s.hasRolled = true;
    s = applyAction(s, { type: 'end_turn' }).state;
    expect(s.longestRoad.holder).toBe(seat);

    // Breaking the incumbent's road below 5 (and clearing the rival) loses it.
    s.players[seat].roads = chain!.slice(0, 3);
    s.players[rival].roads = [];
    s.hasRolled = true;
    s = applyAction(s, { type: 'end_turn' }).state;
    expect(s.longestRoad.holder).toBeNull();
    expect(s.longestRoad.length).toBe(0);
  });

  it('longest road adds 2 VP to its holder', () => {
    const state = inActionPhase();
    const seat = state.currentPlayer;
    const before = computeVictoryPoints(state, seat);
    state.players[seat].roads = findRoadChain(5)!;
    state.hasRolled = true;
    const s = applyAction(state, { type: 'end_turn' }).state;
    expect(s.longestRoad.holder).toBe(seat);
    expect(computeVictoryPoints(s, seat)).toBe(before + 2);
  });
});

describe('catan endgame', () => {
  it('building a city to 10 VP ends the game', () => {
    const state = inActionPhase();
    const seat = state.currentPlayer;
    clearAllHands(state);
    // 5 settlements + 2 cities = 9 VP; one upgrade reaches 10.
    setVictoryPoints(state, seat, 5, 2);
    expect(computeVictoryPoints(state, seat)).toBe(9);
    giveResources(state, seat, BUILD_COSTS.city);

    const target = state.players[seat].settlements[0];
    const result = applyAction(state, { type: 'build_city', vertex: target });
    expect(result.ok).toBe(true);
    expect(result.state.phase).toBe('ended');
    expect(result.state.ended).toBe(true);
    expect(result.state.winner).toBe(seat);
    expect(computeVictoryPoints(result.state, seat)).toBe(WINNING_VP);

    const after = applyAction(result.state, { type: 'roll' });
    expect(after.ok).toBe(false);
    expect(after.error).toMatch(/game has ended/i);
  });

  it('drawing the last victory-point card can win immediately', () => {
    const state = inActionPhase();
    const seat = state.currentPlayer;
    clearAllHands(state);
    setVictoryPoints(state, seat, 5, 2); // 9 VP
    giveResources(state, seat, BUILD_COSTS.devCard);
    state.deck = ['victoryPoint'];

    const result = applyAction(state, { type: 'buy_dev_card' });
    expect(result.ok).toBe(true);
    expect(result.state.phase).toBe('ended');
    expect(result.state.winner).toBe(seat);
  });

  it('ties at 10+ VP go to the lowest seat', () => {
    const state = inActionPhase();
    clearAllHands(state);
    setVictoryPoints(state, 1, 6, 2); // 10 VP
    setVictoryPoints(state, 2, 6, 2); // 10 VP
    state.hasRolled = true;
    const s = applyAction(state, { type: 'end_turn' }).state;
    expect(s.phase).toBe('ended');
    expect(s.winner).toBe(1);
  });
});