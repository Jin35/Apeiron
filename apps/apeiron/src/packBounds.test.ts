import { validateBounds, type BoundsViolation, type ContentPack } from '@apeiron/core';
import { describe, expect, it } from 'vitest';

const loaders = import.meta.glob('../../../packages/pack-*/src/index.ts');

function isPack(value: unknown): value is ContentPack {
  if (typeof value !== 'object' || value === null) return false;
  if (!('objects' in value) || !('theme' in value)) return false;
  return Array.isArray(value.objects) && typeof value.theme === 'object' && value.theme !== null;
}

describe('pack bounds', () => {
  it('keeps every child inside its parent', async () => {
    const paths = Object.keys(loaders).sort();
    expect(paths.length).toBeGreaterThan(0);
    const violations: { pack: string; violation: BoundsViolation }[] = [];
    let packs = 0;
    for (const path of paths) {
      const load = loaders[path];
      if (!load) continue;
      const mod = (await load()) as Record<string, unknown>;
      for (const [name, value] of Object.entries(mod)) {
        if (!isPack(value)) continue;
        packs += 1;
        for (const violation of validateBounds(value.objects)) {
          violations.push({ pack: `${path} ${name}`, violation });
        }
      }
    }
    expect(packs).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });
});
