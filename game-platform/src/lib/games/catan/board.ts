// src/lib/games/catan/board.ts

// Hex geometry and board generation for Catan.
//
// Geometry: pointy-top hexes in axial coordinates (q, r) within radius 2
// (19 hexes). Vertices are mapped to integer keys via
//   T(x, y) = (u, v) = (2y, 2x / sqrt(3))
// which sends hex centers (q, r) -> (3r, 2q + r) and the six corners to
// center + offsets [(-1,+1), (+1,+1), (+2,0), (+1,-1), (-1,-1), (-2,0)].
// Edges are unordered vertex-key pairs. Everything is precomputed once and
// memoized; generation is deterministic for a given seed.

import { CatanHex, CatanPort, CatanResource, CatanTerrain } from '@/types';
import { rngShuffle } from './rng';
import { TERRAIN_COUNTS, NUMBER_TOKENS } from './rules';

export const BOARD_RADIUS = 2;
export const PORT_COUNT = 9;

const CORNER_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [-1, 1],
  [1, 1],
  [2, 0],
  [1, -1],
  [-1, -1],
  [-2, 0],
];

export function hexDistance(q1: number, r1: number, q2: number, r2: number): number {
  const dq = q1 - q2;
  const dr = r1 - r2;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}

export function vertexKey(u: number, v: number): string {
  return `${u},${v}`;
}

export function edgeKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

export interface HexCoord {
  q: number;
  r: number;
  index: number;
}

export interface BoardGeometry {
  hexes: HexCoord[];
  hexCorners: string[][]; // [hexIndex][cornerIndex] -> vertex key
  vertexHexes: Map<string, number[]>; // vertex -> incident hex indices
  vertexEdges: Map<string, string[]>; // vertex -> incident edge keys
  edgeVertices: Map<string, [string, string]>;
  edgeHexes: Map<string, number[]>; // edge -> hex indices (length 1 = coastal)
  coastalEdges: string[]; // cyclic order around the perimeter
  coastalVertices: Set<string>;
}

let geometryCache: BoardGeometry | null = null;

export function getBoardGeometry(): BoardGeometry {
  if (geometryCache) return geometryCache;

  const hexes: HexCoord[] = [];
  for (let q = -BOARD_RADIUS; q <= BOARD_RADIUS; q++) {
    for (let r = -BOARD_RADIUS; r <= BOARD_RADIUS; r++) {
      if (hexDistance(q, r, 0, 0) <= BOARD_RADIUS) {
        hexes.push({ q, r, index: hexes.length });
      }
    }
  }

  const hexCorners: string[][] = [];
  const vertexHexes = new Map<string, number[]>();
  const edgeVertices = new Map<string, [string, string]>();
  const edgeHexes = new Map<string, number[]>();

  hexes.forEach((hex, i) => {
    const cu = 3 * hex.r;
    const cv = 2 * hex.q + hex.r;
    const corners = CORNER_OFFSETS.map(([du, dv]) => vertexKey(cu + du, cv + dv));
    hexCorners.push(corners);

    for (const vk of corners) {
      const list = vertexHexes.get(vk) ?? [];
      list.push(i);
      vertexHexes.set(vk, list);
    }

    for (let k = 0; k < 6; k++) {
      const a = corners[k];
      const b = corners[(k + 1) % 6];
      const ek = edgeKey(a, b);
      const list = edgeHexes.get(ek) ?? [];
      list.push(i);
      edgeHexes.set(ek, list);
      if (!edgeVertices.has(ek)) {
        edgeVertices.set(ek, [a, b]);
      }
    }
  });

  const vertexEdges = new Map<string, string[]>();
  for (const [ek, [a, b]] of edgeVertices) {
    for (const vk of [a, b]) {
      const list = vertexEdges.get(vk) ?? [];
      if (!list.includes(ek)) list.push(ek);
      vertexEdges.set(vk, list);
    }
  }

  // Perimeter edges in cyclic order (by midpoint angle around the board
  // center) so ports can be placed evenly around the coast.
  const midpointAngle = (ek: string): number => {
    const [a, b] = edgeVertices.get(ek)!;
    const [ua, va] = a.split(',').map(Number);
    const [ub, vb] = b.split(',').map(Number);
    // Inverse of T: x = v * sqrt(3) / 2, y = u / 2
    const x = ((va + vb) / 2) * (Math.sqrt(3) / 2);
    const y = (ua + ub) / 4;
    return Math.atan2(y, x);
  };

  const coastalEdges = [...edgeHexes.entries()]
    .filter(([, hexList]) => hexList.length === 1)
    .map(([ek]) => ek)
    .sort((e1, e2) => midpointAngle(e1) - midpointAngle(e2));

  const coastalVertices = new Set<string>();
  for (const [vk, hexList] of vertexHexes) {
    if (hexList.length < 3) coastalVertices.add(vk);
  }

  geometryCache = {
    hexes,
    hexCorners,
    vertexHexes,
    vertexEdges,
    edgeVertices,
    edgeHexes,
    coastalEdges,
    coastalVertices,
  };
  return geometryCache;
}

