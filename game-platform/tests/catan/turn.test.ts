import { describe, it, expect } from 'vitest';
import {
  createInitialState,
  applyAction,
  applyRolledTotal,
  applyRoll,
  produce,
} from '@/lib/games/catan/engine';
import { getBoardGeometry } from '@/lib/games/catan/board';
import { completeSetup, handOf } from './helpers';
import { CatanState, CatanResource, CatanResources } from '@/types';
import { CATAN_RESOURCES, TERRAIN_RESOURCE } from '@/lib/games/catan/rules';

function inActionPhase(seed = 42): CatanState {
  return completeSetup(createInitialState(3, seed));
}

function clone(state: CatanState): CatanState {
  return structuredClone(state);
}

function giveResources(state: CatanState, seat: number, resources: Partial<CatanResources>): void {
  for (const [resource, n] of Object.entries(resources) as [CatanResource, number][]) {
    state.players[seat].resources[resource] += n;
    state.supply[resource] -= n;
  }
}

function clearHand(state: CatanState, seat: number): void {
  const player = state.players[seat];
  for (const resource of CATAN_RESOURCES) {
    state.supply[resource] += player.resources[resource];
    player.resources[resource] = 0;
  }
}

function clearAllHands(state: CatanState): void {
  for (const player of state.players) {
    clearHand(state, player.seat);
  }
}

// Removes every building adjacent to a hex carrying `token`, so production
// tests control claims exactly.
function isolateTokenHexes(state: CatanState, token: number): void {
  const geo = getBoardGeometry();
  const hexes = new Set(
    state.hexes.flatMap((h, i) => (h.token === token ? [i] : [])),
  );
  for (const player of state.players) {
    player.settlements = player.settlements.filter(
      (v) => !(geo.vertexHexes.get(v) ?? []).some((h) => hexes.has(h)),
    );
    player.cities = player.cities.filter(
      (v) => !(geo.vertexHexes.get(v) ?? []).some((h) => hexes.has(h)),
    );
  }
}

function firstTokenHex(state: CatanState): number {
  const hexIndex = state.hexes.findIndex(
    (h, i) => h.token !== null && i !== state.robberHex && TERRAIN_RESOURCE[h.terrain] !== null,
  );
  expect(hexIndex).toBeGreaterThanOrEqual(0);
  return hexIndex;
}

