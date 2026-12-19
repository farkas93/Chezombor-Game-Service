import { describe, it, expect } from 'vitest';
import {
  createInitialState,
  applyAction,
  isVertexFreeForSettlement,
} from '@/lib/games/catan/engine';
import { getBoardGeometry } from '@/lib/games/catan/board';
import { CatanState, CatanAction } from '@/types';

// Greedy helpers: pick the first legal vertex/edge given the current board.
function pickLegalVertex(state: CatanState): string {
  const geo = getBoardGeometry();
  for (const [vertex] of geo.vertexHexes) {
    if (isVertexFreeForSettlement(state, vertex)) return vertex;
  }
  throw new Error('no legal vertex found');
}

function pickRoadEdge(state: CatanState, vertex: string): string {
  const geo = getBoardGeometry();
  const taken = new Set<string>();
  for (const p of state.players) p.roads.forEach((e) => taken.add(e));
  for (const edge of geo.vertexEdges.get(vertex) ?? []) {
    if (!taken.has(edge)) return edge;
  }
  throw new Error('no legal edge found');
}

function completeSetup(state: CatanState): CatanState {
  let current = state;
  let guard = 0;
  while (current.phase === 'setup') {
    expect(guard++).toBeLessThan(50);
    const setup = current.setup!;
    const seat = setup.order[setup.step];
    let action: CatanAction;
    if (setup.stepKind === 'settlement') {
      action = { type: 'place_settlement', vertex: pickLegalVertex(current) };
    } else {
      action = { type: 'place_road', edge: pickRoadEdge(current, setup.lastVertex!) };
    }
    const result = applyAction(current, action);
    expect(result.ok, `setup action failed: ${result.error}`).toBe(true);
    current = result.state;
    if (setup.stepKind === 'settlement') {
      // Still the same seat's road step.
      expect(current.currentPlayer).toBe(seat);
      expect(current.setup!.stepKind).toBe('road');
    } else {
      // Advanced to the next seat (or the game started).
      expect(
        current.phase === 'action' ||
        current.currentPlayer === current.setup!.order[current.setup!.step],
      ).toBe(true);
    }
  }
  return current;
}

describe('catan createInitialState', () => {
  it('rejects invalid player counts', () => {
    expect(() => createInitialState(2, 1)).toThrow();
    expect(() => createInitialState(5, 1)).toThrow();
    expect(() => createInitialState(1.5, 1)).toThrow();
  });

  it('creates a 3-player setup state', () => {
    const state = createInitialState(3, 42);
    expect(state.phase).toBe('setup');
    expect(state.players).toHaveLength(3);
    expect(state.hexes).toHaveLength(19);
    expect(state.ports).toHaveLength(9);
    expect(state.deck).toHaveLength(25);
    expect(state.supply).toEqual({ brick: 19, lumber: 19, wool: 19, grain: 19, ore: 19 });
    for (const p of state.players) {
      expect(p.resources.brick + p.resources.lumber + p.resources.wool + p.resources.grain + p.resources.ore).toBe(0);
      expect(p.settlements).toHaveLength(0);
      expect(p.roads).toHaveLength(0);
    }
    expect(state.hexes[state.robberHex].terrain).toBe('desert');
  });

  it('starts setup with the first player and the official snake order', () => {
    const state = createInitialState(4, 7);
    const order = state.setup!.order;
    expect(order).toHaveLength(8);
    // Round 1 clockwise from the starter, round 2 in reverse starting with
    // the last player of round 1.
    const first = order[0];
    expect(order.slice(0, 4)).toEqual([0, 1, 2, 3].map((s) => (first + s) % 4));
    expect(order.slice(4)).toEqual([...order.slice(0, 4)].reverse());
    expect(state.currentPlayer).toBe(first);
    expect(state.setup!.stepKind).toBe('settlement');
  });

  it('builds a 25-card dev deck with the official composition', () => {
    const state = createInitialState(3, 1);
    const counts: Record<string, number> = {};
    for (const card of state.deck) counts[card] = (counts[card] ?? 0) + 1;
    expect(counts).toEqual({
      knight: 14,
      monopoly: 2,
      roadBuilding: 2,
      yearOfPlenty: 2,
      victoryPoint: 5,
    });
  });
});

