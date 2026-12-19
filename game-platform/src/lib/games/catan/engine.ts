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
  CATAN_RESOURCES,
  SEVEN_DISCARD_THRESHOLD,
  handSize,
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

// ===== Turn flow =====

// Dice resolution split out from the seeded roll so tests (and later the
// AI) can drive deterministic totals.
export function applyRolledTotal(state: CatanState, d1: number, d2: number): ActionResult {
  if (state.phase !== 'action') {
    return { ok: false, state, error: 'Not in action phase' };
  }
  if (state.hasRolled) {
    return { ok: false, state, error: 'Already rolled this turn' };
  }
  if (state.pendingDiscard !== null || state.pendingRobberMove) {
    return { ok: false, state, error: 'Resolve pending actions first' };
  }

  const dice: [number, number] = [d1, d2];
  const total = d1 + d2;
  state.dice = { last: dice, total };
  state.hasRolled = true;
  addEvent(state, 'roll', state.currentPlayer, `Seat ${state.currentPlayer} rolled ${d1} + ${d2} = ${total}`);

  if (total === 7) {
    const hand = handSize(state.players[state.currentPlayer].resources);
    if (hand > SEVEN_DISCARD_THRESHOLD) {
      state.pendingDiscard = Math.floor(hand / 2);
      addEvent(
        state,
        'discard_required',
        state.currentPlayer,
        `Seat ${state.currentPlayer} must discard ${state.pendingDiscard} cards`,
      );
    } else {
      state.pendingRobberMove = true;
    }
    return { ok: true, state };
  }

  produce(state, total);
  return { ok: true, state };
}

export function applyRoll(state: CatanState): ActionResult {
  const next = structuredClone(state);
  let d1 = 0;
  let d2 = 0;
  [d1, next.rng] = rngInt(next.rng, 6);
  [d2, next.rng] = rngInt(next.rng, 6);
  return applyRolledTotal(next, d1 + 1, d2 + 1);
}

// Official production rules: settlement = 1, city = 2 per adjacent producing
// hex; the robber hex produces nothing; if the supply cannot fulfill everyone,
// nobody receives the resource — unless only one player is affected, in which
// case they receive whatever remains.
export function produce(state: CatanState, total: number) {
  const geo = getBoardGeometry();
  const claims: Record<CatanResource, { seat: number; amount: number }[]> = {
    brick: [],
    lumber: [],
    wool: [],
    grain: [],
    ore: [],
  };

  state.hexes.forEach((hex, hexIndex) => {
    if (hex.token !== total) return;
    if (hexIndex === state.robberHex) return;
    const resource = TERRAIN_RESOURCE[hex.terrain];
    if (!resource) return;
    for (const player of state.players) {
      let amount = 0;
      for (const v of player.settlements) {
        if ((geo.vertexHexes.get(v) ?? []).includes(hexIndex)) amount += 1;
      }
      for (const v of player.cities) {
        if ((geo.vertexHexes.get(v) ?? []).includes(hexIndex)) amount += 2;
      }
      if (amount > 0) {
        claims[resource].push({ seat: player.seat, amount });
      }
    }
  });

  for (const resource of CATAN_RESOURCES) {
    const list = claims[resource];
    if (list.length === 0) continue;
    const needed = list.reduce((sum, c) => sum + c.amount, 0);
    const available = state.supply[resource];
    const affectedSeats = new Set(list.map((c) => c.seat));

    if (available >= needed) {
      for (const c of list) {
        state.players[c.seat].resources[resource] += c.amount;
        state.supply[resource] -= c.amount;
      }
      addEvent(state, 'production', null, `Production: ${needed} ${resource}`);
    } else if (affectedSeats.size === 1) {
      const seat = list[0].seat;
      const granted = Math.min(needed, available);
      state.players[seat].resources[resource] += granted;
      state.supply[resource] -= granted;
      addEvent(state, 'production_partial', seat, `Partial production: ${granted} ${resource}`);
    } else {
      addEvent(state, 'production_shortage', null, `Supply shortage: no ${resource} distributed`);
    }
  }
}

