// Local HLS fixtures for the player harness. Two ladders with deliberately different shapes, so storing a
// *level index* instead of a height would be caught immediately:
//
//   s1 (3 rungs: 360 / 720 / 1080)   audio: en, ja   subtitles: en, es
//   s2 (5 rungs: 240 / 360 / 480 / 720 / 1080)   audio: ja, en   subtitles: es, en
//
// The second manifest reverses both track orders; a session that restores choices by index instead of by
// language (or by level number instead of height) will visibly pick the wrong item after an episode change.
//
// Run standalone: node tests/media/fixtures.mjs   (writes tests/media/out)
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const OUT = join(here, 'out');

const SEG = 12; // one long segment is enough: the harness never decodes media

export function writeFixtures() {
  const write = (rel, text) => {
    mkdirSync(dirname(join(OUT, rel)), { recursive: true });
    writeFileSync(join(OUT, rel), text);
  };

  const master = (name, heights, audio, subs) => {
    const mediaTag = (type, group, list) =>
      list.map(([lang, label, isDefault]) => `#EXT-X-MEDIA:TYPE=${type},GROUP-ID="${group}",NAME="${label}",LANGUAGE="${lang}",DEFAULT=${isDefault ? 'YES' : 'NO'},AUTOSELECT=YES`);
    let text = '#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-INDEPENDENT-SEGMENTS\n';
    text += mediaTag('AUDIO', 'aud', audio).join('\n') + '\n';
    text += mediaTag('SUBTITLES', 'subs', subs).join('\n') + '\n';
    for (const h of heights) {
      text += `#EXT-X-STREAM-INF:BANDWIDTH=${Math.round(h * 2600)},AVERAGE-BANDWIDTH=${Math.round(h * 2100)},RESOLUTION=${Math.round((h * 16) / 9)}x${h},FRAME-RATE=23.976,CODECS="avc1.640028,mp4a.40.2",AUDIO="aud",SUBTITLES="subs"\n`;
      text += `${name}/v${h}.m3u8\n`;
    }
    write(`${name}/master.m3u8`, text);
    for (const h of heights) write(`${name}/v${h}.m3u8`, mediaPlaylist('seg.m4s'));
    for (const [lang] of audio) write(`${name}/audio-${lang}.m3u8`, mediaPlaylist('audio.m4s'));
    for (const [lang] of subs) write(`${name}/sub-${lang}.m3u8`, mediaPlaylist('sub.m4s'));
  };

  const mediaPlaylist = (file) =>
    `#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:${SEG}\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:${SEG}.0,\n${file}\n#EXT-X-ENDLIST\n`;

  // The fake engine never fetches these, but a native-path player would; keep them tiny and valid-looking.
  const vtt = (label, line) =>
    `WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n${label}: ${line}\n`;

  master('s1', [360, 720, 1080], [['en', 'English', true], ['ja', 'Japanese', false]], [['en', 'English', true], ['es', 'Español', false]]);
  master('s2', [240, 360, 480, 720, 1080], [['ja', 'Japanese', true], ['en', 'English', false]], [['es', 'Español', true], ['en', 'English', false]]);

  write('s1/sidecar-en.vtt', vtt('English', 'one'));
  write('s1/sidecar-es.vtt', vtt('Español', 'uno'));
  write('s2/sidecar-en.vtt', vtt('English', 'two'));
  write('s2/sidecar-es.vtt', vtt('Español', 'dos'));
  // Segment placeholders so prefetch/probe requests terminate instead of hanging.
  for (const n of ['s1', 's2']) for (const f of ['seg.m4s', 'audio.m4s', 'sub.m4s', 'init.mp4', 'audio.mp4', 'sub.mp4']) write(`${n}/${f}`, '');
  return OUT;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) console.log(writeFixtures());
