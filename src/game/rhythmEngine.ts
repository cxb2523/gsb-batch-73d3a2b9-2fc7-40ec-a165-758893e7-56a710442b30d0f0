import type {
  Difficulty,
  GameStats,
  HitJudgment,
  JudgmentType,
  NoteNode,
  WordItem
} from '../types/game';
import {
  computeRhythmLayout,
  createWordNotes,
  gradeHit,
  isProgressInHitWindow,
  judgmentColor,
  judgmentPoints,
  noteScreenPosition,
  type RhythmLayout
} from './rhythm.ts';

// ---------------------------------------------------------------------------
// Timing / pause clock
// ---------------------------------------------------------------------------

export interface GameClock {
  startTime: number;
  /** Total milliseconds spent paused during the current round. */
  pausedAccumMs: number;
  /** Timestamp when the current pause began, or null when running. */
  pausedAt: number | null;
}

export function createGameClock(now: number): GameClock {
  return { startTime: now, pausedAccumMs: 0, pausedAt: null };
}

/** Freezes the clock. Idempotent while already paused. */
export function pauseClock(clock: GameClock, now: number): GameClock {
  if (clock.pausedAt !== null) return clock;
  return { ...clock, pausedAt: now };
}

/** Resumes the clock, accumulating the paused duration so it is not counted. */
export function resumeClock(clock: GameClock, now: number): GameClock {
  if (clock.pausedAt === null) return clock;
  const pausedFor = Math.max(0, now - clock.pausedAt);
  return {
    startTime: clock.startTime,
    pausedAccumMs: clock.pausedAccumMs + pausedFor,
    pausedAt: null
  };
}

/** Active (unpaused) elapsed time in milliseconds. */
export function elapsedPlayMs(clock: GameClock, now: number): number {
  const frozenUntil = clock.pausedAt ?? now;
  return Math.max(0, frozenUntil - clock.startTime - clock.pausedAccumMs);
}

/**
 * Moves judgment timestamps forward by the paused duration so their on-screen
 * lifetime does not expire while the game is frozen.
 */
export function shiftJudgmentsForPause(
  judgments: HitJudgment[],
  pausedForMs: number
): HitJudgment[] {
  if (pausedForMs <= 0) return judgments;
  return judgments.map(j => ({ ...j, timestamp: j.timestamp + pausedForMs }));
}

// ---------------------------------------------------------------------------
// Note stepping / word miss detection
// ---------------------------------------------------------------------------

/** Fall speed applied to `progress` per second, matching the original tuning. */
export function fallRate(currentSpeed: number): number {
  return (currentSpeed || 0.7) * 0.45;
}

export interface TickNotesResult {
  notes: NoteNode[];
  /** True when the current target letter passed the visible window untouched. */
  targetMissed: boolean;
  /** True when every note of the active word is already hit or missed. */
  wordExhausted: boolean;
}

/**
 * Advances every active note. Notes are marked missed once they reach the
 * layout's miss threshold, which is derived from the same strike line used by
 * the renderer and input handler.
 */
export function advanceNotes(
  notes: NoteNode[],
  deltaSeconds: number,
  layout: RhythmLayout,
  currentSpeed: number,
  activeWord: WordItem | null
): TickNotesResult {
  const step = Math.max(0, deltaSeconds) * fallRate(currentSpeed);

  const updated = notes.map(note => {
    if (note.hit || note.missed) return note;
    const progress = note.progress + step;
    return {
      ...note,
      progress,
      // Strictly past the window: the last hittable progress stays hittable.
      missed: progress > layout.missProgress
    };
  });

  let targetMissed = false;
  let wordExhausted = false;

  if (activeWord) {
    const target = updated.find(
      n => n.wordId === activeWord.id && n.charIndex === activeWord.typedIndex && !n.hit
    );

    if (target && target.missed) {
      targetMissed = true;
    }

    const wordNotes = updated.filter(n => n.wordId === activeWord.id);
    wordExhausted =
      wordNotes.length > 0 &&
      wordNotes.every(n => n.hit || n.missed) &&
      activeWord.typedIndex < activeWord.text.length;
  }

  return { notes: updated, targetMissed, wordExhausted };
}

// ---------------------------------------------------------------------------
// Key press evaluation
// ---------------------------------------------------------------------------

export type PressReason = 'ACCEPTED' | 'EARLY' | 'LATE' | 'WRONG' | 'NO_TARGET';

export interface PressEvaluation {
  reason: PressReason;
  judgment: JudgmentType | null;
  points: number;
  color: string;
  /** Feedback label rendered above the note. */
  text: string;
  note: NoteNode | null;
}

