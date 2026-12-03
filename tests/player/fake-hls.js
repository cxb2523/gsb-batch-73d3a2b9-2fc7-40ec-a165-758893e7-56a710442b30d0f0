// A small fake hls.js instance for the local harness. It parses nothing itself — it reads the fixture master
// playlist (served from tests/media/out) so the level list, track order and language tags match real playlists,
// then exposes the subset of the hls.js API that js/watch.js uses. This lets the whole player run offline in a
// headless browser without decoding media.
//
// Public shape mirrors hls.js 1.5.x: static isSupported / Events / ErrorTypes / ErrorDetails; per-instance
// levels, audioTracks, subtitleTracks, audioTrack, subtitleTrack, subtitleDisplay, startLevel, currentLevel,
// manualLevel, autoLevelEnabled, autoLevelCapping, bandwidthEstimate; loadSource / attachMedia / on / destroy.

const EVENTS = {
  MANIFEST_PARSED: 'hlsManifestParsed',
  AUDIO_TRACKS_UPDATED: 'hlsAudioTracksUpdated',
  AUDIO_TRACK_SWITCHED: 'hlsAudioTrackSwitched',
  SUBTITLE_TRACKS_UPDATED: 'hlsSubtitleTracksUpdated',
  SUBTITLE_TRACK_SWITCH: 'hlsSubtitleTrackSwitch',
  LEVEL_SWITCHED: 'hlsLevelSwitched',
  LEVELS_UPDATED: 'hlsLevelsUpdated',
  MAX_AUTO_LEVEL_UPDATED: 'hlsMaxAutoLevelUpdated',
  MEDIA_ATTACHED: 'hlsMediaAttached',
  ERROR: 'hlsError',
};

const attr = (line, name) => {
  const m = new RegExp(`${name}=("[^"]*"|[^,]*)`).exec(line);
  return m ? m[1].replace(/"/g, '') : null;
};

function parseMaster(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const levels = [];
  const audioTracks = [];
  const subtitleTracks = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('#EXT-X-MEDIA:TYPE=AUDIO')) {
      audioTracks.push({ name: attr(l, 'NAME'), lang: attr(l, 'LANGUAGE'), default: /DEFAULT=YES/.test(l) });
    } else if (l.startsWith('#EXT-X-MEDIA:TYPE=SUBTITLES')) {
      subtitleTracks.push({ name: attr(l, 'NAME'), lang: attr(l, 'LANGUAGE'), default: /DEFAULT=YES/.test(l) });
    } else if (l.startsWith('#EXT-X-STREAM-INF')) {
      const [w, h] = (attr(l, 'RESOLUTION') || '0x0').split('x').map(Number);
      levels.push({
        width: w,
        height: h,
        bitrate: Number(attr(l, 'BANDWIDTH')) || 0,
        videoCodec: (attr(l, 'CODECS') || 'avc1.640028,mp4a.40.2').split(',')[0],
      });
    }
  }
  return { levels, audioTracks, subtitleTracks };
}

export class FakeHls {
  static isSupported() {
    return true;
  }
  static get Events() {
    return EVENTS;
  }
  static get ErrorTypes() {
    return { NETWORK_ERROR: 'networkError', MEDIA_ERROR: 'mediaError', OTHER_ERROR: 'otherError' };
  }
  static get ErrorDetails() {
    return { MANIFEST_INCOMPATIBLE_CODECS_ERROR: 'manifestIncompatibleCodecsError', BUFFER_ADD_CODEC_ERROR: 'bufferAddCodecError' };
  }

  constructor(config = {}) {
    this.config = config;
    this.Events = EVENTS;
    this.levels = [];
    this.audioTracks = [];
    this.subtitleTracks = [];
    this._audioTrack = -1;
    this._subtitleTrack = -1;
    this.subtitleDisplay = true;
    this.startLevel = -1;
    this.manualLevel = -1;
    this._currentLevel = -1;
    this._autoLevelCapping = -1;
    this.bandwidthEstimate = 8e6;
    this.listeners = new Map();
    this.media = null;
    this.destroyed = false;
    this.events = []; // diagnostic log for the harness
    window.__FAKE_HLS__ = window.__FAKE_HLS__ || [];
    window.__FAKE_HLS__.push(this);
  }