function applyDiscard(
  state: CatanState,
  action: Extract<CatanAction, { type: 'discard_resources' }>,
): ActionResult {
  if (state.pendingDiscard === null) {
    return { ok: false, state, error: 'No discard pending' };
  }
  const player = state.players[state.currentPlayer];

  let total = 0;
  for (const resource of CATAN_RESOURCES) {
    const n = action.counts[resource] ?? 0;
    if (!Number.isInteger(n) || n < 0) {
      return { ok: false, state, error: 'Invalid discard counts' };
    }
    if (n > player.resources[resource]) {
      return { ok: false, state, error: `Not enough ${resource} to discard` };
    }
    total += n;
  }
  if (total !== state.pendingDiscard) {
    return { ok: false, state, error: `Must discard exactly ${state.pendingDiscard} cards` };
  }

  for (const resource of CATAN_RESOURCES) {
    const n = action.counts[resource] ?? 0;
    player.resources[resource] -= n;
    state.supply[resource] += n;
  }
  state.pendingDiscard = null;
  // A 7 roll still requires moving the robber after the discard.
  if (state.dice.total === 7) {
    state.pendingRobberMove = true;
  }
  addEvent(state, 'discard', state.currentPlayer, `Seat ${state.currentPlayer} discarded ${total} cards`);
  return { ok: true, state };
}

function applyMoveRobber(
  state: CatanState,
  action: Extract<CatanAction, { type: 'move_robber' }>,
): ActionResult {
  if (state.pendingDiscard !== null) {
    return { ok: false, state, error: 'Discard cards first' };
  }
  if (!state.pendingRobberMove) {
    return { ok: false, state, error: 'No robber move pending' };
  }

  const toHex = action.toHex;
  if (!Number.isInteger(toHex) || toHex < 0 || toHex >= state.hexes.length) {
    return { ok: false, state, error: 'Invalid target hex' };
  }
  if (toHex === state.robberHex) {
    return { ok: false, state, error: 'Robber must move to a different hex' };
  }

  const geo = getBoardGeometry();
  const victims = state.players.filter((p) => {
    if (p.seat === state.currentPlayer) return false;
    const hasBuilding =
      p.settlements.some((v) => (geo.vertexHexes.get(v) ?? []).includes(toHex)) ||
      p.cities.some((v) => (geo.vertexHexes.get(v) ?? []).includes(toHex));
    return hasBuilding && handSize(p.resources) > 0;
  });

  if (victims.length > 0) {
    if (action.stealFrom === undefined) {
      return { ok: false, state, error: 'Choose a steal target (stealFrom)' };
    }
    const victim = victims.find((p) => p.seat === action.stealFrom);
    if (!victim) {
      return { ok: false, state, error: 'stealFrom is not a valid target' };
    }
    // Blind draw (official rule), seeded for reproducibility.
    const pool: CatanResource[] = [];
    for (const resource of CATAN_RESOURCES) {
      for (let i = 0; i < victim.resources[resource]; i++) {
        pool.push(resource);
      }
    }
    const [idx, nextRng] = rngInt(state.rng, pool.length);
    state.rng = nextRng;
    const stolen = pool[idx];
    victim.resources[stolen] -= 1;
    state.players[state.currentPlayer].resources[stolen] += 1;
    addEvent(state, 'steal', state.currentPlayer, `Seat ${state.currentPlayer} steals ${stolen} from seat ${victim.seat}`);
  }

  state.robberHex = toHex;
  state.pendingRobberMove = false;
  addEvent(state, 'robber', state.currentPlayer, `Robber moved to hex ${toHex}`);
  return { ok: true, state };
}

function applyEndTurn(state: CatanState): ActionResult {
  if (state.phase !== 'action') {
    return { ok: false, state, error: 'Not in action phase' };
  }
  if (!state.hasRolled) {
    return { ok: false, state, error: 'Roll the dice first' };
  }
  if (state.pendingDiscard !== null) {
    return { ok: false, state, error: 'Discard cards first' };
  }
  if (state.pendingRobberMove) {
    return { ok: false, state, error: 'Move the robber first' };
  }

  state.turn += 1;
  state.currentPlayer = (state.currentPlayer + 1) % state.players.length;
  state.hasRolled = false;
  state.devCardPlayedThisTurn = false;
  state.boughtDevCardThisTurn = false;
  addEvent(state, 'end_turn', null, `Seat ${state.currentPlayer}'s turn`);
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
    case 'roll':
      return applyRoll(next);
    case 'discard_resources':
      return applyDiscard(next, action);
    case 'move_robber':
      return applyMoveRobber(next, action);
    case 'end_turn':
      return applyEndTurn(next);
    default:
      return {
        ok: false,
        state,
        error: `Action '${action.type}' is not handled yet`,
      };
  }
}