// Finds an unoccupied vertex adjacent to a hex.
function vertexAdjacentToHex(state: CatanState, hexIndex: number): string | null {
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

function totalStock(state: CatanState, resource: CatanResource): number {
  return (
    state.supply[resource] +
    state.players.reduce((sum, p) => sum + p.resources[resource], 0)
  );
}

function discardPendingCards(state: CatanState): CatanState {
  if (state.pendingDiscard === null) return state;
  const counts: Partial<CatanResources> = {};
  let remaining = state.pendingDiscard;
  for (const r of CATAN_RESOURCES) {
    while (remaining > 0 && state.players[state.currentPlayer].resources[r] > 0) {
      counts[r] = (counts[r] ?? 0) + 1;
      remaining--;
    }
  }
  return applyAction(state, { type: 'discard_resources', counts }).state;
}

describe('catan roll and production', () => {
  it('rejects rolling outside the action phase', () => {
    const state = createInitialState(3, 42); // still setup
    const result = applyAction(state, { type: 'roll' });
    expect(result.ok).toBe(false);
  });

  it('roll sets dice and hasRolled; a second roll is rejected', () => {
    let state = inActionPhase();
    const first = applyAction(state, { type: 'roll' });
    expect(first.ok).toBe(true);
    expect(first.state.hasRolled).toBe(true);
    expect(first.state.dice.total).toBeGreaterThanOrEqual(2);
    expect(first.state.dice.total).toBeLessThanOrEqual(12);
    const second = applyAction(first.state, { type: 'roll' });
    expect(second.ok).toBe(false);
    expect(second.error).toMatch(/already rolled/i);
  });

  it('rolls are deterministic for the same seed', () => {
    const a = applyRoll(inActionPhase(7));
    const b = applyRoll(inActionPhase(7));
    expect(a.state.dice).toEqual(b.state.dice);
    expect(JSON.stringify(a.state)).toBe(JSON.stringify(b.state));
  });

  it('production grants 1 per settlement and 2 per city on producing hexes', () => {
    const state = inActionPhase(42);
    const hexIndex = firstTokenHex(state);
    const hex = state.hexes[hexIndex];
    const expected = TERRAIN_RESOURCE[hex.terrain]!;
    const vertex = vertexAdjacentToHex(state, hexIndex);
    expect(vertex).not.toBeNull();

    // Settlement case: isolate claims so the new building is seat 0's only one.
    const s = clone(state);
    isolateTokenHexes(s, hex.token!);
    clearAllHands(s);
    s.players[0].settlements.push(vertex!);
    s.supply[expected] = 19;
    produce(s, hex.token!);
    expect(s.players[0].resources[expected]).toBe(1);
    expect(s.supply[expected]).toBe(18);

    // City case.
    const c = clone(state);
    isolateTokenHexes(c, hex.token!);
    clearAllHands(c);
    c.players[0].cities.push(vertex!);
    c.supply[expected] = 19;
    produce(c, hex.token!);
    expect(c.players[0].resources[expected]).toBe(2);
    expect(c.supply[expected]).toBe(17);
  });

  it('the robber hex produces nothing', () => {
    const state = inActionPhase(42);
    const hexIndex = firstTokenHex(state);
    const hex = state.hexes[hexIndex];
    const expected = TERRAIN_RESOURCE[hex.terrain]!;
    const vertex = vertexAdjacentToHex(state, hexIndex)!;

    const s = clone(state);
    isolateTokenHexes(s, hex.token!);
    clearAllHands(s);
    s.players[0].settlements.push(vertex);
    s.robberHex = hexIndex; // block seat 0's only producing hex
    s.supply[expected] = 19;
    produce(s, hex.token!);
    expect(s.players[0].resources[expected]).toBe(0);
  });

  it('supply shortage: nobody receives when multiple seats are affected', () => {
    const state = inActionPhase(42);
    const hexIndex = firstTokenHex(state);
    const hex = state.hexes[hexIndex];
    const expected = TERRAIN_RESOURCE[hex.terrain]!;

    const s = clone(state);
    const geo = getBoardGeometry();
    const adjacentVertices = [...geo.vertexHexes.entries()]
      .filter(([, hexes]) => hexes.includes(hexIndex))
      .map(([vertex]) => vertex);
    const occupied = new Set<string>();
    for (const p of s.players) {
      p.settlements.forEach((v) => occupied.add(v));
      p.cities.forEach((v) => occupied.add(v));
    }
    const free = adjacentVertices.filter((v) => !occupied.has(v));
    expect(free.length).toBeGreaterThanOrEqual(2);
    s.players[0].settlements.push(free[0]);
    s.players[1].settlements.push(free[1]);
    s.supply[expected] = 1; // not enough for both

    const before = [s.players[0].resources[expected], s.players[1].resources[expected]];
    produce(s, hex.token!);
    expect(s.players[0].resources[expected]).toBe(before[0]);
    expect(s.players[1].resources[expected]).toBe(before[1]);
    expect(s.supply[expected]).toBe(1);
  });

  it('supply shortage: a single affected seat receives the remainder', () => {
    const state = inActionPhase(42);
    const hexIndex = firstTokenHex(state);
    const hex = state.hexes[hexIndex];
    const expected = TERRAIN_RESOURCE[hex.terrain]!;

    const s = clone(state);
    isolateTokenHexes(s, hex.token!);
    clearAllHands(s);
    const geo = getBoardGeometry();
    const free = [...geo.vertexHexes.entries()]
      .filter(([, hexes]) => hexes.includes(hexIndex))
      .map(([vertex]) => vertex);
    expect(free.length).toBeGreaterThanOrEqual(2);
    // Seat 0 is the only seat with buildings on this token: claim = 1 + 2 = 3.
    s.players[0].settlements.push(free[0]);
    s.players[0].cities.push(free[1]);
    s.supply[expected] = 1;

    produce(s, hex.token!);
    expect(s.players[0].resources[expected]).toBe(1);
    expect(s.supply[expected]).toBe(0);
  });
});

describe('catan sevens: discard and robber', () => {
  it('forces a discard of floor(hand/2) when hand > 7', () => {
    const state = inActionPhase(42);
    clearHand(state, state.currentPlayer);
    giveResources(state, state.currentPlayer, { brick: 4, lumber: 3, wool: 2, grain: 1 }); // hand = 10
    const result = applyRolledTotal(state, 3, 4);
    expect(result.ok).toBe(true);
    expect(result.state.pendingDiscard).toBe(5);
    expect(result.state.pendingRobberMove).toBe(false);
  });

  it('no discard when hand <= 7; robber move is pending', () => {
    const state = inActionPhase(42);
    clearHand(state, state.currentPlayer);
    giveResources(state, state.currentPlayer, { brick: 2, lumber: 2, wool: 2, grain: 1 }); // hand = 7
    const result = applyRolledTotal(state, 2, 5);
    expect(result.ok).toBe(true);
    expect(result.state.pendingDiscard).toBeNull();
    expect(result.state.pendingRobberMove).toBe(true);
  });

  it('validates discard counts', () => {
    let state = inActionPhase(42);
    clearHand(state, state.currentPlayer);
    giveResources(state, state.currentPlayer, { brick: 4, lumber: 3, wool: 2, grain: 1 }); // hand = 10
    state = applyRolledTotal(state, 3, 4).state;
    expect(state.pendingDiscard).toBe(5);

    // Wrong total
    const wrong = applyAction(state, { type: 'discard_resources', counts: { brick: 2 } });
    expect(wrong.ok).toBe(false);
    expect(wrong.error).toMatch(/exactly 5/i);

    // More of a resource than held
    const tooMany = applyAction(state, { type: 'discard_resources', counts: { brick: 5 } });
    expect(tooMany.ok).toBe(false);

    // Correct discard
    const ok = applyAction(state, { type: 'discard_resources', counts: { brick: 3, lumber: 2 } });
    expect(ok.ok).toBe(true);
    expect(ok.state.pendingDiscard).toBeNull();
    expect(ok.state.pendingRobberMove).toBe(true);
    expect(ok.state.players[state.currentPlayer].resources.brick).toBe(1);
    expect(ok.state.players[state.currentPlayer].resources.lumber).toBe(1);
  });

  it('robber cannot move before discarding, and end_turn is blocked', () => {
    let state = inActionPhase(42);
    clearHand(state, state.currentPlayer);
    giveResources(state, state.currentPlayer, { brick: 4, lumber: 3, wool: 2, grain: 1 });
    state = applyRolledTotal(state, 3, 4).state;
    expect(state.pendingDiscard).toBe(5);

    const robberEarly = applyAction(state, { type: 'move_robber', toHex: (state.robberHex + 1) % state.hexes.length });
    expect(robberEarly.ok).toBe(false);
    expect(robberEarly.error).toMatch(/discard/i);

    const endEarly = applyAction(state, { type: 'end_turn' });
    expect(endEarly.ok).toBe(false);
    expect(endEarly.error).toMatch(/discard/i);
  });

  it('move_robber rejects same hex and invalid hexes', () => {
    let state = inActionPhase(42);
    state = applyRolledTotal(state, 2, 5).state; // 7, hand <= 7 -> robber pending
    expect(state.pendingRobberMove).toBe(true);

    const same = applyAction(state, { type: 'move_robber', toHex: state.robberHex });
    expect(same.ok).toBe(false);
    expect(same.error).toMatch(/different hex/i);

    const invalid = applyAction(state, { type: 'move_robber', toHex: 999 });
    expect(invalid.ok).toBe(false);
  });

  it('requires a steal target when victims exist and validates it', () => {
    let state = inActionPhase(42);
    clearAllHands(state);
    const targetHex = state.hexes.findIndex((_, i) => i !== state.robberHex);
    const vertex = vertexAdjacentToHex(state, targetHex);
    expect(vertex).not.toBeNull();
    const victim = (state.currentPlayer + 1) % state.players.length;
    const invalid = (state.currentPlayer + 2) % state.players.length;
    state.players[victim].settlements.push(vertex!);
    giveResources(state, victim, { ore: 2 });
    giveResources(state, state.currentPlayer, { grain: 1 }); // hand = 1, no discard

    state = applyRolledTotal(state, 3, 4).state;
    expect(state.pendingRobberMove).toBe(true);

    const noTarget = applyAction(state, { type: 'move_robber', toHex: targetHex });
    expect(noTarget.ok).toBe(false);
    expect(noTarget.error).toMatch(/steal target/i);

    // The other seat holds no cards, so it is not a valid target.
    const wrongTarget = applyAction(state, { type: 'move_robber', toHex: targetHex, stealFrom: invalid });
    expect(wrongTarget.ok).toBe(false);

    const ok = applyAction(state, { type: 'move_robber', toHex: targetHex, stealFrom: victim });
    expect(ok.ok).toBe(true);
    expect(ok.state.robberHex).toBe(targetHex);
    expect(ok.state.pendingRobberMove).toBe(false);
    // Exactly one card transferred
    const victimTotal = CATAN_RESOURCES.reduce((s, r) => s + ok.state.players[victim].resources[r], 0);
    const curTotal = CATAN_RESOURCES.reduce((s, r) => s + ok.state.players[state.currentPlayer].resources[r], 0);
    expect(victimTotal).toBe(1);
    expect(curTotal).toBe(2);
  });

  it('steals a card the victim actually holds', () => {
    let state = inActionPhase(42);
    clearAllHands(state);
    const targetHex = state.hexes.findIndex((_, i) => i !== state.robberHex);
    const vertex = vertexAdjacentToHex(state, targetHex)!;
    const victim = (state.currentPlayer + 1) % state.players.length;
    state.players[victim].settlements.push(vertex);
    giveResources(state, victim, { lumber: 3 }); // only lumber -> deterministic steal

    state = applyRolledTotal(state, 3, 4).state;
    const ok = applyAction(state, { type: 'move_robber', toHex: targetHex, stealFrom: victim });
    expect(ok.ok).toBe(true);
    expect(ok.state.players[state.currentPlayer].resources.lumber).toBe(1);
    expect(ok.state.players[victim].resources.lumber).toBe(2);
  });

  it('no steal target needed when victims have no cards', () => {
    let state = inActionPhase(42);
    clearAllHands(state);
    const targetHex = state.hexes.findIndex((_, i) => i !== state.robberHex);
    const vertex = vertexAdjacentToHex(state, targetHex)!;
    state.players[1].settlements.push(vertex); // buildings, but no resources

    state = applyRolledTotal(state, 3, 4).state;
    expect(state.pendingRobberMove).toBe(true);
    const ok = applyAction(state, { type: 'move_robber', toHex: targetHex });
    expect(ok.ok).toBe(true);
    expect(ok.state.robberHex).toBe(targetHex);
  });
});

describe('catan end_turn', () => {
  it('requires a roll first', () => {
    const state = inActionPhase(42);
    const result = applyAction(state, { type: 'end_turn' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/roll/i);
  });

  it('advances the seat, increments the turn and resets flags', () => {
    let state = inActionPhase(42);
    const startSeat = state.currentPlayer;
    state = applyAction(state, { type: 'roll' }).state;
    state = discardPendingCards(state);
    if (state.pendingRobberMove) {
      const target = (state.robberHex + 1) % state.hexes.length;
      state = applyAction(state, { type: 'move_robber', toHex: target }).state;
    }
    const result = applyAction(state, { type: 'end_turn' });
    expect(result.ok).toBe(true);
    expect(result.state.turn).toBe(1);
    expect(result.state.currentPlayer).toBe((startSeat + 1) % 3);
    expect(result.state.hasRolled).toBe(false);
    expect(result.state.devCardPlayedThisTurn).toBe(false);
    expect(result.state.boughtDevCardThisTurn).toBe(false);
  });

  it('survives a multi-turn cycle with resource conservation', () => {
    let state = inActionPhase(11);
    for (let turn = 0; turn < 9; turn++) {
      state = applyAction(state, { type: 'roll' }).state;
      state = discardPendingCards(state);
      if (state.pendingRobberMove) {
        // Move to a hex; handle steals generically.
        const geo = getBoardGeometry();
        let target = (state.robberHex + 1) % state.hexes.length;
        let stealFrom: number | undefined;
        const hasBuilding = (p: { settlements: string[]; cities: string[] }, h: number) =>
          p.settlements.some((v) => (geo.vertexHexes.get(v) ?? []).includes(h)) ||
          p.cities.some((v) => (geo.vertexHexes.get(v) ?? []).includes(h));
        for (let h = 0; h < state.hexes.length; h++) {
          if (h === state.robberHex) continue;
          const victims = state.players.filter(
            (p) => p.seat !== state.currentPlayer && handOf(state, p.seat) > 0 && hasBuilding(p, h),
          );
          if (victims.length === 0) {
            target = h;
            stealFrom = undefined;
            break;
          }
        }
        if (stealFrom === undefined) {
          // every other hex has victims; pick the first one's seat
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
        }
        state = applyAction(state, { type: 'move_robber', toHex: target, stealFrom }).state;
      }
      state = applyAction(state, { type: 'end_turn' }).state;

      // Conservation: supply + hands == 19 per resource (no builds yet)
      for (const r of CATAN_RESOURCES) {
        expect(totalStock(state, r)).toBe(19);
      }
    }
    expect(state.turn).toBe(9);
  });
});