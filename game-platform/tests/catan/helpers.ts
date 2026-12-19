// tests/catan/helpers.ts

// Shared test utilities for driving Catan setup/turn flows.

import { CatanState, CatanAction, CatanResource, CatanResources } from '@/types';
import { applyAction, edgesWithRoads, isVertexFreeForSettlement } from '@/lib/games/catan/engine';
import { getBoardGeometry } from '@/lib/games/catan/board';
import { CATAN_RESOURCES } from '@/lib/games/catan/rules';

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

export function giveResources(
  state: CatanState,
  seat: number,
  resources: Partial<CatanResources>,
): void {
  for (const [resource, n] of Object.entries(resources) as [CatanResource, number][]) {
    state.players[seat].resources[resource] += n;
    state.supply[resource] -= n;
  }
}

export function clearHand(state: CatanState, seat: number): void {
  const player = state.players[seat];
  for (const resource of CATAN_RESOURCES) {
    state.supply[resource] += player.resources[resource];
    player.resources[resource] = 0;
  }
}

export function clearAllHands(state: CatanState): void {
  for (const player of state.players) {
    clearHand(state, player.seat);
  }
}

// Finds an unoccupied vertex adjacent to a hex.
export function vertexAdjacentToHex(state: CatanState, hexIndex: number): string | null {
  const geo = getBoardGeometry();
  const occupied = new Set<string>();
  for (const p of state.players) {
    p.settlements.forEach((v) => occupied.add(v));
    p.cities.forEach((v) => occupied.add(v));
  }
  for (const [vertex, hexes] of geo.vertexHexes) {
    if (hexes.includes(hexIndex) && !occupied.has(vertex)) return vertex;
  }
  return null;
}

// Finds a free edge that touches the seat's buildings or road network.
export function legalRoadEdge(state: CatanState, seat: number): string | null {
  const geo = getBoardGeometry();
  const player = state.players[seat];
  const ownRoads = new Set(player.roads);
  const occupied = edgesWithRoads(state);
  const candidates = new Set<string>();
  for (const v of [...player.settlements, ...player.cities]) {
    (geo.vertexEdges.get(v) ?? []).forEach((e) => candidates.add(e));
  }
  for (const e of player.roads) {
    const [a, b] = geo.edgeVertices.get(e)!;
    for (const v of [a, b]) {
      (geo.vertexEdges.get(v) ?? []).forEach((e2) => candidates.add(e2));
    }
  }
  for (const e of candidates) {
    if (occupied.has(e)) continue;
    const [a, b] = geo.edgeVertices.get(e)!;
    const touches = (v: string) =>
      player.settlements.includes(v) ||
      player.cities.includes(v) ||
      (geo.vertexEdges.get(v) ?? []).some((e2) => e2 !== e && ownRoads.has(e2));
    if (touches(a) || touches(b)) return e;
  }
  return null;
}

// Finds a free, distance-rule-legal vertex that touches one of the seat's roads.
export function legalSettlementVertex(state: CatanState, seat: number): string | null {
  const geo = getBoardGeometry();
  const player = state.players[seat];
  for (const e of player.roads) {
    const [a, b] = geo.edgeVertices.get(e)!;
    for (const v of [a, b]) {
      if (isVertexFreeForSettlement(state, v)) return v;
    }
  }
  return null;
}

// Finds a free edge whose endpoints touch neither the seat's buildings nor roads.
export function disconnectedRoadEdge(state: CatanState, seat: number): string | null {
  const geo = getBoardGeometry();
  const player = state.players[seat];
  const occupied = edgesWithRoads(state);
  for (const [edge] of geo.edgeVertices) {
    if (occupied.has(edge)) continue;
    const [a, b] = geo.edgeVertices.get(edge)!;
    const touches = (v: string) =>
      player.settlements.includes(v) ||
      player.cities.includes(v) ||
      (geo.vertexEdges.get(v) ?? []).some((e2) => player.roads.includes(e2));
    if (!touches(a) && !touches(b)) return edge;
  }
  return null;
}

// Finds a connected trail of `length` edges (ownership-agnostic); `avoid`
// edges are skipped, for building disjoint chains in tests.
export function findRoadChain(length: number, avoid: Set<string> = new Set()): string[] | null {
  const geo = getBoardGeometry();
  const allEdges = [...geo.edgeVertices.keys()].filter((e) => !avoid.has(e));
  const adjacency = new Map<string, string[]>();
  for (const edge of allEdges) {
    const [a, b] = geo.edgeVertices.get(edge)!;
    if (!adjacency.has(a)) adjacency.set(a, []);
    if (!adjacency.has(b)) adjacency.set(b, []);
    adjacency.get(a)!.push(edge);
    adjacency.get(b)!.push(edge);
  }
  const used = new Set<string>();
  const trail: string[] = [];
  const dfs = (vertex: string): boolean => {
    if (trail.length === length) return true;
    for (const edge of adjacency.get(vertex) ?? []) {
      if (used.has(edge)) continue;
      used.add(edge);
      trail.push(edge);
      const [a, b] = geo.edgeVertices.get(edge)!;
      if (dfs(a === vertex ? b : a)) return true;
      trail.pop();
      used.delete(edge);
    }
    return false;
  };
  for (const start of allEdges) {
    const [a, b] = geo.edgeVertices.get(start)!;
    used.add(start);
    trail.push(start);
    if (dfs(a === start ? b : a)) return [...trail];
    trail.pop();
    used.delete(start);
  }
  return null;
}
