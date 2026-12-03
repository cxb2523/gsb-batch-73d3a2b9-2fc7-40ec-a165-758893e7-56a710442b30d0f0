import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeRhythmLayout,
  createWordNotes,
  isProgressInHitWindow,
  noteScreenPosition,
  RHYTHM_LANES
} from '../../src/game/rhythm.ts';
import {
  advanceNotes,
  applyCompletedWordStats,
  applyHitStats,
  applyMissedPressStats,
  applyMissedWordStats,
  buildWordNotes,
  computeWpm,
  createGameClock,
  createRound,
  elapsedPlayMs,
  evaluateKeyPress,
  pauseClock,
  resumeClock,
  shiftJudgmentsForPause,
  takeNextWord,
  transitionToNextWord
} from '../../src/game/rhythmEngine.ts';
import type { HitJudgment, WordItem } from '../../src/types/game.ts';

const DESKTOP = computeRhythmLayout(1280, 800, false);
const MOBILE = computeRhythmLayout(390, 844, true);

const makeWord = (text: string, id = 'w-1'): WordItem => ({
  id,
  text,
  typedIndex: 0,
  isCompleted: false
});

/** Deterministic sequence generator so note placement is reproducible. */
const seeded = (values: number[]) => {
  let i = 0;
  return () => values[i++ % values.length];
};

describe('shared strike-line layout', () => {
  test('desktop and mobile strike lines match the documented ratios', () => {
    assert.equal(DESKTOP.strikeY, 800 * 0.72);
    assert.equal(MOBILE.strikeY, 844 * 0.5);
  });

  test('hit window is symmetric around the strike line and derived from the circle overlap', () => {
    const desktopTolerance = (DESKTOP.ringRadius + DESKTOP.noteRadius) / DESKTOP.strikeY;
    assert.ok(Math.abs(DESKTOP.hitWindowMin - (1 - desktopTolerance)) < 1e-9);
    assert.ok(Math.abs(DESKTOP.hitWindowMax - (1 + desktopTolerance)) < 1e-9);
    // Both halves of the window have the same width.
    assert.ok(Math.abs((1 - DESKTOP.hitWindowMin) - (DESKTOP.hitWindowMax - 1)) < 1e-9);
    // Miss threshold coincides with leaving the window (nothing hittable is
    // already counted as missed).
    assert.equal(DESKTOP.missProgress, DESKTOP.hitWindowMax);
  });

  test('note screen Y is computed from the strike line, not a separate scale', () => {
    const atLine = noteScreenPosition(0, 1, DESKTOP);
    assert.equal(atLine.y, DESKTOP.strikeY);
    const atTop = noteScreenPosition(0, 0, DESKTOP);
    assert.equal(atTop.y, 0);
    const half = noteScreenPosition(0, 0.5, DESKTOP);
    assert.equal(half.y, DESKTOP.strikeY * 0.5);
  });

  test('lane X positions stay inside the canvas', () => {
    for (let lane = 0; lane < RHYTHM_LANES; lane++) {
      const pos = noteScreenPosition(lane, 0.5, DESKTOP);
      assert.ok(pos.x > 0 && pos.x < DESKTOP.width);
      assert.equal(pos.x, (lane + 1) * DESKTOP.laneWidth);
    }
  });

  test('mobile keyboard moves the strike line and the window follows it', () => {
    // Same viewport height: the mobile keyboard pulls the strike line upward.
    const desktopTall = computeRhythmLayout(1280, 844, false);
    assert.ok(MOBILE.strikeY < desktopTall.strikeY);

    // The window is rebuilt from the same ring/note geometry above that line.
    const mobileTolerance = (MOBILE.ringRadius + MOBILE.noteRadius) / MOBILE.strikeY;
    assert.ok(Math.abs(MOBILE.hitWindowMax - (1 + mobileTolerance)) < 1e-9);

    // A progress inside the desktop window but outside the narrower (higher)
    // mobile window is rejected once the keyboard moves the line.
    const desktopOnly = 0.895;
    assert.equal(isProgressInHitWindow(desktopOnly, desktopTall), true);
    assert.equal(isProgressInHitWindow(desktopOnly, MOBILE), false);
  });
});

