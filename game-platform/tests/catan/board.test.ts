import { describe, it, expect } from 'vitest';
import {
  getBoardGeometry,
  generateBoard,
  hexDistance,
  BOARD_RADIUS,
  PORT_COUNT,
} from '@/lib/games/catan/board';
import { TERRAIN_COUNTS, NUMBER_TOKENS } from '@/lib/games/catan/rules';
import { CatanResource, CatanTerrain } from '@/types';

describe('catan board geometry', () => {
  const geo = getBoardGeometry();

  it('generates 19 unique hexes within radius 2', () => {
    expect(geo.hexes).toHaveLength(19);
    const keys = new Set(geo.hexes.map((h) => `${h.q},${h.r}`));
    expect(keys.size).toBe(19);
    for (const h of geo.hexes) {
      expect(hexDistance(h.q, h.r, 0, 0)).toBeLessThanOrEqual(BOARD_RADIUS);
    }
  });

  it('every hex has 6 distinct corners', () => {
    for (const corners of geo.hexCorners) {
      expect(corners).toHaveLength(6);
      expect(new Set(corners).size).toBe(6);
    }
  });

  it('vertex-hex and edge-hex incidences total 19*6', () => {
    let vertexIncidences = 0;
    for (const list of geo.vertexHexes.values()) {
      expect(list.length).toBeGreaterThanOrEqual(1);
      expect(list.length).toBeLessThanOrEqual(3);
      vertexIncidences += list.length;
    }
    let edgeIncidences = 0;
    for (const list of geo.edgeHexes.values()) {
      expect(list.length).toBeGreaterThanOrEqual(1);
      expect(list.length).toBeLessThanOrEqual(2);
      edgeIncidences += list.length;
    }
    expect(vertexIncidences).toBe(19 * 6);
    expect(edgeIncidences).toBe(19 * 6);
  });

  it('every edge has exactly 2 vertices that reference it back', () => {
    for (const [ek, [a, b]] of geo.edgeVertices) {
      expect(a).not.toBe(b);
      expect(geo.vertexEdges.get(a)).toContain(ek);
      expect(geo.vertexEdges.get(b)).toContain(ek);
    }
  });

  it('vertices have 3 incident edges, except board corners which have 2', () => {
    for (const [vk, hexList] of geo.vertexHexes) {
      const edges = geo.vertexEdges.get(vk)!;
      if (hexList.length === 1) {
        expect(edges).toHaveLength(2); // board corner
      } else {
        expect(edges).toHaveLength(3);
      }
    }
  });

  it('has 30 coastal edges forming the perimeter and matching coastal vertices', () => {
    expect(geo.coastalEdges).toHaveLength(30);
    for (const ek of geo.coastalEdges) {
      expect(geo.edgeHexes.get(ek)).toHaveLength(1);
    }
    // The perimeter is a cycle: 30 edges <-> 30 coastal vertices
    expect(geo.coastalVertices.size).toBe(30);
  });
});

describe('catan board generation', () => {
  it('produces the official terrain mix', () => {
    const { hexes } = generateBoard(1);
    const counts: Record<string, number> = {};
    for (const h of hexes) {
      counts[h.terrain] = (counts[h.terrain] ?? 0) + 1;
    }
    expect(counts).toEqual({ ...TERRAIN_COUNTS });
  });

  it('places 18 tokens with the official chip multiset; desert stays bare', () => {
    const { hexes } = generateBoard(2);
    const tokens = hexes.filter((h) => h.token !== null).map((h) => h.token!);
    expect(tokens).toHaveLength(18);
    expect([...tokens].sort((a, b) => a - b)).toEqual([...NUMBER_TOKENS].sort((a, b) => a - b));
    expect(tokens).not.toContain(7);
    for (const h of hexes) {
      if (h.terrain === 'desert') expect(h.token).toBeNull();
      else expect(h.token).not.toBeNull();
    }
  });

  it('robber starts on the desert hex', () => {
    const { hexes, robberHex } = generateBoard(3);
    expect(hexes[robberHex].terrain).toBe('desert');
  });

  it('is deterministic for the same seed', () => {
    const a = generateBoard(42);
    const b = generateBoard(42);
    expect(a).toEqual(b);
  });

  it('varies between seeds', () => {
    const a = generateBoard(1);
    const b = generateBoard(2);
    expect(JSON.stringify(a.hexes)).not.toBe(JSON.stringify(b.hexes));
  });

  it('generates 9 ports: 4 generic and one 2:1 per resource', () => {
    const { ports } = generateBoard(7);
    expect(ports).toHaveLength(PORT_COUNT);
    const generic = ports.filter((p) => p.kind === 'generic');
    const special = ports.filter((p) => p.kind === 'resource');
    expect(generic).toHaveLength(4);
    expect(special).toHaveLength(5);
    const resources = special.map((p) => p.resource).sort();
    expect(resources).toEqual(['brick', 'grain', 'lumber', 'ore', 'wool']);
    for (const p of generic) expect(p.resource).toBeNull();
  });

  it('ports sit on distinct coastal edges with disjoint coastal vertices', () => {
    const geo = getBoardGeometry();
    const { ports } = generateBoard(11);
    const usedEdges = new Set<string>();
    const usedVertices = new Set<string>();
    for (const p of ports) {
      expect(geo.edgeHexes.get(p.edge)).toHaveLength(1); // coastal
      expect(usedEdges.has(p.edge)).toBe(false);
      usedEdges.add(p.edge);
      for (const v of p.vertices) {
        expect(geo.coastalVertices.has(v)).toBe(true);
        expect(usedVertices.has(v)).toBe(false);
        usedVertices.add(v);
      }
      expect(p.vertices[0]).not.toBe(p.vertices[1]);
    }
  });

  it('keeps hex coordinates stable across seeds', () => {
    const a = generateBoard(5);
    const b = generateBoard(6);
    expect(a.hexes.map((h) => `${h.q},${h.r}`)).toEqual(b.hexes.map((h) => `${h.q},${h.r}`));
  });

  it('threads the rng state deterministically', () => {
    const a = generateBoard(99);
    const b = generateBoard(99);
    expect(a.rng).toBe(b.rng);
    expect(a.rng).toBeTypeOf('number');
  });
});
