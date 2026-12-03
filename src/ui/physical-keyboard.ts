//
// PhysicalKeyboard - maps computer keyboard keys to synth notes.
//
// The multi-key scanner (one slot per mapped note) and the low/high note
// priority selection are preserved from the original implementation. In the
// polyphonic design every scanned key additionally emits a per-note
// noteOn/noteOff callback; SynthUI wires those to the same VoiceManager
// allocation path used by the on-screen keyboard. The legacy keyEvent /
// triggerEvent callbacks are retained so the scanner's priority-selected
// note and the global gate transition remain observable.
//

export enum KeyboardPriority {
  low,
  high
}

export interface Callback {
  (note: number): void;
}

export interface NoteCallback {
  (note: number): void;
}

export interface PhysicalKeyboardParams {
  /**
   * Polyphonic path: fired once for every mapped physical key press
   * (auto-repeat is suppressed by the scanner). Wire to engine.noteOn.
   */
  noteOn?: NoteCallback;
  /**
   * Polyphonic path: fired once when a mapped physical key is released.
   * Wire to engine.noteOff.
   */
  noteOff?: NoteCallback;
  /**
   * Legacy scanner output: the priority-selected active note changes
   * (fired on every scan update, including while chords are held).
   */
  keyEvent?: Callback;
  /**
   * Legacy global gate: 1 when the first mapped key goes down, 0 when the
   * last mapped key comes up.
   */
  triggerEvent?: Callback;
}

export class PhysicalKeyboard {
  scanner = new Array<number>(12).fill(0);
  priority: KeyboardPriority = KeyboardPriority.high;
  keyEvent: Callback;
  triggerEvent: Callback;

  private readonly noteOnCallback?: NoteCallback;
  private readonly noteOffCallback?: NoteCallback;
  private readonly boundKeyDown: (event: KeyboardEvent) => void;
  private readonly boundKeyUp: (event: KeyboardEvent) => void;

  constructor(params: PhysicalKeyboardParams = {}) {
    this.noteOnCallback = params.noteOn;
    this.noteOffCallback = params.noteOff;
    this.keyEvent = params.keyEvent ? params.keyEvent : () => undefined;
    this.triggerEvent = params.triggerEvent ? params.triggerEvent : () => undefined;

    this.boundKeyDown = (event: KeyboardEvent) => this.keydown(event);
    this.boundKeyUp = (event: KeyboardEvent) => this.keyup(event);
    document.addEventListener('keydown', this.boundKeyDown);
    document.addEventListener('keyup', this.boundKeyUp);
  }

  /** Detach the document listeners (useful for tests and unmounting). */
  destroy(): void {
    document.removeEventListener('keydown', this.boundKeyDown);
    document.removeEventListener('keyup', this.boundKeyUp);
  }

  keydown(e: KeyboardEvent | { keyCode: number }): void {
    let toTrigger = !this.isKeyDown();
    let note = this.getNoteFromKeyCode(e.keyCode);

    if (note >= 0) {
      // The scanner bit also serves as the per-key repeat guard.
      const alreadyScanned = this.scanner[note] === 1;
      this.scanner[note] = 1;

      if (!alreadyScanned && this.noteOnCallback) {
        this.noteOnCallback(note);
      }

      this.keyEvent(this.getActiveNote());
      if (toTrigger) {
        this.triggerEvent(1);
      }
    }
  }

  keyup(e: KeyboardEvent | { keyCode: number }): void {
    let note = this.getNoteFromKeyCode(e.keyCode);
    if (note >= 0) {
      const wasScanned = this.scanner[note] === 1;
      this.scanner[note] = 0;
      if (wasScanned && this.noteOffCallback) {
        this.noteOffCallback(note);
      }
    }
    let active = this.getActiveNote();
    if (active > -1) {
      this.keyEvent(active);
    }
    if (!this.isKeyDown()) {
      this.triggerEvent(0);
    }
  }

  isKeyDown(): boolean {
    return this.getActiveNote() >= 0;
  }

  /**
   * Returns the priority-selected scanned note.
   *
   * High priority (the default) scans from the highest note index down, so
   * the topmost held key wins; low priority scans from index 0 up.
   * (The original source assigned the enum in the condition, which made the
   * low branch unreachable; the comparison here implements the intended
   * priority switch while keeping the default high-priority behaviour.)
   */
  getActiveNote(): number {
    if (this.priority === KeyboardPriority.low) {
      for (let i = 0; i < this.scanner.length; i++) {
        if (this.scanner[i] == 1) return i;
      }
    } else {
      for (let i = this.scanner.length - 1; i >= 0; i--) {
        if (this.scanner[i] == 1) return i;
      }
    }
    return -1;
  }

  getNoteFromKeyCode(keyCode: number): number {
    // prettier-ignore
    switch (keyCode) {
      case 67: return 0;
      case 70: return 1;
      case 86: return 2;
      case 71: return 3;
      case 66: return 4;
      case 78: return 5;
      case 74: return 6;
      case 77: return 7;
      case 75: return 8;
      case 188: return 9;
      case 76: return 10;
      case 190: return 11;
      case 191: return 12;
      default: return -1;
    }
  }
}
