import React, { useState, useEffect, useCallback, useRef } from 'react';
import type {
  NoteNode,
  WordItem,
  HitJudgment,
  Particle,
  GameStats,
  Settings,
  Difficulty
} from './types/game';
import { getRandomWord } from './data/dictionaries';
import { TRANSLATIONS } from './data/translations';
import { soundEngine } from './services/audio';
import { animationService } from './services/animation';
import { RhythmCanvas } from './components/RhythmCanvas';
import { WordStack } from './components/WordStack';
import { ParagraphView } from './components/ParagraphView';
import { HUD } from './components/HUD';
import { SettingsModal } from './components/SettingsModal';
import { GameOverModal } from './components/GameOverModal';
import { LetterRainCanvas } from './components/LetterRainCanvas';
import { MobileKeyboard } from './components/MobileKeyboard';
import { Play, Globe, Zap, Keyboard, AlignLeft } from 'lucide-react';
import {
  applyCompletedWordStats,
  applyHitStats,
  applyMissedPressStats,
  applyMissedWordStats,
  advanceNotes,
  computeRhythmLayout,
  computeWpm,
  createRound,
  createGameClock,
  elapsedPlayMs,
  evaluateKeyPress,
  pauseClock,
  resumeClock,
  shiftJudgmentsForPause,
  takeNextWord,
  transitionToNextWord,
  type GameClock,
  type RhythmLayout
} from './game/rhythmEngine';
import { noteScreenPosition } from './game/rhythm';

const EMPTY_STATS: GameStats = {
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
  startTime: null,
  wpm: 0,
  accuracy: 100
};

