// src/lib/games/catan/rules.ts

// Rule constants verified against the official Catan rules/almanac.

import {
  CatanResource,
  CatanTerrain,
  CatanDevCard,
  CatanResources,
} from '@/types';

export const CATAN_RESOURCES: CatanResource[] = ['brick', 'lumber', 'wool', 'grain', 'ore'];

export const TERRAIN_RESOURCE: Record<CatanTerrain, CatanResource | null> = {
  forest: 'lumber',
  pasture: 'wool',
  fields: 'grain',
  hills: 'brick',
  mountains: 'ore',
  desert: null,
};

// Official 19-hex terrain mix.
export const TERRAIN_COUNTS: Record<CatanTerrain, number> = {
  forest: 4,
  pasture: 4,
  fields: 4,
  hills: 3,
  mountains: 3,
  desert: 1,
};

// 18 number tokens: one each of 2 and 12, two each of 3-6 and 8-11. No 7.
export const NUMBER_TOKENS: number[] = [
  2, 3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 10, 11, 11, 12,
];

export const INITIAL_SUPPLY: CatanResources = {
  brick: 19,
  lumber: 19,
  wool: 19,
  grain: 19,
  ore: 19,
};

// 25 development cards: 14 knights, 6 progress (2 monopoly, 2 road building,
// 2 year of plenty), 5 victory points.
export const DEV_DECK_COMPOSITION: Record<CatanDevCard, number> = {
  knight: 14,
  monopoly: 2,
  roadBuilding: 2,
  yearOfPlenty: 2,
  victoryPoint: 5,
};

export type BuildKind = 'road' | 'settlement' | 'city' | 'devCard';

export const BUILD_COSTS: Record<BuildKind, Partial<CatanResources>> = {
  road: { brick: 1, lumber: 1 },
  settlement: { brick: 1, lumber: 1, wool: 1, grain: 1 },
  city: { grain: 2, ore: 3 },
  devCard: { ore: 1, wool: 1, grain: 1 },
};

export const PIECE_LIMITS = {
  settlements: 5,
  cities: 4,
  roads: 15,
};

export const VP = {
  settlement: 1,
  city: 2,
  longestRoad: 2,
  largestArmy: 2,
  victoryPointCard: 1,
};

export const WINNING_VP = 10;
export const LONGEST_ROAD_MIN = 5;
export const LARGEST_ARMY_MIN = 3;
// A player discards half (rounded down) of their resource hand when their
// hand exceeds 7 cards at the start of their turn after another 7 is rolled.
export const SEVEN_DISCARD_THRESHOLD = 7;

export const BANK_TRADE_RATIO = 4;
export const GENERIC_PORT_RATIO = 3;
export const SPECIAL_PORT_RATIO = 2;

export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 4;

export function canAfford(resources: CatanResources, cost: Partial<CatanResources>): boolean {
  return (Object.keys(cost) as CatanResource[]).every(
    (resource) => resources[resource] >= (cost[resource] ?? 0),
  );
}

export function payCost(resources: CatanResources, cost: Partial<CatanResources>): CatanResources {
  const next = { ...resources };
  for (const resource of Object.keys(cost) as CatanResource[]) {
    next[resource] -= cost[resource] ?? 0;
  }
  return next;
}

export function handSize(resources: CatanResources): number {
  return Object.values(resources).reduce((sum, n) => sum + n, 0);
}
