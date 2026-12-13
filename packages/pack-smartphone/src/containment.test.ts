import { copyLocalPosition, createPlacement, resolveWorldRect, visibilityAlpha } from '@apeiron/core';
import { describe, expect, it } from 'vitest';
import { smartphoneObjects } from './smartphone';

type Rect = { x: number; y: number; width: number; height: number };

const LOG_FADE = Math.log(1.35);

describe('smartphone containment', () => {
  const byId = new Map(smartphoneObjects.map((object) => [object.id, object]));
  const place = createPlacement(smartphoneObjects);

  it('keeps every child rect inside its parent, including repeat copies', () => {
    const outside: string[] = [];
    for (const object of smartphoneObjects) {
      if (!object.parentId) continue;
      if (object.payload.type === 'group' || object.payload.type === 'link') continue;
      const parent = resolveWorldRect(smartphoneObjects, object.parentId);
      const child = resolveWorldRect(smartphoneObjects, object.id);
      if (!parent || !child) continue;
      if (!covers(parent, child)) outside.push(object.id);
    }
    expect(outside).toEqual([]);
    const antenna = byId.get('antenna-bands');
    const antennaRect = mustRect('antenna-bands');
    const midframe = mustRect('midframe');
    const parentObject = byId.get('midframe');
    const origin = parentObject ? place(parentObject) : null;
    if (!antenna?.repeat || !origin) throw new Error('expected the antenna repeat');
    for (let index = 0; index < antenna.repeat.count; index += 1) {
      const local = copyLocalPosition(antenna.repeat, antenna.x, antenna.y, index);
      if (!local) throw new Error(`antenna copy ${index} has no position`);
      const copy = {
        x: origin.x + local.x * origin.scale,
        y: origin.y + local.y * origin.scale,
        width: antennaRect.width,
        height: antennaRect.height,
      };
      expect(covers(midframe, copy), `antenna copy ${index}`).toBe(true);
      expect(overlaps(mustRect('camera-module'), copy), `antenna copy ${index} on the camera`).toBe(false);
    }
  });

  it('draws the antenna bands on the midframe edge, not over the camera', () => {
    const camera = mustRect('camera-module');
    const battery = mustRect('battery');
    const midframe = mustRect('midframe');
    const antenna = mustRect('antenna-bands');
    expect(covers(midframe, antenna)).toBe(true);
    expect(overlaps(camera, antenna)).toBe(false);
    expect(overlaps(battery, antenna)).toBe(false);
    const node = byId.get('antenna-bands');
    expect(node?.repeat?.pattern.kind).toBe('rows');
    expect(node?.repeat?.count).toBe(6);
  });

  it('uses each picture once', () => {
    const srcs = new Map<string, string[]>();
    for (const object of smartphoneObjects) {
      if (object.payload.type !== 'image') continue;
      const list = srcs.get(object.payload.src) ?? [];
      list.push(object.id);
      srcs.set(object.payload.src, list);
    }
    const shared = [...srcs.entries()].filter(([, ids]) => ids.length > 1);
    expect(shared).toEqual([]);
    const camera = mustRect('camera-module');
    const insideCamera = smartphoneObjects.filter((object) => {
      if (object.payload.type !== 'image' || object.id === 'camera-module') return false;
      const rect = resolveWorldRect(smartphoneObjects, object.id);
      return rect ? covers(camera, rect) && rect.width < camera.width && rect.height < camera.height : false;
    });
    expect(insideCamera.map((object) => object.id)).toEqual([]);
  });

  it('fades every visibility band instead of cutting it off', () => {
    for (const object of smartphoneObjects) {
      if (object.payload.type === 'group' || object.payload.type === 'link') continue;
      const { minScale, maxScale } = object.visibility;
      const span = Math.log(maxScale) - Math.log(minScale);
      expect(span, object.id).toBeGreaterThanOrEqual(LOG_FADE * 2 - 1e-9);
      assertEdgeFades(object.id, object.visibility);
    }
  });
});

function assertEdgeFades(id: string, range: { minScale: number; maxScale: number }): void {
  for (const edge of [range.minScale, range.maxScale] as const) {
    const inward = edge === range.minScale ? edge * 1.35 : edge / 1.35;
    let previous = visibilityAlpha(range, inward);
    const steps = 12;
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps;
      const scale = inward * (edge / inward) ** t;
      const value = visibilityAlpha(range, scale);
      expect(Math.abs(value - previous), `${id} at ${scale}`).toBeLessThan(0.25);
      previous = value;
    }
    expect(visibilityAlpha(range, edge)).toBe(0);
  }
}

function mustRect(id: string): Rect {
  const rect = resolveWorldRect(smartphoneObjects, id);
  if (!rect) throw new Error(`expected a box for ${id}`);
  return rect;
}

function covers(parent: Rect, child: Rect): boolean {
  const slack = Math.max(parent.width, parent.height) * 1e-6 + 1e-9;
  const left = child.x - child.width / 2;
  const right = child.x + child.width / 2;
  const top = child.y - child.height / 2;
  const bottom = child.y + child.height / 2;
  return (
    left >= parent.x - parent.width / 2 - slack &&
    right <= parent.x + parent.width / 2 + slack &&
    top >= parent.y - parent.height / 2 - slack &&
    bottom <= parent.y + parent.height / 2 + slack
  );
}

function overlaps(a: Rect, b: Rect): boolean {
  return (
    Math.abs(a.x - b.x) < (a.width + b.width) / 2 && Math.abs(a.y - b.y) < (a.height + b.height) / 2
  );
}
