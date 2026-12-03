import { readOrganyaSong } from "../organya/readOrganyaSong.js"
import type { OrganyaSong } from "../organya/OrganyaSong.js"

export type OrganyaSongLogLevel = "warning" | "error"

export type OrganyaSongLogger = (level: OrganyaSongLogLevel, message: string) => void

export interface CreateOrganyaSongLoaderOptions {
  /** Resolves the URL of the binary Organya file for a song key. */
  readonly resolveUrl: (key: string) => string | URL
  /** Fetch implementation to use (defaults to the global `fetch`). */
  readonly fetchImpl?: typeof fetch
  /** Parser diagnostic logger (defaults to `console.warn`/`console.error`). */
  readonly logger?: OrganyaSongLogger
}

/**
 * Creates the page's song-loading pipeline: fetch the binary Organya data,
 * parse it with {@link readOrganyaSong}, and apply the Cave Story-specific
 * percussion instrument correction.
 *
 * The returned function rejects when the HTTP response is not ok or when
 * parsing throws; the selection coordinator turns that into a safe rollback
 * instead of touching the player with an unfinished object.
 */
export function createOrganyaSongLoader(
  options: CreateOrganyaSongLoaderOptions,
): (key: string) => Promise<OrganyaSong> {
  const fetchImpl = options.fetchImpl ?? fetch
  const logger: OrganyaSongLogger = options.logger ?? ((level, message) => {
    if (level === "warning") {
      console.warn(message)
    } else {
      console.error(message)
    }
  })

  return async function loadOrganyaSong(key: string): Promise<OrganyaSong> {
    const response = await fetchImpl(options.resolveUrl(key))
    if (!response.ok) {
      throw new Error(`Failed to fetch Organya song "${key}": HTTP ${response.status} ${response.statusText}`.trim())
    }

    const song = readOrganyaSong(await response.arrayBuffer(), logger)

    // In Cave Story, percussion instrument types are fixed (unlike in other Organya implementations), so we need to
    // modify the percussion tracks to get the expected sounds.
    for (let i = 8; i < song.tracks.length; i++) {
      ;(song.tracks[i] as { instrument: number }).instrument = i - 8
    }

    return song
  }
}
