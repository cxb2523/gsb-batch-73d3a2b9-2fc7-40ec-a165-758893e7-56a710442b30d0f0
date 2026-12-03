'use client';
import Link from 'next/link';
import {useEffect, useRef, useState} from 'react';
import {ExternalLinkIcon, PlayIcon} from '@radix-ui/react-icons';
import {CanvasDrawer, type CanvasSample} from './CanvasDrawer';

const duration = 1;
const minValue = 110;
const maxValue = 440;

export type AudioProcessingSchedulerOptions = {
  param: AudioParam;
  startTime: number;
  duration: number;
  minValue: number;
  maxValue: number;
};

export type AudioProcessingSchedulerFn = (
  options: AudioProcessingSchedulerOptions,
) => void;

type Props = {
  title: string;
  description: React.ReactNode;
  code: string;
  scheduleAudioProcessing: AudioProcessingSchedulerFn;
};

/**
 * A single playback round: one AudioContext, one oscillator graph and the
 * frame loop driven through the shared {@link CanvasDrawer}.
 *
 * The round is fully reentrant: `stop()` tears down every resource created by
 * `start()` (oscillator nodes, AudioContext, animation frames and canvas
 * contents) and is idempotent, so a new round can always be started afterwards.
 */
class PlaybackSession {
  private readonly drawer: CanvasDrawer;
  private readonly scheduleAudioProcessing: AudioProcessingSchedulerFn;
  private readonly onSettled?: (reason: 'finished' | 'stopped') => void;

  private audioContext: AudioContext | undefined = undefined;
  private oscillator: OscillatorNode | undefined = undefined;
  private settled = false;

  constructor(options: {
    drawer: CanvasDrawer;
    scheduleAudioProcessing: AudioProcessingSchedulerFn;
    onSettled?: (reason: 'finished' | 'stopped') => void;
  }) {
    this.drawer = options.drawer;
    this.scheduleAudioProcessing = options.scheduleAudioProcessing;
    this.onSettled = options.onSettled;
  }

  /** Creates the audio graph, schedules the demo curve and starts drawing. */
  public start(): void {
    const audioContext = new AudioContext();
    this.audioContext = audioContext;

    // A click is a user gesture, but resume defensively in case the context
    // was created in a suspended state (e.g. automated browsers).
    if (audioContext.state === 'suspended') {
      void audioContext.resume().catch(() => undefined);
    }

    const oscillator = new OscillatorNode(audioContext, {frequency: minValue});
    this.oscillator = oscillator;

    oscillator.connect(audioContext.destination);

    const startTime = audioContext.currentTime;

    // The seven demos keep their existing scheduler signature and semantics.
    this.scheduleAudioProcessing({
      param: oscillator.frequency,
      startTime,
      duration,
      minValue,
      maxValue,
    });

    oscillator.start(startTime);
    // Give a bit of time to let the graph draw up to the final sample (x = 1).
    oscillator.stop(startTime + duration + 0.025);

    oscillator.onended = () => {
      this.handleFinished();
    };

    this.drawer.start((): CanvasSample => {
      const elapsed = audioContext.currentTime - startTime;
      const x = Math.min(1, Math.max(0, elapsed / duration));
      const y = Math.min(
        1,
        Math.max(
          0,
          (oscillator.frequency.value - minValue) / (maxValue - minValue),
        ),
      );

      return {x, y};
    });
  }

  /**
   * Stops the round completely and returns the card canvas to the idle state.
   * Safe to call multiple times and safe to call from the coordinator while a
   * newer round on the same card is being prepared (the old round only touches
   * its own cancelled frame id and its own audio graph).
   */
  public stop(): void {
    if (this.settled) {
      return;
    }

    this.settled = true;
    this.teardownAudioGraph();
    this.drawer.clear();
    this.onSettled?.('stopped');
  }

  /** Natural completion at the end of the scheduled duration. */
  private handleFinished(): void {
    if (this.settled) {
      return;
    }

    this.settled = true;
    this.teardownAudioGraph();

    // Keep the finished curve visible; only the animation loop is stopped.
    this.drawer.stop();
    this.onSettled?.('finished');
  }

  private teardownAudioGraph(): void {
    const {oscillator, audioContext} = this;

    this.oscillator = undefined;
    this.audioContext = undefined;

    if (oscillator) {
      oscillator.onended = null;

      try {
        oscillator.stop();
      } catch {
        // The oscillator may already have been stopped by its end time.
      }

      try {
        oscillator.disconnect();
      } catch {
        // Already disconnected.
      }
    }

    if (audioContext) {
      // Closing releases the underlying audio hardware/context. The promise is
      // intentionally not awaited: teardown must be synchronous from the click
      // handler's perspective; the context is marked closed immediately.
      void audioContext.close().catch(() => undefined);
    }
  }
}

/**
 * A mounted card registered with the page-wide coordinator. Its
 * `resetToIdle` fully stops any round on that card and wipes its canvas.
 */
type CardController = {
  id: number;
  resetToIdle: () => void;
};

