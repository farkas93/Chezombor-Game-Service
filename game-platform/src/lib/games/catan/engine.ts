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
  CatanResources,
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
  BUILD_COSTS,
  PIECE_LIMITS,
  VP,
  WINNING_VP,
  LONGEST_ROAD_MIN,
  LARGEST_ARMY_MIN,
  BANK_TRADE_RATIO,
  GENERIC_PORT_RATIO,
  SPECIAL_PORT_RATIO,
  canAfford,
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

// ===== Builds, dev cards and trades =====

// Builds, dev-card plays and bank trades all require a clean action phase:
// no pending 7 resolution first.
function requireActionPhase(state: CatanState): string | null {
  if (state.phase !== 'action') return 'Not in action phase';
  if (state.pendingDiscard !== null || state.pendingRobberMove) {
    return 'Resolve pending actions first';
  }
  return null;
}

function requireDevCardPlay(state: CatanState): string | null {
  const gate = requireActionPhase(state);
  if (gate) return gate;
  if (state.devCardPlayedThisTurn) return 'Already played a dev card this turn';
  return null;
}

// Paying for a build returns the cards to the bank supply (official rule);
// they never leave the game.
function payToBank(
  state: CatanState,
  player: CatanPlayerState,
  cost: Partial<CatanResources>,
): void {
  for (const resource of Object.keys(cost) as CatanResource[]) {
    const n = cost[resource] ?? 0;
    player.resources[resource] -= n;
    state.supply[resource] += n;
  }
}

export function isRoadPlacementLegal(
  state: CatanState,
  seat: number,
  edge: string,
  extraEdges: string[] = [],
): boolean {
  const geo = getBoardGeometry();
  if (!geo.edgeVertices.has(edge)) return false;
  if (edgesWithRoads(state).has(edge)) return false;
  if (extraEdges.includes(edge)) return false;
  const player = state.players[seat];
  const ownRoads = new Set(player.roads);
  extraEdges.forEach((e) => ownRoads.add(e));
  const [a, b] = geo.edgeVertices.get(edge)!;
  const touches = (v: string) =>
    player.settlements.includes(v) ||
    player.cities.includes(v) ||
    (geo.vertexEdges.get(v) ?? []).some((e) => e !== edge && ownRoads.has(e));
  return touches(a) || touches(b);
}

function applyBuildRoad(
  state: CatanState,
  action: Extract<CatanAction, { type: 'build_road' }>,
): ActionResult {
  const gate = requireActionPhase(state);
  if (gate) return { ok: false, state, error: gate };
  const player = state.players[state.currentPlayer];
  if (player.roads.length >= PIECE_LIMITS.roads) {
    return { ok: false, state, error: 'Road limit reached' };
  }
  if (!isRoadPlacementLegal(state, player.seat, action.edge)) {
    return { ok: false, state, error: 'Illegal road placement (unknown edge or no connection)' };
  }
  if (!canAfford(player.resources, BUILD_COSTS.road)) {
    return { ok: false, state, error: 'Not enough resources for a road' };
  }
  payToBank(state, player, BUILD_COSTS.road);
  player.roads.push(action.edge);
  addEvent(state, 'build_road', player.seat, `Seat ${player.seat} builds a road`);
  return { ok: true, state };
}

function applyBuildSettlement(
  state: CatanState,
  action: Extract<CatanAction, { type: 'build_settlement' }>,
): ActionResult {
  const gate = requireActionPhase(state);
  if (gate) return { ok: false, state, error: gate };
  const player = state.players[state.currentPlayer];
  if (player.settlements.length >= PIECE_LIMITS.settlements) {
    return { ok: false, state, error: 'Settlement limit reached' };
  }
  if (!isVertexFreeForSettlement(state, action.vertex)) {
    return { ok: false, state, error: 'Illegal settlement placement (occupied or distance rule)' };
  }
  const geo = getBoardGeometry();
  const connected = (geo.vertexEdges.get(action.vertex) ?? []).some((e) =>
    player.roads.includes(e),
  );
  if (!connected) {
    return { ok: false, state, error: 'Settlement must connect to your road network' };
  }
  if (!canAfford(player.resources, BUILD_COSTS.settlement)) {
    return { ok: false, state, error: 'Not enough resources for a settlement' };
  }
  payToBank(state, player, BUILD_COSTS.settlement);
  player.settlements.push(action.vertex);
  addEvent(state, 'build_settlement', player.seat, `Seat ${player.seat} builds a settlement`);
  return { ok: true, state };
}

