import type { JudgmentType, NoteNode } from '../types/game';

/**
 * Shared rhythm-mode geometry and timing rules.
 *
 * The canvas and the keyboard handler MUST both derive their positions and
 * judgment windows from this module so a note that looks like it is inside a
 * target ring is also hittable, and a note that looks past the ring is not.
 */

export const RHYTHM_LANES = 4;

/** Vertical strike-line position as a fraction of the play area height. */
export const DESKTOP_STRIKE_RATIO = 0.72;
export const MOBILE_STRIKE_RATIO = 0.5;

/** Spacing (in progress units) between consecutive letters of a new word. */
export const INITIAL_NOTE_SPACING = 0.18;

/** Tolerance used for floating point comparisons around window boundaries. */
const EPSILON = 1e-9;

export interface RhythmLayout {
  width: number;
  height: number;
  /** Pixel Y of the strike line / target rings. */
  strikeY: number;
  laneWidth: number;
  isMobileScreen: boolean;
  /** Target ring radius in pixels. */
  ringRadius: number;
  /** Radius of the currently targeted (largest) falling note in pixels. */
  noteRadius: number;
  /** First/last progress value (inclusive) accepted by the keyboard window. */
  hitWindowMin: number;
  hitWindowMax: number;
  /** Progress at which an untouched note is considered missed. */
  missProgress: number;
  /** Progress distance from 1.0 that still grades PERFECT / GREAT. */
  perfectTolerance: number;
  greatTolerance: number;
}

function positive(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * Builds the rhythm layout for a viewport. Both the renderer and the input
 * handler call this so the strike line, falling-note positions and hit window
 * always agree, including when the mobile keyboard moves the strike line.
 */
export function computeRhythmLayout(
  width: number,
  height: number,
  hasMobileKeyboard: boolean
): RhythmLayout {
  const safeWidth = positive(width, 1);
  const safeHeight = positive(height, 1);

  const strikeRatio = hasMobileKeyboard ? MOBILE_STRIKE_RATIO : DESKTOP_STRIKE_RATIO;
  const strikeY = safeHeight * strikeRatio;
  const isMobileScreen = safeWidth < 640 || hasMobileKeyboard;

  const ringRadius = isMobileScreen ? 20 : 30;
  const noteRadius = isMobileScreen ? 22 : 34;

  // A note is visually "inside" a target ring while the two circles overlap:
  // |y - strikeY| <= ringRadius + noteRadius. The progress interval is derived
  // from that same visible geometry, so the keyboard window and the drawing can
  // never disagree. Clamp the tolerance so unusually small viewports do not
  // produce a window covering most of the screen.
  const overlapPx = ringRadius + noteRadius;
  const toleranceProgress = Math.min(overlapPx / strikeY, 0.2);

  const hitWindowMin = 1 - toleranceProgress;
  const hitWindowMax = 1 + toleranceProgress;
  // Past the window the note has visibly left the ring: auto-miss from there.
  const missProgress = hitWindowMax;

  // Judgment tiers are fractions of the visible ring tolerance, so a grade can
  // never be awarded outside the window that the player sees.
  const perfectTolerance = toleranceProgress * 0.35;
  const greatTolerance = toleranceProgress * 0.7;

  return {
    width: safeWidth,
    height: safeHeight,
    strikeY,
    laneWidth: safeWidth / (RHYTHM_LANES + 1),
    isMobileScreen,
    ringRadius,
    noteRadius,
    hitWindowMin,
    hitWindowMax,
    missProgress,
    perfectTolerance,
    greatTolerance
  };
}

/** Whether a note at `progress` is inside the visible touch window. */
export function isProgressInHitWindow(progress: number, layout: RhythmLayout): boolean {
  return progress >= layout.hitWindowMin - EPSILON && progress <= layout.hitWindowMax + EPSILON;
}

/** Screen position of a falling note, derived from the strike-line height. */
export function noteScreenPosition(
  laneIndex: number,
  progress: number,
  layout: RhythmLayout
): { x: number; y: number } {
  return {
    x: (laneIndex + 1) * layout.laneWidth,
    y: progress * layout.strikeY
  };
}

/** Grade for a press that is already known to be inside the hit window. */
export function gradeHit(progress: number, layout: RhythmLayout): Exclude<JudgmentType, 'MISS'> {
  const distance = Math.abs(progress - 1);

  if (distance <= layout.perfectTolerance + EPSILON) return 'PERFECT';
  if (distance <= layout.greatTolerance + EPSILON) return 'GREAT';
  return 'GOOD';
}

export function judgmentPoints(judgment: Exclude<JudgmentType, 'MISS'>): number {
  switch (judgment) {
    case 'PERFECT':
      return 300;
    case 'GREAT':
      return 200;
    default:
      return 100;
  }
}

export function judgmentColor(judgment: Exclude<JudgmentType, 'MISS'>): string {
  switch (judgment) {
    case 'PERFECT':
      return '#f59e0b';
    case 'GREAT':
      return '#06b6d4';
    default:
      return '#10b981';
  }
}

export interface CreateNotesOptions {
  random?: () => number;
  idPrefix?: string;
}

/**
 * Creates a fresh set of notes for a word. Consecutive letters start above the
 * top of the screen so the new word visibly falls in after a word change.
 */
export function createWordNotes(
  wordText: string,
  wordId: string,
  options: CreateNotesOptions = {}
): NoteNode[] {
  const random = options.random ?? Math.random;
  const idPrefix = options.idPrefix ?? wordId;

  return Array.from({ length: wordText.length }, (_, i) => {
    const char = wordText[i];
    const laneIndex = (i + Math.floor(random() * 2)) % RHYTHM_LANES;

    return {
      id: `${idPrefix}-${i}`,
      char: char.toLowerCase(),
      wordId,
      charIndex: i,
      laneIndex,
      // All letters start above the top edge (negative progress) and fall in
      // one after another, so a freshly generated word is never already at the
      // strike line on its first frame.
      progress: -INITIAL_NOTE_SPACING * (i + 1),
      x: 0,
      y: 0,
      hit: false,
      missed: false
    };
  });
}
