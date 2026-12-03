// Episode browser + player. All viewing progress lives in localStorage.
// Text comes from window.APP_CONFIG, which the server builds from the locale and theme.
(() => {
  const $ = (id) => document.getElementById(id);
  const CONFIG = window.APP_CONFIG || { strings: {} };
  const STRINGS = CONFIG.strings;
  // t("season", { season: 3 }) → "Season 3". With n = 1, "<key>One" is used when the locale has it.
  const t = (key, vars = {}) => {
    const text = vars.n === 1 && STRINGS[`${key}One`] != null ? STRINGS[`${key}One`] : STRINGS[key] ?? key;
    return String(text).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
  };
  const rtl = CONFIG.dir === "rtl";
  const STORE = "tvod.v1";
  const LEGACY_STORE = "pokemonTV.v1"; // saved by earlier versions (PokeTV)

  // ---------- persisted state ----------
  // progress: { [key]: { t: seconds, d: duration, w: watched, u: updatedAt } }
  // key is "s21e5" for numbered episodes, "m1234" for other videos.
  const saved = load();
  function load() {
    try {
      const raw = localStorage.getItem(STORE) ?? localStorage.getItem(LEGACY_STORE);
      return { progress: {}, season: null, ...JSON.parse(raw || "{}") };
    } catch {
      return { progress: {}, season: null };
    }
  }
  function persist() {
    try {
      localStorage.setItem(STORE, JSON.stringify(saved));
    } catch {}
  }

  // ---------- catalog ----------
  let seasons = [];
  let extras = [];
  let order = []; // every playable item in watch order
  const keyOf = (ep) => (ep.season != null ? `s${ep.season}e${ep.episode}` : `m${ep.id}`);
  const prog = (ep) => saved.progress[keyOf(ep)];
  // Each season gets its own color. Themes turn the hue into a background (see --hue in base.css).
  const seasonHue = (s) => (s * 47 + 200) % 360;
  const hueOf = (ep) => (ep.season != null ? seasonHue(ep.season) : 320);
  const titleOf = (ep) =>
    ep.season != null ? t("seasonEpisode", { season: ep.season, episode: epNum(ep) }) : cleanName(ep.name);
  const minutes = (sec) => t("minutes", { n: Math.max(1, Math.round(sec / 60)) });
  const epNum = (ep) => ep.number ?? ep.episode;
  const cleanName = (n) => n.replace(/\.(mp4|mkv|m4v|webm|mov|avi)$/i, "").replace(/[_.]+/g, " ");

  async function loadCatalog() {
    $("loadingScreen").hidden = false;
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await fetch("/api/catalog");
        if (!r.ok) throw new Error(r.status);
        const data = await r.json();
        seasons = data.seasons;
        extras = data.extras;
        order = [...seasons.flatMap((s) => s.episodes), ...extras];
        break;
      } catch {
        $("loadingText").textContent = t("loadingSlow");
        await new Promise((r) => setTimeout(r, Math.min(2000 * (attempt + 1), 8000)));
      }
    }
    $("loadingScreen").hidden = true;
    render();
  }

  // ---------- home screen ----------
  function lastWatched() {
    let best = null;
    for (const ep of order) {
      const p = prog(ep);
      if (p && (!best || p.u > best.p.u)) best = { ep, p };
    }
    return best;
  }
  function nextOf(ep) {
    const i = order.findIndex((e) => e.id === ep.id);
    return i >= 0 && i < order.length - 1 ? order[i + 1] : null;
  }

  function render() {
    renderHero();
    renderContinue();
    renderSeasons();
    renderEpisodes();
    renderExtras();
  }

  function renderHero() {
    if (!order.length) return;
    const last = lastWatched();
    let ep, label, eyebrow;
    if (!last) {
      ep = order[0];
      eyebrow = t("heroStartEyebrow");
      label = t("heroStartLabel");
    } else if (last.p.w) {
      ep = nextOf(last.ep) || last.ep;
      eyebrow = t("heroNextEyebrow");
      label = t("heroNextLabel");
    } else {
      ep = last.ep;
      eyebrow = t("heroResumeEyebrow");
      label = t("heroResumeLabel");
    }
    const p = prog(ep);
    $("hero").hidden = false;
    $("heroArt").style.setProperty("--hue", hueOf(ep));
    $("heroNumber").textContent = ep.season != null ? epNum(ep) : "🎬";
    setThumb($("heroArt"), ep);
    $("heroEyebrow").textContent = eyebrow;
    $("heroTitle").textContent = titleOf(ep);
    const pct = p && !p.w && p.d ? Math.min(100, (p.t / p.d) * 100) : 0;
    $("heroProgressWrap").hidden = !pct;
    $("heroProgress").style.width = `${pct}%`;
    $("heroMeta").textContent = pct
      ? t("minutesLeft", { n: Math.max(1, Math.ceil((p.d - p.t) / 60)) })
      : ep.duration
        ? minutes(ep.duration)
        : "";
    $("heroPlayLabel").textContent = label;
    $("heroPlay").onclick = () => play(ep);
  }

  function renderContinue() {
    const items = order
      .filter((ep) => {
        const p = prog(ep);
        return p && !p.w && p.t > 5;
      })
      .sort((a, b) => prog(b).u - prog(a).u)
      .slice(0, 12);
    $("continueRow").hidden = items.length < 2; // the hero already shows a single one
    $("continueList").replaceChildren(...items.map(episodeCard));
  }

  function seasonStats(s) {
    const watched = s.episodes.filter((ep) => prog(ep)?.w).length;
    return { watched, total: s.episodes.length };
  }

  function currentSeason() {
    const last = lastWatched();
    const wanted = saved.season ?? last?.ep.season ?? seasons[0]?.season;
    return seasons.find((s) => s.season === wanted) || seasons[0];
  }

  function renderSeasons() {
    $("seasonsRow").hidden = !seasons.length;
    const active = currentSeason();
    $("seasonList").replaceChildren(
      ...seasons.map((s) => {
        const { watched, total } = seasonStats(s);
        const b = document.createElement("button");
        b.className = "season-chip" + (s === active ? " active" : "");
        b.style.setProperty("--hue", seasonHue(s.season));
        b.style.setProperty("--done", `${Math.round((watched / total) * 360)}deg`); // for a ring
        b.style.setProperty("--done-pct", `${Math.round((watched / total) * 100)}%`); // for a bar
        b.setAttribute("aria-label", t("season", { season: s.season }));
        b.innerHTML = `<span class="season-num">${s.season}</span><small>${
          watched === total ? t("allWatched") : t("episodeCount", { n: total })
        }</small><span class="ring"></span>`;
        b.onclick = () => {
          saved.season = s.season;
          persist();
          renderSeasons();
          renderEpisodes();
          $("episodesRow").scrollIntoView({ behavior: "smooth", block: "start" });
        };
        return b;
      })
    );
    // Keep the selected season visible when the row scrolls sideways (phones), without moving the page.
    requestAnimationFrame(() => {
      const list = $("seasonList");
      const chip = list.querySelector(".active");
      if (!chip || list.scrollWidth <= list.clientWidth) return;
      const a = chip.getBoundingClientRect();
      const b = list.getBoundingClientRect();
      list.scrollBy({ left: a.left + a.width / 2 - (b.left + b.width / 2) });
    });
  }

  function renderEpisodes() {
    const s = currentSeason();
    $("episodesRow").hidden = !s;
    if (!s) return;
    const { watched, total } = seasonStats(s);
    $("episodesTitle").textContent = t("seasonProgress", { season: s.season, watched, total });
    $("episodeGrid").replaceChildren(...s.episodes.map(episodeCard));
  }

  function renderExtras() {
    $("extrasRow").hidden = !extras.length;
    // Without seasons, "other videos" is everything.
    $("extrasTitle").textContent = seasons.length ? t("extrasRow") : t("allVideosRow");
    $("extrasGrid").replaceChildren(...extras.map(episodeCard));
  }

  function episodeCard(ep) {
    const p = prog(ep);
    const pct = p && !p.w && p.d ? Math.min(100, (p.t / p.d) * 100) : 0;
    // A div acting as a button, so it can hold its own ✕ button.
    const b = document.createElement("div");
    b.className = "ep-card" + (p?.w ? " watched" : "");
    b.setAttribute("role", "button");
    b.tabIndex = 0;
    b.setAttribute("aria-label", titleOf(ep));
    const big = ep.season != null ? epNum(ep) : "🎬";
    const sub = ep.season != null ? t("season", { season: ep.season }) : ep.duration ? minutes(ep.duration) : "";
    const name = ep.season != null ? t("episode", { episode: epNum(ep) }) : cleanName(ep.name);
    b.innerHTML = `
      <div class="ep-art" style="--hue:${hueOf(ep)}">
        ${p?.w ? '<span class="badge"></span>' : ""}
        <span class="num">${big}</span>
        <span class="play-hover">▶</span>
      </div>
      ${p ? '<button class="ep-remove">✕</button>' : ""}
      <div class="ep-body">
        <div class="ep-title"></div>
        <div class="ep-sub">${sub}</div>
        ${pct ? `<div class="ep-progress"><div style="width:${pct}%"></div></div>` : ""}
      </div>`;
    b.querySelector(".ep-title").textContent = name;
    const badge = b.querySelector(".badge");
    if (badge) badge.textContent = t("watchedBadge");
    const remove = b.querySelector(".ep-remove");
    if (remove) {
      remove.title = t("removeProgress");
      remove.setAttribute("aria-label", t("removeProgress"));
    }
    setThumb(b.querySelector(".ep-art"), ep);
    b.onclick = () => play(ep);
    b.onkeydown = (e) => {
      if (e.target === b && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        play(ep);
      }
    };
    const x = b.querySelector(".ep-remove");
    if (x)
      x.onclick = (e) => {
        e.stopPropagation();
        forget(ep);
      };
    return b;
  }

  // Removes an episode's saved position and ✓, with a few seconds to undo.
  let toastTimer = null;
  function forget(ep) {
    const key = keyOf(ep);
    const before = saved.progress[key];
    if (!before) return;
    delete saved.progress[key];
    persist();
    render();
    $("toastText").textContent = t("removed", { title: titleOf(ep) });
    $("toast").hidden = false;
    $("toastUndo").onclick = () => {
      saved.progress[key] = before;
      persist();
      render();
      $("toast").hidden = true;
    };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => ($("toast").hidden = true), 5000);
  }

  // Preview frame from the episode. The colored number card stays until (and unless) it loads.
  function setThumb(art, ep) {
    art.classList.remove("has-thumb");
    art.querySelector("img.thumb")?.remove();
    const img = new Image();
    img.className = "thumb";
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    img.onload = () => art.classList.add("has-thumb");
    img.onerror = () => img.remove();
    img.src = `/api/episodes/${ep.id}/thumb`;
    art.prepend(img);
  }

  // ---------- player ----------
  // Full screen on Windows/Mac browsers and iPad Safari (which only has the webkit-prefixed version).
  // Skipped when launched from the iPad home screen, which is already full screen.
  const standalone = matchMedia("(display-mode: standalone), (display-mode: fullscreen)").matches || navigator.standalone;
  function enterFullscreen() {
    if (standalone || document.fullscreenElement || document.webkitFullscreenElement) return;
    const el = document.documentElement;
    try {
      const p = el.requestFullscreen ? el.requestFullscreen({ navigationUI: "hide" }) : el.webkitRequestFullscreen?.();
      p?.catch?.(() => {});
    } catch {}
  }
  function exitFullscreen() {
    try {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else if (document.webkitFullscreenElement) document.webkitExitFullscreen();
    } catch {}
  }

  const video = $("video");
  let current = null;
  let statusTimer = null;
  let countdownTimer = null;
  let lastSave = 0;
  let prefetched = null; // id of the episode this page has asked to prefetch
  // Retention requests travel with this page's session id and a sequence number that increases with
  // every decision. The server ignores anything older than the last decision it applied, so a beacon
  // that arrives late (or a prepare racing a close) can never undo a newer state.
  let requestSeq = 0;
  const sessionId = (() => {
    try {
      return crypto.randomUUID();
    } catch {
      return `s-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }
  })();
  const nextSeq = () => ++requestSeq;

  const api = (path, body) =>
    fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    }).then((r) => r.json());
  // `ids` present → those episodes are no longer needed; absent → everything this page asked for.
  const release = (ids) => {
    const body = JSON.stringify({ session: sessionId, seq: nextSeq(), ...(ids ? { ids } : {}) });
    const blob = new Blob([body], { type: "application/json" });
    if (!navigator.sendBeacon?.("/api/episodes/release", blob))
      api("/api/episodes/release", JSON.parse(body)).catch(() => {});
  };

  function play(ep) {
    clearInterval(countdownTimer);
    if (current) saveProgress(true);
    current = ep;
    prefetched = null;
    $("player").hidden = false;
    $("playerEnd").hidden = true;
    $("playerError").hidden = true;
    $("playerTitle").textContent = titleOf(ep);
    const next = nextOf(ep);
    $("nextBtn").hidden = !next;
    startLoader(ep);
    document.body.style.overflow = "hidden";

    // One request expresses the whole retain set: this episode plus the next one (if any), which may
    // already be prefetched. Everything else on disk is deleted by the server, unless another page
    // still wants it.
    const seq = nextSeq();
    api(`/api/episodes/${ep.id}/prepare`, { session: sessionId, seq, keep: next ? [next.id] : [] }).catch(() => {});

    const p = prog(ep);
    const resumeAt = p && p.t > 5 && (!p.d || p.t < p.d * 0.93) ? p.t : 0;
    setControls(false); // the browser's own spinner would show next to ours
    // The session/seq let the server serve a range request that races the prepare, and refuse one
    // it knows was superseded by a release.
    video.src = `/api/episodes/${ep.id}/video?session=${encodeURIComponent(sessionId)}&seq=${seq}`;
    video.dataset.resume = resumeAt;
    // Calling play() right inside the click keeps autoplay-with-sound allowed on phones/tablets.
    video.play().catch(() => {});
    wakeControls();
    clearInterval(statusTimer);
    statusTimer = setInterval(pollStatus, 800);
    enterFullscreen();
  }

  async function pollStatus() {
    const ep = current;
    if (!ep) return;
    try {
      const r = await fetch(`/api/episodes/${ep.id}/status`);
      if (!r.ok) return;
      const s = await r.json();
      if (current !== ep) return; // the viewer switched or closed while this was in flight
      if (s.error) return showError();
      // When this episode is fully here, quietly get the next one ready. Its retain set still
      // includes this episode, so the prefetch can't be swept away while it is watched.
      if (s.complete) {
        clearInterval(statusTimer);
        const next = nextOf(ep);
        if (next && prefetched !== next.id) {
          prefetched = next.id;
          api(`/api/episodes/${next.id}/prepare`, { session: sessionId, seq: nextSeq(), keep: [ep.id] }).catch(() => {});
        }
      }
    } catch {}
  }

  // Only touch the attribute when it really changes: re-setting it, even to the same value, restarts the
  // browser's auto-hide timer, so the controls would never fade out while watching.
  function setControls(on) {
    if (video.controls !== on) video.controls = on;
  }

  // ---------- loader ----------
  // Messages rotate while a video starts. Themes can replace them (theme.json → strings).
  const LOADER_MESSAGES = [].concat(STRINGS.loaderMessages || []).filter(Boolean);
  if (!LOADER_MESSAGES.length) LOADER_MESSAGES.push("");
  let msgTimer = null;
  let waitTimer = null;
  let hideTimer = null;

  // Full-screen loader when an episode starts: the theme's animation, the episode title, rotating messages.
  function startLoader(ep) {
    const el = $("playerLoading");
    clearTimeout(hideTimer);
    clearTimeout(waitTimer);
    el.classList.remove("compact", "done");
    el.hidden = false;
    $("loaderTitle").textContent = titleOf(ep);
    $("loaderBackdrop").style.backgroundImage = `url(/api/episodes/${ep.id}/thumb)`;
    let i = 0;
    setMsg(LOADER_MESSAGES[0]);
    clearInterval(msgTimer);
    // A new message every 2.4 s (themes time their loader animations to this).
    msgTimer = setInterval(() => setMsg(LOADER_MESSAGES[++i % LOADER_MESSAGES.length]), 2400);
  }

  function setMsg(text) {
    const m = $("playerLoadingText");
    m.textContent = text;
    m.style.animation = "none";
    void m.offsetWidth; // restart the fade-in
    m.style.animation = "";
  }

  function stopLoader() {
    clearTimeout(waitTimer);
    clearInterval(msgTimer);
    setControls(true);
    const el = $("playerLoading");
    if (el.hidden) return;
    // "done" lets the theme play a finishing animation before the loader fades away.
    if (!el.classList.contains("compact") && STRINGS.loaderDone) setMsg(STRINGS.loaderDone);
    el.classList.add("done");
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => (el.hidden = true), 700);
  }

  // Short hiccups in the middle of an episode only get a small spinner, and only if they last a moment.
  function bufferingLoader() {
    if (!$("playerLoading").hidden) return;
    clearTimeout(waitTimer);
    waitTimer = setTimeout(() => {
      const el = $("playerLoading");
      el.classList.remove("done");
      el.classList.add("compact");
      el.hidden = false;
      setControls(false);
    }, 400);
  }

  function showError() {
    stopLoader();
    $("playerLoading").hidden = true;
    $("playerError").hidden = false;
  }

  function saveProgress(force) {
    if (!current || !video.duration || !isFinite(video.duration)) return;
    const now = Date.now();
    if (!force && now - lastSave < 3000) return;
    lastSave = now;
    const d = video.duration;
    const t = video.currentTime;
    const prev = prog(current) || {};
    const finished = t / d > 0.93; // credits count as done
    // Once an episode is watched it keeps its ✓, even while it is being rewatched.
    saved.progress[keyOf(current)] = { t: finished ? 0 : t, d, w: !!prev.w || finished, u: now };
    if (current.season != null) saved.season = current.season;
    persist();
  }

  video.addEventListener("loadedmetadata", () => {
    const at = Number(video.dataset.resume || 0);
    if (at > 0 && at < video.duration - 5) video.currentTime = at;
    video.dataset.resume = 0;
  });
  video.addEventListener("waiting", bufferingLoader);
  video.addEventListener("seeking", bufferingLoader);
  video.addEventListener("playing", stopLoader);
  // The small loader goes away as soon as the video moves again (the big start loader waits for "playing").
  const hideCompact = () => {
    clearTimeout(waitTimer);
    const el = $("playerLoading");
    if (el.classList.contains("compact") || el.hidden) {
      el.hidden = true;
      el.classList.remove("compact");
      if (current) setControls(true);
    }
  };
  video.addEventListener("seeked", hideCompact);
  video.addEventListener("timeupdate", () => video.readyState >= 3 && hideCompact());
  video.addEventListener("canplay", () => {
    if (video.paused) video.play().catch(() => stopLoader()); // autoplay blocked: show controls to tap play
  });
  video.addEventListener("timeupdate", () => saveProgress(false));
  video.addEventListener("pause", () => saveProgress(true));
  video.addEventListener("error", () => {
    if (current && video.getAttribute("src")) showError();
  });
  video.addEventListener("ended", () => {
    if (!current) return;
    saved.progress[keyOf(current)] = { t: 0, d: video.duration, w: true, u: Date.now() };
    persist();
    release([current.id]); // done watching → this episode is no longer needed (the next one is kept)
    const next = nextOf(current);
    if (next) startCountdown(next);
    else closePlayer();
  });

  function startCountdown(next) {
    let n = 8;
    $("playerEnd").hidden = false;
    $("upNextTitle").textContent = titleOf(next);
    $("countdown").textContent = n;
    clearInterval(countdownTimer);
    countdownTimer = setInterval(() => {
      n--;
      $("countdown").textContent = n;
      if (n <= 0) {
        clearInterval(countdownTimer);
        play(next);
      }
    }, 1000);
    $("playNextNow").onclick = () => play(next);
    $("cancelNext").onclick = closePlayer;
  }

  function closePlayer() {
    stopLoader();
    $("playerLoading").hidden = true;
    clearInterval(countdownTimer);
    clearInterval(statusTimer);
    saveProgress(true);
    video.pause();
    video.removeAttribute("src");
    video.load();
    current = null;
    prefetched = null;
    $("player").hidden = true;
    document.body.style.overflow = "";
    exitFullscreen();
    release(); // nothing stays on disk once we stop watching
    render();
  }

  $("closePlayer").onclick = closePlayer;
  $("nextBtn").onclick = () => {
    const next = current && nextOf(current);
    if (next) play(next);
  };
  $("retryBtn").onclick = () => current && play(current);
  document.addEventListener("keydown", (e) => {
    if ($("player").hidden) return;
    if (e.key === "Escape") closePlayer();
    if (e.key === " " && document.activeElement !== video) {
      e.preventDefault();
      video.paused ? video.play() : video.pause();
    }
  });

  // Hide the top bar while the video plays undisturbed.
  let idleTimer;
  function wakeControls() {
    $("playerTop").classList.remove("idle");
    clearTimeout(idleTimer);
    // Only fade the top bar (with its ✕) while the episode is actually playing, never during loading.
    idleTimer = setTimeout(() => {
      if (!video.paused && $("playerLoading").hidden) $("playerTop").classList.add("idle");
      else if (!$("player").hidden) wakeControls();
    }, 3000);
  }
  ["mousemove", "touchstart", "click"].forEach((ev) => $("player").addEventListener(ev, wakeControls, { passive: true }));
  video.addEventListener("pause", wakeControls);

  window.addEventListener("pagehide", (e) => {
    saveProgress(true);
    // Hidden/unloaded while watching: nothing this page asked for is needed anymore. This is also
    // the last chance to tell the server (sendBeacon survives the unload); if the page comes back
    // from the back/forward cache instead, pageshow restores the retain set below.
    if (current) release();
  });
  window.addEventListener("pageshow", (e) => {
    // The page was frozen with the player open (pagehide released everything). Ask for the current
    // episode and its prefetched successor again, with the video element pointed at the new seq.
    if (!e.persisted || !current) return;
    const next = nextOf(current);
    const seq = nextSeq();
    api(`/api/episodes/${current.id}/prepare`, { session: sessionId, seq, keep: next ? [next.id] : [] }).catch(() => {});
    video.src = `/api/episodes/${current.id}/video?session=${encodeURIComponent(sessionId)}&seq=${seq}`;
    video.dataset.resume = video.currentTime || 0;
    prefetched = null;
    video.play().catch(() => {});
  });
  document.addEventListener("visibilitychange", () => document.hidden && saveProgress(true));

  $("refreshBtn").onclick = async () => {
    $("refreshBtn").classList.add("spin");
    try {
      await api("/api/catalog/refresh");
      await loadCatalog();
    } finally {
      $("refreshBtn").classList.remove("spin");
    }
  };

  // A mouse wheel scrolls sideways rows sideways (Windows mice have no horizontal scroll).
  document.querySelectorAll(".scroller").forEach((row) =>
    row.addEventListener(
      "wheel",
      (e) => {
        if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || row.scrollWidth <= row.clientWidth) return;
        const before = row.scrollLeft;
        row.scrollLeft += rtl ? -e.deltaY : e.deltaY; // right-to-left rows scroll the other way
        if (row.scrollLeft !== before) e.preventDefault();
      },
      { passive: false }
    )
  );

  // ---------- settings (saved on this device only) ----------
  // The choice is stored in localStorage. The small script at the top of index.html copies it into a cookie
  // so the server builds the page in this look; saving just stores it and reloads.
  const SETTINGS_KEY = "tvod.settings";
  const HOLD_MS = 1500;
  let settingsData = null;
  let holdTimer = null;

  async function openSettings() {
    $("settings").hidden = false;
    $("holdGate").hidden = false;
    $("settingsForm").hidden = true;
    document.body.style.overflow = "hidden";
    $("holdBtn").focus();
    try {
      settingsData = await (await fetch("/api/settings")).json();
    } catch {
      settingsData = null;
    }
  }

  function closeSettings() {
    cancelHold();
    $("settings").hidden = true;
    document.body.style.overflow = "";
  }

  // Grown-ups hold the button until the ring fills; a tap does nothing.
  function startHold(e) {
    e.preventDefault();
    cancelHold();
    $("holdBtn").classList.add("holding");
    holdTimer = setTimeout(() => {
      $("holdBtn").classList.remove("holding");
      showSettingsForm();
    }, HOLD_MS);
  }
  function cancelHold() {
    clearTimeout(holdTimer);
    $("holdBtn").classList.remove("holding");
  }

  function option(type, name, value, checked, label) {
    const wrap = document.createElement("label");
    wrap.className = `${type}-option`;
    const input = document.createElement("input");
    input.type = "radio";
    input.name = name;
    input.value = value;
    input.checked = checked;
    wrap.append(input, label);
    return wrap;
  }

  function showSettingsForm() {
    if (!settingsData) return closeSettings();
    const { themes, locales, defaults, current } = settingsData;
    const dflt = ` <em>(${t("settingsDefault")})</em>`;
    $("themeOptions").replaceChildren(
      ...themes.map((th) => {
        const card = document.createElement("span");
        card.className = "theme-card";
        const swatch = document.createElement("span");
        swatch.className = "theme-swatch";
        swatch.style.background = th.color;
        swatch.textContent = th.logo;
        const name = document.createElement("span");
        name.className = "theme-name";
        name.textContent = th.name;
        if (th.id === defaults.theme) name.insertAdjacentHTML("beforeend", dflt);
        card.append(swatch, name);
        return option("theme", "theme", th.id, th.id === current.theme, card);
      })
    );
    $("localeOptions").replaceChildren(
      ...locales.map((l) => {
        const text = document.createElement("span");
        text.textContent = l.name;
        text.dir = l.dir;
        return option("chip", "locale", l.code, l.code === current.locale, text);
      })
    );
    $("seasonsToggle").checked = current.seasons;
    $("holdGate").hidden = true;
    $("settingsForm").hidden = false;
    $("settingsForm").querySelector("input:checked")?.focus();
  }

  function applySettings(value) {
    try {
      if (value) localStorage.setItem(SETTINGS_KEY, JSON.stringify(value));
      else localStorage.removeItem(SETTINGS_KEY);
    } catch {}
    location.reload(); // the script in <head> syncs the cookie, then the server sends the new look
  }

  $("settingsBtn").onclick = openSettings;
  $("settingsClose").onclick = closeSettings;
  $("settings").addEventListener("click", (e) => e.target === $("settings") && closeSettings());
  $("holdBtn").addEventListener("pointerdown", startHold);
  ["pointerup", "pointerleave", "pointercancel"].forEach((ev) => $("holdBtn").addEventListener(ev, cancelHold));
  $("holdBtn").addEventListener("contextmenu", (e) => e.preventDefault()); // long-press menu on tablets
  // Keyboard: hold Enter or Space.
  $("holdBtn").addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && !e.repeat) startHold(e);
  });
  $("holdBtn").addEventListener("keyup", cancelHold);
  $("settingsForm").onsubmit = (e) => {
    e.preventDefault();
    const form = $("settingsForm");
    applySettings({
      theme: form.querySelector("input[name=theme]:checked")?.value,
      locale: form.querySelector("input[name=locale]:checked")?.value,
      seasons: $("seasonsToggle").checked,
    });
  };
  $("settingsReset").onclick = () => applySettings(null);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("settings").hidden) closeSettings();
  });

  loadCatalog();
})();