export interface GeneratedBoard {
  hexes: CatanHex[];
  ports: CatanPort[];
  robberHex: number; // index of the desert hex
  rng: number;       // updated RNG state after generation
}

type PortKind =
  | { kind: 'generic'; resource: null }
  | { kind: 'resource'; resource: CatanResource };

const PORT_KINDS: PortKind[] = [
  { kind: 'generic', resource: null },
  { kind: 'generic', resource: null },
  { kind: 'generic', resource: null },
  { kind: 'generic', resource: null },
  { kind: 'resource', resource: 'brick' },
  { kind: 'resource', resource: 'lumber' },
  { kind: 'resource', resource: 'wool' },
  { kind: 'resource', resource: 'grain' },
  { kind: 'resource', resource: 'ore' },
];

export function generateBoard(rngState: number): GeneratedBoard {
  const geo = getBoardGeometry();

  const terrains: CatanTerrain[] = [];
  (Object.keys(TERRAIN_COUNTS) as CatanTerrain[]).forEach((terrain) => {
    for (let i = 0; i < TERRAIN_COUNTS[terrain]; i++) {
      terrains.push(terrain);
    }
  });
  if (terrains.length !== geo.hexes.length) {
    throw new Error(`Terrain mix (${terrains.length}) does not match hex count (${geo.hexes.length})`);
  }

  let rng = rngState;
  let shuffledTerrains: CatanTerrain[];
  [shuffledTerrains, rng] = rngShuffle(rng, terrains);

  const hexes: CatanHex[] = geo.hexes.map((h, i) => ({
    q: h.q,
    r: h.r,
    terrain: shuffledTerrains[i],
    token: null,
  }));

  const nonDesert = hexes
    .map((_, i) => i)
    .filter((i) => hexes[i].terrain !== 'desert');
  if (nonDesert.length !== NUMBER_TOKENS.length) {
    throw new Error(`Expected ${NUMBER_TOKENS.length} tokened hexes, got ${nonDesert.length}`);
  }

  let shuffledTokens: number[];
  [shuffledTokens, rng] = rngShuffle(rng, NUMBER_TOKENS);
  nonDesert.forEach((hexIndex, i) => {
    hexes[hexIndex].token = shuffledTokens[i];
  });

  const robberHex = hexes.findIndex((h) => h.terrain === 'desert');
  if (robberHex === -1) {
    throw new Error('Board generation produced no desert hex');
  }

  // 9 ports on evenly spaced coastal edges (ports live on the sea frame, so
  // their geometry is fixed regardless of the terrain shuffle; only the
  // port kinds are randomized per seed).
  const coastal = geo.coastalEdges;
  if (coastal.length < PORT_COUNT * 2) {
    throw new Error(`Not enough coastal edges for ports (${coastal.length})`);
  }
  const selectedIndices: number[] = [];
  for (let i = 0; i < PORT_COUNT; i++) {
    const idx = Math.round((i * coastal.length) / PORT_COUNT);
    if (!selectedIndices.includes(idx)) selectedIndices.push(idx);
  }
  if (selectedIndices.length !== PORT_COUNT) {
    throw new Error('Port edge selection collided; coastal edge count too low');
  }

  let portKinds: PortKind[];
  [portKinds, rng] = rngShuffle(rng, PORT_KINDS);

  const ports: CatanPort[] = selectedIndices.map((edgeIdx, i) => {
    const ek = coastal[edgeIdx];
    const [v1, v2] = geo.edgeVertices.get(ek)!;
    const kind = portKinds[i];
    return {
      id: i,
      kind: kind.kind,
      resource: kind.resource,
      edge: ek,
      vertices: [v1, v2] as [string, string],
    };
  });

  return { hexes, ports, robberHex, rng };
}
