/**
 * Vérification locale des trois chaînes de cohérence des miniatures Lumina :
 *
 *  1. Cache invalidation : remplacer un fichier puis recharger -> nouveau
 *     contenu, pour l'image IndexedDB (`path`) et la miniature vidéo
 *     (`path#thumb`).
 *  2. Déduplication concourante : 3 requêtes simultanées sur le même chemin
 *     -> un seul postMessage Worker / une seule capture vidéo ; tous les
 *     appelants partagent le même résultat ou le même échec.
 *  3. Timeout Worker + repli main thread : la réponse tardive du Worker est
 *     ignorée, un seul callback est déclenché et le résultat de repli n'est
 *     pas écrasé.
 *
 * Également : nettoyage des pending/timers, erreur Worker (onerror), et
 * invalidation pendant un chargement en cours (génération périmée ignorée).
 *
 * Ce fichier est bundle par test/run-verification.mjs (esbuild, alias
 * `obsidian` -> test/fakes/obsidian-stub.mjs) puis exécuté par Node.
 */

import { createFakeIndexedDB } from './fakes/fake-indexeddb.mjs';
import {
  loadImage,
  loadVideoThumbnail,
  invalidateThumbnailPath,
  onThumbnailInvalidated,
  configureThumbnailLoader,
  getThumbnailLoaderState,
  resetThumbnailLoaderForTest,
} from '../src/utils/imageLoader.ts';

/* ------------------------------------------------------------------ */
/* Mini framework d'assertions                                        */
/* ------------------------------------------------------------------ */

const failures = [];
let passed = 0;

