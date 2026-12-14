import {
  boxFitScale,
  createMemoryStore,
  frameOn,
  MAX_SCALE,
  projectCss,
  repeatTotal,
  resolveWorldRect,
  viewBounds,
  type ViewBounds,
} from '@apeiron/core';
import { describe, expect, it } from 'vitest';
import { hierarchyNodes, smartphoneLayoutReport, smartphoneObjects } from './smartphone';

const view = { width: 1280, height: 800 };

const carbonPath = [
  'phone',
  'battery',
  'cell',
  'electrode-stack',
  'electrode-repeat',
  'anode',
  'graphite-coating',
  'graphite-particle',
  'graphite-particle-scale-window-1',
  'graphite-particle-scale-window-2',
  'graphite-particle-scale-window-3',
  'graphite-crystal',
  'graphite-carbon-atom',
] as const;

const lithiumPath = [
  'phone',
  'battery',
  'cell',
  'electrode-stack',
  'electrode-repeat',
  'cathode',
  'lco-particle',
  'lco-particle-scale-window-1',
  'lco-particle-scale-window-2',
  'lco-particle-scale-window-3',
  'lco-lattice',
  'lithium-ions',
] as const;

const siliconPath = [
  'phone',
  'logic-board',
  'system-on-chip',
  'soc-die',
  'logic-tile',
  'cpu-gpu-cores-scale-window-1',
  'cpu-gpu-cores-scale-window-2',
  'cpu-gpu-cores-scale-window-3',
  'standard-cell',
  'transistor',
  'gate-stack',
  'silicon-lattice',
  'silicon-atom',
] as const;

const hafniaPath = [
  'phone',
  'logic-board',
  'system-on-chip',
  'soc-die',
  'logic-tile',
  'cpu-gpu-cores-scale-window-1',
  'cpu-gpu-cores-scale-window-2',
  'cpu-gpu-cores-scale-window-3',
  'standard-cell',
  'transistor',
  'gate-stack',
  'gate-dielectric',
  'hafnia-network',
  'hafnium-site',
] as const;

