import { describe, expect, it, vi } from 'vitest';
import { enforceBounds, validateBounds } from './bounds';
import { bootFromLocation } from './boot';
import type { CanvasObject, NodeRepeat } from './model';
import { fallbackTheme } from './theme';

const band = { minScale: 0, maxScale: 1 };

function node(
  id: string,
  width: number,
  height: number,
  extras?: Partial<CanvasObject>,
): CanvasObject {
  return {
    id,
    x: 0,
    y: 0,
    visibility: band,
    payload: { type: 'shape', kind: 'part', width, height },
    ...extras,
  };
}

function scatter(region: { x: number; y: number; width: number; height: number }): NodeRepeat {
  return {
    count: 8,
    pattern: { kind: 'scatter', seed: 1, density: 0.2 },
    region,
  };
}

describe('validateBounds', () => {
  const plate = node('plate', 10, 10);

  it('reports a child larger than its parent', () => {
    const mark = node('mark', 12, 4, { parentId: 'plate' });
    expect(validateBounds([plate, mark])).toEqual([
      { id: 'mark', parentId: 'plate', overflow: { left: 1, right: 1, top: 0, bottom: 0 } },
    ]);
  });

  it('reports a child that sits past the parent edge', () => {
    const mark = node('mark', 4, 4, { parentId: 'plate', x: 6 });
    expect(validateBounds([plate, mark])).toEqual([
      { id: 'mark', parentId: 'plate', overflow: { left: 0, right: 3, top: 0, bottom: 0 } },
    ]);
  });

  it('reports a scatter region whose copies leave the parent', () => {
    const speck = node('speck', 2, 2, {
      parentId: 'plate',
      repeat: scatter({ x: 0, y: 0, width: 20, height: 8 }),
    });
    expect(validateBounds([plate, speck])).toEqual([
      { id: 'speck', parentId: 'plate', overflow: { left: 6, right: 6, top: 0, bottom: 0 } },
    ]);
  });

  it('accepts a tree whose children and repeats stay inside', () => {
    const mark = node('mark', 4, 3, { parentId: 'plate', x: 1, y: -1 });
    const speck = node('speck', 1, 1, {
      parentId: 'plate',
      x: 0,
      y: 1,
      repeat: scatter({ x: 0, y: 1, width: 4, height: 3 }),
    });
    const cells = node('cells', 1, 1, {
      parentId: 'plate',
      x: -3,
      y: -3,
      repeat: {
        count: 4,
        pattern: { kind: 'grid', cols: 2, rows: 2, pitchX: 2, pitchY: 2 },
      },
    });
    const wrap: CanvasObject = {
      id: 'wrap',
      x: 0,
      y: 0,
      visibility: band,
      payload: { type: 'group' },
    };
    const loose = node('loose', 100, 100, { parentId: 'wrap' });
    expect(validateBounds([plate, mark, speck, cells, wrap, loose])).toEqual([]);
  });

  it('ignores a hair of float error and still flags a real overlap', () => {
    const hair = node('hair', 10 + 1e-8, 10, { parentId: 'plate' });
    const over = node('over', 10 + 1e-3, 10, { parentId: 'plate' });
    expect(validateBounds([plate, hair])).toEqual([]);
    const violations = validateBounds([plate, over]);
    expect(violations).toHaveLength(1);
    const hit = violations[0];
    if (!hit || !('overflow' in hit)) throw new Error('expected an overflow');
    expect(hit.id).toBe('over');
    expect(hit.overflow.left).toBeCloseTo(5e-4);
    expect(hit.overflow.right).toBeCloseTo(5e-4);
  });

  it('reports repeat copies that overlap and allows copies that meet at the pitch', () => {
    const wide = node('plate', 40, 40);
    const crowded = node('cells', 2, 2, {
      parentId: 'plate',
      repeat: {
        count: 4,
        pattern: { kind: 'grid', cols: 2, rows: 2, pitchX: 1, pitchY: 3 },
      },
    });
    expect(validateBounds([wide, crowded])).toEqual([{ id: 'cells', overlap: { x: 1, y: 0 } }]);

    const row = node('stack', 1, 2, {
      parentId: 'plate',
      repeat: { count: 3, pattern: { kind: 'rows', pitch: 1 } },
    });
    expect(validateBounds([wide, row])).toEqual([{ id: 'stack', overlap: { x: 0, y: 1 } }]);

    const lattice = node('sites', 2, 2, {
      parentId: 'plate',
      repeat: {
        count: 2,
        pattern: { kind: 'lattice', lattice: 'square', a: 1, cols: 2, rows: 1 },
      },
    });
    expect(validateBounds([wide, lattice])).toEqual([{ id: 'sites', overlap: { x: 1, y: 1 } }]);

    const touching = node('tiles', 2, 2, {
      parentId: 'plate',
      x: -1,
      y: -1,
      repeat: {
        count: 2,
        pattern: { kind: 'grid', cols: 2, rows: 1, pitchX: 2, pitchY: 2 },
      },
    });
    const hair = node('hair-pitch', 2, 2, {
      parentId: 'plate',
      x: -1,
      repeat: {
        count: 2,
        pattern: { kind: 'grid', cols: 2, rows: 1, pitchX: 2 - 1e-8, pitchY: 2 },
      },
    });
    expect(validateBounds([wide, touching, hair])).toEqual([]);
  });

  it('measures the parent in the space its children are authored in', () => {
    const scaled = node('plate', 10, 10, { scale: 2 });
    const inside = node('mark', 2, 2, { parentId: 'plate', x: 4 });
    const outside = node('speck', 2, 2, { parentId: 'plate', x: 6 });
    expect(validateBounds([scaled, inside])).toEqual([]);
    expect(validateBounds([scaled, outside])).toEqual([
      { id: 'speck', parentId: 'plate', overflow: { left: 0, right: 2, top: 0, bottom: 0 } },
    ]);
  });
});

describe('enforceBounds', () => {
  const tree = [node('plate', 10, 10), node('mark', 4, 4, { parentId: 'plate', x: 8 })];

  it('throws while developing and testing', () => {
    expect(() => enforceBounds(tree)).toThrow(/mark overflows plate by right 5/);
    expect(() => enforceBounds(tree, false)).toThrow(/mark overflows plate/);
  });

  it('warns once in production and does not throw', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(() => enforceBounds(tree, true)).not.toThrow();
      expect(warn).toHaveBeenCalledTimes(1);
      enforceBounds(tree, true);
      expect(warn).toHaveBeenCalledTimes(1);
      const text = warn.mock.calls.map((call) => call.join(' ')).join('\n');
      expect(text).toContain('mark overflows plate');
    } finally {
      warn.mockRestore();
    }
  });

  it('rejects an overflowing pack when the page boots', () => {
    const pack = { theme: fallbackTheme, objects: tree };
    expect(() =>
      bootFromLocation('', 800, 600, {
        resolvePack: () => ({ id: 'fixture', pack }),
      }),
    ).toThrow(/mark overflows plate/);
  });
});
