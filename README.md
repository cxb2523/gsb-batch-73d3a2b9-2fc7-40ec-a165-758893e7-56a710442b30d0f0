<h1 align="center">Modern Audio</h1>

<p align="center">
  <a href="https://github.com/qq15725/modern-audio/blob/master/LICENSE" class="mr-3">
    <img src="https://img.shields.io/npm/l/modern-audio.svg" alt="License">
  </a>
  <a href="https://www.npmjs.com/package/modern-audio">
    <img src="https://img.shields.io/npm/v/modern-audio.svg" alt="Version">
  </a>
  <a href="https://cdn.jsdelivr.net/npm/modern-audio/dist/modern-audio.js">
    <img src="https://img.shields.io/bundlephobia/minzip/modern-audio" alt="Minzip">
  </a>
</p>

## Feature

- Adjustment decibel
- Adjustment fade in
- Adjustment fade out
- Adjustment stereo
- Enable noise reduction
- Render bar chart from peaks data
- Render bar chart from peaks time domain data
- Export multiple audio as single wav file

## Installation

### pnpm

```sh
pnpm add modern-audio
```

### npm

```sh
npm i modern-audio
```

## Usage

### Basic

```ts
import { createAudio } from 'modern-audio'

const audio = createAudio('./test/assets/audio.mp3')
await audio.load()

audio.set({
  db: 1,
  pan: 0.1,
  // fadeIn: 3,
  fadeIn: { at: 0, duration: 3 },
  fadeOut: 5,
  noiseReduction: true,
  playbackRate: 2,
  loop: true,
})

// onclick after call
audio.start()

// Pause
// audio.reset()

// Play
// audio.start(0, audio.context.currentTime)
```

### Export multiple audio as single wav file

Each audio created against the offline context keeps its own `db`, `fadeIn`,
`fadeOut` and `noiseReduction` settings; mixing happens on the Web Audio graph,
so the rendered WAV is exactly the sum of the configured sources. Every source
must have finished `load()` before exporting — otherwise `exportOfflineAudio`
rejects instead of emitting a silent segment.

```ts
import { createAudio, createOfflineAudioContext, downloadOfflineAudio } from 'modern-audio'

// 10s duration, 2 channels. The WAV keeps the rendered channel count, so
// `createOfflineAudioContext(10, 1)` produces a mono file.
const context = createOfflineAudioContext(10)

const audio = createAudio('./test/assets/audio.mp3', context)
await audio.load()

audio.set('db', 1)
audio.set('pan', 0.1)
audio.set('fadeIn', 3)
audio.set('fadeOut', 5)
audio.set('noiseReduction', true)

const audio1 = createAudio('./test/assets/audio.mp3', context)
await audio1.load()

audio1.set('db', 0)
audio1.set('pan', 0)
audio1.set('fadeIn', 0)
audio1.set('fadeOut', 0)
audio1.set('noiseReduction', false)

// Start each source on the offline timeline (optional: export starts loaded
// instances at 0 if you never called start()).
audio.start()
audio1.start(2) // second source joins at 2s

// Render, write the WAV and download it.
await downloadOfflineAudio(context, 'mix')
// or: const blob = await exportOfflineAudio(context)
```

### Web custom component

```ts
import { ModernAudio } from 'modern-audio'

ModernAudio.install()
```

html

```html
<audio
  is="modern-audio"
  src="./test/assets/audio.mp3"
  controls
  db="1"
  pan="0.1"
  fade-in="3"
  fade-out="5"
  noise-reduction
></audio>
```

### CDN of usage

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>modern-audio</title>
  <script src="https://cdn.jsdelivr.net/npm/modern-audio/dist/modern-audio.js"></script>
  <script>
    window['modern-audio'].ModernAudio.install()
  </script>
</head>
<body>
  <audio
    is="modern-audio"
    src="./test/assets/audio.mp3"
    controls
    db="1"
    pan="0.1"
    fade-in="3"
    fade-out="5"
    noise-reduction
  ></audio>
</body>
</html>
```
