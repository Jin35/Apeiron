import type { CanvasObject } from './model';
import { footprint, patternBounds, type LocalRect } from './repeat';

/**
 * How far a child extends past its parent, in the parent's local units.
 * A side is 0 when that edge is inside.
 */
export type BoundsOverflow = {
  left: number;
  right: number;
  top: number;
  bottom: number;
};

/** One node whose rect, or the area its repeat copies cover, leaves its parent. */
export type BoundsViolation = {
  id: string;
  parentId: string;
  overflow: BoundsOverflow;
};

const warned = new Set<string>();

/**
 * Child rects that leave their parent.
 * The child's own box and the full repeat extent — the union of the copy
 * rects, and the pattern region when the repeat has one — must sit inside
 * the parent. A group or a link has no rect, so it is not a parent box and
 * not a child box. The parent's own scale multiplies the parent and the
 * child together, so the box children are authored in is the parent payload.
 * Edges within a small fraction of the parent size are float error.
 */
export function validateBounds(tree: readonly CanvasObject[]): BoundsViolation[] {
  const byId = new Map<string, CanvasObject>();
  for (const object of tree) {
    if (!byId.has(object.id)) byId.set(object.id, object);
  }
  const violations: BoundsViolation[] = [];
  for (const object of tree) {
    const parentId = object.parentId;
    if (parentId === undefined || parentId === object.id) continue;
    const parent = byId.get(parentId);
    const parentBox = parent ? parentRect(parent) : null;
    const childBox = extentOf(object);
    if (!parentBox || !childBox) continue;
    const overflow = overflowOf(childBox, parentBox);
    if (!overflow) continue;
    violations.push({ id: object.id, parentId, overflow });
  }
  return violations;
}

/**
 * Pack load check. Dev and test throw. A production build warns once per
 * distinct overflow and keeps going.
 */
export function enforceBounds(tree: readonly CanvasObject[], prod = import.meta.env.PROD): void {
  const violations = validateBounds(tree);
  if (violations.length === 0) return;
  if (prod) {
    warnOnce(violations);
    return;
  }
  throw new Error(`Child is outside its parent:\n${lines(violations)}`);
}

function warnOnce(violations: readonly BoundsViolation[]): void {
  const fresh = violations.filter((violation) => {
    const key = `${violation.id}\0${violation.parentId}\0${formatOverflow(violation.overflow)}`;
    if (warned.has(key)) return false;
    warned.add(key);
    return true;
  });
  if (fresh.length === 0) return;
  console.warn(`Child is outside its parent:\n${lines(fresh)}`);
}

function lines(violations: readonly BoundsViolation[]): string {
  return violations.map((violation) => `- ${formatViolation(violation)}`).join('\n');
}

function formatViolation(violation: BoundsViolation): string {
  return `${violation.id} overflows ${violation.parentId} by ${formatOverflow(violation.overflow)}`;
}

function formatOverflow(overflow: BoundsOverflow): string {
  return (['left', 'right', 'top', 'bottom'] as const)
    .filter((side) => overflow[side] > 0)
    .map((side) => `${side} ${formatAmount(overflow[side])}`)
    .join(', ');
}

function formatAmount(value: number): string {
  if (!Number.isFinite(value)) return 'Infinity';
  return String(Math.round(value * 1e6) / 1e6);
}

/**
 * Parent box in the coordinate space its children use.
 * `parent.scale` enlarges the payload and every child offset by the same
 * factor, so it drops out of the comparison.
 */
function parentRect(parent: CanvasObject): LocalRect | null {
  const payload = parent.payload;
  if (payload.type === 'group' || payload.type === 'link') return null;
  if (!(payload.width > 0) || !(payload.height > 0)) return null;
  return rectAt(0, 0, payload.width, payload.height);
}

/** Authored rect, plus every repeat copy and the pattern region. */
function extentOf(object: CanvasObject): LocalRect | null {
  const foot = footprint(object);
  if (!foot || !Number.isFinite(object.x) || !Number.isFinite(object.y)) return null;
  let extent = rectAt(object.x, object.y, foot.w, foot.h);
  const repeat = object.repeat;
  if (!repeat) return extent;
  extent = union(extent, patternBounds(repeat, object.x, object.y, foot.w, foot.h));
  const region = repeat.region;
  if (
    region &&
    region.width > 0 &&
    region.height > 0 &&
    Number.isFinite(region.x) &&
    Number.isFinite(region.y)
  ) {
    extent = union(extent, rectAt(region.x, region.y, region.width, region.height));
  }
  return extent;
}

function rectAt(x: number, y: number, width: number, height: number): LocalRect {
  return {
    left: x - width / 2,
    right: x + width / 2,
    top: y - height / 2,
    bottom: y + height / 2,
  };
}

function union(a: LocalRect, b: LocalRect): LocalRect {
  return {
    left: Math.min(a.left, b.left),
    right: Math.max(a.right, b.right),
    top: Math.min(a.top, b.top),
    bottom: Math.max(a.bottom, b.bottom),
  };
}

/** Relative to the parent, plus a floor so a tiny parent still has some slack. */
function slack(parent: LocalRect): number {
  const width = parent.right - parent.left;
  const height = parent.bottom - parent.top;
  return Math.max(width, height) * 1e-6 + 1e-9;
}

function overflowOf(child: LocalRect, parent: LocalRect): BoundsOverflow | null {
  const eps = slack(parent);
  const overflow: BoundsOverflow = {
    left: edge(parent.left - child.left, eps),
    right: edge(child.right - parent.right, eps),
    top: edge(parent.top - child.top, eps),
    bottom: edge(child.bottom - parent.bottom, eps),
  };
  if (overflow.left === 0 && overflow.right === 0 && overflow.top === 0 && overflow.bottom === 0) {
    return null;
  }
  return overflow;
}

function edge(amount: number, eps: number): number {
  if (!Number.isFinite(amount)) return Number.POSITIVE_INFINITY;
  return amount > eps ? amount : 0;
}
