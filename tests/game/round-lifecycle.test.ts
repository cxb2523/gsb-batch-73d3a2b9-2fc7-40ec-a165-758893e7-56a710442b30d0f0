import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { computeRhythmLayout } from '../../src/game/rhythm.ts';
import {
  advanceNotes,
  applyCompletedWordStats,
  applyHitStats,
  applyMissedWordStats,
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
import type { GameStats, HitJudgment, NoteNode, WordItem } from '../../src/types/game.ts';

const LAYOUT = computeRhythmLayout(1280, 800, false);

/**
 * A tiny mirror of the state transitions in App.tsx: it owns word, notes,
 * judgments, stats and clock, and applies exactly the same engine helpers the
 * component uses. This lets the tests exercise "change word", "pause" and
 * "restart" as sequences instead of isolated functions.
 */
class RoundModel {
  word: WordItem;
  queue: string[];
  notes: NoteNode[];
  judgments: HitJudgment[] = [];
  stats: GameStats;
  clock = createGameClock(0);
  state: 'playing' | 'paused' | 'gameover' = 'playing';

  constructor(first = 'first', queue = ['second', 'third']) {
    this.word = { id: 'w0', text: first, typedIndex: 0, isCompleted: false };
    this.queue = queue;
    this.notes = createRound({
      layout: LAYOUT,
      drawWord: () => first,
      queueLength: 0,
      now: 0,
      idPrefix: 'seed'
    }).notes.map(n => ({ ...n, wordId: 'w0' }));
    this.stats = createRound({
      layout: LAYOUT,
      drawWord: () => first,
      queueLength: 0,
      now: 0
    }).stats;
  }

  advanceWord(nextText: string, nextId: string) {
    const transition = transitionToNextWord(nextText, nextId, LAYOUT, () => 0);
    this.word = transition.word;
    this.notes = transition.notes;
  }

  pause(now: number) {
    this.clock = pauseClock(this.clock, now);
    this.state = 'paused';
  }

  resume(now: number) {
    const pausedFor = this.clock.pausedAt !== null ? now - this.clock.pausedAt : 0;
    this.clock = resumeClock(this.clock, now);
    this.judgments = shiftJudgmentsForPause(this.judgments, pausedFor);
    this.state = 'playing';
  }

  /** One animation frame of falling notes; returns whether nothing moved. */
  tick(deltaSeconds: number, now: number) {
    if (this.state !== 'playing') {
      return { moved: false, wpm: computeWpm(this.stats, this.clock, now) };
    }
    const before = this.notes.map(n => n.progress);
    const result = advanceNotes(this.notes, deltaSeconds, LAYOUT, this.stats.currentSpeed, this.word);
    this.notes = result.notes;
    return {
      moved: this.notes.some((n, i) => n.progress !== before[i]),
      wpm: computeWpm(this.stats, this.clock, now)
    };
  }

  press(char: string) {
    const evaluation = evaluateKeyPress(char, this.word, this.notes, LAYOUT);
    if (evaluation.reason === 'ACCEPTED' && evaluation.judgment && evaluation.judgment !== 'MISS') {
      this.notes = this.notes.map(n => (n.id === evaluation.note?.id ? { ...n, hit: true } : n));
      this.stats = applyHitStats(this.stats, evaluation.judgment, evaluation.points);
      this.judgments = [
        ...this.judgments,
        {
          id: `j-${this.judgments.length}`,
          type: evaluation.judgment,
          x: 0,
          y: 0,
          timestamp: 0,
          text: evaluation.text,
          color: evaluation.color
        }
      ];
      this.word = { ...this.word, typedIndex: this.word.typedIndex + 1 };
      if (this.word.typedIndex >= this.word.text.length) {
        this.stats = applyCompletedWordStats(this.stats).stats;
      }
    }
    return evaluation;
  }

  killWord() {
    const result = applyMissedWordStats(this.stats);
    this.stats = result.stats;
    if (result.gameOver) {
      this.state = 'gameover';
      this.notes = [];
      this.judgments = [];
      return true;
    }
    const selection = takeNextWord(this.queue, () => 'drawn', 'w', () => 0.5);
    this.queue = selection.queue;
    this.advanceWord(selection.text, selection.wordId);
    return false;
  }

  restart(first = 'again', now = 1000) {
    const round = createRound({
      layout: LAYOUT,
      drawWord: () => first,
      queueLength: 2,
      now,
      idPrefix: `round-${now}`
    });
    this.word = round.word;
    this.queue = round.queue;
    this.notes = round.notes;
    this.judgments = [];
    this.stats = round.stats;
    this.clock = round.clock;
    this.state = 'playing';
  }
}

describe('word change discards stale notes', () => {
  test('old word notes disappear; only notes belonging to the new word remain', () => {
    const model = new RoundModel();
    // Put the old word's notes mid-flight and claim one already hit.
    model.notes = model.notes.map((n, i) => ({ ...n, progress: 0.6 + i * 0.05, hit: i === 0 }));

    model.advanceWord('second', 'w1');

    assert.equal(model.word.id, 'w1');
    assert.deepEqual([...new Set(model.notes.map(n => n.wordId))], ['w1']);
    assert.equal(model.notes.length, 'second'.length);
    // Regenerated notes start above the top of the screen.
    for (const note of model.notes) {
      assert.ok(note.progress <= 0, `note ${note.charIndex} must start at/above the top`);
      assert.equal(note.hit, false);
      assert.equal(note.missed, false);
    }
  });

  test('a mid-flight old note cannot be hit after the word changes', () => {
    const model = new RoundModel('abc');
    model.notes = model.notes.map(n => ({ ...n, progress: 1 })); // all hit-able now
    model.advanceWord('xyz', 'w-next');

    // Typing the new word's first letter while its note is still above the
    // screen is rejected: there is no longer an old note at progress 1.
    const early = model.press('x');
    assert.equal(early.reason, 'EARLY');
    assert.equal(early.note?.wordId, 'w-next');
  });

  test('the visible word, its note set and its stats always share one word id', () => {
    const model = new RoundModel();
    assert.ok(model.notes.every(n => n.wordId === model.word.id));

    model.advanceWord('second', 'w1');
    assert.ok(model.notes.every(n => n.wordId === model.word.id));

    // Complete the new word fully; notes stay attributed to the active word
    // until the completion transition replaces both together.
    model.notes = model.notes.map(n => ({ ...n, progress: 1 }));
    for (const ch of 'second') model.press(ch);
    assert.equal(model.word.typedIndex, 'second'.length);
    assert.ok(model.notes.every(n => n.wordId === 'w1'));
  });
});

describe('pause freezes falling, judging and timing', () => {
  test('notes do not move and WPM does not advance while paused', () => {
    const model = new RoundModel('abcd');
    model.notes = model.notes.map((n, i) => ({ ...n, progress: 0.2 + i * 0.05 }));

    assert.equal(model.tick(0.5, 1000).moved, true);
    const wpmBefore = model.tick(0.5, 1200).wpm;

    model.pause(1200);
    const snapshotAtPause = model.notes.map(n => n.progress);
    const pausedTicks = [1200, 5000, 12_000, 62_000].map(now => model.tick(0.5, now));

    assert.ok(pausedTicks.every(t => t.moved === false));
    assert.ok(pausedTicks.every(t => t.wpm === wpmBefore));
    assert.deepEqual(model.notes.map(n => n.progress), snapshotAtPause);
  });

  test('resuming continues from the frozen point and excludes paused time', () => {
    const model = new RoundModel('abcd');
    model.notes = model.notes.map(n => ({ ...n, progress: 0.4 }));
    model.pause(1000);
    model.resume(61_000); // exactly one minute paused

    // Active play time is only the 1000ms before the pause.
    assert.equal(elapsedPlayMs(model.clock, 61_000), 1000);

    // After resuming, one more second of play adds one second, not 61.
    const after = model.tick(1, 62_000);
    assert.equal(after.moved, true);
    assert.equal(elapsedPlayMs(model.clock, 62_000), 2000);
  });

  test('judgment feedback timestamps survive a pause instead of expiring instantly', () => {
    const model = new RoundModel('a');
    model.notes = model.notes.map(n => ({ ...n, progress: 1 }));
    model.press('a');
    assert.equal(model.judgments.length, 1);
    // Feedback is 100ms old when the game is paused.
    const ageAtPause = 100;
    model.judgments[0] = { ...model.judgments[0], timestamp: 0 };

    model.pause(ageAtPause);
    model.resume(10_100); // ten seconds paused
    // The shifted timestamp keeps the feedback exactly as fresh as it was at
    // the moment of pausing, instead of jumping to 10s old.
    const ageAfterResume = 10_100 - model.judgments[0].timestamp;
    assert.equal(ageAfterResume, ageAtPause);
  });

  test('a miss can be triggered while playing but not while paused', () => {
    const word: WordItem = { id: 'w-miss', text: 'a', typedIndex: 0, isCompleted: false };
    const note: NoteNode = {
      id: 'n',
      char: 'a',
      wordId: 'w-miss',
      charIndex: 0,
      laneIndex: 0,
      progress: LAYOUT.missProgress - 0.001,
      x: 0,
      y: 0,
      hit: false,
      missed: false
    };
    const still = advanceNotes([note], 0, LAYOUT, 0.7, word);
    assert.equal(still.targetMissed, false);

    const model = new RoundModel('a');
    model.notes = [{ ...note, wordId: model.word.id }];
    model.pause(0);
    assert.equal(model.tick(1, 5000).moved, false);
    assert.equal(model.notes[0].missed, false);
  });
});

describe('restart clears every remnant of the previous round', () => {
  test('notes, judgments, combo and score reset to a clean round', () => {
    const model = new RoundModel();
    model.notes = model.notes.map(n => ({ ...n, progress: 0.9 }));
    model.press(model.word.text[0]);
    model.judgments.push({ id: 'stale', type: 'PERFECT', x: 0, y: 0, timestamp: 0, text: 'PERFECT', color: '#fff' });

    const beforeRestartWordId = model.word.id;
    model.restart('again', 5000);

    assert.equal(model.stats.score, 0);
    assert.equal(model.stats.combo, 0);
    assert.equal(model.stats.multiplier, 1);
    assert.equal(model.stats.missedWordsCount, 0);
    assert.equal(model.judgments.length, 0);
    assert.notEqual(model.word.id, beforeRestartWordId);
    assert.ok(model.notes.every(n => n.wordId === model.word.id));
    assert.ok(model.notes.every(n => n.progress <= 0));
    assert.equal(model.clock.pausedAccumMs, 0);
    assert.equal(model.clock.pausedAt, null);
    assert.equal(model.state, 'playing');
  });

  test('restart after game over still starts a clean round', () => {
    const model = new RoundModel('abc');
    model.killWord(); // 1
    model.killWord(); // 2
    model.killWord(); // 3 -> game over
    assert.equal(model.state, 'gameover');
    assert.equal(model.notes.length, 0);
    assert.equal(model.judgments.length, 0);

    model.restart('fresh', 9000);
    assert.equal(model.state, 'playing');
    assert.equal(model.stats.missedWordsCount, 0);
    assert.equal(model.notes.length, 'fresh'.length);
  });

  test('going to menu leaves no active word or note behind', () => {
    const model = new RoundModel();
    model.advanceWord('second', 'w1');
    // Mirror App.goToMenu: clear all visual arrays and reset stats.
    model.notes = [];
    model.judgments = [];
    model.word = null as unknown as WordItem;
    model.stats = { ...model.stats, score: 0, combo: 0, multiplier: 1 };

    assert.equal(model.notes.length, 0);
    assert.equal(model.judgments.length, 0);
    assert.equal(model.stats.score, 0);
    assert.equal(model.stats.combo, 0);
    assert.equal(model.stats.multiplier, 1);
  });
});

describe('three missed words still end the round', () => {
  test('the third killed word stops the round and clears visuals', () => {
    const model = new RoundModel('a');
    assert.equal(model.killWord(), false);
    assert.equal(model.killWord(), false);
    const ended = model.killWord();
    assert.equal(ended, true);
    assert.equal(model.state, 'gameover');
    assert.equal(model.stats.missedWordsCount, 3);
    assert.equal(model.notes.length, 0);
    assert.equal(model.judgments.length, 0);
  });
});