export const App: React.FC = () => {
  // Game States
  const [gameState, setGameState] = useState<'menu' | 'playing' | 'paused' | 'gameover'>('menu');
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  // Settings
  const [settings, setSettings] = useState<Settings>({
    language: 'es',
    difficulty: 'easy',
    speed: 1.5,
    sfxVolume: 0.5,
    musicVolume: 0.3,
    soundEnabled: true,
    showMobileKeyboard: false,
    gameMode: 'rhythm'
  });

  // Auto-detect mobile touch screen to enable virtual keyboard by default on mobile
  useEffect(() => {
    if (typeof window !== 'undefined' && (window.innerWidth < 768 || 'ontouchstart' in window)) {
      setSettings(s => ({ ...s, showMobileKeyboard: true }));
    }
  }, []);

  // Game Data
  const [currentWord, setCurrentWord] = useState<WordItem | null>(null);
  const [upcomingWords, setUpcomingWords] = useState<string[]>([]);
  const [notes, setNotes] = useState<NoteNode[]>([]);
  const [judgments, setJudgments] = useState<HitJudgment[]>([]);
  const [particles, setParticles] = useState<Particle[]>([]);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  // Statistics
  const [stats, setStats] = useState<GameStats>(EMPTY_STATS);

  const [levelUpInfo, setLevelUpInfo] = useState<{ level: number; difficulty: string } | null>(null);
  const levelUpBannerRef = useRef<HTMLDivElement | null>(null);

  // ------------------------------------------------------------------
  // Refs kept in sync so animation frames / key handlers never read stale state
  // ------------------------------------------------------------------
  const currentWordRef = useRef<WordItem | null>(null);
  const upcomingWordsRef = useRef<string[]>([]);
  const notesRef = useRef<NoteNode[]>([]);
  const judgmentsRef = useRef<HitJudgment[]>([]);
  const gameStateRef = useRef(gameState);
  const statsRef = useRef(stats);
  const settingsRef = useRef(settings);

  // Shared rhythm layout: written by the canvas, read by the keyboard handler.
  // Starts from a window-sized estimate until the first frame reports the real
  // canvas size.
  const layoutRef = useRef<RhythmLayout>(
    computeRhythmLayout(
      typeof window === 'undefined' ? 1 : window.innerWidth,
      typeof window === 'undefined' ? 1 : window.innerHeight,
      false
    )
  );

  // Pause-aware clock. `elapsedPlayMs` excludes all paused time.
  const clockRef = useRef<GameClock>(createGameClock(Date.now()));

  // Small delayed transition after a missed word so the red note is visible.
  // Counted in play-time milliseconds, so it freezes while paused.
  const pendingAdvanceRef = useRef<{ remainingMs: number } | null>(null);

  // Guards against handling the same word-death twice across animation frames.
  const wordDeathHandledRef = useRef(false);

  currentWordRef.current = currentWord;
  upcomingWordsRef.current = upcomingWords;
  notesRef.current = notes;
  judgmentsRef.current = judgments;
  gameStateRef.current = gameState;
  statsRef.current = stats;
  settingsRef.current = settings;

  // Auto-detect mobile touch screen on mount
  useEffect(() => {
    const isMobile = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    if (isMobile) {
      setSettings(s => ({ ...s, showMobileKeyboard: true }));
    }
  }, []);

  // Update sound engine settings
  useEffect(() => {
    soundEngine.setEnabled(settings.soundEnabled);
    soundEngine.setSfxVolume(settings.sfxVolume);
    soundEngine.setMusicVolume(settings.musicVolume);
  }, [settings]);

  const commitStats = useCallback((next: GameStats) => {
    statsRef.current = next;
    setStats(next);
  }, []);

  const commitNotes = useCallback((next: NoteNode[]) => {
    notesRef.current = next;
    setNotes(next);
  }, []);

  const commitWord = useCallback((next: WordItem | null) => {
    currentWordRef.current = next;
    setCurrentWord(next);
  }, []);

  const commitQueue = useCallback((next: string[]) => {
    upcomingWordsRef.current = next;
    setUpcomingWords(next);
  }, []);

  const commitJudgments = useCallback((next: HitJudgment[]) => {
    judgmentsRef.current = next;
    setJudgments(next);
  }, []);

  // Advance to next word in queue. Every old note is discarded with the new
  // word's freshly generated notes, so no note can survive a word change.
  const advanceToNextWord = useCallback(
    (diff?: Difficulty) => {
      const activeDiff = diff || statsRef.current.activeDifficulty || 'easy';
      const queue = upcomingWordsRef.current;
      const selection = takeNextWord(
        queue,
        () => getRandomWord(settingsRef.current.language, activeDiff),
        `word-${Date.now()}`
      );
      const transition = transitionToNextWord(
        selection.text,
        selection.wordId,
        layoutRef.current
      );

      commitWord(transition.word);
      commitQueue(selection.queue);
      commitNotes(transition.notes);

      pendingAdvanceRef.current = null;
      wordDeathHandledRef.current = false;
    },
    [commitWord, commitQueue, commitNotes]
  );

  // A whole word was missed: loses a life, resets combo, then swaps to a new
  // word after a short visual delay. Three lost lives end the round.
  const handleMissedWord = useCallback(() => {
    const result = applyMissedWordStats(statsRef.current);
    commitStats(result.stats);
    soundEngine.playHit('MISS');

    if (result.gameOver) {
      commitNotes([]);
      commitJudgments([]);
      setParticles([]);
      setGameState('gameover');
      return;
    }

    pendingAdvanceRef.current = { remainingMs: 20 };
  }, [commitStats, commitNotes, commitJudgments]);

  // Handle Word Completion & Level Progression. Preserves existing thresholds.
  const handleWordCompleted = useCallback(() => {
    const result = applyCompletedWordStats(statsRef.current);
    commitStats(result.stats);

    if (result.leveledUp) {
      soundEngine.playComboUp(4);
      setLevelUpInfo({
        level: result.stats.level,
        difficulty: result.stats.activeDifficulty
      });
      setTimeout(() => {
        animationService.animateLevelUpBanner(levelUpBannerRef.current);
      }, 30);
    }

    advanceToNextWord(result.stats.activeDifficulty);
  }, [commitStats, advanceToNextWord]);

  // Wipe every visual and combo remnant of a finished round.
  const clearRoundRemnants = useCallback(() => {
    commitNotes([]);
    commitJudgments([]);
    setParticles([]);
    commitWord(null);
    commitQueue([]);
    pendingAdvanceRef.current = null;
    wordDeathHandledRef.current = false;
  }, [commitNotes, commitJudgments, commitWord, commitQueue]);

  // Start / Restart Game Round
  const startNewGame = useCallback(() => {
    const layout = computeRhythmLayout(
      window.innerWidth,
      window.innerHeight,
      settingsRef.current.showMobileKeyboard
    );
    layoutRef.current = layout;

    const round = createRound({
      layout,
      drawWord: () => getRandomWord(settingsRef.current.language, 'easy'),
      now: Date.now()
    });

    clockRef.current = round.clock;
    commitWord(round.word);
    commitQueue(round.queue);
    commitNotes(round.notes);
    commitStats(round.stats);
    commitJudgments([]);
    setParticles([]);
    pendingAdvanceRef.current = null;
    wordDeathHandledRef.current = false;
    setLevelUpInfo(null);
    setGameState('playing');
  }, [commitWord, commitQueue, commitNotes, commitStats, commitJudgments]);

  // Freeze the game: stop the animation loop (via state), and stop the clock
  // and pending word transition so nothing advances while paused.
  const pauseGame = useCallback(() => {
    if (gameStateRef.current !== 'playing') return;
    clockRef.current = pauseClock(clockRef.current, Date.now());
    setGameState('paused');
  }, []);

  // Resume from the frozen point without counting paused time. Judgment ages
  // are shifted forward so feedback does not instantly expire on resume.
  const resumeGame = useCallback(() => {
    if (gameStateRef.current !== 'paused') return;
    const now = Date.now();
    const previous = clockRef.current;
    const pausedFor = previous.pausedAt !== null ? now - previous.pausedAt : 0;
    clockRef.current = resumeClock(previous, now);

    if (pausedFor > 0 && judgmentsRef.current.length > 0) {
      commitJudgments(shiftJudgmentsForPause(judgmentsRef.current, pausedFor));
    }
    setGameState('playing');
  }, [commitJudgments]);

  const handleTogglePause = useCallback(() => {
    if (gameStateRef.current === 'playing') pauseGame();
    else if (gameStateRef.current === 'paused') resumeGame();
  }, [pauseGame, resumeGame]);

  // Return to menu: clear every leftover note, judgment, particle and combo.
  const goToMenu = useCallback(() => {
    clearRoundRemnants();
    clockRef.current = createGameClock(Date.now());
    commitStats({ ...EMPTY_STATS, combo: 0, multiplier: 1 });
    setLevelUpInfo(null);
    setGameState('menu');
  }, [clearRoundRemnants, commitStats]);

  // Create Spark Explosion Particles
  const spawnParticles = useCallback((x: number, y: number, color: string) => {
    const newParticles: Particle[] = [];
    for (let i = 0; i < 18; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 2 + Math.random() * 6;
      newParticles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        color,
        radius: 2.5 + Math.random() * 3.5,
        alpha: 1.0,
        life: 0,
        maxLife: 20 + Math.random() * 15
      });
    }
    setParticles(prev => [...prev, ...newParticles]);
  }, []);

  // Main Animation Loop (only runs while playing; nothing moves while paused)
  useEffect(() => {
    if (gameState !== 'playing' || settings.gameMode !== 'rhythm') return;

    let animId = 0;
    let lastTime = performance.now();

    const update = (now: number) => {
      if (gameStateRef.current !== 'playing') return;

      const delta = Math.min(0.1, (now - lastTime) / 1000);
      lastTime = now;

      const layout = layoutRef.current;
      const activeWord = currentWordRef.current;

      const tick = advanceNotes(
        notesRef.current,
        delta,
        layout,
        statsRef.current.currentSpeed,
        activeWord
      );
      commitNotes(tick.notes);

      // Delayed transition after a missed word (frozen while paused because
      // the loop itself stops).
      if (pendingAdvanceRef.current) {
        pendingAdvanceRef.current.remainingMs -= delta * 1000;
        if (pendingAdvanceRef.current.remainingMs <= 0) {
          pendingAdvanceRef.current = null;
          advanceToNextWord(statsRef.current.activeDifficulty);
        }
      } else if (tick.targetMissed || tick.wordExhausted) {
        if (!wordDeathHandledRef.current) {
          wordDeathHandledRef.current = true;
          handleMissedWord();
        }
      } else {
        wordDeathHandledRef.current = false;
      }

      // Update Particles
      setParticles(prev =>
        prev
          .map(p => ({
            ...p,
            x: p.x + p.vx,
            y: p.y + p.vy,
            alpha: 1 - p.life / p.maxLife,
            life: p.life + 1
          }))
          .filter(p => p.life < p.maxLife)
      );

      // Clean up expired judgments (timestamps are pause-shifted on resume so
      // a pause freezes this cleanup rather than aging feedback out).
      setJudgments(prev => {
        const next = prev.filter(j => Date.now() - j.timestamp < 900);
        judgmentsRef.current = next;
        return next;
      });

      // Real-time WPM, computed from active (unpaused) play time only.
      const wpm = computeWpm(statsRef.current, clockRef.current, Date.now());
      if (wpm !== statsRef.current.wpm) {
        commitStats({ ...statsRef.current, wpm });
      }

      animId = requestAnimationFrame(update);
    };

    animId = requestAnimationFrame(update);
    return () => cancelAnimationFrame(animId);
  }, [
    gameState,
    settings.gameMode,
    advanceToNextWord,
    handleMissedWord,
    commitNotes,
    commitStats
  ]);

  // Handle Input Keypress with Strike Line Timing Restriction
  const handleKeyPress = useCallback(
    (pressedChar: string) => {
      if (
        gameStateRef.current !== 'playing' ||
        settingsRef.current.gameMode !== 'rhythm'
      ) {
        return;
      }
      const word = currentWordRef.current;
      if (!word) return;

      const layout = layoutRef.current;
      const evaluation = evaluateKeyPress(pressedChar, word, notesRef.current, layout);

      // No note to target (already hit or not spawned yet): ignore.
      if (evaluation.reason === 'NO_TARGET' || !evaluation.note) return;

      const targetNote = evaluation.note;
      const { x, y } = noteScreenPosition(targetNote.laneIndex, targetNote.progress, layout);

      if (evaluation.reason !== 'ACCEPTED') {
        // Too early / too late / wrong key: resets combo & multiplier, no life.
        soundEngine.playHit('MISS');
        const now = Date.now();

        if (evaluation.reason === 'WRONG') {
          // Wrong key: counts toward typed total (accuracy), no judgment text,
          // matching the original rule.
          commitStats(applyMissedPressStats(statsRef.current, true));
          return;
        }

        // Early / late press: shows a TEMPRANO / TARDE warning without counting
        // the keystroke as a typed letter.
        commitJudgments([
          ...judgmentsRef.current,
          {
            id: `miss-${targetNote.id}-${now}`,
            type: 'MISS',
            x,
            y,
            timestamp: now,
            text: evaluation.text,
            color: evaluation.color
          }
        ]);
        commitStats(applyMissedPressStats(statsRef.current, false));
        return;
      }

      // Correct key inside the same window the canvas draws.
      const judgment = evaluation.judgment;
      if (!judgment || judgment === 'MISS') return;

      soundEngine.playKeyPress();

      const hitNotes = notesRef.current.map(n =>
        n.id === targetNote.id ? { ...n, hit: true } : n
      );
      commitNotes(hitNotes);
      spawnParticles(x, y, evaluation.color);

      commitStats(applyHitStats(statsRef.current, judgment, evaluation.points));

      const now = Date.now();
      commitJudgments([
        ...judgmentsRef.current,
        {
          id: `hit-${targetNote.id}-${now}`,
          type: judgment,
          x,
          y,
          timestamp: now,
          text: evaluation.text,
          color: evaluation.color
        }
      ]);

      // Advance Word Progress
      const nextTypedIndex = word.typedIndex + 1;
      if (nextTypedIndex >= word.text.length) {
        handleWordCompleted();
      } else {
        commitWord({ ...word, typedIndex: nextTypedIndex });
      }
    },
    [commitNotes, commitWord, commitStats, commitJudgments, spawnParticles, handleWordCompleted]
  );

  // Physical Keyboard Listener
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (gameState !== 'playing') return;
      if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
        handleKeyPress(e.key);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [gameState, handleKeyPress]);

  const paragraphKeyHandlerRef = useRef<((char: string) => void) | null>(null);

  const targetChar = currentWord ? currentWord.text[currentWord.typedIndex] || null : null;

  const handleMobileKeyPress = (char: string) => {
    if (settings.gameMode === 'paragraph' && paragraphKeyHandlerRef.current) {
      paragraphKeyHandlerRef.current(char);
    } else {
      handleKeyPress(char);
    }
  };

  const t = TRANSLATIONS[settings.language];

  // GSAP Menu Entrance Animation
  useEffect(() => {
    if (gameState === 'menu') {
      animationService.animateMenuEntrance(menuContainerRef.current);
    }
  }, [gameState]);

  // The canvas owns the authoritative layout; the keyboard handler reads it.
  const handleLayoutChange = useCallback((layout: RhythmLayout) => {
    layoutRef.current = layout;
  }, []);

  // Live diagnostics exposed for automated/browser verification.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const probe = {
      gameState,
      clockElapsedMs: elapsedPlayMs(clockRef.current, Date.now()),
      currentWord: currentWord
        ? { id: currentWord.id, text: currentWord.text, typedIndex: currentWord.typedIndex }
        : null,
      noteWordIds: notes.map(n => n.wordId),
      noteCount: notes.length,
      judgmentCount: judgments.length,
      combo: stats.combo,
      multiplier: stats.multiplier,
      score: stats.score,
      missedWordsCount: stats.missedWordsCount,
      hitWindow: { min: layoutRef.current.hitWindowMin, max: layoutRef.current.hitWindowMax },
      strikeY: layoutRef.current.strikeY
    };
    (window as unknown as { __TYPErushProbe?: unknown }).__TYPErushProbe = probe;
  }, [gameState, currentWord, notes, judgments, stats]);

  // Programmatic controls for browser-based acceptance checks. These drive the
  // exact same callbacks as the on-screen buttons, so behaviour cannot diverge.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const control = {
      pause: pauseGame,
      resume: resumeGame,
      toggle: handleTogglePause,
      restart: startNewGame,
      goToMenu,
      /** Forces a whole-word miss through the normal rule path (adds a life). */
      missWord: () => {
        if (gameStateRef.current !== 'playing') return;
        const result = applyMissedWordStats(statsRef.current);
        commitStats(result.stats);
        if (result.gameOver) {
          clearRoundRemnants();
          setGameState('gameover');
        } else {
          wordDeathHandledRef.current = true;
          pendingAdvanceRef.current = { remainingMs: 20 };
        }
      }
    };
    (window as unknown as { __TYPErushControl?: unknown }).__TYPErushControl = control;
  }, [
    pauseGame,
    resumeGame,
    handleTogglePause,
    startNewGame,
    goToMenu,
    commitStats,
    clearRoundRemnants
  ]);

  return (
    <div className="w-screen h-screen flex flex-col bg-slate-950 text-white font-sans overflow-hidden select-none">
      {/* 1. Main Landing Menu View */}
      {gameState === 'menu' && (
        <div className="relative flex-1 flex flex-col items-center justify-center p-6 bg-gradient-to-b from-slate-950 via-zinc-950 to-neutral-950 overflow-hidden">
          {/* Gentle ambient letter rain in background */}
          <LetterRainCanvas density={40} speedMultiplier={0.9} />

          <div
            ref={menuContainerRef}
            className="max-w-md w-full bg-zinc-900/95 border border-zinc-800 rounded-3xl p-5 sm:p-8 shadow-2xl backdrop-blur-xl text-center space-y-4 sm:space-y-6 z-10 relative max-h-[92vh] overflow-y-auto"
          >
            {/* Project Logo Image */}
            <div className="animate-gsap-item flex justify-center mb-0.5 sm:mb-1">
              <img
                src="/Logo.png"
                alt="TypeRush Logo"
                className="w-20 sm:w-32 h-auto max-h-28 sm:max-h-32 object-contain drop-shadow-[0_0_25px_rgba(245,158,11,0.6)] hover:scale-105 transition-transform duration-300"
              />
            </div>

            <div className="animate-gsap-item inline-flex items-center gap-1.5 px-3 py-1 sm:px-4 sm:py-1.5 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-400 text-[10px] sm:text-xs font-mono font-bold uppercase">
              <Zap className="w-3.5 h-3.5 sm:w-4 sm:h-4 fill-amber-400" /> {t.menuBadge}
            </div>

            <p className="animate-gsap-item text-zinc-400 text-xs sm:text-sm font-mono leading-relaxed">
              {t.menuDescription}
            </p>

            {/* Game Mode Picker Tabs on Main Menu */}
            <div className="animate-gsap-item grid grid-cols-2 gap-1.5 sm:gap-2 bg-zinc-950/80 p-1 sm:p-1.5 rounded-xl sm:rounded-2xl border border-zinc-800">
              <button
                onClick={() => setSettings(s => ({ ...s, gameMode: 'rhythm' }))}
                className={`py-2 px-2.5 sm:py-2.5 sm:px-3 rounded-lg sm:rounded-xl font-mono text-[11px] sm:text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                  settings.gameMode === 'rhythm'
                    ? 'bg-amber-500 text-black shadow-md'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                <Zap className="w-3.5 h-3.5" /> {t.modeTypeRush}
              </button>

              <button
                onClick={() => setSettings(s => ({ ...s, gameMode: 'paragraph' }))}
                className={`py-2 px-2.5 sm:py-2.5 sm:px-3 rounded-lg sm:rounded-xl font-mono text-[11px] sm:text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                  settings.gameMode === 'paragraph'
                    ? 'bg-amber-500 text-black shadow-md'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                <AlignLeft className="w-3.5 h-3.5" /> {t.modeWordSprint}
              </button>
            </div>

            <div className="animate-gsap-item grid grid-cols-2 gap-2 sm:gap-3 pt-0.5 sm:pt-1">
              <button
                onClick={() => setSettings(s => ({ ...s, language: s.language === 'es' ? 'en' : 'es' }))}
                className="py-2.5 px-3 sm:py-3 sm:px-4 rounded-xl sm:rounded-2xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs sm:text-sm font-mono font-bold flex items-center justify-center gap-1.5 sm:gap-2 transition-all"
              >
                <Globe className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-amber-400" />
                {t.languageName}
              </button>

              <button
                onClick={() => setIsSettingsOpen(true)}
                className="py-2.5 px-3 sm:py-3 sm:px-4 rounded-xl sm:rounded-2xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs sm:text-sm font-mono font-bold flex items-center justify-center gap-1.5 sm:gap-2 transition-all"
              >
                <Keyboard className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-cyan-400" />
                {t.options}
              </button>
            </div>

            <div className="flex justify-center pt-1 sm:pt-2">
              <button
                onClick={startNewGame}
                className="animate-gsap-item px-8 py-2.5 sm:px-10 sm:py-3.5 bg-gradient-to-r from-amber-500 via-yellow-500 to-amber-600 text-black font-mono font-black text-base sm:text-lg rounded-xl sm:rounded-2xl shadow-xl hover:scale-[1.03] active:scale-95 transition-all inline-flex items-center justify-center gap-2 sm:gap-2.5 uppercase tracking-wider"
              >
                <Play className="w-4 h-4 sm:w-5 sm:h-5 fill-black" /> {t.start}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2. Active Game Screen */}
      {(gameState === 'playing' || gameState === 'paused') && (
        <div className="relative flex-1 w-full h-full overflow-hidden bg-slate-950">
          {/* Level Up Notification Banner */}
          {levelUpInfo && (
            <div className="absolute top-16 sm:top-20 left-1/2 -translate-x-1/2 z-50 pointer-events-none w-auto max-w-[92vw]">
              <div
                ref={levelUpBannerRef}
                className="bg-gradient-to-r from-amber-500 via-yellow-400 to-amber-600 border-2 border-yellow-200 text-black px-3.5 py-1.5 sm:px-6 sm:py-2.5 rounded-xl sm:rounded-2xl shadow-2xl flex items-center gap-2 sm:gap-3 backdrop-blur-md"
              >
                <Zap className="w-4 h-4 sm:w-6 sm:h-6 fill-black animate-bounce shrink-0" />
                <div className="text-center">
                  <div className="text-xs sm:text-base font-black font-mono tracking-wider uppercase whitespace-nowrap">
                    {t.levelUpTitle} &bull; {t.levelLabel} {levelUpInfo.level}
                  </div>
                  <div className="text-[10px] sm:text-xs font-mono font-bold text-zinc-900 leading-tight">
                    {t.levelUpDesc}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Top HUD */}
          <HUD
            stats={stats}
            settings={settings}
            isPaused={gameState === 'paused'}
            onTogglePause={handleTogglePause}
            onOpenSettings={() => setIsSettingsOpen(true)}
            onRestart={startNewGame}
          />

          {/* Render Mode Content */}
          {settings.gameMode === 'paragraph' ? (
            <ParagraphView
              settings={settings}
              stats={stats}
              isPaused={gameState === 'paused'}
              onUpdateStats={setStats}
              onCompleteRound={(bonus) => {
                setStats(s => ({
                  ...s,
                  score: s.score + bonus,
                  completedParagraphs: (s.completedParagraphs || 0) + 1
                }));
              }}
              onTimeOut={() => setGameState('gameover')}
              onKeyPressRegister={(handler) => {
                paragraphKeyHandlerRef.current = handler;
              }}
            />
          ) : (
            <>
              {/* Rhythm Lane Canvas Container (Fills screen) */}
              <div className="w-full h-full">
                <RhythmCanvas
                  notes={notes}
                  judgments={judgments}
                  particles={particles}
                  combo={stats.combo}
                  hasMobileKeyboard={settings.showMobileKeyboard}
                  isPaused={gameState === 'paused'}
                  onLayoutChange={handleLayoutChange}
                />
              </div>

              {/* Bottom Word Stack (Floating overlay at bottom center) */}
              <WordStack
                currentWord={currentWord}
                upcomingWords={upcomingWords}
                hasMobileKeyboard={settings.showMobileKeyboard}
              />
            </>
          )}

          {/* Optional Mobile Touch Virtual Keyboard */}
          {settings.showMobileKeyboard && (
            <div className="absolute bottom-0 left-0 right-0 z-40">
              <MobileKeyboard
                targetChar={targetChar}
                onKeyPress={handleMobileKeyPress}
                language={settings.language}
                showExtraKeys={settings.gameMode === 'paragraph'}
              />
            </div>
          )}
        </div>
      )}

      {/* 3. Settings Modal */}
      {isSettingsOpen && (
        <SettingsModal
          settings={settings}
          onUpdateSettings={newS => setSettings(s => ({ ...s, ...newS }))}
          onClose={() => setIsSettingsOpen(false)}
        />
      )}

      {/* 4. Game Over Modal */}
      {gameState === 'gameover' && (
        <GameOverModal
          stats={stats}
          language={settings.language}
          onRestart={startNewGame}
          onGoToMenu={goToMenu}
        />
      )}
    </div>
  );
};

export default App;
