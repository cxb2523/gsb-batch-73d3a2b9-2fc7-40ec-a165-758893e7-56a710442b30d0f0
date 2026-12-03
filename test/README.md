# Vérification locale des miniatures Lumina

Ce dossier contient des échantillons **localement constructibles** qui vérifient
les trois chaînes de cohérence des chargements de miniatures :

1. **Invalidation du cache** — un fichier image (ou sa vidéo) est remplacé ;
   `invalidateThumbnailPath(path)` supprime les entrées IndexedDB
   `path` et `path#thumb` ; le rechargement obtient le nouveau contenu
   (image décodée via le thread principal + nouvelle frame vidéo).
2. **Déduplication concurrente** — trois appels simultanés à `loadImage` /
   `loadVideoThumbnail` sur le même chemin ne déclenchent qu'une seule
   pipeline réelle (un seul `postMessage` Worker / une seule capture vidéo) ;
   tous les appelants partagent le même `ImageBitmap`/`HTMLImageElement`
   ou le même échec.
3. **Timeout Worker + réponse tardive** — quand le Worker ne répond pas
   avant le timeout, le repli thread principal livre le résultat une seule
   fois ; le message tardif du Worker (y compris un doublon) est ignoré et
   ne déclenche aucun second callback ni écrasement.

Sont également couverts : le nettoyage des `pending` et des minuteurs
après succès / erreur Worker (`onerror`) / timeout, et l'invalidation pendant
un chargement en cours (la réponse de l'ancienne génération est supprimée).

## Comment lancer

```bash
npm install      # si node_modules absent (esbuild est une dépendance de dev)
npm run verify
```

Le script `test/run-verification.mjs` :

- bundle `test/verify-thumbnails.mjs` avec **esbuild** en important les
  vrais modules source `src/utils/imageLoader.ts` et
  `src/utils/imageCache.ts` ;
- alias `obsidian` vers `test/fakes/obsidian-stub.mjs` (le `requestUrl` est
  piloté par `globalThis.__fakeRequestUrl`) ;
- exécute le bundle avec Node (>= 18) en injectant des doubles locaux :
  IndexedDB en mémoire (`test/fakes/fake-indexeddb.mjs`), `Worker`
  scriptable, `Image`, `document.createElement('video'|'canvas')`,
  `createImageBitmap` et `URL.createObjectURL`.

Aucun navigateur, Obsidian ou réseau n'est nécessaire. Le processus se
termine avec le code `0` si les 40+ assertions passent, `1` sinon.

## Structure

- `verify-thumbnails.mjs` — scénarios d'assertions (les trois cas demandés
  + cas de nettoyage/génération).
- `run-verification.mjs` — bundling esbuild + exécution.
- `fakes/fake-indexeddb.mjs` — mini IndexedDB en mémoire.
- `fakes/obsidian-stub.mjs` — stub de `requestUrl`.
- `.build/` — sortie de bundling (ignorée par git).

## Chaînes corrigées dans le code

- `src/utils/imageCache.ts` : `deleteCachedBlob` + `invalidateCachedPath`
  (image + clé `path#thumb`), export de `VIDEO_THUMB_SUFFIX`.
- `src/utils/imageLoader.ts` :
  - registre de jobs par clé avec promesse partagée (single-flight) et
    générations d'invalidation (epoch) ;
  - passerelle Worker avec tentative à règlement unique, minuteur de
    timeout, suppression de l'entrée pending et garde-fou `settled` ;
  - `invalidateThumbnailPath` + bus `onThumbnailInvalidated` ;
  - capture vidéo promisifiée avec timeout et nettoyage garanti.
  - les signatures publiques `loadImage`, `loadVideoThumbnail`,
    `initWorker` et le repli thread principal sont inchangés.
- `src/components/PhotoGallery.tsx` : écoute des événements vault
  `modify`/`delete`/`rename` sur les médias -> invalidation +
  `refreshGallery()` ; abonnement au bus d'invalidation pour purger le
  cache mémoire `cacheRef` et forcer le redessin/rechargement.
- `src/main.ts` : écoute plugin-lifetime des mêmes événements pour purger
  le cache même si la vue galerie est fermée.
- `worker.js` / `main.js` : bundles de distribution reconstruits avec
  `npm run build`.
