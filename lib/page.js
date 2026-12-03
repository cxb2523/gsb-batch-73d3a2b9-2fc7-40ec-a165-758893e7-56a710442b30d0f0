// Renders the web app's page and manifest from the theme and locale. Everything is read once at start.
const fs = require("fs");
const path = require("path");

const TEMPLATE = path.join(__dirname, "..", "public", "index.html");
const DEFAULT_LOADER = '<div class="loader-spinner" aria-hidden="true"></div>';

const escape = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const read = (file) => (file ? fs.readFileSync(file, "utf8") : "");

function renderPage(cfg) {
  const { theme, strings } = cfg;
  // Text that holds an element: {countdown} becomes the live countdown number.
  const special = { upNextIn: (s) => escape(s).replace("{countdown}", '<b id="countdown">8</b>') };
  // What app.js needs at runtime. "</" is escaped so a string can't close the <script> tag.
  const clientConfig = JSON.stringify({ title: cfg.title, dir: cfg.dir, lang: cfg.lang, strings }).replace(/<\//g, "<\\/");

  const values = {
    lang: escape(cfg.lang),
    dir: cfg.dir,
    themeName: escape(path.basename(cfg.themeName)),
    color: escape(theme.color),
    title: escape(cfg.title),
    logo: escape(theme.logo),
    fonts: theme.fonts
      ? `<link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link rel="stylesheet" href="${escape(theme.fonts)}" />`
      : "",
    themeCss: theme.css.length ? '<link rel="stylesheet" href="theme/theme.css" />' : "",
    loader: read(theme.loader) || DEFAULT_LOADER,
    loaderBackground: read(theme.loaderBackground),
    config: clientConfig,
  };

  return fs.readFileSync(TEMPLATE, "utf8").replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, key) => {
    if (key.startsWith("t.")) {
      const k = key.slice(2);
      if (!(k in strings)) return m;
      return special[k] ? special[k](strings[k]) : escape(strings[k]);
    }
    return key in values ? values[key] : m;
  });
}

// All theme.css files of the theme and the themes it extends, base first.
function renderThemeCss(cfg) {
  return cfg.theme.css.map((f) => `/* ${path.basename(path.dirname(f))} */\n${read(f)}`).join("\n");
}

function renderManifest(cfg) {
  return {
    name: cfg.title,
    short_name: cfg.title,
    lang: cfg.lang,
    dir: cfg.dir,
    start_url: "/",
    display: "fullscreen",
    orientation: "landscape",
    background_color: cfg.theme.color,
    theme_color: cfg.theme.color,
    icons: [
      { src: "icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}

module.exports = { renderPage, renderManifest, renderThemeCss };
