import React, { useEffect, useRef } from 'react';
import type { NoteNode, HitJudgment, Particle } from '../types/game';
import {
  RHYTHM_LANES,
  computeRhythmLayout,
  noteScreenPosition,
  type RhythmLayout
} from '../game/rhythm';

interface RhythmCanvasProps {
  notes: NoteNode[];
  judgments: HitJudgment[];
  particles: Particle[];
  combo: number;
  hasMobileKeyboard?: boolean;
  /** When true, judgment feedback freezes instead of ageing out. */
  isPaused?: boolean;
  /** Publishes the shared layout so the keyboard judge uses the same geometry. */
  onLayoutChange?: (layout: RhythmLayout) => void;
}

export const RhythmCanvas: React.FC<RhythmCanvasProps> = ({
  notes,
  judgments,
  particles,
  combo,
  hasMobileKeyboard = false,
  isPaused = false,
  onLayoutChange
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastLayoutKeyRef = useRef<string>('');
  const onLayoutChangeRef = useRef(onLayoutChange);
  onLayoutChangeRef.current = onLayoutChange;
  const isPausedRef = useRef(isPaused);
  isPausedRef.current = isPaused;
  const pauseStartWallRef = useRef<number | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animationFrameId: number;

    const render = () => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }

      ctx.clearRect(0, 0, width, height);

      // Single shared layout: strike line, lanes, ring size and hit window all
      // come from computeRhythmLayout so input and rendering cannot drift.
      const layout = computeRhythmLayout(width, height, hasMobileKeyboard);
      const strikeY = layout.strikeY;
      const numLanes = RHYTHM_LANES;
      const laneWidth = layout.laneWidth;

      // Publish only when the geometry actually changes (size / keyboard state).
      const layoutKey = `${width}x${height}:${hasMobileKeyboard ? 'k' : 'd'}`;
      if (layoutKey !== lastLayoutKeyRef.current) {
        lastLayoutKeyRef.current = layoutKey;
        onLayoutChangeRef.current?.(layout);
      }

      // 4 Lane Themes for Falling Letter Circles (Soft, matte non-neon colors)
      const LANE_THEMES = [
        {
          // Lane 0: Soft Warm Gold / Amber
          stroke: '#D9911E',
          glow: 'rgba(217, 145, 30, 0.35)',
          fill: 'rgba(217, 145, 30, 0.88)',
          text: '#FFFFFF'
        },
        {
          // Lane 1: Soft Slate Blue
          stroke: '#4173B9',
          glow: 'rgba(65, 115, 185, 0.35)',
          fill: 'rgba(65, 115, 185, 0.88)',
          text: '#FFFFFF'
        },
        {
          // Lane 2: Soft Terracotta / Orange
          stroke: '#D2692D',
          glow: 'rgba(210, 105, 45, 0.35)',
          fill: 'rgba(210, 105, 45, 0.88)',
          text: '#FFFFFF'
        },
        {
          // Lane 3: Soft Silver / White
          stroke: '#D5DCE8',
          glow: 'rgba(215, 220, 228, 0.35)',
          fill: 'rgba(215, 220, 228, 0.88)',
          text: '#1E293B'
        }
      ];

      // 1. Draw Lane Lines & Grid
      ctx.lineWidth = 1;
      for (let i = 1; i <= numLanes; i++) {
        const x = i * laneWidth;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
      }

      // Background horizontal grid lines
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
      for (let y = 0; y < height; y += 45) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }

      // 2. Draw Horizontal Strike Line & Target Rings (Responsive sizing for Mobile)
      const isMobileScreen = layout.isMobileScreen;
      const ringRadius = layout.ringRadius;
      const coffeeStrokeColor = '#A88267';
      const coffeeGlowColor = 'rgba(168, 130, 103, 0.5)';

      ctx.shadowBlur = isMobileScreen ? 5 : 8;
      ctx.shadowColor = coffeeGlowColor;
      ctx.strokeStyle = coffeeStrokeColor;
      ctx.lineWidth = isMobileScreen ? 2.5 : 4;

      // Draw horizontal strike line in SEGMENTS so it never passes inside the circles
      ctx.beginPath();
      let currentX = 0;
      for (let i = 1; i <= numLanes; i++) {
        const laneCenterX = i * laneWidth;
        const lineEndX = laneCenterX - ringRadius;
        ctx.moveTo(currentX, strikeY);
        ctx.lineTo(lineEndX, strikeY);
        currentX = laneCenterX + ringRadius;
      }
      // Final segment from last circle to right edge of screen
      ctx.moveTo(currentX, strikeY);
      ctx.lineTo(width, strikeY);
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Draw 4 lane target circles: ALL in Coffee Color matching the line
      for (let i = 1; i <= numLanes; i++) {
        const x = i * laneWidth;

        // Path for circle
        ctx.beginPath();
        ctx.arc(x, strikeY, ringRadius, 0, Math.PI * 2);

        // Solid background fill to mask any line behind the circle
        ctx.fillStyle = '#090d16';
        ctx.fill();

        // Subtle coffee interior fill
        ctx.fillStyle = 'rgba(168, 130, 103, 0.10)';
        ctx.fill();

        // Coffee ring border
        ctx.shadowBlur = isMobileScreen ? 5 : 8;
        ctx.shadowColor = coffeeGlowColor;
        ctx.strokeStyle = 'rgba(168, 130, 103, 0.85)';
        ctx.lineWidth = isMobileScreen ? 2.5 : 3.5;
        ctx.stroke();
        ctx.shadowBlur = 0;
      }

      // Calculate node screen positions from the shared layout (progress 1 ===
      // exactly the strike line, matching the keyboard hit window).
      const activeNotes = notes.filter(n => !n.hit);
      activeNotes.forEach(note => {
        const pos = noteScreenPosition(note.laneIndex, note.progress, layout);
        note.x = pos.x;
        note.y = pos.y;
      });

      // 3. Draw Connecting Path Line between consecutive nodes
      if (activeNotes.length > 1) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
        ctx.lineWidth = isMobileScreen ? 2 : 3;
        ctx.beginPath();
        ctx.moveTo(activeNotes[0].x, activeNotes[0].y);
        for (let i = 1; i < activeNotes.length; i++) {
          ctx.lineTo(activeNotes[i].x, activeNotes[i].y);
        }
        ctx.stroke();
      }

      // 4. Draw Falling Letter Nodes (Soft matte colors by lane: 0: Yellow, 1: Blue, 2: Orange, 3: White)
      activeNotes.forEach((note, idx) => {
        const isNextTarget = idx === 0;
        const radius = isMobileScreen
          ? (isNextTarget ? 22 : 18)
          : (isNextTarget ? 34 : 28);
        const laneTheme = LANE_THEMES[note.laneIndex % 4] || LANE_THEMES[0];

        // Soft glow matching lane theme (not neon)
        ctx.shadowBlur = isNextTarget ? (isMobileScreen ? 8 : 14) : 5;
        ctx.shadowColor = isNextTarget ? 'rgba(230, 160, 40, 0.5)' : laneTheme.glow;

        // Outer Node Circle
        ctx.beginPath();
        ctx.arc(note.x, note.y, radius, 0, Math.PI * 2);

        if (note.missed) {
          ctx.fillStyle = 'rgba(200, 45, 45, 0.85)';
          ctx.strokeStyle = '#f87171';
        } else if (isNextTarget) {
          ctx.fillStyle = laneTheme.fill;
          ctx.strokeStyle = '#ffffff';
        } else {
          ctx.fillStyle = laneTheme.fill;
          ctx.strokeStyle = laneTheme.stroke;
        }

        ctx.lineWidth = isNextTarget ? (isMobileScreen ? 2.5 : 3.5) : (isMobileScreen ? 1.5 : 2);
        ctx.fill();
        ctx.stroke();
        ctx.shadowBlur = 0;

        // Pulsing indicator ring for active target
        if (isNextTarget && !note.missed) {
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
          ctx.lineWidth = isMobileScreen ? 1.5 : 2;
          ctx.beginPath();
          ctx.arc(note.x, note.y, radius + (isMobileScreen ? 4 : 6), 0, Math.PI * 2);
          ctx.stroke();
        }

        // Letter Label inside circle
        const fontSize = isMobileScreen
          ? (isNextTarget ? 17 : 14)
          : (isNextTarget ? 26 : 22);
        ctx.font = `900 ${fontSize}px "JetBrains Mono", monospace`;
        ctx.fillStyle = note.missed ? '#ffffff' : laneTheme.text;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(note.char.toUpperCase(), note.x, note.y + 1);
      });

      // 5. Draw Spark Particles
      particles.forEach(p => {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.fillStyle = p.color;
        ctx.globalAlpha = p.alpha;
        ctx.fill();
        ctx.globalAlpha = 1.0;
      });

      // 6. Draw Judgment Feedback Texts (PERFECT, GREAT, MISS)
      // While paused, feedback ages against the wall time at which the pause
      // began, so it stays visually frozen. App shifts its timestamps forward
      // by the same paused duration on resume, keeping the age continuous.
      const rawNow = Date.now();
      if (isPausedRef.current) {
        if (pauseStartWallRef.current === null) {
          pauseStartWallRef.current = rawNow;
        }
      } else {
        pauseStartWallRef.current = null;
      }
      const now = isPausedRef.current && pauseStartWallRef.current !== null
        ? pauseStartWallRef.current
        : rawNow;

      judgments.forEach(j => {
        const age = Math.max(0, (now - j.timestamp) / 1000);
        if (age < 0.8) {
          const alpha = 1 - age / 0.8;
          const yOffset = age * 50;

          ctx.font = '900 24px "Outfit", sans-serif';
          ctx.fillStyle = j.color;
          ctx.globalAlpha = alpha;
          ctx.textAlign = 'center';
          ctx.shadowBlur = 12;
          ctx.shadowColor = j.color;
          ctx.fillText(j.text, j.x, j.y - yOffset);
          ctx.shadowBlur = 0;
          ctx.globalAlpha = 1.0;
        }
      });
    };

    render();
    animationFrameId = requestAnimationFrame(function loop() {
      render();
      animationFrameId = requestAnimationFrame(loop);
    });

    return () => {
      cancelAnimationFrame(animationFrameId);
    };
  }, [notes, judgments, particles, combo, hasMobileKeyboard]);

  return (
    <div className="relative w-full h-full overflow-hidden bg-gradient-to-b from-slate-950 via-zinc-950 to-neutral-950 select-none">
      <canvas ref={canvasRef} className="w-full h-full block" />
    </div>
  );
};
