import { WaveTable } from './wave-tables/wave-table';
import { sine } from './wave-tables/sine';
import { square } from './wave-tables/square';
import { sawtooth } from './wave-tables/sawtooth';
import { triangle } from './wave-tables/triangle';
import { chiptune } from './wave-tables/chiptune';
import { organ } from './wave-tables/organ';
import { organ2 } from './wave-tables/organ2';
import { bass } from './wave-tables/bass';
import { brass } from './wave-tables/brass';
import { DroppedSquare as square2 } from '@mohayonao/wave-tables';
import { WarmTriangle as triangle2 } from '@mohayonao/wave-tables';
import { Organ2 as organ3 } from '@mohayonao/wave-tables';
import { Organ3 as organ4 } from '@mohayonao/wave-tables';
import { Dissonant2 as organ5 } from '@mohayonao/wave-tables';
import { Bass as bass2 } from '@mohayonao/wave-tables';
import { BassSubDub as bass3 } from '@mohayonao/wave-tables';
import { BassFuzz2 as bass4 } from '@mohayonao/wave-tables';
import { Trombone as brass2 } from '@mohayonao/wave-tables';
import { PhonemeAh as aah } from '@mohayonao/wave-tables';
import { PhonemeOoh as ooh } from '@mohayonao/wave-tables';
import { PhonemeEe as eeh } from '@mohayonao/wave-tables';
import { Buzzy1 as buzz } from '@mohayonao/wave-tables';
import { DynaEPBright as buzz2 } from '@mohayonao/wave-tables';
import { DissonantPiano as dissonance } from '@mohayonao/wave-tables';

const waveTables = {
  sine,
  square,
  square2,
  sawtooth,
  triangle,
  triangle2,
  chiptune,
  organ,
  organ2,
  organ3,
  organ4,
  organ5,
  bass,
  bass2,
  bass3,
  bass4,
  brass,
  brass2,
  aah,
  ooh,
  eeh,
  buzz,
  buzz2,
  dissonance,
};

export type CustomOscillatorType = keyof typeof waveTables;

export type CustomOscillatorFactory = {
  [T in CustomOscillatorType]: (context: BaseAudioContext) => OscillatorNode;
};

export const customOscillatorTypes = Object.keys(
  waveTables,
) as CustomOscillatorType[];

export const customOscillators: CustomOscillatorFactory =
  customOscillatorTypes.reduce((obj, type) => {
    return Object.assign(obj, {
      [type]: createCustomOscillator.bind(null, type, waveTables[type]),
    });
  }, {} as CustomOscillatorFactory);

/**
 * Periodic waves are immutable and can be shared by every oscillator of the
 * same type on the same audio context. Keeping them in a `WeakMap` keyed by
 * the context also means the cache entry is released once the context itself
 * is garbage collected, so the cache cannot grow with the number of contexts
 * that have ever existed.
 */
const periodicWaveCache = new WeakMap<
  BaseAudioContext,
  Map<CustomOscillatorType, PeriodicWave>
>();

function getPeriodicWaveCache(
  context: BaseAudioContext,
): Map<CustomOscillatorType, PeriodicWave> {
  let cache = periodicWaveCache.get(context);

  if (!cache) {
    cache = new Map<CustomOscillatorType, PeriodicWave>();
    periodicWaveCache.set(context, cache);

    if (typeof context.addEventListener === 'function') {
      const onStateChange = (): void => {
        if (context.state !== 'closed') {
          return;
        }

        // A closed context can never be used to create another wave, so drop
        // the whole entry. A later call on the same context object (for
        // example, from a test double or a non-standard implementation)
        // starts from an empty cache and regenerates the wave.
        periodicWaveCache.delete(context);

        if (typeof context.removeEventListener === 'function') {
          context.removeEventListener('statechange', onStateChange);
        }
      };

      context.addEventListener('statechange', onStateChange);
    }
  }

  return cache;
}

function createCustomOscillator(
  type: CustomOscillatorType,
  waveTable: WaveTable,
  context: BaseAudioContext,
): OscillatorNode {
  // A context that is already closed cannot be used again in a real
  // implementation; generate a one-off wave without touching the cache so
  // nothing is retained for it.
  const cache =
    context.state === 'closed' ? null : getPeriodicWaveCache(context);
  let periodicWave = cache === null ? undefined : cache.get(type);

  if (!periodicWave) {
    periodicWave = context.createPeriodicWave(
      Float32Array.from(waveTable.real),
      Float32Array.from(waveTable.imag),
    );

    if (cache !== null) {
      cache.set(type, periodicWave);
    }
  }

  const oscillator = context.createOscillator();
  oscillator.setPeriodicWave(periodicWave);
  return oscillator;
}