describe('smartphone deep zoom', () => {
  it('keeps the researched device totals', () => {
    expect(repeatTotal(smartphoneObjects, 'dram-cell')).toBe(2 ** 35);
    expect(repeatTotal(smartphoneObjects, 'nand-cell')).toBe(365_009_305_600);
    expect(repeatTotal(smartphoneObjects, 'sram-bitcell')).toBe(397_880_000);
    expect(repeatTotal(smartphoneObjects, 'display-pixel')).toBe(2_965_950);
    expect(repeatTotal(smartphoneObjects, 'transistor')).toBe(11_520_000_000);
  });

  const opening = frameOn(smartphoneObjects, 'phone', view.width, view.height);

  it('places every hierarchy node and keeps the hand-authored parts', () => {
    expect(hierarchyNodes).toHaveLength(205);
    expect(smartphoneLayoutReport.unplaced).toEqual([]);
    const ids = new Set(smartphoneObjects.map((object) => object.id));
    for (const node of hierarchyNodes) {
      expect(ids.has(node.id), node.id).toBe(true);
      if (node.id === 'phone') continue;
      expect(ids.has(`${node.id}-label`), node.id).toBe(true);
      expect(ids.has(`${node.id}-link`), node.id).toBe(true);
    }
    const transistor = smartphoneObjects.find((object) => object.id === 'transistor-label');
    expect(transistor?.payload).toMatchObject({ type: 'text', text: 'Transistor ×~11.52 billion' });
    expect(labelText('dram-cell')).toBe('DRAM cell ×~34.36 billion');
    expect(labelText('nand-cell')).toBe('NAND memory cell ×~365.01 billion');
    expect(labelText('sram-bitcell')).toBe('SRAM bitcell ×~397.88 million');
    expect(labelText('display-pixel')).toBe('Display pixel ×~2.97 million');
    expect(labelText('sensor-pixel')).toBe('Sensor pixel ×~48 million');
    // Logic transistors plus six per SRAM bit cell. The die target is 15 billion.
    expect(96 * 100 * 100 * 100 * 30 * 4 + 6 * 100 * 100 * 812 * 49).toBe(13907280000);
    const device = smartphoneObjects.find((object) => object.id === 'transistor');
    expect(device?.repeat?.count).toBe(4);
    expect(device?.repeat?.pattern).toMatchObject({ kind: 'rows' });
    const tile = smartphoneObjects.find((object) => object.id === 'display-array-tile');
    expect(tile?.payload).toMatchObject({ type: 'shape', kind: 'view' });
    expect(tile?.repeat?.opacity).toBe(0.25);
    const carbon = smartphoneObjects.find((object) => object.id === 'graphite-carbon-atom');
    expect(carbon?.repeat?.pattern).toMatchObject({ kind: 'lattice', lattice: 'honeycomb' });
    const carbonNode = hierarchyNodes.find((node) => node.id === 'graphite-carbon-atom');
    expect(carbonNode?.sizeMm).toBeLessThan(0.142e-6);
    const silicon = smartphoneObjects.find((object) => object.id === 'silicon-atom');
    expect(silicon?.repeat?.pattern).toMatchObject({ kind: 'lattice', lattice: 'diamond' });
    expect(smartphoneObjects.find((object) => object.id === 'dopant-site')?.repeat?.occupancy).toBe(0.02);
    expect(smartphoneObjects.find((object) => object.id === 'lithium-ions')?.repeat?.occupancy).toBe(0.5);
    expect(smartphoneObjects.find((object) => object.id === 'anode-lithium-ion')?.repeat?.occupancy).toBe(0.33);
    expect(smartphoneObjects.find((object) => object.id === 'glass-potassium')?.repeat?.occupancy).toBe(0.25);
    expect(smartphoneObjects.find((object) => object.id === 'glass-sodium')?.repeat?.occupancy).toBe(0.15);
    const pixel = smartphoneObjects.find((object) => object.id === 'display-pixel');
    expect(pixel?.repeat).toMatchObject({ count: 9, pattern: { kind: 'grid', cols: 3, rows: 3 } });
    const sensor = smartphoneObjects.find((object) => object.id === 'sensor-pixel');
    expect(sensor?.repeat).toMatchObject({ count: 100, pattern: { kind: 'grid', cols: 10, rows: 10 } });
    const dram = smartphoneObjects.find((object) => object.id === 'dram-cell');
    expect(dram?.repeat).toMatchObject({ count: 64, pattern: { kind: 'grid', cols: 8, rows: 8 } });
    expect(hierarchyNodes.some((node) => node.id === 'lco-lithium-site')).toBe(false);
    const art = [
      'display',
      'pouch',
      'electrode-stack',
      'anode',
      'graphite-particle',
      'graphite-carbon-sheet',
      'graphite-carbon-atom',
      'back-glass',
    ];
    for (const id of art) {
      const object = smartphoneObjects.find((entry) => entry.id === id);
      expect(object?.payload).toMatchObject({ type: 'image', frame: false });
      const node = hierarchyNodes.find((entry) => entry.id === id);
      expect(node?.status).toBe('built');
    }
    const planned = hierarchyNodes.filter((node) => node.status === 'planned');
    expect(planned.length).toBeGreaterThan(0);
    for (const node of planned) {
      const object = smartphoneObjects.find((entry) => entry.id === node.id);
      expect(object?.payload.type, node.id).toBe('shape');
    }
  });

  it('walks the phone down to a carbon atom and to silicon and hafnia', () => {
    expect(opening).not.toBeNull();
    for (const id of [...carbonPath, ...lithiumPath, ...siliconPath, ...hafniaPath]) {
      expectVisibleAtFit(id, opening?.scale ?? 1);
    }
    const phone = resolveWorldRect(smartphoneObjects, 'phone');
    const atom = resolveWorldRect(smartphoneObjects, 'graphite-carbon-atom');
    if (!phone || !atom || !opening) throw new Error('expected the phone and the carbon atom');
    const atomFit = fitOf(atom);
    expect(atomFit / opening.scale).toBeGreaterThan(1e8);
    expect(atomFit).toBeLessThanOrEqual(MAX_SCALE);
    // The atom is on the order of 0.15 nm against a ~150 mm phone.
    expect(phone.height / atom.height).toBeGreaterThan(1e8);
  });

  it('gives every node one diagonal label, about 18px at its level', () => {
    for (const node of hierarchyNodes) {
      if (node.id === 'phone') continue;
      const label = smartphoneObjects.find((object) => object.id === `${node.id}-label`);
      const link = smartphoneObjects.find((object) => object.id === `${node.id}-link`);
      expect(label?.payload.type, node.id).toBe('text');
      expect(link?.payload, node.id).toEqual({ type: 'link', from: `${node.id}-label`, to: node.id });
      if (!label || label.payload.type !== 'text') continue;
      const from = resolveWorldRect(smartphoneObjects, label.id);
      const to = resolveWorldRect(smartphoneObjects, node.id);
      if (!from || !to) throw new Error(`expected boxes for ${node.id}`);
      expect(axisClearance(from, to), node.id).toBeGreaterThanOrEqual(20);
      if (label.parentId === 'internals' || label.parentId === 'battery-internals') continue;
      const anchorId = label.fade?.fadeInOf;
      const anchor = anchorId ? resolveWorldRect(smartphoneObjects, anchorId) : null;
      if (!anchor) throw new Error(`expected an anchor for ${node.id}`);
      const level = fitOf(anchor) * (label.fade?.fadeIn?.[1] ?? 1.6);
      // Generated labels set fontSize so this product is the on-screen face.
      // The renderer multiplies fontSize by the camera scale and does not
      // apply the parent scale again.
      const screenFont = label.payload.style.fontSize * level;
      expect(screenFont, node.id).toBeGreaterThan(15.99);
      expect(screenFont, node.id).toBeLessThan(20.01);
    }
  });
});

