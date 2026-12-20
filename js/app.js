(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const STORAGE_KEY = "forum-in-otzaria.state.v3";
  const SESSION_STORAGE_KEY = "forum-in-otzaria.session.v1";
  const FORUM_BASE_URL = "https://otzaria.org/forum";
  const DEFAULT_LIMIT = 30;
  const MAX_LIMIT = 1440;
  const state = {
    limitMinutes: DEFAULT_LIMIT,
    dayKey: localDayKey(),
    usedMs: 0,
    lastTick: null,
    booted: false,
    view: "categories",
    returnView: "recent",
    currentTopic: null,
    currentUser: null,
    currentUserSection: "joindate",
    currentTag: null,
    loggedInUser: null,
    csrfToken: "",
    sessionCookies: new Map(),
    requestId: 0,
    lastData: null,
    unreadCount: null,
    notificationUnreadCount: null,
    chatUnreadCount: null,
    sidebarBadgeRefreshInFlight: false,
    currentChatRoom: null,
    chatRefreshInFlight: false,
    lastChatMessageSignature: "",
    historyApplying: false,
    themeMode: "system",
    chatRefreshNotice: false,
    searchIn: "titlesposts",
    searchSort: "relevance",
    searchPage: 1,
    searchPageCount: 1,
    requestCache: new Map(),
    hoverUserCache: new Map(),
    postGroupRequests: new Map(),
    hoverHideTimer: null,
    hoverAnchor: null,
    statusTimer: null
  };

  function localDayKey(date = new Date()) {
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
  }

  function clampLimit(value) {
    const number = Math.floor(Number(value));
    return Number.isFinite(number) ? Math.min(MAX_LIMIT, Math.max(1, number)) : DEFAULT_LIMIT;
  }

  function formatMinutes(milliseconds) {
    const total = Math.max(0, Math.ceil(milliseconds / 60000));
    if (total < 60) return total + " דקות";
    const hours = Math.floor(total / 60);
    const minutes = total % 60;
    return minutes ? hours + " שעות ו-" + minutes + " דקות" : hours + " שעות";
  }

  function hostAvailable() {
    return Boolean(window.Otzaria && typeof window.Otzaria.call === "function");
  }

  async function hostCall(method, payload = {}) {
    if (!hostAvailable()) return null;
    try {
      const response = await window.Otzaria.call(method, payload);
      if (response && response.success === false) {
        const error = response.error || {};
        throw new Error(error.message || error.code || "הפעולה נדחתה על ידי אוצריא");
      }
      return response && Object.prototype.hasOwnProperty.call(response, "data") ? response.data : response;
    } catch (error) {
      // Never log payloads: storage calls may contain session credentials.
      console.warn("[פורום אוצריא] " + method + " נכשל:", error && error.message ? error.message : "שגיאה לא מזוהה");
      throw error;
    }
  }

  function normalizeSavedSession(value) {
    let candidate = value;
    // Some bridge versions wrap the stored value; the current SDK returns it raw.
    for (let depth = 0; depth < 3 && candidate && typeof candidate === "object"; depth++) {
      if (Array.isArray(candidate.cookies)) break;
      if (candidate.value !== undefined) candidate = candidate.value;
      else if (candidate.session !== undefined) candidate = candidate.session;
      else if (candidate.data !== undefined) candidate = candidate.data;
      else break;
    }
    if (typeof candidate === "string") {
      try { candidate = JSON.parse(candidate); } catch (_) { return null; }
    }
    if (!candidate || typeof candidate !== "object" || !Array.isArray(candidate.cookies)) return null;
    const cookies = candidate.cookies.filter(pair =>
      Array.isArray(pair) && pair.length === 2 &&
      typeof pair[0] === "string" && pair[0].length > 0 &&
      typeof pair[1] === "string"
    );
    return cookies.length ? { ...candidate, cookies } : null;
  }

  async function persist() {
    const value = { limitMinutes: state.limitMinutes, dayKey: state.dayKey, usedMs: state.usedMs };
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(value)); } catch (_) {}
    if (hostAvailable()) {
      try { await hostCall("storage.set", { key: STORAGE_KEY, value }); }
      catch (error) { showStatus("לא ניתן לשמור את מכסת הזמן באוצריא: " + error.message, true); }
    }
  }

  async function loadState() {
    let saved = null;
    if (hostAvailable()) {
      try { saved = await hostCall("storage.get", { key: STORAGE_KEY }); }
      catch (error) { showStatus("אחסון התוסף אינו זמין. בדוק שאישרת את הרשאות האחסון.", true); }
    }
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

  function isBlocked() {
    return state.usedMs >= state.limitMinutes * 60000;
  }

  function renderUsage() {
    rollDayIfNeeded();
    const limitMs = state.limitMinutes * 60000;
    const remaining = Math.max(0, limitMs - state.usedMs);
    const percent = Math.min(100, state.usedMs / limitMs * 100);
    $("time-used").textContent = formatMinutes(state.usedMs);
    $("time-remaining").textContent = isBlocked() ? "המכסה נוצלה" : "נותרו " + formatMinutes(remaining);
    $("quota-compact").textContent = isBlocked() ? "המכסה נוצלה" : formatMinutes(remaining) + " נותרו";
    $("time-progress").style.width = percent + "%";
    $("progress-track").setAttribute("aria-valuenow", String(Math.round(percent)));
    $("blocked-overlay").hidden = !isBlocked();
    if (isBlocked()) {
      $("forum-content").setAttribute("aria-hidden", "true");
    } else {
      $("forum-content").removeAttribute("aria-hidden");
    }
  }

  function activeNow() {
    return state.booted && document.visibilityState === "visible" && !document.hidden && !isBlocked();
  }

  async function tick() {
    const now = Date.now();
    rollDayIfNeeded();
    if (state.lastTick !== null && activeNow()) {
      const elapsed = Math.max(0, Math.min(now - state.lastTick, 30000));
      state.usedMs = Math.min(state.limitMinutes * 60000, state.usedMs + elapsed);
      renderUsage();
      await persist();
    }
    state.lastTick = activeNow() ? now : null;
  }

  function hideStatusToast(){
    const element=$("status-message");if(!element)return;
    if(state.statusTimer){clearTimeout(state.statusTimer);state.statusTimer=null;}
    const text=element.querySelector(".status-message-text");if(text)text.textContent="";
    element.hidden=true;
  }
  function showStatus(message,isError=false){
    const element=$("status-message");if(!element)return;
    if(state.statusTimer){clearTimeout(state.statusTimer);state.statusTimer=null;}
    const text=element.querySelector(".status-message-text");if(text)text.textContent=safeText(message);else element.textContent=safeText(message);
    element.dataset.error=isError?"true":"false";element.hidden=!message;
    if(message)state.statusTimer=setTimeout(hideStatusToast,10000);
  }

  function pushForumHistory(path) {
    if (state.historyApplying || !path) return;
    try {
      const content = $("forum-content");
      history.replaceState({...(history.state||{}),forumPath:history.state&&history.state.forumPath||(location.hash.startsWith("#forum=")?decodeURIComponent(location.hash.slice(7)):"/"),forumScrollTop:content?content.scrollTop:0},"",location.href);
      const token="#forum="+encodeURIComponent(path);
      if(location.hash!==token)history.pushState({forumPlugin:true,forumPath:path,forumScrollTop:0},"",token);
    } catch (error) { console.warn("[פורום אוצריא] history", error); }
  }
  async function restoreForumHistory(){
    const match=location.hash.match(/^#forum=(.*)$/);let path=history.state&&history.state.forumPath;
    if(!path&&match){try{path=decodeURIComponent(match[1]);}catch(_){path="/";}}if(!path)path="/";
    state.historyApplying=true;
    try{if(path.startsWith("/chat/"))await openChatRoom(decodeURIComponent(path.slice(6)));else if(path.startsWith("/search/"))await searchForum(decodeURIComponent(path.slice(8)));else await openNotificationTarget(new URL(path,FORUM_BASE_URL+"/").toString());}
    finally{requestAnimationFrame(()=>{const c=$("forum-content");if(c&&history.state&&Number.isFinite(Number(history.state.forumScrollTop)))c.scrollTop=Number(history.state.forumScrollTop);});state.historyApplying=false;}
  }
  function toggleThemeMode() {
    const next = state.themeMode === "dark" ? "light" : state.themeMode === "light" ? "system" : "dark";
    state.themeMode = next; document.documentElement.dataset.forumTheme = next;
    const button = $("theme-button");
    if (button) { button.textContent = next === "dark" ? "☾" : next === "light" ? "☀" : "◐"; button.title = "ערכת נושא: " + (next === "system" ? "לפי המערכת" : next === "dark" ? "כהה" : "בהירה"); }
    try { localStorage.setItem("otzaria-forum-theme", next); } catch (_) {}
  }
  function clearComposerDraft(textarea) {
    const key = textarea && textarea.dataset && textarea.dataset.draftKey; if (!key) return;
    try { localStorage.removeItem(key); } catch (_) {}
    const notice = textarea.closest("form")?.querySelector(".draft-saved-indicator"); if (notice) notice.textContent = "";
  }

  function setLoading(message) {
    $("forum-content").replaceChildren();
    const loading = document.createElement("div");
    loading.className = "loading-state";
    loading.textContent = message || "טוען…";
    $("forum-content").append(loading);
  }

  function safeText(value) {
    return value === null || value === undefined ? "" : String(value);
  }

  function toForumDate(value,isoValue){let date=isoValue?new Date(isoValue):null;if(!date||!Number.isFinite(date.getTime())){const n=Number(value);if(!Number.isFinite(n)||n<=0)return null;date=new Date(n<1e12?n*1000:n);}return Number.isFinite(date.getTime())?date:null;}
  function formatForumDate(value,isoValue){const d=toForumDate(value,isoValue);return d?new Intl.DateTimeFormat("he-IL",{day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit"}).format(d):"";}
  function formatHebrewDate(value,isoValue){const d=toForumDate(value,isoValue);return d?new Intl.DateTimeFormat("he-IL-u-ca-hebrew",{day:"numeric",month:"long",year:"numeric"}).format(d):"";}
  function formatRelativeTime(value,isoValue){const d=toForumDate(value,isoValue);if(!d)return"";const sec=Math.round((d.getTime()-Date.now())/1000),units=[["year",31536000],["month",2592000],["week",604800],["day",86400],["hour",3600],["minute",60],["second",1]],[unit,size]=units.find(([,n])=>Math.abs(sec)>=n)||units[6];return new Intl.RelativeTimeFormat("he",{numeric:"auto"}).format(Math.round(sec/size),unit);}
  function appendPostDate(container,value,isoValue){const d=toForumDate(value,isoValue);if(!d)return;const w=document.createElement("span");w.className="post-date-details";const a=document.createElement("time");a.className="post-date";a.dateTime=d.toISOString();a.textContent=formatForumDate(value,isoValue);a.title="תאריך ושעת פרסום";const h=document.createElement("span");h.className="post-hebrew-date";h.textContent=formatHebrewDate(value,isoValue);const r=document.createElement("span");r.className="post-relative-date";r.textContent=formatRelativeTime(value,isoValue);r.title=a.textContent+" · "+h.textContent;w.append(a,h,r);container.append(w);}

  function htmlToText(value) {
    const source = safeText(value);
    if (!source) return "";
    const parser = new DOMParser();
    const documentFragment = parser.parseFromString(source, "text/html");
    return (documentFragment.body.textContent || "").replace(/\s+/g, " ").trim();
  }

  function captureCookies(headers) {
    if (!headers) return false;
    let raw = "";
    if (Array.isArray(headers)) {
      const entry = headers.find(item => item && String(item.name || item.key || "").toLowerCase() === "set-cookie");
      raw = entry ? entry.value : "";
    } else if (typeof headers.get === "function") {
      raw = headers.get("set-cookie") || "";
    } else {
      const key = Object.keys(headers).find(name => name.toLowerCase() === "set-cookie");
      raw = key ? headers[key] : "";
    }
    if (!raw) return false;
    const values = Array.isArray(raw) ? raw : [String(raw)];
    let changed = false;
    values.forEach(value => {
      // A combined Set-Cookie header may contain an Expires date with a comma.
      String(value).split(/,(?=\\s*[^;,=]+=[^;,]*)/).forEach(part => {
        const first = part.split(";")[0].trim();
        const separator = first.indexOf("=");
        if (separator <= 0) return;
        const name = first.slice(0, separator).trim();
        const cookieValue = first.slice(separator + 1).trim();
        const expired = /(?:^|;)\\s*max-age\\s*=\\s*0/i.test(part) || /(?:^|;)\\s*expires\\s*=\\s*(?:Thu, 01 Jan 1970|Thu, 01 Jan 1970)/i.test(part);
        if (!cookieValue || expired) {
          if (state.sessionCookies.has(name)) { state.sessionCookies.delete(name); changed = true; }
        } else if (state.sessionCookies.get(name) !== cookieValue) {
          state.sessionCookies.set(name, cookieValue); changed = true;
        }
      });
    });
    return changed;
  }

  async function requestRaw(path, options = {}) {
    if (!hostAvailable()) throw new Error("יש לפתוח את התוסף מתוך אוצריא כדי להתחבר לשרת הפורום.");
    const url = new URL(FORUM_BASE_URL + path).toString();
    const headers = Object.assign({ "Accept": "application/json" }, options.headers || {});
    if (state.sessionCookies.size) headers.Cookie = Array.from(state.sessionCookies.entries()).map(([key, value]) => key + "=" + value).join("; ");
    const stream = window.Otzaria.call("network.fetchStream", {
      url,
      method: options.method || "GET",
      headers,
      body: options.body,
      timeoutMs: 30000
    });
    let response = null;
    let text = "";
    for await (const chunk of stream) {
      if (chunk.type === "response") {
        response = chunk;
        const cookiesChanged = captureCookies(chunk.headers);
        // Save as soon as the server issues/rotates a cookie, including during
        // the login request before /api/self has populated loggedInUser.
        if (cookiesChanged && state.sessionCookies.size) await saveSession();
      } else if (chunk.type === "data") {
        text += chunk.body || "";
        if (text.length > 2500000) throw new Error("תגובת הפורום גדולה מדי להצגה.");
      }
    }
    if (!response) throw new Error("לא התקבלה תשובה משרת הפורום.");
    return { status: response.status, ok: response.ok, headers: response.headers || {}, text };
  }


  const FORUM_CACHE_PREFIX="otzaria-forum-public-cache:v1:";
  const FORUM_CACHE_MAX_AGE=24*60*60*1000;
  function cachePolicy(path,options={}){
    if(String(options.method||"GET").toUpperCase()!=="GET")return 0;
    const route=safeText(path).split("?")[0];
    if(["/api/unread","/api/notifications","/api/chats","/api/self","/api/login"].some(x=>route.includes(x))||route.includes("/api/v3/"))return 0;
    if(route==="/api/categories")return 300000;
    if(["/api/recent","/api/popular","/api/tags","/api/groups"].some(x=>route.startsWith(x)))return 90000;
    if(route.startsWith("/api/topic/")&&!route.endsWith("/unread"))return 120000;
    if(route.startsWith("/api/category/"))return 90000;
    if(route.startsWith("/api/tags/")||route.startsWith("/api/groups/"))return 180000;
    return 0;
  }
  function forumCacheKey(path){const uid=state.loggedInUser?String(state.loggedInUser.uid||state.loggedInUser.userslug||"signed-in"):"guest";return FORUM_CACHE_PREFIX+uid+":"+path;}
  function readForumCache(path){
    const key=forumCacheKey(path);let entry=state.requestCache.get(key);
    if(!entry){try{entry=JSON.parse(localStorage.getItem(key)||"null");if(entry&&entry.data!==undefined)state.requestCache.set(key,entry);}catch(_){entry=null;}}
    return entry&&entry.data!==undefined?entry:null;
  }
  function writeForumCache(path,data,ttl){
    const key=forumCacheKey(path),entry={savedAt:Date.now(),expiresAt:Date.now()+ttl,data};state.requestCache.set(key,entry);
    try{
      const serialized=JSON.stringify(entry);if(serialized.length<=1500000)localStorage.setItem(key,serialized);
      const keys=[];for(let i=0;i<localStorage.length;i++){const candidate=localStorage.key(i);if(candidate&&candidate.startsWith(FORUM_CACHE_PREFIX)){let savedAt=0;try{savedAt=Number(JSON.parse(localStorage.getItem(candidate)||"{}").savedAt||0);}catch(_){}keys.push({key:candidate,savedAt});}}
      keys.sort((a,b)=>a.savedAt-b.savedAt);while(keys.length>32){const old=keys.shift();localStorage.removeItem(old.key);state.requestCache.delete(old.key);}
    }catch(_){}
  }
  function clearForumCache(){
    state.requestCache.clear();try{const keys=[];for(let i=0;i<localStorage.length;i++){const key=localStorage.key(i);if(key&&key.startsWith(FORUM_CACHE_PREFIX))keys.push(key);}keys.forEach(key=>localStorage.removeItem(key));}catch(_){}
  }
  async function requestJson(path, options = {}) {
    const ttl=cachePolicy(path,options),cached=ttl?readForumCache(path):null;
    if(cached&&cached.expiresAt>Date.now())return cached.data;
    try{
      const response=await requestRaw(path,options);
      if(!response.ok)throw new Error("שרת הפורום החזיר שגיאת HTTP "+response.status);
      let data;try{data=JSON.parse(response.text);}catch(_){throw new Error("שרת הפורום לא החזיר נתוני JSON תקינים. ייתכן שהכתובת השתנתה או שנדרשת גישה אחרת.");}
      if(ttl)writeForumCache(path,data,ttl);return data;
    }catch(error){if(cached&&Date.now()-Number(cached.savedAt||0)<=FORUM_CACHE_MAX_AGE){console.info("[פורום אוצריא] מוצגים נתונים שמורים עקב שגיאת רשת זמנית.");return cached.data;}throw error;}
  }

  function writeResponse(data) {
    if (data && data.status && data.status.code && data.status.code !== "ok") {
      throw new Error(data.status.message || data.status.code || "הפעולה נדחתה על ידי הפורום.");
    }
    return data && Object.prototype.hasOwnProperty.call(data, "response") ? data.response : data;
  }

  async function writeJson(path, method, body) {
    if (!state.loggedInUser) throw new Error("יש להתחבר לחשבון הפורום לפני ביצוע פעולה זו.");
    if (!state.csrfToken) {
      const config = await requestJson("/api/config");
      state.csrfToken = safeText(config.csrf_token || config.csrfToken || "");
    }
    if (!state.csrfToken) throw new Error("לא התקבל אסימון אבטחה מהפורום.");
    const data = await requestJson(path, {
      method,
      headers: { "Content-Type": "application/json", "X-CSRF-Token": state.csrfToken },
      body: JSON.stringify(body || {})
    });
    clearForumCache();
    return writeResponse(data);
  }

  async function loginToForum(username, password) {
    const loginInfo = await requestJson("/api/login");
    if (loginInfo.allowLocalLogin === false) {
      throw new Error("הפורום אינו מאפשר כניסה בסיסמה מקומית. יש להשתמש בשיטת הכניסה החיצונית באתר.");
    }
    const config = await requestJson("/api/config");
    state.csrfToken = safeText(config.csrf_token || config.csrfToken || "");
    if (!state.csrfToken) throw new Error("שרת הפורום לא מסר אסימון אבטחה לכניסה. לא נשלחו פרטי החשבון.");
    const body = new URLSearchParams({ username, password, _csrf: state.csrfToken }).toString();
    const response = await requestRaw("/login", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "X-CSRF-Token": state.csrfToken },
      body
    });
    if (response.status < 200 || response.status >= 400) {
      throw new Error("הכניסה נדחתה על ידי שרת הפורום (HTTP " + response.status + ").");
    }
    const me = await requestJson("/api/self");
    const user = me.user || me;
    if (!user || !(user.uid || user.userslug || user.username)) {
      state.sessionCookies.clear();
      throw new Error("השרת לא אישר שהכניסה הצליחה. בדוק את פרטי החשבון ונסה שוב.");
    }
    state.loggedInUser = user;
    clearForumCache();
    state.csrfToken = safeText(config.csrf_token || "");
    updateAccountButton();
    const sessionSaved = await saveSession();
    if (sessionSaved) {
      showStatus("התחברת בהצלחה לחשבון הפורום: " + (user.displayname || user.username || "") + ". ההתחברות נשמרה.", false);
    } else {
      showStatus("התחברת לחשבון הפורום, אך שמירת ההתחברות להמשך לא אומתה. אפשר להמשיך להשתמש בפורום כעת; לאחר מכן נסה לצאת ולהתחבר שוב. אין לסגור את אוצריא מתוך הנחה שההתחברות נשמרה.", true);
    }
    $("login-dialog").close();
    $("login-password").value = "";
    await refreshSidebarBadges();
    loadUnread();
    return user;
  }

  function updateAccountButton() {
    const button = $("account-button");
    if (!button) return;
    if (state.loggedInUser) {
      button.textContent = userName(state.loggedInUser) || "החשבון שלי";
      button.title = "החשבון שלי";
      button.classList.add("account-signed-in");
      if ($("logout-button")) $("logout-button").hidden = false;
    } else {
      button.textContent = "כניסה";
      button.title = "כניסה לחשבון הפורום";
      button.classList.remove("account-signed-in");
      if ($("logout-button")) $("logout-button").hidden = true;
    }
    updateSidebarProfile();
  }

  let sessionSaveQueue = Promise.resolve();
  async function saveSession() {
    if (!hostAvailable() || !state.sessionCookies.size) return false;
    sessionSaveQueue = sessionSaveQueue.catch(() => {}).then(async () => {
      // Take the snapshot only when this queued write actually runs. Taking it
      // before enqueueing allowed an older concurrent request to overwrite a
      // newer rotated session cookie (an intermittent persistence failure).
      const session = {
        version: 3,
        cookies: Array.from(state.sessionCookies.entries()),
        savedAt: Date.now()
      };
      if (!session.cookies.length) return false;
      await hostCall("storage.set", { key: SESSION_STORAGE_KEY, value: session });
      const verified = normalizeSavedSession(await hostCall("storage.get", { key: SESSION_STORAGE_KEY }));
      if (!verified) throw new Error("אוצריא לא החזירה אסימון התחברות תקין לאחר השמירה.");
      const savedCookies = new Map(verified.cookies);
      if (!session.cookies.every(([name, value]) => savedCookies.get(name) === value)) {
        throw new Error("האחסון החזיר אסימון ישן או חלקי; השמירה לא אומתה.");
      }
      return true;
    });
    try { return await sessionSaveQueue; }
    catch (error) {
      showStatus("ההתחברות פעילה כרגע, אך שמירתה להמשך נכשלה. פרטי התקלה: " + error.message, true);
      return false;
    }
  }

  async function clearSavedSession() {
    state.sessionCookies.clear();
    state.loggedInUser = null;
    state.csrfToken = "";
    try {
      if (hostAvailable()) await hostCall("storage.remove", { key: SESSION_STORAGE_KEY });
    } catch (error) {
      showStatus("לא ניתן למחוק את פרטי ההתחברות השמורים: " + error.message, true);
    }
    updateAccountButton();
  }

  async function checkSession() {
    let saved = null;
    try {
      if (!hostAvailable()) { updateAccountButton(); return; }
      saved = await hostCall("storage.get", { key: SESSION_STORAGE_KEY });
    } catch (error) {
      updateAccountButton();
      showStatus("לא ניתן כרגע לקרוא את ההתחברות השמורה. פרטי ההתחברות לא נמחקו; אפשר לנסות לרענן. " + error.message, true);
      return;
    }
    const storedSession = normalizeSavedSession(saved);
    if (!storedSession) {
      updateAccountButton();
      return;
    }
    state.sessionCookies = new Map(storedSession.cookies);
    try {
      const me = await requestJson("/api/self");
      const user = me.user || me;
      if (!user || !(user.uid || user.userslug || user.username)) {
        await clearSavedSession();
        return;
      }
      state.loggedInUser = user;
      const config = await requestJson("/api/config");
      state.csrfToken = safeText(config.csrf_token || config.csrfToken || "");
      updateAccountButton();
      await saveSession();
    } catch (error) {
      const statusMatch = String(error.message || "").match(/HTTP (\\d+)/i);
      const status = statusMatch ? Number(statusMatch[1]) : 0;
      if (status === 401 || status === 403) {
        await clearSavedSession();
      } else {
        // A temporary network/server error must never erase a valid saved session.
        updateAccountButton();
        showStatus("לא ניתן לאמת כעת את ההתחברות מול הפורום. פרטי ההתחברות נשמרו ולא נמחקו; נסה לרענן בעוד זמן קצר. " + error.message, true);
      }
    }
  }

  async function logoutFromForum() {
    try {
      if (state.sessionCookies.size) {
        if (!state.csrfToken) {
          const config = await requestJson("/api/config");
          state.csrfToken = safeText(config.csrf_token || config.csrfToken || "");
        }
        await requestRaw("/logout", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded", "X-CSRF-Token": state.csrfToken },
          body: new URLSearchParams({ _csrf: state.csrfToken }).toString()
        });
      }
    } catch (error) {
      showStatus("היציאה מהשרת לא הושלמה, אך פרטי ההתחברות המקומיים נמחקו: " + error.message, true);
    }
    await clearSavedSession();
    state.unreadCount = null;
    state.notificationUnreadCount = null;
    state.chatUnreadCount = null;
    updateUnreadBadge(); updateNotificationBadge(); updateChatBadge();
    showStatus("יצאת מחשבון הפורום.", false);
    loadCategories();
  }

  function normalizeTopics(data) {
    if (Array.isArray(data)) return data;
    if (!data || typeof data !== "object") return [];
    return data.topics || data.results || data.posts || data.data || [];
  }

  function normalizeCategories(data) {
    if (Array.isArray(data)) return data;
    if (!data || typeof data !== "object") return [];
    return data.categories || data.data || [];
  }

  function userName(user) {
    if (!user || typeof user !== "object") return "";
    return safeText(user.displayname || user.username || user.userslug || user.name);
  }

  function avatarUrl(user){if(!user||typeof user!=="object")return"";let c=user.picture||user.avatar||user.uploadedpicture||user.profileImage||user.profileimage||user.userImage||user.gravatar||"";if(c&&typeof c==="object")c=c.url||c.src||c.path||c.href||"";return typeof c==="string"&&c.trim()?safeMediaUrl(c.trim()):"";}
  function userGroupEntries(user){
    if(!user||typeof user!=="object")return[];
    const candidates=[];
    const add=value=>{
      if(Array.isArray(value)){value.forEach(item=>candidates.push(item));return;}
      if(value&&typeof value==="object"){candidates.push(value);return;}
      if(typeof value==="string"&&value.trim()){
        const raw=value.trim();if(raw==="[]"||raw==="null"||raw==="undefined")return;
        if(raw.startsWith("[")||raw.startsWith("{")){try{const parsed=JSON.parse(raw);if(Array.isArray(parsed))parsed.forEach(item=>candidates.push(item));else if(parsed&&typeof parsed==="object")candidates.push(parsed);return;}catch(_){}}
        candidates.push(raw);
      }
    };
    add(user.selectedGroup);add(user.groups);add(user.groupNames);add(user.groupTitleArray);if(user.groupTitle)add(user.groupTitle);
    const seen=new Set(),entries=[];
    candidates.forEach(item=>{
      const g=typeof item==="string"?{name:item,slug:item}:item&&typeof item==="object"?item:null;if(!g)return;
      const name=safeText(g.displayName||g.name||g.userTitle||g.slug||"").trim(),slug=safeText(g.slug||g.nameEncoded||g.name||"").trim();
      if(!name||name==="[]"||name==="null")return;
      const key=(slug||name).toLocaleLowerCase();if(seen.has(key))return;seen.add(key);
      entries.push({name,slug,bg:safeText(g.labelColor||g.labelcolor||g.color||""),fg:safeText(g.textColor||g.textcolor||"")});
    });
    return entries.slice(0,6);
  }
  function userGroupNames(user){return userGroupEntries(user).map(g=>g.name);}
  function safeGroupColor(v){return /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%deg]+\))$/i.test(String(v||"").trim())?String(v).trim():"";}
  function appendUserGroups(container,user){
    if(!container)return;const old=container.querySelector(".post-user-groups");if(old)old.remove();
    const groups=userGroupEntries(user);if(!groups.length)return;
    const wrap=document.createElement("span");wrap.className="post-user-groups";wrap.setAttribute("aria-label","קבוצות המשתמש");
    groups.forEach(g=>{const chip=document.createElement("span");chip.className="post-user-group";chip.textContent=g.name;const bg=safeGroupColor(g.bg),fg=safeGroupColor(g.fg);if(bg){chip.style.backgroundColor=bg;chip.style.borderColor=bg;}if(fg)chip.style.color=fg;wrap.append(chip);});
    container.append(wrap);
  }
  async function hydratePostUserGroups(container,user){
    if(!user||!container)return;
    let full=user;
    const userSlug=safeText(user.userslug||user.username);
    if(!userGroupEntries(user).length&&userSlug){
      let pending=state.postGroupRequests.get(userSlug);
      if(!pending){pending=requestJson("/api/user/"+encodeURIComponent(userSlug)).then(d=>d.user||d).catch(()=>null);state.postGroupRequests.set(userSlug,pending);}
      full=await pending||user;
    }
    const entries=userGroupEntries(full);
    const enriched=await Promise.all(entries.map(async group=>{
      if(safeGroupColor(group.bg)&&safeGroupColor(group.fg))return group;
      if(!group.slug)return group;
      try{const data=await requestJson("/api/groups/"+encodeURIComponent(group.slug));const meta=data.group||data;return {...group,bg:group.bg||safeText(meta.labelColor||meta.labelcolor||meta.color||""),fg:group.fg||safeText(meta.textColor||meta.textcolor||"")};}
      catch(_){return group;}
    }));
    if(container.isConnected)appendUserGroups(container,{...full,groups:enriched,selectedGroup:[]});
  }
  function appendPostAttachments(container,post){const files=[post&&post.attachments,post&&post.files,post&&post.images].flatMap(v=>Array.isArray(v)?v:[]);if(!files.length)return;const gallery=document.createElement("div");gallery.className="post-attachment-gallery";const seen=new Set();files.forEach(file=>{const raw=typeof file==="string"?file:file&&(file.url||file.src||file.path||file.href),src=safeMediaUrl(raw);if(!src||seen.has(src))return;seen.add(src);const link=document.createElement("a");link.href=src;link.target="_blank";link.rel="noopener noreferrer";link.className="post-attachment-link";link.title=file&&file.name?safeText(file.name):"פתיחת קובץ מצורף";if(/\.(?:png|jpe?g|gif|webp|avif)(?:\?|$)/i.test(src)){const img=document.createElement("img");img.src=src;img.alt=file&&file.name?safeText(file.name):"תמונה שצורפה להודעה";img.loading="lazy";img.decoding="async";img.referrerPolicy="strict-origin-when-cross-origin";link.append(img);}else{const label=document.createElement("span");label.textContent=file&&file.name?safeText(file.name):"קובץ מצורף";link.append(label);}gallery.append(link);});if(gallery.childElementCount)container.append(gallery);}

  function safeMediaUrl(value) {
    if (typeof value !== "string" || !value.trim()) return "";
    try {
      let candidate = value.trim();
      if (candidate.startsWith("//")) candidate = "https:" + candidate;
      const url = new URL(candidate, FORUM_BASE_URL + "/");
      return url.protocol === "https:" ? url.toString() : "";
    } catch (_) { return ""; }
  }

  function escapeMarkdownHtml(value) {
    return safeText(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function markdownInline(value) {
    let text = escapeMarkdownHtml(value);
    const code = [];
    text = text.replace(/`([^`\n]+)`/g, (_, body) => {
      const token = "MDINLINECODE" + code.length + "TOKEN";
      code.push("<code>" + body + "</code>");
      return token;
    });
    text = text.replace(/!\[([^\]]*)\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g, '<img alt="$1" src="$2">');
    text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)(?:\s+"[^"]*")?\)/g, '<a href="$2">$1</a>');
    text = text.replace(/\[spoiler\]([\s\S]*?)\[\/spoiler\]/gi,(_,body)=>'<details class="forum-spoiler"><summary>הצג תוכן מוסתר</summary><div class="forum-spoiler-content">'+markdownInline(body)+'</div></details>');
    text = text.replace(/\*\*(.+?)\*\*|__(.+?)__/g, "<strong>$1$2</strong>");
    text = text.replace(/~~(.+?)~~/g, "<s>$1</s>");
    text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
    text = text.replace(/(^|[^_])_([^_\n]+)_(?!_)/g, "$1<em>$2</em>");
    code.forEach((html, index) => { text = text.replace("MDINLINECODE" + index + "TOKEN", html); });
    return text;
  }

  function markdownToHtml(source) {
    const lines = safeText(source).replace(/\r\n?/g, "\n").split("\n");
    const output = [];
    let paragraph = [];
    let listType = "";
    let inCode = false;
    let codeLines = [];
    const flushParagraph = () => {
      if (paragraph.length) output.push("<p>" + paragraph.map(markdownInline).join("<br>") + "</p>");
      paragraph = [];
    };
    const closeList = () => {
      if (listType) output.push("</" + listType + ">");
      listType = "";
    };
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      const line = lines[lineIndex];
      if (/^\s*```/.test(line)) {
        flushParagraph(); closeList();
        if (inCode) {
          output.push("<pre><code>" + codeLines.map(escapeMarkdownHtml).join("\n") + "</code></pre>");
          codeLines = []; inCode = false;
        } else inCode = true;
        continue;
      }
      if (inCode) { codeLines.push(line); continue; }
      const heading = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
      const unordered = line.match(/^\s*[-*+]\s+(.+)$/);
      const ordered = line.match(/^\s*\d+[.)]\s+(.+)$/);
      const quote = line.match(/^\s*>\s?(.*)$/);
      const splitTableRow = (value) => {
        const trimmed = value.trim().replace(/^\|/, "").replace(/\|$/, "");
        return trimmed.split("|").map(cell => cell.trim());
      };
      const isTableDivider = (value) => {
        const cells = splitTableRow(value);
        return cells.length > 0 && cells.every(cell => /^:?-{3,}:?$/.test(cell));
      };
      if (line.includes("|") && lineIndex + 1 < lines.length && isTableDivider(lines[lineIndex + 1])) {
        flushParagraph(); closeList();
        const headers = splitTableRow(line);
        const alignments = splitTableRow(lines[lineIndex + 1]).map(cell =>
          cell.startsWith(":") && cell.endsWith(":") ? "center" : cell.startsWith(":") ? "left" : cell.endsWith(":") ? "right" : ""
        );
        const headerCells = headers.map((cell, index) =>
          "<th" + (alignments[index] ? ' data-align="' + alignments[index] + '"' : "") + ">" + markdownInline(cell) + "</th>"
        ).join("");
        const rows = [];
        lineIndex += 2;
        while (lineIndex < lines.length && lines[lineIndex].trim() && lines[lineIndex].includes("|")) {
          const cells = splitTableRow(lines[lineIndex]);
          rows.push("<tr>" + headers.map((_, index) => {
            const align = alignments[index];
            return "<td" + (align ? ' data-align="' + align + '"' : "") + ">" + markdownInline(cells[index] || "") + "</td>";
          }).join("") + "</tr>");
          lineIndex += 1;
        }
        lineIndex -= 1;
        output.push("<table><thead><tr>" + headerCells + "</tr></thead><tbody>" + rows.join("") + "</tbody></table>");
        continue;
      }
      if (!line.trim()) { flushParagraph(); closeList(); continue; }
      if (/^\s*(---+|___+|\*\*\*+)\s*$/.test(line)) { flushParagraph(); closeList(); output.push("<hr>"); continue; }
      if (heading) { flushParagraph(); closeList(); const level = Math.min(heading[1].length, 3); output.push("<h" + level + ">" + markdownInline(heading[2]) + "</h" + level + ">"); continue; }
      if (unordered || ordered) {
        flushParagraph();
        const nextType = unordered ? "ul" : "ol";
        if (listType !== nextType) { closeList(); output.push("<" + nextType + ">"); listType = nextType; }
        output.push("<li>" + markdownInline((unordered || ordered)[1]) + "</li>");
        continue;
      }
      if (quote) { flushParagraph(); closeList(); output.push("<blockquote><p>" + markdownInline(quote[1]) + "</p></blockquote>"); continue; }
      closeList();
      paragraph.push(line);
    }
    flushParagraph(); closeList();
    if (inCode) output.push("<pre><code>" + codeLines.map(escapeMarkdownHtml).join("\n") + "</code></pre>");
    return output.join("\n");
  }

  function renderRichContent(target, content) {
    const source = safeText(content);
    if (!source) return;
    const hasRenderedHtml = /<\/?(?:p|div|br|strong|b|em|i|u|s|blockquote|ul|ol|li|code|pre|a|img|h[1-6]|table|hr|details|summary)\b/i.test(source);
    const markup = hasRenderedHtml ? source : markdownToHtml(source);
    const parsed = new DOMParser().parseFromString(markup, "text/html");
    const allowed = new Set(["P","BR","STRONG","B","EM","I","U","S","DEL","BLOCKQUOTE","UL","OL","LI","CODE","PRE","A","IMG","SPAN","DIV","H1","H2","H3","HR","TABLE","THEAD","TBODY","TR","TH","TD","SUB","SUP","DETAILS","SUMMARY"]);
    const copyNode = (node) => {
      if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.nodeValue || "");
      if (node.nodeType !== Node.ELEMENT_NODE || !allowed.has(node.tagName)) {
        const fragment = document.createDocumentFragment();
        Array.from(node.childNodes || []).forEach(child => fragment.append(copyNode(child)));
        return fragment;
      }
      if(node.tagName==="IMG"){
        const candidates=["src","data-src","data-original","data-lazy-src","data-url"].map(key=>node.getAttribute(key)).filter(Boolean);
        const src=candidates.map(safeMediaUrl).find(Boolean)||"";
        if(!src)return document.createTextNode(node.getAttribute("alt")||"");
        const img=document.createElement("img");img.src=src;img.alt=node.getAttribute("alt")||"תמונה שצורפה להודעה";img.loading="lazy";img.decoding="async";img.referrerPolicy="strict-origin-when-cross-origin";img.className="forum-inline-image";
        img.addEventListener("error",()=>{const fallback=document.createElement("span");fallback.className="forum-image-fallback";fallback.textContent="לא ניתן לטעון את התמונה";if(img.parentNode)img.replaceWith(fallback);},{once:true});
        return img;
      }
      const isSpoiler=node.nodeType===Node.ELEMENT_NODE&&/(^|\s)(spoiler|post-spoiler|forum-spoiler)(\s|$)/i.test(node.getAttribute("class")||"");
      const element=document.createElement(isSpoiler?"details":node.tagName.toLowerCase());
      if(isSpoiler){element.className="forum-spoiler";const summary=document.createElement("summary");summary.textContent="הצג תוכן מוסתר";element.append(summary);const inner=document.createElement("div");inner.className="forum-spoiler-content";Array.from(node.childNodes||[]).forEach(child=>inner.append(copyNode(child)));element.append(inner);return element;}
      if(node.tagName==="DETAILS")element.className="forum-spoiler";
      if (node.tagName === "TH" || node.tagName === "TD") {
        const align = node.getAttribute("data-align") || "";
        if (["left", "center", "right"].includes(align)) element.style.textAlign = align;
      }
      if(node.tagName==="SUMMARY")element.textContent=safeText(node.textContent||"הצג תוכן מוסתר");
      if (node.tagName === "A") {
        const href = safeMediaUrl(node.getAttribute("href"));
        if (href) {
          element.href = href;
          element.title = href;
          element.dataset.linkTarget = href;
          const forumOrigin = new URL(FORUM_BASE_URL).origin;
          if (new URL(href).origin === forumOrigin) {
            element.dataset.forumInternal = "true";
            element.removeAttribute("target");
          } else {
            element.target = "_blank";
            element.rel = "noopener noreferrer";
          }
        }
      }
      Array.from(node.childNodes || []).forEach(child => element.append(copyNode(child)));
      return element;
    };
    Array.from(parsed.body.childNodes).forEach(node=>target.append(copyNode(node)));
    target.querySelectorAll("details.forum-spoiler").forEach(details=>{details.open=false;const summary=details.querySelector("summary");if(summary){summary.textContent="הצג תוכן מוסתר";details.addEventListener("toggle",()=>{summary.textContent=details.open?"הסתר תוכן":"הצג תוכן מוסתר";});}});
  }

  function insertAtCursor(textarea, value) {
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? start;
    textarea.setRangeText(value, start, end, "end");
    textarea.focus();
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function insertComposerFormat(textarea,before,after=before,placeholder="טקסט"){
    const start=Number.isInteger(textarea.selectionStart)?textarea.selectionStart:textarea.value.length,end=Number.isInteger(textarea.selectionEnd)?textarea.selectionEnd:start,selected=textarea.value.slice(start,end),inserted=selected||placeholder;
    textarea.setRangeText(before+inserted+after,start,end,"select");textarea.focus();textarea.setSelectionRange(start+before.length,start+before.length+inserted.length);textarea.dispatchEvent(new Event("input",{bubbles:true}));
  }
  function addComposerTools(form, textarea) {
    const draftContext = form.className || "composer";
    const draftKey = "otzaria-forum-draft:" + String(state.loggedInUser && state.loggedInUser.uid || "guest") + ":" + draftContext + ":" + String(state.currentTopic && state.currentTopic.tid || state.currentChatRoom || state.currentCategory && state.currentCategory.cid || "general");
    textarea.dataset.draftKey = draftKey;
    try { const draft = localStorage.getItem(draftKey); if (draft && !textarea.value) textarea.value = draft; } catch (_) {}
    const draftIndicator = document.createElement("span");
    draftIndicator.className = "draft-saved-indicator";
    draftIndicator.setAttribute("aria-live", "polite");
    textarea.addEventListener("input", () => { try { if (textarea.value) { localStorage.setItem(draftKey, textarea.value); draftIndicator.textContent = "טיוטה נשמרת אוטומטית"; } else { localStorage.removeItem(draftKey); draftIndicator.textContent = ""; } } catch (_) { draftIndicator.textContent = "שמירת טיוטה אינה זמינה"; } });
    const tools = document.createElement("div");
    tools.className = "composer-tools";
    textarea.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        if (typeof form.requestSubmit === "function") form.requestSubmit();
      }
    });
    const formattingToolbar=document.createElement("div");formattingToolbar.className="composer-format-toolbar";formattingToolbar.setAttribute("role","toolbar");formattingToolbar.setAttribute("aria-label","עיצוב טקסט");
    [
      ["B","מודגש","**","**","טקסט"],["I","נטוי","*","*","טקסט"],["U","קו תחתון","<u>","</u>","טקסט"],["S","קו חוצה","~~","~~","טקסט"],
      ["H","כותרת","### ","","כותרת"],["❞","ציטוט","> ","","טקסט מצוטט"],["•","רשימה","- ","","פריט"],["1.","רשימה ממוספרת","1. ","","פריט"],
      ["↗","קישור","[","](https://)","טקסט הקישור"],["▧","ספוילר","[spoiler]","[/spoiler]","טקסט מוסתר"],["</>","קוד","`","`","קוד"]
    ].forEach(([label,title,before,after,placeholder])=>{const button=makeButton(label,"composer-format-button",()=>insertComposerFormat(textarea,before,after,placeholder));button.title=title;button.setAttribute("aria-label",title);button.addEventListener("mousedown",event=>event.preventDefault());formattingToolbar.append(button);});
    const emojiButton = makeButton("😀 אימוג׳י", "secondary-button", () => {
      let picker = tools.querySelector(".emoji-picker");
      if (picker) { picker.remove(); return; }
      picker = document.createElement("div");
      picker.className = "emoji-picker";
      ["😀","😃","😄","😁","😊","🙂","😉","😍","🤔","😅","😂","🤣","🙃","😇","🙏","👍","👎","👏","🎉","❤️","💙","✨","🔥","💡","📌","✅","❓","❗"].forEach(emoji => {
        const choice = makeButton(emoji, "emoji-choice", () => { insertAtCursor(textarea, emoji); picker.remove(); });
        choice.setAttribute("aria-label", "הוספת " + emoji);
        picker.append(choice);
      });
      tools.append(picker);
    });
    const uploadButton = makeButton("צירוף קובץ", "secondary-button", () => showStatus("צירוף קבצים יופעל לאחר שתתווסף תמיכה בטוחה בגוף בינארי ב־SDK ובשרת הפורום. לא נשלח קובץ בצורה שעלולה לשבש אותו.", true));
    uploadButton.disabled = true;
    uploadButton.title = "ממתין לתמיכה בהעלאת קבצים בינאריים";
    const previewButton = makeButton("תצוגה מקדימה", "secondary-button composer-preview-toggle", () => {
      const opening = preview.hidden;
      preview.hidden = !opening;
      previewButton.setAttribute("aria-expanded", opening ? "true" : "false");
      previewButton.textContent = opening ? "חזרה לעריכה" : "תצוגה מקדימה";
      if (opening) updatePreview();
    });
    previewButton.setAttribute("aria-expanded", "false");
    const shortcutHint = document.createElement("span");
    shortcutHint.className = "composer-shortcut-hint";
    shortcutHint.textContent = "Ctrl+Enter לשליחה";
    const characterCounter = document.createElement("span");
    characterCounter.className = "composer-character-counter";
    const updateCharacterCounter = () => {
      const maximum = Number(textarea.maxLength);
      const current = textarea.value.length;
      characterCounter.textContent = maximum > 0
        ? current.toLocaleString("he-IL") + " / " + maximum.toLocaleString("he-IL")
        : current.toLocaleString("he-IL") + " תווים";
      characterCounter.classList.toggle("composer-character-limit", maximum > 0 && current >= maximum * 0.9);
    };
    updateCharacterCounter();
    textarea.addEventListener("input", updateCharacterCounter);
    const preview = document.createElement("section");
    preview.className = "composer-preview post-body";
    preview.hidden = true;
    preview.setAttribute("aria-label", "תצוגה מקדימה של ההודעה");
    const updatePreview = () => {
      preview.replaceChildren();
      if (!textarea.value.trim()) {
        const empty = document.createElement("p");
        empty.className = "composer-preview-empty";
        empty.textContent = "התצוגה המקדימה תופיע כאן לאחר כתיבת תוכן.";
        preview.append(empty);
        return;
      }
      renderRichContent(preview, textarea.value);
    };
    textarea.addEventListener("input", () => { if (!preview.hidden) updatePreview(); });
    tools.append(formattingToolbar,emojiButton,uploadButton,previewButton,characterCounter,shortcutHint,draftIndicator);
    form.append(tools, preview);
  }


  function createAvatar(user, size = "normal") {
    const wrapper = document.createElement("span");
    wrapper.className = "user-avatar" + (size === "small" ? " user-avatar-small" : "");
    const name = userName(user) || "משתמש";
    wrapper.setAttribute("aria-label", name);
    const userSlug=safeText(user&&(user.userslug||user.username));if(userSlug){wrapper.dataset.userSlug=userSlug;wrapper.title="פתיחת פרופיל "+name;}
    const imageUrl = avatarUrl(user);
    if (imageUrl) {
      const image = document.createElement("img");
      image.src = imageUrl;
      image.alt = "";
      image.loading = "lazy";
      image.referrerPolicy = "no-referrer";
      image.addEventListener("error", () => {
        wrapper.classList.add("avatar-fallback");
        image.remove();
        wrapper.textContent = name.trim().charAt(0) || "מ";
      }, { once: true });
      wrapper.append(image);
    } else {
      wrapper.classList.add("avatar-fallback");
      wrapper.textContent = name.trim().charAt(0) || "מ";
    }
    return wrapper;
  }

  function makeButton(label, className, onClick) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className || "secondary-button";
    button.textContent = label;
    button.addEventListener("click", onClick);
    return button;
  }

  function sectionHeading(title, subtitle) {
    const wrapper = document.createElement("div");
    wrapper.className = "section-heading";
    const text = document.createElement("div");
    const heading = document.createElement("h1");
    heading.textContent = title;
    text.append(heading);
    if (subtitle) {
      const description = document.createElement("p");
      description.textContent = subtitle;
      text.append(description);
    }
    wrapper.append(text);
    return wrapper;
  }

  function topicSlug(topic) {
    if (topic.slug) return safeText(topic.slug);
    const title = safeText(topic.titleRaw || topic.title || topic.name);
    return title.toLowerCase().trim().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "topic";
  }

  function openTopic(topic) {
    const tid = topic.tid || topic.topic_id || topic.id;
    if (!tid) {
      showStatus("לא נמצא מזהה דיון תקין בתשובת השרת.", true);
      return;
    }
    state.returnView = state.view === "topic" ? state.returnView : state.view;
    // NodeBB's unread topic object exposes bookmark as the next post index.
    // topic.index is only the topic's position in the unread list; teaser.index is the latest teaser.
    // NodeBB resolves the next unread post on the server; bookmark is not a post index here.
    const targetIndex = state.view === "unread" || topic.unread === true ? "unread" : 0;
    state.currentTopic = {
      tid: String(tid),
      slug: topicSlug(topic),
      title: safeText(topic.titleRaw || topic.title || topic.name),
      targetIndex
    };
    loadTopic(state.currentTopic);
  }

  async function refreshUnreadCount() {
    if (!state.loggedInUser) {
      state.unreadCount = null;
      updateUnreadBadge();
      return null;
    }
    try {
      const response = await requestRaw("/api/unread/total");
      if (!response.ok) throw new Error("HTTP " + response.status);
      const raw = response.text.trim();
      let count = Number(raw);
      if (!Number.isFinite(count)) {
        try {
          const parsed = JSON.parse(raw);
          count = Number(parsed.count ?? parsed.unreadCount ?? parsed.total);
        } catch (_) {}
      }
      if (!Number.isFinite(count) || count < 0) throw new Error("תשובת מונה לא תקינה");
      state.unreadCount = Math.floor(count);
      updateUnreadBadge();
      return state.unreadCount;
    } catch (error) {
      console.warn("[פורום אוצריא] unread total", error);
      return state.unreadCount;
    }
  }

  function setSidebarBadge(id, count, title) {
    const badge = $(id);
    if (!badge) return;
    const value = Number(count);
    const valid = Number.isFinite(value) && value > 0;
    badge.textContent = valid ? (value > 99 ? "99+" : String(Math.floor(value))) : "";
    badge.hidden = !valid;
    const button = badge.closest("button");
    if (button && title) button.setAttribute("aria-label", valid ? title + ": " + Math.floor(value) : title);
  }

  function updateUnreadBadge() {
    setSidebarBadge("sidebar-unread-count", state.unreadCount, "דיונים שלא נקראו");
  }

  function updateNotificationBadge() {
    setSidebarBadge("sidebar-notification-count", state.notificationUnreadCount, "התראות");
  }

  function updateChatBadge() {
    setSidebarBadge("sidebar-chat-count", state.chatUnreadCount, "הודעות אישיות שלא נקראו");
  }

  async function refreshSidebarBadges() {
    if (!state.loggedInUser || state.sidebarBadgeRefreshInFlight || document.hidden) return;
    state.sidebarBadgeRefreshInFlight = true;
    try {
      const tasks = await Promise.allSettled([
        refreshUnreadCount(),
        requestJson("/api/notifications"),
        requestJson("/api/v3/chats/?perPage=100")
      ]);
      const notifications = tasks[1];
      if (notifications.status === "fulfilled") {
        const data = notifications.value || {};
        const unreadNids = Array.isArray(data.unreadNids) ? data.unreadNids.length : null;
        const explicit = Number(data.unreadCount ?? data.unread_count);
        const items = Array.isArray(data.notifications) ? data.notifications : [];
        const count = unreadNids !== null ? unreadNids : Number.isFinite(explicit) ? explicit : items.filter(item => item && item.read !== true).length;
        const previousCount=state.notificationUnreadCount;
        state.notificationUnreadCount=Math.max(0,Number(count)||0);updateNotificationBadge();
        if(previousCount!==null&&state.notificationUnreadCount>previousCount){const newest=items.find(item=>item&&!item.read);showStatus(newest?"התראה חדשה: "+htmlToText(newest.bodyShort||"נוספה התראה לחשבונך."):"נוספו "+(state.notificationUnreadCount-previousCount)+" התראות חדשות.");}
      }
      const chats = tasks[2];
      if (chats.status === "fulfilled") {
        const payload = writeResponse(chats.value);
        const rooms = Array.isArray(payload) ? payload : payload.rooms || payload.chats || payload.results || [];
        const explicit = Number(payload && (payload.unreadCount ?? payload.unread_count ?? payload.unreadMessages));
        const roomCounts = rooms.map(room => Number(room && (room.unreadCount ?? room.unreadMessages ?? room.newMessages))).filter(Number.isFinite);
        const count = Number.isFinite(explicit) ? explicit : roomCounts.length ? roomCounts.reduce((sum, value) => sum + Math.max(0, value), 0) : rooms.filter(room => room && (room.unread === true || room.hasUnread === true)).length;
        state.chatUnreadCount = Math.max(0, count);
        updateChatBadge();
      }
    } finally {
      state.sidebarBadgeRefreshInFlight = false;
    }
  }

  async function loadUnread() {
    if (!state.loggedInUser) {
      showStatus("כדי לראות דיונים שלא נקראו יש להתחבר לחשבון הפורום.", false);
      $("login-dialog").showModal();
      return;
    }
    pushForumHistory("/unread");
    state.view = "unread";
    updateTabs();
    showStatus("");
    setLoading("טוען דיונים שלא נקראו…");
    const request = ++state.requestId;
    try {
      const [data] = await Promise.all([requestJson("/api/unread"), refreshUnreadCount()]);
      if (request !== state.requestId) return;
      state.lastData = data;
      const topics = normalizeTopics(data);
      const count = Number(data && (data.topicCount ?? (data.pagination && data.pagination.topicCount)));
      if (Number.isFinite(count)) {
        state.unreadCount = count;
        updateUnreadBadge();
      }
      renderTopics(topics, "דיונים שלא נקראו", true);
      $("connection-label").textContent = "מחובר לחשבון הפורום";
    } catch (error) {
      if (request !== state.requestId) return;
      showStatus("לא ניתן לטעון את רשימת הדיונים שלא נקראו: " + error.message, true);
      renderRetry("בדוק שההתחברות לחשבון עדיין בתוקף ונסה לרענן.");
    }
  }

  async function markTopicRead(tid) {
    if (!state.loggedInUser || !tid) return false;
    try {
      if (!state.csrfToken) {
        const config = await requestJson("/api/config");
        state.csrfToken = safeText(config.csrf_token || config.csrfToken || "");
      }
      if (!state.csrfToken) throw new Error("חסר אסימון אבטחה");
      const response = await requestRaw("/api/v3/topics/" + encodeURIComponent(tid) + "/read", {
        method: "PUT",
        headers: { "X-CSRF-Token": state.csrfToken, "Content-Type": "application/json" }
      });
      if (!response.ok) throw new Error("HTTP " + response.status);
      await refreshSidebarBadges();
      return true;
    } catch (error) {
      showStatus("הדיון נפתח, אך שרת הפורום לא אישר עדכון מצב הקריאה. " + error.message, true);
      return false;
    }
  }

  async function loadRecent() {
    pushForumHistory("/recent");
    state.view = "recent";
    updateTabs();
    showStatus("");
    setLoading("טוען את הדיונים האחרונים…");
    const request = ++state.requestId;
    try {
      const data = await requestJson("/api/recent");
      if (request !== state.requestId) return;
      state.lastData = data;
      renderTopics(normalizeTopics(data), "דיונים אחרונים");
      $("connection-label").textContent = "מחובר לנתוני הפורום";
    } catch (error) {
      if (request !== state.requestId) return;
      showStatus(error.message, true);
      renderRetry("לא ניתן לטעון את הדיונים כרגע.");
      $("connection-label").textContent = "החיבור לפורום נכשל";
    }
  }

  async function loadCategories() {
    pushForumHistory("/");
    state.view = "categories";
    updateTabs();
    showStatus("");
    setLoading("טוען קטגוריות…");
    const request = ++state.requestId;
    try {
      const data = await requestJson("/api/categories");
      if (request !== state.requestId) return;
      state.lastData = data;
      renderCategories(normalizeCategories(data));
      $("connection-label").textContent = "מחובר לנתוני הפורום";
    } catch (error) {
      if (request !== state.requestId) return;
      showStatus(error.message, true);
      renderRetry("לא ניתן לטעון את הקטגוריות כרגע.");
      $("connection-label").textContent = "החיבור לפורום נכשל";
    }
  }

  async function loadTopic(topic) {
    const postPath = topic.targetIndex === "unread" ? "unread" : Math.max(1, Number(topic.targetIndex || 1));
    pushForumHistory("/topic/" + encodeURIComponent(topic.tid) + "/" + encodeURIComponent(topic.slug || "") + "/" + postPath);
    state.view = "topic";
    updateTabs();
    showStatus("");
    setLoading("טוען את הדיון…");
    const request = ++state.requestId;
    try {
      const requestedIndex = topic.targetIndex === "unread" ? "unread" : Math.max(1, Number(topic.targetIndex || 1));
      const sortQuery = topic.sort ? "?sort=" + encodeURIComponent(topic.sort) : "";
      const data = await requestJson("/api/topic/" + encodeURIComponent(topic.tid) + "/" + encodeURIComponent(topic.slug) + "/" + requestedIndex + sortQuery);
      if (request !== state.requestId) return;
      renderTopic(data, topic);
      $("connection-label").textContent = "דיון מהפורום המקורי";
      // NodeBB's topic endpoint updates read state itself; avoid a second unconditional PUT.
    } catch (error) {
      if (request !== state.requestId) return;
      showStatus(error.message, true);
      renderRetry("לא ניתן לפתוח את הדיון.");
    }
  }

  function ensureSearchDialog(){let d=$("forum-search-dialog");if(d)return d;d=document.createElement("dialog");d.id="forum-search-dialog";d.className="forum-search-dialog";d.innerHTML='<form id="forum-search-form" class="forum-search-dialog-form"><div class="forum-search-title"><strong>חיפוש בפורום</strong><button type="button" class="icon-button" data-close>×</button></div><label for="search-input">מה ברצונך לחפש?</label><input id="search-input" type="search" placeholder="הקלד מילות חיפוש…" required><label for="search-scope-dialog">תחום החיפוש</label><select id="search-scope-dialog"><option value="forum">בדיונים ובהודעות</option><option value="users">במשתמשי הפורום</option></select><div class="forum-search-options"><label>חפש בתוך</label><select id="search-in-dialog"><option value="titlesposts">כותרות ותוכן</option><option value="titles">כותרות בלבד</option><option value="posts">תוכן הודעות בלבד</option><option value="bookmarks">סימניות</option></select><label>מיין לפי</label><select id="search-sort-dialog"><option value="relevance">רלוונטיות</option><option value="timestamp">תאריך</option><option value="votes">הצבעות</option><option value="topic.postcount">מספר תגובות</option><option value="topic.viewcount">מספר צפיות</option></select></div><div class="forum-search-actions"><button type="button" class="secondary-button" data-close>ביטול</button><button type="submit" class="primary-button"><i class="fa fa-search"></i> חיפוש</button></div></form>';d.querySelectorAll("[data-close]").forEach(b=>b.addEventListener("click",()=>d.close()));d.addEventListener("click",e=>{if(e.target===d)d.close();});d.querySelector("form").addEventListener("submit",e=>{e.preventDefault();const q=$("search-input").value.trim();if(!q)return;const scope=$("search-scope-dialog").value;state.searchIn=$("search-in-dialog").value;state.searchSort=$("search-sort-dialog").value;d.close();if(scope==="users")loadUsers(q,state.currentUserSection||"joindate");else searchForum(q);});document.body.append(d);return d;}
  function openSearchDialog(){const d=ensureSearchDialog();if(!d.open)d.showModal();$("search-input").focus();}

  async function searchForum(term, options = {}) {
    const query = term.trim();
    if (!query) return loadRecent();
    state.currentSearchTerm=query;
    if (options.in) state.searchIn = options.in;
    if (options.sort) state.searchSort = options.sort;
    if(options.direction)state.searchDirection=options.direction;
    if(options.perPage)state.searchPerPage=Number(options.perPage);
    state.searchPage = Number(options.page || 1);
    pushForumHistory("/search/" + encodeURIComponent(query));
    state.view = "search";
    updateTabs();
    showStatus("");
    setLoading("מחפש בפורום…");
    const request = ++state.requestId;
    try {
      const params = new URLSearchParams({ term: query, in: state.searchIn, sortBy: state.searchSort, sortDirection: options.direction||state.searchDirection||"desc", page: String(state.searchPage), itemsPerPage: String(options.perPage||state.searchPerPage||20) });
      const data = await requestJson("/api/search?" + params.toString());
      if (request !== state.requestId) return;
      state.searchPageCount = Math.max(1, Number(data.pageCount || data.pagination && data.pagination.pageCount || 1));
      renderSearchResults(data, query);
    } catch (error) {
      if (request !== state.requestId) return;
      showStatus(error.message, true);
      renderRetry("החיפוש לא הצליח.");
    }
  }

  function normalizeUsers(data) {
    if (Array.isArray(data)) return data;
    if (!data || typeof data !== "object") return [];
    return data.users || data.results || data.followers || data.following || data.data || [];
  }

  async function loadUsers(term = "", section = state.currentUserSection || "joindate") {
    state.currentUserSection = section;
    state.lastUserSearchTerm=term||"";
    state.userSearchBy=state.userSearchBy||"username";
    pushForumHistory("/users?section=" + encodeURIComponent(section) + (term ? "&term=" + encodeURIComponent(term) : ""));
    state.view = "users";
    updateTabs();
    showStatus("");
    setLoading("טוען את רשימת המשתמשים…");
    const request = ++state.requestId;
    try {
      let data;const endpoint=term?"/api/v3/users?query="+encodeURIComponent(term)+"&searchBy="+encodeURIComponent(state.userSearchBy||"username"):"/api/users?section="+encodeURIComponent(section);try{data=await requestJson(endpoint);}catch(error){if(!term)throw error;data=await requestJson("/api/users?section="+encodeURIComponent(section)+"&term="+encodeURIComponent(term));}
      if (request !== state.requestId) return;
      renderUsers(normalizeUsers(data), data.userCount, term, section);
      $("connection-label").textContent = "רשימת המשתמשים מהפורום המקורי";
    } catch (error) {
      if (request !== state.requestId) return;
      showStatus(error.message, true);
      renderRetry("לא ניתן לטעון את רשימת המשתמשים.");
    }
  }

  function renderUsers(users, count, term, section = "joindate") {
    const container = document.createElement("div");
    container.append(sectionHeading("משתמשי הפורום", count ? Number(count).toLocaleString("he-IL") + " משתמשים" : "חיפוש משתמשים בפורום המקורי"));
    const sectionSelect = document.createElement("select"); sectionSelect.className = "user-section-filter"; sectionSelect.setAttribute("aria-label", "מיון וסינון משתמשים");
    [["joindate","הצטרפו לאחרונה"],["online","מחוברים כעת"],["sort-posts","לפי מספר הודעות"],["sort-reputation","לפי מוניטין"]].forEach(([value,label]) => { const option=document.createElement("option"); option.value=value; option.textContent=label; sectionSelect.append(option); });
    sectionSelect.value = section;
    sectionSelect.addEventListener("change", () => loadUsers(term || "", sectionSelect.value));
    const searchBy=document.createElement("select");searchBy.className="user-search-by";searchBy.setAttribute("aria-label","חפש משתמש לפי");[["username","שם משתמש"],["fullname","שם מלא"]].forEach(([v,l])=>{const o=document.createElement("option");o.value=v;o.textContent=l;searchBy.append(o);});searchBy.value=state.userSearchBy||"username";searchBy.addEventListener("change",()=>{state.userSearchBy=searchBy.value;if(term)loadUsers(term,sectionSelect.value);});
    const filters=document.createElement("div");filters.className="user-filter-bar";filters.append(sectionSelect,searchBy);container.append(filters);
    const list = document.createElement("div");
    list.className = "user-list";
    if (!users.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = term ? "לא נמצאו משתמשים התואמים לחיפוש." : "לא נמצאו משתמשים להצגה.";
      list.append(empty);
    }
    users.forEach((user) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className="user-card forum-user-hover-target";
      button.dataset.userSlug=safeText(user.userslug||user.username);
      const details = document.createElement("span");
      details.className = "user-card-details";
      const name = document.createElement("strong");
      name.textContent = userName(user) || "משתמש";
      const meta = document.createElement("span");
      meta.className = "user-card-meta";
      const parts = [];
      if (user.postcount !== undefined) parts.push(Number(user.postcount).toLocaleString("he-IL") + " הודעות");
      if (user.reputation !== undefined) parts.push("מוניטין " + Number(user.reputation).toLocaleString("he-IL"));
      if (user.status) parts.push(user.status === "online" ? "מחובר" : "לא מחובר");
      meta.textContent = parts.join(" · ");
      details.append(name, meta);
      button.append(createAvatar(user), details);
      button.addEventListener("click", () => loadUserProfile(user.userslug || user.username));
      list.append(button);
    });
    container.append(list);
    $("forum-content").replaceChildren(container);
  }

  async function loadUserProfile(userslug) {
    if (!userslug) return;
    pushForumHistory("/user/" + encodeURIComponent(userslug));
    state.view = "user";
    state.currentUser = userslug;
    updateTabs();
    showStatus("");
    setLoading("טוען פרופיל משתמש…");
    const request = ++state.requestId;
    try {
      const data = await requestJson("/api/user/" + encodeURIComponent(userslug));
      if (request !== state.requestId) return;
      renderUserProfile(data.user || data);
    } catch (error) {
      if (request !== state.requestId) return;
      showStatus(error.message, true);
      renderRetry("לא ניתן לטעון את פרופיל המשתמש.");
    }
  }

  async function loadUserConnections(slug,kind){const title=kind==="followers"?"עוקבים אחר המשתמש":"משתמשים שהמשתמש עוקב אחריהם";state.view="user-connections";updateTabs();setLoading("טוען "+title+"…");const request=++state.requestId;try{const data=await requestJson("/api/user/"+encodeURIComponent(slug)+"/"+kind);if(request!==state.requestId)return;const users=normalizeUsers(data),container=document.createElement("div");container.append(sectionHeading(title,users.length+" משתמשים"),makeButton("חזרה לפרופיל","secondary-button back-button",()=>loadUserProfile(slug)));const list=document.createElement("div");list.className="user-list";if(!users.length){const empty=document.createElement("div");empty.className="empty-state";empty.textContent="לא נמצאו משתמשים להצגה.";list.append(empty);}users.forEach(u=>{const b=document.createElement("button");b.type="button";b.className="user-card forum-user-hover-target";b.dataset.userSlug=safeText(u.userslug||u.username);const d=document.createElement("span");d.className="user-card-details";const n=document.createElement("strong");n.textContent=userName(u)||"משתמש";d.append(n);b.append(createAvatar(u),d);b.addEventListener("click",()=>loadUserProfile(u.userslug||u.username));list.append(b);});container.append(list);$("forum-content").replaceChildren(container);}catch(error){if(request!==state.requestId)return;showStatus("לא ניתן לטעון את הרשימה: "+error.message,true);renderRetry("רשימת המשתמשים אינה זמינה.");}}

  function renderUserProfile(user) {
    const container = document.createElement("div");
    const back = makeButton("חזרה לרשימת המשתמשים", "secondary-button back-button", () => loadUsers(state.lastUserSearchTerm||""));
    container.append(back);
    const card = document.createElement("section");
    card.className = "profile-card";
    const header = document.createElement("div");
    header.className = "profile-heading";
    const avatar = createAvatar(user);
    avatar.classList.add("profile-avatar");
    const identity = document.createElement("div");
    const name = document.createElement("h1");
    name.textContent = userName(user) || "משתמש";
    const username = document.createElement("p");
    username.textContent = user.username ? "@" + user.username : "";
    identity.append(name, username);
    const presence = user.online === true || user.status === "online" ? "מחובר כעת" : user.online === false || user.status === "offline" ? "לא מחובר" : "";
    if (presence) { const status = document.createElement("p"); status.className = "profile-presence" + (presence === "מחובר כעת" ? " is-online" : ""); status.textContent = presence; identity.append(status); }
    header.append(avatar, identity);
    card.append(header);
    const stats = document.createElement("div");
    stats.className = "profile-stats";
    [["הודעות", user.postcount], ["דיונים", user.topiccount], ["מוניטין", user.reputation]].forEach(([label, value]) => {
      if (value === undefined || value === null) return;
      const item = document.createElement("div");
      const strong = document.createElement("strong");
      strong.textContent = Number(value).toLocaleString("he-IL");
      const caption = document.createElement("span");
      caption.textContent = label;
      item.append(strong, caption);
      stats.append(item);
    });
    card.append(stats);
    const relations=document.createElement("div");relations.className="profile-relations";relations.append(makeButton("עוקבים אחריו"+(Number(user.followerCount||0)?" · "+Number(user.followerCount).toLocaleString("he-IL"):""),"secondary-button",()=>loadUserConnections(user.userslug||user.username,"followers")),makeButton("במעקב אחריהם"+(Number(user.followingCount||0)?" · "+Number(user.followingCount).toLocaleString("he-IL"):""),"secondary-button",()=>loadUserConnections(user.userslug||user.username,"following")));card.append(relations);
    const joined = user.joindateISO || user.joindate;
    if (joined) {
      const joinedText = document.createElement("p");
      joinedText.className = "profile-muted";
      const date = typeof joined === "number" ? new Date(joined) : new Date(joined);
      joinedText.textContent = "הצטרפות לפורום: " + (Number.isNaN(date.getTime()) ? safeText(joined) : date.toLocaleDateString("he-IL"));
      card.append(joinedText);
    }
    container.append(card);
    const actions = document.createElement("div");
    actions.className = "topic-actions";
    actions.append(makeButton("דיונים של המשתמש", "secondary-button", () => loadUserActivity(user.userslug, "topics")));
    actions.append(makeButton("הודעות של המשתמש", "secondary-button", () => loadUserActivity(user.userslug, "posts")));
    if (state.loggedInUser && Number(user.uid) && Number(user.uid) !== Number(state.loggedInUser.uid)) {
      const followUserButton = makeButton(user.isFollowing ? "הפסק מעקב אחר המשתמש" : "עקוב אחר המשתמש", "secondary-button", async () => {
        followUserButton.disabled = true;
        try {
          await writeJson("/api/v3/users/" + encodeURIComponent(user.uid) + "/follow", user.isFollowing ? "DELETE" : "PUT", {});
          user.isFollowing = !user.isFollowing;
          followUserButton.textContent = user.isFollowing ? "הפסק מעקב אחר המשתמש" : "עקוב אחר המשתמש";
          showStatus(user.isFollowing ? "התחלת לעקוב אחר המשתמש." : "המעקב אחר המשתמש הופסק.", false);
        } catch (error) { followUserButton.disabled = false; showStatus("לא ניתן לעדכן מעקב אחר המשתמש: " + error.message, true); }
      });
      actions.append(followUserButton);
      actions.append(makeButton("פתיחת צ׳אט פרטי", "primary-button", () => startChatWithUser(user)));
    }
    actions.append(makeButton("פתיחת פרופיל באתר", "secondary-button", () => openExternal("/user/" + encodeURIComponent(user.userslug || user.username))));
    container.append(actions);
    $("forum-content").replaceChildren(container);
  }

  function renderUserPosts(data, userslug) {
    const posts = Array.isArray(data.posts) ? data.posts : Array.isArray(data) ? data : [];
    const container = document.createElement("div");
    container.append(sectionHeading("הודעות של " + userslug, posts.length + " הודעות בעמוד זה"));
    const list = document.createElement("div");
    list.className = "post-list";
    posts.forEach((post) => {
      const card = document.createElement("article");
      card.className = "post-card";
      const postIndex = Number(post.index || post.indexInTopic || 0);
      if (postIndex > 0) {
        card.dataset.postIndex = String(postIndex);
        card.id = "forum-post-" + postIndex;
      }
      const meta = document.createElement("div");
      meta.className = "post-meta";
      const author = post.user || { username: userslug };
      meta.append(createAvatar(author, "small"));
      const authorName = document.createElement("strong");
      authorName.textContent = userName(author) || userslug;
      meta.append(authorName);
      const body = document.createElement("div");
      body.className = "post-body";
      renderRichContent(body, post.content || post.rawContent || post.teaser || "");
      card.append(meta, body);
      const tid = post.tid || post.topic && post.topic.tid;
      if (tid) {
        const open = makeButton("פתיחה בהודעה הזאת", "secondary-button", () => openTopic({
          ...(post.topic || {}),
          tid,
          title: post.topicTitle || post.topic && post.topic.title || "דיון",
          targetIndex: postIndex > 0 ? postIndex : Number(post.topic && post.topic.targetIndex || 0)
        }));
        card.append(open);
      }
      list.append(card);
    });
    if (!posts.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "לא נמצאו הודעות להצגה.";
      list.append(empty);
    }
    container.append(list);
    $("forum-content").replaceChildren(container);
  }

  async function loadUserActivity(userslug, kind) {
    if (!userslug) return;
    state.view = "user-activity";
    showStatus("");
    setLoading("טוען " + (kind === "topics" ? "דיונים" : "הודעות") + " של המשתמש…");
    const request = ++state.requestId;
    try {
      const data = await requestJson("/api/user/" + encodeURIComponent(userslug) + "/" + kind);
      if (request !== state.requestId) return;
      if (kind === "topics") renderTopics(normalizeTopics(data), "דיונים של " + userslug);
      else renderUserPosts(data, userslug);
    } catch (error) {
      if (request !== state.requestId) return;
      showStatus(error.message, true);
      renderRetry("לא ניתן לטעון את פעילות המשתמש.");
    }
  }

  async function loadPopular() {
    state.view = "popular";
    updateTabs();
    showStatus("");
    setLoading("טוען דיונים פופולריים…");
    const request = ++state.requestId;
    try {
      const data = await requestJson("/api/popular");
      if (request !== state.requestId) return;
      renderTopics(normalizeTopics(data), "דיונים פופולריים");
    } catch (error) {
      if (request !== state.requestId) return;
      showStatus(error.message, true);
      renderRetry("לא ניתן לטעון דיונים פופולריים.");
    }
  }

  async function loadTags() {
    state.view = "tags";
    updateTabs();
    showStatus("");
    setLoading("טוען תגיות…");
    const request = ++state.requestId;
    try {
      const data = await requestJson("/api/tags");
      if (request !== state.requestId) return;
      const tags = Array.isArray(data.tags) ? data.tags : [];
      const container = document.createElement("div");
      container.append(sectionHeading("תגיות", "נושאים שתויגו בפורום."));
      const list = document.createElement("div");
      list.className = "tag-list";
      tags.forEach((tag) => {
        const button = makeButton("# " + safeText(tag.value || tag.name || tag.label), "tag-button", () => loadTagTopics(tag.value || tag.name || tag.label));
        if (tag.score !== undefined || tag.topic_count !== undefined || tag.count !== undefined) {
          const count = document.createElement("span");
          count.textContent = String(tag.score || tag.topic_count || tag.count || "");
          button.append(count);
        }
        list.append(button);
      });
      if (!tags.length) {
        const empty = document.createElement("div");
        empty.className = "empty-state";
        empty.textContent = "לא נמצאו תגיות.";
        list.append(empty);
      }
      container.append(list);
      $("forum-content").replaceChildren(container);
    } catch (error) {
      if (request !== state.requestId) return;
      showStatus(error.message, true);
      renderRetry("לא ניתן לטעון תגיות.");
    }
  }

  async function loadTagTopics(tag) {
    if (!tag) return;
    pushForumHistory("/tag/" + encodeURIComponent(tag));
    state.currentTag = tag;
    state.view = "tag";
    showStatus("");
    setLoading("טוען דיונים לפי תגית…");
    const request = ++state.requestId;
    try {
      const data = await requestJson("/api/tags/" + encodeURIComponent(tag));
      if (request !== state.requestId) return;
      renderTopics(normalizeTopics(data), "דיונים עם התגית " + tag);
    } catch (error) {
      if (request !== state.requestId) return;
      showStatus(error.message, true);
      renderRetry("לא ניתן לטעון דיונים לפי תגית.");
    }
  }

  async function loadGroupProfile(slug) {
    if (!slug) return;
    pushForumHistory("/groups/" + encodeURIComponent(slug));
    state.view = "group";
    state.currentGroup = slug;
    updateTabs(); showStatus(""); setLoading("טוען פרטי קבוצה…");
    const request = ++state.requestId;
    try {
      const data = await requestJson("/api/groups/" + encodeURIComponent(slug));
      if (request !== state.requestId) return;
      const group = data.group || data;
      const container = document.createElement("div");
      container.append(makeButton("חזרה לקבוצות", "secondary-button back-button", loadGroups));
      const title = group.displayName || group.name || data.title || slug;
      container.append(sectionHeading(title, htmlToText(group.description || "פרטי הקבוצה בפורום המקורי.")));
      const stats = document.createElement("div"); stats.className = "profile-stats";
      [["חברים", group.memberCount],["הודעות", group.postCount],["דיונים", group.topicCount]].forEach(([label,value]) => {
        if (value === undefined || value === null) return;
        const item=document.createElement("div"), strong=document.createElement("strong"), caption=document.createElement("span");
        strong.textContent=Number(value).toLocaleString("he-IL"); caption.textContent=label; item.append(strong,caption); stats.append(item);
      });
      if (stats.children.length) container.append(stats);
      container.append(makeButton("הצגת חברי הקבוצה", "primary-button", () => loadGroupMembers(slug)));
      const posts = data.posts && (data.posts.posts || data.posts);
      if (Array.isArray(posts) && posts.length) {
        const list=document.createElement("div"); list.className="post-list";
        posts.forEach(post => { const card=document.createElement("article"); card.className="post-card"; const meta=document.createElement("strong"); meta.textContent=userName(post.user)||"משתמש"; const body=document.createElement("div"); body.className="post-body"; renderRichContent(body,post.content||post.rawContent||""); card.append(meta,body); list.append(card); });
        container.append(sectionHeading("הודעות הקבוצה"),list);
      }
      $("forum-content").replaceChildren(container);
    } catch(error) { if(request!==state.requestId)return; showStatus("לא ניתן לטעון את פרטי הקבוצה: "+error.message,true); renderRetry("לא ניתן לטעון את הקבוצה."); }
  }

  async function loadGroupMembers(slug) {
    if (!slug) return;
    state.view = "group-members"; state.currentGroup = slug; updateTabs(); showStatus(""); setLoading("טוען חברי קבוצה…");
    const request=++state.requestId;
    try {
      const data=await requestJson("/api/groups/"+encodeURIComponent(slug)+"/members");
      if(request!==state.requestId)return;
      const users=normalizeUsers(data);
      const container=document.createElement("div");
      container.append(makeButton("חזרה לקבוצה", "secondary-button back-button", () => loadGroupProfile(slug)));
      container.append(sectionHeading("חברי הקבוצה", users.length+" חברים"));
      const list=document.createElement("div"); list.className="user-list";
      users.forEach(user=>{const button=makeButton(userName(user)||"משתמש","user-card",()=>loadUserProfile(user.userslug||user.username));list.append(button);});
      if(!users.length){const empty=document.createElement("div");empty.className="empty-state";empty.textContent="לא נמצאו חברים להצגה.";list.append(empty);}
      container.append(list); $("forum-content").replaceChildren(container);
    } catch(error){if(request!==state.requestId)return;showStatus("לא ניתן לטעון את חברי הקבוצה: "+error.message,true);renderRetry("לא ניתן לטעון חברי קבוצה.");}
  }

  async function loadGroups() {
    state.view = "groups";
    updateTabs();
    showStatus("");
    setLoading("טוען קבוצות…");
    const request = ++state.requestId;
    try {
      const data = await requestJson("/api/groups");
      if (request !== state.requestId) return;
      const groups = Array.isArray(data.groups) ? data.groups : [];
      const container = document.createElement("div");
      container.append(sectionHeading("קבוצות משתמשים", "קבוצות המשתמשים המופיעות בפורום."));
      const list = document.createElement("div");
      list.className = "group-list";
      groups.filter((group) => !group.hidden).forEach((group) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "group-card";
        const name = document.createElement("strong");
        name.textContent = safeText(group.displayName || group.name);
        const description = document.createElement("span");
        description.textContent = htmlToText(group.description || "");
        const members = document.createElement("small");
        members.textContent = Number(group.memberCount || 0).toLocaleString("he-IL") + " חברים";
        button.append(name, description, members);
        button.addEventListener("click", () => loadGroupProfile(group.slug || group.nameEncoded || group.name));
        list.append(button);
      });
      if (!list.children.length) {
        const empty = document.createElement("div");
        empty.className = "empty-state";
        empty.textContent = "לא נמצאו קבוצות ציבוריות להצגה.";
        list.append(empty);
      }
      container.append(list);
      $("forum-content").replaceChildren(container);
    } catch (error) {
      if (request !== state.requestId) return;
      showStatus(error.message, true);
      renderRetry("לא ניתן לטעון קבוצות.");
    }
  }

  function ensureSidebarPreviewDialog() {
    let dialog = $("forum-preview-dialog");
    if (dialog) return dialog;
    dialog = document.createElement("dialog");
    dialog.id = "forum-preview-dialog";
    dialog.className = "forum-preview-dialog";
    dialog.innerHTML = '<div class="forum-preview-shell"><div class="forum-preview-heading"><h2 id="forum-preview-title">עדכונים</h2><button type="button" class="icon-button" data-preview-close aria-label="סגירה">×</button></div><div class="forum-preview-list" id="forum-preview-list"></div><div class="forum-preview-actions" id="forum-preview-actions"></div></div>';
    dialog.querySelector("[data-preview-close]").addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", event => { if (event.target === dialog) dialog.close(); });
    document.body.append(dialog);
    return dialog;
  }

  async function openSidebarPreview(kind) {
    if (!state.loggedInUser) { $("login-dialog").showModal(); return; }
    const dialog = ensureSidebarPreviewDialog();
    const title = $("forum-preview-title"), list = $("forum-preview-list"), actions = $("forum-preview-actions");
    title.textContent = kind === "notifications" ? "התראות אחרונות" : "צ׳אטים אחרונים";
    list.replaceChildren(); actions.replaceChildren();
    const loading = document.createElement("div"); loading.className = "forum-preview-empty"; loading.textContent = "טוען…"; list.append(loading);
    if (!dialog.open) dialog.showModal();
    try {
      if (kind === "notifications") return loadNotifications();
    if (kind === "notifications") {
        const data = await requestJson("/api/notifications");
        const items = (Array.isArray(data.notifications) ? data.notifications : []).slice(0, 12);
        list.replaceChildren();
        if (!items.length) { const empty=document.createElement("div");empty.className="forum-preview-empty";empty.textContent="אין התראות להצגה.";list.append(empty); }
        items.forEach(item => {
          const button=document.createElement("button");button.type="button";button.className="notification-card"+(item.read?"":" notification-unread");
          if(item.user)button.append(createAvatar(item.user,"small"));
          const content=document.createElement("span");content.className="notification-content";
          const body=document.createElement("strong");body.textContent=htmlToText(item.bodyShort||"התראה מהפורום");
          const date=document.createElement("small");date.textContent=item.datetimeISO?new Date(item.datetimeISO).toLocaleString("he-IL"):"";
          content.append(body,date);button.append(content);
          button.addEventListener("click",async()=>{if(!item.read&&item.nid){try{await writeJson("/api/v3/notifications/"+encodeURIComponent(item.nid)+"/read","PUT",{});item.read=true;}catch(error){showStatus("לא ניתן לסמן את ההתראה כנקראה: "+error.message,true);return;}}dialog.close();if(item.path)openNotificationTarget(item.path);else loadNotifications();});
          list.append(button);
        });
        const unread=items.filter(x=>!x.read&&x.nid);
        const mark=makeButton("סימון הכול כנקרא","secondary-button",async()=>{mark.disabled=true;try{for(const item of unread)await writeJson("/api/v3/notifications/"+encodeURIComponent(item.nid)+"/read","PUT",{});showStatus("כל ההתראות שנטענו סומנו כנקראו.",false);dialog.close();await refreshUnreadCount();}catch(error){mark.disabled=false;showStatus("לא ניתן לסמן את כל ההתראות: "+error.message,true);}});
        actions.append(mark,makeButton("פתיחת דף ההתראות","primary-button",()=>{dialog.close();loadNotifications();}));
        state.notificationUnreadCount = unread.length; updateNotificationBadge();
      } else {
        const raw=await requestJson("/api/v3/chats/?perPage=50"),data=writeResponse(raw);
        const rooms=Array.isArray(data)?data:data.rooms||data.chats||data.results||[];
        const unread=rooms.filter(room=>room.unread===true||Number(room.unreadCount||0)>0);
        list.replaceChildren();
        if(!rooms.length){const empty=document.createElement("div");empty.className="forum-preview-empty";empty.textContent="אין שיחות להצגה.";list.append(empty);}
        rooms.slice(0,12).forEach(room=>{const id=room.roomId||room.id;if(!id)return;const button=document.createElement("button");button.type="button";button.className="chat-room-card"+(room.unread?" chat-room-unread":"");const name=document.createElement("strong");name.textContent=safeText(room.roomName||room.usernames||(room.users||[]).map(userName).filter(Boolean).join(", ")||"שיחה פרטית");const preview=document.createElement("span");preview.textContent=htmlToText(room.teaser&&room.teaser.content||room.lastMessage&&room.lastMessage.content||"פתיחת השיחה");const meta=document.createElement("span");meta.className="chat-room-meta";meta.textContent=room.unread?"הודעות שלא נקראו":Number(room.messageCount||0).toLocaleString("he-IL")+" הודעות";button.append(name,preview,meta);button.addEventListener("click",()=>{dialog.close();openChatRoom(id);});list.append(button);});
        const mark=makeButton("סימון כל השיחות כנקראו","secondary-button",async()=>{mark.disabled=true;try{for(const room of unread){const id=room.roomId||room.id;if(id)await writeJson("/api/v3/chats/"+encodeURIComponent(id)+"/state","DELETE",{});}showStatus("השיחות שלא נקראו סומנו כנקראו.",false);dialog.close();await refreshUnreadCount();}catch(error){mark.disabled=false;showStatus("לא ניתן לסמן את כל השיחות: "+error.message,true);}});
        actions.append(mark,makeButton("פתיחת דף הצ׳אטים","primary-button",()=>{dialog.close();loadChats();}));
        state.chatUnreadCount = unread.reduce((sum, room) => sum + Math.max(0, Number(room.unreadCount || room.unreadMessages || (room.unread ? 1 : 0))), 0); updateChatBadge();
      }
    } catch(error) {
      list.replaceChildren();const empty=document.createElement("div");empty.className="forum-preview-empty";empty.textContent="לא ניתן לטעון כרגע: "+error.message;list.append(empty);
      actions.replaceChildren(makeButton(kind==="notifications"?"פתיחת דף ההתראות":"פתיחת דף הצ׳אטים","primary-button",()=>{dialog.close();kind==="notifications"?loadNotifications():loadChats();}));
    }
  }

  async function loadNotifications() {
    state.view = "notifications";
    updateTabs();
    showStatus("");
    if (!state.loggedInUser) {
      const container = document.createElement("div");
      container.className = "empty-state";
      container.append(document.createTextNode("כדי לצפות בהתראות האישיות יש להתחבר לחשבון הפורום."));
      container.append(makeButton("כניסה לחשבון", "primary-button", () => $("login-dialog").showModal()));
      $("forum-content").replaceChildren(container);
      return;
    }
    setLoading("טוען התראות…");
    const request = ++state.requestId;
    try {
      const data = await requestJson("/api/notifications");
      if (request !== state.requestId) return;
      const items = Array.isArray(data.notifications) ? data.notifications : [];
      const container = document.createElement("div");
      container.append(sectionHeading("התראות", data.unreadNids ? data.unreadNids.length + " התראות שלא נקראו" : ""));
      const filter = document.createElement("select");
      filter.className = "notification-filter"; filter.setAttribute("aria-label", "סינון התראות");
      [["all","כל ההתראות"],["unread","לא נקראו"],["read","נקראו"]].forEach(([value,label]) => { const option=document.createElement("option"); option.value=value; option.textContent=label; filter.append(option); });
      const list = document.createElement("div");
      list.className = "notification-list";
      items.forEach((item) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "notification-card" + (item.read ? "" : " notification-unread");
        if (item.user) button.append(createAvatar(item.user, "small"));
        const content = document.createElement("span");
        content.className = "notification-content";
        const body = document.createElement("strong");
        body.textContent = htmlToText(item.bodyShort || "התראה מהפורום");
        const date = document.createElement("small");
        date.textContent = item.datetimeISO ? new Date(item.datetimeISO).toLocaleString("he-IL") : "";
        content.append(body, date);
        button.append(content);
        button.dataset.read = item.read ? "true" : "false";
        button.addEventListener("click", async () => {
          if (!item.read && item.nid && state.loggedInUser) {
            try {
              await writeJson("/api/v3/notifications/" + encodeURIComponent(item.nid) + "/read", "PUT", {});
              item.read = true;
              button.dataset.read = "true";
              button.classList.remove("notification-unread");
            } catch (error) {
              showStatus("לא ניתן לסמן את ההתראה כנקראה: " + error.message, true);
              return;
            }
          }
          if (item.path) openNotificationTarget(item.path);
          else showStatus("להתראה הזאת לא צורף קישור ליעד.", true);
        });
        list.append(button);
      });
      filter.addEventListener("change", () => Array.from(list.children).forEach(card => { card.hidden = filter.value === "unread" ? card.dataset.read !== "false" : filter.value === "read" ? card.dataset.read !== "true" : false; }));
      container.append(filter);
      if (!items.length) {
        const empty = document.createElement("div");
        empty.className = "empty-state";
        empty.textContent = "אין התראות להצגה.";
        list.append(empty);
      }
      container.append(list);
      $("forum-content").replaceChildren(container);
    } catch (error) {
      if (request !== state.requestId) return;
      showStatus(error.message, true);
      renderRetry("לא ניתן לטעון התראות. ייתכן שההתחברות פגה.");
    }
  }

  async function loadChats() {
    if (!state.loggedInUser) {
      $("login-dialog").showModal();
      showStatus("יש להתחבר כדי להשתמש בצ׳אטים הפרטיים.", false);
      return;
    }
    state.view = "chats";
    updateTabs();
    showStatus("");
    setLoading("טוען שיחות פרטיות…");
    const request = ++state.requestId;
    try {
      const raw = await requestJson("/api/v3/chats/?perPage=50");
      if (request !== state.requestId) return;
      const data = writeResponse(raw);
      const rooms = Array.isArray(data) ? data : data.rooms || data.chats || data.results || [];
      renderChats(rooms);
      $("connection-label").textContent = "השיחות הפרטיות בחשבון שלך";
    } catch (error) {
      if (request !== state.requestId) return;
      showStatus("לא ניתן לטעון את הצ׳אטים: " + error.message, true);
      renderRetry("בדוק שהחשבון מחובר ושמערכת הצ׳אט זמינה בפורום.");
    }
  }

  function renderChats(rooms) {
    const container = document.createElement("div");
    container.append(sectionHeading("צ׳אטים פרטיים", "השיחות מסונכרנות עם חשבון הפורום המקורי."));
    const search = document.createElement("input");
    search.type = "search"; search.className = "chat-room-search"; search.placeholder = "חיפוש בשיחות…"; search.setAttribute("aria-label", "חיפוש בשיחות");
    const list = document.createElement("div");
    list.className = "chat-room-list";
    if (!rooms.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "עדיין אין שיחות להצגה. אפשר לפתוח שיחה מתוך פרופיל של משתמש.";
      list.append(empty);
    }
    const unreadRooms = rooms.filter(room => room.unread === true || Number(room.unreadCount || 0) > 0).length;
    const unreadBadge = $("chat-unread-count");
    if (unreadBadge) { unreadBadge.textContent = unreadRooms ? String(unreadRooms) : ""; unreadBadge.hidden = unreadRooms === 0; }
    rooms.forEach((room) => {
      const id = room.roomId || room.id;
      if (!id) return;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "chat-room-card" + (room.unread ? " chat-room-unread" : "");
      const title = document.createElement("strong");
      title.textContent = safeText(room.roomName || room.usernames || (room.users || []).map(userName).filter(Boolean).join(", ") || "שיחה פרטית");
      const preview = document.createElement("span");
      preview.textContent = htmlToText(room.teaser && room.teaser.content || room.lastMessage && room.lastMessage.content || "פתיחת השיחה");
      const meta = document.createElement("span");
      meta.className = "chat-room-meta";
      meta.textContent = room.unread ? "הודעות שלא נקראו" : Number(room.messageCount || 0).toLocaleString("he-IL") + " הודעות";
      button.append(title, preview, meta);
      button.addEventListener("click", () => openChatRoom(id));
      list.append(button);
    });
    search.addEventListener("input", () => { const term = search.value.trim().toLocaleLowerCase(); Array.from(list.children).forEach(card => { card.hidden = !!term && !card.textContent.toLocaleLowerCase().includes(term); }); });
    container.insertBefore(search, list);
    container.append(list);
    $("forum-content").replaceChildren(container);
  }

  async function startChatWithUser(user) {
    if (!state.loggedInUser) { $("login-dialog").showModal(); return; }
    const uid = Number(user && user.uid);
    if (!Number.isFinite(uid) || uid <= 0 || uid === Number(state.loggedInUser.uid)) {
      showStatus("לא נמצא מזהה משתמש תקין לפתיחת שיחה.", true);
      return;
    }
    try {
      const result = await writeJson("/api/v3/chats/", "POST", { uids: [uid] });
      const roomId = result.roomId || result.id || result.room && result.room.roomId;
      if (!roomId) throw new Error("השרת לא החזיר מזהה שיחה.");
      await openChatRoom(roomId);
    } catch (error) {
      showStatus("לא ניתן לפתוח צ׳אט עם המשתמש: " + error.message, true);
    }
  }

  async function openChatRoom(roomId) {
    if (!state.loggedInUser) { $("login-dialog").showModal(); return; }
    pushForumHistory("/chat/" + encodeURIComponent(roomId));
    state.view = "chat-room";
    state.currentChatRoom = String(roomId);
    updateTabs();
    showStatus("");
    setLoading("טוען הודעות…");
    const request = ++state.requestId;
    try {
      const [roomRaw, messagesRaw] = await Promise.all([
        requestJson("/api/v3/chats/" + encodeURIComponent(roomId)),
        requestJson("/api/v3/chats/" + encodeURIComponent(roomId) + "/messages?start=0")
      ]);
      if (request !== state.requestId) return;
      const room = writeResponse(roomRaw) || {};
      const messageData = writeResponse(messagesRaw) || {};
      const messages = Array.isArray(messageData) ? messageData : messageData.messages || room.messages || [];
      state.lastChatMessageSignature = chatMessageSignature(messages);
      renderChatRoom(room, messages);
    } catch (error) {
      if (request !== state.requestId) return;
      showStatus("לא ניתן לטעון את השיחה: " + error.message, true);
      renderRetry("נסה לרענן את השיחה. ייתכן שאין לחשבון הרשאה לחדר זה.");
    }
  }

  function chatMessageSignature(messages) {
    return (Array.isArray(messages) ? messages : []).map(message =>
      String(message.messageId || message.mid || message.timestamp || "") + ":" +
      String(message.edited || message.content || message.message || "").slice(0, 160)
    ).join("|");
  }

  async function refreshChatRoomSilently() {
    if (state.view !== "chat-room" || !state.currentChatRoom || state.chatRefreshInFlight || document.hidden || isBlocked()) return;
    state.chatRefreshInFlight = true;
    try {
      const roomId = state.currentChatRoom;
      const [roomRaw, messagesRaw] = await Promise.all([
        requestJson("/api/v3/chats/" + encodeURIComponent(roomId)),
        requestJson("/api/v3/chats/" + encodeURIComponent(roomId) + "/messages?start=0")
      ]);
      if (state.view !== "chat-room" || state.currentChatRoom !== roomId) return;
      const room = writeResponse(roomRaw) || {};
      const payload = writeResponse(messagesRaw) || {};
      const messages = Array.isArray(payload) ? payload : payload.messages || room.messages || [];
      const signature = chatMessageSignature(messages);
      if (signature === state.lastChatMessageSignature) return;
      const content = $("forum-content");
      const wasNearBottom = content.scrollHeight - content.scrollTop - content.clientHeight < 100;
      const previousTop = content.scrollTop;
      state.lastChatMessageSignature = signature;
      renderChatRoom(room, messages);
      requestAnimationFrame(() => {
        const updated = $("forum-content");
        updated.scrollTop = wasNearBottom ? updated.scrollHeight : previousTop;
      });
      showStatus("השיחה עודכנה.", false);
    } catch (error) {
      console.warn("[פורום אוצריא] chat refresh", error);
    } finally {
      state.chatRefreshInFlight = false;
    }
  }

  function renderChatRoom(room, messages) {
    const container = document.createElement("div");
    container.append(makeButton("חזרה לשיחות", "secondary-button back-button", loadChats));
    const participants = Array.isArray(room.users) ? room.users.map(userName).filter(Boolean) : [];
    const participantLine = participants.length ? "משתתפים: " + participants.join(" · ") : "הודעות פרטיות בחשבון הפורום.";
    container.append(sectionHeading(room.usernames || room.roomName || "שיחה פרטית", participantLine));
    const messageSearch = document.createElement("input");
    messageSearch.type = "search"; messageSearch.className = "chat-room-search"; messageSearch.placeholder = "חיפוש בהודעות השיחה…"; messageSearch.setAttribute("aria-label", "חיפוש בהודעות השיחה");
    const list = document.createElement("div");
    list.className = "chat-message-list";
    messages.forEach((message) => {
      const item = document.createElement("article");
      item.className = "chat-message" + (Number(message.fromuid) === Number(state.loggedInUser.uid) ? " chat-message-self" : "");
      const meta = document.createElement("div");
      meta.className = "chat-message-meta";
      meta.append(createAvatar(message.fromUser || {}, "small"));
      const author = document.createElement("strong");
      author.textContent = userName(message.fromUser) || "משתמש";
      const date = document.createElement("time");
      const timestamp = Number(message.timestamp);
      date.textContent = Number.isFinite(timestamp) && timestamp > 0 ? new Date(timestamp).toLocaleString("he-IL") : "";
      meta.append(author, date);
      const body = document.createElement("div");
      body.className = "chat-message-body";
      renderRichContent(body, message.content || message.message || "");
      item.append(meta, body);
      if (Number(message.fromuid) === Number(state.loggedInUser.uid) && (message.readAt || message.read || message.seen)) {
        const readState = document.createElement("small"); readState.className = "chat-message-read-state"; readState.textContent = "נקרא"; item.append(readState);
      }
      const messageId = message.messageId || message.mid;
      const messageActions = document.createElement("div");
      messageActions.className = "chat-message-actions";
      if (messageId && state.loggedInUser && !message.deleted) {
        const replyMessageButton = makeButton("השב", "secondary-button chat-message-action", () => {
          const composer = container.querySelector(".chat-compose-form textarea");
          if (!composer) {
            showStatus("עורך ההודעה עדיין אינו זמין.", true);
            return;
          }
          const quoted = htmlToText(message.content || message.message || "").trim();
          if (quoted) insertAtCursor(composer, (composer.value.trim() ? "\n\n" : "") + "> " + (userName(message.fromUser) || "משתמש") + ": " + quoted.split("\n").join("\n> ") + "\n\n");
          composer.focus();
        });
        messageActions.append(replyMessageButton);
        const isOwnMessage = message.isOwner === true || Number(message.fromuid) === Number(state.loggedInUser.uid);
        if (isOwnMessage) {
          const editMessageButton = makeButton("עריכה", "secondary-button chat-message-action", async () => {
            if (item.querySelector(".chat-message-edit-form")) return;
            editMessageButton.disabled = true;
            try {
              const raw = writeResponse(await requestJson("/api/v3/chats/" + encodeURIComponent(state.currentChatRoom) + "/messages/" + encodeURIComponent(messageId) + "/raw")) || {};
              const form = document.createElement("form");
              form.className = "chat-message-edit-form";
              const editor = document.createElement("textarea");
              editor.rows = 3;
              editor.maxLength = 2000;
              editor.required = true;
              editor.value = String(raw.content || "");
              const actions = document.createElement("div");
              actions.className = "post-edit-actions";
              const save = document.createElement("button");
              save.type = "submit";
              save.className = "primary-button";
              save.textContent = "שמירת שינויים";
              const cancel = makeButton("ביטול", "secondary-button", () => {
                form.remove();
                body.hidden = false;
                messageActions.hidden = false;
              });
              actions.append(save, cancel);
              form.append(editor, actions);
              body.hidden = true;
              messageActions.hidden = true;
              item.append(form);
              editor.focus();
              form.addEventListener("submit", async event => {
                event.preventDefault();
                const content = editor.value.trim();
                if (!content) return;
                save.disabled = true;
                try {
                  await writeJson("/api/v3/chats/" + encodeURIComponent(state.currentChatRoom) + "/messages/" + encodeURIComponent(messageId), "PUT", { message: content });
                  await openChatRoom(state.currentChatRoom);
                } catch (error) {
                  save.disabled = false;
                  showStatus("לא ניתן לערוך את הודעת הצ׳אט: " + error.message, true);
                }
              });
            } catch (error) {
              showStatus("לא ניתן לפתוח את עורך ההודעה: " + error.message, true);
            } finally {
              editMessageButton.disabled = false;
            }
          });
          const deleteMessageButton = makeButton("מחיקה", "secondary-button chat-message-action", async () => {
            if (!window.confirm("למחוק את הודעת הצ׳אט הזאת?")) return;
            deleteMessageButton.disabled = true;
            try {
              await writeJson("/api/v3/chats/" + encodeURIComponent(state.currentChatRoom) + "/messages/" + encodeURIComponent(messageId) + "/state", "DELETE", {});
              await openChatRoom(state.currentChatRoom);
            } catch (error) {
              deleteMessageButton.disabled = false;
              showStatus("לא ניתן למחוק את הודעת הצ׳אט: " + error.message, true);
            }
          });
          messageActions.append(editMessageButton, deleteMessageButton);
        }
      }
      if (messageActions.childElementCount) item.append(messageActions);
      list.append(item);
    });
    if (!messages.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "אין עדיין הודעות בשיחה. אפשר לשלוח את ההודעה הראשונה."; list.append(empty);
    }
    messageSearch.addEventListener("input", () => { const term = messageSearch.value.trim().toLocaleLowerCase(); Array.from(list.children).forEach(item => { item.hidden = !!term && !item.textContent.toLocaleLowerCase().includes(term); }); });
    container.append(messageSearch, list);
    if (messages.length) {
      requestAnimationFrame(() => {
        const lastMessage = list.lastElementChild;
        if (lastMessage && lastMessage.scrollIntoView) lastMessage.scrollIntoView({ block: "end", behavior: "auto" });
      });
    }
    if (room.canReply === false) {
      const hint = document.createElement("p"); hint.className = "empty-state"; hint.textContent = "לא ניתן לשלוח הודעות בחדר זה."; container.append(hint);
    } else {
      const form = document.createElement("form"); form.className = "chat-compose-form";
      const input = document.createElement("textarea"); input.rows = 2; input.maxLength = Number(room.maximumChatMessageLength || 2000); input.required = true; input.placeholder = "כתיבת הודעה…";
      const submit = document.createElement("button"); submit.type = "submit"; submit.className = "primary-button"; submit.textContent = "שליחה";
      addComposerTools(form, input);
      form.append(input, submit);
      form.addEventListener("submit", async (event) => {
        event.preventDefault(); const message = input.value.trim(); if (!message) return;
        submit.disabled = true; submit.textContent = "שולח…";
        try {
          await writeJson("/api/v3/chats/" + encodeURIComponent(state.currentChatRoom), "POST", { message });
          clearComposerDraft(input);
          await openChatRoom(state.currentChatRoom);
        } catch (error) {
          showStatus("לא ניתן לשלוח הודעה: " + error.message, true); submit.disabled = false; submit.textContent = "שליחה";
        }
      });
      container.append(form);
    }
    $("forum-content").replaceChildren(container);
  }

  function updateTabs() {
    document.querySelectorAll("[data-forum-view]").forEach(button => {
      const v = button.dataset.forumView;
      const active = (v === "categories" && state.view === "categories") ||
        (v === "unread" && state.view === "unread") ||
        (v === "recent" && state.view === "recent") ||
        (v === "popular" && state.view === "popular") ||
        (v === "tags" && (state.view === "tags" || state.view === "tag")) ||
        (v === "guides" && state.view === "guides") ||
        (v === "terms" && state.view === "terms") ||
        (v === "unsolved" && state.view === "unsolved") ||
        (v === "drafts" && state.view === "drafts") ||
        (v === "users" && (state.view === "users" || state.view === "user" || state.view === "user-activity")) ||
        (v === "groups" && state.view === "groups") ||
        (v === "notifications" && state.view === "notifications") ||
        (v === "chats" && (state.view === "chats" || state.view === "chat-room")) ||
        (v === "account" && state.view === "user");
      button.classList.toggle("active", active);
    });
  }

  function renderRetry(message) {
    const wrapper = document.createElement("div");
    wrapper.className = "empty-state";
    const text = document.createElement("p");
    text.textContent = message;
    wrapper.append(text, makeButton("ניסיון חוזר", "secondary-button", refreshCurrent));
    $("forum-content").replaceChildren(wrapper);
  }

  function renderTopics(topics, title, unreadOnly = false) {
    const container = document.createElement("div");
    container.append(sectionHeading(title, "הנתונים נטענים ישירות מהפורום המקורי."));
    if (state.view === "category" && state.currentCategory) renderCategoryControls(container);
    if (state.view === "category" && state.currentCategory && state.loggedInUser) {
      const createButton = makeButton("דיון חדש", "primary-button new-topic-trigger", () => {
        if (container.querySelector(".new-topic-form")) return;
        const form = document.createElement("form");
        form.className = "new-topic-form";
        const formTitle = document.createElement("h2");
        formTitle.textContent = "פתיחת דיון חדש";
        const titleInput = document.createElement("input");
        titleInput.type = "text";
        titleInput.maxLength = 255;
        titleInput.required = true;
        titleInput.placeholder = "כותרת הדיון";
        const tagsInput = document.createElement("input");
        tagsInput.type = "text";
        tagsInput.placeholder = "תגיות, מופרדות בפסיקים (לא חובה)";
        const contentInput = document.createElement("textarea");
        contentInput.rows = 6;
        contentInput.maxLength = 20000;
        contentInput.required = true;
        contentInput.placeholder = "תוכן ההודעה הראשונה";
        const actions = document.createElement("div");
        actions.className = "new-topic-actions";
        const submit = document.createElement("button");
        submit.type = "submit";
        submit.className = "primary-button";
        submit.textContent = "פרסום הדיון";
        const cancel = makeButton("ביטול", "secondary-button", () => form.remove());
        actions.append(submit, cancel);
        form.append(formTitle, titleInput, tagsInput, contentInput);
        addComposerTools(form, contentInput);
        form.append(actions);
        container.insertBefore(form, container.querySelector(".topic-list") || null);
        titleInput.focus();
        form.addEventListener("submit", async event => {
          event.preventDefault();
          const title = titleInput.value.trim();
          const content = contentInput.value.trim();
          if (!title || !content) return;
          submit.disabled = true;
          submit.textContent = "מפרסם…";
          try {
            const tags = tagsInput.value.split(",").map(tag => tag.trim()).filter(Boolean).slice(0, 5);
            const created = await writeJson("/api/v3/topics/", "POST", {
              cid: Number(state.currentCategory.cid),
              title,
              content,
              tags
            });
            const newTopic = created && (created.topic || created);
            clearComposerDraft(contentInput);
            showStatus("הדיון פורסם בהצלחה.", false);
            if (newTopic && newTopic.tid) {
              openTopic({ tid: newTopic.tid, slug: newTopic.slug || "", title: newTopic.title || title });
            } else {
              loadCategory(state.currentCategory.cid, state.currentCategory.slug, state.currentCategory.name);
            }
          } catch (error) {
            submit.disabled = false;
            submit.textContent = "פרסום הדיון";
            showStatus("לא ניתן לפרסם את הדיון: " + error.message, true);
          }
        });
      });
      container.append(createButton);
    }
    const list = document.createElement("div");
    list.className = "topic-list";
    if (!topics.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "לא נמצאו דיונים להצגה.";
      list.append(empty);
    }
    topics.forEach((topic) => {
      const button = document.createElement("button");
      button.type = "button";
      const hasUnread=topic.unread===true||Number(topic.unreadCount||topic.newPostCount||topic.unreadPosts||0)>0||Boolean(topic.teaser&&topic.teaser.unread===true);
      button.className = "topic-card" + (hasUnread ? " topic-unread" : " topic-read");
      const authorUser = topic.user || topic.teaser && topic.teaser.user || topic.lastpost && topic.lastpost.user || {};
      const authorRow = document.createElement("span");
      authorRow.className = "topic-author-row";
      const authorName = document.createElement("span");
      authorName.className = "topic-author-name forum-user-link";
      authorName.textContent = userName(authorUser) || "משתמש הפורום";
      authorName.dataset.userSlug=safeText(authorUser.userslug||authorUser.username);
      authorName.setAttribute("role","link");authorName.tabIndex=authorName.dataset.userSlug?0:-1;
      authorRow.append(authorName);

      const details = document.createElement("span");
      details.className = "topic-card-main";
      const titleNode = document.createElement("span");
      titleNode.className = "topic-title";
      titleNode.textContent = safeText(topic.title || topic.titleRaw || "דיון ללא כותרת");
      if (hasUnread || unreadOnly) {
        const unreadMark = document.createElement("span");
        unreadMark.className = "topic-unread-mark";
        unreadMark.textContent = "לא נקרא";
        titleNode.append(unreadMark);
      }
      const meta = document.createElement("span");
      meta.className = "topic-meta";
      const category = topic.category && (topic.category.name || topic.category);
      const replies = topic.postcount !== undefined ? Math.max(0, Number(topic.postcount) - 1) + " תגובות" : "";
      const views = topic.viewcount !== undefined ? Number(topic.viewcount).toLocaleString("he-IL") + " צפיות" : "";
      const votes = topic.votes !== undefined ? Number(topic.votes).toLocaleString("he-IL") + " הצבעות" : "";
      const latestPost = topic.teaser || topic.lastpost || topic.lastPost || {};
      const latestDate = formatForumDate(latestPost.timestamp, latestPost.timestampISO) ||
        formatForumDate(topic.lastposttime, topic.lastposttimeISO);
      [category, replies, views, votes, latestDate].filter(Boolean).forEach((value) => {
        const item = document.createElement("span");
        item.textContent = safeText(value);
        meta.append(item);
      });
      details.append(titleNode, meta);
      button.append(createAvatar(authorUser), details, authorRow);
      const excerpt = htmlToText(topic.teaser || topic.content || topic.mainPost && topic.mainPost.content);
      if (excerpt) {
        const preview = document.createElement("span");
        preview.className = "topic-excerpt";
        preview.textContent = excerpt.slice(0, 240);
        button.append(preview);
      }
      button.addEventListener("click", () => openTopic(topic));
      list.append(button);
    });
    container.append(list);
    if (state.view === "category" && state.currentCategory && state.currentCategory.hasMore) {
      const moreButton = makeButton("טעינת דיונים נוספים", "secondary-button category-load-more", () => loadMoreCategoryTopics(moreButton));
      container.append(moreButton);
    }
    $("forum-content").replaceChildren(container);
  }

  function renderCategories(categories) {
    const container = document.createElement("div");
    container.append(sectionHeading("קטגוריות", "חיפוש וסינון בקטגוריות הפורום."));
    const controls = document.createElement("div");
    controls.className = "categories-filter-toolbar";
    const search = document.createElement("input");
    search.type = "search";
    search.className = "categories-filter-search";
    search.placeholder = "חיפוש קטגוריה או תיאור…";
    search.setAttribute("aria-label", "חיפוש קטגוריות");
    const filter = document.createElement("select");
    filter.className = "categories-filter-select";
    filter.setAttribute("aria-label", "סינון קטגוריות");
    [["all", "כל הקטגוריות"], ["unread", "עם דיונים שלא נקראו"], ["watched", "במעקב"], ["ignored", "בהתעלמות"]].forEach(([value, label]) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      if ((value === "watched" || value === "ignored") && !state.loggedInUser) option.disabled = true;
      filter.append(option);
    });
    controls.append(search, filter);
    container.append(controls);
    const summary = document.createElement("div");
    summary.className = "categories-filter-summary";
    summary.setAttribute("aria-live", "polite");
    container.append(summary);
    const list = document.createElement("div");
    list.className = "category-list";
    container.append(list);
    const flatten = (items, depth = 0, output = []) => {
      (Array.isArray(items) ? items : []).forEach(category => {
        output.push({ category, depth });
        flatten(category.children, depth + 1, output);
      });
      return output;
    };
    const all = flatten(categories);
    const draw = () => {
      const term = search.value.trim().toLocaleLowerCase();
      const mode = filter.value;
      list.replaceChildren();
      let shown = 0;
      all.forEach(({ category, depth }) => {
        const nameText = safeText(category.name || category.label || "קטגוריה");
        const descriptionText = htmlToText(category.description || "");
        if (term && !(nameText + " " + descriptionText).toLocaleLowerCase().includes(term)) return;
        if (mode === "unread" && category.unread !== true) return;
        if (mode === "watched" && category.isWatched !== true) return;
        if (mode === "ignored" && category.isIgnored !== true) return;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "category-card";
        button.style.marginInlineStart = Math.min(depth, 3) * 12 + "px";
        const name = document.createElement("span");
        name.className = "category-name";
        name.textContent = nameText;
        button.append(name);
        if (descriptionText) {
          const description = document.createElement("span");
          description.className = "category-description";
          description.textContent = descriptionText;
          button.append(description);
        }
        const stats = document.createElement("span");
        stats.className = "category-stats";
        const topicCount = Number(category.topic_count ?? category.topicCount ?? 0);
        const postCount = Number(category.post_count ?? category.postCount ?? 0);
        const parts = [];
        if (topicCount) parts.push(topicCount.toLocaleString("he-IL") + " נושאים");
        if (postCount) parts.push(postCount.toLocaleString("he-IL") + " הודעות");
        if (category.unread === true) parts.push("יש דיונים שלא נקראו");
        if (category.isWatched === true) parts.push("במעקב");
        if (category.isIgnored === true) parts.push("בהתעלמות");
        stats.textContent = parts.join(" · ");
        if (parts.length) button.append(stats);
        const teaser = category.teaser || category.lastpost || category.lastPost;
        if (teaser) {
          const latest = document.createElement("span");
          latest.className = "category-latest";
          const latestUser = teaser.user && (teaser.user.displayname || teaser.user.username);
          latest.textContent = [teaser.title || teaser.content || teaser.topic_title || "", latestUser ? "מאת " + latestUser : ""].filter(Boolean).join(" · ").replace(/\\s+/g, " ").slice(0, 180);
          if (latest.textContent) button.append(latest);
        }
        const cid = category.cid || category.category_id || category.id;
        button.addEventListener("click", () => {
          if (cid) loadCategory(cid, category.slug || topicSlug(category), nameText);
        });
        list.append(button);
        shown += 1;
      });
      summary.textContent = "מוצגות " + shown.toLocaleString("he-IL") + " מתוך " + all.length.toLocaleString("he-IL") + " קטגוריות";
      if (!shown) {
        const empty = document.createElement("div");
        empty.className = "empty-state";
        empty.textContent = "לא נמצאו קטגוריות התואמות לסינון.";
        list.append(empty);
      }
    };
    search.addEventListener("input", draw);
    filter.addEventListener("change", draw);
    draw();
    $("forum-content").replaceChildren(container);
  }

  async function loadCategory(cid, slug, name, sort) {
    pushForumHistory("/category/" + encodeURIComponent(cid) + "/" + encodeURIComponent(slug || ""));
    state.view = "category";
    const previous = state.currentCategory || {};
    state.currentCategory = {
      cid: String(cid),
      slug: String(slug || ""),
      name: name || previous.name || "דיוני הקטגוריה",
      sort: sort || previous.sort || "recently_replied",
      topics: [],
      nextStart: null,
      hasMore: false,
      loadingMore: false,
      meta: null
    };
    updateTabs();
    showStatus("");
    setLoading("טוען דיוני קטגוריה…");
    const request = ++state.requestId;
    try {
      const query = "?sort=" + encodeURIComponent(state.currentCategory.sort);
      const data = await requestJson("/api/category/" + encodeURIComponent(cid) + "/" + encodeURIComponent(slug || "") + "/1" + query);
      if (request !== state.requestId) return;
      const category = state.currentCategory;
      category.meta = data;
      category.topics = normalizeTopics(data);
      if(state.loggedInUser){try{const unreadData=await requestJson("/api/unread");const unreadIds=new Set(normalizeTopics(unreadData).map(item=>String(item.tid||item.topic_id||item.id||"")));category.topics.forEach(item=>{const id=String(item.tid||item.topic_id||item.id||"");if(id&&unreadIds.has(id))item.unread=true;});}catch(_){console.info("[פורום אוצריא] לא ניתן להשלים סימון דיונים שלא נקראו בקטגוריה.");}}
      category.topics.forEach(item=>{if(Number(item.unreadCount||item.newPostCount||item.unreadPosts||0)>0||item.unread===true||(item.teaser&&item.teaser.unread===true))item.unread=true;});
      const nextStart = Number(data && data.nextStart);
      category.nextStart = Number.isFinite(nextStart) && nextStart > 0 ? nextStart : null;
      const total = Number(data && (data.topic_count ?? data.topicCount ?? data.totalTopicCount));
      category.hasMore = category.nextStart !== null && (!Number.isFinite(total) || category.nextStart < total);
      renderTopics(category.topics, category.name);
    } catch (error) {
      if (request !== state.requestId) return;
      showStatus(error.message, true);
      renderRetry("לא ניתן לטעון את דיוני הקטגוריה.");
    }
  }

  async function loadMoreCategoryTopics(button) {
    const category = state.currentCategory;
    if (!category || !category.nextStart || category.loadingMore) return;
    category.loadingMore = true;
    if (button) {
      button.disabled = true;
      button.textContent = "טוען דיונים נוספים…";
    }
    try {
      const path = "/api/v3/categories/" + encodeURIComponent(category.cid) + "/topics?after=" +
        encodeURIComponent(category.nextStart) + "&categoryTopicSort=" + encodeURIComponent(category.sort || "recently_replied");
      const response = await requestJson(path);
      const page = writeResponse(response);
      const incoming = normalizeTopics(page);
      const known = new Set(category.topics.map(topic => String(topic.tid || topic.topic_id || topic.id || "")));
      incoming.forEach(topic => {
        const id = String(topic.tid || topic.topic_id || topic.id || "");
        if (!id || !known.has(id)) {
          category.topics.push(topic);
          if (id) known.add(id);
        }
      });
      const nextStart = Number(page && page.nextStart);
      category.nextStart = Number.isFinite(nextStart) && nextStart > category.nextStart ? nextStart : null;
      const total = Number(category.meta && (category.meta.topic_count ?? category.meta.topicCount ?? category.meta.totalTopicCount));
      category.hasMore = category.nextStart !== null &&
        (!Number.isFinite(total) || category.nextStart < total) && incoming.length > 0;
      category.loadingMore = false;
      renderTopics(category.topics, category.name);
    } catch (error) {
      category.loadingMore = false;
      if (button) {
        button.disabled = false;
        button.textContent = "טעינת דיונים נוספים";
      }
      showStatus("לא ניתן לטעון דיונים נוספים: " + error.message, true);
    }
  }

  function renderCategoryControls(container) {
    const category = state.currentCategory;
    if (!category) return;
    const toolbar = document.createElement("div");
    toolbar.className = "category-toolbar";
    const sortLabel = document.createElement("label");
    sortLabel.className = "category-sort-label";
    sortLabel.textContent = "מיון דיונים";
    const sortSelect = document.createElement("select");
    sortSelect.className = "category-sort-select";
    [
      ["recently_replied", "התגובות האחרונות"],
      ["recently_created", "הדיונים החדשים"],
      ["most_posts", "הכי הרבה תגובות"],
      ["most_votes", "הכי הרבה הצבעות"],
      ["most_views", "הכי נצפים"]
    ].forEach(([value, label]) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      sortSelect.append(option);
    });
    sortSelect.value = category.sort || "recently_replied";
    sortSelect.addEventListener("change", () => loadCategory(category.cid, category.slug, category.name, sortSelect.value));
    toolbar.append(sortLabel, sortSelect);

    if (state.loggedInUser) {
      const meta = category.meta || {};
      const watchState = meta.isIgnored ? "ignoring" : (meta.isWatched || meta.isTracked ? "watching" : "notwatching");
      const watchButton = makeButton(
        watchState === "watching" ? "הפסק מעקב" : "עקוב אחר הקטגוריה",
        "secondary-button",
        async () => {
          watchButton.disabled = true;
          try {
            const nextState = watchState === "watching" ? "notwatching" : "watching";
            await writeJson("/api/v3/categories/" + encodeURIComponent(category.cid) + "/watch", "PUT", { state: nextState });
            await loadCategory(category.cid, category.slug, category.name, category.sort);
          } catch (error) {
            watchButton.disabled = false;
            showStatus("לא ניתן לשנות את מצב המעקב בקטגוריה: " + error.message, true);
          }
        }
      );
      const ignoreButton = makeButton(
        watchState === "ignoring" ? "הפסק התעלמות" : "התעלם מהקטגוריה",
        "secondary-button",
        async () => {
          ignoreButton.disabled = true;
          try {
            const nextState = watchState === "ignoring" ? "notwatching" : "ignoring";
            await writeJson("/api/v3/categories/" + encodeURIComponent(category.cid) + "/watch", "PUT", { state: nextState });
            await loadCategory(category.cid, category.slug, category.name, category.sort);
          } catch (error) {
            ignoreButton.disabled = false;
            showStatus("לא ניתן לשנות את מצב ההתעלמות בקטגוריה: " + error.message, true);
          }
        }
      );
      toolbar.append(watchButton, ignoreButton);
    }
    container.append(toolbar);
  }

  function renderSearchResults(data, query) {
    const posts = normalizeTopics(data);
    const topics = [];
    const seen = new Set();
    posts.forEach((post) => {
      const topic = post.topic || post;
      const tid = topic.tid || topic.topic_id || post.tid;
      if (tid && !seen.has(String(tid))) { seen.add(String(tid)); topics.push(topic); }
    });
    renderTopics(topics, "תוצאות חיפוש: " + query);
    const toolbar = document.createElement("div"); toolbar.className = "search-advanced-toolbar";
    const inSelect = document.createElement("select"); inSelect.setAttribute("aria-label", "תחום החיפוש");
    [["titlesposts","כותרות ותוכן"],["titles","כותרות בלבד"],["posts","תוכן הודעות בלבד"],["bookmarks","סימניות"]].forEach(([value,label]) => { const option=document.createElement("option"); option.value=value; option.textContent=label; inSelect.append(option); });
    inSelect.value = state.searchIn;
    inSelect.addEventListener("change", () => searchForum(query,{in:inSelect.value,page:1}));
    const sortSelect = document.createElement("select"); sortSelect.setAttribute("aria-label", "מיון תוצאות");
    [["relevance","רלוונטיות"],["timestamp","תאריך"],["votes","הצבעות"],["topic.postcount","מספר תגובות"],["topic.viewcount","מספר צפיות"],["topic.title","כותרת"]].forEach(([value,label]) => { const option=document.createElement("option"); option.value=value; option.textContent=label; sortSelect.append(option); });
    sortSelect.value=state.searchSort;
    sortSelect.addEventListener("change",()=>searchForum(query,{sort:sortSelect.value,page:1}));
    const direction=document.createElement("select");direction.setAttribute("aria-label","כיוון המיון");[["desc","יורד"],["asc","עולה"]].forEach(([v,l])=>{const o=document.createElement("option");o.value=v;o.textContent=l;direction.append(o);});direction.value=state.searchDirection||"desc";direction.addEventListener("change",()=>searchForum(query,{direction:direction.value,page:1}));
    const perPage=document.createElement("select");perPage.setAttribute("aria-label","תוצאות בעמוד");[[20,"20 תוצאות"],[40,"40 תוצאות"],[80,"80 תוצאות"]].forEach(([v,l])=>{const o=document.createElement("option");o.value=String(v);o.textContent=l;perPage.append(o);});perPage.value=String(state.searchPerPage||20);perPage.addEventListener("change",()=>searchForum(query,{perPage:Number(perPage.value),page:1}));
    toolbar.append(inSelect,sortSelect,direction,perPage);
    if(state.searchPageCount>1){
      const pageInfo=document.createElement("span"); pageInfo.textContent="עמוד "+state.searchPage+" מתוך "+state.searchPageCount;
      const previous=makeButton("הקודם","secondary-button",()=>searchForum(query,{page:Math.max(1,state.searchPage-1)})); previous.disabled=state.searchPage<=1;
      const next=makeButton("הבא","secondary-button",()=>searchForum(query,{page:Math.min(state.searchPageCount,state.searchPage+1)})); next.disabled=state.searchPage>=state.searchPageCount;
      toolbar.append(previous,pageInfo,next);
    }
    $("forum-content").insertBefore(toolbar,$("forum-content").firstChild);
    if (!topics.length) showStatus("החיפוש הסתיים, אך לא נמצאו דיונים תואמים.");
  }

  function askForumConfirmation(title,message){return new Promise(resolve=>{let d=$("forum-confirm-dialog");if(!d){d=document.createElement("dialog");d.id="forum-confirm-dialog";d.className="forum-confirm-dialog";d.innerHTML='<div class="forum-confirm-body"><strong id="forum-confirm-title"></strong><p id="forum-confirm-message"></p><div class="forum-confirm-actions"><button type="button" class="secondary-button" data-no>ביטול</button><button type="button" class="primary-button" data-yes>אישור</button></div></div>';document.body.append(d);} $("forum-confirm-title").textContent=title;$("forum-confirm-message").textContent=message;const yes=d.querySelector("[data-yes]"),no=d.querySelector("[data-no]");const finish=v=>{if(d.open)d.close();yes.removeEventListener("click",onYes);no.removeEventListener("click",onNo);resolve(v);};const onYes=()=>finish(true),onNo=()=>finish(false);yes.addEventListener("click",onYes);no.addEventListener("click",onNo);d.addEventListener("cancel",()=>finish(false),{once:true});d.showModal();});}
  function voterArray(data,kind){const p=data&&data.post||data&&data.response&&data.response.post||data||{},keys=kind==="up"?["upvoters","upVoters","upvoteUsers","upvotedBy"]:["downvoters","downVoters","downvoteUsers","downvotedBy"];for(const k of keys)if(Array.isArray(p[k]))return p[k];const v=p.votes||{},n=kind==="up"?v.up||v.upvotes:v.down||v.downvotes;if(Array.isArray(n))return n;if(n&&Array.isArray(n.users))return n.users;return [];}
  function ensureVoterDialog(){let d=$("forum-voters-dialog");if(d)return d;d=document.createElement("dialog");d.id="forum-voters-dialog";d.className="forum-preview-dialog";d.innerHTML='<div class="forum-preview-shell"><div class="forum-preview-heading"><h2 id="voters-title">מצביעים</h2><button type="button" class="icon-button">×</button></div><div class="forum-preview-list" id="voters-list"></div></div>';d.querySelector("button").addEventListener("click",()=>d.close());document.body.append(d);return d;}
  async function showVoters(pid,kind,post,canDown){if(kind==="down"&&!canDown)return;const d=ensureVoterDialog(),list=$("voters-list");$("voters-title").textContent=kind==="up"?"מי אהב את ההודעה?":"מי סימן דיסלייק?";list.textContent="טוען…";d.showModal();try{let users=voterArray(post,kind);if(!users.length){const response=await requestJson("/api/v3/posts/"+encodeURIComponent(pid));users=voterArray(writeResponse(response),kind);}list.replaceChildren();if(!users.length){const empty=document.createElement("div");empty.className="forum-preview-empty";empty.textContent="שרת הפורום אינו מחזיר כרגע את רשימת המצביעים.";list.append(empty);return;}users.forEach(u=>{const row=document.createElement("div");row.className="voter-row";row.append(createAvatar(u,"small"));const name=document.createElement("strong");name.textContent=userName(u)||"משתמש";row.append(name);list.append(row);});}catch(e){list.textContent="לא ניתן לטעון מצביעים: "+e.message;}}
  async function castVote(pid,kind,wasVoted,fallback){if(!state.loggedInUser){$("login-dialog").showModal();return;}const label=kind==="up"?"לייק":"דיסלייק";if(!await askForumConfirmation("אישור "+label,"האם אתה בטוח שברצונך לתת "+label+"?"))return;try{await writeJson("/api/v3/posts/"+encodeURIComponent(pid)+"/vote","PUT",{delta:wasVoted?0:kind==="up"?1:-1});await loadTopic(fallback);}catch(e){showStatus("לא ניתן לעדכן הצבעה: "+e.message,true);}}

  function renderTopic(data, fallback) {
    const topic = data && data.topic ? data.topic : data || {};
    const container = document.createElement("div");
    container.className="topic-view";
    const back = makeButton("חזרה לרשימה", "secondary-button back-button", () => {
      if (state.returnView === "categories") loadCategories();
      else if (state.returnView === "category" && state.currentCategory) loadCategory(state.currentCategory.cid, state.currentCategory.slug, state.currentCategory.name, state.currentCategory.sort);
      else if (state.returnView === "unread") loadUnread();
      else loadRecent();
    });
    container.append(back);
    const header = document.createElement("div");
    header.className = "topic-header";
    const heading = document.createElement("h1");
    heading.textContent = safeText(topic.title || topic.titleRaw || fallback.title || "דיון");
    const meta = document.createElement("div");
    meta.className = "topic-meta";
    const categoryName = topic.category && topic.category.name;
    if (categoryName) {
      const item = document.createElement("span");
      item.textContent = categoryName;
      meta.append(item);
    }
    [
      topic.pinned ? "נעוץ" : "",
      topic.locked ? "נעול" : "",
      topic.isFollowing ? "במעקב" : "",
      Number.isFinite(Number(topic.postcount)) ? Number(topic.postcount).toLocaleString("he-IL") + " הודעות" : "",
      Number.isFinite(Number(topic.viewcount)) ? Number(topic.viewcount).toLocaleString("he-IL") + " צפיות" : "",
      Array.isArray(topic.tags) ? topic.tags.map(tag => typeof tag === "string" ? tag : tag.value).filter(Boolean).join(" · ") : ""
    ].filter(Boolean).forEach(value => {
      const item = document.createElement("span");
      item.textContent = safeText(value);
      meta.append(item);
    });
    const topicTimestamp=topic.timestamp||topic.timestampISO||topic.createdAt||topic.createdAtISO;
    if(topicTimestamp){const dateRow=document.createElement("div");dateRow.className="topic-date-details";appendPostDate(dateRow,topic.timestamp||topic.createdAt,topic.timestampISO||topic.createdAtISO);meta.append(dateRow);}
    header.append(heading,meta);
    container.append(header);
    const topicControls = document.createElement("div");
    topicControls.className = "topic-controls";
    const sortLabel = document.createElement("label");
    sortLabel.className = "topic-sort-label";
    sortLabel.textContent = "סדר הודעות";
    const sortSelect = document.createElement("select");
    sortSelect.className = "topic-sort-select";
    [
      ["oldest_to_newest", "מהישן לחדש"],
      ["newest_to_oldest", "מהחדש לישן"],
      ["most_votes", "לפי הצבעות"]
    ].forEach(([value, label]) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      sortSelect.append(option);
    });
    sortSelect.value = fallback.sort || topic.sortOption || "oldest_to_newest";
    sortSelect.addEventListener("change", () => {
      const nextTopic = { ...fallback, sort: sortSelect.value };
      state.currentTopic = nextTopic;
      loadTopic(nextTopic);
    });
    topicControls.append(sortLabel, sortSelect);
    if (state.loggedInUser) {
      const tid = topic.tid || fallback.tid;
      const followButton = makeButton(topic.isFollowing ? "הפסק מעקב" : "עקוב אחר הדיון", "secondary-button", async () => {
        followButton.disabled = true;
        try {
          await writeJson("/api/v3/topics/" + encodeURIComponent(tid) + "/follow", topic.isFollowing ? "DELETE" : "PUT", {});
          showStatus(topic.isFollowing ? "המעקב אחר הדיון הופסק." : "התחלת לעקוב אחר הדיון.", false);
          await loadTopic(fallback);
        } catch (error) {
          followButton.disabled = false;
          showStatus("לא ניתן לעדכן את המעקב: " + error.message, true);
        }
      });
      const ignoreButton = makeButton(topic.isIgnoring ? "הפסק התעלמות" : "התעלם מהדיון", "secondary-button", async () => {
        ignoreButton.disabled = true;
        try {
          await writeJson("/api/v3/topics/" + encodeURIComponent(tid) + "/ignore", topic.isIgnoring ? "DELETE" : "PUT", {});
          showStatus(topic.isIgnoring ? "ההתעלמות מהדיון הופסקה." : "הדיון הועבר להתעלמות.", false);
          await loadTopic(fallback);
        } catch (error) {
          ignoreButton.disabled = false;
          showStatus("לא ניתן לעדכן את מצב ההתעלמות: " + error.message, true);
        }
      });
      const unreadButton = makeButton("סמן כלא נקרא", "secondary-button", async () => {
        unreadButton.disabled = true;
        try {
          await writeJson("/api/v3/topics/" + encodeURIComponent(tid) + "/read", "DELETE", {});
          showStatus("הדיון סומן כלא נקרא.", false);
          await refreshUnreadCount();
          if (state.returnView === "unread") loadUnread();
        } catch (error) {
          unreadButton.disabled = false;
          showStatus("לא ניתן לסמן את הדיון כלא נקרא: " + error.message, true);
        }
      });
      topicControls.append(followButton, ignoreButton, unreadButton);
      if (topic.privileges && topic.privileges.view_thread_tools) {
        const lockButton = makeButton(topic.locked ? "פתח את הדיון" : "נעל את הדיון", "secondary-button", async () => {
          lockButton.disabled = true;
          try {
            await writeJson("/api/v3/topics/" + encodeURIComponent(tid) + "/lock", topic.locked ? "DELETE" : "PUT", {});
            await loadTopic(fallback);
          } catch (error) {
            lockButton.disabled = false;
            showStatus("לא ניתן לשנות את מצב נעילת הדיון: " + error.message, true);
          }
        });
        const pinButton = makeButton(topic.pinned ? "בטל נעיצה" : "נעץ דיון", "secondary-button", async () => {
          pinButton.disabled = true;
          try {
            await writeJson("/api/v3/topics/" + encodeURIComponent(tid) + "/pin", topic.pinned ? "DELETE" : "PUT", {});
            await loadTopic(fallback);
          } catch (error) {
            pinButton.disabled = false;
            showStatus("לא ניתן לשנות את מצב הנעיצה: " + error.message, true);
          }
        });
        topicControls.append(lockButton, pinButton);
      }
      if (topic.privileges && topic.privileges["topics:delete"]) {
        const deleteTopicButton = makeButton("מחיקת הדיון", "secondary-button", async () => {
          if (!window.confirm("למחוק את הדיון?")) return;
          deleteTopicButton.disabled = true;
          try {
            await writeJson("/api/v3/topics/" + encodeURIComponent(tid) + "/state", "DELETE", {});
            showStatus("הדיון נמחק.", false);
            loadRecent();
          } catch (error) {
            deleteTopicButton.disabled = false;
            showStatus("לא ניתן למחוק את הדיון: " + error.message, true);
          }
        });
        topicControls.append(deleteTopicButton);
      }
    }
    if (topicControls.childElementCount) container.append(topicControls);
    const posts = Array.isArray(topic.posts) ? topic.posts : Array.isArray(data.posts) ? data.posts : [];
    const list = document.createElement("div");
    list.className = "post-list";
    posts.forEach((post) => {
      const card = document.createElement("article");
      card.className = "post-card";
      const postIndex = Number(post.index || 0);
      if (Number.isFinite(postIndex) && postIndex > 0) {
        card.dataset.postIndex = String(postIndex);
        card.id = "forum-post-" + postIndex;
      }
      if(post.pid)card.dataset.postPid=String(post.pid);
      const postMeta = document.createElement("div");
      postMeta.className = "post-meta";
      const authorBlock = document.createElement("div");
      authorBlock.className = "post-author";
      const author=document.createElement("a");author.className="forum-user-link";author.textContent=userName(post.user)||"משתמש";
      author.dataset.userSlug=safeText(post.user&&(post.user.userslug||post.user.username));if(author.dataset.userSlug)author.href=FORUM_BASE_URL+"/user/"+encodeURIComponent(author.dataset.userSlug);
      const authorInfo = document.createElement("div");
      authorInfo.className = "post-author-info";
      const index = document.createElement("span");
      index.textContent = post.index ? "תגובה " + post.index : "הודעה ראשונה";
      authorInfo.append(author,index);
      hydratePostUserGroups(authorInfo,post.user);
      appendPostDate(authorInfo,post.timestamp,post.timestampISO);
      authorBlock.append(createAvatar(post.user), authorInfo);
      postMeta.append(authorBlock);
      const voteCounts=document.createElement("div");voteCounts.className="post-vote-counts";
      const upRaw=post.upvotes??post.upVotes??(post.voteCounts&&post.voteCounts.up)??(post.votes&&typeof post.votes==="object"?post.votes.up:undefined);
      const downRaw=post.downvotes??post.downVotes??(post.voteCounts&&post.voteCounts.down)??(post.votes&&typeof post.votes==="object"?post.votes.down:undefined);
      const canUp=!!(state.loggedInUser&&topic.privileges&&topic.privileges["posts:upvote"]&&!post.deleted),canDown=!!(state.loggedInUser&&topic.privileges&&topic.privileges["posts:downvote"]&&!post.deleted);
      if(upRaw!==undefined||canUp){const vote=document.createElement("button");vote.type="button";vote.className="post-like-count vote-count-button";vote.textContent="👍";vote.title=post.upvoted?"ביטול לייק":"מתן לייק";vote.disabled=!canUp;vote.addEventListener("click",()=>castVote(post.pid,"up",!!post.upvoted,fallback));voteCounts.append(vote);if(upRaw!==undefined){const count=document.createElement("button");count.type="button";count.className="vote-total-button";count.textContent=Math.max(0,Number(upRaw)).toLocaleString("he-IL");count.title="הצגת נותני הלייקים";count.addEventListener("click",()=>showVoters(post.pid,"up",post,false));voteCounts.append(count);}}
      if(downRaw!==undefined||canDown){const vote=document.createElement("button");vote.type="button";vote.className="post-dislike-count vote-count-button";vote.textContent="👎";vote.title=post.downvoted?"ביטול דיסלייק":"מתן דיסלייק";vote.disabled=!canDown;vote.addEventListener("click",()=>castVote(post.pid,"down",!!post.downvoted,fallback));voteCounts.append(vote);if(downRaw!==undefined&&topic.privileges&&topic.privileges.isAdminOrMod){const count=document.createElement("button");count.type="button";count.className="vote-total-button";count.textContent=Math.max(0,Number(downRaw)).toLocaleString("he-IL");count.title="הצגת נותני הדיסלייקים";count.addEventListener("click",()=>showVoters(post.pid,"down",post,true));voteCounts.append(count);}}
      if(voteCounts.childElementCount)postMeta.append(voteCounts);
      const body = document.createElement("div");
      body.className = "post-body";
      renderRichContent(body, post.content || post.rawContent || "");
      const postTextLength = htmlToText(post.content || post.rawContent || "").length;
      if (postTextLength > 1800) {
        body.classList.add("post-body-collapsed");
        const expandPost = makeButton("הצג את ההודעה המלאה", "secondary-button post-expand-button", () => { const collapsed = body.classList.toggle("post-body-collapsed"); expandPost.textContent = collapsed ? "הצג את ההודעה המלאה" : "צמצם הודעה"; });
        card.append(postMeta, body, expandPost);
      } else card.append(postMeta, body);
      appendPostAttachments(card,post);
      const postActions = document.createElement("div");
      postActions.className = "post-actions";
      const quoteButton = makeButton("ציטוט", "secondary-button post-quote-button", () => {
        if (!state.loggedInUser) {
          $("login-dialog").showModal();
          showStatus("יש להתחבר כדי לצטט ולהגיב לדיון.", false);
          return;
        }
        const textarea = replySection.querySelector("textarea");
        if (!textarea) return;
        const quotedText = htmlToText(post.content || post.rawContent || "").trim();
        if (!quotedText) {
          showStatus("אין תוכן זמין לציטוט בהודעה הזאת.", true);
          return;
        }
        const quote = quotedText.split("\n").map(line => "> " + line).join("\n");
        insertAtCursor(textarea, (textarea.value.trim() ? "\n\n" : "") + (userName(post.user) || "משתמש") + " כתב:\n" + quote + "\n\n");
        textarea.focus();
      });
      postActions.append(quoteButton);
      const pid = post.pid;
      const postUid = Number(post.uid || post.user && post.user.uid || 0);
      const currentUid = Number(state.loggedInUser && state.loggedInUser.uid || 0);
      const privileges = topic.privileges || {};
      const replyCount = Number(post.replies && post.replies.count || post.replies || 0);
      if (pid && replyCount > 0) {
        const repliesButton = makeButton("הצג " + replyCount.toLocaleString("he-IL") + " תגובות", "secondary-button post-action-button", async () => {
          let repliesContainer = card.querySelector(".post-inline-replies");
          if (repliesContainer) {
            repliesContainer.hidden = !repliesContainer.hidden;
            repliesButton.textContent = repliesContainer.hidden ? "הצג " + replyCount.toLocaleString("he-IL") + " תגובות" : "הסתר תגובות";
            return;
          }
          repliesButton.disabled = true;
          repliesButton.textContent = "טוען תגובות…";
          try {
            const raw = await requestJson("/api/v3/posts/" + encodeURIComponent(pid) + "/replies");
            const payload = writeResponse(raw) || {};
            const replies = Array.isArray(payload.replies) ? payload.replies : [];
            repliesContainer = document.createElement("div");
            repliesContainer.className = "post-inline-replies";
            const appendReply = (reply, depth = 0) => {
              const replyCard = document.createElement("article");
              replyCard.className = "post-inline-reply";
              replyCard.style.marginInlineStart = Math.min(depth, 5) * 14 + "px";
              if (reply.index !== undefined) replyCard.dataset.postIndex = String(reply.index);
              const replyMeta = document.createElement("div");
              replyMeta.className = "post-inline-reply-meta";
              replyMeta.append(createAvatar(reply.user, "small"));
              const replyAuthor=document.createElement("a");replyAuthor.className="forum-user-link";replyAuthor.textContent=userName(reply.user)||"משתמש";
              replyAuthor.dataset.userSlug=safeText(reply.user&&(reply.user.userslug||reply.user.username));if(replyAuthor.dataset.userSlug)replyAuthor.href=FORUM_BASE_URL+"/user/"+encodeURIComponent(replyAuthor.dataset.userSlug);
              replyMeta.append(replyAuthor);
              appendPostDate(replyMeta,reply.timestamp,reply.timestampISO);
              const replyBody = document.createElement("div");
              replyBody.className = "post-body";
              renderRichContent(replyBody, reply.content || reply.sourceContent || "");
              replyCard.append(replyMeta, replyBody);
              const quoteReply = makeButton("ציטוט תגובה", "secondary-button post-action-button", () => {
                const editor = replySection.querySelector("textarea");
                if (!editor) { showStatus("עורך התגובה אינו זמין.", true); return; }
                const quoted = htmlToText(reply.content || reply.sourceContent || "").trim();
                if (!quoted) return;
                insertAtCursor(editor, (editor.value.trim() ? "\n\n" : "") + (userName(reply.user) || "משתמש") + " כתב בתגובה:\n" + quoted.split("\n").map(line => "> " + line).join("\n") + "\n\n");
                editor.focus();
              });
              replyCard.append(quoteReply);
              repliesContainer.append(replyCard);
              const nested = Array.isArray(reply.replies) ? reply.replies : Array.isArray(reply.children) ? reply.children : [];
              nested.forEach(child => appendReply(child, depth + 1));
            };
            replies.forEach(reply => appendReply(reply));
            card.append(repliesContainer);
            repliesButton.textContent = "הסתר תגובות";
          } catch (error) {
            repliesButton.textContent = "נסה לטעון תגובות שוב";
            showStatus("לא ניתן לטעון תגובות להודעה: " + error.message, true);
          } finally {
            repliesButton.disabled = false;
          }
        });
        postActions.append(repliesButton);
      }
      if (state.loggedInUser && pid) {
        if (post.bookmarked !== undefined) {
          const bookmarkButton = makeButton(post.bookmarked ? "הסר סימנייה" : "שמור סימנייה", "secondary-button post-action-button", async () => {
            bookmarkButton.disabled = true;
            try {
              await writeJson("/api/v3/posts/" + encodeURIComponent(pid) + "/bookmark", post.bookmarked ? "DELETE" : "PUT", {});
              showStatus(post.bookmarked ? "הסימנייה הוסרה." : "ההודעה נשמרה בסימניות.", false);
              await loadTopic(fallback);
            } catch (error) {
              bookmarkButton.disabled = false;
              showStatus("לא ניתן לעדכן סימנייה: " + error.message, true);
            }
          });
          postActions.append(bookmarkButton);
        }
        // הצבעה מתבצעת בלחיצה על מוני הלייק/דיסלייק שבהודעה.
        const canEditPost = (privileges["posts:edit"] && postUid === currentUid) || privileges.isAdminOrMod === true;
        const canDeletePost = (privileges["posts:delete"] && postUid === currentUid) || privileges.isAdminOrMod === true;
        if (canEditPost && !post.deleted) {
          const editButton = makeButton("עריכה", "secondary-button post-action-button", () => {
            if (card.querySelector(".post-edit-form")) return;
            const editForm = document.createElement("form");
            editForm.className = "post-edit-form";
            const editor = document.createElement("textarea");
            editor.rows = 5;
            editor.maxLength = 20000;
            editor.required = true;
            editor.value = String(post.sourceContent || post.rawContent || htmlToText(post.content || ""));
            const editActions = document.createElement("div");
            editActions.className = "post-edit-actions";
            const save = document.createElement("button");
            save.type = "submit";
            save.className = "primary-button";
            save.textContent = "שמירת שינויים";
            const cancel = makeButton("ביטול", "secondary-button", () => {
              editForm.remove();
              body.hidden = false;
              postActions.hidden = false;
            });
            editActions.append(save, cancel);
            editForm.append(editor, editActions);
            body.hidden = true;
            postActions.hidden = true;
            card.append(editForm);
            editor.focus();
            editForm.addEventListener("submit", async (event) => {
              event.preventDefault();
              const content = editor.value.trim();
              if (!content) return;
              save.disabled = true;
              save.textContent = "שומר…";
              try {
                await writeJson("/api/v3/posts/" + encodeURIComponent(pid), "PUT", { content });
                showStatus("ההודעה עודכנה.", false);
                await loadTopic(fallback);
              } catch (error) {
                save.disabled = false;
                save.textContent = "שמירת שינויים";
                showStatus("לא ניתן לערוך את ההודעה: " + error.message, true);
              }
            });
          });
          postActions.append(editButton);
        }
        if (canDeletePost && !post.deleted) {
          const deleteButton = makeButton("מחיקה", "secondary-button post-action-button", async () => {
            if (!window.confirm("למחוק את ההודעה הזאת?")) return;
            deleteButton.disabled = true;
            try {
              await writeJson("/api/v3/posts/" + encodeURIComponent(pid) + "/state", "DELETE", {});
              showStatus("ההודעה נמחקה.", false);
              await loadTopic(fallback);
            } catch (error) {
              deleteButton.disabled = false;
              showStatus("לא ניתן למחוק את ההודעה: " + error.message, true);
            }
          });
          postActions.append(deleteButton);
        }
        const reportButton = makeButton("דיווח", "secondary-button post-action-button", () => {
          if (card.querySelector(".post-report-form")) return;
          const reportForm = document.createElement("form");
          reportForm.className = "post-report-form";
          const reason = document.createElement("textarea");
          reason.rows = 2;
          reason.maxLength = 1000;
          reason.required = true;
          reason.placeholder = "תיאור קצר של סיבת הדיווח";
          const reportActions = document.createElement("div");
          reportActions.className = "post-edit-actions";
          const send = document.createElement("button");
          send.type = "submit";
          send.className = "secondary-button";
          send.textContent = "שליחת דיווח";
          const cancel = makeButton("ביטול", "secondary-button", () => reportForm.remove());
          reportActions.append(send, cancel);
          reportForm.append(reason, reportActions);
          card.append(reportForm);
          reason.focus();
          reportForm.addEventListener("submit", async (event) => {
            event.preventDefault();
            send.disabled = true;
            try {
              await writeJson("/api/v3/flags", "POST", { type: "post", id: Number(pid), reason: reason.value.trim() });
              showStatus("הדיווח נשלח למנהלי הפורום.", false);
              reportForm.remove();
            } catch (error) {
              send.disabled = false;
              showStatus("לא ניתן לשלוח את הדיווח: " + error.message, true);
            }
          });
        });
        postActions.append(reportButton);
      }
      card.append(postActions);
      list.append(card);
    });
    if (!posts.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "הדיון נטען, אך לא נמצאו הודעות להצגה בתשובת השרת.";
      list.append(empty);
    }
    container.append(list);
    const actions = document.createElement("div");
    actions.className = "topic-actions";
    actions.append(makeButton("פתיחה באתר הפורום", "secondary-button", () => openExternal("/topic/" + (topic.tid || fallback.tid) + "/" + (topic.slug || fallback.slug))));
    container.append(actions);

    const replySection = document.createElement("section");
    replySection.className = "reply-composer";
    const replyHeading = document.createElement("h2");
    replyHeading.textContent = "כתיבת תגובה";
    replySection.append(replyHeading);
    if (!state.loggedInUser) {
      const hint = document.createElement("p");
      hint.textContent = "כדי להגיב לדיון יש להתחבר לחשבון הפורום.";
      replySection.append(hint, makeButton("כניסה לחשבון", "primary-button", () => $("login-dialog").showModal()));
    } else if (topic.locked || topic.closed || topic.canReply === false) {
      const hint = document.createElement("p");
      hint.textContent = "לא ניתן להוסיף תגובה לדיון זה לפי הגדרות הפורום.";
      replySection.append(hint);
    } else {
      const form = document.createElement("form");
      form.className = "reply-form";
      const textarea = document.createElement("textarea");
      textarea.name = "content";
      textarea.rows = 4;
      textarea.maxLength = 20000;
      textarea.required = true;
      textarea.placeholder = "כתיבת תגובה…";
      const submit = document.createElement("button");
      submit.type = "submit";
      submit.className = "primary-button";
      submit.textContent = "שליחת תגובה";
      addComposerTools(form, textarea);
      form.append(textarea, submit);
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const content = textarea.value.trim();
        if (!content) return;
        submit.disabled = true;
        submit.textContent = "שולח…";
        try {
          await writeJson("/api/v3/topics/" + encodeURIComponent(topic.tid || fallback.tid), "POST", { content });
          clearComposerDraft(textarea);
          showStatus("התגובה נשלחה בהצלחה.", false);
          await loadTopic(fallback);
        } catch (error) {
          showStatus("לא ניתן לשלוח את התגובה: " + error.message, true);
          submit.disabled = false;
          submit.textContent = "שליחת תגובה";
        }
      });
      replySection.append(form);
    }
    container.append(replySection);
    $("forum-content").replaceChildren(container);
    // For the unread route, NodeBB returns the resolved first-unread index as postIndex.
    // Do not coerce the unread route string or boolean bookmark values into a numeric index.
    const fallbackIndex = fallback && fallback.targetIndex !== "unread" ? Number(fallback.targetIndex || 0) : 0;
    const bookmarkIndex = typeof topic.bookmark === "number" ? topic.bookmark : 0;
    const requestedIndex = Number(data && data.postIndex || topic.postIndex || fallbackIndex ||
      bookmarkIndex || topic.unreadIndex || topic.unread_index || topic.teaser && topic.teaser.index || 0);
    if(requestedIndex>0||fallback&&fallback.targetPid){
      requestAnimationFrame(()=>{
        const content=$("forum-content");
        const byPid=fallback&&fallback.targetPid?content.querySelector('[data-post-pid="'+String(fallback.targetPid).replace(/["\\]/g,"")+'"]'):null;
        const exact=content.querySelector('[data-post-index="'+requestedIndex+'"]');
        const last=list.querySelector(".post-card:last-of-type");
        const target=byPid||exact||last;
        if (target) {
          target.classList.add("post-new-target");
          target.setAttribute("tabindex", "-1");
          target.focus({ preventScroll: true });
          const top = target.getBoundingClientRect().top - content.getBoundingClientRect().top + content.scrollTop - 14;
          content.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
          setTimeout(() => target.classList.remove("post-new-target"), 4200);
        }
      });
    }
  }

  async function openPostPermalink(pid){
    const id=String(pid||"").trim();if(!/^\d+$/.test(id)){showStatus("קישור ההודעה אינו תקין.",true);return;}
    try{
      const raw=await requestJson("/api/v3/posts/"+encodeURIComponent(id));
      const data=writeResponse(raw)||{},post=data.post||data,topic=post.topic||data.topic||{},tid=post.tid||topic.tid||data.tid;
      if(tid){const target={...topic,tid:String(tid),slug:topic.slug||post.topicSlug||data.slug||"",title:topic.title||post.topicTitle||data.topicTitle||"דיון",targetIndex:Number(post.index||post.indexInTopic||data.index||1),targetPid:id};state.currentTopic=target;await loadTopic(target);return;}
    }catch(error){console.info("[פורום אוצריא] API פוסט ישיר לא זמין; מנסה כתובת קנונית.",error);}
    try{
      const response=await requestRaw("/api/post/"+encodeURIComponent(id));if(!response.ok||!response.text.trim())throw new Error("לא נמצאה כתובת להודעה.");
      let canonical=response.text.trim();try{const parsed=JSON.parse(canonical);canonical=parsed.url||parsed.path||parsed.response||parsed.topicUrl||"";}catch(_){}
      if(!canonical)throw new Error("שרת הפורום לא החזיר כתובת קנונית.");
      await openNotificationTarget(new URL(canonical,FORUM_BASE_URL+"/").toString());
    }catch(error){showStatus("לא ניתן לטעון את ההודעה המקושרת בתוך התוסף: "+error.message,true);}
  }

  async function openNotificationTarget(rawPath) {
    let target;
    try { target = new URL(safeText(rawPath), FORUM_BASE_URL + "/"); }
    catch (_) { showStatus("הקישור שבהתראה אינו תקין.", true); return; }
    if (target.origin !== new URL(FORUM_BASE_URL).origin) {
      showStatus("ההתראה מפנה לכתובת שאינה חלק מפורום אוצריא; היא לא נפתחה מחוץ לתוסף.", true);
      return;
    }
    let linkedPostId=(target.hash.match(/^#(?:pid|post-?)(\d+)$/i)||[])[1]||"";
    let route=target.pathname;const earlyPrefix=new URL(FORUM_BASE_URL).pathname.replace(/\/$/,"");
    if(route===earlyPrefix)route="/";else if(route.startsWith(earlyPrefix+"/"))route=route.slice(earlyPrefix.length);
    const earlyParts=route.startsWith(earlyPrefix+"/")?route.slice(earlyPrefix.length).split("/").filter(Boolean):route.split("/").filter(Boolean);
    if(!linkedPostId)linkedPostId=target.searchParams.get("pid")||target.searchParams.get("post")||"";
    if(!linkedPostId&&earlyParts[0]==="post"&&/^\d+$/.test(earlyParts[1]||""))linkedPostId=earlyParts[1];
    if(linkedPostId)return openPostPermalink(linkedPostId);
    const prefix = new URL(FORUM_BASE_URL).pathname.replace(/\/$/, "");
    if (route.startsWith(prefix + "/")) route = route.slice(prefix.length);
    if (route === prefix || route === prefix + "/") route = "/";
    const parts = route.split("/").filter(Boolean).map((part) => {
      try { return decodeURIComponent(part); } catch (_) { return part; }
    });
    state.returnView = state.view === "topic" ? state.returnView : state.view;
    if(parts[0]==="post"&&parts[1]&&/^\d+$/.test(parts[1]))return openPostPermalink(parts[1]);
    if(parts[0]==="topic"&&parts.length>1){
      const n=parts.findIndex((part,index)=>index>0&&/^\d+$/.test(part));
      if(n>0){const tid=parts[n],slug=parts[n===1?2:1]||"topic",index=parts.slice(n+1).find(part=>/^\d+$/.test(part));const topic={tid,slug,title:"דיון מקושר",targetIndex:Number(index||0),targetPid:linkedPostId||""};state.currentTopic=topic;return loadTopic(topic);}
    }
    if(parts[0]==="category"&&parts.length>1){
      const n=parts.findIndex((part,index)=>index>0&&/^\d+$/.test(part));
      if(n>0)return loadCategory(parts[n],parts[n===1?2:1]||"category","קטגוריה מקושרת");
      const slug=parts.slice(1).join("/");
      try{const categories=normalizeCategories(await requestJson("/api/categories"));const find=items=>{for(const item of items||[]){if(String(item.slug||"").toLowerCase()===slug.toLowerCase()||String(item.name||"").toLowerCase()===slug.toLowerCase())return item;const child=find(item.children);if(child)return child;}return null;};const found=find(categories);if(found)return loadCategory(found.cid||found.category_id||found.id,found.slug||slug,found.name||"קטגוריה מקושרת");}catch(_){}
      showStatus("לא הצלחתי לזהות את הקטגוריה בקישור.",true);return;
    }
    if(parts[0]==="text-appearance")return loadTextAppearanceSettings();
    if(parts[0]==="user"&&parts[1]&&parts[2]==="settings")return loadUserSettings(parts[1]);
    if(parts[0]==="user"&&parts[1]&&parts[2]==="edit")return loadUserEditProfile(parts[1]);
    if(parts[0]==="user"&&parts[1])return loadUserProfile(parts[1]);
    if ((parts[0] === "tag" || parts[0] === "tags") && parts[1]) return loadTagTopics(parts[1]);
    if (parts[0] === "popular") return loadPopular();
    if (parts[0] === "unread") return loadUnread();
    if (parts[0] === "search" && parts[1]) return searchForum(parts.slice(1).join(" "));
    if (parts[0] === "recent" || route === "/") return loadRecent();
    if (parts[0] === "users") return loadUsers(new URLSearchParams(target.search).get("term") || "", new URLSearchParams(target.search).get("section") || "joindate");
    if (parts[0] === "groups" && parts[1]) return loadGroupProfile(parts[1]);
    if (parts[0] === "groups") return loadGroups();
    showStatus("היעד הזה עדיין אינו נתמך בתצוגה הפנימית: " + route, true);
  }
  async function openExternal(path) {
    const url = new URL(FORUM_BASE_URL + path).toString();
    try { await hostCall("app.openUrl", { url }); }
    catch (error) { showStatus("לא ניתן לפתוח את הקישור: " + error.message, true); }
  }

  function refreshCurrent() {
    if (isBlocked()) return;
    if (state.view === "unread") return loadUnread();
    if (state.view === "terms") return loadForumTerms();
    if (state.view === "unsolved") return loadUnsolved();
    if (state.view === "drafts") return renderDrafts();
    if (state.view === "chats") return loadChats();
    if (state.view === "chat-room" && state.currentChatRoom) return openChatRoom(state.currentChatRoom);
    if (state.view === "categories") return loadCategories();
    if (state.view === "users") return loadUsers(state.lastUserSearchTerm||"",state.currentUserSection);
    if (state.view === "popular") return loadPopular();
    if (state.view === "tags") return loadTags();
    if (state.view === "tag" && state.currentTag) return loadTagTopics(state.currentTag);
    if (state.view === "groups") return loadGroups();
    if (state.view === "notifications") return loadNotifications();
    if (state.view === "user" && state.currentUser) return loadUserProfile(state.currentUser);
    if (state.view === "user-settings" && state.currentUser) return loadUserSettings(state.currentUser);
    if (state.view === "user-edit" && state.currentUser) return loadUserEditProfile(state.currentUser);
    if (state.view === "text-appearance") return loadTextAppearanceSettings();
    if (state.view === "topic" && state.currentTopic) return loadTopic(state.currentTopic);
    if (state.view === "search") return searchForum(state.currentSearchTerm||"");
    if (state.view === "category" && state.currentCategory) return loadCategory(state.currentCategory.cid, state.currentCategory.slug, state.currentCategory.name, state.currentCategory.sort);
    return loadRecent();
  }

  const TEXT_APPEARANCE_KEY="otzaria-forum-text-appearance:v1";
  function readTextAppearance(){const defaults={titleSize:22,postSize:15,userSize:14,lineHeight:1.75,fontFamily:"system-ui, sans-serif",titleColor:"#202124",postColor:"#202124"};try{return {...defaults,...JSON.parse(localStorage.getItem(TEXT_APPEARANCE_KEY)||"{}")};}catch(_){return defaults;}}
  function applyTextAppearance(){const v=readTextAppearance(),root=document.documentElement;root.style.setProperty("--forum-title-size",v.titleSize+"px");root.style.setProperty("--forum-post-size",v.postSize+"px");root.style.setProperty("--forum-user-size",v.userSize+"px");root.style.setProperty("--forum-line-height",String(v.lineHeight));root.style.setProperty("--forum-font-family",v.fontFamily);root.style.setProperty("--forum-title-color",v.titleColor);root.style.setProperty("--forum-post-color",v.postColor);}
  function loadTextAppearanceSettings(){
    state.view="text-appearance";updateTabs();pushForumHistory("/text-appearance");const v=readTextAppearance(),container=document.createElement("div");
    container.append(sectionHeading("עיצוב הטקסט","התאמה אישית של הכותרות, ההודעות והטקסט בפורום."));
    const form=document.createElement("form");form.className="text-appearance-form";
    const preview=document.createElement("section");preview.className="text-appearance-preview";
    const controls=[["titleSize","גודל כותרת הדיון",14,36,1],["postSize","גודל טקסט ההודעות",12,24,1],["userSize","גודל שם המשתמש",11,22,1],["lineHeight","ריווח בין שורות",1.2,2.4,.05]];
    controls.forEach(([key,label,min,max,step])=>{const row=document.createElement("label");row.className="appearance-setting";const title=document.createElement("span");title.textContent=label;const input=document.createElement("input");input.type="range";input.min=min;input.max=max;input.step=step;input.value=v[key];input.dataset.appearanceKey=key;const out=document.createElement("output");out.textContent=String(v[key]);input.addEventListener("input",()=>{out.textContent=input.value;preview.style.setProperty("--preview-"+key,input.value+(key==="lineHeight"?"":"px"));});row.append(title,input,out);form.append(row);});
    const fontRow=document.createElement("label");fontRow.className="appearance-setting";const fontLabel=document.createElement("span");fontLabel.textContent="גופן";const font=document.createElement("select");font.dataset.appearanceKey="fontFamily";[["system-ui, sans-serif","גופן מערכת"],["Arial, sans-serif","Arial"],["'David Libre', 'David', serif","גופן ספר"],["sans-serif","Sans-serif"],["serif","Serif"]].forEach(([value,label])=>{const o=document.createElement("option");o.value=value;o.textContent=label;font.append(o);});font.value=v.fontFamily;fontRow.append(fontLabel,font);form.append(fontRow);
    [["titleColor","צבע כותרות"],["postColor","צבע טקסט ההודעות"]].forEach(([key,label])=>{const row=document.createElement("label");row.className="appearance-setting";const title=document.createElement("span");title.textContent=label;const input=document.createElement("input");input.type="color";input.value=v[key];input.dataset.appearanceKey=key;row.append(title,input);form.append(row);});
    preview.innerHTML="<strong>תצוגה מקדימה</strong><h2>כותרת לדוגמה של דיון</h2><p class=\"preview-user\">שם משתמש · לפני כמה דקות</p><p class=\"preview-post\">זוהי דוגמה לטקסט של הודעה בפורום. אפשר לשנות את הגופן, הגודל, הצבע והריווח ולראות את התוצאה כאן לפני השמירה.</p>";
    preview.style.setProperty("--preview-titleSize",v.titleSize+"px");preview.style.setProperty("--preview-postSize",v.postSize+"px");preview.style.setProperty("--preview-userSize",v.userSize+"px");preview.style.setProperty("--preview-lineHeight",String(v.lineHeight));preview.style.setProperty("--preview-fontFamily",v.fontFamily);preview.style.setProperty("--preview-titleColor",v.titleColor);preview.style.setProperty("--preview-postColor",v.postColor);
    form.append(preview);
    form.querySelectorAll("[data-appearance-key]").forEach(input=>input.addEventListener("input",()=>preview.style.setProperty("--preview-"+input.dataset.appearanceKey,input.type==="range"?(input.value+(input.dataset.appearanceKey==="lineHeight"?"":"px")):input.value)));
    const actions=document.createElement("div");actions.className="dialog-actions";
    const back=makeButton("חזרה","secondary-button",()=>openSettings());
    const reset=makeButton("איפוס עיצוב","secondary-button",()=>{try{localStorage.removeItem(TEXT_APPEARANCE_KEY);}catch(_){}applyTextAppearance();loadTextAppearanceSettings();});
    const save=makeButton("שמירת העיצוב","primary-button",()=>{const next={...v};form.querySelectorAll("[data-appearance-key]").forEach(input=>next[input.dataset.appearanceKey]=input.type==="range"?Number(input.value):input.value);try{localStorage.setItem(TEXT_APPEARANCE_KEY,JSON.stringify(next));applyTextAppearance();showStatus("העדפות עיצוב הטקסט נשמרו.");}catch(_){showStatus("לא ניתן לשמור את העדפות העיצוב במכשיר.",true);}});
    actions.append(back,reset,save);form.append(actions);container.append(form);$("forum-content").replaceChildren(container);
  }

  function openSettings() {
    $("daily-limit").value = state.limitMinutes;
    $("settings-dialog").showModal();
  }


  function hideUserHoverCard(){if(state.hoverHideTimer)clearTimeout(state.hoverHideTimer);state.hoverHideTimer=setTimeout(()=>{const card=document.getElementById("forum-user-hover-card");if(card&&!card.matches(":hover"))card.remove();state.hoverAnchor=null;},180);}
  async function showUserHoverCard(anchor){
    const slug=safeText(anchor&&anchor.dataset&&anchor.dataset.userSlug);if(!slug)return;if(state.hoverHideTimer)clearTimeout(state.hoverHideTimer);state.hoverAnchor=anchor;
    let card=document.getElementById("forum-user-hover-card");if(!card){card=document.createElement("aside");card.id="forum-user-hover-card";card.className="forum-user-hover-card";card.textContent="טוען פרטי משתמש…";document.body.append(card);}
    const rect=anchor.getBoundingClientRect();card.style.top=Math.max(8,Math.min(window.innerHeight-170,rect.bottom+6))+"px";card.style.left=Math.max(8,Math.min(window.innerWidth-300,rect.left))+"px";card.dataset.userSlug=slug;
    try{
      let user=state.hoverUserCache.get(slug);if(!user){const response=await requestJson("/api/user/"+encodeURIComponent(slug));user=response.user||response;state.hoverUserCache.set(slug,user);}
      if(state.hoverAnchor!==anchor||!card.isConnected||card.dataset.userSlug!==slug)return;
      card.replaceChildren();const heading=document.createElement("div");heading.className="forum-user-hover-heading";heading.append(createAvatar(user,"small"));
      const identity=document.createElement("div"),name=document.createElement("strong"),handle=document.createElement("span");name.textContent=userName(user)||slug;handle.textContent=user.username?"@"+user.username:"";identity.append(name,handle);heading.append(identity);card.append(heading);
      const details=[];if(user.online===true||user.status==="online")details.push("מחובר כעת");else if(user.online===false||user.status==="offline")details.push("לא מחובר");
      if(user.postcount!==undefined)details.push(Number(user.postcount).toLocaleString("he-IL")+" הודעות");if(user.topiccount!==undefined)details.push(Number(user.topiccount).toLocaleString("he-IL")+" דיונים");if(user.reputation!==undefined)details.push("מוניטין "+Number(user.reputation).toLocaleString("he-IL"));
      const meta=document.createElement("p");meta.textContent=details.join(" · ")||"פרופיל משתמש בפורום";card.append(meta);
      const open=document.createElement("button");open.type="button";open.className="forum-user-hover-open";open.textContent="פתיחת פרופיל";open.addEventListener("click",()=>{card.remove();openExternal("/user/"+encodeURIComponent(user.userslug||user.username||slug));});card.append(open);
    }catch(_){if(state.hoverAnchor===anchor&&card.isConnected)card.textContent="לא ניתן לטעון פרטי משתמש כרגע.";}
  }
  function wireUserHoverCard(){
    const content=$("forum-content");
    content.addEventListener("click",event=>{const target=event.target&&event.target.closest?event.target.closest(".forum-user-link[data-user-slug],.user-avatar[data-user-slug]"):null;if(!target||!target.dataset.userSlug)return;event.preventDefault();event.stopPropagation();loadUserProfile(target.dataset.userSlug);},true);
    content.addEventListener("keydown",event=>{if((event.key==="Enter"||event.key===" ")&&event.target.matches(".forum-user-link[data-user-slug]")){event.preventDefault();event.stopPropagation();loadUserProfile(event.target.dataset.userSlug);}});
    content.addEventListener("pointerover",event=>{const anchor=event.target&&event.target.closest?event.target.closest("[data-user-slug]"):null;if(!anchor||anchor===event.relatedTarget||anchor.contains(event.relatedTarget))return;showUserHoverCard(anchor);});
    content.addEventListener("pointerout",event=>{const anchor=event.target&&event.target.closest?event.target.closest("[data-user-slug]"):null;if(!anchor||anchor===event.relatedTarget||anchor.contains(event.relatedTarget))return;hideUserHoverCard();});
    document.addEventListener("pointerover",event=>{if(event.target&&event.target.closest&&event.target.closest("#forum-user-hover-card")&&state.hoverHideTimer)clearTimeout(state.hoverHideTimer);});
    document.addEventListener("pointerout",event=>{if(event.target&&event.target.closest&&event.target.closest("#forum-user-hover-card"))hideUserHoverCard();});
  }

  function updateSidebarProfile() {
    const button=$("sidebar-profile-button"),name=$("sidebar-profile-name"),caption=$("sidebar-profile-caption"),avatar=$("sidebar-profile-avatar");
    if(!button||!name||!caption||!avatar)return;
    const user=state.loggedInUser;
    name.textContent=user?userName(user):"אורח";
    caption.textContent=user?"החשבון שלי":"כניסה לחשבון";
    avatar.replaceChildren();
    const src=user?avatarUrl(user):"";
    if(src){const img=document.createElement("img");img.src=src;img.alt="";img.loading="lazy";img.referrerPolicy="no-referrer";img.addEventListener("error",()=>{avatar.textContent=(userName(user)||"א").charAt(0);},{once:true});avatar.append(img);}
    else avatar.textContent=(user?userName(user):"א").trim().charAt(0)||"א";
    avatar.classList.toggle("avatar-fallback",!src);
    button.title=user?"פתיחת תפריט החשבון":"כניסה לחשבון הפורום";

  }

  function closeProfileMenu() {
    const menu=$("profile-dropdown"),button=$("sidebar-profile-button");
    if(menu)menu.hidden=true;
    if(button)button.setAttribute("aria-expanded","false");
  }

  function openProfileRoute(suffix) {
    if(!state.loggedInUser){$("login-dialog").showModal();return;}
    const slug=state.loggedInUser.userslug||state.loggedInUser.username;
    if(!slug)return;
    closeProfileMenu();
    openNotificationTarget(FORUM_BASE_URL+"/user/"+encodeURIComponent(slug)+(suffix||""));
  }

  async function loadUserSettings(userslug){
    if(!state.loggedInUser){$("login-dialog").showModal();return;}
    const slug=userslug||state.loggedInUser.userslug||state.loggedInUser.username,selfSlug=state.loggedInUser.userslug||state.loggedInUser.username;
    if(slug&&selfSlug&&String(slug)!==String(selfSlug)){showStatus("אפשר לערוך רק את הגדרות החשבון המחובר.",true);return;}
    state.view="user-settings";state.currentUser=slug;pushForumHistory("/user/"+encodeURIComponent(slug)+"/settings");updateTabs();setLoading("טוען הגדרות משתמש…");const request=++state.requestId;
    try{const data=await requestJson("/api/user/"+encodeURIComponent(slug)+"/settings");if(request!==state.requestId)return;renderUserSettings(data.user||data);}
    catch(error){if(request!==state.requestId)return;showStatus("לא ניתן לטעון את הגדרות המשתמש: "+error.message,true);renderRetry("הגדרות החשבון לא זמינות כרגע.");}
  }
  function renderUserSettings(user){
    const settings=user.settings||{},container=document.createElement("div");
    container.append(sectionHeading("הגדרות משתמש","ההגדרות נטענות ונשמרות בחשבון הפורום המקורי."),makeButton("חזרה לפרופיל","secondary-button back-button",()=>loadUserProfile(user.userslug||state.currentUser)));
    const form=document.createElement("form");form.className="user-settings-form";
    const labels={showemail:"הצגת כתובת דוא״ל בפרופיל",showfullname:"הצגת שם מלא בפרופיל",usePagination:"שימוש בעימוד במקום גלילה רציפה",topicsPerPage:"מספר דיונים בעמוד",postsPerPage:"מספר הודעות בעמוד",unreadCutoff:"מספר הימים שבהם דיון נחשב שלא נקרא",userLang:"שפת ממשק הפורום",acpLang:"שפת ממשק הניהול",dailyDigestFreq:"תדירות קבלת סיכום",bootswatchSkin:"ערכת עיצוב",homePageRoute:"דף הבית בכניסה לפורום",topicPostSort:"סדר ברירת מחדל של הודעות בדיון",categoryTopicSort:"סדר ברירת מחדל של דיונים בקטגוריה",openOutgoingLinksInNewTab:"פתיחת קישורים חיצוניים בכרטיסייה חדשה",followTopicsOnCreate:"מעקב אחר דיונים שיצרתי",followTopicsOnReply:"מעקב אחר דיונים שהגבתי בהם",topicSearchEnabled:"הפעלת חיפוש בתוך דיון",scrollToMyPost:"גלילה להודעה שלי לאחר פרסום",hideReadNotifications:"הסתרת התראות שכבר נקראו",disableIncomingChats:"מניעת קבלת צ׳אטים חדשים",sendChatNotifications:"קבלת התראות על צ׳אטים",sendPostNotifications:"קבלת התראות על הודעות"};
    const boolKeys=new Set(["showemail","showfullname","usePagination","openOutgoingLinksInNewTab","followTopicsOnCreate","followTopicsOnReply","topicSearchEnabled","scrollToMyPost","hideReadNotifications","disableIncomingChats","sendChatNotifications","sendPostNotifications"]),numKeys=new Set(["topicsPerPage","postsPerPage","unreadCutoff"]);
    const fields=Object.keys(settings).filter(key=>key!=="uid"&&(Object.prototype.hasOwnProperty.call(labels,key)||key.startsWith("notificationType_")));
    const notificationLabels={"new-chat":"הודעות צ׳אט חדשות","new-group-chat":"צ׳אט קבוצתי חדש","new-public-chat":"הודעה בקבוצה ציבורית","new-reply":"תגובה לדיון","post-edit":"עריכת הודעה","upvote":"קבלת לייק","new-topic":"דיון חדש","new-topic-with-tag":"דיון חדש בתגית במעקב","new-topic-in-category":"דיון חדש בקטגוריה במעקב","follow":"משתמש חדש שעוקב אחריי","group-invite":"הזמנה לקבוצה","group-leave":"עזיבת קבוצה","mention":"אזכור שלי בהודעה","new-reward":"קבלת תגמול","new-register":"הרשמה חדשה","post-queue":"הודעה ממתינה","new-post-flag":"דיווח על הודעה","new-user-flag":"דיווח על משתמש","group-request-membership":"בקשת הצטרפות לקבוצה"};
    fields.forEach(key=>{
      const row=document.createElement("label");row.className="user-setting-row";const caption=document.createElement("span");caption.textContent=labels[key]||(key.startsWith("notificationType_")?"התראות: "+(notificationLabels[key.slice(16)]||key.slice(16)):"");row.append(caption);let input;
      if(boolKeys.has(key)){input=document.createElement("input");input.type="checkbox";input.checked=settings[key]===true||settings[key]===1||settings[key]==="1"||settings[key]==="true";}
      else if(numKeys.has(key)){input=document.createElement("input");input.type="number";input.min=key==="unreadCutoff"?"0":"1";input.max="100";input.value=String(settings[key]??"");}
      else{
        input=document.createElement("select");let options=[];
        if(key==="userLang")options=(user.languages||[]).map(x=>[x.code,x.name]);
        else if(key==="acpLang")options=(user.acpLanguages||[]).map(x=>[x.code,x.name]);
        else if(key==="dailyDigestFreq")options=(user.dailyDigestFreqOptions||[]).map(x=>[x.value,x.name]);
        else if(key==="bootswatchSkin")options=(user.bootswatchSkinOptions||[]).map(x=>[x.value,x.name]);
        else if(key==="homePageRoute")options=(user.homePageRoutes||[]).map(x=>[x.route,x.name]);
        else if(key.startsWith("notificationType_"))options=[["none","ללא"],["notification","התראה בפורום"],["email","דוא״ל"],["notificationemail","התראה ודוא״ל"]];
        else if(key==="topicPostSort")options=[["oldest_to_newest","מהישן לחדש"],["newest_to_oldest","מהחדש לישן"],["most_votes","לפי הצבעות"]];
        else if(key==="categoryTopicSort")options=[["newest_to_oldest","החדשים תחילה"],["oldest_to_newest","הישנים תחילה"],["most_posts","לפי מספר הודעות"],["most_votes","לפי הצבעות"]];
        if(options.length)options.forEach(([value,label])=>{const o=document.createElement("option");o.value=String(value);o.textContent=String(label||value);input.append(o);});
        else{input=document.createElement("input");input.type="text";}
        input.value=String(settings[key]??"");
      }
      input.dataset.settingKey=key;input.dataset.settingType=boolKeys.has(key)?"boolean":numKeys.has(key)?"number":"string";row.append(input);form.append(row);
    });
    if(!fields.length){const empty=document.createElement("p");empty.className="field-help";empty.textContent="שרת הפורום לא מסר הגדרות הניתנות לעריכה דרך הממשק הזה.";form.append(empty);}
    const actions=document.createElement("div");actions.className="dialog-actions";
    const save=makeButton("שמירת הגדרות","primary-button",async()=>{const changed={};form.querySelectorAll("[data-setting-key]").forEach(input=>{const key=input.dataset.settingKey,type=input.dataset.settingType;changed[key]=type==="boolean"?(input.checked?"1":"0"):type==="number"?String(Math.max(Number(input.min)||0,Math.min(Number(input.max)||100,Number(input.value)||0))):input.value;});save.disabled=true;save.textContent="שומר…";try{await writeJson("/api/v3/users/"+encodeURIComponent(user.uid||state.loggedInUser.uid)+"/settings","PUT",{settings:changed});showStatus("הגדרות החשבון נשמרו בהצלחה.");await loadUserSettings(user.userslug||state.currentUser);}catch(error){showStatus("שמירת ההגדרות נכשלה: "+error.message,true);save.disabled=false;save.textContent="שמירת הגדרות";}});
    actions.append(save);form.append(actions);container.append(form);$("forum-content").replaceChildren(container);
  }
  async function loadUserEditProfile(userslug){
    if(!state.loggedInUser){$("login-dialog").showModal();return;}
    const slug=userslug||state.loggedInUser.userslug||state.loggedInUser.username;
    if(String(slug)!==String(state.loggedInUser.userslug||state.loggedInUser.username)){showStatus("אפשר לערוך רק את הפרופיל של החשבון המחובר.",true);return;}
    state.view="user-edit";state.currentUser=slug;pushForumHistory("/user/"+encodeURIComponent(slug)+"/edit");setLoading("טוען פרטי פרופיל…");const request=++state.requestId;
    try{const data=await requestJson("/api/user/"+encodeURIComponent(slug)+"/edit");if(request!==state.requestId)return;renderUserEditProfile(data.user||data);}
    catch(error){if(request!==state.requestId)return;showStatus("לא ניתן לטעון את טופס עריכת הפרופיל: "+error.message,true);renderRetry("טופס עריכת הפרופיל אינו זמין כרגע.");}
  }
  function renderUserEditProfile(user){
    const container=document.createElement("div");container.append(sectionHeading("עריכת פרופיל","הפרטים נשמרים בחשבון הפורום שלך."),makeButton("חזרה לפרופיל","secondary-button back-button",()=>loadUserProfile(user.userslug||state.currentUser)));
    const form=document.createElement("form");form.className="user-settings-form";
    [["fullname","שם מלא"],["website","אתר אישי"],["location","מיקום"],["signature","חתימה"],["aboutme","על עצמי"]].forEach(([key,label])=>{
      if((key==="aboutme"&&user.allowAboutMe===false)||(key==="signature"&&user.allowSignature===false))return;
      const wrap=document.createElement("label");wrap.className="user-setting-row user-setting-column";const title=document.createElement("span");title.textContent=label;
      const input=key==="signature"||key==="aboutme"?document.createElement("textarea"):document.createElement("input");if(input.tagName==="TEXTAREA")input.rows=key==="aboutme"?5:3;input.value=String(user[key]||"");input.dataset.profileKey=key;wrap.append(title,input);form.append(wrap);
    });
    const actions=document.createElement("div");actions.className="dialog-actions";const save=makeButton("שמירת פרופיל","primary-button",async()=>{
      const body={};form.querySelectorAll("[data-profile-key]").forEach(input=>body[input.dataset.profileKey]=input.value);save.disabled=true;save.textContent="שומר…";
      try{await writeJson("/api/v3/users/"+encodeURIComponent(user.uid||state.loggedInUser.uid),"PUT",body);showStatus("פרטי הפרופיל נשמרו.");await loadUserProfile(user.userslug||state.currentUser);}
      catch(error){showStatus("לא ניתן לשמור את הפרופיל: "+error.message,true);save.disabled=false;save.textContent="שמירת פרופיל";}
    });actions.append(save);form.append(actions);container.append(form);$("forum-content").replaceChildren(container);
  }

  function renderDrafts() {
    state.view="drafts";updateTabs();showStatus("");
    const container=document.createElement("div");
    container.append(sectionHeading("טיוטות","טיוטות שנשמרו אוטומטית במכשיר זה."));
    const list=document.createElement("div");list.className="drafts-list";
    const prefix="otzaria-forum-draft:",items=[];
    try{
      for(let i=0;i<localStorage.length;i++){
        const key=localStorage.key(i);if(!key||!key.startsWith(prefix))continue;
        const value=localStorage.getItem(key)||"";if(!value.trim())continue;
        items.push({key,value});
      }
    }catch(_){}
    items.sort((a,b)=>a.key.localeCompare(b.key));
    if(!items.length){const empty=document.createElement("div");empty.className="empty-state";empty.textContent="אין כרגע טיוטות שמורות.";list.append(empty);}
    items.forEach((item,index)=>{
      const card=document.createElement("article");card.className="draft-card";
      const title=document.createElement("strong");title.textContent="טיוטה "+(index+1);
      const preview=document.createElement("p");preview.textContent=item.value.slice(0,220)+(item.value.length>220?"…":"");
      const actions=document.createElement("div");actions.className="draft-actions";
      const edit=makeButton("צפייה ועריכה","secondary-button",()=>{
        const dialog=document.createElement("dialog");dialog.className="draft-edit-dialog";
        const form=document.createElement("form");form.method="dialog";
        const heading=document.createElement("h2");heading.textContent="עריכת טיוטה";
        const area=document.createElement("textarea");area.value=item.value;area.rows=12;
        const row=document.createElement("div");row.className="draft-actions";
        const save=makeButton("שמירת שינויים","primary-button",()=>{try{localStorage.setItem(item.key,area.value);dialog.close();dialog.remove();renderDrafts();}catch(_){showStatus("לא ניתן לשמור את הטיוטה.",true);}});
        const cancel=makeButton("סגירה","secondary-button",()=>{dialog.close();dialog.remove();});
        row.append(save,cancel);form.append(heading,area,row);dialog.append(form);document.body.append(dialog);dialog.showModal();
      });
      const remove=makeButton("מחיקה","secondary-button",()=>{try{localStorage.removeItem(item.key);renderDrafts();}catch(_){showStatus("לא ניתן למחוק את הטיוטה.",true);}});
      actions.append(edit,remove);card.append(title,preview,actions);list.append(card);
    });
    container.append(list);$("forum-content").replaceChildren(container);
    const count=$("sidebar-drafts-count");if(count){count.textContent=String(items.length);count.hidden=!items.length;}
  }

  async function loadForumTerms() {
    pushForumHistory("/terms");state.view="terms";updateTabs();showStatus("");setLoading("טוען את חוקי הפורום…");
    const request=++state.requestId;
    try{
      const response=await requestRaw("/terms",{headers:{"Accept":"text/html,application/xhtml+xml"}});
      if(!response.ok)throw new Error("שרת הפורום החזיר שגיאת HTTP "+response.status);
      if(request!==state.requestId)return;
      const parsed=new DOMParser().parseFromString(response.text,"text/html");
      const source=parsed.querySelector("main")||parsed.querySelector("#content")||parsed.querySelector(".container")||parsed.body;
      const safe=document.createElement("div");safe.className="terms-document";
      const allowed=new Set(["H1","H2","H3","H4","H5","H6","P","UL","OL","LI","STRONG","B","EM","I","U","HR","BR","BLOCKQUOTE","CODE","PRE","A","DIV","SPAN"]);
      const copy=(from,to)=>{
        Array.from(from.childNodes).forEach(node=>{
          if(node.nodeType===Node.TEXT_NODE){to.append(document.createTextNode(node.nodeValue||""));return;}
          if(node.nodeType!==Node.ELEMENT_NODE)return;
          const tag=node.tagName;
          if(["SCRIPT","STYLE","IFRAME","OBJECT","FORM","BUTTON","INPUT","SVG"].includes(tag))return;
          const next=allowed.has(tag)?document.createElement(tag.toLowerCase()):document.createDocumentFragment();
          if(tag==="A"&&node.getAttribute("href")){
            try{const u=new URL(node.getAttribute("href"),"https://otzaria.org");if(u.protocol==="https:"){next.setAttribute("href",u.href);next.setAttribute("rel","noopener noreferrer");}}
            catch(_){}
          }
          copy(node,next);to.append(next);
        });
      };
      copy(source,safe);
      if(!safe.textContent.trim())throw new Error("לא נמצא תוכן חוקי הפורום בדף שהתקבל.");
      const container=document.createElement("div");container.append(sectionHeading("חוקי הפורום","תוכן חוקי הפורום נטען לתוך התוסף; אין מעבר לאתר החיצוני."),safe);
      $("forum-content").replaceChildren(container);
      $("connection-label").textContent="חוקי הפורום המקוריים";
    }catch(error){if(request!==state.requestId)return;showStatus("לא ניתן לטעון את חוקי הפורום: "+error.message,true);renderRetry("לא ניתן להציג כרגע את חוקי הפורום בתוך התוסף.");}
  }

  async function loadUnsolved() {
    pushForumHistory("/unsolved");state.view="unsolved";updateTabs();showStatus("");setLoading("טוען דיונים שלא נפתרו…");
    const request=++state.requestId;
    try{
      const data=await requestJson("/api/unsolved");
      if(request!==state.requestId)return;
      state.lastData=data;renderTopics(normalizeTopics(data),"דיונים שלא נפתרו");
    }catch(error){if(request!==state.requestId)return;showStatus("לא ניתן לטעון דיונים שלא נפתרו: "+error.message,true);renderRetry("רשימת הדיונים שלא נפתרו אינה זמינה כרגע.");}
  }

  function wireUi() {
    wireUserHoverCard();
    // Keep every same-forum link inside this plugin instead of handing it to the
    // host browser. External links retain their normal external-browser behavior.
    document.addEventListener("click",(event)=>{
      const anchor=event.target&&event.target.closest?event.target.closest("#forum-content a[href]"):null;
      if(!anchor||event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
      let target;try{target=new URL(anchor.getAttribute("href"),FORUM_BASE_URL+"/");}catch(_){return;}
      const origin=new URL(FORUM_BASE_URL).origin,prefix=new URL(FORUM_BASE_URL).pathname.replace(/\/$/,""),path=target.pathname;
      const internal=target.origin===origin&&(path===prefix||path.startsWith(prefix+"/")||/^\/(topic|category|post|user|tag|tags|popular|unread|recent|search|users|groups)(\/|$)/.test(path));
      if(!internal)return;event.preventDefault();event.stopImmediatePropagation();event.stopPropagation();void openNotificationTarget(target.href);
    },true);
    $("settings-button").addEventListener("click",openSettings);
    if($("status-message-close"))$("status-message-close").addEventListener("click",hideStatusToast);
    if($("text-appearance-button"))$("text-appearance-button").addEventListener("click",()=>{$("settings-dialog").close();loadTextAppearanceSettings();});
    const collapsedKey="otzaria-forum-sidebars-collapsed:v1";
    const setSidebarsCollapsed=(collapsed)=>{
      const layout=$("forum-layout");if(!layout)return;
      layout.classList.toggle("sidebars-collapsed",Boolean(collapsed));
      const button=$("sidebar-collapse-button");
      if(button){button.setAttribute("aria-expanded",collapsed?"false":"true");button.title=collapsed?"הרחבת שני סרגלי הצד":"כיווץ שני סרגלי הצד";const label=button.querySelector(".sidebar-label");if(label)label.textContent=collapsed?"הרחבת סרגלים":"כיווץ סרגלים";}
      try{localStorage.setItem(collapsedKey,collapsed?"1":"0");}catch(_){}
    };
    let savedCollapsed=false;try{savedCollapsed=localStorage.getItem(collapsedKey)==="1";}catch(_){}
    setSidebarsCollapsed(savedCollapsed);
    if($("sidebar-collapse-button"))$("sidebar-collapse-button").addEventListener("click",()=>setSidebarsCollapsed(!$("forum-layout").classList.contains("sidebars-collapsed")));
    if($("sidebar-toggle"))$("sidebar-toggle").addEventListener("click",()=>{const layout=$("forum-layout");if(!layout)return;const opened=layout.classList.toggle("sidebars-open-mobile");$("sidebar-toggle").setAttribute("aria-expanded",opened?"true":"false");$("sidebar-toggle").title=opened?"הסתרת סרגלי הצד":"הצגת סרגלי הצד";});
    document.querySelectorAll("[data-forum-view]").forEach(button=>button.addEventListener("click",()=>{const v=button.dataset.forumView;if(v==="categories")loadCategories();else if(v==="terms")loadForumTerms();else if(v==="unsolved")loadUnsolved();else if(v==="drafts")renderDrafts();else if(v==="unread")loadUnread();else if(v==="recent")loadRecent();else if(v==="popular")loadPopular();else if(v==="tags")loadTags();else if(v==="groups")loadGroups();else if(v==="users")loadUsers();else if(v==="notifications")loadNotifications();else if(v==="chats")openSidebarPreview("chats");else if(v==="guides")loadCategory(13,"guides","מדריכים");}));
    if ($("theme-button")) $("theme-button").addEventListener("click", toggleThemeMode);
    if ($("back-button")) $("back-button").addEventListener("click", () => history.back());
    if ($("forward-button")) $("forward-button").addEventListener("click", () => history.forward());
    $("blocked-settings").addEventListener("click", openSettings);
    $("refresh-button").addEventListener("click", refreshCurrent);
    // The former horizontal tab strip was removed; the sidebars are the sole navigation.
    if($("logout-button"))$("logout-button").addEventListener("click", logoutFromForum);
    $("account-button").addEventListener("click", () => {
      if (state.loggedInUser) {
        const slug = state.loggedInUser.userslug || state.loggedInUser.username;
        if (slug) loadUserProfile(slug);
      } else $("login-dialog").showModal();
    });
    $("login-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const button = $("login-submit");
      button.disabled = true;
      button.textContent = "מתחבר…";
      try {
        await loginToForum($("login-username").value.trim(), $("login-password").value);
      } catch (error) {
        showStatus(error.message, true);
      } finally {
        button.disabled = false;
        button.textContent = "כניסה";
      }
    });
    if($("sidebar-search-open"))$("sidebar-search-open").addEventListener("click",openSearchDialog);
    if($("sidebar-profile-button"))$("sidebar-profile-button").addEventListener("click",()=>{
      const menu=$("profile-dropdown"),button=$("sidebar-profile-button"),open=menu.hidden;menu.hidden=!open;button.setAttribute("aria-expanded",open?"true":"false");
      if(open){menu.style.position="fixed";menu.style.left="8px";menu.style.right="auto";const rect=button.getBoundingClientRect();requestAnimationFrame(()=>{const width=menu.getBoundingClientRect().width||270,height=menu.getBoundingClientRect().height||320;menu.style.left=Math.max(8,Math.min(window.innerWidth-width-8,rect.left))+"px";menu.style.top=Math.max(8,Math.min(window.innerHeight-height-8,rect.bottom+6))+"px";});}
    });
    if($("profile-open-button"))$("profile-open-button").addEventListener("click",()=>{closeProfileMenu();if(state.loggedInUser)loadUserProfile(state.loggedInUser.userslug||state.loggedInUser.username);else $("login-dialog").showModal();});
    if($("profile-favorites-button"))$("profile-favorites-button").addEventListener("click",()=>openProfileRoute("/bookmarks"));
    if($("profile-edit-button"))$("profile-edit-button").addEventListener("click",()=>openProfileRoute("/edit"));
    if($("profile-settings-button"))$("profile-settings-button").addEventListener("click",()=>openProfileRoute("/settings"));
    if($("profile-logout-button"))$("profile-logout-button").addEventListener("click",()=>{closeProfileMenu();logoutFromForum();});
    document.querySelectorAll("[data-user-status]").forEach(b=>b.remove());
    document.addEventListener("click",event=>{if(!event.target.closest(".profile-menu-wrap"))closeProfileMenu();});
    document.addEventListener("keydown",event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==="k"){event.preventDefault();openSearchDialog();}});
    document.addEventListener("keydown", event => {
      const typing = event.target && event.target.matches && event.target.matches("input,textarea,select,[contenteditable='true']");
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "r" && !typing) { event.preventDefault(); refreshCurrent(); }
      else if (event.altKey && event.key === "ArrowLeft") { event.preventDefault(); history.back(); }
      else if (event.altKey && event.key === "ArrowRight") { event.preventDefault(); history.forward(); }
      else if (event.key === "Escape" && !typing) document.querySelectorAll(".emoji-picker").forEach(node => node.remove());
    });
    if($("reset-usage-button"))$("reset-usage-button").addEventListener("click",async()=>{state.dayKey=localDayKey();state.usedMs=0;await persist();renderUsage();state.lastTick=activeNow()?Date.now():null;showStatus("מונה זמן השימוש היומי אופס.");});
    $("settings-form").addEventListener("submit", async (event) => {
      if (event.submitter && event.submitter.value === "cancel") return;
      event.preventDefault();
      state.limitMinutes = clampLimit($("daily-limit").value);
      await persist();
      renderUsage();
      $("settings-dialog").close();
      state.lastTick = activeNow() ? Date.now() : null;
    });
  }

  function applyTheme(theme) {
    if (!theme || typeof theme !== "object") return;
    const root = document.documentElement;
    if (theme.mode) root.style.colorScheme = theme.mode;
    const colorNames = ["primary","onPrimary","primaryContainer","onPrimaryContainer","secondary","onSecondary","secondaryContainer","onSecondaryContainer","tertiary","onTertiary","tertiaryContainer","onTertiaryContainer","surface","onSurface","onSurfaceVariant","surfaceContainerLowest","surfaceContainerLow","surfaceContainer","surfaceContainerHigh","surfaceContainerHighest","error","onError","errorContainer","onErrorContainer","outline","outlineVariant","inverseSurface","onInverseSurface","inversePrimary","shadow","scrim","surfaceTint"];
    if (theme.colorScheme) colorNames.forEach((key) => {
      if (theme.colorScheme[key]) root.style.setProperty("--color-" + key.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase()), theme.colorScheme[key]);
    });
    const surfaceNames = ["reader","panel","card","topBar","regionBorder","warning","onWarning","warningContainer","onWarningContainer"];
    if (theme.surfaces) surfaceNames.forEach((key) => {
      if (theme.surfaces[key]) root.style.setProperty("--surface-" + key.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase()), theme.surfaces[key]);
    });
    if (theme.radius) root.style.setProperty("--radius", theme.radius + "px");
    if (theme.spacing) Object.entries(theme.spacing).forEach(([key, value]) => root.style.setProperty("--space-" + key, value + "px"));
    if (theme.density) {
      if (theme.density.topBarHeight) root.style.setProperty("--top-bar-height", theme.density.topBarHeight + "px");
      if (theme.density.fieldHeight) root.style.setProperty("--field-height", theme.density.fieldHeight + "px");
    }
    if (theme.typography) {
      const font = theme.typography.uiFont || theme.typography.uiFontFamily;
      if (font) root.style.setProperty("--font-ui", font);
    }
  }

  async function boot(payload) {
    if (state.booted) return;
    state.booted = true;
    await loadState();
    wireUi();
    await checkSession();
    if(payload&&payload.theme)applyTheme(payload.theme);
    applyTextAppearance();
    state.lastTick=activeNow()?Date.now():null;
    if (isBlocked()) return;
    if (!hostAvailable()) {
      $("connection-label").textContent = "תצוגה מקדימה — נדרשת פתיחה באוצריא";
      showStatus("כדי לקרוא את הפורום יש לפתוח את התוסף מתוך אוצריא.", true);
      renderRetry("החיבור לפורום זמין מתוך אוצריא בלבד.");
      return;
    }
    history.replaceState({...(history.state||{}),forumPath:state.loggedInUser?"/unread":"/",forumScrollTop:0},"",location.href);
    updateSidebarProfile();
    if(state.loggedInUser){await refreshSidebarBadges();loadUnread();}else{loadCategories();}
  }

  if (hostAvailable() && typeof window.Otzaria.on === "function") {
    window.Otzaria.on("plugin.boot", boot);
    window.Otzaria.on("theme.changed", applyTheme);
    window.Otzaria.on("plugin.resumed", () => {
      state.lastTick = activeNow() ? Date.now() : null;
      if (!isBlocked() && !$("forum-content").children.length) refreshCurrent();
    });
    window.Otzaria.on("plugin.suspended", () => { tick(); state.lastTick = null; });
  } else {
    state.booted = true;
    loadState().then(() => {
      wireUi();
      $("connection-label").textContent = "תצוגה מקדימה — נדרשת פתיחה באוצריא";
      renderRetry("החיבור לשרת הפורום מתבצע מתוך אוצריא.");
    });
  }

  window.addEventListener("popstate", restoreForumHistory);
  try { state.themeMode = localStorage.getItem("otzaria-forum-theme") || "system"; } catch (_) {}
  document.documentElement.dataset.forumTheme = state.themeMode;
  if ($("theme-button")) $("theme-button").textContent = state.themeMode === "dark" ? "☾" : state.themeMode === "light" ? "☀" : "◐";
  applyTextAppearance();
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { tick(); state.lastTick = null; }
    else state.lastTick = activeNow() ? Date.now() : null;
  });
  window.addEventListener("pagehide", () => { tick(); });
  setInterval(tick, 10000);
  setInterval(refreshChatRoomSilently, 15000);
  setInterval(refreshSidebarBadges, 45000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && state.booted && state.loggedInUser) refreshSidebarBadges(); });
})();