export function findTargetNote(
  notes: NoteNode[],
  word: WordItem
): NoteNode | undefined {
  return notes.find(
    n => n.wordId === word.id && n.charIndex === word.typedIndex && !n.hit && !n.missed
  );
}

/**
 * Evaluates a keystroke against the active word using the shared layout.
 * A press is only accepted when the target note's progress is inside the same
 * interval that the canvas treats as the target circles.
 */
export function evaluateKeyPress(
  pressedChar: string,
  word: WordItem,
  notes: NoteNode[],
  layout: RhythmLayout
): PressEvaluation {
  const target = findTargetNote(notes, word);

  if (!target) {
    return { reason: 'NO_TARGET', judgment: null, points: 0, color: '', text: '', note: null };
  }

  if (!isProgressInHitWindow(target.progress, layout)) {
    const early = target.progress < layout.hitWindowMin;
    return {
      reason: early ? 'EARLY' : 'LATE',
      judgment: 'MISS',
      points: 0,
      color: '#f59e0b',
      text: early ? 'TEMPRANO' : 'TARDE',
      note: target
    };
  }

  if (pressedChar.toLowerCase() !== word.text[word.typedIndex]?.toLowerCase()) {
    return {
      reason: 'WRONG',
      judgment: 'MISS',
      points: 0,
      color: '#f59e0b',
      text: 'MISS',
      note: target
    };
  }

  const judgment = gradeHit(target.progress, layout);
  return {
    reason: 'ACCEPTED',
    judgment,
    points: judgmentPoints(judgment),
    color: judgmentColor(judgment),
    text: judgment,
    note: target
  };
}

// ---------------------------------------------------------------------------
// Stats transforms (score / combo / lives rules preserved)
// ---------------------------------------------------------------------------

export interface LevelProgressResult {
  stats: GameStats;
  leveledUp: boolean;
}

export function applyHitStats(stats: GameStats, judgment: Exclude<JudgmentType, 'MISS'>, points: number): GameStats {
  const newCombo = stats.combo + 1;
  const newMaxCombo = Math.max(stats.maxCombo, newCombo);
  const newMultiplier = Math.min(4, 1 + Math.floor(newCombo / 10));
  const earnedScore = points * newMultiplier;
  const newTotal = stats.totalLettersTyped + 1;
  const newCorrect = stats.correctLettersTyped + 1;

  return {
    ...stats,
    score: stats.score + earnedScore,
    combo: newCombo,
    maxCombo: newMaxCombo,
    multiplier: newMultiplier,
    perfectCount: stats.perfectCount + (judgment === 'PERFECT' ? 1 : 0),
    greatCount: stats.greatCount + (judgment === 'GREAT' ? 1 : 0),
    goodCount: stats.goodCount + (judgment === 'GOOD' ? 1 : 0),
    totalLettersTyped: newTotal,
    correctLettersTyped: newCorrect,
    accuracy: (newCorrect / newTotal) * 100
  };
}

/**
 * A rejected keystroke resets combo and multiplier and costs one miss.
 * `countAsTyped` mirrors the original rules: a wrong key counts toward the
 * typed total (hurting accuracy), while an early / late press does not.
 */
export function applyMissedPressStats(stats: GameStats, countAsTyped = false): GameStats {
  const base = {
    ...stats,
    combo: 0,
    multiplier: 1,
    missCount: stats.missCount + 1
  };

  if (!countAsTyped) return base;

  const newTotal = stats.totalLettersTyped + 1;
  return {
    ...base,
    totalLettersTyped: newTotal,
    accuracy: (stats.correctLettersTyped / newTotal) * 100
  };
}

export interface MissedWordResult {
  stats: GameStats;
  gameOver: boolean;
}

/** A whole word fell through: costs a life; three lost lives end the round. */
export function applyMissedWordStats(stats: GameStats): MissedWordResult {
  const missedWordsCount = (stats.missedWordsCount || 0) + 1;
  return {
    stats: {
      ...stats,
      combo: 0,
      multiplier: 1,
      missCount: stats.missCount + 1,
      missedWordsCount
    },
    gameOver: missedWordsCount >= 3
  };
}

/** Word finished successfully: level / difficulty / speed thresholds unchanged. */
export function applyCompletedWordStats(stats: GameStats): LevelProgressResult {
  const completedWordsCount = (stats.completedWordsCount || 0) + 1;

  let level = 1;
  let activeDifficulty: Difficulty = 'easy';
  let currentSpeed = 0.7;

  if (completedWordsCount >= 18) {
    level = 4;
    activeDifficulty = 'expert';
    currentSpeed = 1.85;
  } else if (completedWordsCount >= 10) {
    level = 3;
    activeDifficulty = 'hard';
    currentSpeed = 1.45;
  } else if (completedWordsCount >= 4) {
    level = 2;
    activeDifficulty = 'medium';
    currentSpeed = 1.05;
  } else {
    level = 1;
    activeDifficulty = 'easy';
    currentSpeed = Math.min(1.0, 0.7 + completedWordsCount * 0.08);
  }

  return {
    stats: {
      ...stats,
      completedWordsCount,
      level,
      activeDifficulty,
      currentSpeed
    },
    leveledUp: level > (stats.level || 1)
  };
}

