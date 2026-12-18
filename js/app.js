(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const STORAGE_KEY = "forum-in-otzaria.state.v2";
  const FORUM_URL = "https://otzaria.org/forum/";
  const DEFAULT_LIMIT = 30;
  const MAX_LIMIT = 1440;
  const state = { limitMinutes: DEFAULT_LIMIT, dayKey: localDayKey(), usedMs: 0, lastTick: null, booted: false };

  function localDayKey(date = new Date()) {
    return [date.getFullYear(), String(date.getMonth()+1).padStart(2,"0"), String(date.getDate()).padStart(2,"0")].join("-");
  }
  function clampLimit(value) {
    const n = Math.floor(Number(value));
    return Number.isFinite(n) ? Math.min(MAX_LIMIT, Math.max(1,n)) : DEFAULT_LIMIT;
  }
  function formatMinutes(ms) {
    const total = Math.max(0, Math.ceil(ms/60000));
    if (total < 60) return total + " דקות";
    const h = Math.floor(total/60), m = total%60;
    return m ? h + " שעות ו-" + m + " דקות" : h + " שעות";
  }
  async function hostCall(method, payload={}) {
    if (!window.Otzaria || typeof window.Otzaria.call !== "function") return null;
    try { return await window.Otzaria.call(method,payload); } catch (_) { return null; }
  }
  async function persist() {
    const value = { limitMinutes: state.limitMinutes, dayKey: state.dayKey, usedMs: state.usedMs };
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(value)); } catch (_) {}
    await hostCall("storage.set",{key:STORAGE_KEY,value});
  }
  async function loadState() {
    const result = await hostCall("storage.get",{key:STORAGE_KEY});
    let saved = result && result.data !== undefined ? result.data : null;
    if (!saved) {
      try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null"); } catch (_) {}
    }
    if (saved && typeof saved === "object") {
      state.limitMinutes = clampLimit(saved.limitMinutes);
      state.dayKey = typeof saved.dayKey === "string" ? saved.dayKey : localDayKey();
      state.usedMs = Number.isFinite(saved.usedMs) && saved.usedMs >= 0 ? saved.usedMs : 0;
    }
    rollDayIfNeeded();
    $("daily-limit").value = state.limitMinutes;
    renderUsage();
  }
  function rollDayIfNeeded() {
    const today = localDayKey();
    if (state.dayKey !== today) {
      state.dayKey = today;
      state.usedMs = 0;
      persist();
    }
  }
  function isBlocked() { return state.usedMs >= state.limitMinutes*60000; }
  function renderUsage() {
    rollDayIfNeeded();
    const limitMs = state.limitMinutes*60000;
    const remaining = Math.max(0,limitMs-state.usedMs);
    const percent = Math.min(100,state.usedMs/limitMs*100);
    $("time-used").textContent = formatMinutes(state.usedMs);
    $("time-remaining").textContent = isBlocked() ? "המכסה נוצלה" : "נותרו " + formatMinutes(remaining);
    $("quota-compact").textContent = isBlocked() ? "המכסה נוצלה" : formatMinutes(remaining) + " נותרו";
    $("time-progress").style.width = percent + "%";
    $("progress-track").setAttribute("aria-valuenow",String(Math.round(percent)));
    $("blocked-overlay").hidden = !isBlocked();
    if (isBlocked()) {
      const frame = $("forum-frame");
      if (frame.dataset.paused !== "true") {
        frame.dataset.paused = "true";
        frame.src = "about:blank";
      }
    } else {
      const frame = $("forum-frame");
      if (frame.dataset.paused === "true") {
        frame.dataset.paused = "false";
        frame.src = FORUM_URL;
      }
    }
  }
  function activeNow() {
    return state.booted && document.visibilityState === "visible" && !document.hidden && !isBlocked();
  }
  async function tick() {
    const now = Date.now();
    rollDayIfNeeded();
    if (state.lastTick !== null && activeNow()) {
      const elapsed = Math.max(0,Math.min(now-state.lastTick,30000));
      state.usedMs = Math.min(state.limitMinutes*60000,state.usedMs+elapsed);
      renderUsage();
      await persist();
    }
    state.lastTick = activeNow() ? now : null;
  }
  function openSettings() { $("daily-limit").value=state.limitMinutes; $("settings-dialog").showModal(); }
  function wireUi() {
    $("settings-button").addEventListener("click",openSettings);
    $("blocked-settings").addEventListener("click",openSettings);
    $("refresh-button").addEventListener("click",() => {
      if (!isBlocked()) $("forum-frame").src=FORUM_URL;
    });
    $("settings-form").addEventListener("submit",async (event) => {
      event.preventDefault();
      state.limitMinutes=clampLimit($("daily-limit").value);
      await persist();
      renderUsage();
      $("settings-dialog").close();
      state.lastTick=activeNow()?Date.now():null;
    });
    $("forum-frame").addEventListener("load",() => {
      if ($("forum-frame").src !== "about:blank") $("connection-label").textContent="טוען את הפורום המקורי";
    });
  }
  async function boot(payload) {
    if (state.booted) return;
    state.booted=true;
    await loadState();
    wireUi();
    if (payload && payload.theme && payload.theme.mode) document.documentElement.style.colorScheme=payload.theme.mode;
    state.lastTick=activeNow()?Date.now():null;
    $("connection-label").textContent="הפורום המקורי בתוך אוצריא";
  }
  if (window.Otzaria && typeof window.Otzaria.on==="function") {
    window.Otzaria.on("plugin.boot",boot);
    window.Otzaria.on("plugin.resumed",()=>{state.lastTick=activeNow()?Date.now():null;});
    window.Otzaria.on("plugin.suspended",()=>{tick();state.lastTick=null;});
  } else {
    state.booted=true;
    loadState().then(()=>{wireUi();$("connection-label").textContent="תצוגה מקדימה — מחוץ לאוצריא";});
  }
  document.addEventListener("visibilitychange",()=>{if(document.hidden){tick();state.lastTick=null;}else state.lastTick=activeNow()?Date.now():null;});
  window.addEventListener("pagehide",()=>{tick();});
  setInterval(tick,10000);
})();