// Look and language: picks the theme (themes/<name>/, my-themes/<name>/ or a folder path) and the locale
// (locales/<code>.json), and merges their text into one set of strings for the web app.
//
// .env sets the defaults. Each device can pick its own theme, language and season grouping in the
// settings screen; the choice arrives as `choice` and only values from the lists below are accepted.
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const THEMES_DIR = path.join(ROOT, "themes");
const MY_THEMES_DIR = path.join(ROOT, "my-themes");
const LOCALES_DIR = path.join(ROOT, "locales");

function readJSON(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw new Error(`Couldn't read ${path.relative(ROOT, file)}: ${e.message}`);
  }
}

const hasThemeJson = (dir) => fs.existsSync(path.join(dir, "theme.json"));
const subdirs = (dir) => {
  try {
    return fs.readdirSync(dir).map((d) => path.join(dir, d)).filter(hasThemeJson);
  } catch {
    return [];
  }
};

// "kids" → themes/kids. Anything that looks like a path ("./my-themes/x", "/abs/x") is used as is.
function themeDir(name) {
  const isPath = name.includes("/") || name.includes("\\") || name.startsWith(".");
  const dir = isPath ? path.resolve(ROOT, name) : path.join(THEMES_DIR, name);
  if (!hasThemeJson(dir)) {
    const known = subdirs(THEMES_DIR).map((d) => path.basename(d));
    throw new Error(`Theme "${name}" not found (no theme.json in ${dir}). Built-in themes: ${known.join(", ")}`);
  }
  return dir;
}

// The id a theme is chosen by: "kids" for built-in themes, the path from the project folder otherwise
// ("my-themes/pokemon").
const themeId = (dir) => (path.dirname(dir) === THEMES_DIR ? path.basename(dir) : path.relative(ROOT, dir) || dir);

// A theme can build on another with "extends": "kids". Returns the chain, base theme first.
function themeChain(name, seen = []) {
  const dir = themeDir(name);
  if (seen.includes(dir)) throw new Error(`Theme "${name}" extends itself`);
  const json = readJSON(path.join(dir, "theme.json"));
  const parent = json.extends ? themeChain(json.extends, [...seen, dir]) : [];
  return [...parent, { dir, json }];
}

function listLocales() {
  return fs
    .readdirSync(LOCALES_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      const code = f.replace(/\.json$/, "");
      const json = readJSON(path.join(LOCALES_DIR, f));
      return { code, name: json.languageName || code, dir: json.dir === "rtl" ? "rtl" : "ltr" };
    });
}

// Builds the full look for one theme + language + grouping.
function buildConfig(env, { theme: themeName, locale: chosenLocale, seasons }) {
  const chain = themeChain(themeName);
  const dir = chain[chain.length - 1].dir;
  // Later themes in the chain win; their strings merge per language.
  const theme = {};
  const themeStrings = {};
  for (const { json } of chain) {
    Object.assign(theme, json);
    for (const [lang, values] of Object.entries(json.strings || {})) themeStrings[lang] = { ...themeStrings[lang], ...values };
  }

  const locale = (chosenLocale || env.LOCALE || theme.locale || "en").trim();
  const base = readJSON(path.join(LOCALES_DIR, "en.json"));
  const chosen = readJSON(path.join(LOCALES_DIR, `${locale}.json`));
  if (!chosen) {
    const all = listLocales().map((l) => l.code);
    throw new Error(`Locale "${locale}" not found. Available: ${all.join(", ")} (add locales/${locale}.json for a new one)`);
  }
  // Missing keys fall back to English; a theme can add or replace text per language.
  const strings = { ...base, ...chosen, ...themeStrings["*"], ...themeStrings[locale] };
  const title = (env.APP_TITLE || "").trim() || strings.appTitle;

  // The nearest theme in the chain that has the file.
  const lastWith = (f) => {
    const hit = [...chain].reverse().find((t) => fs.existsSync(path.join(t.dir, f)));
    return hit ? path.join(hit.dir, f) : null;
  };
  return {
    themeName: themeId(dir),
    themeDirs: chain.map((t) => t.dir).reverse(), // own folder first, then the ones it extends
    themeDir: dir,
    theme: {
      name: theme.name || themeName,
      logo: theme.logo ?? "▶",
      fonts: theme.fonts || null, // Google Fonts stylesheet URL
      color: theme.color || "#0b0b0f", // browser / home screen color
      // Every theme.css in the chain, base first, so a theme only has to restyle what it changes.
      css: chain.map((t) => path.join(t.dir, "theme.css")).filter((f) => fs.existsSync(f)),
      loader: lastWith("loader.html"), // the animation above the title while a video starts
      loaderBackground: lastWith("loader-bg.html"), // full-screen layer behind it
      icons: lastWith("icons"),
    },
    locale,
    lang: strings.lang || locale,
    dir: strings.dir === "rtl" ? "rtl" : "ltr",
    title,
    strings,
    // true: group videos into seasons when their names say so. false: one flat list.
    seasons,
    episodePattern: (env.EPISODE_PATTERN || "").trim() || null,
  };
}

// Reads .env once and hands out the look for each device's choice.
function createLooks(env = process.env) {
  const defaultThemeDir = themeDir((env.THEME || "cinema").trim());
  // Every theme a device may pick: built-in, my-themes/, and the .env one wherever it lives.
  const themeDirs = [...new Set([...subdirs(THEMES_DIR), ...subdirs(MY_THEMES_DIR), defaultThemeDir])];
  const themes = themeDirs.flatMap((dir) => {
    try {
      // Name, logo and color as the theme shows them, including what it inherits.
      const json = Object.assign({}, ...themeChain(themeId(dir)).map((t) => t.json));
      return [{ id: themeId(dir), name: json.name || path.basename(dir), logo: json.logo ?? "▶", color: json.color || "#0b0b0f" }];
    } catch (e) {
      console.error(`Skipping theme ${path.relative(ROOT, dir)}: ${e.message}`);
      return [];
    }
  });
  const locales = listLocales();
  const defaults = {
    theme: themeId(defaultThemeDir),
    locale: (env.LOCALE || "").trim() || null, // null = the theme's own language
    seasons: (env.SEASONS || "auto").trim().toLowerCase() !== "off",
  };

  // Only accept values from the lists, so a cookie can't point the server at other folders.
  const clean = (choice = {}) => ({
    theme: themes.some((t) => t.id === choice.theme) ? choice.theme : defaults.theme,
    locale: locales.some((l) => l.code === choice.locale) ? choice.locale : defaults.locale,
    seasons: typeof choice.seasons === "boolean" ? choice.seasons : defaults.seasons,
  });

  const cache = new Map();
  function get(choice) {
    const c = clean(choice);
    const key = `${c.theme}|${c.locale}|${c.seasons}`;
    if (!cache.has(key)) {
      try {
        cache.set(key, buildConfig(env, c));
      } catch (e) {
        // A broken theme someone picked shouldn't take the app down: fall back to the defaults.
        if (choice === undefined) throw e;
        console.error(`Can't use theme "${c.theme}" / language "${c.locale}": ${e.message}`);
        cache.set(key, get());
      }
    }
    return cache.get(key);
  }

  get(); // fail at startup if the .env choice is broken
  return { get, defaults, themes, locales };
}

// The defaults from .env (kept for scripts and tests).
const loadConfig = (env = process.env) => createLooks(env).get();

module.exports = { createLooks, loadConfig };
