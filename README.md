# Telegram VOD

Turn a Telegram channel full of videos into your own Netflix-style library on your home network.
Point it at a channel, pick a theme and a language, and open it on any iPad, TV browser or computer
at home. Episodes stream straight from Telegram and nothing is kept on disk.

![Cinema theme in English: continue watching, seasons](docs/cinema.jpg)

| Kids theme, in Hebrew (right to left) | Pick a season and an episode | Bouncing-ball loader |
|---|---|---|
| ![Kids theme home screen](docs/kids.jpg) | ![Season bubbles and episode grid](docs/kids-seasons.jpg) | ![Loader while an episode starts](docs/kids-loader.jpg) |

- **Browse by season.** Videos named like `S01E05`, `1x05` or `עונה 1 פרק 5` are grouped into seasons
  automatically, with preview frames from each episode. Anything else, such as movies or lectures, goes
  in its own list. You can also turn seasons off or add your own naming pattern.
- **Watch right away.** An episode starts playing about a second after it's tapped, while the rest
  downloads in the background. Skipping ahead jumps the download to that spot.
- **Nothing kept.** Episodes are downloaded to a temp folder and deleted when they end, when the
  player closes, or when another episode starts. Only the episode list and small preview images
  are kept.
- **Picks up where you left off.** Season, episode and position are saved in the browser (no
  database, no accounts). "Continue watching" brings you back to the exact spot.
- **Plays the next episode** after a short countdown, and gets it ready in the background.
- **Themes and languages.** It comes with `cinema` (dark and quiet) and `kids` (big, bright buttons
  and a bouncing-ball loader) themes, in English and Hebrew, right-to-left included. You can add your
  own theme in a folder.
- **Settings per device.** Each device can pick its own theme, language and season grouping behind a
  press-and-hold lock, so kids don't change it by accident. The kids' iPad can be `kids` in Hebrew
  while your laptop is `cinema` in English.

It runs on your own computer, and any device on your home Wi-Fi can open it.

> Only use it with channels and content you have the right to watch.

## Requirements

- **Node.js 18+**
- **A Telegram account** that has joined the channel.
- **ffmpeg** (optional) for episode previews: `brew install ffmpeg` (macOS), `winget install ffmpeg`
  (Windows), or `apt install ffmpeg` (Linux). Without it, the cards show colored episode numbers.
- **macOS** for the background service and the `telegramvod.local` address. On Windows or Linux,
  `npm start` works, and the other devices use the computer's IP address.

## Setup

```bash
git clone https://github.com/dsternlicht/telegram-vod.git
cd telegram-vod
npm install
cp .env.example .env
```

### 1. Telegram API keys

Telegram requires every app that reads channels to have its own keys:

1. Go to https://my.telegram.org and log in with your phone number. The code arrives in your
   Telegram app.
2. Open **API development tools** and create an app. Any name works, and the other fields can be
   anything.
3. Copy `api_id` and `api_hash` into `TG_API_ID` and `TG_API_HASH` in `.env`.

### 2. Choose a channel

Set `TG_CHANNEL_ID` in `.env` to the channel with the videos. Your account has to have joined it.