function applyBuildCity(
  state: CatanState,
  action: Extract<CatanAction, { type: 'build_city' }>,
): ActionResult {
  const gate = requireActionPhase(state);
  if (gate) return { ok: false, state, error: gate };
  const player = state.players[state.currentPlayer];
  if (!player.settlements.includes(action.vertex)) {
    return { ok: false, state, error: 'No settlement at that vertex to upgrade' };
  }
  if (player.cities.length >= PIECE_LIMITS.cities) {
    return { ok: false, state, error: 'City limit reached' };
  }
  if (!canAfford(player.resources, BUILD_COSTS.city)) {
    return { ok: false, state, error: 'Not enough resources for a city' };
  }
  payToBank(state, player, BUILD_COSTS.city);
  player.settlements = player.settlements.filter((v) => v !== action.vertex);
  player.cities.push(action.vertex);
  addEvent(state, 'build_city', player.seat, `Seat ${player.seat} upgrades to a city`);
  return { ok: true, state };
}

function takeDevCard(player: CatanPlayerState, card: CatanDevCard, state: CatanState) {
  const idx = player.devCards.indexOf(card);
  player.devCards.splice(idx, 1);
  state.deckDiscard.push(card);
}

function applyBuyDevCard(state: CatanState): ActionResult {
  const gate = requireActionPhase(state);
  if (gate) return { ok: false, state, error: gate };
  const player = state.players[state.currentPlayer];
  if (state.boughtDevCardThisTurn) {
    return { ok: false, state, error: 'Already bought a dev card this turn' };
  }
  if (!canAfford(player.resources, BUILD_COSTS.devCard)) {
    return { ok: false, state, error: 'Not enough resources for a dev card' };
  }
  if (state.deck.length === 0) {
    if (state.deckDiscard.length === 0) {
      return { ok: false, state, error: 'Dev card deck is empty' };
    }
    const [reshuffled, rng] = rngShuffle(state.rng, state.deckDiscard);
    state.deck = reshuffled;
    state.deckDiscard = [];
    state.rng = rng;
  }
  const card = state.deck.shift()!;
  player.devCards.push(card);
  payToBank(state, player, BUILD_COSTS.devCard);
  state.boughtDevCardThisTurn = true;
  addEvent(state, 'buy_dev_card', player.seat, `Seat ${player.seat} buys a dev card`);
  return { ok: true, state };
}

function applyPlayKnight(state: CatanState): ActionResult {
  const gate = requireDevCardPlay(state);
  if (gate) return { ok: false, state, error: gate };
  const player = state.players[state.currentPlayer];
  if (!player.devCards.includes('knight')) {
    return { ok: false, state, error: 'No knight in hand' };
  }
  takeDevCard(player, 'knight', state);
  player.knightsPlayed += 1;
  state.devCardPlayedThisTurn = true;
  state.pendingRobberMove = true;
  addEvent(state, 'play_knight', player.seat, `Seat ${player.seat} plays a knight`);
  return { ok: true, state };
}

function applyPlayMonopoly(
  state: CatanState,
  action: Extract<CatanAction, { type: 'play_monopoly' }>,
): ActionResult {
  const gate = requireDevCardPlay(state);
  if (gate) return { ok: false, state, error: gate };
  const player = state.players[state.currentPlayer];
  if (!player.devCards.includes('monopoly')) {
    return { ok: false, state, error: 'No monopoly in hand' };
  }
  takeDevCard(player, 'monopoly', state);
  state.devCardPlayedThisTurn = true;
  let taken = 0;
  for (const other of state.players) {
    if (other.seat === player.seat) continue;
    taken += other.resources[action.resource];
    other.resources[action.resource] = 0;
  }
  player.resources[action.resource] += taken;
  addEvent(
    state,
    'play_monopoly',
    player.seat,
    `Seat ${player.seat} plays monopoly on ${action.resource} (takes ${taken})`,
  );
  return { ok: true, state };
}

function applyPlayRoadBuilding(
  state: CatanState,
  action: Extract<CatanAction, { type: 'play_road_building' }>,
): ActionResult {
  const gate = requireDevCardPlay(state);
  if (gate) return { ok: false, state, error: gate };
  const player = state.players[state.currentPlayer];
  if (!player.devCards.includes('roadBuilding')) {
    return { ok: false, state, error: 'No road building card in hand' };
  }
  const [first, second] = action.edges;
  if (first === second) {
    return { ok: false, state, error: 'Roads must be on different edges' };
  }
  if (player.roads.length + 2 > PIECE_LIMITS.roads) {
    return { ok: false, state, error: 'Road limit reached' };
  }
  if (!isRoadPlacementLegal(state, player.seat, first)) {
    return { ok: false, state, error: 'Illegal road placement (unknown edge or no connection)' };
  }
  if (!isRoadPlacementLegal(state, player.seat, second, [first])) {
    return { ok: false, state, error: 'Illegal road placement (unknown edge or no connection)' };
  }
  takeDevCard(player, 'roadBuilding', state);
  state.devCardPlayedThisTurn = true;
  player.roads.push(first, second);
  addEvent(state, 'play_road_building', player.seat, `Seat ${player.seat} plays road building`);
  return { ok: true, state };
}

