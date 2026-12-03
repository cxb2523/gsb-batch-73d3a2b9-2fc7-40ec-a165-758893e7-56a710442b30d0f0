import { describe, expect, it } from 'vitest';
import type { SessionStatus } from '@shared/types';
import { TALK_MS, Conversations, type FloorAgents, type StepEvent } from './conversation';
import { floorPlan, pathLength, route } from './layout';

const plan = floorPlan(3);
const slot = (i: number) => plan.offices[i]!;

interface Agent {
  id: string;
  slot: number;
  status?: SessionStatus;
}

function floors(...lists: Agent[][]): FloorAgents[] {
  return lists.map((agents) => ({
    agents: agents.map((a) => ({ id: a.id, slot: slot(a.slot), status: a.status ?? 'working' })),
  }));
}

/** Advance the scene clock until the current leg ends (or `seconds` of walking elapse). */
function run(c: Conversations, id: string, seconds: number, now: { t: number }): StepEvent[] {
  const events: StepEvent[] = [];
  const chunks = Math.ceil(seconds / 0.05);
  for (let i = 0; i < chunks; i++) {
    now.t += 50;
    events.push(...c.step(id, 0.05, now.t));
    if (events.some((e) => e.kind === 'talk' || e.kind === 'done' || e.kind === 'gone')) break;
  }
  return events;
}

const walkTime = (a: number, b: number) => pathLength(route(slot(a), slot(b))) / 1.8 + 0.1;

