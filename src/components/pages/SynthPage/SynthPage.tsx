'use client';
import {useCallback, useEffect, useRef, useState} from 'react';
import WebAudioRenderer from '@elemaudio/web-renderer';
import resolveConfig from 'tailwindcss/resolveConfig';
import tailwindConfig from '@/../tailwind.config';
import {
  LinearSmoothedValueRealtime,
  clamp,
  dbMin,
  gainToDecibels,
  mapTo01Linear,
} from '@/utils/math';
import {midiNoteToFreq} from '@/utils/math/midi';
import {keyCodes} from '@/constants/key-codes';
import {Meter} from '@/components/ui/Meter';
import {KnobPercentage} from '@/components/ui/KnobPercentage';
import {KnobAdr} from '@/components/ui/KnobAdr';
import {KnobFrequency} from '@/components/ui/KnobFrequency';
import {InteractionArea} from '@/components/ui/InteractionArea';
import {PlayIcon} from '@/components/icons';
import {title} from './constants';
import {SynthContainer} from './SynthContainer';
import {SynthPageSkeleton} from './SynthPageSkeleton';
import {KnobsLayout} from './KnobsLayout';
import {SynthPageLayout} from './SynthPageLayout';
import {MidiSelector} from './MidiSelector';
import {RenderScheduler} from './renderScheduler';
import {
  defaultSynthParams,
  gateClosed,
  gateOpen,
  synthParamKeys,
  renderSynthGraph,
  type SynthParams,
} from './synthGraph';

const {colors} = resolveConfig(tailwindConfig).theme;

export function SynthPage() {
  const [isReady, setIsReady] = useState<boolean>(false);

  const ctxRef = useRef<AudioContext>();
  const coreRef = useRef<WebAudioRenderer>();

  useEffect(() => {
    if (!ctxRef.current) {
      ctxRef.current = new AudioContext();
    }

    if (!coreRef.current) {
      coreRef.current = new WebAudioRenderer();
    }

    const ctx = ctxRef.current;
    const core = coreRef.current;

    let isDisposed = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    void (async () => {
      try {
        const node = await core.initialize(ctx);
        if (isDisposed) {
          return;
        }

        node.connect(ctx.destination);
      } catch {
        // Initialization can race with teardown (e.g. the effect re-running
        // in React StrictMode). A fresh context/renderer is created by the
        // next effect run in that case.
      }
    })();

    const onLoad = () => {
      timeoutId = setTimeout(() => {
        setIsReady(true);
      }, 500); // Giving 0.5s more, so UI won't be janky when this component lazy-loaded very quickly.
    };

    core.on('load', onLoad);

    return () => {
      isDisposed = true;

      if (timeoutId) {
        clearTimeout(timeoutId);
      }

      core.off('load', onLoad);
      core.reset();
      void ctx.close().catch(() => {
        // The context may already be closed by the browser or a previous
        // teardown; there is nothing else to do here.
      });

      // Drop the references so a re-run of this effect (StrictMode remount)
      // builds a fresh AudioContext and renderer instead of reusing closed ones.
      ctxRef.current = undefined;
      coreRef.current = undefined;
    };
  }, []);

  if (!isReady) {
    return <SynthPageSkeleton />;
  }

  const ctx = ctxRef.current;
  const core = coreRef.current;

  if (!ctx) {
    throw new Error("Audio context wasn't initialized properly");
  }

  if (!core) {
    throw new Error("Elementary core wasn't initialized properly");
  }

  return <SynthPageMain ctx={ctx} core={core} />;
}

type SynthPageMainProps = {
  ctx: AudioContext;
  core: WebAudioRenderer;
};

