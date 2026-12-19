import { describe, it, expect } from 'vitest';
import { createInitialState, applyAction, computeVictoryPoints } from '@/lib/games/catan/engine';
import { getBoardGeometry } from '@/lib/games/catan/board';
import {
  completeSetup,
  giveResources,
  clearAllHands,
  legalRoadEdge,
} from './helpers';
import { CatanState } from '@/types';
import { BUILD_COSTS, DEV_DECK_COMPOSITION } from '@/lib/games/catan/rules';

function inActionPhase(seed = 42): CatanState {
  return completeSetup(createInitialState(3, seed));
}

function buyable(state: CatanState): CatanState {
  clearAllHands(state);
  giveResources(state, state.currentPlayer, BUILD_COSTS.devCard);
  return state;
}

describe('catan dev cards: buying', () => {
  it('buys a card for ore + wool + grain', () => {
    const state = buyable(inActionPhase());
    const seat = state.currentPlayer;
    const deckBefore = state.deck.length;

    const result = applyAction(state, { type: 'buy_dev_card' });
    expect(result.ok).toBe(true);
    expect(result.state.players[seat].devCards).toHaveLength(1);
    expect(result.state.deck).toHaveLength(deckBefore - 1);
    expect(result.state.boughtDevCardThisTurn).toBe(true);
    expect(result.state.players[seat].resources.ore).toBe(0);
    expect(result.state.players[seat].resources.wool).toBe(0);
    expect(result.state.players[seat].resources.grain).toBe(0);
  });

  it('allows only one purchase per turn', () => {
    const state = buyable(inActionPhase());
    const first = applyAction(state, { type: 'buy_dev_card' });
    expect(first.ok).toBe(true);
    const second = applyAction(first.state, { type: 'buy_dev_card' });
    expect(second.ok).toBe(false);
    expect(second.error).toMatch(/already bought/i);
  });

  it('rejects a purchase without resources', () => {
    const state = inActionPhase();
    clearAllHands(state);
    const result = applyAction(state, { type: 'buy_dev_card' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/not enough resources/i);
  });

  it('reshuffles the discard pile when the deck is exhausted', () => {
    const state = buyable(inActionPhase());
    state.deck = [];
    state.deckDiscard = ['knight', 'monopoly'];

    const result = applyAction(state, { type: 'buy_dev_card' });
    expect(result.ok).toBe(true);
    expect(result.state.players[state.currentPlayer].devCards).toHaveLength(1);
    expect(result.state.deck).toHaveLength(1);
    expect(result.state.deckDiscard).toHaveLength(0);
  });

  it('fails when both deck and discard are empty', () => {
    const state = buyable(inActionPhase());
    state.deck = [];
    state.deckDiscard = [];
    const result = applyAction(state, { type: 'buy_dev_card' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/deck is empty/i);
  });

  it('the deck holds the official 25-card composition', () => {
    const state = createInitialState(3, 42);
    expect(state.deck).toHaveLength(
      Object.values(DEV_DECK_COMPOSITION).reduce((a, b) => a + b, 0),
    );
    const counts = state.deck.reduce<Record<string, number>>((acc, card) => {
      acc[card] = (acc[card] ?? 0) + 1;
      return acc;
    }, {});
    expect(counts).toEqual({ ...DEV_DECK_COMPOSITION });
  });
});

describe('catan dev cards: playing', () => {
  it('knight moves the robber and counts toward the army', () => {
    const state = inActionPhase();
    state.players[state.currentPlayer].devCards.push('knight');

    const result = applyAction(state, { type: 'play_knight' });
    expect(result.ok).toBe(true);
    expect(result.state.pendingRobberMove).toBe(true);
    expect(result.state.players[state.currentPlayer].knightsPlayed).toBe(1);
    expect(result.state.players[state.currentPlayer].devCards).toHaveLength(0);
    expect(result.state.deckDiscard).toContain('knight');
    expect(result.state.devCardPlayedThisTurn).toBe(true);
  });

  it('three knights claim the largest army award (+2 VP)', () => {
    const state = inActionPhase();
    const seat = state.currentPlayer;
    state.players[seat].devCards.push('knight', 'knight', 'knight');
    const vpBefore = computeVictoryPoints(state, seat);

    let current = state;
    for (let i = 0; i < 3; i++) {
      // One play per turn and the knight's robber move must resolve first;
      // shortcuts for a unit test of the award itself.
      current.devCardPlayedThisTurn = false;
      current.pendingRobberMove = false;
      const result = applyAction(current, { type: 'play_knight' });
      expect(result.ok).toBe(true);
      current = result.state;
    }
    expect(current.largestArmy.holder).toBe(seat);
    expect(current.largestArmy.size).toBe(3);
    expect(computeVictoryPoints(current, seat)).toBe(vpBefore + 2);
  });

  it('playing a knight without the card fails', () => {
    const state = inActionPhase();
    const result = applyAction(state, { type: 'play_knight' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/no knight/i);
  });

  it('only one dev card per turn', () => {
    const state = inActionPhase();
    state.players[state.currentPlayer].devCards.push('knight', 'monopoly');
    const first = applyAction(state, { type: 'play_knight' });
    expect(first.ok).toBe(true);
    first.state.pendingRobberMove = false; // resolve the knight's move (shortcut)
    const second = applyAction(first.state, { type: 'play_monopoly', resource: 'brick' });
    expect(second.ok).toBe(false);
    expect(second.error).toMatch(/already played/i);
  });

  it('monopoly takes every opponent card of the resource', () => {
    const state = inActionPhase();
    clearAllHands(state);
    const seat = state.currentPlayer;
    state.players[seat].devCards.push('monopoly');
    giveResources(state, (seat + 1) % 3, { brick: 3 });
    giveResources(state, (seat + 2) % 3, { brick: 2, wool: 1 });
    const supplyBefore = state.supply.brick;

    const result = applyAction(state, { type: 'play_monopoly', resource: 'brick' });
    expect(result.ok).toBe(true);
    expect(result.state.players[seat].resources.brick).toBe(5);
    expect(result.state.players[(seat + 1) % 3].resources.brick).toBe(0);
    expect(result.state.players[(seat + 2) % 3].resources.brick).toBe(0);
    // Wool is untouched; supply is unchanged by a monopoly.
    expect(result.state.players[(seat + 2) % 3].resources.wool).toBe(1);
    expect(result.state.supply.brick).toBe(supplyBefore);
    expect(result.state.deckDiscard).toContain('monopoly');
  });

  it('road building places two free connected roads', () => {
    const state = inActionPhase();
    const seat = state.currentPlayer;
    state.players[seat].devCards.push('roadBuilding');
    const first = legalRoadEdge(state, seat);
    expect(first).not.toBeNull();

    // A second edge touching the first road's network.
    const geo = getBoardGeometry();
    const [a, b] = geo.edgeVertices.get(first!)!;
    let second: string | null = null;
    const occupied = new Set<string>();
    for (const p of state.players) p.roads.forEach((e) => occupied.add(e));
    for (const v of [a, b]) {
      for (const e of geo.vertexEdges.get(v) ?? []) {
        if (e !== first && !occupied.has(e)) {
          second = e;
          break;
        }
      }
      if (second) break;
    }
    expect(second).not.toBeNull();
    const roadsBefore = state.players[seat].roads.length;

    const result = applyAction(state, { type: 'play_road_building', edges: [first!, second!] });
    expect(result.ok).toBe(true);
    expect(result.state.players[seat].roads).toHaveLength(roadsBefore + 2);
    expect(result.state.players[seat].devCards).toHaveLength(0);
    expect(result.state.deckDiscard).toContain('roadBuilding');
  });

  it('road building rejects disconnected or duplicate edges', () => {
    const state = inActionPhase();
    const seat = state.currentPlayer;
    state.players[seat].devCards.push('roadBuilding');
    const first = legalRoadEdge(state, seat)!;
    const dup = applyAction(state, { type: 'play_road_building', edges: [first, first] });
    expect(dup.ok).toBe(false);

    // Find an edge far from the seat's network.
    let stray: string | null = null;
    const occupied = new Set<string>();
    for (const p of state.players) p.roads.forEach((e) => occupied.add(e));
    for (const [edge] of getBoardGeometry().edgeVertices) {
      if (occupied.has(edge) || edge === first) continue;
      const [x, y] = getBoardGeometry().edgeVertices.get(edge)!;
      const touchesSeat =
        state.players[seat].settlements.includes(x) ||
        state.players[seat].settlements.includes(y) ||
        state.players[seat].cities.includes(x) ||
        state.players[seat].cities.includes(y) ||
        (getBoardGeometry().vertexEdges.get(x) ?? []).some((e) => state.players[seat].roads.includes(e)) ||
        (getBoardGeometry().vertexEdges.get(y) ?? []).some((e) => state.players[seat].roads.includes(e));
      if (!touchesSeat) {
        stray = edge;
        break;
      }
    }
    expect(stray).not.toBeNull();
    const bad = applyAction(state, { type: 'play_road_building', edges: [first, stray!] });
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/illegal road/i);
  });

  it('year of plenty takes two resources from the supply', () => {
    const state = inActionPhase();
    const seat = state.currentPlayer;
    state.players[seat].devCards.push('yearOfPlenty');
    const brickBefore = state.players[seat].resources.brick;
    const supplyBefore = state.supply.brick;

    const result = applyAction(state, {
      type: 'play_year_of_plenty',
      choices: ['brick', 'brick'],
    });
    expect(result.ok).toBe(true);
    expect(result.state.players[seat].resources.brick).toBe(brickBefore + 2);
    expect(result.state.supply.brick).toBe(supplyBefore - 2);
    expect(result.state.deckDiscard).toContain('yearOfPlenty');
  });

  it('year of plenty fails on a supply shortage', () => {
    const state = inActionPhase();
    state.players[state.currentPlayer].devCards.push('yearOfPlenty');
    state.supply.ore = 0;
    const result = applyAction(state, {
      type: 'play_year_of_plenty',
      choices: ['ore', 'brick'],
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/supply/i);
  });
});