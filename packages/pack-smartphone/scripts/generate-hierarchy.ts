/**
 * Read smartphone-hierarchy.md and data/overrides.json, pack the tree, and
 * write data/smartphone.json. Run from the repo root: `npm run generate`.
 */
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  MAX_SCALE,
  formatRepeatCount,
  resolveWorldRect,
  latticeBasis,
  latticeNeighbourDistance,
  patternBounds,
  repeatTotal,
  validateBounds,
  type CanvasObject,
  type LatticeKind,
  type NodeRepeat,
  type RepeatPattern,
  type ZoomFade,
} from '@apeiron/core';
import type { HierarchyKind, HierarchyNode, HierarchyPattern, HierarchyRepeat, HierarchyStatus } from '../src/hierarchy';
import { objectsFromPresented } from '../src/load';
import type { PresentedFade, PresentedFile, PresentedGroup, PresentedLabel, PresentedNode } from '../src/presented';
import { REVEAL } from '../src/reveal';
import { layoutTree, type LayoutArt, type LayoutHost, type SpacePolicy } from '../src/treeLayout';

const UNIT_IN_MM: Record<string, number> = {
  mm: 1,
  µm: 1e-3,
  um: 1e-3,
  nm: 1e-6,
  pm: 1e-9,
};

type Sprite = {
  src: string;
  width: number;
  height: number;
  opaqueWidth?: number;
  opaqueHeight?: number;
};

type OverrideGroup = {
  id: string;
  parent: string;
  x: number;
  y: number;
  scale: number;
  packChildrenOf?: string;
  fullFrame?: boolean;
  labelFontSize?: number;
  fadeAgainstOpening?: boolean;
};

type AuthoredLabel = {
  text: string;
  x: number;
  y: number;
  scale?: number;
};

type AuthoredNode = {
  id: string;
  parent?: string;
  opaqueWidthMm: number;
  x: number;
  y: number;
  z?: number;
  fade: 'in' | 'out';
  fadeInOf?: string;
  label?: AuthoredLabel;
};

