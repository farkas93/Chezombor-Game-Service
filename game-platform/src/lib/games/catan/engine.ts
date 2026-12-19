// src/lib/games/catan/engine.ts

// Catan game engine. Pure functions over a JSON-serializable CatanState;
// every action is validated here (resources, distance rule, connectivity,
// phase gating) so the server only needs turn/participant checks on top.

import {
  CatanState,
  CatanAction,
  CatanPlayerState,
  CatanDevCard,
  CatanResource,
} from '@/types';
import { generateBoard, getBoardGeometry } from './board';
import { rngInt, rngShuffle } from './rng';
import {
  TERRAIN_RESOURCE,
  INITIAL_SUPPLY,
  DEV_DECK_COMPOSITION,
  MIN_PLAYERS,
  MAX_PLAYERS,
} from './rules';

export interface ActionResult {
  ok: boolean;
  state: CatanState;
  error?: string;
}

function zeroResources(): Record<CatanResource, number> {
  return { brick: 0, lumber: 0, wool: 0, grain: 0, ore: 0 };
}

function addEvent(state: CatanState, type: string, seat: number | null, text: string) {
  state.events.push({ turn: state.turn, type, seat, text });
}

// Round 1 clockwise from the starting player, round 2 in reverse order
// starting with the last player of round 1 (official rule). The starting
// player therefore places last and begins the game.
function setupOrder(playerCount: number, start: number): number[] {
  const forward = Array.from({ length: playerCount }, (_, i) => (start + i) % playerCount);
  return [...forward, ...[...forward].reverse()];
}

export function createInitialState(playerCount: number, seed: number): CatanState {
  if (
    !Number.isInteger(playerCount) ||
    playerCount < MIN_PLAYERS ||
    playerCount > MAX_PLAYERS
  ) {
    throw new Error(`playerCount must be an integer between ${MIN_PLAYERS} and ${MAX_PLAYERS}`);
  }

  const board = generateBoard(seed | 0);
  // Official rule: highest die roll picks the first player. MVP: seeded pick.
  const [firstPlayer, rng1] = rngInt(board.rng, playerCount);

  const deck: CatanDevCard[] = [];
  (Object.keys(DEV_DECK_COMPOSITION) as CatanDevCard[]).forEach((card) => {
    for (let i = 0; i < DEV_DECK_COMPOSITION[card]; i++) {
      deck.push(card);
    }
  });
  const [shuffledDeck, rng2] = rngShuffle(rng1, deck);

  const players: CatanPlayerState[] = Array.from({ length: playerCount }, (_, seat) => ({
    seat,
    resources: zeroResources(),
    roads: [],
    settlements: [],
    cities: [],
    knightsPlayed: 0,
    devCards: [],
  }));

  return {
    seed: seed | 0,
    rng: rng2,
    turn: 0,
    hexes: board.hexes,
    ports: board.ports,
    supply: { ...INITIAL_SUPPLY },
    deck: shuffledDeck,
    deckDiscard: [],
    players,
    currentPlayer: firstPlayer,
    phase: 'setup',
    setup: {
      order: setupOrder(playerCount, firstPlayer),
      step: 0,
      stepKind: 'settlement',
      lastVertex: null,
    },
    dice: { last: null, total: null },
    hasRolled: false,
    pendingDiscard: null,
    pendingRobberMove: false,
    robberHex: board.robberHex,
    devCardPlayedThisTurn: false,
    boughtDevCardThisTurn: false,
    longestRoad: { holder: null, length: 0 },
    largestArmy: { holder: null, size: 0 },
    events: [],
    ended: false,
    winner: null,
  };
}

export function occupiedVertices(state: CatanState): Set<string> {
  const set = new Set<string>();
  for (const p of state.players) {
    p.settlements.forEach((v) => set.add(v));
    p.cities.forEach((v) => set.add(v));
  }
  return set;
}

export function edgesWithRoads(state: CatanState): Set<string> {
  const set = new Set<string>();
  for (const p of state.players) {
    p.roads.forEach((e) => set.add(e));
  }
  return set;
}

// Distance rule: no settlement/city on any intersection adjacent (sharing an
// edge) to the target vertex.
export function isVertexFreeForSettlement(state: CatanState, vertex: string): boolean {
  const geo = getBoardGeometry();
  if (!geo.vertexHexes.has(vertex)) return false;
  const occupied = occupiedVertices(state);
  if (occupied.has(vertex)) return false;
  for (const edge of geo.vertexEdges.get(vertex) ?? []) {
    const [a, b] = geo.edgeVertices.get(edge)!;
    const other = a === vertex ? b : a;
    if (occupied.has(other)) return false;
  }
  return true;
}