describe('judgment window consistency', () => {
  const word = makeWord('abcd', 'w-hit');

  test('a press while the note is still far above is judged EARLY, not accepted', () => {
    const notes = createWordNotes('abcd', 'w-hit', { random: seeded([0, 0, 0, 0]) });
    const layout = DESKTOP;
    // Move the first note to 0.3 progress (visibly above the ring).
    notes[0].progress = 0.3;
    const result = evaluateKeyPress('a', word, notes, layout);
    assert.equal(result.reason, 'EARLY');
    assert.equal(result.judgment, 'MISS');
  });

  test('a press after the note passed the window is judged LATE, not accepted', () => {
    const notes = createWordNotes('abcd', 'w-hit', { random: seeded([0, 0, 0, 0]) });
    notes[0].progress = DESKTOP.hitWindowMax + 0.05;
    const result = evaluateKeyPress('a', word, notes, DESKTOP);
    assert.equal(result.reason, 'LATE');
    assert.equal(result.judgment, 'MISS');
  });

  test('a press exactly on the strike line is ACCEPTED and graded PERFECT', () => {
    const notes = createWordNotes('abcd', 'w-hit', { random: seeded([0, 0, 0, 0]) });
    notes[0].progress = 1;
    const result = evaluateKeyPress('a', word, notes, DESKTOP);
    assert.equal(result.reason, 'ACCEPTED');
    assert.equal(result.judgment, 'PERFECT');
    assert.equal(result.points, 300);
  });

  test('window edges are inclusive and hittable on both sides', () => {
    const notes = createWordNotes('abcd', 'w-hit', { random: seeded([0, 0, 0, 0]) });
    notes[0].progress = DESKTOP.hitWindowMin;
    assert.equal(evaluateKeyPress('a', word, notes, DESKTOP).reason, 'ACCEPTED');

    notes[0].progress = DESKTOP.hitWindowMax;
    assert.equal(evaluateKeyPress('a', word, notes, DESKTOP).reason, 'ACCEPTED');
  });

  test('wrong key inside the window is rejected but consumes the press, not the note', () => {
    const notes = createWordNotes('abcd', 'w-hit', { random: seeded([0, 0, 0, 0]) });
    notes[0].progress = 1;
    const result = evaluateKeyPress('z', word, notes, DESKTOP);
    assert.equal(result.reason, 'WRONG');
    assert.equal(result.judgment, 'MISS');
    assert.equal(result.note?.id, notes[0].id);
  });

  test('visually in the circle is exactly hittable (pixel invariant)', () => {
    for (const layout of [DESKTOP, MOBILE]) {
      // Centre-to-centre distance at the window edges equals ring + note radius.
      const innerEdgeY = noteScreenPosition(0, layout.hitWindowMin, layout).y;
      const outerEdgeY = noteScreenPosition(0, layout.hitWindowMax, layout).y;
      const overlap = layout.ringRadius + layout.noteRadius;

      // At the edges the two circles just touch (visually inside).
      assert.ok(Math.abs(layout.strikeY - innerEdgeY - overlap) < 1e-6);
      assert.ok(Math.abs(outerEdgeY - layout.strikeY - overlap) < 1e-6);

      // Inside both edges: hittable. Beyond either edge: not hittable.
      const justInside = noteScreenPosition(0, layout.hitWindowMin + 0.001, layout).y;
      const justPast = noteScreenPosition(0, layout.hitWindowMax + 0.001, layout).y;
      assert.ok(layout.strikeY - justInside < overlap);
      assert.ok(justPast - layout.strikeY < overlap + 1); // just past, still close
      assert.equal(
        isProgressInHitWindow(layout.hitWindowMin + 0.001, layout),
        true
      );
      assert.equal(
        isProgressInHitWindow(layout.hitWindowMax + 0.001, layout),
        false
      );
    }
  });

  test('judgment window moves with the mobile-keyboard strike line', () => {
    const desktopTall = computeRhythmLayout(1280, 844, false);
    const progress = 0.895; // Inside the desktop window, outside the mobile one.
    assert.equal(isProgressInHitWindow(progress, desktopTall), true);
    assert.equal(isProgressInHitWindow(progress, MOBILE), false);
  });
});