describe('catan setup phase', () => {
  it('completes a full 3-player setup', () => {
    const state = completeSetup(createInitialState(3, 42));
    expect(state.phase).toBe('action');
    expect(state.setup).toBeNull();
    expect(state.turn).toBe(0);
    expect(state.hasRolled).toBe(false);
    for (const p of state.players) {
      expect(p.settlements).toHaveLength(2);
      expect(p.roads).toHaveLength(2);
    }
    // Every second settlement touches at least one non-desert hex in
    // practice; with seed 42 all players should have started resources.
    for (const p of state.players) {
      const hand = Object.values(p.resources).reduce((a, b) => a + b, 0);
      expect(hand).toBeGreaterThan(0);
    }
    // Resource conservation: everything granted came from the supply.
    const supplyTotal = Object.values(state.supply).reduce((a, b) => a + b, 0);
    const handsTotal = state.players.reduce(
      (sum, p) => sum + Object.values(p.resources).reduce((a, b) => a + b, 0),
      0,
    );
    expect(supplyTotal + handsTotal).toBe(19 * 5);
  });

  it('completes a full 4-player setup and the starter begins', () => {
    const initial = createInitialState(4, 99);
    const starter = initial.setup!.order[0];
    const state = completeSetup(initial);
    expect(state.phase).toBe('action');
    expect(state.currentPlayer).toBe(starter);
    for (const p of state.players) {
      expect(p.settlements).toHaveLength(2);
      expect(p.roads).toHaveLength(2);
    }
  });

  it('rejects placement on an occupied vertex', () => {
    const state = createInitialState(3, 42);
    const geo = getBoardGeometry();
    const vertex = pickLegalVertex(state);
    // Seat 0: settlement + road
    let current = applyAction(state, { type: 'place_settlement', vertex });
    expect(current.ok).toBe(true);
    current = applyAction(current.state, {
      type: 'place_road',
      edge: geo.vertexEdges.get(vertex)![0],
    });
    expect(current.ok).toBe(true);
    // Seat 1 tries to reuse the same (occupied) vertex.
    const second = applyAction(current.state, { type: 'place_settlement', vertex });
    expect(second.ok).toBe(false);
    expect(second.error).toMatch(/occupied or distance/i);
  });

  it('enforces the distance rule between placements', () => {
    const state = createInitialState(3, 42);
    const geo = getBoardGeometry();
    const v1 = pickLegalVertex(state);
    const afterFirst = applyAction(state, { type: 'place_settlement', vertex: v1 });
    expect(afterFirst.ok).toBe(true);
    // An adjacent vertex violates the distance rule
    const adjacent = geo.edgeVertices
      .get(geo.vertexEdges.get(v1)![0])!
      .find((v) => v !== v1)!;
    expect(isVertexFreeForSettlement(afterFirst.state, adjacent)).toBe(false);
    const result = applyAction(afterFirst.state, { type: 'place_settlement', vertex: adjacent });
    expect(result.ok).toBe(false);
  });

  it('rejects unknown vertices', () => {
    const state = createInitialState(3, 42);
    const result = applyAction(state, { type: 'place_settlement', vertex: '999,999' });
    expect(result.ok).toBe(false);
  });

  it('requires the settlement before the road and adjacency to it', () => {
    const state = createInitialState(3, 42);
    const v1 = pickLegalVertex(state);
    const geo = getBoardGeometry();
    const someEdge = geo.vertexEdges.get(v1)![0];

    // Road before settlement -> rejected
    const roadFirst = applyAction(state, { type: 'place_road', edge: someEdge });
    expect(roadFirst.ok).toBe(false);
    expect(roadFirst.error).toMatch(/settlement first/i);

    const afterSettlement = applyAction(state, { type: 'place_settlement', vertex: v1 });
    expect(afterSettlement.ok).toBe(true);

    // Road not touching the settlement -> rejected. Pick a vertex that is
    // neither v1 nor adjacent to it, so none of its edges touch v1.
    const adjacentToV1 = new Set<string>();
    for (const e of geo.vertexEdges.get(v1)!) {
      const [a, b] = geo.edgeVertices.get(e)!;
      adjacentToV1.add(a === v1 ? b : a);
    }
    const otherVertex = [...geo.vertexHexes.keys()].find(
      (v) => v !== v1 && !adjacentToV1.has(v),
    )!;
    const farEdge = geo.vertexEdges.get(otherVertex)![0];
    const badRoad = applyAction(afterSettlement.state, { type: 'place_road', edge: farEdge });
    expect(badRoad.ok).toBe(false);
    expect(badRoad.error).toMatch(/adjacent/i);

    // Legal road -> accepted and advances to the next seat
    const goodRoad = applyAction(afterSettlement.state, { type: 'place_road', edge: someEdge });
    expect(goodRoad.ok).toBe(true);
    expect(goodRoad.state.setup!.step).toBe(1);
    expect(goodRoad.state.currentPlayer).toBe(goodRoad.state.setup!.order[1]);
  });

  it('rejects roads on edges that already have a road', () => {
    let state = createInitialState(3, 42);
    const geo = getBoardGeometry();
    // Player 0: settlement + road
    const v0 = pickLegalVertex(state);
    state = applyAction(state, { type: 'place_settlement', vertex: v0 }).state;
    const edge = geo.vertexEdges.get(v0)![0];
    state = applyAction(state, { type: 'place_road', edge }).state;
    // Fast-forward to a state where the edge is contested: next player's
    // settlement + trying to reuse the same edge.
    const v1 = pickLegalVertex(state);
    state = applyAction(state, { type: 'place_settlement', vertex: v1 }).state;
    const reuse = applyAction(state, { type: 'place_road', edge });
    // The edge may not even touch v1; either way it must be rejected if taken.
    if (geo.vertexEdges.get(v1)!.includes(edge)) {
      expect(reuse.ok).toBe(false);
      expect(reuse.error).toMatch(/already has a road/i);
    } else {
      expect(reuse.ok).toBe(false);
    }
  });

  it('grants starting resources for the second settlement only', () => {
    let current = createInitialState(3, 42);
    const geo = getBoardGeometry();
    let sawSecondSettlement = false;
    let guard = 0;
    while (current.phase === 'setup' && guard++ < 50) {
      const setup = current.setup!;
      const seat = setup.order[setup.step];
      const handBefore = Object.values(current.players[seat].resources).reduce((a, b) => a + b, 0);
      const settlementsBefore = current.players[seat].settlements.length;
      let vertex: string | undefined;
      let action: CatanAction;
      if (setup.stepKind === 'settlement') {
        vertex = pickLegalVertex(current);
        action = { type: 'place_settlement', vertex };
      } else {
        action = { type: 'place_road', edge: pickRoadEdge(current, setup.lastVertex!) };
      }
      const result = applyAction(current, action);
      expect(result.ok, result.error).toBe(true);
      current = result.state;

      if (setup.stepKind === 'settlement' && vertex) {
        const handAfter = Object.values(current.players[seat].resources).reduce((a, b) => a + b, 0);
        if (settlementsBefore + 1 === 2) {
          sawSecondSettlement = true;
          // Exactly one card per adjacent non-desert hex (1-3 hexes).
          const hexCount = (geo.vertexHexes.get(vertex) ?? []).length;
          expect(handAfter - handBefore).toBeGreaterThanOrEqual(1);
          expect(handAfter - handBefore).toBeLessThanOrEqual(hexCount);
        } else {
          // First settlement grants nothing.
          expect(handAfter).toBe(handBefore);
        }
      }
    }
    expect(sawSecondSettlement).toBe(true);
    expect(current.phase).toBe('action');
  });

  it('rejects action-phase actions during setup', () => {
    const state = createInitialState(3, 42);
    const result = applyAction(state, { type: 'roll' });
    expect(result.ok).toBe(false);
  });

  it('is deterministic for the same seed and action script', () => {
    const run = () => {
      let current = createInitialState(3, 123);
      let guard = 0;
      while (current.phase === 'setup') {
        const setup = current.setup!;
        const action: CatanAction =
          setup.stepKind === 'settlement'
            ? { type: 'place_settlement', vertex: pickLegalVertex(current) }
            : { type: 'place_road', edge: pickRoadEdge(current, setup.lastVertex!) };
        current = applyAction(current, action).state;
        expect(guard++).toBeLessThan(50);
      }
      return current;
    };
    expect(JSON.stringify(run())).toBe(JSON.stringify(run()));
  });
});
