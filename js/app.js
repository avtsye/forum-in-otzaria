(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const STORAGE_KEY = "forum-in-otzaria.state.v3";
  const FORUM_BASE_URL = "https://otzaria.org/forum";
  const DEFAULT_LIMIT = 30;
  const MAX_LIMIT = 1440;
  const state = {
    limitMinutes: DEFAULT_LIMIT,
    dayKey: localDayKey(),
    usedMs: 0,
    lastTick: null,
    booted: false,
    view: "recent",
    returnView: "recent",
    currentTopic: null,
    requestId: 0,
    lastData: null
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
      console.warn("[פורום אוצריא] " + method, error);
      throw error;
    }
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

  function showStatus(message, isError = false) {
    const element = $("status-message");
    element.textContent = message;
    element.dataset.error = isError ? "true" : "false";
    element.hidden = !message;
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

  function htmlToText(value) {
    const source = safeText(value);
    if (!source) return "";
    const parser = new DOMParser();
    const documentFragment = parser.parseFromString(source, "text/html");
    return (documentFragment.body.textContent || "").replace(/\s+/g, " ").trim();
  }

  async function requestJson(path) {
    if (!hostAvailable()) {
      throw new Error("יש לפתוח את התוסף מתוך אוצריא כדי להתחבר לשרת הפורום.");
    }
    const url = new URL(FORUM_BASE_URL + path).toString();
    const stream = window.Otzaria.call("network.fetchStream", {
      url,
      method: "GET",
      headers: { "Accept": "application/json" },
      timeoutMs: 30000
    });
    let status = null;
    let text = "";
    for await (const chunk of stream) {
      if (chunk.type === "response") {
        status = chunk.status;
        if (!chunk.ok) throw new Error("שרת הפורום החזיר שגיאת HTTP " + chunk.status);
      } else if (chunk.type === "data") {
        text += chunk.body || "";
        if (text.length > 2500000) throw new Error("תגובת הפורום גדולה מדי להצגה.");
      }
    }
    if (status === null) throw new Error("לא התקבלה תשובה משרת הפורום.");
    try { return JSON.parse(text); }
    catch (_) { throw new Error("שרת הפורום לא החזיר נתוני JSON תקינים. ייתכן שהכתובת השתנתה או שנדרשת גישה אחרת."); }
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

  function avatarUrl(user) {
    if (!user || typeof user !== "object") return "";
    let candidate = user.picture || user.avatar || user.uploadedpicture || user.profileImage || "";
    if (!candidate || typeof candidate !== "string") return "";
    try {
      if (candidate.startsWith("/") && !candidate.startsWith("/forum/")) candidate = FORUM_BASE_URL + candidate;
      const url = new URL(candidate, FORUM_BASE_URL + "/");
      return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : "";
    } catch (_) { return ""; }
  }

  function createAvatar(user, size = "normal") {
    const wrapper = document.createElement("span");
    wrapper.className = "user-avatar" + (size === "small" ? " user-avatar-small" : "");
    const name = userName(user) || "משתמש";
    wrapper.setAttribute("aria-label", name);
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
    state.currentTopic = { tid: String(tid), slug: topicSlug(topic), title: safeText(topic.titleRaw || topic.title || topic.name) };
    loadTopic(state.currentTopic);
  }

  async function loadRecent() {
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
    state.view = "topic";
    updateTabs();
    showStatus("");
    setLoading("טוען את הדיון…");
    const request = ++state.requestId;
    try {
      const data = await requestJson("/api/topic/" + encodeURIComponent(topic.tid) + "/" + encodeURIComponent(topic.slug) + "/1");
      if (request !== state.requestId) return;
      renderTopic(data, topic);
      $("connection-label").textContent = "דיון מהפורום המקורי";
    } catch (error) {
      if (request !== state.requestId) return;
      showStatus(error.message, true);
      renderRetry("לא ניתן לפתוח את הדיון.");
    }
  }

  async function searchForum(term) {
    const query = term.trim();
    if (!query) return loadRecent();
    state.view = "search";
    updateTabs();
    showStatus("");
    setLoading("מחפש בפורום…");
    const request = ++state.requestId;
    try {
      const data = await requestJson("/api/search?term=" + encodeURIComponent(query));
      if (request !== state.requestId) return;
      renderSearchResults(data, query);
    } catch (error) {
      if (request !== state.requestId) return;
      showStatus(error.message, true);
      renderRetry("החיפוש לא הצליח.");
    }
  }

  function updateTabs() {
    $("recent-tab").classList.toggle("active", state.view === "recent");
    $("categories-tab").classList.toggle("active", state.view === "categories");
  }

  function renderRetry(message) {
    const wrapper = document.createElement("div");
    wrapper.className = "empty-state";
    const text = document.createElement("p");
    text.textContent = message;
    wrapper.append(text, makeButton("ניסיון חוזר", "secondary-button", refreshCurrent));
    $("forum-content").replaceChildren(wrapper);
  }

  function renderTopics(topics, title) {
    const container = document.createElement("div");
    container.append(sectionHeading(title, "הנתונים נטענים ישירות מהפורום המקורי."));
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
      button.className = "topic-card";
      const authorUser = topic.user || topic.teaser && topic.teaser.user || topic.lastpost && topic.lastpost.user || {};
      const authorRow = document.createElement("span");
      authorRow.className = "topic-author-row";
      const authorName = document.createElement("span");
      authorName.className = "topic-author-name";
      authorName.textContent = userName(authorUser) || "משתמש הפורום";
      authorRow.append(authorName);

      const details = document.createElement("span");
      details.className = "topic-card-main";
      const titleNode = document.createElement("span");
      titleNode.className = "topic-title";
      titleNode.textContent = safeText(topic.title || topic.titleRaw || "דיון ללא כותרת");
      const meta = document.createElement("span");
      meta.className = "topic-meta";
      const category = topic.category && (topic.category.name || topic.category);
      const replies = topic.postcount !== undefined ? Math.max(0, Number(topic.postcount) - 1) + " תגובות" : "";
      [category, replies].filter(Boolean).forEach((value) => {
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
    $("forum-content").replaceChildren(container);
  }

  function renderCategories(categories) {
    const container = document.createElement("div");
    container.append(sectionHeading("קטגוריות", "בחירת קטגוריה תפתח את הדיונים שבה."));
    const list = document.createElement("div");
    list.className = "category-list";
    const addCategory = (category, depth = 0) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "category-card";
      button.style.marginInlineStart = Math.min(depth, 3) * 12 + "px";
      const name = document.createElement("span");
      name.className = "category-name";
      name.textContent = safeText(category.name || category.label || "קטגוריה");
      const description = document.createElement("span");
      description.className = "category-description";
      description.textContent = htmlToText(category.description || "");
      button.append(name);
      if (description.textContent) button.append(description);
      const children = Array.isArray(category.children) ? category.children : [];
      if (children.length) {
        const childNames = document.createElement("span");
        childNames.className = "category-children";
        children.slice(0, 8).forEach((child) => {
          const chip = document.createElement("span");
          chip.className = "category-child";
          chip.textContent = safeText(child.name);
          childNames.append(chip);
        });
        button.append(childNames);
      }
      const cid = category.cid || category.category_id || category.id;
      button.addEventListener("click", () => {
        if (cid) loadCategory(cid, category.slug || topicSlug(category), category.name || "");
      });
      list.append(button);
      children.forEach((child) => addCategory(child, depth + 1));
    };
    categories.forEach((category) => addCategory(category));
    if (!categories.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "השרת לא החזיר קטגוריות להצגה.";
      list.append(empty);
    }
    container.append(list);
    $("forum-content").replaceChildren(container);
  }

  async function loadCategory(cid, slug, name) {
    state.view = "category";
    updateTabs();
    showStatus("");
    setLoading("טוען דיוני קטגוריה…");
    const request = ++state.requestId;
    try {
      const data = await requestJson("/api/category/" + encodeURIComponent(cid) + "/" + encodeURIComponent(slug) + "/1");
      if (request !== state.requestId) return;
      renderTopics(normalizeTopics(data), name || "דיוני הקטגוריה");
    } catch (error) {
      if (request !== state.requestId) return;
      showStatus(error.message, true);
      renderRetry("לא ניתן לטעון את דיוני הקטגוריה.");
    }
  }

  function renderSearchResults(data, query) {
    const posts = normalizeTopics(data);
    const topics = [];
    const seen = new Set();
    posts.forEach((post) => {
      const topic = post.topic || post;
      const tid = topic.tid || topic.topic_id || post.tid;
      if (tid && !seen.has(String(tid))) {
        seen.add(String(tid));
        topics.push(topic);
      }
    });
    renderTopics(topics, "תוצאות חיפוש: " + query);
    if (!topics.length) showStatus("החיפוש הסתיים, אך לא נמצאו דיונים תואמים.");
  }

  function renderTopic(data, fallback) {
    const topic = data && data.topic ? data.topic : data || {};
    const container = document.createElement("div");
    const back = makeButton("חזרה לרשימה", "secondary-button back-button", () => {
      if (state.returnView === "categories") loadCategories();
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
    header.append(heading, meta);
    container.append(header);
    const posts = Array.isArray(topic.posts) ? topic.posts : Array.isArray(data.posts) ? data.posts : [];
    const list = document.createElement("div");
    list.className = "post-list";
    posts.forEach((post) => {
      const card = document.createElement("article");
      card.className = "post-card";
      const postMeta = document.createElement("div");
      postMeta.className = "post-meta";
      const authorBlock = document.createElement("div");
      authorBlock.className = "post-author";
      const author = document.createElement("strong");
      author.textContent = userName(post.user) || "משתמש";
      const authorInfo = document.createElement("div");
      authorInfo.className = "post-author-info";
      const index = document.createElement("span");
      index.textContent = post.index ? "תגובה " + post.index : "הודעה ראשונה";
      authorInfo.append(author, index);
      authorBlock.append(createAvatar(post.user), authorInfo);
      postMeta.append(authorBlock);
      const body = document.createElement("div");
      body.className = "post-body";
      body.textContent = htmlToText(post.content || post.rawContent || "");
      card.append(postMeta, body);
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
    $("forum-content").replaceChildren(container);
  }

  async function openExternal(path) {
    const url = new URL(FORUM_BASE_URL + path).toString();
    try { await hostCall("app.openUrl", { url }); }
    catch (error) { showStatus("לא ניתן לפתוח את הקישור: " + error.message, true); }
  }

  function refreshCurrent() {
    if (isBlocked()) return;
    if (state.view === "categories") return loadCategories();
    if (state.view === "topic" && state.currentTopic) return loadTopic(state.currentTopic);
    if (state.view === "search") return searchForum($("search-input").value);
    if (state.view === "category") return loadRecent();
    return loadRecent();
  }

  function openSettings() {
    $("daily-limit").value = state.limitMinutes;
    $("settings-dialog").showModal();
  }

  function wireUi() {
    $("settings-button").addEventListener("click", openSettings);
    $("blocked-settings").addEventListener("click", openSettings);
    $("refresh-button").addEventListener("click", refreshCurrent);
    $("recent-tab").addEventListener("click", loadRecent);
    $("categories-tab").addEventListener("click", loadCategories);
    $("search-form").addEventListener("submit", (event) => {
      event.preventDefault();
      searchForum($("search-input").value);
    });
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
    if (payload && payload.theme) applyTheme(payload.theme);
    state.lastTick = activeNow() ? Date.now() : null;
    if (isBlocked()) return;
    if (!hostAvailable()) {
      $("connection-label").textContent = "תצוגה מקדימה — נדרשת פתיחה באוצריא";
      showStatus("כדי לקרוא את הפורום יש לפתוח את התוסף מתוך אוצריא.", true);
      renderRetry("החיבור לפורום זמין מתוך אוצריא בלבד.");
      return;
    }
    loadRecent();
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

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { tick(); state.lastTick = null; }
    else state.lastTick = activeNow() ? Date.now() : null;
  });
  window.addEventListener("pagehide", () => { tick(); });
  setInterval(tick, 10000);
})();