function labelText(id: string): string | undefined {
  const label = smartphoneObjects.find((object) => object.id === `${id}-label`);
  return label?.payload.type === 'text' ? label.payload.text : undefined;
}

function axisClearance(from: { x: number; y: number }, to: { x: number; y: number }): number {
  const degrees = Math.abs(Math.atan2(to.y - from.y, to.x - from.x) * (180 / Math.PI));
  return Math.min(Math.min(degrees, 180 - degrees), Math.abs(degrees - 90));
}

function expectVisibleAtFit(id: string, fitScale: number) {
  const rect = resolveWorldRect(smartphoneObjects, id);
  expect(rect, id).not.toBeNull();
  if (!rect) return;
  const scale = fitOf(rect);
  const camera = { x: rect.x, y: rect.y, scale };
  const shown = storeQuery(camera, fitScale);
  expect(shown.some((entry) => entry === id), `${id} is not visible at its fit`).toBe(true);
  const css = projectCss(smartphoneObjects, id, camera, view.width, view.height);
  expect(css, id).not.toBeNull();
  if (!css) return;
  const cx = css.left + css.width / 2;
  const cy = css.top + css.height / 2;
  expect(Math.abs(cx - view.width / 2), `${id} x`).toBeLessThan(2);
  expect(Math.abs(cy - view.height / 2), `${id} y`).toBeLessThan(2);
  expect(css.left, `${id} left`).toBeLessThan(view.width);
  expect(css.left + css.width, `${id} right`).toBeGreaterThan(0);
  expect(css.top, `${id} top`).toBeLessThan(view.height);
  expect(css.top + css.height, `${id} bottom`).toBeGreaterThan(0);
  expect(Math.min(css.width, css.height), `${id} size`).toBeGreaterThan(32);
}

function fitOf(rect: { x: number; y: number; width: number; height: number }): number {
  const bounds: ViewBounds = {
    left: rect.x - rect.width / 2,
    right: rect.x + rect.width / 2,
    top: rect.y - rect.height / 2,
    bottom: rect.y + rect.height / 2,
  };
  return boxFitScale(bounds, view.width, view.height);
}

function storeQuery(camera: { x: number; y: number; scale: number }, fitScale: number): string[] {
  return createMemoryStore(smartphoneObjects)
    .query({
      bounds: viewBounds(camera, view.width, view.height),
      scale: camera.scale,
      fitScale,
      viewWidth: view.width,
      viewHeight: view.height,
    })
    .map((entry) => entry.object.id);
}