function SynthPageMain({ctx, core}: SynthPageMainProps) {
  const [freq, setFreq] = useState<number>(defaultSynthParams.freq);

  const meterLeftSource = synthParamKeys.meterLeft;
  const meterRightSource = synthParamKeys.meterRight;

  const meterLeftRef = useRef<HTMLCanvasElement>(null);
  const meterRightRef = useRef<HTMLCanvasElement>(null);

  useMeter({core, meterRef: meterLeftRef, source: meterLeftSource});
  useMeter({core, meterRef: meterRightRef, source: meterRightSource});

  // The latest complete parameter version. `commitParams` always replaces it
  // with a fresh object, so every snapshot handed to the scheduler is immutable
  // and a render can safely hold its reference across an await.
  const paramsRef = useRef<SynthParams>({...defaultSynthParams});

  // Set to false on unmount or when the AudioContext reaches 'closed'. An
  // in-flight render callback may be awaiting `ctx.resume()`; this guard keeps
  // it from touching the renderer after teardown.
  const isAliveRef = useRef<boolean>(true);

  /**
   * The single render step executed by the scheduler. It builds the whole
   * graph from the one snapshot the scheduler assigned to this turn, so the
   * gate and frequency/ADSR values are always read from the same version.
   */
  const renderSnapshot = useCallback(
    async (params: SynthParams) => {
      if (!isAliveRef.current) {
        return;
      }

      if (ctx.state !== 'running') {
        try {
          await ctx.resume();
        } catch {
          // Resume can fail while the context is closing/closed. The scheduler
          // chain stays alive and the next parameter update retries.
          return;
        }
      }

      if (!isAliveRef.current || ctx.state === 'closed') {
        return;
      }

      renderSynthGraph(core, params);
    },
    [ctx, core],
  );

  const schedulerRef = useRef<RenderScheduler<SynthParams>>();

  useEffect(() => {
    isAliveRef.current = true;

    const scheduler = new RenderScheduler<SynthParams>(
      paramsRef.current,
      renderSnapshot,
    );
    schedulerRef.current = scheduler;

    const onContextStateChange = () => {
      if (ctx.state === 'closed') {
        isAliveRef.current = false;
        // Cancels the queued follow-up and ignores all later updates.
        scheduler.dispose();
      }
    };

    ctx.addEventListener('statechange', onContextStateChange);

    return () => {
      ctx.removeEventListener('statechange', onContextStateChange);
      isAliveRef.current = false;
      scheduler.dispose();

      if (schedulerRef.current === scheduler) {
        schedulerRef.current = undefined;
      }
    };
  }, [ctx, renderSnapshot]);

  /**
   * Apply a partial patch to the current parameters and enqueue one ordered
   * render carrying the resulting full snapshot.
   */
  const commitParams = useCallback((patch: Partial<SynthParams>) => {
    const nextParams: SynthParams = {
      ...paramsRef.current,
      ...patch,
    };
    paramsRef.current = nextParams;
    schedulerRef.current?.update(nextParams);
  }, []);

  const play = useCallback(() => {
    commitParams({gate: gateOpen});
  }, [commitParams]);

  const stop = useCallback(() => {
    commitParams({gate: gateClosed});
  }, [commitParams]);

  const playNote = useCallback(
    (midiNote: number) => {
      const value = midiNoteToFreq(midiNote);
      setFreq(value);
      // Frequency and gate-open are committed as ONE paired snapshot, so the
      // render can never pair an open gate with a stale frequency.
      commitParams({freq: value, gate: gateOpen});
    },
    [commitParams],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) {
        // Skip 2nd+ event if key is being held down already
        return;
      }

      if (event.code === keyCodes.space) {
        play();
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === keyCodes.space) {
        stop();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [play, stop]);

  return (
    <SynthPageLayout
      topPanel={<MidiSelector playNote={playNote} stopNote={stop} />}
    >
      <SynthContainer
        isEnabled
        title={title}
        meterLeft={<Meter ref={meterLeftRef} />}
        meterRight={<Meter ref={meterRightRef} />}
      >
        <KnobsLayout>
          <KnobInput
            isLarge
            title='Frequency'
            kind='frequency'
            defaultValue={defaultSynthParams.freq}
            value={freq}
            onChange={(newValue) => {
              commitParams({freq: newValue});
              setFreq(newValue);
            }}
          />
          <KnobInput
            title='Attack'
            kind='adr'
            defaultValue={defaultSynthParams.attack}
            onChange={(newValue) => {
              commitParams({attack: newValue});
            }}
          />
          <KnobInput
            title='Decay'
            kind='adr'
            defaultValue={defaultSynthParams.decay}
            onChange={(newValue) => {
              commitParams({decay: newValue});
            }}
          />
          <KnobInput
            title='Sustain'
            kind='percentage'
            defaultValue={defaultSynthParams.sustain}
            onChange={(newValue) => {
              commitParams({sustain: newValue});
            }}
          />
          <KnobInput
            title='Release'
            kind='adr'
            defaultValue={defaultSynthParams.release}
            onChange={(newValue) => {
              commitParams({release: newValue});
            }}
          />
        </KnobsLayout>
      </SynthContainer>
      <InteractionArea
        icon={<PlayIcon />}
        title="Touch here to play or press the 'Space' key."
        onTouchStart={play}
        onTouchEnd={stop}
        onMouseDown={play}
        onMouseUp={stop}
      />
    </SynthPageLayout>
  );
}