type Overrides = {
  band: { minScale: number; maxScale: number };
  phoneWidthMm: number;
  groups: OverrideGroup[];
  sprites: Record<string, Sprite>;
  authored: AuthoredNode[];
  labelOrder: string[];
};

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export function parseHierarchy(markdown: string): HierarchyNode[] {
  const chunks = markdown.split(/^### /m).slice(1);
  return chunks.map((chunk) => {
    const header = chunk.split('\n', 1)[0] ?? '';
    const headerMatch = /^(?<name>.+) \(`(?<id>[^`]+)`\)\s*$/.exec(header);
    if (!headerMatch?.groups) throw new Error(`bad heading: ${header}`);
    const id = headerMatch.groups.id;
    const name = headerMatch.groups.name.replace(/ \((view|process)\)$/, '');
    if (!id || !name) throw new Error(`bad heading: ${header}`);
    const field = (label: string) => {
      const match = new RegExp(`^- ${label}:\\s*(.+)$`, 'm').exec(chunk);
      if (!match?.[1]) throw new Error(`${id} is missing ${label}`);
      return match[1].trim();
    };
    const parentRaw = field('Parent');
    const parentMatch = /`([^`]+)`/.exec(parentRaw);
    const parentId = parentMatch?.[1] ?? null;
    const status = field('Status');
    if (status !== 'built' && status !== 'planned') throw new Error(`${id} status ${status}`);
    const kindRaw = field('Kind');
    const kind = kindRaw.split(/\s/)[0];
    if (kind !== 'part' && kind !== 'view' && kind !== 'process') throw new Error(`${id} kind ${kindRaw}`);
    const size = field('Characteristic size');
    const sizeMatch = /^([0-9]+(?:\.[0-9]+)?)\s+(mm|µm|um|nm|pm)\b/.exec(size);
    if (!sizeMatch?.[1] || !sizeMatch[2]) throw new Error(`${id} size ${size}`);
    const unit = UNIT_IN_MM[sizeMatch[2]];
    if (unit === undefined) throw new Error(`${id} size ${size}`);
    const sizeMm = roundedSize(Number(sizeMatch[1]) * unit);
    const countText = field('Count');
    const perParent = perParentCount(countText);
    const repeatLine = optionalField(chunk, 'Repeat');
    const pattern = repeatLine ? parseRepeat(repeatLine) : null;
    if (repeatLine && !pattern) throw new Error(`${id} has an unreadable Repeat line`);
    if (pattern && perParent === null) throw new Error(`${id} has Repeat but no per-parent count`);
    if (pattern && perParent !== null && !repeatMatchesCount(pattern, perParent)) {
      const shape =
        pattern.kind === 'grid'
          ? `${pattern.cols}×${pattern.rows}`
          : pattern.kind === 'lattice'
            ? `${pattern.cols}×${pattern.rows}×${pattern.basis ?? latticeBasis(pattern.lattice)}`
            : pattern.kind;
      throw new Error(`${id} ${pattern.kind} ${shape} is not count ${perParent}`);
    }
    const opacity = readUnit(chunk, id, 'Opacity');
    const occupancy = readUnit(chunk, id, 'Occupancy');
    const seed = readSeed(chunk, id);
    if ((opacity !== undefined || occupancy !== undefined || seed !== undefined) && !pattern) {
      throw new Error(`${id} sets opacity, occupancy, or seed without a Repeat`);
    }
    const repeat: HierarchyRepeat | null =
      pattern && perParent !== null
        ? {
            count: perParent,
            pattern,
            ...(opacity !== undefined ? { opacity } : {}),
            ...(occupancy !== undefined ? { occupancy } : {}),
            ...(seed !== undefined ? { seed } : {}),
          }
        : null;
    return {
      id,
      name,
      parentId,
      kind,
      status,
      sizeMm,
      countMark: countMark(countText),
      perParentCount: perParent,
      repeat,
    };
  });
}

/** A grid's cols×rows, or a lattice's cells×basis, must equal the per-parent count. */
function repeatMatchesCount(pattern: HierarchyPattern, count: number): boolean {
  if (pattern.kind === 'grid') return pattern.cols * pattern.rows === count;
  if (pattern.kind === 'lattice') {
    const basis = pattern.basis ?? latticeBasis(pattern.lattice);
    return pattern.cols * pattern.rows * basis === count;
  }
  return true;
}

function readUnit(chunk: string, id: string, label: string): number | undefined {
  const text = optionalField(chunk, label);
  if (text === null) return undefined;
  const match = /^([0-9]+(?:\.[0-9]+)?)/.exec(text);
  const value = match?.[1] ? Number(match[1]) : Number.NaN;
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${id} ${label} must be between 0 and 1`);
  }
  return value;
}

function readSeed(chunk: string, id: string): number | undefined {
  const text = optionalField(chunk, 'Seed');
  if (text === null) return undefined;
  const match = /^([0-9]+)/.exec(text);
  const value = match?.[1] ? Number(match[1]) : Number.NaN;
  if (!Number.isInteger(value) || value < 0) throw new Error(`${id} seed must be a non-negative integer`);
  return value;
}

/** Twelve significant figures, matching the sizes the layout has always packed. */
function roundedSize(value: number): number {
  if (Number.isInteger(value)) return value;
  return Number(value.toPrecision(12));
}

/**
 * Thousands separators are part of the number. `13,924` is 13924, not 13.
 * A comma counts only when it groups digits by threes, so `1,024` is not a lone 1.
 */
function normalizeCount(count: string): string {
  return count.replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
}

/**
 * Label suffix from a Count line.
 * `~15 billion …` stays `×~15 billion`. A plain integer (`4 per parent`) is `×4`.
 * A lone `1`, or the representative phrases, stay unmarked.
 */
export function countMark(count: string): string | null {
  const text = normalizeCount(count);
  if (/^(?:1\b|Not applicable|One representative|Typically one)/i.test(text)) return null;
  const leading = /^(~?)([0-9]+(?:\.[0-9]+)?)(?:\s+(billion|million|thousand))?\b/i.exec(text);
  if (!leading?.[2]) return null;
  const approx = leading[1] ?? '';
  const num = leading[2];
  const unit = leading[3]?.toLowerCase();
  if (unit) return `×${approx}${num} ${unit}`;
  if (approx) return `×${approx}${num}`;
  return `×${num}`;
}

/** Leading number on a Count line, in copies per parent. Magnitudes scale the number. */
export function perParentCount(count: string): number | null {
  const text = normalizeCount(count);
  if (/^(?:1\b|Not applicable|One representative|Typically one)/i.test(text)) return null;
  const leading = /^(~?)([0-9]+(?:\.[0-9]+)?)(?:\s+(billion|million|thousand))?\b/i.exec(text);
  if (!leading?.[2]) return null;
  const value = Number(leading[2]);
  if (!Number.isFinite(value)) return null;
  const unit = leading[3]?.toLowerCase();
  const scale = unit === 'billion' ? 1e9 : unit === 'million' ? 1e6 : unit === 'thousand' ? 1e3 : 1;
  return value * scale;
}

/**
 * `Repeat:` line. Pitches and lattice constants come back in millimetres.
 * `grid C×R pitch P`, `rows pitch P` with an optional stagger, `scatter` with a density,
 * or `lattice honeycomb|hex|diamond|square, a L, C×R` with an optional basis.
 */
export function parseRepeat(line: string): HierarchyPattern | null {
  const lattice = parseLattice(line);
  if (lattice) return lattice;
  const grid =
    /grid\s+([0-9]+(?:\.[0-9]+)?)\s*[×x]\s*([0-9]+(?:\.[0-9]+)?)\s*,?\s*pitch\s+([0-9]+(?:\.[0-9]+)?)\s*(mm|µm|um|nm|pm)(?:\s*[×x]\s*([0-9]+(?:\.[0-9]+)?)\s*(mm|µm|um|nm|pm))?/i.exec(
      line,
    );
  if (grid?.[1] && grid[2] && grid[3] && grid[4]) {
    const cols = Number(grid[1]);
    const rows = Number(grid[2]);
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) return null;
    const pitchX = Number(grid[3]) * (UNIT_IN_MM[grid[4]] ?? Number.NaN);
    const pitchY = grid[5] && grid[6] ? Number(grid[5]) * (UNIT_IN_MM[grid[6]] ?? Number.NaN) : pitchX;
    if (!(pitchX > 0) || !(pitchY > 0)) return null;
    return { kind: 'grid', cols, rows, pitchXMm: pitchX, pitchYMm: pitchY };
  }
  if (/^\s*rows\b/i.test(line)) {
    const pitch = /pitch\s+([0-9]+(?:\.[0-9]+)?)\s*(mm|µm|um|nm|pm)/i.exec(line);
    if (!pitch?.[1] || !pitch[2]) return null;
    const pitchMm = Number(pitch[1]) * (UNIT_IN_MM[pitch[2]] ?? Number.NaN);
    if (!(pitchMm > 0)) return null;
    if (/\bno stagger\b/i.test(line)) return { kind: 'rows', pitchMm };
    const stagger = /stagger\s+([0-9]+(?:\.[0-9]+)?)\s*(mm|µm|um|nm|pm)/i.exec(line);
    if (stagger?.[1] && stagger[2]) {
      const staggerMm = Number(stagger[1]) * (UNIT_IN_MM[stagger[2]] ?? Number.NaN);
      if (!(staggerMm >= 0)) return null;
      return { kind: 'rows', pitchMm, staggerMm };
    }
    if (/\bstagger\b/i.test(line)) return { kind: 'rows', pitchMm, staggerMm: pitchMm / 2 };
    return { kind: 'rows', pitchMm };
  }
  if (/^\s*scatter\b/i.test(line)) {
    const density = /density\s+([0-9]+(?:\.[0-9]+)?)(?:\s*\/\s*(mm|µm|um|nm|pm)(?:2|²))?/i.exec(line);
    if (!density?.[1]) return null;
    const unit = density[2] ? UNIT_IN_MM[density[2]] : 1;
    if (unit === undefined || !(unit > 0)) return null;
    const densityPerMm2 = Number(density[1]) / (unit * unit);
    if (!(densityPerMm2 > 0)) return null;
    const seedMatch = /seed\s+([0-9]+)/i.exec(line);
    const seed = seedMatch?.[1] ? Number(seedMatch[1]) : 1;
    return { kind: 'scatter', seed, densityPerMm2 };
  }
  return null;
}

function parseLattice(line: string): HierarchyPattern | null {
  const header = /^\s*lattice\s+(hex|honeycomb|diamond|square)\b/i.exec(line);
  const name = header?.[1]?.toLowerCase();
  if (name !== 'hex' && name !== 'honeycomb' && name !== 'diamond' && name !== 'square') return null;
  const constant = /\ba\s+([0-9]+(?:\.[0-9]+)?)\s*(mm|µm|um|nm|pm)/i.exec(line);
  if (!constant?.[1] || !constant[2]) return null;
  const unit = UNIT_IN_MM[constant[2]];
  const aMm = Number(constant[1]) * (unit ?? Number.NaN);
  if (!(aMm > 0)) return null;
  const cells = /([0-9]+)\s*[×x]\s*([0-9]+)/.exec(line);
  if (!cells?.[1] || !cells[2]) return null;
  const cols = Number(cells[1]);
  const rows = Number(cells[2]);
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) return null;
  const basisMatch = /basis\s+([0-9]+)/i.exec(line);
  const basis = basisMatch?.[1] ? Number(basisMatch[1]) : undefined;
  if (basis !== undefined && (!Number.isInteger(basis) || basis < 1)) return null;
  const lattice: LatticeKind = name;
  if (basis !== undefined && basis !== latticeBasis(lattice)) return null;
  return { kind: 'lattice', lattice, aMm, cols, rows, ...(basis !== undefined ? { basis } : {}) };
}

function optionalField(chunk: string, label: string): string | null {
  const match = new RegExp(`^- ${label}:\\s*(.+)$`, 'm').exec(chunk);
  return match?.[1]?.trim() ?? null;
}

export function presentedJson(): string {
  const nodes = readNodes();
  const overrides = readOverrides();
  const scene = place(nodes, overrides);
  const file = presentFile(scene, overrides, scene.nodes);
  const json = `${JSON.stringify(file, null, 2)}\n`;
  assertSame(scene.objects, objectsFromPresented(JSON.parse(json) as PresentedFile));
  return json;
}

function presentFile(
  scene: { objects: CanvasObject[]; report: ReturnType<typeof layoutTree> },
  overrides: Overrides,
  nodes: readonly HierarchyNode[],
): PresentedFile {
  if (scene.report.unplaced.length > 0) {
    throw new Error(`unplaced: ${scene.report.unplaced.map((entry) => entry.id).join(', ')}`);
  }
  const byId = new Map(scene.objects.map((object) => [object.id, object]));
  const groups = overrides.groups.map((group) => groupRecord(required(byId, group.id)));
  const presented = nodes.map((node) => nodeRecord(node, byId));
  return {
    groups,
    nodes: presented,
    order: scene.objects.map((object) => object.id),
    report: {
      shrunk: scene.report.shrunk.map((entry) => ({ id: entry.id, factor: entry.factor })),
      unplaced: scene.report.unplaced.map((entry) => ({ id: entry.id, reason: entry.reason })),
    },
  };
}

function readNodes(): HierarchyNode[] {
  const markdown = readFileSync(join(root, 'smartphone-hierarchy.md'), 'utf8');
  const nodes = parseHierarchy(markdown);
  const ids = new Set<string>();
  for (const node of nodes) {
    if (ids.has(node.id)) throw new Error(`duplicate id ${node.id}`);
    ids.add(node.id);
    if (node.parentId !== null && !ids.has(node.parentId)) {
      throw new Error(`${node.id} is listed before its parent ${node.parentId}`);
    }
    if (!(node.sizeMm > 0)) throw new Error(`${node.id} has no characteristic size`);
  }
  return nodes;
}

function readOverrides(): Overrides {
  return JSON.parse(readFileSync(join(root, 'data/overrides.json'), 'utf8')) as Overrides;
}

function place(
  nodes: readonly HierarchyNode[],
  overrides: Overrides,
): { objects: CanvasObject[]; report: ReturnType<typeof layoutTree>; nodes: HierarchyNode[] } {
  const built = authoredObjects(nodes, overrides);
  const hosts: LayoutHost[] = [];
  const policies: Record<string, SpacePolicy> = {};
  for (const group of overrides.groups) {
    if (group.packChildrenOf) {
      hosts.push({
        parentId: group.packChildrenOf,
        spaceId: group.id,
        ...(group.fadeAgainstOpening ? { fadeAgainstOpening: true } : {}),
      });
    }
    if (group.fullFrame || group.labelFontSize !== undefined) {
      policies[group.id] = {
        ...(group.fullFrame ? { fullFrame: true } : {}),
        ...(group.labelFontSize !== undefined ? { labelFontSize: group.labelFontSize } : {}),
      };
    }
  }
  const art: Record<string, LayoutArt> = {};
  for (const [id, sprite] of Object.entries(overrides.sprites)) {
    art[id] = { src: sprite.src, width: sprite.width, height: sprite.height };
  }
  const labeled = applyChainLabels(nodes);
  const laidOut = layoutTree(labeled, built, {
    reveal: REVEAL,
    hosts,
    policies,
    art,
    band: overrides.band,
  });
  const objects = [...built, ...laidOut.objects];
  stampRepeats(objects, labeled);
  // A scatter whose area is the whole device does not fit the parent it is
  // drawn in. Seat that repeat in a row on the parent's inner edge so every
  // copy, and the label, stays inside the parent.
  seatOverflowingScatters(objects);
  // Grids, rows, lattices, and the copies around a scatter region still have
  // to land inside the parent. Counts stay. Pitch is what moves, and the
  // copy scales down uniformly so neighbours do not overlap. Children follow
  // that scale.
  fitRepeatExtents(objects);
  // A node whose fit sits on the camera ceiling is invisible: the fade ends
  // exactly where the camera stops. The carbon disc is smaller than its bond,
  // and the die-wide transistor ladder now puts silicon and hafnia there too.
  extendCeiling(objects);
  return { objects, report: laidOut, nodes: labeled };
}

function extendCeiling(objects: CanvasObject[]): void {
  const cap = MAX_SCALE * 1.35;
  for (const object of objects) {
    if (object.visibility.maxScale < MAX_SCALE) continue;
    object.visibility = { ...object.visibility, maxScale: Math.max(object.visibility.maxScale, cap) };
  }
}

/**
 * The label shows the per-parent count. When repeated ancestors make the
 * device-wide product differ, the label shows that product instead.
 */
function applyChainLabels(nodes: readonly HierarchyNode[]): HierarchyNode[] {
  const standins: CanvasObject[] = nodes.map((node) => ({
    id: node.id,
    ...(node.parentId ? { parentId: node.parentId } : {}),
    x: 0,
    y: 0,
    visibility: { minScale: 0, maxScale: 1 },
    ...(node.repeat
      ? {
          repeat: {
            count: node.repeat.count,
            pattern: { kind: 'rows' as const, pitch: 1 },
            ...(node.repeat.occupancy !== undefined ? { occupancy: node.repeat.occupancy } : {}),
          },
        }
      : {}),
    payload: { type: 'group' },
  }));
  return nodes.map((node) => {
    if (!node.repeat) return node;
    const total = repeatTotal(standins, node.id);
    const shown = total !== null && total !== node.repeat.count ? total : node.repeat.count;
    return { ...node, countMark: formatRepeatCount(shown) };
  });
}

/** Parent-local pitches: the node's drawn size stands for its characteristic size. */
function stampRepeats(objects: CanvasObject[], nodes: readonly HierarchyNode[]): void {
  const byId = new Map(objects.map((object) => [object.id, object]));
  for (const node of nodes) {
    if (!node.repeat) continue;
    const object = byId.get(node.id);
    const payload = object?.payload;
    if (!object || !payload || payload.type === 'group' || payload.type === 'link') {
      throw new Error(`repeat ${node.id} is not a picture`);
    }
    if (!(node.sizeMm > 0)) throw new Error(`${node.id} has no size for its repeat pitch`);
    const xScale = payload.width / node.sizeMm;
    const yScale = payload.height / node.sizeMm;
    const pattern = localPattern(node.repeat.pattern, xScale, yScale);
    const repeat: NodeRepeat = { count: node.repeat.count, pattern, ...repeatStyle(node) };
    // Scatter has no pitch. The region is the square whose area is count ÷ density,
    // centred on the placed copy, so the drawn points match the per-parent count.
    if (pattern.kind === 'scatter' && node.repeat.pattern.kind === 'scatter') {
      const areaMm2 = node.repeat.count / node.repeat.pattern.densityPerMm2;
      const sideMm = Math.sqrt(areaMm2);
      if (sideMm > 0 && Number.isFinite(sideMm)) {
        object.repeat = {
          ...repeat,
          region: {
            x: object.x,
            y: object.y,
            width: sideMm * xScale,
            height: sideMm * yScale,
          },
        };
        continue;
      }
    }
    const bounds = patternBounds(repeat, object.x, object.y, payload.width, payload.height);
    object.repeat = {
      ...repeat,
      region: {
        x: (bounds.left + bounds.right) / 2,
        y: (bounds.top + bounds.bottom) / 2,
        width: bounds.right - bounds.left,
        height: bounds.bottom - bounds.top,
      },
    };
  }
}

/**
 * Scatter regions are `count / density` in real millimetres. On a part smaller
 * than that area the points spill out of the parent and land on neighbouring
 * parts. Those repeats become a row along the parent's inner edge, which is
 * where a frame-scale feature is drawn.
 */
function seatOverflowingScatters(objects: CanvasObject[]): void {
  const byId = new Map(objects.map((object) => [object.id, object]));
  for (const object of objects) {
    const repeat = object.repeat;
    const region = repeat?.region;
    if (!repeat || !region || repeat.pattern.kind !== 'scatter' || !object.parentId) continue;
    const payload = object.payload;
    if (payload.type !== 'shape' && payload.type !== 'image') continue;
    const parent = byId.get(object.parentId);
    const parentSize = payloadSize(parent);
    if (!parentSize) continue;
    if (region.width <= parentSize.width + 1e-6 && region.height <= parentSize.height + 1e-6) continue;
    // A region only a little larger than the parent is clipped in place.
    // A region much larger than the parent is a device-scale scatter drawn
    // inside a smaller part: line the copies up on the inner edge.
    const huge = region.width > parentSize.width * 1.5 || region.height > parentSize.height * 1.5;
    if (!huge) {
      object.repeat = { ...repeat, region: regionInside(region, parentSize) };
      continue;
    }
    const pad = Math.min(parentSize.width, parentSize.height) * 0.04;
    const halfW = payload.width / 2;
    const halfH = payload.height / 2;
    const count = Math.max(1, Math.round(repeat.count));
    const usable = parentSize.height - 2 * (halfH + pad);
    const pitch = count > 1 ? Math.max(payload.height, usable / (count - 1)) : payload.height;
    const x = parentSize.width / 2 - halfW - pad;
    const y = -parentSize.height / 2 + halfH + pad;
    object.x = x;
    object.y = y;
    const span = count > 1 ? pitch * (count - 1) : payload.height;
    object.repeat = {
      count: repeat.count,
      pattern: { kind: 'rows', pitch },
      region: {
        x,
        y: y + span / 2,
        width: payload.width,
        height: span + payload.height,
      },
      ...repeatStyleOf(repeat),
    };
    const label = byId.get(`${object.id}-label`);
    if (!label || label.payload.type !== 'text') continue;
    // Inward and down, clear of both axes, still inside the parent.
    const angle = (148 * Math.PI) / 180;
    const reach =
      halfW +
      label.payload.width / 2 +
      Math.max(payload.width, payload.height) * 0.2;
    const lx = x + Math.cos(angle) * reach;
    const ly = y + Math.sin(angle) * reach;
    const maxX = parentSize.width / 2 - label.payload.width / 2;
    const maxY = parentSize.height / 2 - label.payload.height / 2;
    label.x = maxX > 0 ? Math.min(maxX, Math.max(-maxX, lx)) : lx;
    label.y = maxY > 0 ? Math.min(maxY, Math.max(-maxY, ly)) : ly;
  }
}

/**
 * The repeat extent has to lie inside the parent, and pitched copies must
 * not overlap. The count stays. Pitch shrinks until the pattern fits, and
 * the copy scales down uniformly until it is no larger than that pitch.
 * `scale` multiplies the copy and every descendant together.
 */
function fitRepeatExtents(objects: CanvasObject[]): void {
  const byId = new Map(objects.map((object) => [object.id, object]));
  const childrenOf = new Map<string, CanvasObject[]>();
  for (const object of objects) {
    if (!object.parentId) continue;
    const list = childrenOf.get(object.parentId) ?? [];
    list.push(object);
    childrenOf.set(object.parentId, list);
  }
  for (const object of objects) {
    const repeat = object.repeat;
    const parent = object.parentId ? byId.get(object.parentId) : undefined;
    const parentSize = payloadSize(parent);
    const foot = drawnSize(object);
    if (!repeat || !parent || !parentSize || !foot) continue;
    if (validateBounds([parent, object]).length === 0) continue;
    fitPitchAndScale(object, parentSize, foot, byId, childrenOf);
    const fitted = drawnSize(object);
    if (object.repeat?.pattern.kind !== 'scatter' && fitted) syncRepeatRegion(object, fitted);
    slideRepeatInside(object, parent, parentSize, fitted ?? foot, byId);
  }
  compensateCeiling(objects);
  for (const label of objects) {
    if (!label.id.endsWith('-label') || !label.parentId) continue;
    const parent = byId.get(label.parentId);
    const parentSize = payloadSize(parent);
    if (!parent || !parentSize || labelClear(label, parentSize, byId)) continue;
    const node = byId.get(label.id.slice(0, -'-label'.length));
    if (!node || node.parentId !== label.parentId) continue;
    reseatLabel(label, node, parentSize, byId);
  }
  const left = validateBounds(objects);
  if (left.length > 0) {
    throw new Error(`repeat still outside its parent:\n${left.map((violation) => JSON.stringify(violation)).join('\n')}`);
  }
}

function fitPitchAndScale(
  object: CanvasObject,
  parent: { width: number; height: number },
  foot: { w: number; h: number },
  byId: Map<string, CanvasObject>,
  childrenOf: Map<string, CanvasObject[]>,
): void {
  const repeat = object.repeat;
  if (!repeat) return;
  if (repeat.pattern.kind === 'scatter' && repeat.region) {
    const region = repeat.region;
    const eps = boundsSlack(parent.width, parent.height);
    object.repeat = {
      ...repeat,
      region: {
        ...region,
        width: Math.min(region.width, Math.max(0, parent.width - foot.w - 2 * eps)),
        height: Math.min(region.height, Math.max(0, parent.height - foot.h - 2 * eps)),
      },
    };
    return;
  }
  const authored = repeat.pattern;
  let size = foot;
  for (let pass = 0; pass < 4; pass += 1) {
    const factor = clearanceScale(object, parent, size);
    if (factor < 1 - 1e-6) {
      multiplyScale(object, factor, byId, childrenOf);
      const next = drawnSize(object);
      if (!next) return;
      size = next;
    }
    const tightened = tightenPitch(object, parent, size);
    const relaxed = relaxPitch(object, parent, size, authored);
    if (factor >= 1 - 1e-6 && !tightened && !relaxed) break;
  }
}

/** Largest uniform scale that keeps this copy inside the parent and no larger than the current pitch. */
function clearanceScale(
  object: CanvasObject,
  parent: { width: number; height: number },
  foot: { w: number; h: number },
): number {
  const repeat = object.repeat;
  if (!repeat || !(foot.w > 0) || !(foot.h > 0)) return 1;
  let scale = 1;
  if (foot.w > parent.width) scale = Math.min(scale, parent.width / foot.w);
  if (foot.h > parent.height) scale = Math.min(scale, parent.height / foot.h);
  const pattern = repeat.pattern;
  if (pattern.kind === 'grid') {
    if (pattern.cols > 1) {
      if (pattern.pitchX > 0) scale = Math.min(scale, pattern.pitchX / foot.w);
      scale = Math.min(scale, parent.width / (pattern.cols * foot.w));
    }
    if (pattern.rows > 1) {
      if (pattern.pitchY > 0) scale = Math.min(scale, pattern.pitchY / foot.h);
      scale = Math.min(scale, parent.height / (pattern.rows * foot.h));
    }
  } else if (pattern.kind === 'rows') {
    const pitch = Math.abs(pattern.pitch);
    if (repeat.count > 1) {
      if (pitch > 0) scale = Math.min(scale, pitch / foot.h);
      scale = Math.min(scale, parent.height / (repeat.count * foot.h));
    }
  } else if (pattern.kind === 'lattice') {
    const gap = latticeNeighbourDistance(pattern.lattice, pattern.a);
    const copies = pattern.cols * pattern.rows * (pattern.basis ?? latticeBasis(pattern.lattice));
    const span = Math.max(foot.w, foot.h);
    if (copies > 1 && gap > 0 && span > 0) {
      scale = Math.min(scale, gap / span);
      const bounds = patternBounds(repeat, object.x, object.y, foot.w, foot.h);
      const spanW = Math.max(0, bounds.right - bounds.left - foot.w);
      const spanH = Math.max(0, bounds.bottom - bounds.top - foot.h);
      if (spanW > 0) scale = Math.min(scale, parent.width / (foot.w * (spanW / gap + 1)));
      if (spanH > 0) scale = Math.min(scale, parent.height / (foot.h * (spanH / gap + 1)));
    }
  }
  if (!Number.isFinite(scale) || !(scale > 0)) return 1;
  return Math.min(1, scale);
}

function multiplyScale(
  object: CanvasObject,
  factor: number,
  byId: Map<string, CanvasObject>,
  childrenOf: Map<string, CanvasObject[]>,
): void {
  const current = object.scale !== undefined && Number.isFinite(object.scale) && object.scale > 0 ? object.scale : 1;
  object.scale = current * factor;
  // The copy and every descendant draw smaller, so the same on-screen size
  // needs a higher camera scale. Label faces are world sizes and do not
  // pick up that scale on their own.
  const seen = new Set<string>();
  const queue = [object];
  while (queue.length > 0) {
    const currentNode = queue.pop();
    if (!currentNode || seen.has(currentNode.id)) continue;
    seen.add(currentNode.id);
    const companion = currentNode.id.endsWith('-label') || currentNode.id.endsWith('-link');
    if (!companion) {
      currentNode.visibility = {
        ...currentNode.visibility,
        maxScale: currentNode.visibility.maxScale / factor,
      };
      const label = byId.get(`${currentNode.id}-label`);
      const link = byId.get(`${currentNode.id}-link`);
      if (label) label.visibility = { ...currentNode.visibility };
      if (link) link.visibility = { ...currentNode.visibility };
      if (currentNode !== object && label && label.payload.type === 'text') {
        label.payload = {
          ...label.payload,
          style: { ...label.payload.style, fontSize: label.payload.style.fontSize * factor },
        };
      }
    }
    for (const child of childrenOf.get(currentNode.id) ?? []) queue.push(child);
  }
}

/** Pull pitch in so the pattern extent fits the parent. */
function tightenPitch(
  object: CanvasObject,
  parent: { width: number; height: number },
  foot: { w: number; h: number },
): boolean {
  const repeat = object.repeat;
  if (!repeat) return false;
  const eps = boundsSlack(parent.width, parent.height);
  const pattern = repeat.pattern;
  if (pattern.kind === 'grid') {
    let pitchX = pattern.pitchX;
    let pitchY = pattern.pitchY;
    const limitX = pitchLimit(pattern.cols, foot.w, parent.width);
    const limitY = pitchLimit(pattern.rows, foot.h, parent.height);
    if (pattern.cols > 1 && Math.abs(pitchX) > limitX) pitchX = Math.sign(pitchX || 1) * limitX;
    if (pattern.rows > 1 && Math.abs(pitchY) > limitY) pitchY = Math.sign(pitchY || 1) * limitY;
    if (pitchX === pattern.pitchX && pitchY === pattern.pitchY) return false;
    object.repeat = { ...repeat, pattern: { ...pattern, pitchX, pitchY } };
    return true;
  }
  if (pattern.kind === 'rows') {
    let pitch = pattern.pitch;
    const limit = pitchLimit(Math.max(1, Math.round(repeat.count)), foot.h, parent.height);
    if (repeat.count > 1 && Math.abs(pitch) > limit) pitch = Math.sign(pitch || 1) * limit;
    let stagger = pattern.stagger;
    if (stagger !== undefined) {
      const maxStagger = Math.max(0, (parent.width + eps - foot.w) / 2);
      if (Math.abs(stagger) > maxStagger) stagger = Math.sign(stagger || 1) * maxStagger;
    }
    if (pitch === pattern.pitch && stagger === pattern.stagger) return false;
    object.repeat = {
      ...repeat,
      pattern: {
        kind: 'rows',
        pitch,
        ...(pattern.stagger !== undefined ? { stagger: stagger ?? 0 } : {}),
      },
    };
    return true;
  }
  if (pattern.kind === 'lattice') {
    const bounds = patternBounds(repeat, object.x, object.y, foot.w, foot.h);
    const spanW = bounds.right - bounds.left - foot.w;
    const spanH = bounds.bottom - bounds.top - foot.h;
    let factor = 1;
    if (spanW > 0 && bounds.right - bounds.left > parent.width) {
      factor = Math.min(factor, Math.max(0, (parent.width - foot.w) / spanW));
    }
    if (spanH > 0 && bounds.bottom - bounds.top > parent.height) {
      factor = Math.min(factor, Math.max(0, (parent.height - foot.h) / spanH));
    }
    if (factor >= 1 - 1e-12) return false;
    object.repeat = { ...repeat, pattern: { ...pattern, a: pattern.a * factor } };
    return true;
  }
  return false;
}

/** Restore pitch toward the authored value when the smaller copy has room. */
function relaxPitch(
  object: CanvasObject,
  parent: { width: number; height: number },
  foot: { w: number; h: number },
  authored: RepeatPattern,
): boolean {
  const repeat = object.repeat;
  if (!repeat || authored.kind !== repeat.pattern.kind) return false;
  const eps = boundsSlack(parent.width, parent.height);
  const pattern = repeat.pattern;
  if (pattern.kind === 'grid' && authored.kind === 'grid') {
    const pitchX = relaxedPitch(pattern.pitchX, authored.pitchX, pattern.cols, foot.w, parent.width, eps);
    const pitchY = relaxedPitch(pattern.pitchY, authored.pitchY, pattern.rows, foot.h, parent.height, eps);
    if (pitchX === pattern.pitchX && pitchY === pattern.pitchY) return false;
    object.repeat = { ...repeat, pattern: { ...pattern, pitchX, pitchY } };
    return true;
  }
  if (pattern.kind === 'rows' && authored.kind === 'rows') {
    const count = Math.max(1, Math.round(repeat.count));
    const pitch = relaxedPitch(pattern.pitch, authored.pitch, count, foot.h, parent.height, eps);
    if (pitch === pattern.pitch) return false;
    object.repeat = {
      ...repeat,
      pattern: {
        kind: 'rows',
        pitch,
        ...(pattern.stagger !== undefined ? { stagger: pattern.stagger } : {}),
      },
    };
    return true;
  }
  if (pattern.kind === 'lattice' && authored.kind === 'lattice' && pattern.a < authored.a) {
    const trial = { ...repeat, pattern: { ...pattern, a: authored.a } };
    if (!extentFits(trial, object, foot, parent)) return false;
    const gap = latticeNeighbourDistance(pattern.lattice, authored.a);
    const size = Math.max(foot.w, foot.h);
    if (size > gap + pitchSlack(size, gap)) return false;
    object.repeat = trial;
    return true;
  }
  return false;
}

function relaxedPitch(
  current: number,
  authored: number,
  count: number,
  size: number,
  parentSpan: number,
  eps: number,
): number {
  if (!(count > 1)) return current;
  const floor = size;
  const target = Math.min(Math.abs(authored), pitchLimit(count, size, parentSpan));
  if (target + eps < floor) return current;
  const sign = Math.sign(authored || current || 1);
  const next = sign * target;
  return Math.abs(next) > Math.abs(current) + pitchSlack(size, Math.abs(current)) ? next : current;
}

function pitchLimit(count: number, size: number, parentSpan: number): number {
  if (!(count > 1)) return Number.POSITIVE_INFINITY;
  const room = parentSpan - size;
  return room > 0 ? room / (count - 1) : 0;
}

function extentFits(
  repeat: NodeRepeat,
  object: CanvasObject,
  foot: { w: number; h: number },
  parent: { width: number; height: number },
): boolean {
  const bounds = patternBounds(repeat, object.x, object.y, foot.w, foot.h);
  const eps = boundsSlack(parent.width, parent.height);
  return bounds.right - bounds.left <= parent.width + eps && bounds.bottom - bounds.top <= parent.height + eps;
}

function pitchSlack(size: number, pitch: number): number {
  return Math.max(size, pitch) * 1e-6;
}

/**
 * A scaled subtree can want a fit past the camera ceiling. At that ceiling the
 * next level has to have started, and a label face is measured against the
 * clamped fit, so it is not shrunk past what the camera can show.
 */
function compensateCeiling(objects: readonly CanvasObject[]): void {
  for (const object of objects) {
    if (object.payload.type === 'group' || object.payload.type === 'link') continue;
    const anchorId = object.fade?.fadeInOf;
    if (!anchorId) continue;
    const anchor = resolveWorldRect(objects, anchorId);
    if (!anchor) continue;
    const fit = unclampedFit(anchor.width, anchor.height);
    if (fit > MAX_SCALE && object.payload.type === 'text') {
      object.payload = {
        ...object.payload,
        style: { ...object.payload.style, fontSize: object.payload.style.fontSize * (fit / MAX_SCALE) },
      };
    }
    if (fit > MAX_SCALE * 0.95 && object.fade?.fadeIn && object.fade.fadeIn[0] >= 1) {
      object.fade = { ...object.fade, fadeIn: [0.5, object.fade.fadeIn[1]] };
    }
  }
}

function unclampedFit(width: number, height: number): number {
  const grow = 1 + 2 * 0.08;
  const sx = 1280 / (width * grow);
  const sy = 800 / (height * grow);
  return Math.min(sx, sy) * 0.9;
}

function slideRepeatInside(
  object: CanvasObject,
  parent: CanvasObject,
  parentSize: { width: number; height: number },
  foot: { w: number; h: number },
  byId: Map<string, CanvasObject>,
): void {
  const violation = validateBounds([parent, object]).find((item) => 'overflow' in item);
  if (!violation || !('overflow' in violation)) return;
  const dx = axisNudge(violation.overflow.left, violation.overflow.right);
  const dy = axisNudge(violation.overflow.top, violation.overflow.bottom);
  const repeat = object.repeat;
  if (repeat?.pattern.kind === 'scatter' && repeat.region) {
    object.repeat = {
      ...repeat,
      region: { ...repeat.region, x: repeat.region.x + dx, y: repeat.region.y + dy },
    };
    return;
  }
  object.x += dx;
  object.y += dy;
  syncRepeatRegion(object, foot);
  const label = byId.get(`${object.id}-label`);
  if (!label || label.parentId !== object.parentId) return;
  label.x += dx;
  label.y += dy;
  if (!labelClear(label, parentSize, byId)) reseatLabel(label, object, parentSize, byId);
}

function labelClear(
  label: CanvasObject,
  parent: { width: number; height: number },
  byId: Map<string, CanvasObject>,
): boolean {
  const size = drawnSize(label);
  if (!size || !insideParent(label.x, label.y, size.w, size.h, parent)) return false;
  for (const other of byId.values()) {
    if (other.id === label.id || other.parentId !== label.parentId) continue;
    const box = drawnSize(other);
    if (!box) continue;
    if (overlaps(label.x, label.y, size.w, size.h, other.x, other.y, box.w, box.h)) return false;
  }
  return true;
}

/** Put the label back beside the moved copy, clear of its siblings. */
function reseatLabel(
  label: CanvasObject,
  node: CanvasObject,
  parent: { width: number; height: number },
  byId: Map<string, CanvasObject>,
): void {
  const size = drawnSize(label);
  const nodeSize = drawnSize(node);
  if (!size || !nodeSize || label.payload.type !== 'text') return;
  const gap = Math.max(Math.min(nodeSize.w, nodeSize.h) * 0.12, Math.min(size.w, size.h) * 0.35);
  const preferred = Math.atan2(label.y - node.y, label.x - node.x);
  const savedX = label.x;
  const savedY = label.y;
  const angles = Array.from({ length: 16 }, (_, index) => (index / 16) * Math.PI * 2).sort(
    (a, b) => angleDistance(a, preferred) - angleDistance(b, preferred),
  );
  for (const stretch of [1, 1.15, 1.35, 1.6, 2, 2.6]) {
    for (const angle of angles) {
      const reach =
        (halfExtent(nodeSize.w, nodeSize.h, angle) + halfExtent(size.w, size.h, angle) + gap) * stretch;
      label.x = node.x + Math.cos(angle) * reach;
      label.y = node.y + Math.sin(angle) * reach;
      if (labelClear(label, parent, byId)) return;
    }
  }
  label.x = savedX;
  label.y = savedY;
  clampLabel(label, parent);
}

function halfExtent(width: number, height: number, angle: number): number {
  return (Math.abs(Math.cos(angle)) * width) / 2 + (Math.abs(Math.sin(angle)) * height) / 2;
}

function angleDistance(a: number, b: number): number {
  const turn = Math.atan2(Math.sin(a - b), Math.cos(a - b));
  return Math.abs(turn);
}

function insideParent(
  x: number,
  y: number,
  width: number,
  height: number,
  parent: { width: number; height: number },
): boolean {
  return Math.abs(x) + width / 2 <= parent.width / 2 && Math.abs(y) + height / 2 <= parent.height / 2;
}

function overlaps(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
): boolean {
  return Math.abs(ax - bx) < (aw + bw) / 2 && Math.abs(ay - by) < (ah + bh) / 2;
}

function clampLabel(label: CanvasObject, parent: { width: number; height: number }): void {
  if (label.payload.type !== 'text') return;
  const scale = label.scale !== undefined && Number.isFinite(label.scale) && label.scale > 0 ? label.scale : 1;
  const width = label.payload.width * scale;
  const height = label.payload.height * scale;
  const eps = boundsSlack(parent.width, parent.height);
  const maxX = parent.width / 2 - width / 2 - eps;
  const maxY = parent.height / 2 - height / 2 - eps;
  if (!(maxX > 0) || !(maxY > 0)) return;
  label.x = Math.min(maxX, Math.max(-maxX, label.x));
  label.y = Math.min(maxY, Math.max(-maxY, label.y));
}

function axisNudge(before: number, after: number): number {
  if (before > 0 && after > 0) return (before - after) / 2;
  if (before > 0) return before;
  return -after;
}

function syncRepeatRegion(object: CanvasObject, foot: { w: number; h: number }): void {
  const repeat = object.repeat;
  if (!repeat || repeat.pattern.kind === 'scatter') return;
  const bounds = patternBounds(repeat, object.x, object.y, foot.w, foot.h);
  object.repeat = {
    ...repeat,
    region: {
      x: (bounds.left + bounds.right) / 2,
      y: (bounds.top + bounds.bottom) / 2,
      width: bounds.right - bounds.left,
      height: bounds.bottom - bounds.top,
    },
  };
}

function drawnSize(object: CanvasObject): { w: number; h: number } | null {
  const payload = object.payload;
  if (payload.type === 'group' || payload.type === 'link') return null;
  if (!(payload.width > 0) || !(payload.height > 0)) return null;
  const scale = object.scale !== undefined && Number.isFinite(object.scale) && object.scale > 0 ? object.scale : 1;
  return { w: payload.width * scale, h: payload.height * scale };
}

function boundsSlack(width: number, height: number): number {
  return Math.max(width, height) * 1e-6 + 1e-9;
}

function regionInside(
  region: { x: number; y: number; width: number; height: number },
  parent: { width: number; height: number },
): { x: number; y: number; width: number; height: number } {
  const width = Math.min(region.width, parent.width);
  const height = Math.min(region.height, parent.height);
  const limitX = Math.max(0, parent.width / 2 - width / 2);
  const limitY = Math.max(0, parent.height / 2 - height / 2);
  return {
    x: Math.min(limitX, Math.max(-limitX, region.x)),
    y: Math.min(limitY, Math.max(-limitY, region.y)),
    width,
    height,
  };
}

function payloadSize(object: CanvasObject | undefined): { width: number; height: number } | null {
  if (!object) return null;
  const payload = object.payload;
  if (payload.type !== 'image' && payload.type !== 'shape') return null;
  if (!(payload.width > 0) || !(payload.height > 0)) return null;
  return { width: payload.width, height: payload.height };
}

function repeatStyleOf(repeat: NodeRepeat): Pick<NodeRepeat, 'opacity' | 'occupancy' | 'seed'> {
  return {
    ...(repeat.opacity !== undefined ? { opacity: repeat.opacity } : {}),
    ...(repeat.occupancy !== undefined ? { occupancy: repeat.occupancy } : {}),
    ...(repeat.seed !== undefined ? { seed: repeat.seed } : {}),
  };
}

/** Repeated views are faint unless the hierarchy names an opacity. Parts stay opaque. */
function repeatStyle(node: HierarchyNode): Pick<NodeRepeat, 'opacity' | 'occupancy' | 'seed'> {
  const opacity = node.repeat?.opacity ?? (node.kind === 'view' ? 0.25 : undefined);
  return {
    ...(opacity !== undefined ? { opacity } : {}),
    ...(node.repeat?.occupancy !== undefined ? { occupancy: node.repeat.occupancy } : {}),
    ...(node.repeat?.seed !== undefined ? { seed: node.repeat.seed } : {}),
  };
}

function localPattern(pattern: HierarchyPattern, xScale: number, yScale: number): RepeatPattern {
  if (pattern.kind === 'lattice') {
    const scale = Math.max(xScale, yScale);
    return {
      kind: 'lattice',
      lattice: pattern.lattice,
      a: pattern.aMm * scale,
      cols: pattern.cols,
      rows: pattern.rows,
      ...(pattern.basis !== undefined ? { basis: pattern.basis } : {}),
    };
  }
  if (pattern.kind === 'grid') {
    return {
      kind: 'grid',
      cols: pattern.cols,
      rows: pattern.rows,
      pitchX: pattern.pitchXMm * xScale,
      pitchY: pattern.pitchYMm * yScale,
    };
  }
  if (pattern.kind === 'rows') {
    return {
      kind: 'rows',
      pitch: pattern.pitchMm * yScale,
      ...(pattern.staggerMm !== undefined ? { stagger: pattern.staggerMm * xScale } : {}),
    };
  }
  return {
    kind: 'scatter',
    seed: pattern.seed,
    density: pattern.densityPerMm2 / (xScale * yScale),
  };
}

function authoredObjects(nodes: readonly HierarchyNode[], overrides: Overrides): CanvasObject[] {
  const known = new Set(nodes.map((node) => node.id));
  const groupById = new Map(overrides.groups.map((group) => [group.id, group]));
  const objects: CanvasObject[] = [];
  for (const group of overrides.groups) {
    objects.push({
      id: group.id,
      parentId: group.parent,
      x: group.x,
      y: group.y,
      scale: group.scale,
      visibility: overrides.band,
      payload: { type: 'group' },
    });
  }
  const authored = new Map<string, AuthoredNode>();
  for (const item of overrides.authored) {
    if (!known.has(item.id)) throw new Error(`authored ${item.id} is not in the hierarchy`);
    authored.set(item.id, item);
    const sprite = overrides.sprites[item.id];
    if (!sprite?.opaqueWidth || !sprite.opaqueHeight) throw new Error(`${item.id} needs a cut-out`);
    const mmPerPx = item.opaqueWidthMm / sprite.opaqueWidth;
    objects.push({
      id: item.id,
      x: item.x,
      y: item.y,
      ...(item.z !== undefined ? { z: item.z } : {}),
      ...(item.parent ? { parentId: item.parent } : {}),
      visibility: overrides.band,
      fade: fadeFor(item),
      labelId: `${item.id}-label`,
      payload: {
        type: 'image',
        src: sprite.src,
        width: sprite.width * mmPerPx,
        height: sprite.height * mmPerPx,
        frame: false,
      },
    });
  }
  for (const id of overrides.labelOrder) {
    const item = authored.get(id);
    const label = item?.label;
    if (!item || !label) throw new Error(`missing label for ${id}`);
    const host = item.parent ? groupById.get(item.parent) : undefined;
    const fontSize = host?.labelFontSize;
    if (fontSize === undefined) throw new Error(`${id} label has no font size`);
    objects.push({
      id: `${id}-label`,
      ...(item.parent ? { parentId: item.parent } : {}),
      x: label.x,
      y: label.y,
      ...(label.scale !== undefined ? { scale: label.scale } : {}),
      visibility: overrides.band,
      fade: fadeFor(item),
      payload: {
        type: 'text',
        text: label.text,
        style: { fontSize },
        width: Math.round(label.text.length * 0.55 * fontSize * 10) / 10,
        height: fontSize,
      },
    });
    objects.push({
      id: `${id}-link`,
      x: 0,
      y: 0,
      visibility: overrides.band,
      payload: { type: 'link', from: `${id}-label`, to: id },
    });
  }
  return objects;
}

function fadeFor(item: AuthoredNode): ZoomFade {
  if (item.fade === 'out') return { fadeOut: REVEAL };
  if (item.fadeInOf) return { fadeIn: REVEAL, fadeInOf: item.fadeInOf };
  return { fadeIn: REVEAL };
}

function groupRecord(object: CanvasObject): PresentedGroup {
  if (object.payload.type !== 'group' || !object.parentId || object.scale === undefined) {
    throw new Error(`bad group ${object.id}`);
  }
  return {
    id: object.id,
    parent: object.parentId,
    x: object.x,
    y: object.y,
    scale: object.scale,
    visibility: { minScale: object.visibility.minScale, maxScale: object.visibility.maxScale },
  };
}

function nodeRecord(node: HierarchyNode, byId: Map<string, CanvasObject>): PresentedNode {
  const object = required(byId, node.id);
  const payload = object.payload;
  if (payload.type !== 'image' && payload.type !== 'shape') throw new Error(`${node.id} is not a picture`);
  const label = byId.get(`${node.id}-label`);
  const link = byId.get(`${node.id}-link`);
  if (!object.fade) throw new Error(`${node.id} has no fade`);
  if (label) assertCompanion(object, label);
  if (link) {
    if (link.visibility.minScale !== object.visibility.minScale || link.visibility.maxScale !== object.visibility.maxScale) {
      throw new Error(`${node.id} link visibility`);
    }
    if (link.payload.type !== 'link') throw new Error(`${node.id} link`);
  }
  const kind: HierarchyKind = node.kind;
  const status: HierarchyStatus = node.status;
  return {
    id: node.id,
    name: node.name,
    parent: node.parentId,
    kind,
    status,
    sizeMm: node.sizeMm,
    count: node.countMark,
    ...(object.repeat ? { repeat: object.repeat } : {}),
    image: payload.type === 'image' ? payload.src : null,
    place: {
      parent: object.parentId ?? null,
      x: object.x,
      y: object.y,
      width: payload.width,
      height: payload.height,
      ...(object.z !== undefined ? { z: object.z } : {}),
      ...(object.scale !== undefined ? { scale: object.scale } : {}),
    },
    visibility: { minScale: object.visibility.minScale, maxScale: object.visibility.maxScale },
    fade: fadeRecord(object.fade),
    label: label ? labelRecord(label) : null,
    link:
      link && link.payload.type === 'link'
        ? { id: link.id, from: link.payload.from, to: link.payload.to }
        : null,
  };
}

function assertCompanion(node: CanvasObject, label: CanvasObject): void {
  if (label.payload.type !== 'text') throw new Error(`${label.id} is not text`);
  if (label.visibility.minScale !== node.visibility.minScale || label.visibility.maxScale !== node.visibility.maxScale) {
    throw new Error(`${label.id} visibility`);
  }
  if (stable(label.fade) !== stable(node.fade)) throw new Error(`${label.id} fade`);
}

function labelRecord(object: CanvasObject): PresentedLabel {
  if (object.payload.type !== 'text') throw new Error(object.id);
  return {
    id: object.id,
    text: object.payload.text,
    parent: object.parentId ?? null,
    x: object.x,
    y: object.y,
    width: object.payload.width,
    height: object.payload.height,
    fontSize: object.payload.style.fontSize,
    ...(object.scale !== undefined ? { scale: object.scale } : {}),
  };
}

function fadeRecord(fade: ZoomFade): PresentedFade {
  const record: PresentedFade = {};
  if (fade.fadeOut) record.fadeOut = [fade.fadeOut[0], fade.fadeOut[1]];
  if (fade.fadeIn) record.fadeIn = [fade.fadeIn[0], fade.fadeIn[1]];
  if (fade.fadeOutOf) record.fadeOutOf = fade.fadeOutOf;
  if (fade.fadeInOf) record.fadeInOf = fade.fadeInOf;
  return record;
}

function required(byId: Map<string, CanvasObject>, id: string): CanvasObject {
  const object = byId.get(id);
  if (!object) throw new Error(`missing ${id}`);
  return object;
}

function assertSame(expected: readonly CanvasObject[], actual: readonly CanvasObject[]): void {
  if (expected.length !== actual.length) {
    throw new Error(`object count ${actual.length} !== ${expected.length}`);
  }
  for (let index = 0; index < expected.length; index += 1) {
    const left = expected[index];
    const right = actual[index];
    if (!left || !right || stable(left) !== stable(right)) {
      throw new Error(`object ${left?.id ?? index} does not round-trip`);
    }
  }
}

function stable(value: unknown): string {
  return JSON.stringify(sortValue(JSON.parse(JSON.stringify(value ?? null))));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return Object.fromEntries(entries.map(([key, entry]) => [key, sortValue(entry)]));
  }
  return value;
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

export function writePresented(): void {
  const outPath = join(root, 'data/smartphone.json');
  const json = presentedJson();
  writeFileSync(outPath, json);
  const count = (JSON.parse(json) as PresentedFile).nodes.length;
  console.log(`wrote ${count} nodes to ${outPath}`);
}

if (isDirectRun()) writePresented();
