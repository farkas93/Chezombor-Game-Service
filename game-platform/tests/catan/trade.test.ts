import { describe, it, expect } from 'vitest';
import { createInitialState, applyAction, tradeRate } from '@/lib/games/catan/engine';
import { completeSetup, giveResources, clearAllHands } from './helpers';
import { CatanState, CatanResources } from '@/types';
import {
  BANK_TRADE_RATIO,
  GENERIC_PORT_RATIO,
  SPECIAL_PORT_RATIO,
} from '@/lib/games/catan/rules';

function inActionPhase(seed = 42): CatanState {
  return completeSetup(createInitialState(3, seed));
}

describe('catan bank trades', () => {
  it('trades 4:1 by default', () => {
    const state = inActionPhase();
    clearAllHands(state);
    giveResources(state, state.currentPlayer, { brick: 4 });

    const result = applyAction(state, {
      type: 'trade_bank',
      give: 'brick',
      giveAmount: 4,
      receive: 'lumber',
    });
    expect(result.ok).toBe(true);
    expect(result.state.players[state.currentPlayer].resources.brick).toBe(0);
    expect(result.state.players[state.currentPlayer].resources.lumber).toBe(1);
    expect(result.state.supply.brick).toBe(19);
    expect(result.state.supply.lumber).toBe(18);
  });

  it('rejects offering fewer cards than the rate', () => {
    const state = inActionPhase();
    clearAllHands(state);
    giveResources(state, state.currentPlayer, { brick: 3 });
    const result = applyAction(state, {
      type: 'trade_bank',
      give: 'brick',
      giveAmount: 3,
      receive: 'lumber',
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/4:1/);
  });

  it('rejects trading the same resource for itself', () => {
    const state = inActionPhase();
    clearAllHands(state);
    giveResources(state, state.currentPlayer, { brick: 4 });
    const result = applyAction(state, {
      type: 'trade_bank',
      give: 'brick',
      giveAmount: 4,
      receive: 'brick',
    });
    expect(result.ok).toBe(false);
  });

  it('rejects invalid amounts and insufficient holdings', () => {
    const state = inActionPhase();
    clearAllHands(state);
    giveResources(state, state.currentPlayer, { brick: 2 });
    const zero = applyAction(state, {
      type: 'trade_bank',
      give: 'brick',
      giveAmount: 0,
      receive: 'lumber',
    });
    expect(zero.ok).toBe(false);
    const insufficient = applyAction(state, {
      type: 'trade_bank',
      give: 'brick',
      giveAmount: 4,
      receive: 'lumber',
    });
    expect(insufficient.ok).toBe(false);
    expect(insufficient.error).toMatch(/not enough brick/i);
  });

  it('rejects when the received resource is out of supply', () => {
    const state = inActionPhase();
    clearAllHands(state);
    giveResources(state, state.currentPlayer, { brick: 4 });
    state.supply.lumber = 0;
    const result = applyAction(state, {
      type: 'trade_bank',
      give: 'brick',
      giveAmount: 4,
      receive: 'lumber',
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/supply/i);
  });

  it('a generic port improves the rate to 3:1', () => {
    const state = inActionPhase();
    clearAllHands(state);
    const seat = state.currentPlayer;
    const port = state.ports.find((p) => p.kind === 'generic')!;
    expect(port).toBeDefined();
    // Occupy one of the port's vertices directly (test shortcut).
    state.players[seat].settlements.push(port.vertices[0]);
    expect(tradeRate(state, seat, 'brick')).toBe(GENERIC_PORT_RATIO);

    giveResources(state, seat, { brick: 3 });
    const result = applyAction(state, {
      type: 'trade_bank',
      give: 'brick',
      giveAmount: 3,
      receive: 'lumber',
    });
    expect(result.ok).toBe(true);
  });

  it('a specific port improves the rate to 2:1 for its resource only', () => {
    const state = inActionPhase();
    clearAllHands(state);
    const seat = state.currentPlayer;
    const port = state.ports.find((p) => p.kind === 'resource')!;
    expect(port).toBeDefined();
    const resource = port.resource!;
    state.players[seat].settlements.push(port.vertices[0]);
    expect(tradeRate(state, seat, resource)).toBe(SPECIAL_PORT_RATIO);
    // A different resource still trades at the bank default.
    const other = resource === 'brick' ? 'lumber' : 'brick';
    expect(tradeRate(state, seat, other)).toBe(BANK_TRADE_RATIO);

    const gift: Partial<CatanResources> = { brick: 0, lumber: 0, wool: 0, grain: 0, ore: 0 };
    gift[resource] = 2;
    giveResources(state, seat, gift);
    const result = applyAction(state, {
      type: 'trade_bank',
      give: resource,
      giveAmount: 2,
      receive: other,
    });
    expect(result.ok).toBe(true);
    expect(result.state.players[seat].resources[other]).toBe(1);
  });

  it('cannot trade while a 7 resolution is pending', () => {
    const state = inActionPhase();
    clearAllHands(state);
    giveResources(state, state.currentPlayer, { brick: 4 });
    state.pendingRobberMove = true;
    const result = applyAction(state, {
      type: 'trade_bank',
      give: 'brick',
      giveAmount: 4,
      receive: 'lumber',
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/pending/i);
  });
});