export function computeWpm(stats: GameStats, clock: GameClock, now: number): number {
  const elapsedMs = elapsedPlayMs(clock, now);
  if (elapsedMs <= 0) return 0;
  return Math.round((stats.correctLettersTyped / 5) / (elapsedMs / 60000));
}

// ---------------------------------------------------------------------------
// Round / word lifecycle helpers
// ---------------------------------------------------------------------------

export interface RoundSeed {
  wordText: string;
  wordId: string;
  queue: string[];
}

/** Fresh notes for a word, positioned with the shared layout. */
export function buildWordNotes(
  seed: RoundSeed,
  layout: RhythmLayout,
  random: () => number = Math.random
): NoteNode[] {
  const notes = createWordNotes(seed.wordText, seed.wordId, { random });

  return notes.map(note => {
    const pos = noteScreenPosition(note.laneIndex, note.progress, layout);
    return { ...note, x: pos.x, y: pos.y };
  });
}

/**
 * Replaces the active word with the next one and regenerates its notes from
 * above the screen. The returned notes contain nothing from the old word, so
 * assigning them discards every stale falling note at once.
 */
export function transitionToNextWord(
  nextText: string,
  nextId: string,
  layout: RhythmLayout,
  random: () => number = Math.random
): { word: WordItem; notes: NoteNode[] } {
  const notes = buildWordNotes(
    { wordText: nextText, wordId: nextId, queue: [] },
    layout,
    random
  );
  return {
    word: { id: nextId, text: nextText, typedIndex: 0, isCompleted: false },
    notes
  };
}

export interface NextWordSelection {
  text: string;
  wordId: string;
  queue: string[];
}

/**
 * Pops the next queued word (or draws a fresh one) and appends a replacement so
 * the queue length stays stable across word changes.
 */
export function takeNextWord(
  queue: string[],
  drawWord: () => string,
  idPrefix: string,
  random: () => number = Math.random
): NextWordSelection {
  const text = queue[0] ?? drawWord();
  const remainder = queue.length > 0 ? queue.slice(1) : [];
  return {
    text,
    wordId: `${idPrefix}-${Math.floor(random() * 1_000_000)}`,
    queue: [...remainder, drawWord()]
  };
}

export interface RoundStart {
  word: WordItem;
  queue: string[];
  notes: NoteNode[];
  stats: GameStats;
  clock: GameClock;
}

export interface StartRoundOptions {
  layout: RhythmLayout;
  drawWord: () => string;
  queueLength?: number;
  now: number;
  random?: () => number;
  idPrefix?: string;
}

export function initialRhythmStats(now: number): GameStats {
  return {
    score: 0,
    combo: 0,
    maxCombo: 0,
    multiplier: 1,
    perfectCount: 0,
    greatCount: 0,
    goodCount: 0,
    missCount: 0,
    missedWordsCount: 0,
    currentSpeed: 0.7,
    totalLettersTyped: 0,
    correctLettersTyped: 0,
    completedWordsCount: 0,
    level: 1,
    activeDifficulty: 'easy',
    startTime: now,
    wpm: 0,
    accuracy: 100
  };
}

/**
 * Builds the complete fresh state for a new round: a first word, its queue,
 * regenerated notes, zeroed statistics and a zeroed pause-aware clock. Nothing
 * from a previous round can leak through this helper.
 */
export function createRound(options: StartRoundOptions): RoundStart {
  const random = options.random ?? Math.random;
  const queueLength = options.queueLength ?? 6;
  const idPrefix = options.idPrefix ?? `word-${options.now}`;

  const firstText = options.drawWord();
  const firstId = `${idPrefix}-0`;

  const queue = Array.from({ length: queueLength }, () => options.drawWord());
  const notes = buildWordNotes(
    { wordText: firstText, wordId: firstId, queue: [] },
    options.layout,
    random
  );

  return {
    word: { id: firstId, text: firstText, typedIndex: 0, isCompleted: false },
    queue,
    notes,
    stats: initialRhythmStats(options.now),
    clock: createGameClock(options.now)
  };
}

/** Layout factory re-exported so tests and the app share one entry point. */
export { computeRhythmLayout };
export type { RhythmLayout };