function assert(condition, message) {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${message}`);
  } else {
    failures.push(message);
    console.error(`  ✗ ${message}`);
  }
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 1000, label = 'condition') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return true;
    await delay(5);
  }
  console.error(`    (waitFor timeout: ${label})`);
  return false;
}

async function blobText(blob) {
  return new TextDecoder().decode(await blob.arrayBuffer());
}

/* ------------------------------------------------------------------ */
/* Faux environnement navigateur                                       */
/* ------------------------------------------------------------------ */

const blobByObjectUrl = new Map();
let objectUrlSeq = 0;
const videoElements = [];

class FakeImage {
  constructor() {
    this.onload = null;
    this.onerror = null;
    this._src = '';
    this.__blob = null;
  }
  set src(value) {
    this._src = value;
    this.__blob = blobByObjectUrl.get(value) ?? null;
    // Décodage asynchrone (comme un vrai <img>).
    setTimeout(() => {
      this.naturalWidth = 10;
      this.naturalHeight = 10;
      this.width = 10;
      this.height = 10;
      if (typeof this.onload === 'function') this.onload();
    }, 0);
  }
  get src() {
    return this._src;
  }
}

class FakeWorker {
  static instances = [];
  static onPost = null;

  constructor(url) {
    this.url = url;
    this.onmessage = null;
    this.onerror = null;
    this.posted = [];
    this.terminated = false;
    FakeWorker.instances.push(this);
  }
  postMessage(message) {
    this.posted.push(message);
    if (typeof FakeWorker.onPost === 'function') FakeWorker.onPost(this, message);
  }
  terminate() {
    this.terminated = true;
  }
  emit(data) {
    if (typeof this.onmessage === 'function') this.onmessage({ data });
  }
  emitError() {
    if (typeof this.onerror === 'function') this.onerror({});
  }
}

function installBrowserFakes() {
  globalThis.URL = globalThis.URL ?? {};
  URL.createObjectURL = (blob) => {
    const url = `blob:fake-object-url-${++objectUrlSeq}`;
    blobByObjectUrl.set(url, blob);
    return url;
  };
  URL.revokeObjectURL = () => {};
  globalThis.Image = FakeImage;
  globalThis.Worker = FakeWorker;

  globalThis.createImageBitmap = async (source) => {
    let marker = 'bitmap';
    if (source instanceof Blob) {
      marker = source.__marker ?? 'blob-bitmap';
    } else if (source && source.tagName === 'CANVAS') {
      marker = 'captured-video-frame';
    } else if (source && typeof source.__marker === 'string') {
      marker = source.__marker;
    }
    return { width: 16, height: 9, __marker: marker, close() {} };
  };

  globalThis.document = {
    createElement(tag) {
      if (tag === 'video') {
        const video = {
          tagName: 'VIDEO',
          muted: false,
          playsInline: false,
          preload: '',
          videoWidth: 320,
          videoHeight: 180,
          duration: 2,
          onloadedmetadata: null,
          onseeked: null,
          onerror: null,
          _currentTime: 0,
          _src: '',
          set src(value) {
            this._src = value;
          },
          get src() {
            return this._src;
          },
          set currentTime(value) {
            this._currentTime = value;
            setTimeout(() => {
              if (typeof this.onseeked === 'function') this.onseeked();
            }, 0);
          },
          get currentTime() {
            return this._currentTime;
          },
          load() {
            setTimeout(() => {
              if (globalThis.__fakeVideoMode === 'error') {
                if (typeof this.onerror === 'function') this.onerror();
              } else if (typeof this.onloadedmetadata === 'function') {
                this.onloadedmetadata();
              }
            }, 0);
          },
        };
        videoElements.push(video);
        return video;
      }
      if (tag === 'canvas') {
        return {
          tagName: 'CANVAS',
          width: 0,
          height: 0,
          getContext() {
            return { drawImage() {} };
          },
          toBlob(callback) {
            setTimeout(() => {
              const blob = new Blob([new TextEncoder().encode('NEW-VIDEO-THUMB-BYTES')]);
              blob.__marker = 'NEW-VIDEO-THUMB-BLOB';
              callback(blob);
            }, 0);
          },
        };
      }
      return {};
    },
  };
}

function freshWorld() {
  resetThumbnailLoaderForTest();
  const idb = createFakeIndexedDB();
  globalThis.indexedDB = idb;
  blobByObjectUrl.clear();
  videoElements.length = 0;
  FakeWorker.instances.length = 0;
  FakeWorker.onPost = null;
  globalThis.__fakeRequestUrl = null;
  globalThis.__fakeVideoMode = 'frame';
  return idb;
}

/* ------------------------------------------------------------------ */
/* Helpers callback -> promise                                         */
/* ------------------------------------------------------------------ */

function loadImageAsync(url, path, workerUrl) {
  return new Promise((resolve, reject) => {
    loadImage(
      url,
      path,
      (img) => resolve({ img }),
      () => reject(new Error(`loadImage onError for ${path}`)),
      workerUrl
    );
  });
}

function loadVideoAsync(url, path) {
  return new Promise((resolve, reject) => {
    loadVideoThumbnail(url, path, (img) => resolve({ img }), () =>
      reject(new Error(`loadVideoThumbnail onError for ${path}`))
    );
  });
}

/* ------------------------------------------------------------------ */
/* Scénario 1 : invalidation + remplacement                            */
/* ------------------------------------------------------------------ */

async function scenarioInvalidation() {
  console.log('\n[1] Invalidation : remplacement de fichier -> rechargement du nouveau contenu');
  const idb = freshWorld();
  configureThumbnailLoader({ workerTimeoutMs: 5000, videoTimeoutMs: 5000 });

  const oldImageBlob = new Blob([new TextEncoder().encode('OLD-IMAGE-CONTENT')]);
  oldImageBlob.__marker = 'OLD-IMAGE';
  const oldThumbBlob = new Blob([new TextEncoder().encode('OLD-VIDEO-THUMB')]);
  oldThumbBlob.__marker = 'OLD-THUMB';
  const store = idb.store('images');
  store.set('photos/a.jpg', { path: 'photos/a.jpg', blob: oldImageBlob });
  store.set('videos/v.mp4#thumb', { path: 'videos/v.mp4#thumb', blob: oldThumbBlob });

  const invalidated = [];
  const unsubscribe = onThumbnailInvalidated((p) => invalidated.push(p));

  let requestUrlCalls = 0;
  const newImageBytes = new TextEncoder().encode('NEW-IMAGE-CONTENT-REPLACED');
  globalThis.__fakeRequestUrl = async () => {
    requestUrlCalls += 1;
    return {
      status: 200,
      headers: {},
      arrayBuffer: newImageBytes.buffer.slice(
        newImageBytes.byteOffset,
        newImageBytes.byteOffset + newImageBytes.byteLength
      ),
      json: null,
      text: '',
    };
  };

  // Ancien contenu servi depuis le cache (image).
  const firstImage = await loadImageAsync('app://vault/photos/a.jpg', 'photos/a.jpg');
  assert(firstImage.img instanceof FakeImage, 'image initiale décodée sur le thread principal');
  assert(firstImage.img.__blob === oldImageBlob, 'avant remplacement : le blob en cache (ancien) est utilisé');

  // Ancienne miniature vidéo servie depuis le cache (#thumb).
  const firstVideo = await loadVideoAsync('app://vault/videos/v.mp4', 'videos/v.mp4');
  assert(firstVideo.img.__marker === 'OLD-THUMB', 'avant remplacement : la miniature vidéo en cache est l\'ancienne');

  // Le fichier est remplacé / supprimé par l'utilisateur (événement vault
  // -> invalidateThumbnailPath dans PhotoGallery).
  await invalidateThumbnailPath('photos/a.jpg');
  await invalidateThumbnailPath('videos/v.mp4');

  assert(!store.get('photos/a.jpg'), 'entrée IndexedDB image invalidée (path supprimé)');
  assert(!store.get('videos/v.mp4#thumb'), 'entrée IndexedDB vidéo invalidée (path#thumb supprimé)');
  assert(
    invalidated.includes('photos/a.jpg') && invalidated.includes('videos/v.mp4'),
    "bus d'invalidation notifie les deux chemins (le composant purgera son cache mémoire)"
  );

  // Rechargement après remplacement : doit aller chercher le nouveau contenu.
  const secondImage = await loadImageAsync('app://vault/photos/a.jpg', 'photos/a.jpg');
  const deliveredText = await blobText(secondImage.img.__blob);
  assert(deliveredText === 'NEW-IMAGE-CONTENT-REPLACED', 'après remplacement : le rechargement obtient la nouvelle image');
  assert(requestUrlCalls === 1, 'le nouveau contenu a été récupéré une seule fois via requestUrl');
  const recached = store.get('photos/a.jpg');
  assert(!!recached && (await blobText(recached.blob)) === 'NEW-IMAGE-CONTENT-REPLACED', 'la nouvelle image est réécrite dans IndexedDB');

  // Rechargement de la miniature vidéo : capture d'une nouvelle frame.
  const secondVideo = await loadVideoAsync('app://vault/videos/v.mp4', 'videos/v.mp4');
  assert(secondVideo.img.__marker === 'captured-video-frame', 'après remplacement : une nouvelle frame vidéo est capturée');
  // Le write IndexedDB via canvas.toBlob est best-effort/asynchrone : on attend sa completion.
  const thumbWritten = await waitFor(
    () => {
      const row = store.get('videos/v.mp4#thumb');
      return !!row && row.blob.__marker === 'NEW-VIDEO-THUMB-BLOB';
    },
    500,
    'nouvelle miniature vidéo écrite en cache'
  );
  assert(thumbWritten, 'la nouvelle miniature vidéo est écrite dans IndexedDB');
  const newThumbRow = store.get('videos/v.mp4#thumb');
  assert(!!newThumbRow && (await blobText(newThumbRow.blob)) === 'NEW-VIDEO-THUMB-BYTES', 'le contenu de la nouvelle miniature est le nouveau frame');
  assert(videoElements.length === 1, 'une seule capture vidéo effectuée après invalidation');

  unsubscribe();
}

/* ------------------------------------------------------------------ */
/* Scénario 2 : déduplication concurrente                              */
/* ------------------------------------------------------------------ */

async function scenarioDedup() {
  console.log('\n[2] Déduplication : mêmes chemins concurrents -> un seul décodage');
  freshWorld();
  configureThumbnailLoader({ workerTimeoutMs: 5000 });

  const postCounts = new Map();
  FakeWorker.onPost = (worker, message) => {
    postCounts.set(message.path, (postCounts.get(message.path) ?? 0) + 1);
    const bitmap = { width: 4, height: 3, __marker: `WORKER-BITMAP:${message.path}` };
    setTimeout(() => worker.emit({ id: message.id, bitmap }), 5);
  };

  const url = 'app://vault/dup.jpg';
  const path = 'p/dup.jpg';
  const results = await Promise.all([
    loadImageAsync(url, path, 'fake-worker.js'),
    loadImageAsync(url, path, 'fake-worker.js'),
    loadImageAsync(url, path, 'fake-worker.js'),
  ]);

  assert((postCounts.get(path) ?? 0) === 1, 'une seule demande Worker postée pour 3 requêtes concurrentes');
  assert(FakeWorker.instances.length === 1, 'un seul Worker créé partagé par les 3 requêtes');
  assert(
    results[0].img === results[1].img && results[1].img === results[2].img,
    'les 3 attendants partagent exactement le même bitmap'
  );
  assert(results[0].img.__marker === `WORKER-BITMAP:${path}`, 'le résultat partagé est bien celui du décodage Worker');

  await delay(20);
  const stateAfterSuccess = getThumbnailLoaderState();
  assert(stateAfterSuccess.inflightKeys.length === 0, 'job unique retiré du registre après livraison');
  assert(stateAfterSuccess.workerAttemptCount === 0, 'enregistrement pending Worker nettoyé après succès');

  // Échec partagé : 3 requêtes vidéo concurrentes sur un fichier qui échoue
  // -> une seule capture, toutes reçoivent le même échec.
  globalThis.__fakeVideoMode = 'error';
  const beforeVideos = videoElements.length;
  const videoOutcomes = await Promise.allSettled([
    loadVideoAsync('app://vault/bad.mp4', 'p/bad.mp4'),
    loadVideoAsync('app://vault/bad.mp4', 'p/bad.mp4'),
    loadVideoAsync('app://vault/bad.mp4', 'p/bad.mp4'),
  ]);
  assert(videoOutcomes.every((o) => o.status === 'rejected'), 'les 3 requêtes vidéo reçoivent le même échec');
  assert(videoElements.length - beforeVideos === 1, 'une seule capture vidéo lancée malgré 3 requêtes');
  await delay(20);
  assert(getThumbnailLoaderState().inflightKeys.length === 0, 'registre des jobs nettoyé après échec');
}

/* ------------------------------------------------------------------ */
/* Scénario 3 : timeout Worker + message tardif                         */
/* ------------------------------------------------------------------ */

async function scenarioTimeoutStaleMessage() {
  console.log('\n[3] Timeout Worker -> repli main thread : réponse tardive ignorée');
  freshWorld();
  configureThumbnailLoader({ workerTimeoutMs: 40 });

  // Le Worker ne répond jamais (decode bloqué).
  FakeWorker.onPost = () => {};

  let requestUrlCalls = 0;
  const fallbackBytes = new TextEncoder().encode('MAIN-THREAD-FALLBACK-IMAGE');
  globalThis.__fakeRequestUrl = async () => {
    requestUrlCalls += 1;
    return {
      status: 200,
      headers: {},
      arrayBuffer: fallbackBytes.buffer.slice(
        fallbackBytes.byteOffset,
        fallbackBytes.byteOffset + fallbackBytes.byteLength
      ),
      json: null,
      text: '',
    };
  };

  const delivered = [];
  const errors = [];
  loadImage(
    'app://vault/slow.jpg',
    'p/slow.jpg',
    (img) => delivered.push(img),
    () => errors.push(1),
    'fake-worker.js'
  );

  const gotFallback = await waitFor(() => delivered.length === 1, 1000, 'fallback delivered');
  assert(gotFallback, 'le repli main thread livre un résultat après le timeout Worker');
  assert(delivered.length === 1 && errors.length === 0, 'un seul callback onLoad, aucun onError');
  assert(delivered[0] instanceof FakeImage, 'le résultat livré provient du thread principal (pas du Worker)');
  assert(requestUrlCalls === 1, 'la chaîne de repli main thread s\'est exécutée une seule fois');

  // Le message tardif du Worker arrive APRÈS le repli livré.
  const worker = FakeWorker.instances[0];
  const lateId = worker.posted[0].id;
  const lateBitmap = { width: 99, height: 99, __marker: 'LATE-WORKER-BITMAP' };
  worker.emit({ id: lateId, bitmap: lateBitmap });
  // Un second message tardif du même id (doublon réseau) doit aussi être ignoré.
  worker.emit({ id: lateId, bitmap: { width: 1, height: 1, __marker: 'LATE-DUP' } });

  await delay(100);
  assert(delivered.length === 1, 'les messages tardifs ne déclenchent pas de second callback');
  assert(errors.length === 0, 'aucun callback d\'erreur supplémentaire');
  assert(delivered[0] instanceof FakeImage, 'le résultat de repli livré n\'est pas écrasé par le bitmap tardif');
  assert(delivered[0].__marker !== 'LATE-WORKER-BITMAP', 'le bitmap tardif n\'a pas remplacé l\'image affichée');

  const state = getThumbnailLoaderState();
  assert(state.workerAttemptCount === 0, 'la tentative timeoutée a été retirée de la table pending');
  assert(state.inflightKeys.length === 0, 'le job de chargement est nettoyé');
  assert(worker.terminated === false, 'le Worker source n\'est pas terminé par un simple timeout (repli non destructif)');
}

/* ------------------------------------------------------------------ */
/* Scénario 4 : erreur Worker (onerror) -> nettoyage + repli          */
/* ------------------------------------------------------------------ */

async function scenarioWorkerErrorCleanup() {
  console.log('\n[4] Erreur Worker : nettoyage des tentatives/timers et repli');
  freshWorld();
  configureThumbnailLoader({ workerTimeoutMs: 5000 });

  FakeWorker.onPost = (worker) => {
    setTimeout(() => worker.emitError(), 5);
  };
  const fallbackBytes = new TextEncoder().encode('AFTER-WORKER-ERROR');
  globalThis.__fakeRequestUrl = async () => ({
    status: 200,
    headers: {},
    arrayBuffer: fallbackBytes.buffer.slice(fallbackBytes.byteOffset, fallbackBytes.byteOffset + fallbackBytes.byteLength),
    json: null,
    text: '',
  });

  const result = await loadImageAsync('app://vault/broken-worker.jpg', 'p/broken.jpg', 'fake-worker.js');
  assert(result.img instanceof FakeImage, 'après onerror Worker, le repli main thread réussit');
  await delay(20);
  assert(getThumbnailLoaderState().workerAttemptCount === 0, 'toutes les tentatives et minuteurs sont nettoyés sur onerror');
  assert(FakeWorker.instances[0].terminated === true, 'le Worker défaillant est terminé');

  // Un chargement ultérieur réinitialise un Worker frais (comportement historique).
  FakeWorker.onPost = (worker, message) => {
    setTimeout(() => worker.emit({ id: message.id, bitmap: { __marker: 'REINIT-WORKER' } }), 5);
  };
  const before = FakeWorker.instances.length;
  const result2 = await loadImageAsync('app://vault/again.jpg', 'p/again.jpg', 'fake-worker.js');
  assert(FakeWorker.instances.length === before + 1, 'un nouveau Worker est créé après l\'erreur');
  assert(result2.img.__marker === 'REINIT-WORKER', 'le nouveau Worker fonctionne et livre le résultat');
}

/* ------------------------------------------------------------------ */
/* Scénario 5 : invalidation pendant un chargement (génération)       */
/* ------------------------------------------------------------------ */

async function scenarioInvalidationDuringFlight() {
  console.log('\n[5] Invalidation en cours de chargement : l\'ancienne réponse est ignorée');
  freshWorld();
  configureThumbnailLoader({ workerTimeoutMs: 200 });

  FakeWorker.onPost = (worker, message) => {
    if (message.path === 'p/gen.jpg' && worker.posted.length === 2) {
      // La seconde génération répond vite avec le nouveau contenu.
      setTimeout(() => worker.emit({ id: message.id, bitmap: { __marker: 'NEW-GENERATION-BITMAP' } }), 5);
    }
    // La première requête reste sans réponse (réponse tardive simulée plus bas).
  };

  let oldDelivered = null;
  loadImage(
    'app://vault/gen.jpg',
    'p/gen.jpg',
    (img) => {
      oldDelivered = img;
    },
    () => {
      oldDelivered = 'ERROR';
    },
    'fake-worker.js'
  );
  await delay(15); // la première requête Worker est partie

  await invalidateThumbnailPath('p/gen.jpg'); // bump de génération + purge IDB

  const newResult = await loadImageAsync('app://vault/gen.jpg', 'p/gen.jpg', 'fake-worker.js');
  assert(newResult.img.__marker === 'NEW-GENERATION-BITMAP', 'le rechargement post-invalidation livre la nouvelle génération');

  // Réponse tardive de l'ancienne tentative (même Worker, premier id).
  const worker = FakeWorker.instances[0];
  const oldId = worker.posted[0].id;
  worker.emit({ id: oldId, bitmap: { __marker: 'OLD-GENERATION-BITMAP' } });
  await delay(60);

  assert(oldDelivered === null, 'l\'ancien appelant ne reçoit pas le résultat périmé (pas de callback obsolète)');
  assert(getThumbnailLoaderState().workerAttemptCount === 0, 'tentatives Worker des deux générations nettoyées');
  assert(getThumbnailLoaderState().inflightKeys.length === 0, 'aucun job suspendu restant');
}

/* ------------------------------------------------------------------ */
/* Exécution                                                           */
/* ------------------------------------------------------------------ */

async function main() {
  installBrowserFakes();
  try {
    await scenarioInvalidation();
    await scenarioDedup();
    await scenarioTimeoutStaleMessage();
    await scenarioWorkerErrorCleanup();
    await scenarioInvalidationDuringFlight();
  } catch (err) {
    console.error('\n[ERREUR] Un scénario a levé une exception:', err);
    failures.push(`exception: ${err?.message ?? err}`);
  }

  console.log(`\n========================================`);
  console.log(`Vérification terminée : ${passed} assertions réussies, ${failures.length} échec(s).`);
  if (failures.length > 0) {
    console.error('Échecs :');
    failures.forEach((f) => console.error(`  - ${f}`));
    process.exitCode = 1;
  } else {
    console.log('Toutes les chaînes (invalidation / déduplication / timeout) sont cohérentes.');
  }
}

main();
