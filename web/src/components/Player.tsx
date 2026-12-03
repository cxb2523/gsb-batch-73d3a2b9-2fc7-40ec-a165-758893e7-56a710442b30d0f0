import { useEffect, useMemo, useRef, useState } from 'react';
import { CanvasPlayer, type PlayerState } from '../player/CanvasPlayer';
import { api } from '../api';
import type { PlayUrl, Track } from '../types';
import { formatDuration } from '../util';

type Stats = ReturnType<CanvasPlayer['getStats']>;

function pickDefaultVideo(videos: Track[]): number | undefined {
  if (videos.length === 0) return undefined;
  const byHeight = [...videos].sort((a, b) => (b.height ?? 0) - (a.height ?? 0));
  const upTo1080 = byHeight.find((v) => (v.height ?? 0) <= 1080);
  return (upTo1080 ?? byHeight[0]).id;
}

const avc = (v: Track) => v.codecs.startsWith('avc');

/** Clamp a resume position into the valid timeline for the given duration. */
function clampResumeSeconds(t: number, durationSec: number): number {
  if (!Number.isFinite(t) || t < 0) return 0;
  if (Number.isFinite(durationSec) && durationSec > 0) return Math.min(t, durationSec);
  return t;
}

// Automatic expired-link refreshes allowed per "playback episode" (from a load
// until the session reaches 'playing' again). One is exactly the required
// handoff; a second expiry before playback is treated as a failed refresh and
// surfaced as an error instead of looping reloads.
const MAX_AUTO_REFRESHES = 1;

interface PlayerProps {
  playUrl: PlayUrl;
  bvid: string;
  cid?: number;
  /** Resume position (seconds) for the initial load, e.g. from watch history. */
  startAt?: number;
}