function applyPlayYearOfPlenty(
  state: CatanState,
  action: Extract<CatanAction, { type: 'play_year_of_plenty' }>,
): ActionResult {
  const gate = requireDevCardPlay(state);
  if (gate) return { ok: false, state, error: gate };
  const player = state.players[state.currentPlayer];
  if (!player.devCards.includes('yearOfPlenty')) {
    return { ok: false, state, error: 'No year of plenty in hand' };
  }
  const [first, second] = action.choices;
  if (!CATAN_RESOURCES.includes(first) || !CATAN_RESOURCES.includes(second)) {
    return { ok: false, state, error: 'Invalid resource choice' };
  }
  if (state.supply[first] < 1 || state.supply[second] < 1) {
    return { ok: false, state, error: 'Supply shortage' };
  }
  takeDevCard(player, 'yearOfPlenty', state);
  state.devCardPlayedThisTurn = true;
  for (const resource of [first, second]) {
    state.supply[resource] -= 1;
    player.resources[resource] += 1;
  }
  addEvent(state, 'play_year_of_plenty', player.seat, `Seat ${player.seat} plays year of plenty`);
  return { ok: true, state };
}

// Best bank trade rate for a seat given the ports they occupy: 2:1 at a
// matching resource port, 3:1 at a generic port, 4:1 by default.
export function tradeRate(state: CatanState, seat: number, resource: CatanResource): number {
  const player = state.players[seat];
  let best = BANK_TRADE_RATIO;
  for (const port of state.ports) {
    const serves =
      player.settlements.includes(port.vertices[0]) ||
      player.cities.includes(port.vertices[0]) ||
      player.settlements.includes(port.vertices[1]) ||
      player.cities.includes(port.vertices[1]);
    if (!serves) continue;
    if (port.kind === 'generic') {
      best = Math.min(best, GENERIC_PORT_RATIO);
    } else if (port.resource === resource) {
      best = Math.min(best, SPECIAL_PORT_RATIO);
    }
  }
  return best;
}

function applyTradeBank(
  state: CatanState,
  action: Extract<CatanAction, { type: 'trade_bank' }>,
): ActionResult {
  const gate = requireActionPhase(state);
  if (gate) return { ok: false, state, error: gate };
  const player = state.players[state.currentPlayer];
  const { give, receive, giveAmount } = action;
  if (give === receive) {
    return { ok: false, state, error: 'Choose different resources' };
  }
  if (!Number.isInteger(giveAmount) || giveAmount < 1) {
    return { ok: false, state, error: 'Invalid give amount' };
  }
  if (player.resources[give] < giveAmount) {
    return { ok: false, state, error: `Not enough ${give}` };
  }
  const rate = tradeRate(state, player.seat, give);
  if (giveAmount < rate) {
    return {
      ok: false,
      state,
      error: `Bank trades ${rate}:1 — need at least ${rate} ${give}`,
    };
  }
  if (state.supply[receive] < 1) {
    return { ok: false, state, error: `No ${receive} left in the supply` };
  }
  player.resources[give] -= giveAmount;
  state.supply[give] += giveAmount;
  state.supply[receive] -= 1;
  player.resources[receive] += 1;
  addEvent(
    state,
    'trade_bank',
    player.seat,
    `Seat ${player.seat} trades ${giveAmount} ${give} for 1 ${receive}`,
  );
  return { ok: true, state };
}

// ===== Awards and victory =====

// Longest continuous trail of the given roads (edge-disjoint DFS).
export function longestRoadLength(roads: string[]): number {
  const geo = getBoardGeometry();
  const adjacency = new Map<string, string[]>();
  for (const edge of roads) {
    const ends = geo.edgeVertices.get(edge);
    if (!ends) continue;
    const [a, b] = ends;
    if (!adjacency.has(a)) adjacency.set(a, []);
    if (!adjacency.has(b)) adjacency.set(b, []);
    adjacency.get(a)!.push(edge);
    adjacency.get(b)!.push(edge);
  }
  const used = new Set<string>();
  let best = 0;
  const dfs = (vertex: string, depth: number) => {
    if (depth > best) best = depth;
    for (const edge of adjacency.get(vertex) ?? []) {
      if (used.has(edge)) continue;
      used.add(edge);
      const [a, b] = geo.edgeVertices.get(edge)!;
      dfs(a === vertex ? b : a, depth + 1);
      used.delete(edge);
    }
  };
  for (const vertex of adjacency.keys()) dfs(vertex, 0);
  return best;
}

