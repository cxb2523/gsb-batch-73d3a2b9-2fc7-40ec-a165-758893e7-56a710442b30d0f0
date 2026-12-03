/**
 * Cache persistant d'images via IndexedDB.
 * Survit à la fermeture d'Obsidian.
 *
 * Les clés sont les chemins des fichiers source ; les miniatures vidéo
 * utilisent la clé `path + VIDEO_THUMB_SUFFIX`. Quand un fichier est
 * modifié ou supprimé, `invalidateCachedPath` supprime les deux entrées
 * pour forcer une nouvelle décodage à partir du contenu courant.
 */

const DB_NAME = 'lumina-image-cache';
const DB_VERSION = 1;
const STORE_NAME = 'images';

/** Suffixe de la clé de cache d'une miniature de vidéo. */
export const VIDEO_THUMB_SUFFIX = '#thumb';

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onerror = () => reject(new Error(req.error?.message ?? 'Failed to open IndexedDB'));
    req.onsuccess = () => resolve(req.result);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE_NAME, { keyPath: 'path' });
    };
  });
}

export function getCachedBlob(path: string): Promise<Blob | null> {
  return openDB().then((db) => {
    return new Promise<Blob | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(path);
      req.onsuccess = () => {
        const row = req.result as { path: string; blob: Blob } | undefined;
        resolve(row?.blob ?? null);
      };
      req.onerror = () => reject(new Error(req.error?.message ?? 'Failed to read from cache'));
    }).finally(() => db.close());
  });
}

export function setCachedBlob(path: string, blob: Blob): Promise<void> {
  return openDB().then((db) => {
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const req = tx.objectStore(STORE_NAME).put({ path, blob });
      req.onsuccess = () => resolve();
      req.onerror = () => reject(new Error(req.error?.message ?? 'Failed to write to cache'));
    }).finally(() => db.close());
  });
}

/**
 * Supprime une entrée de cache (image ou miniature vidéo).
 * Résout normalement si l'entrée n'existe pas.
 */
export function deleteCachedBlob(path: string): Promise<void> {
  return openDB().then((db) => {
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const req = tx.objectStore(STORE_NAME).delete(path);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(new Error(req.error?.message ?? 'Failed to delete from cache'));
    }).finally(() => db.close());
  });
}

/**
 * Invalide toutes les entrées de cache liées à un chemin de fichier :
 * l'image décodée (`path`) et la miniature de sa vidéo (`path#thumb`).
 * Les erreurs IndexedDB sont absorbées : l'invalidation ne doit pas
 * bloquer le rechargement (les lectures recalées feront de toute façon
 * retomber sur le réseau / le décodage local).
 */
export async function invalidateCachedPath(path: string): Promise<void> {
  await Promise.all(
    [path, path + VIDEO_THUMB_SUFFIX].map((key) =>
      deleteCachedBlob(key).catch(() => {
        /* cache best-effort */
      })
    )
  );
}