describe('note generation and word changes', () => {
  test('new word notes are regenerated above the top of the screen', () => {
    const notes = createWordNotes('flow', 'w-new', { random: seeded([0, 0, 0, 0]) });
    for (const note of notes) {
      assert.ok(note.progress <= 0, `note ${note.charIndex} starts at/above top edge`);
      assert.equal(note.hit, false);
      assert.equal(note.missed, false);
    }
  });

  test('transitionToNextWord drops every note from the previous word', () => {
    const oldNotes = createWordNotes('old', 'w-old', { random: seeded([0, 0, 0, 0]) });
    oldNotes[0].progress = 0.9;
    oldNotes[1].hit = true;

    const transition = transitionToNextWord('new', 'w-next', DESKTOP, seeded([0, 0, 0]));

    assert.equal(transition.word.id, 'w-next');
    assert.equal(transition.word.text, 'new');
    assert.equal(transition.word.typedIndex, 0);
    assert.deepEqual(
      transition.notes.map(n => n.wordId),
      ['w-next', 'w-next', 'w-next']
    );
    assert.ok(transition.notes.every(n => n.progress <= 0));
    // Nothing from the old word survives.
    assert.ok(transition.notes.every(n => n.wordId !== 'w-old'));
  });

  test('advancing the queue keeps a stable queue and pairs a new word with new notes', () => {
    const selection = takeNextWord(
      ['second', 'third'],
      () => 'fresh',
      'word-round',
      () => 0.42
    );
    assert.equal(selection.text, 'second');
    assert.deepEqual(selection.queue, ['third', 'fresh']);
    assert.match(selection.wordId, /^word-round-/);

    const transition = transitionToNextWord(selection.text, selection.wordId, DESKTOP, seeded([0, 0]));
    assert.equal(transition.notes.length, 'second'.length);
    assert.ok(transition.notes.every(n => n.wordId === selection.wordId));
  });

  test('buildWordNotes seeds x/y from the shared layout', () => {
    const notes = buildWordNotes(
      { wordText: 'ab', wordId: 'w-xy', queue: [] },
      DESKTOP,
      seeded([0, 0.5])
    );
    for (const note of notes) {
      const expected = noteScreenPosition(note.laneIndex, note.progress, DESKTOP);
      assert.equal(note.x, expected.x);
      assert.equal(note.y, expected.y);
    }
  });

  test('advanceNotes only moves notes of the active word and never revives hit notes', () => {
    const word = makeWord('ab', 'w-adv');
    const notes = createWordNotes('ab', 'w-adv', { random: seeded([0, 0]) });
    notes[0].hit = true;
    notes[1].progress = 0.5;

    const tick = advanceNotes(notes, 1, DESKTOP, 0.7, word);
    assert.equal(tick.notes[0].progress, notes[0].progress);
    assert.equal(tick.notes[0].hit, true);
    assert.ok(tick.notes[1].progress > 0.5);
  });

  test('a target note past the layout miss threshold flags the word as missed', () => {
    const word = makeWord('a', 'w-miss');
    const notes: ReturnType<typeof createWordNotes> = [
      {
        id: 'w-miss-0',
        char: 'a',
        wordId: 'w-miss',
        charIndex: 0,
        laneIndex: 0,
        progress: DESKTOP.missProgress - 0.001,
        x: 0,
        y: 0,
        hit: false,
        missed: false
      }
    ];
    const tick = advanceNotes(notes, 1, DESKTOP, 0.7, word);
    assert.equal(tick.notes[0].missed, true);
    assert.equal(tick.targetMissed, true);
  });
});

describe('pause clock', () => {
  test('pausing freezes elapsed play time and resuming does not count the pause', () => {
    let clock = createGameClock(1000);
    assert.equal(elapsedPlayMs(clock, 2000), 1000);

    clock = pauseClock(clock, 2000);
    // While paused, elapsed stays at the value at pause time.
    assert.equal(elapsedPlayMs(clock, 9000), 1000);

    clock = resumeClock(clock, 9000);
    // 7 seconds were spent paused; only the active time counts.
    assert.equal(elapsedPlayMs(clock, 11000), 3000);
  });

  test('pausing twice does not double-count and resume without pause is a no-op', () => {
    let clock = createGameClock(0);
    clock = pauseClock(clock, 100);
    clock = pauseClock(clock, 500);
    clock = resumeClock(clock, 1000); // 900ms paused
    assert.equal(clock.pausedAccumMs, 900);
    assert.equal(elapsedPlayMs(clock, 2000), 1100);
  });

  test('WPM uses active play time so a pause cannot inflate or deflate it', () => {
    const stats = {
      correctLettersTyped: 50,
      // remaining fields are not read by computeWpm
    } as unknown as Parameters<typeof computeWpm>[0];
    let clock = createGameClock(0);
    // 50 correct letters over 1 minute of play = 10 WPM.
    assert.equal(computeWpm(stats, clock, 60000), 10);

    clock = pauseClock(clock, 60000);
    clock = resumeClock(clock, 360000); // paused for 5 minutes
    assert.equal(computeWpm(stats, clock, 360000), 10);
  });

  test('judgment timestamps are shifted by paused duration so feedback survives resume', () => {
    const judgments: HitJudgment[] = [
      { id: 'a', type: 'PERFECT', x: 1, y: 1, timestamp: 100, text: 'PERFECT', color: '#fff' }
    ];
    const shifted = shiftJudgmentsForPause(judgments, 5000);
    assert.equal(shifted[0].timestamp, 5100);
    assert.deepEqual(shiftJudgmentsForPause(judgments, 0), judgments);
  });
});

