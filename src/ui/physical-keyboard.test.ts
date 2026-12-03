//
// PhysicalKeyboard tests.
//
// The physical keyboard is wired to the SAME VoiceManager allocation logic
// as the on-screen keyboard (via noteOn/noteOff callbacks). These tests use
// the stub audio context to verify per-key voices, repeat suppression,
// single-key release, and the preserved multi-key scanner / priority
// selection plus the legacy callbacks and real DOM events.
//

import { PhysicalKeyboard, KeyboardPriority } from './physical-keyboard';
import { VoiceManager } from '../audio/voice-manager';
import { StubAudioContext, asAudioContext, makeNoteStart } from '../audio/test-utils/stub-audio';

describe('PhysicalKeyboard polyphonic integration', () => {
  let ctx: StubAudioContext;
  let manager: VoiceManager;
  let keyboard: PhysicalKeyboard;

  beforeEach(() => {
    ctx = new StubAudioContext();
    manager = new VoiceManager(asAudioContext(ctx), { maxVoices: 8 });
    keyboard = new PhysicalKeyboard({
      noteOn: note => manager.noteOn(note, makeNoteStart(220 + note * 10)),
      noteOff: note => manager.noteOff(note)
    });
  });

  afterEach(() => {
    keyboard.destroy();
  });

  test('each mapped physical key press allocates an independent voice', () => {
    keyboard.keydown({ keyCode: 67 }); // C -> note 0
    keyboard.keydown({ keyCode: 70 }); // F -> note 1

    expect(manager.activeVoiceCount).toBe(2);
    expect(manager.getActiveNotes()).toEqual([0, 1]);
    expect(manager.getVoice(0)).not.toBe(manager.getVoice(1));
  });

  test('a key auto-repeat does not allocate a second voice', () => {
    keyboard.keydown({ keyCode: 67 });
    keyboard.keydown({ keyCode: 67 }); // browser key repeat

    expect(manager.activeVoiceCount).toBe(1);
    expect(manager.getActiveNotes()).toEqual([0]);
  });

  test('releasing one physical key releases only that voice', () => {
    keyboard.keydown({ keyCode: 67 }); // note 0
    keyboard.keydown({ keyCode: 70 }); // note 1
    keyboard.keydown({ keyCode: 86 }); // V -> note 2

    keyboard.keyup({ keyCode: 70 }); // release note 1

    expect(manager.getActiveNotes()).toEqual([0, 2]);
    expect(manager.getVoice(1)).toBeUndefined();
    expect(manager.getVoice(0)).toBeDefined();
    expect(manager.getVoice(2)).toBeDefined();
  });

  test('unmapped key codes do not touch the allocator', () => {
    keyboard.keydown({ keyCode: 13 }); // Enter
    keyboard.keyup({ keyCode: 13 });
    expect(manager.activeVoiceCount).toBe(0);
  });

  test('default high priority keeps the highest scanned note', () => {
    keyboard.keydown({ keyCode: 67 }); // note 0
    keyboard.keydown({ keyCode: 77 }); // M -> note 7
    expect(keyboard.getActiveNote()).toBe(7);

    keyboard.keyup({ keyCode: 77 });
    expect(keyboard.getActiveNote()).toBe(0);
  });

  test('low priority selects the lowest scanned note', () => {
    keyboard.priority = KeyboardPriority.low;
    keyboard.keydown({ keyCode: 77 }); // note 7 first
    keyboard.keydown({ keyCode: 67 }); // note 0
    expect(keyboard.getActiveNote()).toBe(0);

    keyboard.keyup({ keyCode: 67 });
    expect(keyboard.getActiveNote()).toBe(7);
  });

  test('scanner state is cleared on key-up even for the priority note', () => {
    keyboard.keydown({ keyCode: 191 }); // '/' -> note 12 (extends scanner)
    expect(keyboard.scanner[12]).toBe(1);
    expect(keyboard.getActiveNote()).toBe(12);
    keyboard.keyup({ keyCode: 191 });
    expect(keyboard.scanner[12]).toBe(0);
    expect(keyboard.getActiveNote()).toBe(-1);
  });

  test('legacy keyEvent/triggerEvent callbacks still fire with scan/gate semantics', () => {
    keyboard.destroy();

    const keyEvents: number[] = [];
    const triggerEvents: number[] = [];
    const legacy = new PhysicalKeyboard({
      keyEvent: note => keyEvents.push(note),
      triggerEvent: value => triggerEvents.push(value)
    });

    try {
      legacy.keydown({ keyCode: 67 }); // first key -> global gate on
      expect(triggerEvents).toEqual([1]);
      expect(keyEvents[keyEvents.length - 1]).toBe(0);

      legacy.keydown({ keyCode: 77 }); // second key while one is down -> no new gate
      expect(triggerEvents).toEqual([1]);
      expect(keyEvents[keyEvents.length - 1]).toBe(7); // high priority

      legacy.keyup({ keyCode: 77 }); // top key released, C remains -> scan reports C
      expect(keyEvents[keyEvents.length - 1]).toBe(0);
      expect(triggerEvents).toEqual([1]); // gate stays open

      legacy.keyup({ keyCode: 67 }); // last key released -> gate off
      expect(triggerEvents).toEqual([1, 0]);
    } finally {
      legacy.destroy();
    }
  });

  test('real document keydown/keyup events drive the shared allocator', () => {
    const down = new KeyboardEvent('keydown', { bubbles: true });
    Object.defineProperty(down, 'keyCode', { value: 75 }); // K -> note 8
    document.dispatchEvent(down);
    expect(manager.getActiveNotes()).toEqual([8]);

    const up = new KeyboardEvent('keyup', { bubbles: true });
    Object.defineProperty(up, 'keyCode', { value: 75 });
    document.dispatchEvent(up);
    expect(manager.activeVoiceCount).toBe(0);
  });
});
