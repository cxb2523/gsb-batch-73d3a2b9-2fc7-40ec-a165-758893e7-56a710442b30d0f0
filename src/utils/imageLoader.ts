/**
 * Charge les images avec Worker (createImageBitmap) + cache IndexedDB.
 * Fallback sur le thread principal si le worker échoue ou timeout (ex: app://).
 *
 * Trois chaînes sont rendues cohérentes :
 *  1. Invalidation : `invalidateThumbnailPath(path)` supprime l'entrée
 *     image (`path`) et la miniature vidéo (`path#thumb`) d'IndexedDB,
 *     fait passer la clé à une nouvelle génération et notifie les
 *     abonnés (`onThumbnailInvalidated`) pour purger les caches mémoire.
 *  2. Déduplication : une seule pipeline réelle par clé de chemin
 *     concurrente ; tous les appelants partagent la même promesse, donc
 *     le même résultat ou le même échec (un seul décodage).
 *  3. Timeout worker : chaque tentative worker possède un jeton de
 *     règlement unique ; après le repli main thread, la réponse tardive
 *     du worker est ignorée (tentative retirée + flag settled), sans
 *     second callback ni écrasement du résultat livré.
 *
 * Les minuteurs et enregistrements de pending sont toujours nettoyés
 * (succès, erreur worker, timeout, invalidation).
 */

import { requestUrl } from 'obsidian';
import { getCachedBlob, setCachedBlob, invalidateCachedPath, VIDEO_THUMB_SUFFIX } from './imageCache';

export type CachedImage = HTMLImageElement | ImageBitmap;

export function getImageDimensions(cached: CachedImage): { w: number; h: number } {
  if (cached instanceof HTMLImageElement) {
    return { w: cached.naturalWidth || cached.width, h: cached.naturalHeight || cached.height };
  }
  return { w: cached.width, h: cached.height };
}

export function getAspectRatio(cached: CachedImage): number {
  const { w, h } = getImageDimensions(cached);
  return w && h ? w / h : 1.5;
}

type TimerHandle = ReturnType<typeof setTimeout>;

/* ------------------------------------------------------------------ */
/* Thread principal : décodage des blobs / URLs                       */
/* ------------------------------------------------------------------ */

function loadBlobOnMain(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to decode image blob on main thread'));
    };
    img.src = url;
  });
}

function loadUrlOnMain(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load image url on main thread'));
    img.src = url;
  });
}

/**
 * Repli thread principal, dans le même ordre que le comportement historique :
 * cache IndexedDB -> requestUrl -> blob décodé -> chargement direct de l'URL.
 */
async function loadImageOnMain(url: string, path: string): Promise<HTMLImageElement> {
  let blob: Blob | null = null;
  try {
    blob = await getCachedBlob(path);
  } catch {
    return loadUrlOnMain(url);
  }
  if (blob) {
    // Échec de décodage du blob en cache : erreur terminale (comme avant).
    return loadBlobOnMain(blob);
  }
  try {
    const response = await requestUrl({ url });
    const freshBlob = new Blob([response.arrayBuffer]);
    setCachedBlob(path, freshBlob).catch(() => {});
    return await loadBlobOnMain(freshBlob);
  } catch {
    return loadUrlOnMain(url);
  }
}

/* ------------------------------------------------------------------ */
/* Worker : tentative unique gardée par jeton + timeout               */
/* ------------------------------------------------------------------ */

interface WorkerAttempt {
  id: string;
  settled: boolean;
  timer: TimerHandle;
  resolve: (bitmap: ImageBitmap) => void;
  reject: (error: unknown) => void;
}

class WorkerTimeoutError extends Error {
  constructor() {
    super('Lumina image worker timed out');
    this.name = 'WorkerTimeoutError';
  }
}

let worker: Worker | null = null;
let nextWorkerId = 0;
const workerAttempts = new Map<string, WorkerAttempt>();
let workerTimeoutMs = 15000;
let videoTimeoutMs = 30000;

