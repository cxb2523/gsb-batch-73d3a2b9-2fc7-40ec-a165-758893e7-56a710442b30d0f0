import { describe, expect, it } from 'vitest';
import { along, colsFor, colsForView, CORRIDOR, floorPlan, hash, pathLength, route } from './layout';

describe('office layout', () => {
  it('sizes floors for the number of agents', () => {
    expect(colsFor(0)).toBe(2);
    expect(colsFor(4)).toBe(2);
    expect(colsFor(5)).toBe(3);
    const plan = floorPlan(3);
    expect(plan.offices).toHaveLength(6);
    expect(plan.width).toBeGreaterThan(plan.depth);
  });

  it('adds columns on a wide viewport but never drops below the agents need', () => {
    expect(colsForView(2, 900)).toBe(2); // narrow window: keep the minimum
    const wide = colsForView(2, 2400);
    expect(wide).toBeGreaterThan(2); // wide window: spread the offices out
    expect(wide).toBeLessThanOrEqual(4);
    // A crowded floor always keeps room for its agents, however narrow the window.
    for (const w of [320, 800, 1400, 2400]) expect(colsForView(4, w)).toBeGreaterThanOrEqual(4);
  });

  it('puts offices on both sides of the corridor, inside the floor', () => {
    const plan = floorPlan(2);
    for (const o of plan.offices) {
      expect(o.x).toBeGreaterThanOrEqual(-plan.width / 2);
      expect(o.x + o.w).toBeLessThanOrEqual(plan.width / 2);
      expect(o.z).toBeGreaterThanOrEqual(-plan.depth / 2);
      expect(o.z + o.d).toBeLessThanOrEqual(plan.depth / 2);
      expect(Math.abs(o.door.z)).toBe(CORRIDOR / 2);
      // seat and visitor are inside the office
      for (const p of [o.seat, o.visit])
        expect(p.z > o.z && p.z < o.z + o.d && p.x > o.x && p.x < o.x + o.w).toBe(true);
    }
    expect(plan.offices[0]!.row).toBe('north');
    expect(plan.offices[1]!.row).toBe('south');
  });

  it('routes through the corridor and ends at the visitor spot', () => {
    const plan = floorPlan(3);
    const a = plan.offices[0]!;
    const b = plan.offices[5]!;
    const path = route(a, b);
    expect(path[path.length - 1]).toEqual(b.visit);
    // at least one waypoint is in the corridor
    expect(path.some((p) => Math.abs(p.z) < CORRIDOR / 2)).toBe(true);
    const len = pathLength(path);
    expect(len).toBeGreaterThan(Math.abs(b.visit.x - a.seat.x));
    expect(along(path, 0).p).toEqual(path[0]);
    expect(along(path, len + 1).done).toBe(true);
    expect(along(path, len / 2).done).toBe(false);
  });

  it('hashes stably', () => {
    expect(hash('abc')).toBe(hash('abc'));
    expect(hash('abc')).not.toBe(hash('abd'));
  });
});
