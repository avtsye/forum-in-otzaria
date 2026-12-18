(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const STORAGE_KEY = "forum-in-otzaria.state.v1";
  const DEFAULT_LIMIT = 30;
  const MAX_LIMIT = 1440;
  const state = {
    limitMinutes: DEFAULT_LIMIT,
    dayKey: localDayKey(),
    usedMs: 0,
    lastTick: null,
    booted: false,
    theme: null
  };

  function localDayKey(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + d;
  }

  function formatMinutes(ms) {
    const total = Math.max(0, Math.ceil(ms / 60000));
    if (total < 60) return total + " דקות";
    const hours = Math.floor(total / 60);
    const minutes = total % 60;
    return minutes ? hours + " שעות ו-" + minutes + " דקות" : hours + " שעות";
  }

  async function hostCall(method, payload = {}) {
    if (!window.Otzaria || typeof window.Otzaria.call !== "function") {
      return { success: false, error: { code: "host_unavailable", message: "התוסף אינו פועל בתוך אוצריא." } };
    }
    return window.Otzaria.call(method, payload);
  }

  async function loadState() {
    const result = await hostCall("storage.get", { key: STORAGE_KEY });
    if (result.success && result.data && typeof result.data === "object") {
      const saved = result.data;
      state.limitMinutes = clampLimit(saved.limitMinutes);
      state.dayKey = typeof saved.dayKey === "string" ? saved.dayKey : localDayKey();
      state.usedMs = Number.isFinite(saved.usedMs) && saved.usedMs >= 0 ? saved.usedMs : 0;
    } else {
      try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
        if (saved) {
          state.limitMinutes = clampLimit(saved.limitMinutes);
          state.dayKey = saved.dayKey || localDayKey();
          state.usedMs = Math.max(0, Number(saved.usedMs) || 0);
        }
      } catch (_) { /* start with defaults */ }
    }
    rollDayIfNeeded();
    $("daily-limit").value = state.limitMinutes;
    renderUsage();
  }

  function clampLimit(value) {
    const n = Math.floor(Number(value));
    return Number.isFinite(n) ? Math.min(MAX_LIMIT, Math.max(1, n)) : DEFAULT_LIMIT;
  }

  function rollDayIfNeeded() {
    const today = localDayKey();
    if (state.dayKey !== today) {
      state.dayKey = today;
      state.usedMs = 0;
      persist();
    }
  }

  async function persist() {
    const data = { limitMinutes: state.limitMinutes, dayKey: state.dayKey, usedMs: state.usedMs };
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); } catch (_) {}
    await hostCall("storage.set", { key: STORAGE_KEY, value: data });
  }

  function isBlocked() {
    return state.usedMs >= state.limitMinutes * 60000;
  }

  function renderUsage() {
    rollDayIfNeeded();
    const limitMs = state.limitMinutes * 60000;
    const remaining = Math.max(0, limitMs - state.usedMs);
    $("time-used").textContent = formatMinutes(state.usedMs);
    $("time-limit-label").textContent = "מכסה: " + formatMinutes(limitMs);
    $("time-progress").style.width = Math.min(100, state.usedMs / limitMs * 100) + "%";
    $("time-remaining").textContent = isBlocked()
      ? "המכסה היומית נוצלה. ניתן לשנות את המכסה בהגדרות או להמתין ליום הבא."
      : "נותרו " + formatMinutes(remaining) + " להיום";
    if (isBlocked()) {
      $("forum-status").textContent = "מכסת הזמן היומית נוצלה";
      $("open-forum-button").disabled = true;
      $("open-forum-button").textContent = "הגלישה הושהתה להיום";
    } else {
      $("open-forum-button").disabled = false;
      $("open-forum-button").textContent = "פתיחת אתר הפורום";
    }
  }

  function activeNow() {
    return state.booted && document.visibilityState === "visible" && !document.hidden;
  }

  async function tick() {
    const now = Date.now();
    rollDayIfNeeded();
    if (state.lastTick !== null && activeNow() && !isBlocked()) {
      state.usedMs += Math.max(0, Math.min(now - state.lastTick, 30000));
      if (state.usedMs > state.limitMinutes * 60000) state.usedMs = state.limitMinutes * 60000;
      renderUsage();
      await persist();
    }
    state.lastTick = activeNow() ? now : null;
  }

  function applyTheme(theme) {
    if (!theme) return;
    state.theme = theme;
    const root = document.documentElement;
    if (theme.mode) root.style.colorScheme = theme.mode;
    const colors = theme.colorScheme || {};
    const map = {
      primary: "--color-primary", onPrimary: "--color-on-primary",
      secondaryContainer: "--color-secondary-container",
      onSecondaryContainer: "--color-on-secondary-container",
      surface: "--surface-card", surfaceContainerHigh: "--color-surface-container-high",
      onSurface: "--color-on-surface", outline: "--color-outline"
    };
    Object.entries(map).forEach(([key, variable]) => {
      if (colors[key]) root.style.setProperty(variable, colors[key]);
    });
    if (theme.surfaces) {
      if (theme.surfaces.panel) root.style.setProperty("--surface-panel", theme.surfaces.panel);
      if (theme.surfaces.card) root.style.setProperty("--surface-card", theme.surfaces.card);
      if (theme.surfaces.topBar) root.style.setProperty("--surface-top-bar", theme.surfaces.topBar);
    }
    if (theme.typography && theme.typography.uiFont) root.style.setProperty("--font-ui", theme.typography.uiFont);
  }

  async function openForum() {
    if (isBlocked()) return renderUsage();
    const result = await hostCall("app.openUrl", { url: "https://otzaria.org/forum" });
    if (!result.success) {
      $("notice").textContent = "פתיחת אתר הפורום לא הצליחה. החיבור המלא יתווסף לאחר אימות ממשק השרת.";
    }
  }

  function showView(view) {
    document.querySelectorAll(".tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.view === view));
    const messages = {
      home: "דף הבית של התוסף.",
      topics: "רשימת הדיונים תתחבר לשרת הפורום בשלב חיבור ה-API.",
      notifications: "התראות הפורום יופיעו כאן לאחר חיבור מנגנון העדכונים.",
      account: "התחברות לחשבון הקיים תתווסף לאחר אימות מנגנון ההזדהות של הפורום."
    };
    $("notice").textContent = messages[view] || "";
    if (view !== "home") {
      $("forum-status").textContent = "ממשק הפורום בהכנה לחיבור לשרת";
    }
  }

  function wireUi() {
    $("settings-button").addEventListener("click", () => $("settings-dialog").showModal());
    $("refresh-button").addEventListener("click", async () => {
      await tick();
      $("notice").textContent = "הנתונים המקומיים עודכנו.";
    });
    $("open-forum-button").addEventListener("click", openForum);
    document.querySelectorAll(".tab").forEach((tab) => tab.addEventListener("click", () => showView(tab.dataset.view)));
    $("settings-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      state.limitMinutes = clampLimit($("daily-limit").value);
      await persist();
      renderUsage();
      $("settings-dialog").close();
      $("notice").textContent = "מכסת הזמן היומית נשמרה.";
    });
  }

  async function boot(payload) {
    if (state.booted) return;
    state.booted = true;
    if (payload && payload.theme) applyTheme(payload.theme);
    await loadState();
    wireUi();
    state.lastTick = activeNow() ? Date.now() : null;
    $("connection-label").textContent = "מחובר לסביבת אוצריא";
    $("forum-status").textContent = "ממשק מקומי מוכן; חיבור API ממתין לאימות";
  }

  if (window.Otzaria && typeof window.Otzaria.on === "function") {
    window.Otzaria.on("plugin.boot", boot);
    window.Otzaria.on("theme.changed", applyTheme);
    window.Otzaria.on("plugin.resumed", () => { state.lastTick = Date.now(); });
    window.Otzaria.on("plugin.suspended", () => { tick(); state.lastTick = null; });
  } else {
    // Browser preview only. Persistent host storage and forum integration require Otzaria.
    state.booted = true;
    loadState().then(() => {
      wireUi();
      $("connection-label").textContent = "תצוגה מקדימה";
      $("forum-status").textContent = "תצוגה מקדימה — לא מחובר לאוצריא";
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { tick(); state.lastTick = null; }
    else state.lastTick = Date.now();
  });
  window.addEventListener("pagehide", () => { tick(); });
  setInterval(tick, 10000);
})();