export interface ThumbnailLoaderConfig {
  workerTimeoutMs?: number;
  videoTimeoutMs?: number;
}

/** Permet de régler les timeouts (principalement pour les tests locaux). */
export function configureThumbnailLoader(config: ThumbnailLoaderConfig): void {
  if (typeof config.workerTimeoutMs === 'number' && config.workerTimeoutMs > 0) {
    workerTimeoutMs = config.workerTimeoutMs;
  }
  if (typeof config.videoTimeoutMs === 'number' && config.videoTimeoutMs > 0) {
    videoTimeoutMs = config.videoTimeoutMs;
  }
}

/** État interne utile à la vérification des nettoyages (tests/debug). */
export function getThumbnailLoaderState(): {
  inflightKeys: string[];
  workerAttemptCount: number;
  epochs: Record<string, number>;
} {
  const epochs: Record<string, number> = {};
  keyEpochs.forEach((value, key) => {
    epochs[key] = value;
  });
  return {
    inflightKeys: Array.from(inflightJobs.keys()),
    workerAttemptCount: workerAttempts.size,
    epochs,
  };
}

/** Réinitialise l'état singleton (échantillons de vérification locale). */
export function resetThumbnailLoaderForTest(): void {
  workerAttempts.forEach((attempt) => {
    attempt.settled = true;
    clearTimeout(attempt.timer);
  });
  workerAttempts.clear();
  inflightJobs.clear();
  keyEpochs.clear();
  worker = null;
  nextWorkerId = 0;
}

export function initWorker(workerUrl: string): void {
  if (worker) return;
  try {
    const w = new Worker(workerUrl);
    worker = w;
    w.onmessage = (e: MessageEvent<{ id: string; bitmap?: ImageBitmap; error?: true }>) => {
      const data = e.data as { id?: string; bitmap?: ImageBitmap; error?: true } | null;
      const id = data?.id;
      if (!id) return;
      const attempt = workerAttempts.get(id);
      // Si la tentative a déjà été réglée (timeout/repli, erreur worker,
      // invalidation), la réponse tardive est purement ignorée.
      if (!attempt || attempt.settled) return;
      attempt.settled = true;
      clearTimeout(attempt.timer);
      workerAttempts.delete(id);
      if (data.error || !data.bitmap) {
        attempt.reject(new Error('Lumina image worker reported a decode error'));
      } else {
        attempt.resolve(data.bitmap);
      }
    };
    w.onerror = () => {
      // Worker inutilisable (ex: URL app:// refusée) : on rejette toutes
      // les tentatives en cours pour déclencher le repli main thread, et on
      // nettoie minuteurs + enregistrements.
      worker = null;
      try {
        w.terminate();
      } catch {
        /* ignore */
      }
      workerAttempts.forEach((attempt, id) => {
        if (attempt.settled) return;
        attempt.settled = true;
        clearTimeout(attempt.timer);
        workerAttempts.delete(id);
        attempt.reject(new Error('Lumina image worker crashed'));
      });
    };
  } catch {
    worker = null;
  }
}

