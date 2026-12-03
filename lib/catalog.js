// Builds the episode catalog by scanning the channel. Only metadata is cached (data/catalog.json),
// never the videos themselves.
const fs = require("fs");
const path = require("path");
const { Api } = require("telegram");

const CACHE_FILE = path.join(__dirname, "..", "data", "catalog.json");
const VIDEO_EXT = /\.(mp4|m4v|mkv|webm|mov|avi)$/i;

// Season and episode numbers in file names or captions. Each pattern captures (season, episode).
const PATTERNS = [
  // Hebrew: ע (עונה = season) and פ (פרק = episode), e.g. "My Show ע21 פ1.mp4", "עונה 3 פרק 12"
  /ע(?:ונה)?\s*\.?\s*(\d{1,3})\D{0,6}?פ(?:רק)?\s*\.?\s*(\d{1,4})/,
  // "S01E05", "s1 e5", "Season 1 Episode 5"
  /s(?:eason)?\s*(\d{1,3})\s*[\s._-]*e(?:p(?:isode)?)?\s*(\d{1,4})/i,
  // "1x05"
  /\b(\d{1,2})x(\d{1,3})\b/i,
];

// `custom` is the RegExp from EPISODE_PATTERN, tried first.
function parseSeasonEpisode(text, custom) {
  if (!text) return null;
  for (const re of custom ? [custom, ...PATTERNS] : PATTERNS) {
    const m = text.match(re);
    if (m) return { season: Number(m[1]), episode: Number(m[2]) };
  }
  return null;
}

function fileNameOf(doc) {
  const attr = (doc.attributes || []).find((a) => a instanceof Api.DocumentAttributeFilename);
  return attr ? attr.fileName : "";
}

function durationOf(doc) {
  const attr = (doc.attributes || []).find((a) => a instanceof Api.DocumentAttributeVideo);
  return attr ? Math.round(attr.duration) : 0;
}

function toEntry(msg) {
  const doc = msg.media && msg.media.document;
  if (!(doc instanceof Api.Document)) return null;
  const name = fileNameOf(doc);
  const mime = doc.mimeType || "";
  if (!mime.startsWith("video/") && !VIDEO_EXT.test(name)) return null;
  return {
    id: msg.id,
    name: name || msg.message || `video ${msg.id}`,
    caption: msg.message || "",
    mime: mime || "video/mp4",
    size: Number(doc.size),
    duration: durationOf(doc),
    date: msg.date,
  };
}

function loadCache() {
  try {
    return JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
  } catch {
    return null;
  }
}

function saveCache(cat) {
  fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
  fs.writeFileSync(CACHE_FILE, JSON.stringify(cat));
}

// Groups raw entries into seasons. When the same season/episode was posted twice, the first post wins
// and the others are kept as alternates. With `seasons: false` everything is one list in posting order.
function organize(raw, { seasons: useSeasons = true, pattern = null } = {}) {
  let custom = null;
  if (pattern) {
    try {
      custom = new RegExp(pattern, "i");
    } catch (e) {
      console.error(`EPISODE_PATTERN is not a valid regular expression: ${e.message}`);
    }
  }
  const seasons = new Map();
  const extras = [];
  for (const entry of [...raw].sort((a, b) => a.id - b.id)) {
    const se = useSeasons ? parseSeasonEpisode(entry.name, custom) || parseSeasonEpisode(entry.caption, custom) : null;
    const e = { ...entry, season: se ? se.season : null, episode: se ? se.episode : null };
    if (e.season == null) {
      extras.push(e);
      continue;
    }
    if (!seasons.has(e.season)) seasons.set(e.season, new Map());
    const eps = seasons.get(e.season);
    if (eps.has(e.episode)) eps.get(e.episode).alternates.push(e.id);
    else eps.set(e.episode, { ...e, alternates: [] });
  }
  const list = [...seasons.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([season, eps]) => ({ season, episodes: [...eps.values()].sort((a, b) => a.episode - b.episode) }));

  // Older seasons count episodes across the whole series (season 2 = 84, 85…). Show them from 1 within
  // the season, continuing from the previous season's last episode when the numbers line up.
  let prevLast = 0;
  for (const s of list) {
    const first = s.episodes[0].episode;
    const last = s.episodes[s.episodes.length - 1].episode;
    const offset = first <= 1 ? 0 : prevLast && prevLast < first && first - prevLast <= 60 ? prevLast : first - 1;
    for (const ep of s.episodes) ep.number = ep.episode - offset;
    prevLast = last;
  }
  return { seasons: list, extras };
}

async function scan(client, channel, previous) {
  const known = new Map((previous ? previous.raw : []).map((e) => [e.id, e]));
  const minId = previous ? previous.maxId : 0;
  let maxId = minId;
  let count = 0;
  for await (const msg of client.iterMessages(channel, { minId, reverse: true })) {
    maxId = Math.max(maxId, msg.id);
    const e = toEntry(msg);
    if (e) known.set(e.id, e);
    if (++count % 500 === 0) console.log(`  scanned ${count} new messages…`);
  }
  return { maxId, raw: [...known.values()], updatedAt: Date.now() };
}

module.exports = { scan, loadCache, saveCache, organize, parseSeasonEpisode };