// Tie rule: the incumbent keeps the award unless a challenger strictly exceeds
// them (challenger ties go to the incumbent; no incumbent goes to the first
// qualifying seat).
function updateAwards(state: CatanState) {
  const roads = state.players.map((p) => ({ seat: p.seat, length: longestRoadLength(p.roads) }));
  const qualified = roads.filter((r) => r.length >= LONGEST_ROAD_MIN);
  if (qualified.length === 0) {
    if (state.longestRoad.holder !== null) {
      addEvent(state, 'longest_road_lost', state.longestRoad.holder, 'Longest road lost');
      state.longestRoad = { holder: null, length: 0 };
    }
  } else {
    const best = Math.max(...qualified.map((r) => r.length));
    const holderEntry = roads.find((r) => r.seat === state.longestRoad.holder);
    const keep = holderEntry !== undefined && holderEntry.length === best;
    if (!keep) {
      const winner = qualified.find((r) => r.length === best)!;
      if (winner.seat !== state.longestRoad.holder) {
        addEvent(state, 'longest_road', winner.seat, `Seat ${winner.seat} takes longest road (${best})`);
      }
      state.longestRoad = { holder: winner.seat, length: best };
    } else {
      state.longestRoad.length = best;
    }
  }

  const armies = state.players.map((p) => ({ seat: p.seat, knights: p.knightsPlayed }));
  const qualifiedArmy = armies.filter((a) => a.knights >= LARGEST_ARMY_MIN);
  if (qualifiedArmy.length === 0) {
    if (state.largestArmy.holder !== null) {
      state.largestArmy = { holder: null, size: 0 };
    }
  } else {
    const best = Math.max(...qualifiedArmy.map((a) => a.knights));
    const holderEntry = armies.find((a) => a.seat === state.largestArmy.holder);
    const keep = holderEntry !== undefined && holderEntry.knights === best;
    if (!keep) {
      const winner = qualifiedArmy.find((a) => a.knights === best)!;
      if (winner.seat !== state.largestArmy.holder) {
        addEvent(state, 'largest_army', winner.seat, `Seat ${winner.seat} takes largest army (${best} knights)`);
      }
      state.largestArmy = { holder: winner.seat, size: best };
    } else {
      state.largestArmy.size = best;
    }
  }
}

export function computeVictoryPoints(state: CatanState, seat: number): number {
  const player = state.players[seat];
  let vp =
    player.settlements.length * VP.settlement +
    player.cities.length * VP.city +
    player.devCards.filter((c) => c === 'victoryPoint').length * VP.victoryPointCard;
  if (state.longestRoad.holder === seat) vp += VP.longestRoad;
  if (state.largestArmy.holder === seat) vp += VP.largestArmy;
  return vp;
}

// First seat to WINNING_VP wins; ties go to the lowest seat (MVP).
function checkVictory(state: CatanState) {
  if (state.phase !== 'action' || state.ended) return;
  let winner: number | null = null;
  let best = WINNING_VP - 1;
  for (const player of state.players) {
    const vp = computeVictoryPoints(state, player.seat);
    if (vp > best) {
      best = vp;
      winner = player.seat;
    }
  }
  if (winner !== null) {
    state.phase = 'ended';
    state.ended = true;
    state.winner = winner;
    addEvent(state, 'victory', winner, `Seat ${winner} wins with ${best} victory points`);
  }
}

export function applyAction(state: CatanState, action: CatanAction): ActionResult {
  if (state.phase === 'ended') {
    return { ok: false, state, error: 'Game has ended' };
  }
  const next = structuredClone(state);
  let result: ActionResult;
  switch (action.type) {
    case 'place_settlement':
      result = applySetupSettlement(next, action);
      break;
    case 'place_road':
      result = applySetupRoad(next, action);
      break;
    case 'roll':
      result = applyRoll(next);
      break;
    case 'discard_resources':
      result = applyDiscard(next, action);
      break;
    case 'move_robber':
      result = applyMoveRobber(next, action);
      break;
    case 'end_turn':
      result = applyEndTurn(next);
      break;
    case 'build_road':
      result = applyBuildRoad(next, action);
      break;
    case 'build_settlement':
      result = applyBuildSettlement(next, action);
      break;
    case 'build_city':
      result = applyBuildCity(next, action);
      break;
    case 'buy_dev_card':
      result = applyBuyDevCard(next);
      break;
    case 'play_knight':
      result = applyPlayKnight(next);
      break;
    case 'play_monopoly':
      result = applyPlayMonopoly(next, action);
      break;
    case 'play_road_building':
      result = applyPlayRoadBuilding(next, action);
      break;
    case 'play_year_of_plenty':
      result = applyPlayYearOfPlenty(next, action);
      break;
    case 'trade_bank':
      result = applyTradeBank(next, action);
      break;
    default:
      return {
        ok: false,
        state,
        error: 'Unhandled action',
      };
  }
  if (result.ok) {
    updateAwards(next);
    checkVictory(next);
  }
  return result;
}