function advanceSetup(state: CatanState) {
  const setup = state.setup!;
  setup.step += 1;
  setup.lastVertex = null;
  if (setup.step >= setup.order.length) {
    state.phase = 'action';
    state.currentPlayer = setup.order[0];
    state.setup = null;
    state.hasRolled = false;
    addEvent(state, 'setup_complete', null, 'Setup complete; the game begins');
  } else {
    state.currentPlayer = setup.order[setup.step];
    setup.stepKind = 'settlement';
  }
}

function collectSetupResources(state: CatanState, seat: number, vertex: string) {
  const geo = getBoardGeometry();
  const player = state.players[seat];
  const gained: CatanResource[] = [];
  for (const hexIndex of geo.vertexHexes.get(vertex) ?? []) {
    const hex = state.hexes[hexIndex];
    const resource = TERRAIN_RESOURCE[hex.terrain];
    if (!resource) continue; // desert
    if (state.supply[resource] > 0) {
      player.resources[resource] += 1;
      state.supply[resource] -= 1;
      gained.push(resource);
    }
  }
  if (gained.length > 0) {
    addEvent(state, 'setup_resources', seat, `Seat ${seat} collects ${gained.join(', ')}`);
  }
}

function applySetupSettlement(
  state: CatanState,
  action: Extract<CatanAction, { type: 'place_settlement' }>,
): ActionResult {
  if (state.phase !== 'setup' || !state.setup) {
    return { ok: false, state, error: 'Not in setup phase' };
  }
  const seat = state.setup.order[state.setup.step];
  if (state.currentPlayer !== seat) {
    return { ok: false, state, error: 'Not your turn' };
  }
  if (state.setup.stepKind !== 'settlement') {
    return { ok: false, state, error: 'Place your road first' };
  }
  if (!isVertexFreeForSettlement(state, action.vertex)) {
    return { ok: false, state, error: 'Illegal settlement placement (occupied or distance rule)' };
  }

  const player = state.players[seat];
  player.settlements.push(action.vertex);
  state.setup.lastVertex = action.vertex;
  state.setup.stepKind = 'road';
  addEvent(state, 'place_settlement', seat, `Seat ${seat} places a settlement at ${action.vertex}`);

  if (player.settlements.length === 2) {
    collectSetupResources(state, seat, action.vertex);
  }
  return { ok: true, state };
}

function applySetupRoad(
  state: CatanState,
  action: Extract<CatanAction, { type: 'place_road' }>,
): ActionResult {
  if (state.phase !== 'setup' || !state.setup) {
    return { ok: false, state, error: 'Not in setup phase' };
  }
  const seat = state.setup.order[state.setup.step];
  if (state.currentPlayer !== seat) {
    return { ok: false, state, error: 'Not your turn' };
  }
  if (state.setup.stepKind !== 'road') {
    return { ok: false, state, error: 'Place your settlement first' };
  }

  const geo = getBoardGeometry();
  if (!geo.edgeVertices.has(action.edge)) {
    return { ok: false, state, error: 'Unknown edge' };
  }
  if (edgesWithRoads(state).has(action.edge)) {
    return { ok: false, state, error: 'Edge already has a road' };
  }
  const lastVertex = state.setup.lastVertex;
  if (!lastVertex || !(geo.vertexEdges.get(lastVertex) ?? []).includes(action.edge)) {
    return { ok: false, state, error: 'Road must be adjacent to the settlement just placed' };
  }

  state.players[seat].roads.push(action.edge);
  addEvent(state, 'place_road', seat, `Seat ${seat} places a road at ${action.edge}`);
  advanceSetup(state);
  return { ok: true, state };
}

export function applyAction(state: CatanState, action: CatanAction): ActionResult {
  if (state.phase === 'ended') {
    return { ok: false, state, error: 'Game has ended' };
  }
  const next = structuredClone(state);
  switch (action.type) {
    case 'place_settlement':
      return applySetupSettlement(next, action);
    case 'place_road':
      return applySetupRoad(next, action);
    default:
      return {
        ok: false,
        state,
        error: `Action '${action.type}' is not handled yet`,
      };
  }
}