describe('building conversations', () => {
  it('walks over, talks, walks back and then sits down', () => {
    const c = new Conversations();
    c.sync(
      floors([
        { id: 'a', slot: 0 },
        { id: 'b', slot: 4 },
      ]),
    );
    expect(c.walk('a', 'b', 'hello')).toBe('walk');
    const now = { t: 1000 };

    const go = run(c, 'a', walkTime(0, 4), now);
    expect(go.map((e) => e.kind)).toContain('talk');
    const talkEvent = go.find((e) => e.kind === 'talk')!;
    expect(talkEvent).toMatchObject({ toId: 'b' });

    // Still talking: no new events, the bubble stays.
    expect(c.step('a', 0.05, now.t + TALK_MS / 2)).toEqual([]);
    expect(c.talkFor('a')?.phase).toBe('talk');

    const back = run(c, 'a', walkTime(0, 4) + 1, now);
    expect(back.map((e) => e.kind)).toContain('back');
    // `run` stops at the first terminal event, so finish the return leg separately.
    const done = run(c, 'a', walkTime(0, 4) + 1, now);
    expect(done.map((e) => e.kind)).toContain('done');
    expect(c.talkFor('a')).toBeUndefined();
    expect(c.countFor('a')).toBe(0);
  });

  it('resumes a walk after a floor rebuild, on the new layout', () => {
    const c = new Conversations();
    c.sync(
      floors([
        { id: 'a', slot: 0 },
        { id: 'b', slot: 4 },
        { id: 'c', slot: 2 },
      ]),
    );
    c.walk('a', 'b', 'hi');
    const now = { t: 1000 };
    // Walk part of the way, then "switch floors": paths drop but the conversation stays.
    for (let i = 0; i < 6; i++) c.step('a', 0.05, (now.t += 50));
    const before = c.talkFor('a')!;
    expect(before.phase).toBe('go');
    const progress = before.progress;
    expect(progress).toBeGreaterThan(0);
    expect(progress).toBeLessThan(1);

    // A rebuild with an extra agent widens the floor: the same agents may sit elsewhere.
    const widened = floorPlan(3);
    c.sync([
      {
        agents: [
          { id: 'a', slot: widened.offices[0]!, status: 'working' },
          { id: 'b', slot: widened.offices[4]!, status: 'working' },
        ],
      },
    ]);
    c.invalidatePaths(0);
    const pose = c.poseFor('a')!;
    // The walk continues, not restarts: the resumed distance matches the previous progress.
    expect(pose.walking).toBe(true);
    const talk = c.talkFor('a')!;
    expect(talk.dist).toBeCloseTo((progress ?? 0) * talk.len, 5);
    expect(c.talkFor('a')?.phase).toBe('go');
    // ...and it can still finish.
    const resumedLen = c.talkFor('a')!.len;
    run(c, 'a', resumedLen / 1.8 + 1, now);
    expect(c.step('a', 0.05, (now.t += TALK_MS + 100)).map((e) => e.kind)).toContain('back');
    run(c, 'a', resumedLen / 1.8 + 1, now);
    expect(c.talkFor('a')).toBeUndefined();
  });

  it('rebuilds a mid-conversation bubble once, not on every rebuild', () => {
    const c = new Conversations();
    c.sync(
      floors([
        { id: 'a', slot: 0 },
        { id: 'b', slot: 4 },
      ]),
    );
    c.walk('a', 'b', 'hi');
    const now = { t: 1000 };
    run(c, 'a', walkTime(0, 4), now);
    expect(c.talkFor('a')?.phase).toBe('talk');
    // A rebuild happens while the bubble is up; the scene re-shows it and grants a grace period
    // exactly once. Two rebuilds in a row still describe a single logical bubble.
    c.invalidatePaths(0);
    c.graceTalk('a', now.t);
    expect(c.talkFor('a')?.phase).toBe('talk');
    expect(c.step('a', 0.05, now.t + 100)).toEqual([]);
  });

  it('ends safely when the target exits or leaves the floor', () => {
    const c = new Conversations();
    c.sync(
      floors([
        { id: 'a', slot: 0 },
        { id: 'b', slot: 4 },
      ]),
    );
    c.walk('a', 'b', 'hi');
    const now = { t: 1000 };
    for (let i = 0; i < 4; i++) c.step('a', 0.05, (now.t += 50));

    // b exits: the next sync prunes the conversation; nothing is left to animate.
    c.sync(
      floors([
        { id: 'a', slot: 0 },
        { id: 'b', slot: 4, status: 'exited' },
      ]),
    );
    expect(c.talkFor('a')).toBeUndefined();
    expect(c.step('a', 0.05, now.t + 50)).toEqual([]);

    // b's floor (the whole workspace) disappears: same.
    const c2 = new Conversations();
    c2.sync(
      floors([
        { id: 'a', slot: 0 },
        { id: 'b', slot: 4 },
      ]),
    );
    c2.walk('a', 'b', 'hi');
    c2.sync([{ agents: [{ id: 'a', slot: slot(0), status: 'working' }] }]);
    expect(c2.talkFor('a')).toBeUndefined();
    expect(c2.step('a', 0.05, 2000)).toEqual([]);
  });

  it('never animates the same message twice (rebuild/replay/duplicate events)', () => {
    const c = new Conversations();
    c.sync(
      floors([
        { id: 'a', slot: 0 },
        { id: 'b', slot: 4 },
      ]),
    );
    expect(c.walk('a', 'b', 'one', 'msg:1')).toBe('walk');
    expect(c.walk('a', 'b', 'one', 'msg:1')).toBe('ignore');
    expect(c.countFor('a')).toBe(1);
    // A different message is a different conversation step and is queued behind it.
    expect(c.walk('a', 'b', 'two', 'msg:2')).toBe('walk');
    expect(c.countFor('a')).toBe(2);
  });

  it('queues several conversations and runs them one after another', () => {
    const c = new Conversations();
    c.sync(
      floors([
        { id: 'a', slot: 0 },
        { id: 'b', slot: 4 },
      ]),
    );
    c.walk('a', 'b', 'first', 'm1');
    c.walk('a', 'b', 'second', 'm2');
    const now = { t: 1000 };
    expect(run(c, 'a', walkTime(0, 4), now).map((e) => e.kind)).toContain('talk');
    expect(c.talkFor('a')?.text).toBe('first');
    run(c, 'a', TALK_MS / 1000 + walkTime(0, 4) + 1, now);
    expect(c.talkFor('a')?.text).toBe('second');
  });

  it('does not walk across floors: it falls back to a note at the target', () => {
    const c = new Conversations();
    c.sync(
      floors(
        [
          { id: 'a', slot: 0 },
          { id: 'b', slot: 4 },
        ],
        [{ id: 'c', slot: 0 }],
      ),
    );
    expect(c.walk('a', 'c', 'hi')).toBe('notice');
    expect(c.countFor('a')).toBe(0);
    expect(c.walk('a', 'nobody', 'hi')).toBe('ignore');
    expect(c.walk('ghost', 'b', 'hi')).toBe('notice');
  });

  it('follows agents that move to another office when the plan changes', () => {
    const c = new Conversations();
    c.sync(
      floors([
        { id: 'a', slot: 0 },
        { id: 'b', slot: 4 },
      ]),
    );
    c.walk('a', 'b', 'hi');
    const now = { t: 1000 };
    for (let i = 0; i < 3; i++) c.step('a', 0.05, (now.t += 50));
    // Resize widens the floor and re-flows agent b into another office.
    const wide = floorPlan(4);
    c.sync([
      {
        agents: [
          { id: 'a', slot: wide.offices[0]!, status: 'working' },
          { id: 'b', slot: wide.offices[6]!, status: 'working' },
        ],
      },
    ]);
    c.invalidatePaths(0);
    const pose = c.poseFor('a')!;
    expect(pose.walking).toBe(true);
    expect(c.talkFor('a')?.toId).toBe('b');
    const events = run(c, 'a', 60, now);
    expect(events.map((e) => e.kind)).toContain('talk');
    const finished = run(c, 'a', TALK_MS / 1000 + 60, now);
    expect(finished.map((e) => e.kind)).toContain('back');
    run(c, 'a', 60, now);
    expect(c.talkFor('a')).toBeUndefined();
  });
});
