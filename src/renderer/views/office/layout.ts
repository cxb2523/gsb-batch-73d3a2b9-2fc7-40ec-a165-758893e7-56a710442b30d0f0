// Floor plans for the Building view (pure; unit-tested). Units are metres.
//
// Every floor has the same footprint (the widest floor decides it). Offices sit in two rows,
// north and south of a central east-west corridor. The west end is a lounge, the east end the
// elevator core. Agents walk office -> door -> corridor -> other door -> visitor spot.

export const OFFICE_W = 5;
export const OFFICE_D = 5;
export const CORRIDOR = 4;
export const LOUNGE_W = 8;
export const CORE_W = 5;
export const FLOOR_H = 3.6;

export interface Pt {
  x: number;
  z: number;
}

export interface OfficeSlot {
  index: number;
  row: 'north' | 'south';
  /** Office rectangle (min corner and size). */
  x: number;
  z: number;
  w: number;
  d: number;
  /** Centre of the doorway in the corridor-facing wall. */
  door: Pt;
  /** Where the agent sits (chair). */
  seat: Pt;
  /** Where a visitor stands, in front of the desk. */
  visit: Pt;
  /** Desk centre; the agent faces +facing (radians around Y). */
  desk: Pt;
  facing: number;
}

export interface FloorPlan {
  width: number;
  depth: number;
  cols: number;
  offices: OfficeSlot[];
  lounge: { x: number; z: number; w: number; d: number };
  core: { x: number; z: number; w: number; d: number };
}

/** Number of office columns needed for `n` agents (at least 2 columns, 4 offices). */
export const colsFor = (n: number): number => Math.max(2, Math.ceil(n / 2));

/** Space the floor panel on the right takes from the view, in pixels. */
export const FLOOR_PANEL_PX = 280;
/** Roughly how many screen pixels a metre should get on a focused floor. */
export const FLOOR_PX_PER_M = 46;
/** A wider window may spread the offices out by at most this many extra columns. */
const SPREAD_COLS = 2;

/**
 * Columns for the current viewport. Never fewer than the layout requires (so every agent keeps
 * an office), but a wide window spreads offices out and a narrow one pulls them back in. A
 * change here re-flows the floor plan, which is why the scene treats it as a rebuild.
 */
export function colsForView(required: number, viewWidth: number): number {
  const avail = Math.max(320, viewWidth - FLOOR_PANEL_PX);
  const fits = Math.floor((avail / FLOOR_PX_PER_M - LOUNGE_W - CORE_W) / OFFICE_W);
  return Math.max(required, Math.min(required + SPREAD_COLS, Math.max(2, fits)));
}

/** The plan for a floor with room for `cols` office columns. */
export function floorPlan(cols: number): FloorPlan {
  const width = LOUNGE_W + cols * OFFICE_W + CORE_W;
  const depth = OFFICE_D * 2 + CORRIDOR;
  const x0 = -width / 2;
  const offices: OfficeSlot[] = [];
  for (let i = 0; i < cols * 2; i++) {
    const col = Math.floor(i / 2);
    const row = i % 2 === 0 ? 'north' : 'south';
    const x = x0 + LOUNGE_W + col * OFFICE_W;
    const z = row === 'north' ? -depth / 2 : CORRIDOR / 2;
    const cx = x + OFFICE_W / 2;
    const towardCorridor = row === 'north' ? 1 : -1; // +z for north offices
    const doorZ = row === 'north' ? -CORRIDOR / 2 : CORRIDOR / 2;
    const desk = { x: cx, z: doorZ - towardCorridor * 2.6 };
    offices.push({
      index: i,
      row,
      x,
      z,
      w: OFFICE_W,
      d: OFFICE_D,
      door: { x: cx, z: doorZ },
      // The agent sits behind the desk (window side) facing the door.
      seat: { x: cx, z: desk.z - towardCorridor * 0.85 },
      visit: { x: cx, z: desk.z + towardCorridor * 1.05 },
      desk,
      facing: row === 'north' ? 0 : Math.PI,
    });
  }
  return {
    width,
    depth,
    cols,
    offices,
    lounge: { x: x0, z: -depth / 2, w: LOUNGE_W, d: depth },
    core: { x: x0 + LOUNGE_W + cols * OFFICE_W, z: -depth / 2, w: CORE_W, d: depth },
  };
}

/** Waypoints from one office's seat to another office's visitor spot (through the corridor). */
export function route(from: OfficeSlot, to: OfficeSlot): Pt[] {
  const fromInside = { x: from.door.x, z: from.door.z + (from.row === 'north' ? -0.6 : 0.6) };
  const toInside = { x: to.door.x, z: to.door.z + (to.row === 'north' ? -0.6 : 0.6) };
  // Walk the corridor on the side of the first door so people pass each other, not collide.
  const lane = from.row === 'north' ? -0.6 : 0.6;
  return [
    { x: from.seat.x + 0.9, z: from.seat.z }, // step out from behind the desk
    { x: from.seat.x + 0.9, z: fromInside.z },
    fromInside,
    { x: from.door.x, z: lane },
    { x: to.door.x, z: lane },
    toInside,
    to.visit,
  ];
}

/** Total length of a path (for walking time). */
export function pathLength(pts: Pt[]): number {
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.z - pts[i - 1]!.z);
  return d;
}

/** Position along a path after `dist` metres, with the heading (radians around Y). */
export function along(pts: Pt[], dist: number): { p: Pt; heading: number; done: boolean } {
  let left = Math.max(0, dist);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const seg = Math.hypot(b.x - a.x, b.z - a.z);
    const heading = Math.atan2(b.x - a.x, b.z - a.z);
    if (left <= seg || i === pts.length - 1) {
      const t = seg === 0 ? 1 : Math.min(1, left / seg);
      return {
        p: { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t },
        heading,
        done: left >= seg && i === pts.length - 1,
      };
    }
    left -= seg;
  }
  const last = pts[pts.length - 1] ?? { x: 0, z: 0 };
  return { p: last, heading: 0, done: true };
}

/** Stable small hash for per-agent looks (hair, skin, plant…). */
export function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
