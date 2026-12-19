// src/lib/games/catan/index.ts

// Facade matching the ChessGame/GoGame contract (createInitialState /
// processMove / checkGameEnd) so the server can treat Catan like the other
// games. processMove throws on illegal actions, mirroring ChessGame.

import { CatanState, CatanAction } from '@/types';
import { applyAction, computeVictoryPoints, createInitialState } from './engine';

export class CatanGame {
  static createInitialState(
    playerCount: number = 3,
    seed: number = Math.floor(Math.random() * 0x7fffffff),
  ): CatanState {
    return createInitialState(playerCount, seed);
  }

  static processMove(state: CatanState, action: CatanAction): CatanState {
    const result = applyAction(state, action);
    if (!result.ok) {
      throw new Error(result.error ?? 'Invalid action');
    }
    return result.state;
  }

  static checkGameEnd(state: CatanState): { winner: number } | null {
    if (!state.ended || state.winner === null) return null;
    return { winner: state.winner };
  }

  static victoryPoints(state: CatanState, seat: number): number {
    return computeVictoryPoints(state, seat);
  }
}

export { createInitialState, applyAction, computeVictoryPoints };