  get autoLevelCapping() {
    return this._autoLevelCapping;
  }
  set autoLevelCapping(v) {
    // Real hls.js clamps ABR to this index. Emit the same event it would, so a listener cannot tell the fake.
    if (this._autoLevelCapping === v) return;
    this._autoLevelCapping = v;
    this.emit(EVENTS.MAX_AUTO_LEVEL_UPDATED, { autoLevelCapping: v, levels: this.levels, maxAutoLevel: this.maxAutoLevel });
    if (this.manualLevel === -1) this._pickAuto();
  }
  get maxAutoLevel() {
    if (this._autoLevelCapping === -1) return this.levels.length - 1;
    return this._autoLevelCapping;
  }
  get autoLevelEnabled() {
    return this.manualLevel === -1;
  }
  /** hls.js fires SUBTITLE_TRACK_SWITCH when the rendition changes; the player re-binds cues on that event. */
  get subtitleTrack() {
    return this._subtitleTrack ?? -1;
  }
  set subtitleTrack(i) {
    if (this._subtitleTrack === i) return;
    this._subtitleTrack = i;
    this.emit(EVENTS.SUBTITLE_TRACK_SWITCH, { id: i, details: null });
  }
  get audioTrack() {
    return this._audioTrack ?? -1;
  }
  set audioTrack(i) {
    if (this._audioTrack === i) return;
    this._audioTrack = i;
    this.emit(EVENTS.AUDIO_TRACK_SWITCHED, { id: i });
  }
  get currentLevel() {
    return this._currentLevel;
  }
  set currentLevel(i) {
    this.manualLevel = i;
    this._switchTo(i);
  }
  get nextLevel() {
    return this._currentLevel;
  }

  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, []);
    this.listeners.get(event).push(fn);
  }
  off(event, fn) {
    const list = this.listeners.get(event);
    if (list) this.listeners.set(event, list.filter((f) => f !== fn));
  }
  emit(event, data) {
    this.events.push(event);
    for (const fn of this.listeners.get(event) || []) fn(event, data);
  }

  _switchTo(i) {
    if (i < 0 || i >= this.levels.length) return;
    if (this._currentLevel === i) return;
    this._currentLevel = i;
    this.emit(EVENTS.LEVEL_SWITCHED, { level: i });
  }

  _pickAuto() {
    const cap = this.maxAutoLevel;
    const usable = this.levels.map((l, i) => (i <= cap ? i : -1)).filter((i) => i >= 0);
    const best = usable.length ? usable[usable.length - 1] : 0;
    this._switchTo(best);
  }

  /** Parse a fixture master playlist, then emit MANIFEST_PARSED like the real engine. */
  async loadSource(url) {
    const text = await (await fetch(url)).text();
    if (this.destroyed) return;
    const { levels, audioTracks, subtitleTracks } = parseMaster(text);
    this.levels = levels;
    this.audioTracks = audioTracks;
    this.subtitleTracks = subtitleTracks;
    this._audioTrack = audioTracks.findIndex((t) => t.default);
    this._subtitleTrack = -1;
    setTimeout(() => {
      if (this.destroyed) return;
      // Real order: MANIFEST_PARSED, then the track lists as the media attaches.
      this.emit(EVENTS.MANIFEST_PARSED, { levels, audioTracks, subtitleTracks });
      this.emit(EVENTS.AUDIO_TRACKS_UPDATED, { audioTracks });
      this.emit(EVENTS.SUBTITLE_TRACKS_UPDATED, { subtitleTracks });
    }, 0);
  }

  attachMedia(media) {
    this.media = media;
    this.emit(EVENTS.MEDIA_ATTACHED, { media });
  }

  destroy() {
    this.destroyed = true;
    this.listeners.clear();
    this.media = null;
  }
}

/** Drop-in replacement for window.Hls, for globalThis.YORU_HLS.instance. */
export function installFakeHls() {
  globalThis.YORU_HLS = { instance: FakeHls };
  return FakeHls;
}
