require("dotenv").config();
const os = require("os");
const path = require("path");
const express = require("express");
const { createClient, loadSession } = require("./lib/telegram");
const { scan, loadCache, saveCache, organize } = require("./lib/catalog");
const { createLooks } = require("./lib/config");
const { renderPage, renderManifest, renderThemeCss } = require("./lib/page");
const { DownloadManager } = require("./lib/downloads");
const { ThumbService } = require("./lib/thumbs");
const { announce } = require("./lib/mdns");

// The Telegram channel to read: its @username, t.me link, or numeric id (see README).
const CHANNEL_ID = (process.env.TG_CHANNEL_ID || "").trim();
const PORT = Number(process.env.PORT || 8888);
const HOST = process.env.HOST || "0.0.0.0";
// Friendly address on the home Wi-Fi: http://telegramvod.local:PORT (set LOCAL_NAME= empty to turn off)
const LOCAL_NAME = process.env.LOCAL_NAME ?? "telegramvod";

// Theme, language and how videos are grouped (see README → Themes and languages). .env sets the defaults;
// each device can pick its own in the settings screen.
let looks;
try {
  looks = createLooks();
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
const config = looks.get(); // the defaults

// The device's choice from the settings screen. It lives in the browser's localStorage, and the page copies
// it into this cookie so the server can build the page in the right look before anything is shown.
const SETTINGS_COOKIE = "tvod";
function choiceOf(req) {
  const m = (req.headers.cookie || "").match(new RegExp(`(?:^|;\\s*)${SETTINGS_COOKIE}=([^;]*)`));
  if (!m) return undefined;
  try {
    const v = JSON.parse(decodeURIComponent(m[1]));
    return v && typeof v === "object" ? v : undefined;
  } catch {
    return undefined;
  }
}
const lookFor = (req) => looks.get(choiceOf(req));

let client;
let channel;
let catalog = loadCache();
let views = null; // the catalog as the web app shows it: { true: grouped into seasons, false: one list }
let byId = new Map();
let scanning = null;
let downloads;
let thumbs;

function indexCatalog() {
  byId = new Map((catalog ? catalog.raw : []).map((e) => [e.id, e]));
  views = catalog
    ? {
        true: organize(catalog.raw, { seasons: true, pattern: config.episodePattern }),
        false: organize(catalog.raw, { seasons: false }),
      }
    : null;
}

async function refreshCatalog() {
  if (scanning) return scanning;
  scanning = (async () => {
    console.log(catalog ? "Checking the channel for new episodes…" : "Scanning the channel for episodes (first run)…");
    catalog = await scan(client, channel, catalog);
    saveCache(catalog);
    indexCatalog();
    const view = views.true;
    const eps = view.seasons.reduce((n, s) => n + s.episodes.length, 0);
    console.log(`Catalog: ${view.seasons.length} seasons, ${eps} episodes, ${view.extras.length} other videos`);
  })().finally(() => (scanning = null));
  return scanning;
}

async function resolveChannel() {
  // Accept "@name", "name", "https://t.me/name" or a numeric id like -1001234567890.
  let id = CHANNEL_ID.replace(/^https?:\/\/t\.me\//, "").replace(/^@/, "");
  if (/^-?\d+$/.test(id)) {
    // Numeric ids only resolve once the channel is in the session's cache, which the dialog list fills.
    await client.getDialogs({ limit: 500 });
  }
  return client.getEntity(id);
}

const app = express();
app.use(express.json());
// The page and manifest come from the theme and locale; the theme's own files are served under /theme.
// Both are built on every request (they're small), so edits to a theme show up on reload.
// Everything here depends on the device's look, so caches must not mix devices up.
const fresh = (res) => res.set({ "Cache-Control": "no-cache", Vary: "Cookie" });
const sendPage = (req, res) => fresh(res).type("html").send(renderPage(lookFor(req)));
app.get(["/", "/index.html"], sendPage);
app.get("/manifest.webmanifest", (req, res) =>
  fresh(res).type("application/manifest+json").send(renderManifest(lookFor(req)))
);
app.get("/theme/theme.css", (req, res) => fresh(res).type("css").send(renderThemeCss(lookFor(req))));
// Other theme files (images, fonts) and icons: the theme's own folder first, then the ones it extends,
// then the defaults in public/.
const statics = new Map();
const serveFrom = (dir) => {
  if (!statics.has(dir)) statics.set(dir, express.static(dir, { index: false }));
  return statics.get(dir);
};
const serveChain = (dirsOf) => (req, res, next) => {
  const dirs = dirsOf(lookFor(req));
  res.set("Vary", "Cookie");
  let i = 0;
  const step = () => (i < dirs.length ? serveFrom(dirs[i++])(req, res, step) : next());
  step();
};
app.use("/theme", serveChain((look) => look.themeDirs));
app.use("/icons", serveChain((look) => (look.theme.icons ? [look.theme.icons] : [])));

// What the settings screen can offer.
app.get("/api/settings", (req, res) => {
  const look = lookFor(req);
  res.json({
    themes: looks.themes,
    locales: looks.locales,
    defaults: { ...looks.defaults, locale: looks.defaults.locale || config.locale },
    current: { theme: look.themeName, locale: look.locale, seasons: look.seasons },
  });
});
app.use(express.static(path.join(__dirname, "public"), { index: false }));

app.get("/api/catalog", async (req, res) => {
  if (!catalog) await refreshCatalog().catch(() => {});
  if (!catalog) return res.status(503).json({ error: "Catalog not ready" });
  const view = views[lookFor(req).seasons];
  res.json({ channel: channel?.title, updatedAt: catalog.updatedAt, seasons: view.seasons, extras: view.extras });
});

app.post("/api/catalog/refresh", async (req, res) => {
  try {
    await refreshCatalog();
    res.json({ ok: true, updatedAt: catalog.updatedAt });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Start downloading an episode. `keep` lists other episode ids to keep (the prefetched next episode);
// anything else on disk is deleted.
app.post("/api/episodes/:id/prepare", async (req, res) => {
  const entry = byId.get(Number(req.params.id));
  if (!entry) return res.status(404).json({ error: "Unknown episode" });
  const keep = (req.body?.keep || []).map(Number).filter((id) => byId.has(id));
  try {
    const d = await downloads.prepare(entry, keep);
    res.json(d.status());
  } catch (e) {
    console.error(e);
    res.status(502).json({ error: e.message });
  }
});

// Episode preview image (generated on first request, then cached).
app.get("/api/episodes/:id/thumb", async (req, res) => {
  const entry = byId.get(Number(req.params.id));
  const file = entry && (await thumbs.get(entry));
  if (!file) return res.status(404).end();
  res.set("Cache-Control", "public, max-age=31536000, immutable").sendFile(file);
});

// Byte ranges straight from Telegram, used only by ffmpeg on this machine to grab a preview frame.
app.get("/api/episodes/:id/raw", (req, res) => {
  const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
  const entry = byId.get(Number(req.params.id));
  if (!local || !entry) return res.status(404).end();
  thumbs.serveRange(entry, req, res);
});

app.get("/api/episodes/:id/status", (req, res) => {
  const d = downloads.get(Number(req.params.id));
  if (!d) return res.status(404).json({ error: "Not downloading" });
  res.json(d.status());
});

// Delete episode files. Called when an episode ends or the player closes (via sendBeacon, hence POST).
app.post("/api/episodes/release", async (req, res) => {
  const ids = req.body?.ids;
  if (Array.isArray(ids)) for (const id of ids) await downloads.release(Number(id));
  else await downloads.releaseAll();
  res.json({ ok: true });
});

// Streams an episode with HTTP range support, waiting for chunks that are still downloading.
app.get("/api/episodes/:id/video", async (req, res) => {
  const id = Number(req.params.id);
  const entry = byId.get(id);
  if (!entry) return res.status(404).end();
  let d = downloads.get(id);
  if (!d) {
    try {
      d = await downloads.prepare(entry, [...downloads.active.keys()]);
    } catch (e) {
      return res.status(502).end();
    }
  }
  d.lastAccess = Date.now();

  const size = d.size;
  let start = 0;
  let end = size - 1;
  const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
  if (range) {
    if (range[1] === "" && range[2] !== "") {
      start = Math.max(0, size - Number(range[2]));
    } else {
      start = Number(range[1] || 0);
      if (range[2] !== "") end = Math.min(Number(range[2]), size - 1);
    }
    if (start >= size || start > end) {
      return res.status(416).set("Content-Range", `bytes */${size}`).end();
    }
    res.status(206).set("Content-Range", `bytes ${start}-${end}/${size}`);
  }
  res.set({
    "Accept-Ranges": "bytes",
    "Content-Length": String(end - start + 1),
    "Content-Type": entry.mime.startsWith("video/") ? entry.mime : "video/mp4",
    "Cache-Control": "no-store",
  });

  let closed = false;
  req.on("close", () => (closed = true));
  const STEP = 256 * 1024;
  try {
    for (let pos = start; pos <= end && !closed; pos += STEP) {
      const last = Math.min(pos + STEP - 1, end);
      await d.waitFor(pos, last);
      if (closed) break;
      d.lastAccess = Date.now();
      const buf = await d.read(pos, last - pos + 1);
      if (!res.write(buf)) await new Promise((r) => res.once("drain", r));
    }
    res.end();
  } catch {
    res.destroy();
  }
});

function lanAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === "IPv4" && !i.internal)
    .map((i) => i.address);
}

// The Mac's Bonjour name (e.g. My-MacBook.local): unlike the IP, it doesn't change.
function localName() {
  try {
    if (process.platform === "darwin") {
      return require("child_process")
        .execSync("/usr/sbin/scutil --get LocalHostName", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
        .trim() + ".local";
    }
  } catch {}
  const h = os.hostname();
  return h && !h.includes(".") ? `${h}.local` : h;
}

// Fails fast (before touching Telegram) if the port is taken, usually by the background service.
function ensurePortFree() {
  return new Promise((resolve) => {
    const probe = require("net").createServer();
    probe.once("error", (e) => {
      if (e.code !== "EADDRINUSE") return resolve();
      console.log(`Port ${PORT} is already in use: the app is probably already running in the background.`);
      const friendly = LOCAL_NAME ? `${LOCAL_NAME.replace(/\.local$/, "")}.local` : localName();
      console.log(`  Open:   http://localhost:${PORT}   or   http://${friendly}:${PORT}`);
      console.log("  Check:  npm run service:status");
      console.log("  To run it here instead: npm run service:uninstall, then npm start");
      process.exit(0);
    });
    probe.once("listening", () => probe.close(resolve));
    probe.listen(PORT, HOST);
  });
}

(async () => {
  await ensurePortFree();
  if (!CHANNEL_ID) {
    console.error("Set TG_CHANNEL_ID in .env to the channel you want to watch (see README → Choose a channel).");
    process.exit(1);
  }
  if (!loadSession()) {
    console.error("Not logged in to Telegram yet. Run `npm run login` first.");
    process.exit(1);
  }
  client = createClient();
  await client.connect();
  if (!(await client.checkAuthorization())) {
    console.error("The saved Telegram session is no longer valid. Run `npm run login` again.");
    process.exit(1);
  }
  try {
    channel = await resolveChannel();
  } catch (e) {
    console.error(`Couldn't open the channel "${CHANNEL_ID}": ${e.message}`);
    console.error("Make sure the account you logged in with has joined it (see README → Choose a channel).");
    process.exit(1);
  }
  console.log(`Channel: ${channel.title}`);
  console.log(`Theme: ${config.theme.name} · language: ${config.locale}${config.seasons ? "" : " · seasons off"}`);
  indexCatalog();
  downloads = new DownloadManager(client, channel);
  await downloads.init();
  thumbs = new ThumbService(client, channel, PORT);

  const lan = HOST !== "127.0.0.1" && HOST !== "localhost";
  const mdns = lan ? announce(LOCAL_NAME, PORT, config.title) : { stop() {} };
  app.listen(PORT, HOST, () => {
    console.log(`\nReady!`);
    console.log(`  this computer:      http://localhost:${PORT}`);
    if (lan) {
      if (mdns.host) console.log(`  iPad / other PCs:   http://${mdns.host}:${PORT}`);
      const name = localName();
      if (name) console.log(`  (or:               http://${name}:${PORT})`);
      for (const ip of lanAddresses()) console.log(`  (or by IP:          http://${ip}:${PORT})`);
    }
    console.log("");
  });
  // New episodes get picked up in the background on every start.
  refreshCatalog().catch((e) => console.error("Catalog scan failed:", e.message));

  const shutdown = async () => {
    console.log("\nCleaning up downloaded episodes…");
    mdns.stop();
    await downloads.releaseAll().catch(() => {});
    await client.disconnect().catch(() => {});
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