type KnobInputKind = 'percentage' | 'adr' | 'frequency';
type KnobInputProps = {
  isLarge?: boolean;
  kind: KnobInputKind;
  title: string;
  defaultValue: number;
  value?: number;
  onChange: (newValue: number) => void;
};
function KnobInput({
  isLarge,
  kind,
  title,
  defaultValue,
  value: valueFromProps,
  onChange,
}: KnobInputProps) {
  const [value, setValue] = useState<number>(defaultValue);
  const KnobComponent = resolveKnobComponent(kind);
  return (
    <KnobComponent
      isLarge={isLarge}
      title={title}
      value={valueFromProps ?? value}
      defaultValue={defaultValue}
      onChange={(newValue) => {
        setValue(newValue);
        onChange(newValue);
      }}
    />
  );
}

const resolveKnobComponent = (kind: KnobInputKind) => {
  switch (kind) {
    case 'percentage':
      return KnobPercentage;
    case 'adr':
      return KnobAdr;
    case 'frequency':
      return KnobFrequency;
    default:
      throw new Error('Unknown knob kind', kind);
  }
};

const useMeter = ({
  core,
  meterRef,
  source,
}: {
  core: WebAudioRenderer;
  meterRef: React.RefObject<HTMLCanvasElement>;
  source: string;
}) => {
  useEffect(() => {
    const canvas = meterRef.current;
    if (!canvas) {
      return;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return;
    }

    const volumeDbMin = dbMin;
    const volumeDbMax = 0;
    const volumeDb = new LinearSmoothedValueRealtime({
      currentValue: volumeDbMin,
      targetValue: volumeDbMin,
      rampDurationInMilliseconds: 300,
    });

    type MeterEvent = {
      source?: string;
      min: number;
      max: number;
    };

    const onMeterEvent = (event: MeterEvent) => {
      if (event.source !== source) {
        return;
      }

      const {min, max} = event;
      const gain = Math.max(Math.abs(min), Math.abs(max));
      const db = clamp(gainToDecibels(gain), volumeDbMin, volumeDbMax);
      if (volumeDb.getCurrentValue() < db) {
        volumeDb.setCurrentAndTargetValue(db);
      } else {
        volumeDb.setTargetValue(db);
      }
    };

    core.on('meter', onMeterEvent);

    let rafHandle: number | undefined;

    ctx.fillStyle = colors.green;

    const drawMeter = () => {
      const {width, height} = canvas;
      ctx.clearRect(0, 0, width, height);

      const volume01 = mapTo01Linear(
        clamp(volumeDb.getCurrentValue(), volumeDbMin, volumeDbMax),
        volumeDbMin,
        volumeDbMax,
      );
      const meterHeight = height * volume01;
      ctx.fillRect(0, height - meterHeight, width, meterHeight);

      rafHandle = requestAnimationFrame(drawMeter);
    };

    rafHandle = requestAnimationFrame(drawMeter);

    return () => {
      core.off('meter', onMeterEvent);

      if (rafHandle) {
        cancelAnimationFrame(rafHandle);
      }
    };
  }, [core, meterRef, source]);
};