- **Public channel:** its username, e.g. `@somechannel` or `https://t.me/somechannel`.
- **Any channel:** its numeric id. Open the channel in [Telegram Web](https://web.telegram.org/a/).
  The address ends with `#-100…`, and that number (including the `-100`) is the id.

### 3. Pick a theme and language

```ini
THEME=kids          # cinema (default) or kids, or a folder with your own theme
LOCALE=en           # en or he
APP_TITLE=Kids TV   # the name in the top bar and on the home screen icon
```

See [Themes and languages](#themes-and-languages) for more.

### 4. Log in to Telegram

```bash
npm run login
```

A QR code appears in the terminal. On your phone, open Telegram → **Settings → Devices → Link
Desktop Device** and scan it. If you use two-step verification, the terminal then asks for that
password. Or run `npm run login -- --phone` to log in with a code instead.

The login is saved to `.session`. **Keep it private:** it gives full access to your Telegram
account. It's in `.gitignore`. To revoke it, end the session in Telegram → Settings → Devices.

### 5. Run it

```bash
npm start
```

```
Ready!
  this computer:      http://localhost:8888
  iPad / other PCs:   http://telegramvod.local:8888
```

The first start reads the whole channel, which takes about a minute for around 800 videos. After
that, new posts are picked up on every start or with the ↻ button.

### 6. Keep it running (macOS)

```bash
npm run service:install     # starts now, at every login, and restarts itself if it crashes
npm run service:status
npm run service:logs
npm run service:uninstall   # stop it and remove it
```

The computer has to be awake while you watch.

## On the other devices

- **iPad / iPhone:** open `http://telegramvod.local:8888` in Safari, then Share → **Add to Home
  Screen**. It gets its own icon and opens full screen like an app.
- **Windows / Mac:** open the address in Chrome or Edge, then drag it to the desktop for a
  shortcut. Esc closes the player.

To use a different address, set `LOCAL_NAME` in `.env`: `LOCAL_NAME=kidstv` gives
`http://kidstv.local:8888`. The `.local` address works on macOS; on other systems, use the computer's IP
address, which `npm start` prints.

Progress is saved separately in each browser, so every device keeps its own place.

### Settings on each device

Tap ⚙ in the top bar, then **press and hold** the button until the circle fills (about 1.5 seconds).
A quick tap does nothing, so kids can't change things by accident. You can pick:

- **Look:** any theme in `themes/` or `my-themes/`, plus the one in `.env`.
- **Language:** any file in `locales/`.
- **Group into seasons:** on, or off for one list in posting order.

The choice is saved in that browser only (`localStorage`). Devices that haven't picked anything use the
defaults from `.env`, and "Back to defaults" returns to them. The Telegram keys, channel and other
`.env` settings aren't in this screen, because anyone on your Wi-Fi can open the app.

## Seasons and episodes

Telegram VOD looks for the season and episode in each video's file name, then in its caption:

| File name or caption          | Season | Episode |
|-------------------------------|--------|---------|
| `My.Show.S01E05.mp4`          | 1      | 5       |
| `My Show Season 2 Episode 3`  | 2      | 3       |
| `My Show 1x05.mkv`            | 1      | 5       |
| `My Show ע21 פ1.mp4`          | 21     | 1       |
| `My Show עונה 3 פרק 12.mp4`   | 3      | 12      |

Videos without a number show up under "Movies and more". When some seasons number their episodes
across the whole series (season 2 starts at 84), the app renumbers them from 1 within the season.

- **Your own format:** set `EPISODE_PATTERN` to a regular expression with two groups, season then
  episode. For `Part 2 - Chapter 7` that's `Part\s*(\d+)\D+Chapter\s*(\d+)`.
- **No seasons:** for lectures, a course or a movie collection, set `SEASONS=off` and every video is
  shown in one list, in the order it was posted.

These settings apply on the next start, without re-reading the channel.

## Themes and languages

| Theme    | Looks like                                                                            |
|----------|---------------------------------------------------------------------------------------|
| `cinema` | Dark, flat and quiet, like a streaming service. A simple spinner while a video starts. |
| `kids`   | Bright colors, big buttons, season bubbles that fill up as you watch, a bouncing ball.  |

Languages live in `locales/` (`en.json`, `he.json`). `he` switches the whole layout to right to left.
To add one, copy `locales/en.json` to `locales/<code>.json`, translate the values, and set
`"dir": "rtl"` if it's written right to left. Missing keys fall back to English.

### Make your own theme

A theme is a folder with a `theme.json` and, optionally, a few more files. Put yours in `my-themes/`
(it's in `.gitignore`) and point `THEME` at it:

```ini
THEME=./my-themes/space
```

```
my-themes/space/
  theme.json      name, logo, colors, fonts, text changes (the only required file)
  theme.css       styles, loaded after the built-in ones
  loader.html     the animation shown while a video starts (default: a spinner)
  loader-bg.html  a full-screen layer behind the loader, e.g. floating sparkles
  icons/          home screen icons: icon-192.png, icon-512.png, icon-maskable-512.png,
                  apple-touch-icon.png (180×180), favicon.png
```

```json
{
  "extends": "kids",
  "name": "Space",
  "logo": "🚀",
  "color": "#05051a",
  "fonts": "https://fonts.googleapis.com/css2?family=Fredoka:wght@400;600;700&display=swap",
  "locale": "en",
  "strings": {
    "en": {
      "appTitle": "Space TV",
      "loaderMessages": ["Counting down…", "Lift off! 🚀", "Leaving the atmosphere…"],
      "loaderDone": "We have arrived! ✨"
    }
  }
}
```

- **`extends`** builds on another theme (`kids`, `cinema`, or a folder path). You get all of its
  styles, loader and icons, and only add what's different. Without it you start from the plain
  base styles.
- **`theme.css`** mostly sets the variables at the top of
  [`public/base.css`](public/base.css): `--bg`, `--card`, `--accent`, `--progress`, `--font`,
  `--radius` and so on. You can override any other rule too. Cards and season buttons get a `--hue`
  per season, for coloring them.
- **`strings`** changes any text from `locales/en.json`, per language (or `"*"` for all of them).
  `loaderMessages` rotate every 2.4 seconds while a video starts, and `loaderDone` shows as it begins.
- **The loader:** when the video starts playing, `.player-loading` gets the class `done`, and you
  have about 0.7 seconds for a finishing animation. Short pauses in the middle of a video use
  `.compact`, which by default shows the loader alone, without the title and messages.
- Changes to `theme.css` and the loader files show up when you reload the page. Restart after
  editing `theme.json` or adding a new file.

## Settings (`.env`)

| Setting           | Default        | What it does                                                             |
|-------------------|----------------|--------------------------------------------------------------------------|
| `TG_API_ID`       |                | Telegram API id                                                          |
| `TG_API_HASH`     |                | Telegram API hash                                                        |
| `TG_CHANNEL_ID`   |                | The channel to watch                                                     |
| `THEME`           | `cinema`       | Default look: `cinema`, `kids`, or a path to your own theme folder       |
| `LOCALE`          | theme's / `en` | Default language: `en`, `he`, or any file in `locales/`                  |
| `APP_TITLE`       | `Telegram VOD` | Name in the top bar, browser tab and home screen icon                    |
| `SEASONS`         | `auto`         | Default grouping: `off` shows every video in one list                   |
| `EPISODE_PATTERN` |                | Your own season/episode regular expression (two groups)                  |
| `PORT`            | `8888`         | Web app port                                                             |
| `HOST`            | `0.0.0.0`      | `0.0.0.0` = any device on your Wi-Fi, `127.0.0.1` = this computer only  |
| `LOCAL_NAME`      | `telegramvod`  | macOS: the `<name>.local` address to announce, e.g. `kidstv` (empty = off) |

## How it works

- **Catalog.** The server logs in as you through Telegram's API (with [GramJS](https://gram.js.org)),
  reads the channel's messages, and saves the list of videos to `data/catalog.json`.
- **Playback.** When an episode starts, the server pulls the file from Telegram in 512 KB pieces,
  4 at a time, into a temp file. It streams to the browser with HTTP range support, so playback
  starts as soon as the first pieces arrive. Seeking to a part that isn't downloaded yet moves the
  download there.
- **Cleanup.** The server decides what stays on disk. Each browser page has a session and sends every
  `prepare` (the episode being watched plus the one prefetched next) and `release` (finished, closed,
  hidden) with a sequence number, so a notification that arrives late can't undo a newer decision. Only
  files no page still wants are deleted — at an episode's end, on close, after 30 minutes without
  playback, and when the server starts or stops. At most a couple of episodes are on disk at once
  (the current one and the next). Downloads are shared per episode, so concurrent requests for the
  same one never write two temp files, and a failed or cancelled download removes its partial file.
- **Previews.** ffmpeg grabs a frame from the middle of each episode through a local endpoint that
  fetches only the bytes it needs, a few MB rather than the whole file. The frames are cached as
  small JPEGs in `data/thumbs`.
- **Look and text.** The server builds the page from the theme and the language when it's requested,
  so the right text and direction are there from the first paint. A device's own choice lives in
  `localStorage`. A few lines at the top of the page copy it into a cookie, which is the only way the
  server can see it, and reload once if the two ever differ.
- **Progress.** Saved in the browser's `localStorage`. There's no database and no accounts.

## Tests

`npm test` runs the temp-download retention tests. They use a fake Telegram client and a temporary
cache folder, so no account, login or real channel is needed. They cover the retain set (current
episode + prefetched next), late/out-of-order release notifications, concurrent prepares for one
episode, cleanup after a failed or cancelled download, idle sweeping, and the `prepare`, `release`
and `video` HTTP routes.

## License

MIT
