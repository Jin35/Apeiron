import {
  boxFitScale,
  buildLevelPlan,
  createMemoryStore,
  deriveCameraLimits,
  displayOpacity,
  resolveWorldRect,
  visibilityAlpha,
} from '@apeiron/core';
import { describe, expect, it } from 'vitest';
import { smartphoneObjects } from './smartphone';

const view = { width: 1280, height: 800 };
const openingScale = deriveCameraLimits(
  createMemoryStore(smartphoneObjects).contentBoxes(),
  view.width,
  view.height,
).fitScale;

const rects = new Map(smartphoneObjects.map((object) => [object.id, resolveWorldRect(smartphoneObjects, object.id)]));
const fits = new Map<string, number>();

/**
 * The recorded zoom toward the camera. Paint alpha is the visibility band
 * times the zoom fade times the level plan. Steps of about 2% must not jump
 * an object from shown to hidden.
 */
describe('camera zoom path', () => {
  it('fades the camera and the antenna band without a one-frame pop', () => {
    const camera = rects.get('camera-module');
    const antenna = rects.get('antenna-bands');
    if (!camera || !antenna) throw new Error('expected the camera and the antenna band');
    const focus = { x: camera.x, y: camera.y };
    const cameraFit = fitOf('camera-module');
    const watched = [
      'camera-module',
      'camera-module-label',
      'antenna-bands',
      'antenna-bands-label',
      'lens-stack',
      'ois',
      'image-sensor',
      'midframe',
      'logic-board',
    ];
    const previous = new Map<string, number>();
    const start = openingScale * 0.85;
    const end = cameraFit * 2.2;
    for (let step = 0; step <= 80; step += 1) {
      const scale = start * (end / start) ** (step / 80);
      const frame = paintAll(scale, focus);
      for (const id of watched) {
        const value = frame(id);
        const before = previous.get(id);
        if (before !== undefined) {
          expect(Math.abs(value - before), `${id} ×${scale.toFixed(2)}`).toBeLessThan(0.25);
        }
        previous.set(id, value);
      }
    }
    const atFit = paintAll(cameraFit, focus);
    const atEnd = paintAll(cameraFit * 1.6, focus);
    const beforeFit = paintAll(cameraFit * 0.98, focus);
    expect(atFit('camera-module')).toBeGreaterThan(0.9);
    expect(atEnd('camera-module')).toBeLessThan(0.05);
    expect(atEnd('image-sensor')).toBeGreaterThan(0.9);
    expect(atEnd('antenna-bands')).toBeLessThan(0.05);
    expect(beforeFit('antenna-bands')).toBeGreaterThan(0.9);
  });
});

function fitOf(id: string): number {
  const known = fits.get(id);
  if (known !== undefined) return known;
  const rect = rects.get(id);
  if (!rect) throw new Error(`expected a box for ${id}`);
  const fitted = boxFitScale(
    {
      left: rect.x - rect.width / 2,
      right: rect.x + rect.width / 2,
      top: rect.y - rect.height / 2,
      bottom: rect.y + rect.height / 2,
    },
    view.width,
    view.height,
  );
  fits.set(id, fitted);
  return fitted;
}

function paintAll(scale: number, focus: { x: number; y: number }): (id: string) => number {
  const plan = buildLevelPlan(
    smartphoneObjects,
    (objectId) => {
      const rect = rects.get(objectId);
      if (!rect) return undefined;
      return {
        left: rect.x - rect.width / 2,
        right: rect.x + rect.width / 2,
        top: rect.y - rect.height / 2,
        bottom: rect.y + rect.height / 2,
      };
    },
    scale,
    focus,
    view,
  );
  return (id: string) => {
    const object = smartphoneObjects.find((entry) => entry.id === id);
    if (!object) throw new Error(`missing ${id}`);
    const zoom = displayOpacity(visibilityAlpha(object.visibility, scale), object.fade, scale, openingScale, fitOf);
    return zoom * plan.opacity(id);
  };
}