describe('round lifecycle: restart and menu cleanup', () => {
  test('createRound zeroes stats and empty visuals regardless of a previous round', () => {
    const round = createRound({
      layout: DESKTOP,
      drawWord: () => 'first',
      queueLength: 3,
      now: 1000
    });

    assert.equal(round.stats.score, 0);
    assert.equal(round.stats.combo, 0);
    assert.equal(round.stats.multiplier, 1);
    assert.equal(round.stats.missedWordsCount, 0);
    assert.equal(round.clock.pausedAccumMs, 0);
    assert.equal(round.clock.pausedAt, null);
    assert.equal(round.word.text, 'first');
    assert.equal(round.word.typedIndex, 0);
    assert.deepEqual(round.queue, ['first', 'first', 'first']);
    assert.equal(round.notes.length, 'first'.length);
    assert.ok(round.notes.every(n => n.wordId === round.word.id && n.progress <= 0));
  });

  test('two consecutive rounds share no note ids or stale word ids', () => {
    const first = createRound({ layout: DESKTOP, drawWord: () => 'aaa', now: 10 });
    const second = createRound({ layout: DESKTOP, drawWord: () => 'bbb', now: 20 });

    assert.notEqual(first.word.id, second.word.id);
    const firstIds = new Set(first.notes.map(n => n.id));
    for (const note of second.notes) {
      assert.ok(!firstIds.has(note.id));
      assert.equal(note.wordId, second.word.id);
    }
  });
});

describe('scoring, combo and lives rules preserved', () => {
  const base = createRound({ layout: DESKTOP, drawWord: () => 'test', now: 0 }).stats;

  test('perfect hits award 300 x multiplier and grow combo / max combo', () => {
    const s1 = applyHitStats(base, 'PERFECT', 300);
    assert.equal(s1.score, 300);
    assert.equal(s1.combo, 1);
    assert.equal(s1.maxCombo, 1);
    assert.equal(s1.perfectCount, 1);

    let s2 = s1;
    for (let i = 0; i < 9; i++) s2 = applyHitStats(s2, 'GOOD', 100);
    assert.equal(s2.combo, 10);
    assert.equal(s2.multiplier, 2); // 1 + floor(10/10)
  });

  test('multiplier caps at x4', () => {
    let s = base;
    for (let i = 0; i < 40; i++) s = applyHitStats(s, 'GREAT', 200);
    assert.equal(s.multiplier, 4);
  });

  test('early / wrong presses reset combo and multiplier but do not lose a life', () => {
    const afterHit = applyHitStats(base, 'PERFECT', 300);
    const afterMiss = applyMissedPressStats(afterHit);
    assert.equal(afterMiss.combo, 0);
    assert.equal(afterMiss.multiplier, 1);
    assert.equal(afterMiss.missedWordsCount, 0);
    assert.equal(afterMiss.missCount, 1);
    // An early/late press is not counted as a typed letter (original rule).
    assert.equal(afterMiss.totalLettersTyped, afterHit.totalLettersTyped);
  });

  test('a wrong key counts toward typed letters and lowers accuracy', () => {
    const afterHit = applyHitStats(base, 'PERFECT', 300);
    const afterWrong = applyMissedPressStats(afterHit, true);
    assert.equal(afterWrong.combo, 0);
    assert.equal(afterWrong.missedWordsCount, 0);
    assert.equal(afterWrong.totalLettersTyped, afterHit.totalLettersTyped + 1);
    assert.ok(afterWrong.accuracy < afterHit.accuracy);
  });

  test('three missed words end the game; two do not', () => {
    let s = base;
    let first = applyMissedWordStats(s);
    assert.equal(first.gameOver, false);
    let second = applyMissedWordStats(first.stats);
    assert.equal(second.gameOver, false);
    s = second.stats;
    let third = applyMissedWordStats(s);
    assert.equal(third.gameOver, true);
    assert.equal(third.stats.missedWordsCount, 3);
  });

  test('level thresholds are unchanged (4 / 10 / 18 words)', () => {
    let stats = base;
    let at4 = applyCompletedWordStats({ ...stats, completedWordsCount: 3 });
    assert.equal(at4.stats.level, 2);
    assert.equal(at4.stats.activeDifficulty, 'medium');
    assert.equal(at4.leveledUp, true);

    let at10 = applyCompletedWordStats({ ...stats, completedWordsCount: 9 });
    assert.equal(at10.stats.level, 3);
    assert.equal(at10.stats.currentSpeed, 1.45);

    let at18 = applyCompletedWordStats({ ...stats, completedWordsCount: 17 });
    assert.equal(at18.stats.level, 4);
    assert.equal(at18.stats.activeDifficulty, 'expert');
    assert.equal(at18.stats.currentSpeed, 1.85);
  });

  test('completed word increments count without touching score or lives', () => {
    const result = applyCompletedWordStats(base);
    assert.equal(result.stats.completedWordsCount, 1);
    assert.equal(result.stats.score, 0);
    assert.equal(result.stats.missedWordsCount, 0);
  });
});
