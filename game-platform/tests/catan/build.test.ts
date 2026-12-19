import { describe, it, expect } from 'vitest';
import {
  createInitialState,
  applyAction,
  computeVictoryPoints,
} from '@/lib/games/catan/engine';
import { getBoardGeometry } from '@/lib/games/catan/board';
import {
  completeSetup,
  giveResources,
  clearAllHands,
  legalRoadEdge,
  legalSettlementVertex,
  disconnectedRoadEdge,
} from './helpers';
import { CatanState } from '@/types';
import { BUILD_COSTS, PIECE_LIMITS } from '@/lib/games/catan/rules';

function inActionPhase(seed = 42): CatanState {
  return completeSetup(createInitialState(3, seed));
}

function fullResources(state: CatanState, seat: number): void {
  clearAllHands(state);
  giveResources(state, seat, { brick: 9, lumber: 9, wool: 9, grain: 9, ore: 9 });
}

function allEdgeKeys(state: CatanState): string[] {
  return [...getBoardGeometry().edgeVertices.keys()];
}

describe('catan builds', () => {
  it('builds a road for brick + lumber and extends the network', () => {
    const state = inActionPhase();
    fullResources(state, state.currentPlayer);
    const seat = state.currentPlayer;
    const edge = legalRoadEdge(state, seat);
    expect(edge).not.toBeNull();

    const before = {
      roads: state.players[seat].roads.length,
      brick: state.players[seat].resources.brick,
      lumber: state.players[seat].resources.lumber,
    };
    const result = applyAction(state, { type: 'build_road', edge: edge! });
    expect(result.ok).toBe(true);
    expect(result.state.players[seat].roads).toContain(edge);
    expect(result.state.players[seat].roads.length).toBe(before.roads + 1);
    expect(result.state.players[seat].resources.brick).toBe(before.brick - 1);
    expect(result.state.players[seat].resources.lumber).toBe(before.lumber - 1);
  });

  it('rejects a road without resources', () => {
    const state = inActionPhase();
    clearAllHands(state);
    const edge = legalRoadEdge(state, state.currentPlayer);
    expect(edge).not.toBeNull();
    const result = applyAction(state, { type: 'build_road', edge: edge! });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/not enough resources/i);
  });

  it('rejects a road that does not connect to the seat network', () => {
    const state = inActionPhase();
    fullResources(state, state.currentPlayer);
    const edge = disconnectedRoadEdge(state, state.currentPlayer);
    expect(edge).not.toBeNull();
    const result = applyAction(state, { type: 'build_road', edge: edge! });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/illegal road placement/i);
  });

  it('rejects building on an edge that already has a road', () => {
    const state = inActionPhase();
    fullResources(state, state.currentPlayer);
    const existing = state.players[state.currentPlayer].roads[0];
    const result = applyAction(state, { type: 'build_road', edge: existing });
    expect(result.ok).toBe(false);
  });

  it('enforces the road limit', () => {
    const state = inActionPhase();
    fullResources(state, state.currentPlayer);
    state.players[state.currentPlayer].roads = allEdgeKeys(state).slice(0, PIECE_LIMITS.roads);
    const result = applyAction(state, { type: 'build_road', edge: 'any' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/road limit/i);
  });

  it('builds a settlement for the four-resource cost and adds 1 VP', () => {
    const state = inActionPhase();
    fullResources(state, state.currentPlayer);
    const seat = state.currentPlayer;
    const roadsAfterSetup = state.players[seat].roads.length;

    // Setup road ends sit next to our own settlements, so the distance rule
    // blocks them; extend the network until a legal vertex opens up.
    let current = state;
    let vertex = legalSettlementVertex(current, seat);
    let guard = 0;
    while (vertex === null && guard++ < 8) {
      const edge = legalRoadEdge(current, seat);
      expect(edge).not.toBeNull();
      const built = applyAction(current, { type: 'build_road', edge: edge! });
      expect(built.ok).toBe(true);
      current = built.state;
      vertex = legalSettlementVertex(current, seat);
    }
    expect(vertex).not.toBeNull();
    const roadsBuilt = current.players[seat].roads.length - roadsAfterSetup;
    const vpBefore = computeVictoryPoints(current, seat);

    const result = applyAction(current, { type: 'build_settlement', vertex: vertex! });
    expect(result.ok).toBe(true);
    expect(result.state.players[seat].settlements).toContain(vertex);
    expect(computeVictoryPoints(result.state, seat)).toBe(vpBefore + 1);
    expect(result.state.players[seat].resources.brick).toBe(9 - roadsBuilt - 1);
    expect(result.state.players[seat].resources.lumber).toBe(9 - roadsBuilt - 1);
    expect(result.state.players[seat].resources.wool).toBe(9 - 1);
    expect(result.state.players[seat].resources.grain).toBe(9 - 1);
  });

  it('rejects a settlement violating the distance rule', () => {
    const state = inActionPhase();
    fullResources(state, state.currentPlayer);
    const geo = getBoardGeometry();
    // A vertex adjacent to an existing building is always illegal.
    const existing = state.players[state.currentPlayer].settlements[0];
    const [a, b] = geo.edgeVertices.get(
      (geo.vertexEdges.get(existing) ?? [])[0] ?? '',
    ) ?? ['', ''];
    const neighbor = a === existing ? b : a;
    const result = applyAction(state, { type: 'build_settlement', vertex: neighbor });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/distance rule|occupied/i);
  });

  it('rejects a settlement not connected to the seat road network', () => {
    const state = inActionPhase();
    fullResources(state, state.currentPlayer);
    const geo = getBoardGeometry();
    // Find a distance-legal vertex with no road of the seat on any of its edges.
    const seat = state.currentPlayer;
    let target: string | null = null;
    for (const [vertex] of geo.vertexHexes) {
      const hasSeatRoad = (geo.vertexEdges.get(vertex) ?? []).some((e) =>
        state.players[seat].roads.includes(e),
      );
      const occupied = state.players.some(
        (p) => p.settlements.includes(vertex) || p.cities.includes(vertex),
      );
      const adjacentOccupied = (geo.vertexEdges.get(vertex) ?? []).some((e) => {
        const [x, y] = geo.edgeVertices.get(e)!;
        const other = x === vertex ? y : x;
        return state.players.some(
          (p) => p.settlements.includes(other) || p.cities.includes(other),
        );
      });
      if (!hasSeatRoad && !occupied && !adjacentOccupied) {
        target = vertex;
        break;
      }
    }
    expect(target).not.toBeNull();
    const result = applyAction(state, { type: 'build_settlement', vertex: target! });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/road network/i);
  });

  it('enforces the settlement limit', () => {
    const state = inActionPhase();
    fullResources(state, state.currentPlayer);
    const seat = state.currentPlayer;
    state.players[seat].settlements = allEdgeKeys(state)
      .flatMap((e) => [...getBoardGeometry().edgeVertices.get(e)!])
      .filter((v, i, arr) => arr.indexOf(v) === i)
      .slice(0, PIECE_LIMITS.settlements);
    const result = applyAction(state, { type: 'build_settlement', vertex: 'any' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/settlement limit/i);
  });

  it('upgrades a settlement to a city for grain + ore and nets +1 VP', () => {
    const state = inActionPhase();
    fullResources(state, state.currentPlayer);
    const seat = state.currentPlayer;
    const vertex = state.players[seat].settlements[0];
    const vpBefore = computeVictoryPoints(state, seat);

    const result = applyAction(state, { type: 'build_city', vertex });
    expect(result.ok).toBe(true);
    expect(result.state.players[seat].cities).toContain(vertex);
    expect(result.state.players[seat].settlements).not.toContain(vertex);
    expect(computeVictoryPoints(result.state, seat)).toBe(vpBefore + 1);
    expect(result.state.players[seat].resources.grain).toBe(9 - 2);
    expect(result.state.players[seat].resources.ore).toBe(9 - 3);
  });

  it('rejects upgrading a vertex without the seat settlement', () => {
    const state = inActionPhase();
    fullResources(state, state.currentPlayer);
    const other = (state.currentPlayer + 1) % state.players.length;
    const foreign = state.players[other].settlements[0];
    const result = applyAction(state, { type: 'build_city', vertex: foreign });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/no settlement/i);
  });

  it('enforces the city limit', () => {
    const state = inActionPhase();
    fullResources(state, state.currentPlayer);
    const seat = state.currentPlayer;
    state.players[seat].cities = allEdgeKeys(state)
      .flatMap((e) => [...getBoardGeometry().edgeVertices.get(e)!])
      .filter((v, i, arr) => arr.indexOf(v) === i)
      .slice(0, PIECE_LIMITS.cities);
    const result = applyAction(state, { type: 'build_city', vertex: state.players[seat].settlements[0] });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/city limit/i);
  });

  it('cannot build while a 7 resolution is pending', () => {
    const state = inActionPhase();
    fullResources(state, state.currentPlayer);
    state.pendingRobberMove = true;
    const edge = legalRoadEdge(state, state.currentPlayer);
    const result = applyAction(state, { type: 'build_road', edge: edge! });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/pending/i);
  });

  it('costs match the rule constants', () => {
    expect(BUILD_COSTS.road).toEqual({ brick: 1, lumber: 1 });
    expect(BUILD_COSTS.settlement).toEqual({ brick: 1, lumber: 1, wool: 1, grain: 1 });
    expect(BUILD_COSTS.city).toEqual({ grain: 2, ore: 3 });
    expect(BUILD_COSTS.devCard).toEqual({ ore: 1, wool: 1, grain: 1 });
  });
});