export function Player({ playUrl, bvid, cid, startAt = 0 }: PlayerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<CanvasPlayer | null>(null);
  // Single source of truth for the position a reload should resume from. It is
  // updated both by playback time reports and by explicit seeks, so a scrub
  // made just before a quality switch / link refresh is honoured.
  const positionRef = useRef(clampResumeSeconds(startAt, playUrl.durationSec));
  const firstLoadRef = useRef(true);
  // Monotonic id of the latest (effect-driven) reload request; stale async
  // continuations from superseded effects must not touch UI state.
  const loadSeqRef = useRef(0);
  // Coalesces concurrent expiry signals into one in-flight playurl request.
  const refreshInFlightRef = useRef<Promise<unknown> | null>(null);
  // Count of automatic expiry refreshes consumed in the current episode.
  const refreshBudgetRef = useRef(0);
  const lastVideoIdRef = useRef<number | undefined>(undefined);
  // Bumped by the manual Retry button to re-run the load effect.
  const [reloadNonce, setReloadNonce] = useState(0);

  // `pu` starts as the prop and is only replaced in place when a playurl refresh
  // is needed (expired links). New videos/parts remount this component entirely.
  const [pu, setPu] = useState(playUrl);
  const [state, setState] = useState<PlayerState>('idle');
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(playUrl.durationSec);
  // Always start at full volume — the car's system volume is the real control.
  const [volume, setVolume] = useState(1);
  const [videoId, setVideoId] = useState<number | undefined>(() =>
    pickDefaultVideo(playUrl.videos.filter(avc)),
  );
  const [err, setErr] = useState('');
  const [showStats, setShowStats] = useState(
    () => typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('debug'),
  );
  const [stats, setStats] = useState<Stats | null>(null);

  // Only AVC video + AAC audio are guaranteed to decode via WebCodecs everywhere.
  const avcVideos = useMemo(() => pu.videos.filter(avc), [pu]);
  const audio = useMemo(() => {
    const aac = pu.audios.filter((a) => a.codecs.startsWith('mp4a'));
    return (aac.length ? aac : pu.audios).sort((a, b) => b.bandwidth - a.bandwidth)[0];
  }, [pu]);
  const qualityOptions = useMemo(
    () =>
      avcVideos.map((v) => ({
        id: v.id,
        label: pu.qualities.find((q) => q.id === v.id)?.label ?? `${v.height ?? v.id}p`,
      })),
    [avcVideos, pu],
  );

  // Create the engine once (per mount = per video/part).
  useEffect(() => {
    if (!canvasRef.current) return;
    if (!window.isSecureContext) {
      setErr(
        'Serve this site over HTTPS. On plain HTTP the browser disables WebCodecs and other secure APIs, so video cannot play. (localhost is exempt, which is why dev works.)',
      );
      setState('error');
      return;
    }
    if (!CanvasPlayer.isSupported()) {
      setErr('This browser lacks WebCodecs (VideoDecoder/AudioDecoder), which this player requires.');
      setState('error');
      return;
    }
    const player = new CanvasPlayer(canvasRef.current, {
      onTime: (t) => {
        positionRef.current = t;
        setTime(t);
      },
      onDurationChange: setDuration,
      onStateChange: (s) => {
        setState(s);
        // The fresh links are proven good once the replacement session plays;
        // from then on a later genuine expiry gets a fresh refresh allowance.
        if (s === 'playing') refreshBudgetRef.current = 0;
      },
      onError: (message) => setErr(message),
      onExpired: () => {
        // Signed stream links expired. Coalesce every expiry signal (both
        // tracks can report 403; a quality switch can overlap a refresh) onto
        // one playurl request, then let the pu-driven load effect perform the
        // same session handoff as a quality switch, resuming at positionRef.
        if (refreshInFlightRef.current) return;
        if (refreshBudgetRef.current >= MAX_AUTO_REFRESHES) {
          // The refreshed links expired again before playback recovered. Show
          // the error and stop — never auto-retry into a reload loop. The user
          // can use Retry or pick another quality.
          setErr(
            'Stream link expired and the automatic refresh did not restore playback. Use Retry or choose another quality.',
          );
          return;
        }
        refreshBudgetRef.current += 1;
        const request = api
          .playurl(bvid, cid)
          .then((fresh) => {
            setErr('');
            setPu(fresh);
          })
          .catch((e) => {
            // Surface the failure; no automatic retry is scheduled here.
            setErr('Stream link expired and refresh failed: ' + (e instanceof Error ? e.message : String(e)));
          })
          .finally(() => {
            refreshInFlightRef.current = null;
          });
        refreshInFlightRef.current = request;
      },
    });
    player.setVolume(volume);
    playerRef.current = player;
    return () => {
      player.destroy();
      playerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // (Re)load when the selected quality changes (videoId), links refresh (pu),
  // or the user presses Retry (reloadNonce). Every run is one explicit playback
  // session: the resume position is computed once, clamped to the duration,
  // and handed to CanvasPlayer.load() which owns the token-guarded resume seek.
  // Rapid successive runs are invalidated by loadSeqRef; the player itself also
  // bumps its session token inside load(), so an earlier incomplete load can
  // never overwrite the last selection or leave pipelines/requests behind.
  useEffect(() => {
    const player = playerRef.current;
    if (!player || videoId === undefined) return;
    const v = avcVideos.find((x) => x.id === videoId) ?? avcVideos[0];
    if (!v || !audio) {
      setErr('No AVC video track available for this video.');
      return;
    }

    const isQualityChange = videoId !== lastVideoIdRef.current;
    lastVideoIdRef.current = videoId;
    if (isQualityChange) refreshBudgetRef.current = 0;

    // First load resumes from watch history; every later reload (quality switch
    // or expired-link refresh) resumes from the latest playback/seek position.
    const rawPosition = firstLoadRef.current ? startAt : positionRef.current;
    firstLoadRef.current = false;
    const resumeTo = clampResumeSeconds(rawPosition, pu.durationSec);
    positionRef.current = resumeTo;

    const seq = ++loadSeqRef.current;
    setErr('');
    setState('buffering');

    void (async () => {
      try {
        await player.load({
          videoUrl: v.url,
          videoBackupUrl: v.backupUrl,
          audioUrl: audio.url,
          audioBackupUrl: audio.backupUrl,
          durationSec: pu.durationSec,
          resumeAt: resumeTo,
        });
      } catch (e) {
        if (seq === loadSeqRef.current) {
          setErr('Failed to load stream: ' + (e instanceof Error ? e.message : String(e)));
        }
      }
    })();

    return () => {
      // This effect generation is superseded. The next effect's load() tears
      // the old player session down synchronously (demuxers/decoders/nodes/
      // requests); this token only guards the async continuation above.
      loadSeqRef.current += 1;
    };
  }, [videoId, pu, reloadNonce, avcVideos, audio, startAt]);

  // Poll live stats while the overlay is visible.
  useEffect(() => {
    if (!showStats) {
      setStats(null);
      return;
    }
    const id = window.setInterval(() => {
      const p = playerRef.current;
      if (p) setStats(p.getStats());
    }, 500);
    return () => clearInterval(id);
  }, [showStats]);

  const onVolume = (v: number) => {
    setVolume(v);
    playerRef.current?.setVolume(v);
  };

  const onSeek = (t: number) => {
    const clamped = clampResumeSeconds(t, duration);
    // Record the seek intent immediately: if a quality switch or link refresh
    // reloads right after this, the handoff resumes here rather than at the
    // last periodic playback report.
    positionRef.current = clamped;
    setTime(clamped);
    void playerRef.current?.seek(clamped);
  };

  // User-initiated quality switch: clear any prior failure and give the new
  // explicit session a fresh expiry-refresh allowance. The effect is the single
  // reload path shared with link refreshes.
  const onSelectQuality = (id: number) => {
    if (id === videoId) return;
    refreshBudgetRef.current = 0;
    setErr('');
    setState('buffering');
    setVideoId(id);
  };

  // Manual recovery after a load/refresh failure. This is user-driven, so it is
  // the only retry path; nothing in the player retries automatically in a loop.
  const onRetry = () => {
    refreshBudgetRef.current = 0;
    setErr('');
    setState('buffering');
    setReloadNonce((n) => n + 1);
  };

  const toggleFullscreen = () => {
    const el = rootRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen?.();
  };

  const playing = state === 'playing';
  const busy = state === 'buffering' || state === 'idle';
  const showPlayOverlay = (state === 'paused' || state === 'ended') && !err;

  return (
    <div className="player-block">
      <div className="player-shell">
        <div className="cplayer" ref={rootRef}>
          <canvas
            ref={canvasRef}
            className="cplayer-canvas"
            onClick={() => playerRef.current?.togglePlay()}
          />

          {showStats && stats && (
            <div className="cplayer-stats">
              <div>
                state <b>{stats.state}</b>
              </div>
              <div>
                render <b>{stats.renderFps} fps</b> · decode {stats.decodeFps} fps
              </div>
              <div>
                queue {stats.queued} · inDecode {stats.decodeQueue} · dropped {stats.dropped}
              </div>
              <div>
                buffer v{stats.bufferedVideoSec}s · a{stats.bufferedAudioSec}s
              </div>
              <div>
                {stats.resolution} {stats.codec}
              </div>
              <div>t {stats.currentSec}s</div>
            </div>
          )}

          {busy && !err && (
            <div className="cplayer-overlay">
              <div className="spinner" />
            </div>
          )}
          {showPlayOverlay && (
            <button
              className="cplayer-play-overlay"
              onClick={() => playerRef.current?.play()}
              aria-label={state === 'ended' ? 'Replay' : 'Play'}
            >
              <span>{state === 'ended' ? '↻' : '►'}</span>
            </button>
          )}
          {err && (
            <div
              className="cplayer-overlay cplayer-error"
              style={{ pointerEvents: 'auto', flexDirection: 'column', gap: '0.9rem' }}
              role="alert"
            >
              <p style={{ margin: 0, maxWidth: '90%' }}>{err}</p>
              <button className="part-btn" type="button" onClick={onRetry}>
                Retry
              </button>
            </div>
          )}

          <div className="cplayer-controls">
            <button className="cplayer-btn" onClick={() => playerRef.current?.togglePlay()}>
              {playing ? '❚❚' : '►'}
            </button>
            <span className="cplayer-time">{formatDuration(time)}</span>
            <input
              className="cplayer-seek"
              type="range"
              min={0}
              max={Math.max(duration, 0.1)}
              step={0.1}
              value={Math.min(time, duration)}
              onChange={(e) => onSeek(Number(e.target.value))}
            />
            <span className="cplayer-time">{formatDuration(duration)}</span>

            <input
              className="cplayer-vol"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={volume}
              onChange={(e) => onVolume(Number(e.target.value))}
              aria-label="Volume"
            />

            <button
              className={'cplayer-btn' + (showStats ? ' cplayer-btn-on' : '')}
              onClick={() => setShowStats((s) => !s)}
              aria-label="Toggle stats"
              title="Playback stats"
            >
              ⓘ
            </button>
            <button className="cplayer-btn" onClick={toggleFullscreen} aria-label="Fullscreen">
              ⛶
            </button>
          </div>
        </div>
      </div>

      {/* Quality as plain buttons below the player — the Tesla browser can't
          open native <select> dropdowns reliably. */}
      {qualityOptions.length > 1 && (
        <div className="quality-row">
          <span className="quality-label">Quality</span>
          {qualityOptions.map((q) => (
            <button
              key={q.id}
              className={'part-btn' + (q.id === videoId ? ' active' : '')}
              type="button"
              onClick={() => onSelectQuality(q.id)}
            >
              {q.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