/**
 * Page-wide mutex for playback rounds. At most one {@link PlaybackSession} is
 * active across all seven cards at any moment, and starting a round on one
 * card returns every other mounted card's canvas to the blank idle state.
 */
class PlaybackCoordinator {
  private activeSession: PlaybackSession | undefined = undefined;
  private readonly cards = new Set<CardController>();
  private nextCardId = 1;

  /** Registers a mounted card; returns the controller used for unregister. */
  public registerCard(resetToIdle: () => void): CardController {
    const controller: CardController = {
      id: (this.nextCardId += 1),
      resetToIdle,
    };
    this.cards.add(controller);
    return controller;
  }

  public unregisterCard(controller: CardController): void {
    this.cards.delete(controller);
  }

  /**
   * Registers `session` as the only active round. Any previously active round
   * — including the previous round of the same card — is fully stopped first,
   * and every other mounted card is reset to a blank idle canvas.
   */
  public activate(session: PlaybackSession, owner: CardController): void {
    const previous = this.activeSession;
    this.activeSession = session;

    if (previous && previous !== session) {
      previous.stop();
    }

    this.cards.forEach((card) => {
      if (card !== owner) {
        card.resetToIdle();
      }
    });
  }

  /** Clears the slot if the given session still owns it (natural completion). */
  public release(session: PlaybackSession): void {
    if (this.activeSession === session) {
      this.activeSession = undefined;
    }
  }
}

const playbackCoordinator = new PlaybackCoordinator();

export function Visualization({
  title,
  description,
  code,
  scheduleAudioProcessing,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawerRef = useRef<CanvasDrawer | undefined>(undefined);
  const sessionRef = useRef<PlaybackSession | undefined>(undefined);
  const controllerRef = useRef<CardController | undefined>(undefined);
  const [isPlaying, setIsPlaying] = useState(false);

  // Create the shared drawer exactly once for this canvas's lifetime. React
  // strict-mode mount -> cleanup -> mount disposes and recreates it, and the
  // drawer's idempotent buffer sizing prevents repeated canvas scaling.
  useEffect(() => {
    const canvas = canvasRef.current;

    if (!canvas) {
      return;
    }

    const drawer = new CanvasDrawer(canvas);
    drawerRef.current = drawer;

    // Register this card with the page-wide mutex so starting a round on
    // another card can reset this one to a blank idle canvas.
    const controller = playbackCoordinator.registerCard(() => {
      sessionRef.current?.stop();
      sessionRef.current = undefined;
      drawer.clear();
      setIsPlaying(false);
    });
    controllerRef.current = controller;

    return () => {
      playbackCoordinator.unregisterCard(controller);
      controllerRef.current = undefined;
      sessionRef.current?.stop();
      sessionRef.current = undefined;
      drawer.dispose();
      drawerRef.current = undefined;
      setIsPlaying(false);
    };
  }, []);

  const handlePlay = () => {
    const drawer = drawerRef.current;
    const controller = controllerRef.current;

    if (!drawer || !controller) {
      return;
    }

    const session = new PlaybackSession({
      drawer,
      scheduleAudioProcessing,
      onSettled() {
        setIsPlaying(false);
        playbackCoordinator.release(session);

        if (sessionRef.current === session) {
          sessionRef.current = undefined;
        }
      },
    });

    sessionRef.current = session;

    // Stops the page-wide active round first (same card's previous round or
    // another card's round; its canvas is cleared as part of stop()), resets
    // every other card to idle, then claims the mutex slot for this round.
    playbackCoordinator.activate(session, controller);

    setIsPlaying(true);
    session.start();
  };

  const mdnUrl = `https://developer.mozilla.org/en-US/docs/Web/API/AudioParam/${title}`;

  return (
    <section>
      <h2 className='py-2 text-xl font-semibold md:text-2xl'>{`${title}()`}</h2>
      <Link
        className='mb-4 inline-flex items-center gap-1 border-b border-b-transparent text-accent hover:border-b-accent motion-safe:transition-colors'
        href={mdnUrl}
        target='_blank'
      >
        MDN Docs <ExternalLinkIcon />
      </Link>
      <div>{description}</div>
      <pre className='my-4 overflow-x-auto rounded-md bg-borders px-2 py-4 text-xs sm:text-sm'>
        {code}
      </pre>
      <div className='relative mb-4 h-[250px] max-w-full'>
        <canvas
          ref={canvasRef}
          className='absolute inset-0 h-full w-full rounded-md border-2 border-borders p-1'
          width={768}
          height={250}
        />
        <button
          type='button'
          aria-label={`Play the ${title} AudioParam demonstration`}
          aria-pressed={isPlaying}
          data-playing={isPlaying ? 'true' : 'false'}
          className={`absolute left-2 top-2 cursor-pointer hover:text-accent active:text-accent/75 motion-safe:transition-colors ${
            isPlaying ? 'text-accent' : ''
          }`}
          onClick={handlePlay}
        >
          <PlayIcon width={30} height={30} />
        </button>
      </div>
    </section>
  );
}
