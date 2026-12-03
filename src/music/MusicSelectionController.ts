import type { OrganyaSong } from "../organya/OrganyaSong.js"

/**
 * The subset of {@link OrganyaMusicPlayer} that the selection coordinator drives.
 * `OrganyaMusicPlayer` structurally implements this interface, so the coordinator
 * stays independent from the Web Audio implementation and can be tested with
 * lightweight fakes.
 */
export interface MusicTransport {
  song: OrganyaSong | undefined
  readonly state: "paused" | "playing"
  position: number
  play(): void
  pause(): void
}

/**
 * Loads one song key (network fetch + binary parse + data corrections).
 * Implementations may resolve with a parsed {@link OrganyaSong} or reject with
 * an error (e.g. `fetch` returned a non-ok response or parsing threw).
 */
export type SongLoader = (key: string) => Promise<OrganyaSong>

/**
 * Views the coordinator talks to. The page wires these to the real
 * `<select>` and `.status` elements; tests supply recording fakes.
 */
export interface MusicSelectionView {
  /**
   * Reflect the committed key in the dropdown. Called both on successful
   * commits (to keep the control in sync) and after a failed/cancelled load
   * (to roll the dropdown back to the last usable selection).
   */
  setSelectedKey(key: string): void

  /** Show a human-readable notice (failure or cancellation) in the status area. */
  showNotice(message: string): void

  /** Remove the notice so the normal position readout can be rendered again. */
  clearNotice(): void
}

export interface MusicSelectionControllerOptions {
  /**
   * Lazily provides the player. The page passes a `Lazy<OrganyaMusicPlayer>`
   * getter so the AudioContext is only constructed when transport is needed.
   */
  readonly player: () => MusicTransport

  /** The fetch/parse/correct pipeline for a single song key. */
  readonly loadSong: SongLoader

  /** DOM-facing callbacks. Omit for headless logic tests. */
  readonly view?: MusicSelectionView

  /**
   * Cache of successfully parsed songs keyed by song key. The page shares the
   * same `Map` it used before; the coordinator is its only owner now.
   */
  readonly cache?: Map<string, OrganyaSong>

  /** Receives load failures (the page mirrors them to `console.error`). */
  readonly logError?: (message: string, error: unknown) => void
}

/**
 * A single selection intent. Every dropdown change creates a fresh intent with
 * a unique id; an intent is current only while it is the controller's
 * `#activeIntent`. Results of superseded or cancelled intents are discarded
 * before they can touch the player, the dropdown, the playback state or the
 * position.
 */
interface LoadIntent {
  readonly id: number
  readonly key: string
}

/**
 * Coordinates the "select -> load -> apply -> play/pause" chain so that rapid
 * switching and stop-during-load cannot leave the player out of sync with the
 * dropdown or let a late load resume playback.
 *
 * Concurrency model
 * -----------------
 * - `select(key)` always starts a new {@link LoadIntent} and replaces the
 *   active one. The previous intent is implicitly superseded.
 * - Both cache hits and cache misses flow through the same async pipeline and
 *   the same `activeIntent === intent` freshness gate immediately before the
 *   song is written to the player.
 * - A successful parse is stored in the cache even when its intent is later
 *   superseded, so the work is not lost for future selections.
 * - `stop()` clears the active intent (cancelling the pending switch), pauses
 *   the transport and resets the position to zero. Any result arriving
 *   afterwards fails the gate and is dropped.
 * - Load failures for the *current* intent roll the dropdown back to the last
 *   committed key and report the error; the player is never assigned a
 *   partially loaded object. Failures of already-superseded intents are logged
 *   but do not alter the UI.
 */
export class MusicSelectionController {
  readonly #player: () => MusicTransport
  readonly #loadSong: SongLoader
  readonly #view: MusicSelectionView | undefined
  readonly #cache: Map<string, OrganyaSong>
  readonly #logError: (message: string, error: unknown) => void

  #nextIntentId = 0
  #activeIntent: LoadIntent | null = null
  #committedKey: string | undefined

