// Conversation state for the Building view (pure; unit-tested).
//
// The 3D scene tears a floor down and rebuilds it whenever the view changes (focusing another
// floor, a workspace being added/removed, a resize changing the column count). Render objects
// may disappear at any moment, so where an agent stands and what it is saying must not live in
// them. This module owns that state instead; the scene re-binds poses to the rebuilt geometry.
import type { SessionStatus } from '@shared/types';
import { along, pathLength, route, type OfficeSlot, type Pt } from './layout';

/** Walking speed (metres/second). */
const WALK_SPEED = 1.8;
/** How long a speech bubble stays up at the target desk (ms). */
export const TALK_MS = 4800;
/**
 * Extra time a bubble gets when a floor is rebuilt mid-conversation, so the visitor is seen
 * saying it instead of the bubble expiring the instant the floor appears.
 */
const REBUILD_GRACE_MS = 1500;

export interface Talk {
  toId: string;
  text: string;
  phase: 'go' | 'talk' | 'back';
  /** Path of the current leg; `null` means "recompute from the current office slots". */
  path: Pt[] | null;
  len: number;
  dist: number;
  /** Share of the current leg already walked (0..1). Survives floor rebuilds. */
  progress: number;
  /** Wall-clock time (ms) the current bubble ends. */
  until: number;
}

export interface AgentPlace {
  floor: number;
  slot: OfficeSlot;
  status: SessionStatus;
}

export interface FloorAgents {
  agents: { id: string; slot: OfficeSlot; status: SessionStatus }[];
}

export type StepEvent =
  /** Reached the target desk (`at`, facing `heading`): show exactly one speech bubble. */
  | { kind: 'talk'; at: Pt; heading: number; toId: string }
  /** Finished talking: now walking back. */
  | { kind: 'back' }
  /** Back at the seat; the conversation is over. */
  | { kind: 'done' }
  /** Speaker/target disappeared or exited; the conversation ended safely. */
  | { kind: 'gone' };

export interface Pose {
  p: Pt;
  heading: number;
  /** Distance walked along the current leg (drives the gait animation). */
  dist: number;
  walking: boolean;
}

/** Result of asking to start a conversation. */
export type WalkResult =
  /** A walk was queued for `from`. */
  | 'walk'
  /** No usable same-floor walk: the caller should show a note at `to` instead. */
  | 'notice'
  /** Target gone, or this message id was already animated. */
  | 'ignore';

export class Conversations {
  private places = new Map<string, AgentPlace>();
  private talks = new Map<string, Talk[]>();
  /** Message/task ids already animated (so a rebuild or replay cannot double a bubble). */
  private seen = new Set<string>();

  /**
   * Replace the current agent topology. Floors are ordered as in the scene; slots come from the
   * current floor plan. Conversations whose speaker/target is gone, exited, or now lives on
   * another floor end here, before any geometry is rebuilt.
   */
  sync(floors: FloorAgents[]): void {
    this.places.clear();
    floors.forEach((floor, index) => {
      for (const a of floor.agents) this.places.set(a.id, { floor: index, slot: a.slot, status: a.status });
    });
    this.prune();
  }

  /** Update just the status of a known agent (cheap path used when the topology is unchanged). */
  setStatus(id: string, status: SessionStatus): void {
    const place = this.places.get(id);
    if (place) place.status = status;
  }

  place(id: string): AgentPlace | undefined {
    return this.places.get(id);
  }

  talkFor(id: string): Talk | undefined {
    return this.talks.get(id)?.[0];
  }

  /** Number of conversations (current + queued) for `id`. */
  countFor(id: string): number {
    return this.talks.get(id)?.length ?? 0;
  }

  /** True when `key` was already handled (recording it otherwise). `undefined` is never deduped. */
  remember(key: string | undefined): boolean {
    if (!key) return false;
    if (this.seen.has(key)) return true;
    if (this.seen.size > 2000) {
      // Bounded: Sets iterate in insertion order, so this drops the oldest entry.
      const first = this.seen.values().next().value;
      if (first !== undefined) this.seen.delete(first);
    }
    this.seen.add(key);
    return false;
  }

  /**
   * Queue a walk from `fromId` to `toId`. A speaker and target on different floors (or a gone
   * speaker) do not walk: they fall back to a note at the target (`'notice'`).
   */
  walk(fromId: string, toId: string, text: string, key?: string): WalkResult {
    if (this.remember(key)) return 'ignore';
    if (fromId === toId) return 'notice'; // no walk to oneself; just show the note
    const to = this.places.get(toId);
    if (!to || to.status === 'exited') return 'ignore';
    const from = this.places.get(fromId);
    if (!from || from.status === 'exited' || from.floor !== to.floor) return 'notice';
    const list = this.talks.get(fromId) ?? [];
    list.push({ toId, text, phase: 'go', path: null, len: 0, dist: 0, progress: 0, until: 0 });
    this.talks.set(fromId, list);
    return 'walk';
  }

