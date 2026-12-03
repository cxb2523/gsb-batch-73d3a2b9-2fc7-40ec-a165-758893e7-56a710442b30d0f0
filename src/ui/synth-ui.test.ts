//
// Composition-root wiring test: SynthUI is where the on-screen Keyboard and
// the PhysicalKeyboard meet the engine. Both input paths must reach the same
// engine.noteOn / noteOff allocation entry.
//

import { SynthUI } from './synth-ui';
import { FrequencyMap } from '../audio/frequency-map';
import { SynthoEngine } from '../audio/engine';

// react-canvas-knob@0.5.0 ships a Babel-5 build that eagerly invokes
// react-transform-hmr, which throws under Jest's module shim. The wiring
// test never renders the panels, so replace the knob with a stub module.
jest.mock('react-canvas-knob', () => {
  return function MockKnob(): null {
    return null;
  };
});

describe('SynthUI input wiring', () => {
  test('mouse entry and physical keyboard events both route through engine noteOn/noteOff', () => {
    const noteOn = jest.fn();
    const noteOff = jest.fn();
    const frequencyMap = new FrequencyMap();
    const engine = { noteOn, noteOff } as unknown as SynthoEngine;

    const ui = new SynthUI({ engine, frequencyMap });
    try {
      // The on-screen Keyboard's keyDown/keyUp props call these same methods.
      ui.keyDown(5);
      expect(noteOn).toHaveBeenCalledWith(5, frequencyMap);
      ui.keyUp(5);
      expect(noteOff).toHaveBeenCalledWith(5);

      // A real physical-keyboard DOM event flows through PhysicalKeyboard
      // into the identical keyDown/keyUp entry.
      const down = new KeyboardEvent('keydown', { bubbles: true });
      Object.defineProperty(down, 'keyCode', { value: 67 }); // C -> note 0
      document.dispatchEvent(down);
      expect(noteOn).toHaveBeenLastCalledWith(0, frequencyMap);

      const up = new KeyboardEvent('keyup', { bubbles: true });
      Object.defineProperty(up, 'keyCode', { value: 67 });
      document.dispatchEvent(up);
      expect(noteOff).toHaveBeenLastCalledWith(0);
    } finally {
      ui.componentWillUnmount();
    }
  });
});