  constructor(options: MusicSelectionControllerOptions) {
    this.#player = options.player
    this.#loadSong = options.loadSong
    this.#view = options.view
    this.#cache = options.cache ?? new Map<string, OrganyaSong>()
    this.#logError = options.logError ?? ((message, error) => {
      console.error(message, error)
    })
  }

  /** The key of the song currently applied to the player, if any. */
  get committedKey(): string | undefined {
    return this.#committedKey
  }

  /** Whether the latest selection has not yet settled (load in flight). */
  get isLoading(): boolean {
    return this.#activeIntent !== null
  }

  /** Number of songs currently held in the cache (tests/inspection). */
  get cacheSize(): number {
    return this.#cache.size
  }

  /**
   * Handle a dropdown change. This is a brand-new load intent: any request
   * started by an earlier selection is now superseded and its eventual result
   * will be discarded.
   */
  select(key: string): void {
    const intent: LoadIntent = { id: ++this.#nextIntentId, key }
    this.#activeIntent = intent
    this.#view?.clearNotice()
    void this.#loadAndApply(intent)
  }

  /**
   * Handle the Play/Pause submit button.
   *
   * If the dropdown's key has no settled or in-flight intent yet (notably the
   * first click before any `change` event, when the select still shows its
   * default entry), a selection intent is started for it. Otherwise the
   * existing intent is reused so clicking Play/Pause never triggers a duplicate
   * load or restarts a pending switch. The transport is then toggled
   * immediately; a pending song application preserves the player's
   * play/pause state through `OrganyaMusicPlayer`'s `song` setter.
   */
  togglePlayPause(key: string): void {
    if (this.#committedKey !== key && this.#activeIntent?.key !== key) {
      this.select(key)
    }

    const player = this.#player()
    if (player.state === "paused") {
      player.play()
    } else {
      player.pause()
    }
  }

  /**
   * Handle the Stop button.
   *
   * Cancels the pending track switch (if any), pauses playback and resets the
   * position to zero. The dropdown is rolled back to the last committed key so
   * it keeps matching the player. Late results of the cancelled intent fail the
   * freshness gate and cannot change the song, state or position, and therefore
   * cannot resume playback.
   */
  stop(): void {
    const cancelledIntent = this.#activeIntent
    this.#activeIntent = null

    const player = this.#player()
    player.pause()
    player.position = 0

    if (this.#committedKey !== undefined) {
      // Roll the select back to the song the player still holds.
      this.#view?.setSelectedKey(this.#committedKey)
    }

    if (cancelledIntent !== null && cancelledIntent.key !== this.#committedKey) {
      this.#view?.showNotice(`Stopped — cancelled loading "${cancelledIntent.key}".`)
    } else {
      this.#view?.showNotice("Stopped.")
    }
  }

  async #loadAndApply(intent: LoadIntent): Promise<void> {
    let song: OrganyaSong
    try {
      // Cache hit and cache miss converge here and share the exact same gate
      // below — a cached song is never applied without checking that its
      // intent is still the latest selection.
      const cachedSong = this.#cache.get(intent.key)
      if (cachedSong !== undefined) {
        song = cachedSong
      } else {
        song = await this.#loadSong(intent.key)
        // Retain successfully parsed songs even if this intent is superseded
        // before its result is applied; future selections of the same key hit
        // the cache.
        this.#cache.set(intent.key, song)
      }
    } catch (error) {
      this.#handleLoadFailure(intent, error)
      return
    }

    if (this.#activeIntent !== intent) {
      // Superseded by a newer selection or cancelled by Stop: drop the result
      // without touching the player, dropdown, state or position.
      return
    }

    this.#commit(intent.key, song)
  }

  #commit(key: string, song: OrganyaSong): void {
    const player = this.#player()
    if (player.song !== song) {
      // Assignment goes through OrganyaMusicPlayer's song setter, which keeps
      // its existing song/state/position semantics (it pauses and restores
      // playback around a swap when the player was playing).
      player.song = song
    }

    this.#committedKey = key
    this.#activeIntent = null

    // Keep the control aligned with what was actually applied.
    this.#view?.setSelectedKey(key)
    this.#view?.clearNotice()
  }

  #handleLoadFailure(intent: LoadIntent, error: unknown): void {
    this.#logError(`Failed to load song "${intent.key}":`, error)

    if (this.#activeIntent !== intent) {
      // The failure belongs to a request that was already superseded (or
      // cancelled by Stop). The newer intent owns the player and dropdown;
      // the late failure must not roll anything back.
      return
    }

    this.#activeIntent = null

    // Report through the existing status area (and console via logError).
    this.#view?.showNotice(`Failed to load "${intent.key}". Keeping the previous track.`)

    // Roll the dropdown back to the last usable committed selection. The
    // player was never assigned the failed result, so it remains on the
    // previous available song with its state and position untouched.
    if (this.#committedKey !== undefined) {
      this.#view?.setSelectedKey(this.#committedKey)
    }
  }
}
