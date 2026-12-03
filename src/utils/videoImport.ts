// src/utils/videoImport.ts
//
// Single handoff path for taking a video (a local File or a Blob stored in
// IndexedDB) into the editing Studio. Both the video player (LocalVideos) and
// any future entry point must go through these helpers instead of assembling
// their own sessionStorage payloads.
//
// Ownership rule for object URLs:
//   A blob: URL is always owned by the module that created it. URLs are never
//   handed across pages — Studio re-creates its own URL from the IndexedDB
//   Blob (or from a File), so a URL can only ever be revoked by its owner and
//   never while another screen is still using it.

export type DurationPreference = 'short' | 'long';

export interface StudioImportRequest {
  /** Monotonic token so a stale import can never overwrite a newer one. */
  nonce: number;
  /** Set when the source is a video saved in IndexedDB. */
  videoId?: string;
  /** Set when the source is a plain File that has not been saved. */
  fileName?: string;
  fileType?: string;
  /** Best-known duration at import time; Studio re-measures and clamps to it. */
  duration: number;
  /** Trim range chosen before import (already clamped to duration). */
  startTime: number;
  endTime: number;
  name: string;
  createdAt: number;
}

const STORAGE_KEY = 'camcut.studioImportRequest';

let nonceCounter = 0;

function nextNonce(): number {
  nonceCounter += 1;
  return Date.now() * 1000 + nonceCounter;
}

/**
 * Default initial selection for a clip of `duration` seconds. This is the one
 * place the default in/out points are computed, shared by every entry point so
 * the library, player and Studio always agree on the initial trim range.
 */
export function getDefaultTrimRange(
  duration: number,
  preference: DurationPreference = 'short',
): { startTime: number; endTime: number } {
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const defaultLength = preference === 'long' ? 30 : 6;
  const endTime = Math.min(defaultLength, safeDuration);
  return { startTime: 0, endTime: endTime > 0 ? endTime : safeDuration };
}

/** Clamp an externally supplied trim range into a valid, ordered range. */
export function clampTrimRange(
  startTime: number,
  endTime: number,
  duration: number,
): { startTime: number; endTime: number } {
  if (!Number.isFinite(duration) || duration <= 0) {
    return { startTime: 0, endTime: 0 };
  }
  let start = Number.isFinite(startTime) ? Math.max(0, startTime) : 0;
  let end = Number.isFinite(endTime) ? Math.max(0, endTime) : 0;

  start = Math.min(start, duration);
  end = Math.min(end, duration);
  if (end <= start) {
    const fallback = getDefaultTrimRange(duration);
    start = fallback.startTime;
    end = fallback.endTime;
  }
  return { startTime: start, endTime: end };
}

interface BaseRequest {
  name: string;
  duration: number;
  preference?: DurationPreference;
  startTime?: number;
  endTime?: number;
}

/** Build the import request for a video saved in IndexedDB. */
export function createLibraryImportRequest(
  args: BaseRequest & { videoId: string },
): StudioImportRequest {
  return buildRequest(args);
}

/** Build the import request for a local File that has not been saved. */
export function createFileImportRequest(
  args: BaseRequest & { fileName: string; fileType?: string },
): StudioImportRequest {
  return buildRequest(args);
}

function buildRequest(
  args: BaseRequest & { videoId?: string; fileName?: string; fileType?: string },
): StudioImportRequest {
  const hasExplicitRange =
    Number.isFinite(args.startTime) &&
    Number.isFinite(args.endTime) &&
    (args.startTime as number) >= 0 &&
    (args.endTime as number) > (args.startTime as number);

  const range = hasExplicitRange
    ? clampTrimRange(args.startTime as number, args.endTime as number, args.duration)
    : getDefaultTrimRange(args.duration, args.preference ?? 'short');

  return {
    nonce: nextNonce(),
    videoId: args.videoId,
    fileName: args.fileName,
    fileType: args.fileType,
    duration: args.duration,
    startTime: range.startTime,
    endTime: range.endTime,
    name: args.name,
    createdAt: Date.now(),
  };
}

/** Persist an import request so Studio can pick it up after navigation. */
export function queueStudioImport(request: StudioImportRequest): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(request));
  } catch (err) {
    // sessionStorage may be unavailable (private mode / quota). The dispatch
    // event below still delivers the request within the same page lifecycle.
    console.warn('Unable to persist studio import request:', err);
  }
  // Notify a Studio instance that is already mounted (same-document navigation).
  window.dispatchEvent(new CustomEvent(STORAGE_KEY, { detail: request }));
}

/** Read and remove a queued request. Returns null when nothing is queued. */
export function consumeQueuedStudioImport(): StudioImportRequest | null {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(STORAGE_KEY);
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as StudioImportRequest;
    if (!parsed || typeof parsed !== 'object') return null;
    if (!Number.isFinite(parsed.duration) || parsed.duration <= 0) return null;
    if (!parsed.videoId && !parsed.fileName) return null;
    return parsed;
  } catch (err) {
    console.warn('Discarding malformed studio import request:', err);
    return null;
  }
}

/** Event name fired when an import request is queued while Studio is mounted. */
export const STUDIO_IMPORT_EVENT = STORAGE_KEY;