  /**
   * Forget paths for talks whose speaker is on the rebuilt floor. The walk itself (phase,
   * progress, queued steps) is kept; the next `poseFor`/`step` recomputes the route from the
   * new layout.
   */
  invalidatePaths(floor: number): void {
    for (const [fromId, list] of this.talks) {
      if (this.places.get(fromId)?.floor !== floor) continue;
      for (const t of list) {
        t.path = null;
        t.len = 0;
        t.dist = 0;
      }
    }
  }
  /**
   * Where the speaker stands right now, for rendering. Computes a missing route (after a
   * rebuild) first. Returns `null` when the conversation ended (target gone).
   */
  poseFor(id: string): Pose | null {
    const talk = this.talkFor(id);
    if (!talk) return null;
    const from = this.places.get(id);
    const to = this.places.get(talk.toId);
    if (!from || !to || to.floor !== from.floor) return null;
    if (talk.phase === 'talk') {
      return {
        p: to.slot.visit,
        heading: Math.atan2(to.slot.seat.x - to.slot.visit.x, to.slot.seat.z - to.slot.visit.z),
        dist: 0,
        walking: false,
      };
    }
    this.ensurePath(talk, from.slot, to.slot);
    const at = along(talk.path!, talk.dist);
    return { p: at.p, heading: at.heading, dist: talk.dist, walking: true };
  }

  /** Give a bubble shown after a rebuild a little extra time to be seen. */
  graceTalk(id: string, now: number): void {
    const talk = this.talkFor(id);
    if (talk && talk.phase === 'talk') talk.until = Math.max(talk.until, now + REBUILD_GRACE_MS);
  }

  /**
   * Advance the agent's current conversation by `dt` seconds. Returns the transitions the
   * renderer must react to (bubble shown / walking back / done / gone).
   */
  step(id: string, dt: number, now: number): StepEvent[] {
    const list = this.talks.get(id);
    const talk = list?.[0];
    if (!list || !talk) return [];
    const from = this.places.get(id);
    const to = this.places.get(talk.toId);
    if (!from || from.status === 'exited') {
      // The speaker itself is gone: no queued conversation can continue.
      this.talks.delete(id);
      return [{ kind: 'gone' }];
    }
    if (!to || to.status === 'exited' || to.floor !== from.floor) {
      list.shift();
      if (!list.length) this.talks.delete(id);
      return [{ kind: 'gone' }];
    }
    if (talk.phase === 'talk') {
      if (now > talk.until) {
        talk.phase = 'back';
        talk.progress = 0;
        talk.path = this.routeBack(from.slot, to.slot);
        talk.len = pathLength(talk.path);
        talk.dist = 0;
        return [{ kind: 'back' }];
      }
      return [];
    }
    this.ensurePath(talk, from.slot, to.slot);
    talk.dist += dt * WALK_SPEED;
    talk.progress = talk.len > 0 ? Math.min(1, talk.dist / talk.len) : 1;
    const at = along(talk.path!, talk.dist);
    if (!at.done) return [];
    if (talk.phase === 'go') {
      talk.phase = 'talk';
      talk.until = now + TALK_MS;
      talk.progress = 0;
      const heading = Math.atan2(to.slot.seat.x - at.p.x, to.slot.seat.z - at.p.z);
      return [{ kind: 'talk', at: { x: at.p.x, z: at.p.z }, heading, toId: talk.toId }];
    }
    // `back` leg finished: back at the seat, conversation over.
    list.shift();
    if (!list.length) this.talks.delete(id);
    return [{ kind: 'done' }];
  }

  /** Heading to face when a `go` walk reaches its target desk. */
  talkHeading(id: string): number | null {
    const talk = this.talkFor(id);
    const from = this.places.get(id);
    const to = talk && this.places.get(talk.toId);
    if (!talk || !from || !to) return null;
    return Math.atan2(to.slot.seat.x - to.slot.visit.x, to.slot.seat.z - to.slot.visit.z);
  }

  /** Drop the current conversation (used when the scene shuts down for good). */
  clear(): void {
    this.talks.clear();
    this.places.clear();
    this.seen.clear();
  }

  /** End the current conversation of `id` (target gone / floor removed). */
  abort(id: string): void {
    this.talks.delete(id);
  }

  private prune(): void {
    for (const [fromId, list] of [...this.talks]) {
      const from = this.places.get(fromId);
      if (!from || from.status === 'exited') {
        this.talks.delete(fromId);
        continue;
      }
      const keep = list.filter((t) => {
        const to = this.places.get(t.toId);
        return !!to && to.status !== 'exited' && to.floor === from.floor;
      });
      if (!keep.length) this.talks.delete(fromId);
      else if (keep.length !== list.length) this.talks.set(fromId, keep);
    }
  }

  private ensurePath(talk: Talk, from: OfficeSlot, to: OfficeSlot): void {
    if (talk.path) return;
    talk.path = talk.phase === 'back' ? this.routeBack(from, to) : route(from, to);
    talk.len = pathLength(talk.path);
    talk.dist = Math.max(0, Math.min(talk.len, talk.progress * talk.len));
  }

  private routeBack(from: OfficeSlot, to: OfficeSlot): Pt[] {
    const back = [...route(from, to)].reverse();
    back[back.length - 1] = from.seat;
    return back;
  }
}