function workerDecode(url: string, path: string): Promise<ImageBitmap> {
  return new Promise<ImageBitmap>((resolve, reject) => {
    if (!worker) {
      reject(new Error('Lumina image worker is not available'));
      return;
    }
    const id = `img-${++nextWorkerId}`;
    const timer = setTimeout(() => {
      const attempt = workerAttempts.get(id);
      if (!attempt || attempt.settled) return;
      attempt.settled = true;
      clearTimeout(attempt.timer);
      workerAttempts.delete(id);
      // Le repli main thread prend le relais ; la réponse éventuelle du
      // worker sera ignorée par le handler onmessage (entrée supprimée).
      reject(new WorkerTimeoutError());
    }, workerTimeoutMs);

    const attempt: WorkerAttempt = { id, settled: false, timer, resolve, reject };
    workerAttempts.set(id, attempt);
    try {
      worker.postMessage({ id, url, path });
    } catch (err) {
      attempt.settled = true;
      clearTimeout(timer);
      workerAttempts.delete(id);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

/* ------------------------------------------------------------------ */
/* Déduplication par chemin + générations d'invalidation               */
/* ------------------------------------------------------------------ */

interface InflightJob {
  key: string;
  epoch: number;
  promise: Promise<unknown>;
}

const inflightJobs = new Map<string, InflightJob>();
const keyEpochs = new Map<string, number>();

function currentEpoch(key: string): number {
  return keyEpochs.get(key) ?? 0;
}

/**
 * Retourne l'unique job actif pour la clé. Les appels concurrents avec la
 * même génération partagent la même promesse ; après invalidation la
 * génération change et un nouveau job est démarré.
 */
function acquireJob<T>(
  key: string,
  start: () => Promise<T>
): { promise: Promise<T>; epoch: number } {
  const epoch = currentEpoch(key);
  const existing = inflightJobs.get(key);
  if (existing && existing.epoch === epoch) {
    return { promise: existing.promise as Promise<T>, epoch };
  }
  const promise = start();
  const job: InflightJob = { key, epoch, promise };
  inflightJobs.set(key, job);
  const release = () => {
    if (inflightJobs.get(key) === job) inflightJobs.delete(key);
  };
  promise.then(release, release);
  return { promise, epoch };
}

/**
 * Abonne un callback public au job partagé. Une livraison d'une génération
 * périmée (fichier invalidé pendant le chargement) est supprimée : elle ne
 * doit jamais écraser le résultat de la nouvelle génération.
 */
function subscribeToJob<T>(
  promise: Promise<T>,
  key: string,
  epoch: number,
  onLoad: (img: T) => void,
  onError: () => void
): void {
  let delivered = false;
  promise.then(
    (value) => {
      if (delivered) return;
      delivered = true;
      if (currentEpoch(key) !== epoch) return;
      onLoad(value);
    },
    () => {
      if (delivered) return;
      delivered = true;
      if (currentEpoch(key) !== epoch) return;
      onError();
    }
  );
}

/* ------------------------------------------------------------------ */
/* Invalidation (fichier modifié / supprimé / renommé)               */
/* ------------------------------------------------------------------ */

export type ThumbnailInvalidationListener = (path: string) => void;
const invalidationListeners = new Set<ThumbnailInvalidationListener>();

/** S'abonne aux invalidations de miniatures ; retourne la désinscription. */
export function onThumbnailInvalidated(listener: ThumbnailInvalidationListener): () => void {
  invalidationListeners.add(listener);
  return () => {
    invalidationListeners.delete(listener);
  };
}

/**
 * Invalide le cache d'un chemin source :
 *  - supprime l'image IndexedDB (`path`) et la miniature vidéo (`path#thumb`) ;
 *  - incrémente la génération des jobs en cours pour ces clés (leurs
 *    résultats tardifs sont ignorés) et détache les jobs du registre ;
 *  - notifie les abonnés (cache mémoire React, etc.) APRÈS la purge IDB.
 */
export async function invalidateThumbnailPath(path: string): Promise<void> {
  if (!path) return;
  // Purge d'abord le stockage persistant : la rechargement déclenché par
  // la notification lira obligatoirement le contenu courant.
  await invalidateCachedPath(path);

  const keys = [path, path + VIDEO_THUMB_SUFFIX];
  for (const key of keys) {
    keyEpochs.set(key, currentEpoch(key) + 1);
    const job = inflightJobs.get(key);
    if (job) inflightJobs.delete(key);
  }

  invalidationListeners.forEach((listener) => {
    try {
      listener(path);
    } catch {
      /* un abonné défaillant ne doit pas interrompre l'invalidation */
    }
  });
}

/* ------------------------------------------------------------------ */
/* Images                                                             */
/* ------------------------------------------------------------------ */

async function loadImagePipeline(url: string, path: string): Promise<CachedImage> {
  // Le worker vérifie lui-même IndexedDB, récupère le fichier et décode.
  if (worker) {
    try {
      return await workerDecode(url, path);
    } catch {
      // Timeout ou erreur worker -> repli thread principal. La réponse
      // tardive du worker est gardée par le jeton de tentative.
    }
  }
  return loadImageOnMain(url, path);
}

/**
 * Charge une image (Worker + IndexedDB, repli main thread).
 * Signature publique historique conservée.
 * Les appels concurrents pour le même `path` ne déclenchent qu'un seul
 * décodage et partagent le résultat ou l'échec.
 */
export function loadImage(
  url: string,
  path: string,
  onLoad: (img: HTMLImageElement | ImageBitmap) => void,
  onError: () => void,
  workerUrl?: string
): void {
  if (workerUrl) initWorker(workerUrl);
  const key = path;
  const job = acquireJob(key, () => loadImagePipeline(url, path));
  subscribeToJob(job.promise, key, job.epoch, onLoad, onError);
}

/* ------------------------------------------------------------------ */
/* Miniatures vidéo (frame capturée sur le thread principal)         */
/* ------------------------------------------------------------------ */

function captureVideoFrame(url: string, thumbKey: string): Promise<ImageBitmap> {
  return new Promise<ImageBitmap>((resolve, reject) => {
    const video = document.createElement('video') as HTMLVideoElement;
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';

    let settled = false;
    let timer: TimerHandle | null = null;

    const cleanup = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      video.onerror = null;
      video.onseeked = null;
      video.onloadedmetadata = null;
      video.src = '';
      video.load();
    };

    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Video thumbnail capture timed out'));
    }, videoTimeoutMs);

    video.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Video frame capture failed'));
    };

    video.onseeked = () => {
      if (settled) return;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        if (canvas.width === 0 || canvas.height === 0) {
          settled = true;
          cleanup();
          reject(new Error('Video has no decodable dimensions'));
          return;
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          settled = true;
          cleanup();
          reject(new Error('2D canvas context unavailable'));
          return;
        }
        ctx.drawImage(video, 0, 0);
        createImageBitmap(canvas).then(
          (bitmap) => {
            if (settled) {
              try {
                bitmap.close();
              } catch {
                /* ignore */
              }
              return;
            }
            settled = true;
            cleanup();
            // Persistance best-effort de la miniature JPEG.
            canvas.toBlob(
              (blob) => {
                if (blob) setCachedBlob(thumbKey, blob).catch(() => {});
              },
              'image/jpeg',
              0.85
            );
            resolve(bitmap);
          },
          (err) => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(err instanceof Error ? err : new Error('createImageBitmap failed for video frame'));
          }
        );
      } catch (err) {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err instanceof Error ? err : new Error('Video frame capture failed'));
      }
    };

    video.onloadedmetadata = () => {
      video.currentTime = Math.min(0.5, video.duration * 0.1);
    };

    video.src = url;
    video.load();
  });
}

async function loadVideoThumbnailPipeline(url: string, thumbKey: string): Promise<ImageBitmap> {
  const cachedBlob = await getCachedBlob(thumbKey).catch(() => null);
  if (cachedBlob) {
    try {
      return await createImageBitmap(cachedBlob);
    } catch {
      // Blob de cache corrompu : on recapture une frame depuis la vidéo.
    }
  }
  return captureVideoFrame(url, thumbKey);
}

/**
 * Charge une miniature vidéo (frame à ~0.5s) et la met en cache IndexedDB.
 * Signature publique historique conservée. Les appels concurrents pour le
 * même chemin partagent une seule capture / un seul décodage.
 */
export function loadVideoThumbnail(
  url: string,
  path: string,
  onLoad: (img: ImageBitmap) => void,
  onError: () => void
): void {
  const key = path + VIDEO_THUMB_SUFFIX;
  const job = acquireJob(key, () => loadVideoThumbnailPipeline(url, key));
  subscribeToJob(job.promise, key, job.epoch, onLoad, onError);
}
