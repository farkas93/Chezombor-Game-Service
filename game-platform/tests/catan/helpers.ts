// tests/catan/helpers.ts

// Shared test utilities for driving Catan setup/turn flows.

import { CatanState, CatanAction } from '@/types';
import { applyAction, isVertexFreeForSettlement } from '@/lib/games/catan/engine';
import { getBoardGeometry } from '@/lib/games/catan/board';

export function pickLegalVertex(state: CatanState): string {
  const geo = getBoardGeometry();
  for (const [vertex] of geo.vertexHexes) {
    if (isVertexFreeForSettlement(state, vertex)) return vertex;
  }
  throw new Error('no legal vertex found');
}

export function pickRoadEdge(state: CatanState, vertex: string): string {
  const geo = getBoardGeometry();
  const taken = new Set<string>();
  for (const p of state.players) p.roads.forEach((e) => taken.add(e));
  for (const edge of geo.vertexEdges.get(vertex) ?? []) {
    if (!taken.has(edge)) return edge;
  }
  throw new Error('no legal edge found');
}

// Drives a full setup phase with greedy-legal picks; throws on any failure.
export function completeSetup(state: CatanState): CatanState {
  let current = state;
  let guard = 0;
  while (current.phase === 'setup') {
    if (guard++ > 50) throw new Error('setup did not complete');
    const setup = current.setup!;
    const action: CatanAction =
      setup.stepKind === 'settlement'
        ? { type: 'place_settlement', vertex: pickLegalVertex(current) }
        : { type: 'place_road', edge: pickRoadEdge(current, setup.lastVertex!) };
    const result = applyAction(current, action);
    if (!result.ok) throw new Error(`setup action failed: ${result.error}`);
    current = result.state;
  }
  return current;
}

export function handOf(state: CatanState, seat: number): number {
  return Object.values(state.players[seat].resources).reduce((a, b) => a + b, 0);
}
