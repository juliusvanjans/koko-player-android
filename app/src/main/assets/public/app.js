/**
 * Koko Player - Frontend Controller
 * Connects to the local auto-discovery & global search proxy and manages IPTV playback.
 */

const STATE = {
  config: null,
  session: null, // { server_id, server_name, server_url, username, password, user_info, server_info }
  currentSection: "dashboard",

  // Data caches
  liveCategories: [],
  liveCategoryMap: {},
  liveCache: {},
  liveStreams: [],
  activeLiveCategoryId: null,
  activeLiveStream: null,
  liveSearchScope: "all", // "all" | "category"

  vodCategories: [],
  vodCategoryMap: {},
  vodCache: {},
  activeVodCategoryId: null,
  activeVodMovie: null,
  vodSearchScope: "all", // "all" | "category"

  seriesCategories: [],
  seriesCategoryMap: {},
  seriesCache: {},
  activeSeriesCategoryId: null,
  activeSeries: null,
  seriesSearchScope: "all", // "all" | "category"

  // Global dashboard search state
  globalSearchTab: "all", // "all" | "live" | "movie" | "series"
  globalSearchData: null,

  favorites: {
    live: [],
    vod: []
  },

  hlsLive: null,
  hlsCinema: null
};

// Debounce timers & monotonic request sequence counters to prevent stale responses
const SEARCH_TIMERS = {
  live: null,
  vod: null,
  series: null,
  global: null
};

const SEARCH_SEQ = {
  live: 0,
  vod: 0,
  series: 0,
  global: 0
};

const FALLBACK_LIVE_SVG = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjOTRhM2I4IiBzdHJva2Utd2lkdGg9IjIiPjxyZWN0IHg9IjIiIHk9IjciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCI+PC9yZWN0Pjwvc3ZnPg==";
const FALLBACK_VOD_SVG = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='100%' height='100%' viewBox='0 0 24 24' fill='none' stroke='%23334155' stroke-width='1.5'><rect x='2' y='2' width='20' height='20' rx='3'/><path d='m10 8 6 4-6 4V8z'/></svg>";
const FALLBACK_SERIES_SVG = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='100%' height='100%' viewBox='0 0 24 24' fill='none' stroke='%23334155' stroke-width='1.5'><rect x='2' y='2' width='20' height='20' rx='3'/><polygon points='12 2 2 7 12 12 22 7 12 2'/></svg>";

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function matchesMultiWord(text, query) {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const hay = (text || "").toLowerCase();
  return tokens.every(tok => hay.includes(tok));
}

function rankByQuery(items, query) {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  const prefix = [];
  const phrase = [];
  const other = [];
  for (const it of items) {
    const low = (it.name || "").toLowerCase();
    if (low.startsWith(q)) prefix.push(it);
    else if (low.includes(q)) phrase.push(it);
    else other.push(it);
  }
  return prefix.concat(phrase, other);
}

function buildCategoryMap(categories) {
  const map = {};
  (categories || []).forEach(c => {
    if (c && c.category_id != null) {
      map[String(c.category_id)] = c.category_name || "";
    }
  });
  return map;
}

function buildSearchUrl(type, query, limit = 200) {
  const s = STATE.session;
  return `/api/search?server_id=${encodeURIComponent(s.server_id)}&username=${encodeURIComponent(s.username)}&password=${encodeURIComponent(s.password)}&type=${encodeURIComponent(type)}&q=${encodeURIComponent(query)}&limit=${limit}`;
}

// ==================== INITIALIZATION ====================
let LICENSE_INFO = null;
let LICENSE_POLL_TIMER = null;
let MAC_WAIT_POLL_TIMER = null;

document.addEventListener("DOMContentLoaded", async () => {
  loadFavorites();
  initClock();
  initSubtitleSystem();
  initCinemaPlayerEvents();
  await fetchAppConfig();
  await initLicenseGate();
});

async function initLicenseGate() {
  try {
    const res = await fetch("/api/license/status?refresh=1");
    const st = await res.json();
    LICENSE_INFO = st;
    populateLicenseDeviceBanner(st);

    if (!st.required || st.valid) {
      stopMacWaitPoller();
      updateTrialBanner(st);
      switchScreen("view-login");
      startLicenseHeartbeatMonitor();
      checkAutoLogin();
    } else {
      updateTrialBanner(null);
      const showReason = st.reason && !["NO_LICENSE", "NOT_ACTIVATED"].includes(st.code) ? st.reason : "";
      showLicenseGate(showReason);
    }
  } catch (e) {
    // If license endpoint unavailable, fall back to login
    switchScreen("view-login");
    checkAutoLogin();
  }
}

function renderQrToElement(containerId, url) {
  const el = document.getElementById(containerId);
  if (!el || typeof window.qrcode !== "function") return;
  try {
    const qr = window.qrcode(0, "M");
    qr.addData(url);
    qr.make();
    el.innerHTML = qr.createSvgTag({ cellSize: 3, margin: 1 });
    const svg = el.querySelector("svg");
    if (svg) {
      svg.style.width = "100%";
      svg.style.height = "100%";
      svg.style.display = "block";
    }
  } catch (e) {}
}

function populateLicenseDeviceBanner(st) {
  if (!st) return;
  const dn = document.getElementById("lic-device-name");
  const did = document.getElementById("lic-device-id");
  const macEl = document.getElementById("lic-mac-address");
  const dkeyEl = document.getElementById("lic-device-key");
  const lt = document.getElementById("license-app-title");
  if (dn && st.device_name) dn.textContent = st.device_name;
  if (did && st.device_id) did.textContent = st.device_id;
  if (macEl && st.mac_address) macEl.textContent = st.mac_address;
  if (dkeyEl && st.device_key) dkeyEl.textContent = st.device_key;
  const loginStrip = document.getElementById("login-device-strip");
  if (loginStrip) {
    loginStrip.textContent = `MAC: ${st.mac_address || "--"} • Key: ${st.device_key || "------"}`;
  }
  if (st.mac_address && st.device_key) {
    const siteBase = (window.APP_CONFIG?.website_url || STATE?.config?.website_url || "https://kokoplayer.me").replace(/\/+$/, "");
    renderQrToElement(
      "lic-qr-img",
      `${siteBase}/playlists.html?mac=${encodeURIComponent(st.mac_address)}&dkey=${encodeURIComponent(st.device_key)}`
    );
  }
  if (lt && STATE.config?.app_title) lt.textContent = STATE.config.app_title;
}

function copyTextById(elementId, btnEl) {
  const el = document.getElementById(elementId);
  if (!el) return;
  const text = (el.textContent || "").trim();
  if (!text || text.startsWith("--")) return;
  navigator.clipboard?.writeText(text).then(() => {
    if (btnEl) {
      const old = btnEl.textContent;
      btnEl.textContent = "Copied!";
      setTimeout(() => { btnEl.textContent = old; }, 1400);
    }
  }).catch(() => {});
}

function startMacWaitPoller() {
  stopMacWaitPoller();
  // Auto-check every 10s while waiting on Activation Screen so remote MAC activation unlocks hands-free
  MAC_WAIT_POLL_TIMER = setInterval(async () => {
    const view = document.getElementById("view-license");
    if (!view || !view.classList.contains("active")) {
      stopMacWaitPoller();
      return;
    }
    try {
      const res = await fetch("/api/license/status?refresh=1");
      const st = await res.json();
      LICENSE_INFO = st;
      populateLicenseDeviceBanner(st);
      if (st.valid) {
        stopMacWaitPoller();
        updateTrialBanner(st);
        switchScreen("view-login");
        startLicenseHeartbeatMonitor();
        checkAutoLogin();
      }
    } catch (e) {}
  }, 10000);
}

function stopMacWaitPoller() {
  if (MAC_WAIT_POLL_TIMER) {
    clearInterval(MAC_WAIT_POLL_TIMER);
    MAC_WAIT_POLL_TIMER = null;
  }
}

async function checkMacActivationNow() {
  const btn = document.getElementById("btn-check-mac");
  const errEl = document.getElementById("license-error");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "↻ Checking MAC...";
  }
  if (errEl) errEl.style.display = "none";

  try {
    const res = await fetch("/api/license/status?refresh=1");
    const st = await res.json();
    LICENSE_INFO = st;
    populateLicenseDeviceBanner(st);

    if (st.valid) {
      stopMacWaitPoller();
      updateTrialBanner(st);
      switchScreen("view-login");
      startLicenseHeartbeatMonitor();
      checkAutoLogin();
    } else if (errEl) {
      errEl.textContent = st.reason || "MAC not activated yet. Share your MAC Address & Device Key with your admin.";
      errEl.style.display = "block";
    }
  } catch (e) {
    if (errEl) {
      errEl.textContent = "Could not reach License Server.";
      errEl.style.display = "block";
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "↻ Check Remote MAC Activation";
    }
  }
}

function showLicenseGate(errorMessage = "") {
  stopAllPlayers();
  closeCinemaPlayer();
  closeAccountModal();
  switchScreen("view-license");
  startMacWaitPoller();
  const errEl = document.getElementById("license-error");
  if (errEl) {
    if (errorMessage) {
      errEl.textContent = errorMessage;
      errEl.style.display = "block";
    } else {
      errEl.style.display = "none";
    }
  }
}

async function handleLicenseActivate() {
  const input = document.getElementById("input-license-key");
  const key = (input ? input.value : "").trim().toUpperCase();
  const errEl = document.getElementById("license-error");
  const statusBox = document.getElementById("license-status-box");
  const statusText = document.getElementById("license-status-text");
  const btn = document.getElementById("btn-license-submit");

  if (errEl) errEl.style.display = "none";
  if (!key) {
    if (errEl) {
      errEl.textContent = "Please enter your license key.";
      errEl.style.display = "block";
    }
    return;
  }

  if (btn) btn.disabled = true;
  if (statusBox) statusBox.style.display = "flex";
  if (statusText) statusText.textContent = "Verifying license key & claiming device seat...";

  try {
    const res = await fetch("/api/license/activate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ license_key: key }),
    });
    const data = await res.json();
    LICENSE_INFO = data;
    populateLicenseDeviceBanner(data);

    if (!res.ok || !data.valid) {
      throw new Error(data.reason || "License activation failed.");
    }

    updateTrialBanner(data);
    switchScreen("view-login");
    startLicenseHeartbeatMonitor();
    checkAutoLogin();
  } catch (err) {
    if (errEl) {
      errEl.textContent = err.message || "Could not activate license.";
      errEl.style.display = "block";
    }
  } finally {
    if (btn) btn.disabled = false;
    if (statusBox) statusBox.style.display = "none";
  }
}

async function handleStartFreeTrial() {
  const errEl = document.getElementById("license-error");
  const statusBox = document.getElementById("license-status-box");
  const statusText = document.getElementById("license-status-text");
  const trialBtn = document.getElementById("btn-start-trial");

  if (errEl) errEl.style.display = "none";
  if (trialBtn) trialBtn.disabled = true;
  if (statusBox) statusBox.style.display = "flex";
  if (statusText) statusText.textContent = "Activating your 7-day free trial...";

  try {
    const res = await fetch("/api/license/trial", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const data = await res.json();
    LICENSE_INFO = data;
    populateLicenseDeviceBanner(data);

    if (!res.ok || !data.valid) {
      throw new Error(data.reason || "Could not start free trial on this device.");
    }

    updateTrialBanner(data);
    switchScreen("view-login");
    startLicenseHeartbeatMonitor();
    checkAutoLogin();
  } catch (err) {
    if (errEl) {
      errEl.textContent = err.message || "Could not start 7-day free trial.";
      errEl.style.display = "block";
    }
  } finally {
    if (trialBtn) trialBtn.disabled = false;
    if (statusBox) statusBox.style.display = "none";
  }
}

function updateTrialBanner(st) {
  const pill = document.getElementById("dash-trial-pill");
  if (!pill) return;
  if (st && st.valid && st.is_trial) {
    const d = st.days_remaining != null ? `${st.days_remaining}d left` : "7 days";
    pill.textContent = `🎁 Free Trial • ${d} • Upgrade`;
    pill.style.display = "inline-flex";
  } else {
    pill.style.display = "none";
  }
}

function openUpgradeFromTrial() {
  closeAccountModal();
  const input = document.getElementById("input-license-key");
  if (input) input.value = "";
  showLicenseGate("Enter a full Koko Player license key below to upgrade from your 7-day trial.");
}

async function handleLicenseDeactivate() {
  if (!confirm("Deactivate this device and release your license seat? You will need a license key to sign back in.")) {
    return;
  }
  try {
    const res = await fetch("/api/license/deactivate", { method: "POST" });
    const data = await res.json();
    LICENSE_INFO = data;
    stopAllPlayers();
    STATE.session = null;
    if (LICENSE_POLL_TIMER) {
      clearInterval(LICENSE_POLL_TIMER);
      LICENSE_POLL_TIMER = null;
    }
    populateLicenseDeviceBanner(data);
    showLicenseGate("Device seat released. You can now activate this license on another device.");
  } catch (e) {
    alert("Failed to deactivate device: " + e.message);
  }
}

function startLicenseHeartbeatMonitor() {
  if (LICENSE_POLL_TIMER) clearInterval(LICENSE_POLL_TIMER);
  LICENSE_POLL_TIMER = setInterval(async () => {
    try {
      const res = await fetch("/api/license/status?refresh=1");
      const st = await res.json();
      LICENSE_INFO = st;
      updateTrialBanner(st);
      if (st.required && !st.valid) {
        clearInterval(LICENSE_POLL_TIMER);
        LICENSE_POLL_TIMER = null;
        populateLicenseDeviceBanner(st);
        showLicenseGate(st.reason || "Your license is no longer active on this device.");
      }
    } catch (e) {}
  }, 60000);
}

function initClock() {
  const clockEl = document.getElementById("dashboard-clock");
  function tick() {
    const now = new Date();
    if (clockEl) {
      clockEl.textContent = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    }
  }
  tick();
  setInterval(tick, 1000);
}

function loadFavorites() {
  try {
    const saved = localStorage.getItem("vip_stream_favorites");
    if (saved) {
      STATE.favorites = JSON.parse(saved);
    }
  } catch (e) {
    console.error("Failed to load favorites", e);
  }
}

function saveFavorites() {
  try {
    localStorage.setItem("vip_stream_favorites", JSON.stringify(STATE.favorites));
    updateFavoritesCount();
  } catch (e) {
    console.error("Failed to save favorites", e);
  }
}

function updateFavoritesCount() {
  const count = (STATE.favorites.live?.length || 0) + (STATE.favorites.vod?.length || 0);
  const countEl = document.getElementById("count-favorites");
  if (countEl) countEl.textContent = `${count} Bookmarked`;
}

// ==================== APP CONFIG ====================
async function fetchAppConfig() {
  try {
    const res = await fetch("/api/config");
    STATE.config = await res.json();

    document.title = STATE.config.app_title || "Koko Player";
    const titleEl = document.getElementById("login-app-title");
    const dashTitleEl = document.getElementById("dash-app-title");
    const taglineEl = document.getElementById("login-app-tagline");

    if (titleEl) titleEl.textContent = STATE.config.app_title;
    if (dashTitleEl) dashTitleEl.textContent = STATE.config.app_title;
    if (taglineEl && STATE.config.app_tagline) taglineEl.textContent = STATE.config.app_tagline;
  } catch (err) {
    console.warn("Could not load /api/config:", err);
  }
}

// ==================== PLAYLIST LOGIN & REMOTE SYNC (IBO STYLE) ====================
let LOGIN_MODE = "xtream"; // "xtream" | "m3u"
let SELECTED_M3U_FILE = null;
let SELECTED_M3U_FILE_CONTENT = "";
let SELECTED_M3U_FILE_NAME = "";

function setLoginMode(mode) {
  LOGIN_MODE = mode === "m3u" ? "m3u" : "xtream";
  const tabXt = document.getElementById("tab-login-xtream");
  const tabM3u = document.getElementById("tab-login-m3u");
  const boxXt = document.getElementById("login-fields-xtream");
  const boxM3u = document.getElementById("login-fields-m3u");
  const errEl = document.getElementById("login-error");

  if (tabXt) tabXt.classList.toggle("active", LOGIN_MODE === "xtream");
  if (tabM3u) tabM3u.classList.toggle("active", LOGIN_MODE === "m3u");
  if (boxXt) boxXt.style.display = LOGIN_MODE === "xtream" ? "block" : "none";
  if (boxM3u) boxM3u.style.display = LOGIN_MODE === "m3u" ? "block" : "none";
  if (errEl) errEl.style.display = "none";
}

function handleM3uFileSelect(input) {
  const label = document.getElementById("m3u-file-label");
  const file = input?.files?.[0];
  if (!file) {
    SELECTED_M3U_FILE = null;
    SELECTED_M3U_FILE_CONTENT = "";
    SELECTED_M3U_FILE_NAME = "";
    if (label) label.textContent = "No local file selected";
    return;
  }
  // Stream large files directly without crashing browser RAM via FileReader + JSON.stringify
  SELECTED_M3U_FILE = file;
  SELECTED_M3U_FILE_CONTENT = "";
  SELECTED_M3U_FILE_NAME = file.name;
  const sizeLabel = file.size > 1048576
    ? `${(file.size / 1048576).toFixed(1)} MB`
    : `${Math.max(1, Math.round(file.size / 1024))} KB`;
  if (label) label.textContent = `Ready: ${file.name} (${sizeLabel})`;
  const nameEl = document.getElementById("input-playlist-name");
  if (nameEl && !nameEl.value.trim()) {
    nameEl.value = file.name.replace(/\.(m3u8?|txt)$/i, "");
  }
}

async function loadRemotePlaylists() {
  const box = document.getElementById("remote-playlists-box");
  const list = document.getElementById("remote-playlists-list");
  if (!box || !list) return;

  try {
    const res = await fetch("/api/license/playlists");
    const data = await res.json();
    const playlists = Array.isArray(data.playlists) ? data.playlists : [];
    if (playlists.length === 0) {
      box.style.display = "none";
      return;
    }

    box.style.display = "block";
    list.innerHTML = "";
    playlists.forEach(pl => {
      const ptype = (pl.playlist_type || (pl.m3u_url ? "m3u" : "xtream")).toLowerCase();
      const pill = ptype === "m3u"
        ? `<span class="pl-type-pill m3u">M3U</span>`
        : `<span class="pl-type-pill xtream">XTREAM</span>`;
      const metaText = ptype === "m3u"
        ? `M3U URL • Synced via Website Portal`
        : `${escapeHtml(pl.username || "")} • Synced via Website Portal`;

      const item = document.createElement("div");
      item.className = "remote-pl-item tv-focusable";
      item.tabIndex = 0;
      item.innerHTML = `
        <div>
          ${pill}<strong>${escapeHtml(pl.playlist_name || "Synced Playlist")}</strong>
          <div class="remote-pl-meta">${metaText}</div>
        </div>
        <span style="color:#60a5fa; font-weight:700; font-size:12px;">▶ Load</span>
      `;
      item.onclick = () => {
        const nameEl = document.getElementById("input-playlist-name");
        if (nameEl) nameEl.value = pl.playlist_name || "";
        if (ptype === "m3u") {
          setLoginMode("m3u");
          SELECTED_M3U_FILE_CONTENT = "";
          SELECTED_M3U_FILE_NAME = "";
          const m3uEl = document.getElementById("input-m3u-url");
          if (m3uEl) m3uEl.value = pl.m3u_url || pl.server_url || "";
          handleLogin(false);
        } else {
          setLoginMode("xtream");
          const urlEl = document.getElementById("input-server-url");
          const userEl = document.getElementById("input-username");
          const passEl = document.getElementById("input-password");
          if (urlEl) urlEl.value = pl.server_url || "";
          if (userEl) userEl.value = pl.username || "";
          if (passEl) passEl.value = pl.password || "";
          handleLogin(false);
        }
      };
      list.appendChild(item);
    });
  } catch (e) {
    box.style.display = "none";
  }
}

function checkAutoLogin() {
  loadRemotePlaylists();
  const saved = localStorage.getItem("vip_stream_session");
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      const nameEl = document.getElementById("input-playlist-name");
      if (parsed.playlist_type === "m3u" && parsed.m3u_url) {
        setLoginMode("m3u");
        if (nameEl) nameEl.value = parsed.playlist_name || "";
        const m3uEl = document.getElementById("input-m3u-url");
        if (m3uEl) m3uEl.value = parsed.m3u_url;
        handleLogin(true);
      } else if (parsed.server_url && parsed.username && parsed.password) {
        setLoginMode("xtream");
        const urlEl = document.getElementById("input-server-url");
        if (nameEl) nameEl.value = parsed.playlist_name || "";
        if (urlEl) urlEl.value = parsed.server_url;
        document.getElementById("input-username").value = parsed.username;
        document.getElementById("input-password").value = parsed.password;
        handleLogin(true);
      }
    } catch (e) {
      localStorage.removeItem("vip_stream_session");
    }
  }
}

async function handleLogin(isAuto = false) {
  const playlistName = (document.getElementById("input-playlist-name")?.value || "").trim() || (LOGIN_MODE === "m3u" ? "M3U Playlist" : "My Playlist");
  const remember = document.getElementById("check-remember").checked;
  const errorEl = document.getElementById("login-error");
  const statusBox = document.getElementById("login-status-box");
  const statusText = document.getElementById("login-status-text");
  const submitBtn = document.getElementById("btn-login-submit");

  errorEl.style.display = "none";

  // ===== MODE A: M3U / M3U PLUS LOGIN =====
  if (LOGIN_MODE === "m3u") {
    const m3uUrl = (document.getElementById("input-m3u-url")?.value || "").trim();
    const hasFile = Boolean(SELECTED_M3U_FILE || (SELECTED_M3U_FILE_CONTENT && SELECTED_M3U_FILE_CONTENT.trim()));

    if (!m3uUrl && !hasFile) {
      errorEl.textContent = "Please enter an M3U / M3U Plus URL starting with http:// or https://, or select a local .m3u file.";
      errorEl.style.display = "block";
      return;
    }
    if (m3uUrl && !/^https?:\/\//i.test(m3uUrl)) {
      errorEl.textContent = "M3U Playlist URL must start with http:// or https://";
      errorEl.style.display = "block";
      return;
    }

    submitBtn.disabled = true;
    submitBtn.querySelector(".btn-text").textContent = "Loading M3U...";
    statusBox.style.display = "flex";
    statusText.textContent = m3uUrl ? "Downloading & parsing M3U playlist..." : `Uploading & parsing ${SELECTED_M3U_FILE_NAME || "local M3U file"}...`;

    try {
      let res;
      if (!m3uUrl && SELECTED_M3U_FILE) {
        res = await fetch(`/api/login/m3u_raw?playlist_name=${encodeURIComponent(playlistName)}`, {
          method: "POST",
          headers: { "Content-Type": "text/plain; charset=utf-8" },
          body: SELECTED_M3U_FILE,
        });
      } else {
        const payload = {
          playlist_name: playlistName,
          m3u_url: m3uUrl,
          m3u_content: m3uUrl ? "" : SELECTED_M3U_FILE_CONTENT,
        };
        res = await fetch("/api/login/m3u", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
      }
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || "Could not load M3U playlist.");
      }

      statusText.textContent = `Loaded ${playlistName}! Opening library...`;

      STATE.session = {
        playlist_type: "m3u",
        server_id: data.server_id,
        server_name: data.server_name || playlistName,
        server_url: data.server_url || m3uUrl || "Local M3U File",
        m3u_url: m3uUrl,
        username: data.server_name || playlistName,
        password: "m3u",
        user_info: data.user_info || { status: "Active", exp_date: null, active_cons: 1, max_connections: 1 },
        server_info: data.server_info || {},
      };

      STATE.liveCache = {};
      STATE.liveStreams = [];
      STATE.vodCategories = [];
      STATE.seriesCategories = [];
      STATE.vodCache = {};
      STATE.seriesCache = {};
      STATE.activeVodCategoryId = null;
      STATE.activeSeriesCategoryId = null;

      if (remember && m3uUrl) {
        localStorage.setItem("vip_stream_session", JSON.stringify({
          playlist_type: "m3u",
          playlist_name: playlistName,
          m3u_url: m3uUrl,
        }));
      } else if (!remember) {
        localStorage.removeItem("vip_stream_session");
      }

      setupDashboardUI();
      switchScreen("view-dashboard");
      loadAllCatalogues();
    } catch (err) {
      errorEl.textContent = err.message || "Failed to load M3U playlist.";
      errorEl.style.display = "block";
      if (isAuto) localStorage.removeItem("vip_stream_session");
    } finally {
      submitBtn.disabled = false;
      submitBtn.querySelector(".btn-text").textContent = "Load Playlist & Watch";
      statusBox.style.display = "none";
    }
    return;
  }

  // ===== MODE B: XTREAM CODES LOGIN =====
  const serverUrl = (document.getElementById("input-server-url")?.value || "").trim();
  const username = document.getElementById("input-username").value.trim();
  const password = document.getElementById("input-password").value.trim();

  if (!serverUrl || !/^https?:\/\//i.test(serverUrl)) {
    errorEl.textContent = "Please enter a valid Playlist Server URL starting with http:// or https://";
    errorEl.style.display = "block";
    return;
  }

  if (!username || !password) {
    errorEl.textContent = "Please enter both username and password.";
    errorEl.style.display = "block";
    return;
  }

  submitBtn.disabled = true;
  submitBtn.querySelector(".btn-text").textContent = "Connecting...";
  statusBox.style.display = "flex";
  statusText.textContent = "Connecting to your playlist server...";

  try {
    const payload = {
      playlist_name: playlistName,
      server_url: serverUrl,
      username: username,
      password: password
    };

    const res = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    const data = await res.json();

    if (!res.ok || data.error) {
      throw new Error(data.error || "Could not connect to your playlist server.");
    }

    statusText.textContent = `Connected to ${playlistName}! Loading library...`;

    STATE.session = {
      playlist_type: "xtream",
      server_id: data.server_url || serverUrl,
      server_name: playlistName,
      server_url: data.server_url || serverUrl,
      username: username,
      password: password,
      user_info: data.user_info,
      server_info: data.server_info
    };

    // Reset session-scoped caches on fresh login
    STATE.liveCache = {};
    STATE.liveStreams = [];
    STATE.vodCategories = [];
    STATE.seriesCategories = [];
    STATE.vodCache = {};
    STATE.seriesCache = {};
    STATE.activeVodCategoryId = null;
    STATE.activeSeriesCategoryId = null;

    if (remember) {
      localStorage.setItem("vip_stream_session", JSON.stringify({
        playlist_type: "xtream",
        playlist_name: playlistName,
        server_url: STATE.session.server_url,
        username: username,
        password: password
      }));
    } else {
      localStorage.removeItem("vip_stream_session");
    }

    setupDashboardUI();
    switchScreen("view-dashboard");
    loadAllCatalogues();

  } catch (err) {
    errorEl.textContent = err.message || "Failed to connect to playlist server.";
    errorEl.style.display = "block";
    if (isAuto) {
      localStorage.removeItem("vip_stream_session");
    }
  } finally {
    submitBtn.disabled = false;
    submitBtn.querySelector(".btn-text").textContent = "Load Playlist & Watch";
    statusBox.style.display = "none";
  }
}

function handleLogout() {
  stopAllPlayers();
  clearGlobalSearch();
  localStorage.removeItem("vip_stream_session");
  STATE.session = null;
  STATE.liveCache = {};
  STATE.liveStreams = [];
  STATE.vodCache = {};
  STATE.seriesCache = {};
  switchScreen("view-login");
  loadRemotePlaylists();
}

function setupDashboardUI() {
  const u = STATE.session.user_info;
  document.getElementById("dash-username").textContent = STATE.session.username;
  document.getElementById("dash-status").textContent = (u.status || "ACTIVE").toUpperCase();

  const nodeTag = document.getElementById("dash-server-tag");
  if (nodeTag) {
    nodeTag.textContent = STATE.session.server_name || "Active Node";
  }

  let expiryStr = "Unlimited";
  if (u.exp_date && u.exp_date !== "null") {
    const expDate = new Date(parseInt(u.exp_date) * 1000);
    expiryStr = expDate.toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
  }
  document.getElementById("summary-expiry").textContent = expiryStr;
  document.getElementById("summary-connections").textContent = `${u.active_cons || 0} / ${u.max_connections || 1}`;

  updateFavoritesCount();
}

// ==================== SCREEN NAVIGATION ====================
function switchScreen(screenId) {
  document.querySelectorAll(".view-screen").forEach(el => el.classList.remove("active"));
  const target = document.getElementById(screenId);
  if (target) {
    target.classList.add("active");
  }
  if (window.TVRemote) {
    window.TVRemote.syncFocus();
  }
}

function returnToDashboard() {
  stopLivePlayer();
  stopCinemaPlayer();
  STATE.currentSection = "dashboard";
  switchScreen("view-dashboard");
}

function openSection(section) {
  STATE.currentSection = section;
  if (section === "live") {
    switchScreen("view-live");
    if (STATE.liveCategories && STATE.liveCategories.length > 0) {
      renderLiveCategories();
      const targetCat = STATE.activeLiveCategoryId || STATE.liveCategories[0].category_id;
      selectLiveCategory(targetCat);
    } else {
      const listEl = document.getElementById("live-category-list");
      if (listEl) listEl.innerHTML = `<div style="padding:20px; color:#94a3b8; font-size:13px;"><div class="loader-ring" style="width:16px; height:16px; margin-bottom:8px;"></div>Loading categories...</div>`;
      const s = STATE.session;
      fetch(`/api/xtream?server_id=${encodeURIComponent(s.server_id)}&username=${encodeURIComponent(s.username)}&password=${encodeURIComponent(s.password)}&action=get_live_categories`)
        .then(r => r.json())
        .then(cats => {
          STATE.liveCategories = Array.isArray(cats) ? cats : [];
          STATE.liveCategoryMap = buildCategoryMap(STATE.liveCategories);
          renderLiveCategories();
          const firstCat = STATE.liveCategories.length > 0 ? STATE.liveCategories[0].category_id : "all";
          selectLiveCategory(firstCat);
        }).catch(console.error);
    }
  } else if (section === "movies") {
    switchScreen("view-movies");
    if (STATE.vodCategories && STATE.vodCategories.length > 0) {
      renderVodCategories();
      const targetCat = STATE.activeVodCategoryId ? STATE.activeVodCategoryId : STATE.vodCategories[0].category_id;
      selectVodCategory(targetCat);
    } else {
      const sidebar = document.getElementById("vod-category-list");
      if (sidebar) sidebar.innerHTML = `<div style="padding:20px; color:#94a3b8; font-size:13px;"><div class="loader-ring" style="width:16px; height:16px; margin-bottom:8px;"></div>Loading categories...</div>`;
      const s = STATE.session;
      fetch(`/api/xtream?server_id=${encodeURIComponent(s.server_id)}&username=${encodeURIComponent(s.username)}&password=${encodeURIComponent(s.password)}&action=get_vod_categories`)
        .then(r => r.json())
        .then(cats => {
          STATE.vodCategories = Array.isArray(cats) ? cats : [];
          STATE.vodCategoryMap = buildCategoryMap(STATE.vodCategories);
          renderVodCategories();
          if (STATE.vodCategories.length > 0) {
            selectVodCategory(STATE.vodCategories[0].category_id);
          }
        }).catch(console.error);
    }
  } else if (section === "series") {
    switchScreen("view-series");
    if (STATE.seriesCategories && STATE.seriesCategories.length > 0) {
      renderSeriesCategories();
      const targetCat = STATE.activeSeriesCategoryId ? STATE.activeSeriesCategoryId : STATE.seriesCategories[0].category_id;
      selectSeriesCategory(targetCat);
    } else {
      const sidebar = document.getElementById("series-category-list");
      if (sidebar) sidebar.innerHTML = `<div style="padding:20px; color:#94a3b8; font-size:13px;"><div class="loader-ring" style="width:16px; height:16px; margin-bottom:8px;"></div>Loading categories...</div>`;
      const s = STATE.session;
      fetch(`/api/xtream?server_id=${encodeURIComponent(s.server_id)}&username=${encodeURIComponent(s.username)}&password=${encodeURIComponent(s.password)}&action=get_series_categories`)
        .then(r => r.json())
        .then(cats => {
          STATE.seriesCategories = Array.isArray(cats) ? cats : [];
          STATE.seriesCategoryMap = buildCategoryMap(STATE.seriesCategories);
          renderSeriesCategories();
          if (STATE.seriesCategories.length > 0) {
            selectSeriesCategory(STATE.seriesCategories[0].category_id);
          }
        }).catch(console.error);
    }
  } else if (section === "favorites") {
    switchScreen("view-live");
    selectLiveCategory("fav");
  }
}

// ==================== CATALOGUE LOADING ====================
async function loadAllCatalogues() {
  const s = STATE.session;
  const base = `/api/xtream?server_id=${encodeURIComponent(s.server_id)}&username=${encodeURIComponent(s.username)}&password=${encodeURIComponent(s.password)}`;

  // 1. Live TV Categories ONLY (on-demand per-category loading prevents large-playlist RAM crashes)
  fetch(`${base}&action=get_live_categories`)
    .then(r => r.json())
    .then(cats => {
      STATE.liveCategories = Array.isArray(cats) ? cats : [];
      STATE.liveCategoryMap = buildCategoryMap(STATE.liveCategories);
      const el = document.getElementById("count-live-channels");
      if (el) el.textContent = `${STATE.liveCategories.length} Categories (Search All)`;
      if (STATE.currentSection === "live") {
        renderLiveCategories();
        if (STATE.liveCategories.length > 0 && !STATE.activeLiveCategoryId) {
          selectLiveCategory(STATE.liveCategories[0].category_id);
        }
      }
    }).catch(console.error);

  // 2. Movies Categories
  fetch(`${base}&action=get_vod_categories`)
    .then(r => r.json())
    .then(cats => {
      STATE.vodCategories = Array.isArray(cats) ? cats : [];
      STATE.vodCategoryMap = buildCategoryMap(STATE.vodCategories);
      const el = document.getElementById("count-vod-movies");
      if (el) el.textContent = `${STATE.vodCategories.length} Categories (Search All)`;
      if (STATE.currentSection === "movies") {
        renderVodCategories();
        if (STATE.vodCategories.length > 0 && !STATE.activeVodCategoryId) {
          selectVodCategory(STATE.vodCategories[0].category_id);
        }
      }
    }).catch(console.error);

  // 3. Series Categories
  fetch(`${base}&action=get_series_categories`)
    .then(r => r.json())
    .then(cats => {
      STATE.seriesCategories = Array.isArray(cats) ? cats : [];
      STATE.seriesCategoryMap = buildCategoryMap(STATE.seriesCategories);
      const el = document.getElementById("count-series");
      if (el) el.textContent = `${STATE.seriesCategories.length} Categories (Search All)`;
      if (STATE.currentSection === "series") {
        renderSeriesCategories();
        if (STATE.seriesCategories.length > 0 && !STATE.activeSeriesCategoryId) {
          selectSeriesCategory(STATE.seriesCategories[0].category_id);
        }
      }
    }).catch(console.error);
}

// ==================== DASHBOARD GLOBAL SEARCH ====================
function handleGlobalSearchInput() {
  const input = document.getElementById("input-global-search");
  const clearBtn = document.getElementById("btn-clear-global-search");
  const portalGrid = document.getElementById("dashboard-portal-grid");
  const panel = document.getElementById("global-search-panel");
  const dashBody = document.querySelector(".dashboard-body");
  const resultsEl = document.getElementById("global-search-results");

  const query = (input ? input.value : "").trim();
  if (clearBtn) clearBtn.style.display = query ? "inline-flex" : "none";

  if (SEARCH_TIMERS.global) clearTimeout(SEARCH_TIMERS.global);

  if (!query) {
    STATE.globalSearchData = null;
    if (panel) panel.style.display = "none";
    if (portalGrid) portalGrid.style.display = "grid";
    if (dashBody) dashBody.classList.remove("searching");
    return;
  }

  if (portalGrid) portalGrid.style.display = "none";
  if (panel) panel.style.display = "flex";
  if (dashBody) dashBody.classList.add("searching");

  if (resultsEl) {
    resultsEl.innerHTML = `<div style="padding: 50px; text-align: center; color: #94a3b8;"><div class="loader-ring" style="margin: 0 auto 14px; width: 28px; height: 28px;"></div>Searching ALL Live TV channels, Movies, and Series for "${escapeHtml(query)}"...</div>`;
  }

  const seq = ++SEARCH_SEQ.global;
  SEARCH_TIMERS.global = setTimeout(async () => {
    try {
      const res = await fetch(buildSearchUrl("all", query, 60));
      const data = await res.json();
      if (seq !== SEARCH_SEQ.global) return;
      STATE.globalSearchData = data;
      renderGlobalSearchResults();
    } catch (e) {
      if (seq !== SEARCH_SEQ.global) return;
      if (resultsEl) {
        resultsEl.innerHTML = `<div style="padding: 40px; text-align: center; color: #fca5a5;">Search failed. Please try again.</div>`;
      }
    }
  }, 260);
}

function clearGlobalSearch() {
  const input = document.getElementById("input-global-search");
  if (input) input.value = "";
  handleGlobalSearchInput();
}

function setGlobalSearchTab(tab) {
  STATE.globalSearchTab = tab;
  ["all", "live", "movie", "series"].forEach(t => {
    const btn = document.getElementById(`gtab-${t}`);
    if (btn) btn.classList.toggle("active", t === tab);
  });
  renderGlobalSearchResults();
}

function renderGlobalSearchResults() {
  const data = STATE.globalSearchData;
  const container = document.getElementById("global-search-results");
  if (!container || !data) return;

  const liveData = data.live || { total_matches: 0, items: [] };
  const movieData = data.movie || { total_matches: 0, items: [] };
  const seriesData = data.series || { total_matches: 0, items: [] };

  const gl = document.getElementById("gcount-live");
  const gm = document.getElementById("gcount-movie");
  const gs = document.getElementById("gcount-series");
  if (gl) gl.textContent = liveData.total_matches;
  if (gm) gm.textContent = movieData.total_matches;
  if (gs) gs.textContent = seriesData.total_matches;

  container.innerHTML = "";
  const tab = STATE.globalSearchTab;
  let renderedAnything = false;

  // 1. Live TV Matches
  if ((tab === "all" || tab === "live") && liveData.items.length > 0) {
    renderedAnything = true;
    const section = document.createElement("div");
    section.className = "global-section-block";
    section.innerHTML = `<div class="global-section-title"><span>Live TV Channels</span><span>Showing ${liveData.items.length} of ${liveData.total_matches}</span></div>`;
    const grid = document.createElement("div");
    grid.className = "global-live-grid";

    liveData.items.forEach(ch => {
      const catName = STATE.liveCategoryMap[String(ch.category_id)] || "";
      const item = document.createElement("div");
      item.className = "channel-item tv-focusable";
      item.innerHTML = `
        <img class="channel-logo-thumb" src="${escapeHtml(ch.stream_icon || FALLBACK_LIVE_SVG)}" onerror="this.onerror=null; this.src='${FALLBACK_LIVE_SVG}'; this.style.opacity=0.4">
        <div class="channel-meta">
          <div class="channel-name" title="${escapeHtml(ch.name)}">${escapeHtml(ch.name)}</div>
          <div class="channel-epg-now">${escapeHtml(catName || ("Stream #" + (ch.num || ch.stream_id)))}</div>
        </div>
      `;
      item.onclick = () => {
        STATE.currentSection = "live";
        STATE.activeLiveCategoryId = "all";
        switchScreen("view-live");
        renderLiveCategories();
        renderLiveChannels();
        playLiveChannel(ch);
      };
      grid.appendChild(item);
    });

    section.appendChild(grid);
    container.appendChild(section);
  }

  // 2. Movie Matches
  if ((tab === "all" || tab === "movie") && movieData.items.length > 0) {
    renderedAnything = true;
    const section = document.createElement("div");
    section.className = "global-section-block";
    section.innerHTML = `<div class="global-section-title"><span>Movies (VOD)</span><span>Showing ${movieData.items.length} of ${movieData.total_matches}</span></div>`;
    const grid = document.createElement("div");
    grid.className = "global-media-grid";

    movieData.items.forEach(m => {
      grid.appendChild(createMovieCard(m, true));
    });

    section.appendChild(grid);
    container.appendChild(section);
  }

  // 3. Series Matches
  if ((tab === "all" || tab === "series") && seriesData.items.length > 0) {
    renderedAnything = true;
    const section = document.createElement("div");
    section.className = "global-section-block";
    section.innerHTML = `<div class="global-section-title"><span>Series & TV Shows</span><span>Showing ${seriesData.items.length} of ${seriesData.total_matches}</span></div>`;
    const grid = document.createElement("div");
    grid.className = "global-media-grid";

    seriesData.items.forEach(s => {
      grid.appendChild(createSeriesCard(s, true));
    });

    section.appendChild(grid);
    container.appendChild(section);
  }

  if (!renderedAnything) {
    container.innerHTML = `<div style="padding: 50px; text-align: center; color: #64748b;">No matching Live TV channels, Movies, or Series found for "${escapeHtml(data.query)}".</div>`;
  }
}

// ==================== LIVE TV MODULE (ON-DEMAND PER CATEGORY) ====================
function renderLiveCategories() {
  const list = document.getElementById("live-category-list");
  list.innerHTML = "";

  const allItem = document.createElement("div");
  allItem.className = `cat-item tv-focusable ${STATE.activeLiveCategoryId === "all" ? "active" : ""}`;
  allItem.innerHTML = `<span>All Channels (Top 300)</span>`;
  allItem.onclick = () => selectLiveCategory("all");
  list.appendChild(allItem);

  const favItem = document.createElement("div");
  favItem.className = `cat-item tv-focusable ${STATE.activeLiveCategoryId === "fav" ? "active" : ""}`;
  favItem.innerHTML = `<span>★ Favorites</span> <span>${STATE.favorites.live.length}</span>`;
  favItem.onclick = () => selectLiveCategory("fav");
  list.appendChild(favItem);

  STATE.liveCategories.forEach(cat => {
    const item = document.createElement("div");
    item.className = `cat-item tv-focusable ${STATE.activeLiveCategoryId === cat.category_id ? "active" : ""}`;
    item.innerHTML = `<span>${escapeHtml(cat.category_name)}</span>`;
    item.onclick = () => selectLiveCategory(cat.category_id);
    list.appendChild(item);
  });
}

async function selectLiveCategory(catId) {
  STATE.activeLiveCategoryId = catId;
  renderLiveCategories();

  const input = document.getElementById("input-channel-search");
  if (input && input.value.trim() && STATE.liveSearchScope === "all" && catId !== "all") {
    input.value = "";
  }

  if (catId === "fav") {
    renderLiveChannels();
    return;
  }

  if (!STATE.liveCache[catId]) {
    const list = document.getElementById("live-channel-list");
    if (list) {
      list.innerHTML = `<div style="padding:36px; text-align:center; color:#94a3b8;"><div class="loader-ring" style="margin:0 auto 12px; width:24px; height:24px;"></div>Loading channels...</div>`;
    }
    try {
      const s = STATE.session;
      if (catId === "all") {
        const res = await fetch(buildSearchUrl("live", "", 300));
        const data = await res.json();
        STATE.liveCache["all"] = Array.isArray(data.items) ? data.items : [];
      } else {
        const res = await fetch(`/api/xtream?server_id=${encodeURIComponent(s.server_id)}&username=${encodeURIComponent(s.username)}&password=${encodeURIComponent(s.password)}&action=get_live_streams&category_id=${encodeURIComponent(catId)}`);
        const items = await res.json();
        STATE.liveCache[catId] = Array.isArray(items) ? items : [];
      }
    } catch (e) {
      console.error("Failed to load live category", e);
      STATE.liveCache[catId] = [];
    }
  }

  renderLiveChannels();
}

function setLiveSearchScope(scope) {
  STATE.liveSearchScope = scope;
  const btnAll = document.getElementById("scope-live-all");
  const btnCat = document.getElementById("scope-live-cat");
  const input = document.getElementById("input-channel-search");
  if (btnAll) btnAll.classList.toggle("active", scope === "all");
  if (btnCat) btnCat.classList.toggle("active", scope === "category");
  if (input) {
    input.placeholder = scope === "all" ? "Search ALL TV channels..." : "Search in this category...";
  }
  renderLiveChannels();
}

function clearLiveSearch() {
  const input = document.getElementById("input-channel-search");
  if (input) input.value = "";
  renderLiveChannels();
}

function renderLiveChannelListItems(channels, showCategoryName = false) {
  const list = document.getElementById("live-channel-list");
  list.innerHTML = "";

  if (!channels || channels.length === 0) {
    list.innerHTML = `<div style="padding:20px; text-align:center; color:#64748b;">No channels found</div>`;
    return;
  }

  channels.slice(0, 300).forEach(ch => {
    const isFav = STATE.favorites.live.includes(ch.stream_id);
    const catName = showCategoryName ? (STATE.liveCategoryMap[String(ch.category_id)] || "") : "";
    const subtitle = catName ? `${catName} • #${ch.num || ch.stream_id}` : `Direct Stream #${ch.num || ch.stream_id}`;

    const item = document.createElement("div");
    item.className = `channel-item tv-focusable ${STATE.activeLiveStream?.stream_id === ch.stream_id ? "active" : ""}`;
    const catchupBadge = Number(ch.tv_archive) === 1
      ? `<span class="catchup-badge-mini" title="Catchup / TV Archive available">⏪ ${Number(ch.tv_archive_duration) || 1}d</span>`
      : "";
    item.innerHTML = `
      <img class="channel-logo-thumb" src="${escapeHtml(ch.stream_icon || FALLBACK_LIVE_SVG)}" onerror="this.onerror=null; this.src='${FALLBACK_LIVE_SVG}'; this.style.opacity=0.3">
      <div class="channel-meta">
        <div class="channel-name" title="${escapeHtml(ch.name)}">${escapeHtml(ch.name)}${catchupBadge}</div>
        <div class="channel-epg-now">${escapeHtml(subtitle)}</div>
      </div>
      <div class="channel-fav-star ${isFav ? "active" : ""}" onclick="event.stopPropagation(); toggleLiveFavorite(${ch.stream_id})">★</div>
    `;
    item.onclick = () => playLiveChannel(ch);
    list.appendChild(item);
  });
}

function renderLiveChannels() {
  const input = document.getElementById("input-channel-search");
  const clearBtn = document.getElementById("btn-clear-live-search");
  const metaEl = document.getElementById("live-search-meta");
  const query = (input ? input.value : "").trim();

  if (clearBtn) clearBtn.style.display = query ? "inline-flex" : "none";

  // If searching across ALL channels, query backend /api/search
  if (query && STATE.liveSearchScope === "all" && STATE.session) {
    const seq = ++SEARCH_SEQ.live;
    if (metaEl) metaEl.textContent = "Searching all...";
    if (SEARCH_TIMERS.live) clearTimeout(SEARCH_TIMERS.live);
    SEARCH_TIMERS.live = setTimeout(async () => {
      try {
        const res = await fetch(buildSearchUrl("live", query, 300));
        const data = await res.json();
        if (seq !== SEARCH_SEQ.live) return;
        if (metaEl) metaEl.textContent = `${data.total_matches || 0} in all`;
        renderLiveChannelListItems(data.items || [], true);
      } catch (e) {
        console.error("Live search error", e);
      }
    }, 200);
    return;
  }

  let filtered = [];
  if (STATE.activeLiveCategoryId === "fav") {
    const seen = new Set();
    Object.values(STATE.liveCache).forEach(arr => {
      if (Array.isArray(arr)) {
        arr.forEach(ch => {
          if (STATE.favorites.live.includes(ch.stream_id) && !seen.has(ch.stream_id)) {
            seen.add(ch.stream_id);
            filtered.push(ch);
          }
        });
      }
    });
  } else {
    filtered = STATE.liveCache[STATE.activeLiveCategoryId] || [];
  }

  if (query) {
    filtered = rankByQuery(filtered.filter(ch => matchesMultiWord(ch.name, query)), query);
    if (metaEl) metaEl.textContent = `${filtered.length} in category`;
  } else {
    if (metaEl) metaEl.textContent = "";
  }

  renderLiveChannelListItems(filtered, STATE.activeLiveCategoryId === "all");
}

function filterChannels() {
  renderLiveChannels();
}

function playLiveChannel(ch) {
  STATE.activeLiveStream = ch;
  renderLiveChannels();

  const placeholder = document.getElementById("live-placeholder");
  if (placeholder) placeholder.style.display = "none";

  document.getElementById("current-channel-name").textContent = ch.name;
  const catName = STATE.liveCategoryMap[String(ch.category_id)];
  document.getElementById("current-channel-epg").textContent = catName
    ? `${catName} | Stream ID: ${ch.stream_id} | Live`
    : `Stream ID: ${ch.stream_id} | Live`;

  const logoImg = document.getElementById("current-channel-logo");
  if (ch.stream_icon) {
    logoImg.src = ch.stream_icon;
    logoImg.style.display = "block";
  } else {
    logoImg.style.display = "none";
  }

  const isFav = STATE.favorites.live.includes(ch.stream_id);
  const favBtn = document.getElementById("btn-toggle-fav");
  favBtn.textContent = isFav ? "★ Favorited" : "☆ Favorite";
  favBtn.style.color = isFav ? "#f59e0b" : "#f8fafc";

  const s = STATE.session;
  const streamUrl = `/api/stream?type=live&server_id=${encodeURIComponent(s.server_id)}&username=${encodeURIComponent(s.username)}&password=${encodeURIComponent(s.password)}&stream_id=${ch.stream_id}&ext=m3u8`;

  setSubtitleStreamContext("live", { type: "live", stream_id: ch.stream_id, ext: "m3u8" });
  startHlsPlayer("video-element-live", streamUrl, true);
  loadLiveChannelEpgAndCatchup(ch);
}

function decodeEpgTitle(raw) {
  if (!raw) return "";
  const s = String(raw).trim();
  try {
    const bin = atob(s);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch {
    return s;
  }
}

async function loadLiveChannelEpgAndCatchup(ch) {
  const bar = document.getElementById("live-epg-catchup-bar");
  if (!bar) return;
  bar.style.display = "none";
  bar.innerHTML = "";

  const pills = [];
  if (Number(ch.tv_archive) === 1) {
    const days = Number(ch.tv_archive_duration) || 1;
    pills.push(`<span class="epg-pill catchup-pill" onclick="openEpgModal()" title="Click to browse Catchup / TV Archive">⏪ Catchup (${days}d)</span>`);
  }

  try {
    const s = STATE.session;
    if (s && s.server_id && s.username && s.password && ch.stream_id) {
      const url = `/api/xtream?action=get_short_epg&server_id=${encodeURIComponent(s.server_id)}&username=${encodeURIComponent(s.username)}&password=${encodeURIComponent(s.password)}&stream_id=${encodeURIComponent(ch.stream_id)}&limit=4`;
      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        const list = Array.isArray(data.epg_listings) ? data.epg_listings : [];
        if (list[0]) {
          const nowTitle = decodeEpgTitle(list[0].title);
          if (nowTitle) pills.unshift(`<span class="epg-pill" onclick="openEpgModal()" style="cursor:pointer;">📺 Now: ${escapeHtml(nowTitle)}</span>`);
        }
        if (list[1]) {
          const nextTitle = decodeEpgTitle(list[1].title);
          if (nextTitle) pills.push(`<span class="epg-pill" onclick="openEpgModal()" style="cursor:pointer;">⏭ Next: ${escapeHtml(nextTitle)}</span>`);
        }
      }
    }
  } catch {
    // EPG optional — ignore network errors
  }

  if (pills.length > 0 && STATE.activeLiveStream && STATE.activeLiveStream.stream_id === ch.stream_id) {
    bar.innerHTML = pills.join("");
    bar.style.display = "flex";
  }
}

// ==================== FULL EPG GUIDE & CATCHUP PLAYBACK ====================
const EPG_STATE = {
  channel: null,
  listings: [],
  filter: "all",
};

async function openEpgModal() {
  const ch = STATE.activeLiveStream;
  if (!ch) {
    alert("Please select a Live TV channel first.");
    return;
  }
  EPG_STATE.channel = ch;
  EPG_STATE.listings = [];
  EPG_STATE.filter = "all";

  document.getElementById("epg-modal-title").textContent = `${ch.name} — EPG & Catchup`;
  const hasCatchup = Number(ch.tv_archive) === 1;
  const days = Number(ch.tv_archive_duration) || 0;
  document.getElementById("epg-modal-subtitle").textContent = hasCatchup
    ? `TV Archive / Catchup enabled (${days || 1} day${days === 1 ? "" : "s"}). Loading full program schedule...`
    : "Loading channel program guide...";
  document.getElementById("epg-programs-list").innerHTML = `<div style="padding:30px; text-align:center; color:#94a3b8;">Loading EPG listings...</div>`;

  ["all", "catchup", "upcoming"].forEach(f => {
    document.getElementById(`epg-tab-${f}`)?.classList.toggle("active", f === "all");
  });
  document.getElementById("modal-epg-catchup").style.display = "flex";

  const s = STATE.session;
  if (!s || !s.server_id) return;

  try {
    let url = `/api/xtream?action=get_simple_data_table&server_id=${encodeURIComponent(s.server_id)}&username=${encodeURIComponent(s.username)}&password=${encodeURIComponent(s.password)}&stream_id=${encodeURIComponent(ch.stream_id)}`;
    let res = await fetch(url);
    let data = res.ok ? await res.json() : {};
    let list = Array.isArray(data.epg_listings) ? data.epg_listings : [];

    if (list.length === 0) {
      url = `/api/xtream?action=get_short_epg&server_id=${encodeURIComponent(s.server_id)}&username=${encodeURIComponent(s.username)}&password=${encodeURIComponent(s.password)}&stream_id=${encodeURIComponent(ch.stream_id)}&limit=30`;
      res = await fetch(url);
      data = res.ok ? await res.json() : {};
      list = Array.isArray(data.epg_listings) ? data.epg_listings : [];
    }

    EPG_STATE.listings = list;
    document.getElementById("epg-modal-subtitle").textContent = list.length > 0
      ? `${list.length} programs loaded${hasCatchup ? ` • Catchup (${days || 1}d) available` : ""}`
      : "No EPG guide data returned by your playlist provider for this channel.";
    renderEpgModal();
  } catch (e) {
    document.getElementById("epg-programs-list").innerHTML = `<div style="padding:30px; text-align:center; color:#fca5a5;">Could not load EPG listings from provider.</div>`;
  }
}

function closeEpgModal() {
  const m = document.getElementById("modal-epg-catchup");
  if (m) m.style.display = "none";
}

function setEpgFilter(f) {
  EPG_STATE.filter = f;
  ["all", "catchup", "upcoming"].forEach(k => {
    document.getElementById(`epg-tab-${k}`)?.classList.toggle("active", k === f);
  });
  renderEpgModal();
}

function _parseEpgTs(item, fieldTs, fieldStr) {
  const ts = Number(item[fieldTs]);
  if (!isNaN(ts) && ts > 0) return ts * 1000;
  const raw = String(item[fieldStr] || "").trim();
  if (!raw) return 0;
  const parsed = Date.parse(raw.replace(" ", "T"));
  return isNaN(parsed) ? 0 : parsed;
}

function _formatCatchupStartParam(ms) {
  const d = new Date(ms);
  const pad = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}:${pad(d.getHours())}-${pad(d.getMinutes())}`;
}

function renderEpgModal() {
  const box = document.getElementById("epg-programs-list");
  if (!box) return;
  const nowMs = Date.now();
  const ch = EPG_STATE.channel || {};
  const chHasArchive = Number(ch.tv_archive) === 1;

  let items = EPG_STATE.listings.map((item, idx) => {
    const startMs = _parseEpgTs(item, "start_timestamp", "start");
    const stopMs = _parseEpgTs(item, "stop_timestamp", "end");
    const isNow = Number(item.now_playing) === 1 || (startMs > 0 && stopMs > 0 && nowMs >= startMs && nowMs < stopMs);
    const isPast = stopMs > 0 ? nowMs >= stopMs : false;
    const canCatchup = (Number(item.has_archive) === 1 || (chHasArchive && isPast)) && startMs > 0 && stopMs > startMs;
    return { item, idx, startMs, stopMs, isNow, isPast, canCatchup };
  });

  if (EPG_STATE.filter === "catchup") {
    items = items.filter(x => x.canCatchup);
  } else if (EPG_STATE.filter === "upcoming") {
    items = items.filter(x => x.isNow || !x.isPast);
  }

  if (items.length === 0) {
    box.innerHTML = `<div style="padding:30px; text-align:center; color:#94a3b8;">No matching programs in this view.</div>`;
    return;
  }

  box.innerHTML = items.map(({ item, idx, startMs, stopMs, isNow, canCatchup }) => {
    const title = decodeEpgTitle(item.title) || "Program";
    const desc = decodeEpgTitle(item.description || "");
    const startTxt = startMs ? new Date(startMs).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : (item.start || "");
    const endTxt = stopMs ? new Date(stopMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : (item.end || "");
    const pct = isNow && stopMs > startMs ? Math.min(100, Math.max(2, Math.round(((nowMs - startMs) / (stopMs - startMs)) * 100))) : 0;

    return `
      <div class="epg-prog-row ${isNow ? "is-live" : ""}">
        <div style="flex:1; min-width:0;">
          <div class="epg-prog-time">${isNow ? "🔴 LIVE NOW • " : ""}${escapeHtml(startTxt)}${endTxt ? " – " + escapeHtml(endTxt) : ""}</div>
          <div class="epg-prog-title">${escapeHtml(title)}</div>
          ${desc ? `<div class="epg-prog-desc">${escapeHtml(desc)}</div>` : ""}
          ${isNow ? `<div class="epg-live-progress"><div style="width:${pct}%"></div></div>` : ""}
        </div>
        <div>
          ${canCatchup ? `<button type="button" class="btn btn-primary btn-sm tv-focusable" onclick="playCatchupProgram(${idx})">▶ Watch Catchup</button>` : (isNow ? `<span class="epg-pill">Playing Live</span>` : "")}
        </div>
      </div>
    `;
  }).join("");
}

function playCatchupProgram(idx) {
  const item = EPG_STATE.listings[idx];
  const ch = EPG_STATE.channel;
  const s = STATE.session;
  if (!item || !ch || !s) return;

  const startMs = _parseEpgTs(item, "start_timestamp", "start");
  const stopMs = _parseEpgTs(item, "stop_timestamp", "end");
  const durationMin = Math.max(5, Math.round((stopMs - startMs) / 60000) || 60);
  const startParam = _formatCatchupStartParam(startMs);
  const title = decodeEpgTitle(item.title) || ch.name;

  closeEpgModal();
  const streamUrl = `/api/stream?type=catchup&server_id=${encodeURIComponent(s.server_id)}&username=${encodeURIComponent(s.username)}&password=${encodeURIComponent(s.password)}&stream_id=${encodeURIComponent(ch.stream_id)}&start=${encodeURIComponent(startParam)}&duration=${durationMin}&ext=ts`;
  openCinemaPlayer(`⏪ ${ch.name}: ${title}`, streamUrl, {
    type: "catchup",
    stream_id: ch.stream_id,
    start: startParam,
    duration: durationMin,
    ext: "ts",
  });
}

function toggleLiveFavorite(streamId) {
  const idx = STATE.favorites.live.indexOf(streamId);
  if (idx > -1) {
    STATE.favorites.live.splice(idx, 1);
  } else {
    STATE.favorites.live.push(streamId);
  }
  saveFavorites();
  renderLiveChannels();
}

function toggleCurrentFavorite() {
  if (STATE.activeLiveStream) {
    toggleLiveFavorite(STATE.activeLiveStream.stream_id);
    const isFav = STATE.favorites.live.includes(STATE.activeLiveStream.stream_id);
    const favBtn = document.getElementById("btn-toggle-fav");
    favBtn.textContent = isFav ? "★ Favorited" : "☆ Favorite";
    favBtn.style.color = isFav ? "#f59e0b" : "#f8fafc";
  }
}

// ==================== MOVIES (VOD) MODULE ====================
function createMovieCard(m, showCategory = false) {
  const card = document.createElement("div");
  card.className = "media-card tv-focusable";
  const posterSrc = m.stream_icon && m.stream_icon.startsWith("http") ? m.stream_icon : FALLBACK_VOD_SVG;
  const catName = showCategory ? (STATE.vodCategoryMap[String(m.category_id)] || "") : "";

  card.innerHTML = `
    <div class="media-poster-box">
      <img src="${escapeHtml(posterSrc)}" onerror="this.onerror=null; this.src='${FALLBACK_VOD_SVG}';" alt="">
      ${m.rating && !isNaN(parseFloat(m.rating)) ? `<span class="media-rating">★ ${parseFloat(m.rating).toFixed(1)}</span>` : ""}
    </div>
    <div class="media-info">
      <div class="media-title" title="${escapeHtml(m.name || "")}">${escapeHtml(m.name || "Untitled")}</div>
      <div class="media-sub">${escapeHtml(m.container_extension ? m.container_extension.toUpperCase() : "HD")}</div>
      ${catName ? `<div class="media-cat-badge" title="${escapeHtml(catName)}">${escapeHtml(catName)}</div>` : ""}
    </div>
  `;
  card.onclick = () => openMovieDetail(m);
  return card;
}

function renderVodCategories() {
  const sidebar = document.getElementById("vod-category-list");
  sidebar.innerHTML = "";

  const allItem = document.createElement("div");
  allItem.className = `cat-item tv-focusable ${STATE.activeVodCategoryId === "all" ? "active" : ""}`;
  allItem.innerHTML = `<span>All Movies</span>`;
  allItem.onclick = () => selectVodCategory("all");
  sidebar.appendChild(allItem);

  STATE.vodCategories.forEach(cat => {
    const item = document.createElement("div");
    item.className = `cat-item tv-focusable ${STATE.activeVodCategoryId === cat.category_id ? "active" : ""}`;
    item.innerHTML = `<span>${escapeHtml(cat.category_name)}</span>`;
    item.onclick = () => selectVodCategory(cat.category_id);
    sidebar.appendChild(item);
  });
}

function setVodSearchScope(scope) {
  STATE.vodSearchScope = scope;
  const btnAll = document.getElementById("scope-vod-all");
  const btnCat = document.getElementById("scope-vod-cat");
  const input = document.getElementById("input-vod-search");
  if (btnAll) btnAll.classList.toggle("active", scope === "all");
  if (btnCat) btnCat.classList.toggle("active", scope === "category");
  if (input) {
    input.placeholder = scope === "all" ? "Search ALL movies by name..." : "Search in this category...";
  }
  filterVodMovies();
}

function clearVodSearch() {
  const input = document.getElementById("input-vod-search");
  if (input) input.value = "";
  filterVodMovies();
}

async function selectVodCategory(catId) {
  STATE.activeVodCategoryId = catId;
  renderVodCategories();

  // If user currently has an "All Movies" search query active, clear it when they explicitly pick a category
  const input = document.getElementById("input-vod-search");
  if (input && input.value.trim() && STATE.vodSearchScope === "all" && catId !== "all") {
    input.value = "";
    const clearBtn = document.getElementById("btn-clear-vod-search");
    if (clearBtn) clearBtn.style.display = "none";
  }

  if (!STATE.vodCache[catId]) {
    const grid = document.getElementById("vod-movie-grid");
    grid.innerHTML = `<div style="grid-column: 1 / -1; padding: 60px; text-align: center; color: #94a3b8;"><div class="loader-ring" style="margin: 0 auto 16px; width: 28px; height: 28px;"></div>${catId === "all" ? "Loading all movies catalog..." : "Loading movies..."}</div>`;

    try {
      const s = STATE.session;
      if (catId === "all") {
        const res = await fetch(buildSearchUrl("movie", "", 200));
        const data = await res.json();
        STATE.vodCache["all"] = Array.isArray(data.items) ? data.items : [];
      } else {
        const res = await fetch(`/api/xtream?server_id=${encodeURIComponent(s.server_id)}&username=${encodeURIComponent(s.username)}&password=${encodeURIComponent(s.password)}&action=get_vod_streams&category_id=${encodeURIComponent(catId)}`);
        const items = await res.json();
        STATE.vodCache[catId] = Array.isArray(items) ? items : [];
      }
    } catch (e) {
      console.error("Failed to load movies", e);
    }
  }

  renderVodMovies();
}

function renderVodMovies(searchOverride = null) {
  const grid = document.getElementById("vod-movie-grid");
  grid.innerHTML = "";

  const input = document.getElementById("input-vod-search");
  const query = (input ? input.value : "").trim();
  const clearBtn = document.getElementById("btn-clear-vod-search");
  if (clearBtn) clearBtn.style.display = query ? "inline-flex" : "none";

  let itemsToRender = [];
  let bannerHtml = "";
  let showCategory = STATE.activeVodCategoryId === "all";

  if (searchOverride) {
    itemsToRender = searchOverride.items || [];
    showCategory = true;
    const shown = itemsToRender.length;
    const total = searchOverride.total_matches || shown;
    const catalogSize = searchOverride.total_catalog ? ` (${searchOverride.total_catalog.toLocaleString()} total movies)` : "";
    bannerHtml = `<div class="search-results-banner"><span>Showing <strong>${shown}</strong> of <strong>${total}</strong> matches for "<strong>${escapeHtml(searchOverride.query)}</strong>" across ALL categories${catalogSize}</span><button type="button" class="btn btn-secondary" onclick="clearVodSearch()">Clear Search</button></div>`;
  } else {
    let filtered = STATE.vodCache[STATE.activeVodCategoryId] || [];
    if (query) {
      filtered = rankByQuery(filtered.filter(m => matchesMultiWord(m.name, query)), query);
    }
    itemsToRender = filtered.slice(0, 200);
  }

  if (bannerHtml) {
    grid.insertAdjacentHTML("beforeend", bannerHtml);
  }

  if (!itemsToRender || itemsToRender.length === 0) {
    const msg = searchOverride
      ? `No movies found matching "${escapeHtml(searchOverride.query)}" across all categories.`
      : "No movies found in this category.";
    grid.insertAdjacentHTML("beforeend", `<div style="grid-column: 1 / -1; padding: 60px; text-align: center; color: #64748b;">${msg}</div>`);
    return;
  }

  itemsToRender.forEach(m => {
    grid.appendChild(createMovieCard(m, showCategory));
  });
}

function filterVodMovies() {
  const input = document.getElementById("input-vod-search");
  const query = (input ? input.value : "").trim();
  const clearBtn = document.getElementById("btn-clear-vod-search");
  if (clearBtn) clearBtn.style.display = query ? "inline-flex" : "none";

  if (SEARCH_TIMERS.vod) clearTimeout(SEARCH_TIMERS.vod);

  if (!query) {
    ++SEARCH_SEQ.vod;
    renderVodMovies();
    return;
  }

  // Category-only local search
  if (STATE.vodSearchScope === "category" && STATE.activeVodCategoryId !== "all") {
    ++SEARCH_SEQ.vod;
    renderVodMovies();
    return;
  }

  // Search ALL movies across ALL categories via backend index
  const grid = document.getElementById("vod-movie-grid");
  grid.innerHTML = `<div style="grid-column: 1 / -1; padding: 60px; text-align: center; color: #94a3b8;"><div class="loader-ring" style="margin: 0 auto 16px; width: 28px; height: 28px;"></div>Searching ALL movies across every category for "${escapeHtml(query)}"...</div>`;

  const seq = ++SEARCH_SEQ.vod;
  SEARCH_TIMERS.vod = setTimeout(async () => {
    try {
      const res = await fetch(buildSearchUrl("movie", query, 200));
      const data = await res.json();
      if (seq !== SEARCH_SEQ.vod) return;
      renderVodMovies(data);
    } catch (e) {
      if (seq !== SEARCH_SEQ.vod) return;
      grid.innerHTML = `<div style="grid-column: 1 / -1; padding: 60px; text-align: center; color: #fca5a5;">Search failed. Please try again.</div>`;
    }
  }, 250);
}

function openMovieDetail(movie) {
  STATE.activeVodMovie = movie;
  document.getElementById("movie-detail-title").textContent = movie.name;
  document.getElementById("movie-detail-img").src = movie.stream_icon || "";
  document.getElementById("movie-detail-rating").textContent = movie.rating && !isNaN(parseFloat(movie.rating)) ? `⭐ ${parseFloat(movie.rating).toFixed(1)}` : "⭐ N/A";
  document.getElementById("movie-detail-year").textContent = movie.year || "VOD";
  document.getElementById("movie-detail-plot").textContent = movie.plot || "High definition video on demand stream.";

  const modal = document.getElementById("modal-movie-detail");
  modal.style.display = "flex";
  if (window.TVRemote) window.TVRemote.syncFocus();
}

function closeMovieModal() {
  document.getElementById("modal-movie-detail").style.display = "none";
}

function startMoviePlayback() {
  closeMovieModal();
  const m = STATE.activeVodMovie;
  if (!m) return;

  const s = STATE.session;
  const ext = m.container_extension || "mkv";
  const streamUrl = `/api/stream?type=movie&server_id=${encodeURIComponent(s.server_id)}&username=${encodeURIComponent(s.username)}&password=${encodeURIComponent(s.password)}&stream_id=${m.stream_id}&ext=${ext}`;

  openCinemaPlayer(m.name, streamUrl, { type: "movie", stream_id: m.stream_id, ext: ext });
}

// ==================== SERIES MODULE ====================
function createSeriesCard(item, showCategory = false) {
  const card = document.createElement("div");
  card.className = "media-card tv-focusable";
  const coverSrc = item.cover && item.cover.startsWith("http") ? item.cover : FALLBACK_SERIES_SVG;
  const catName = showCategory ? (STATE.seriesCategoryMap[String(item.category_id)] || "") : "";

  card.innerHTML = `
    <div class="media-poster-box">
      <img src="${escapeHtml(coverSrc)}" onerror="this.onerror=null; this.src='${FALLBACK_SERIES_SVG}';" alt="">
      ${item.rating && !isNaN(parseFloat(item.rating)) ? `<span class="media-rating">★ ${parseFloat(item.rating).toFixed(1)}</span>` : ""}
    </div>
    <div class="media-info">
      <div class="media-title" title="${escapeHtml(item.name || "")}">${escapeHtml(item.name || "Untitled")}</div>
      <div class="media-sub">Full Series</div>
      ${catName ? `<div class="media-cat-badge" title="${escapeHtml(catName)}">${escapeHtml(catName)}</div>` : ""}
    </div>
  `;
  card.onclick = () => openSeriesDetail(item);
  return card;
}

function renderSeriesCategories() {
  const sidebar = document.getElementById("series-category-list");
  sidebar.innerHTML = "";

  const allItem = document.createElement("div");
  allItem.className = `cat-item tv-focusable ${STATE.activeSeriesCategoryId === "all" ? "active" : ""}`;
  allItem.innerHTML = `<span>All Series</span>`;
  allItem.onclick = () => selectSeriesCategory("all");
  sidebar.appendChild(allItem);

  STATE.seriesCategories.forEach(cat => {
    const item = document.createElement("div");
    item.className = `cat-item tv-focusable ${STATE.activeSeriesCategoryId === cat.category_id ? "active" : ""}`;
    item.innerHTML = `<span>${escapeHtml(cat.category_name)}</span>`;
    item.onclick = () => selectSeriesCategory(cat.category_id);
    sidebar.appendChild(item);
  });
}

function setSeriesSearchScope(scope) {
  STATE.seriesSearchScope = scope;
  const btnAll = document.getElementById("scope-series-all");
  const btnCat = document.getElementById("scope-series-cat");
  const input = document.getElementById("input-series-search");
  if (btnAll) btnAll.classList.toggle("active", scope === "all");
  if (btnCat) btnCat.classList.toggle("active", scope === "category");
  if (input) {
    input.placeholder = scope === "all" ? "Search ALL series by name..." : "Search in this category...";
  }
  filterSeries();
}

function clearSeriesSearch() {
  const input = document.getElementById("input-series-search");
  if (input) input.value = "";
  filterSeries();
}

async function selectSeriesCategory(catId) {
  STATE.activeSeriesCategoryId = catId;
  renderSeriesCategories();

  const input = document.getElementById("input-series-search");
  if (input && input.value.trim() && STATE.seriesSearchScope === "all" && catId !== "all") {
    input.value = "";
    const clearBtn = document.getElementById("btn-clear-series-search");
    if (clearBtn) clearBtn.style.display = "none";
  }

  if (!STATE.seriesCache[catId]) {
    const grid = document.getElementById("series-grid");
    grid.innerHTML = `<div style="grid-column: 1 / -1; padding: 60px; text-align: center; color: #94a3b8;"><div class="loader-ring" style="margin: 0 auto 16px; width: 28px; height: 28px;"></div>${catId === "all" ? "Loading all series catalog..." : "Loading series..."}</div>`;

    try {
      const s = STATE.session;
      if (catId === "all") {
        const res = await fetch(buildSearchUrl("series", "", 200));
        const data = await res.json();
        STATE.seriesCache["all"] = Array.isArray(data.items) ? data.items : [];
      } else {
        const res = await fetch(`/api/xtream?server_id=${encodeURIComponent(s.server_id)}&username=${encodeURIComponent(s.username)}&password=${encodeURIComponent(s.password)}&action=get_series&category_id=${encodeURIComponent(catId)}`);
        const items = await res.json();
        STATE.seriesCache[catId] = Array.isArray(items) ? items : [];
      }
    } catch (e) {
      console.error("Failed to load series category", e);
    }
  }

  renderSeries();
}

function renderSeries(searchOverride = null) {
  const grid = document.getElementById("series-grid");
  grid.innerHTML = "";

  const input = document.getElementById("input-series-search");
  const query = (input ? input.value : "").trim();
  const clearBtn = document.getElementById("btn-clear-series-search");
  if (clearBtn) clearBtn.style.display = query ? "inline-flex" : "none";

  let itemsToRender = [];
  let bannerHtml = "";
  let showCategory = STATE.activeSeriesCategoryId === "all";

  if (searchOverride) {
    itemsToRender = searchOverride.items || [];
    showCategory = true;
    const shown = itemsToRender.length;
    const total = searchOverride.total_matches || shown;
    const catalogSize = searchOverride.total_catalog ? ` (${searchOverride.total_catalog.toLocaleString()} total series)` : "";
    bannerHtml = `<div class="search-results-banner"><span>Showing <strong>${shown}</strong> of <strong>${total}</strong> matches for "<strong>${escapeHtml(searchOverride.query)}</strong>" across ALL categories${catalogSize}</span><button type="button" class="btn btn-secondary" onclick="clearSeriesSearch()">Clear Search</button></div>`;
  } else {
    let filtered = STATE.seriesCache[STATE.activeSeriesCategoryId] || [];
    if (query) {
      filtered = rankByQuery(filtered.filter(s => matchesMultiWord(s.name, query)), query);
    }
    itemsToRender = filtered.slice(0, 200);
  }

  if (bannerHtml) {
    grid.insertAdjacentHTML("beforeend", bannerHtml);
  }

  if (!itemsToRender || itemsToRender.length === 0) {
    const msg = searchOverride
      ? `No series found matching "${escapeHtml(searchOverride.query)}" across all categories.`
      : "No TV shows found in this category.";
    grid.insertAdjacentHTML("beforeend", `<div style="grid-column: 1 / -1; padding: 60px; text-align: center; color: #64748b;">${msg}</div>`);
    return;
  }

  itemsToRender.forEach(item => {
    grid.appendChild(createSeriesCard(item, showCategory));
  });
}

function filterSeries() {
  const input = document.getElementById("input-series-search");
  const query = (input ? input.value : "").trim();
  const clearBtn = document.getElementById("btn-clear-series-search");
  if (clearBtn) clearBtn.style.display = query ? "inline-flex" : "none";

  if (SEARCH_TIMERS.series) clearTimeout(SEARCH_TIMERS.series);

  if (!query) {
    ++SEARCH_SEQ.series;
    renderSeries();
    return;
  }

  if (STATE.seriesSearchScope === "category" && STATE.activeSeriesCategoryId !== "all") {
    ++SEARCH_SEQ.series;
    renderSeries();
    return;
  }

  const grid = document.getElementById("series-grid");
  grid.innerHTML = `<div style="grid-column: 1 / -1; padding: 60px; text-align: center; color: #94a3b8;"><div class="loader-ring" style="margin: 0 auto 16px; width: 28px; height: 28px;"></div>Searching ALL series across every category for "${escapeHtml(query)}"...</div>`;

  const seq = ++SEARCH_SEQ.series;
  SEARCH_TIMERS.series = setTimeout(async () => {
    try {
      const res = await fetch(buildSearchUrl("series", query, 200));
      const data = await res.json();
      if (seq !== SEARCH_SEQ.series) return;
      renderSeries(data);
    } catch (e) {
      if (seq !== SEARCH_SEQ.series) return;
      grid.innerHTML = `<div style="grid-column: 1 / -1; padding: 60px; text-align: center; color: #fca5a5;">Search failed. Please try again.</div>`;
    }
  }, 250);
}

async function openSeriesDetail(series) {
  STATE.activeSeries = series;
  document.getElementById("series-detail-title").textContent = series.name;
  document.getElementById("series-detail-plot").textContent = series.plot || "Fetching seasons and episodes...";

  const modal = document.getElementById("modal-series-detail");
  modal.style.display = "flex";

  const s = STATE.session;
  const url = `/api/xtream?server_id=${encodeURIComponent(s.server_id)}&username=${encodeURIComponent(s.username)}&password=${encodeURIComponent(s.password)}&action=get_series_info&series_id=${series.series_id}`;

  try {
    const res = await fetch(url);
    const data = await res.json();
    renderSeriesSeasonsAndEpisodes(data);
  } catch (e) {
    document.getElementById("series-detail-plot").textContent = "Could not fetch episodes.";
  }
}

function renderSeriesSeasonsAndEpisodes(info) {
  const tabs = document.getElementById("series-seasons-tabs");
  const epContainer = document.getElementById("series-episodes-list");
  tabs.innerHTML = "";
  epContainer.innerHTML = "";

  const episodesBySeason = info.episodes || {};
  const seasons = Object.keys(episodesBySeason);

  if (seasons.length === 0) {
    epContainer.innerHTML = `<div style="padding: 20px; color: #64748b;">No episodes available.</div>`;
    return;
  }

  seasons.forEach((seasonNum, index) => {
    const tab = document.createElement("div");
    tab.className = `season-tab tv-focusable ${index === 0 ? "active" : ""}`;
    tab.textContent = `Season ${seasonNum}`;
    tab.onclick = () => {
      document.querySelectorAll(".season-tab").forEach(t => t.classList.remove("active"));
      tab.classList.add("active");
      renderEpisodesList(episodesBySeason[seasonNum]);
    };
    tabs.appendChild(tab);
  });

  renderEpisodesList(episodesBySeason[seasons[0]]);
}

function renderEpisodesList(episodes) {
  const container = document.getElementById("series-episodes-list");
  container.innerHTML = "";

  if (!episodes || episodes.length === 0) {
    container.innerHTML = `<div style="padding: 20px; color: #64748b;">No episodes in this season.</div>`;
    return;
  }

  episodes.forEach(ep => {
    const card = document.createElement("div");
    card.className = "episode-card tv-focusable";
    card.innerHTML = `
      <div class="episode-title">Ep ${escapeHtml(ep.episode_num || "#")}: ${escapeHtml(ep.title || "Episode")}</div>
      <div class="episode-duration">${escapeHtml(ep.info?.duration || "HD")} • Play Episode ▶</div>
    `;
    card.onclick = () => playSeriesEpisode(ep);
    container.appendChild(card);
  });
}

function playSeriesEpisode(ep) {
  closeSeriesModal();
  const s = STATE.session;
  const ext = ep.container_extension || "mp4";
  const streamUrl = `/api/stream?type=series&server_id=${encodeURIComponent(s.server_id)}&username=${encodeURIComponent(s.username)}&password=${encodeURIComponent(s.password)}&stream_id=${ep.id}&ext=${ext}`;

  openCinemaPlayer(ep.title || `Episode ${ep.episode_num}`, streamUrl, { type: "series", stream_id: ep.id, ext: ext });
}

function closeSeriesModal() {
  document.getElementById("modal-series-detail").style.display = "none";
}

// ==================== VIDEO PLAYERS (HLS vs SMART RANGE PROXY + REMUX RECOVERY) ====================
const CINEMA_STATE = {
  active: false,
  title: "",
  baseStreamUrl: "",
  streamInfo: null,
  lastTime: 0,
  pausedAt: null,
  remuxMode: false,
  remuxOffsetSec: 0,
  recovering: false,
  stallTimer: null,
  statusTimer: null,
  pendingSeekTarget: null,
};

function formatTimeSec(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`
    : `${m}:${String(r).padStart(2, "0")}`;
}

function showCinemaStatus(msg, autoHideMs = 0) {
  const el = document.getElementById("cinema-status-pill");
  if (!el) return;
  if (CINEMA_STATE.statusTimer) {
    clearTimeout(CINEMA_STATE.statusTimer);
    CINEMA_STATE.statusTimer = null;
  }
  if (!msg) {
    el.style.display = "none";
    return;
  }
  el.textContent = msg;
  el.style.display = "block";
  if (autoHideMs > 0) {
    CINEMA_STATE.statusTimer = setTimeout(() => {
      el.style.display = "none";
    }, autoHideMs);
  }
}

function updateRemuxButtonUI() {
  const btn = document.getElementById("btn-cinema-remux");
  if (!btn) return;
  btn.textContent = CINEMA_STATE.remuxMode ? "⚡ Fast Remux: On" : "⚡ Fast Remux: Off";
  btn.classList.toggle("btn-remux-active", CINEMA_STATE.remuxMode);
}

function getCinemaEffectiveTime() {
  const v = document.getElementById("video-cinema");
  const cur = v ? (v.currentTime || 0) : 0;
  return CINEMA_STATE.remuxMode ? (CINEMA_STATE.remuxOffsetSec + cur) : cur;
}

function buildCinemaRemuxUrl(startSec) {
  const info = CINEMA_STATE.streamInfo;
  const s = STATE.session;
  if (!info || !s) return CINEMA_STATE.baseStreamUrl;
  let url = `/api/stream_remux?type=${encodeURIComponent(info.type || "movie")}&server_id=${encodeURIComponent(s.server_id)}&username=${encodeURIComponent(s.username)}&password=${encodeURIComponent(s.password)}&stream_id=${encodeURIComponent(info.stream_id)}&ext=${encodeURIComponent(info.ext || "mkv")}&start=${encodeURIComponent(Math.max(0, startSec).toFixed(1))}`;
  if (info.type === "catchup") {
    url += `&start_epg=${encodeURIComponent(info.start || "")}&duration=${encodeURIComponent(info.duration || 60)}`;
  }
  return url;
}

function initCinemaPlayerEvents() {
  const v = document.getElementById("video-cinema");
  if (!v || v._kokoEventsBound) return;
  v._kokoEventsBound = true;

  v.addEventListener("timeupdate", () => {
    if (!CINEMA_STATE.active) return;
    if (v.currentTime > 0.5 && !v.seeking) {
      CINEMA_STATE.lastTime = getCinemaEffectiveTime();
      CINEMA_STATE.recovering = false;
    }
  });

  v.addEventListener("pause", () => {
    if (!CINEMA_STATE.active || v.ended) return;
    const eff = getCinemaEffectiveTime();
    if (eff > 1) {
      CINEMA_STATE.pausedAt = eff;
      CINEMA_STATE.lastTime = eff;
    }
  });

  v.addEventListener("play", () => {
    if (!CINEMA_STATE.active) return;
    // Prevent Chromium from restarting from 0:00 after a pause/idle timeout!
    if (!CINEMA_STATE.remuxMode && CINEMA_STATE.pausedAt && CINEMA_STATE.pausedAt > 2 && v.currentTime < 1.0) {
      const target = CINEMA_STATE.pausedAt;
      showCinemaStatus(`Resuming at ${formatTimeSec(target)}...`, 2000);
      try {
        v.currentTime = target;
      } catch (e) {}
    }
  });

  v.addEventListener("playing", () => {
    if (CINEMA_STATE.stallTimer) {
      clearTimeout(CINEMA_STATE.stallTimer);
      CINEMA_STATE.stallTimer = null;
    }
    CINEMA_STATE.recovering = false;
    if (CINEMA_STATE.pendingSeekTarget !== null && !CINEMA_STATE.remuxMode) {
      const target = CINEMA_STATE.pendingSeekTarget;
      CINEMA_STATE.pendingSeekTarget = null;
      if (Math.abs(v.currentTime - target) > 3 && target > 2) {
        try {
          v.currentTime = target;
        } catch (e) {}
      }
    }
    showCinemaStatus("");
  });

  v.addEventListener("seeking", () => {
    if (!CINEMA_STATE.active) return;
    const target = v.currentTime;
    if (target > 1) {
      CINEMA_STATE.lastTime = CINEMA_STATE.remuxMode ? (CINEMA_STATE.remuxOffsetSec + target) : target;
    }
    if (CINEMA_STATE.stallTimer) clearTimeout(CINEMA_STATE.stallTimer);
    // If direct Range seek stalls > 4s, auto-switch to Fast Remux at exact target time
    if (!CINEMA_STATE.remuxMode && CINEMA_STATE.streamInfo && !CINEMA_STATE.baseStreamUrl.includes(".m3u8")) {
      CINEMA_STATE.stallTimer = setTimeout(() => {
        if (CINEMA_STATE.active && (v.seeking || v.readyState < 3)) {
          switchCinemaToRemuxAt(target, "Seeking via Fast Remux...");
        }
      }, 4000);
    }
  });

  v.addEventListener("waiting", () => {
    if (!CINEMA_STATE.active || v.paused) return;
    showCinemaStatus("Buffering stream...");
    if (CINEMA_STATE.stallTimer) clearTimeout(CINEMA_STATE.stallTimer);
    CINEMA_STATE.stallTimer = setTimeout(() => {
      if (CINEMA_STATE.active && !v.paused && v.readyState < 3 && !CINEMA_STATE.recovering) {
        recoverCinemaPlayback();
      }
    }, 5500);
  });

  v.addEventListener("error", () => {
    if (!CINEMA_STATE.active || CINEMA_STATE.recovering) return;
    recoverCinemaPlayback();
  });
}

function switchCinemaToRemuxAt(startSec, label = "") {
  if (!CINEMA_STATE.streamInfo) return;
  const target = Math.max(0, startSec || 0);
  CINEMA_STATE.remuxMode = true;
  CINEMA_STATE.remuxOffsetSec = target;
  CINEMA_STATE.pausedAt = null;
  CINEMA_STATE.recovering = false;
  updateRemuxButtonUI();
  showCinemaStatus(label || `Playing at ${formatTimeSec(target)} (Fast Remux)...`, 3000);
  startDirectPlayer("video-cinema", buildCinemaRemuxUrl(target));
}

function recoverCinemaPlayback() {
  if (!CINEMA_STATE.active || CINEMA_STATE.recovering) return;
  CINEMA_STATE.recovering = true;
  const resumeAt = Math.max(CINEMA_STATE.pausedAt || 0, CINEMA_STATE.lastTime || 0);

  if (!CINEMA_STATE.remuxMode && CINEMA_STATE.streamInfo && !CINEMA_STATE.baseStreamUrl.includes(".m3u8")) {
    switchCinemaToRemuxAt(resumeAt, `Reconnecting at ${formatTimeSec(resumeAt)}...`);
    return;
  }

  const url = CINEMA_STATE.remuxMode ? buildCinemaRemuxUrl(resumeAt) : CINEMA_STATE.baseStreamUrl;
  CINEMA_STATE.pendingSeekTarget = CINEMA_STATE.remuxMode ? null : resumeAt;
  showCinemaStatus(`Reconnecting at ${formatTimeSec(resumeAt)}...`, 3000);
  if (url.includes(".m3u8")) {
    startHlsPlayer("video-cinema", url, false);
  } else {
    startDirectPlayer("video-cinema", url);
  }
}

function seekCinemaRelative(deltaSec) {
  const v = document.getElementById("video-cinema");
  if (!v || !CINEMA_STATE.active) return;

  if (CINEMA_STATE.remuxMode) {
    const nextSec = Math.max(0, getCinemaEffectiveTime() + deltaSec);
    switchCinemaToRemuxAt(nextSec, `Jumping to ${formatTimeSec(nextSec)}...`);
    return;
  }

  const target = Math.max(0, (v.currentTime || CINEMA_STATE.lastTime || 0) + deltaSec);
  CINEMA_STATE.lastTime = target;
  CINEMA_STATE.pausedAt = v.paused ? target : null;
  showCinemaStatus(`Seeking to ${formatTimeSec(target)}...`, 1500);
  try {
    v.currentTime = target;
  } catch (e) {
    switchCinemaToRemuxAt(target, `Seeking to ${formatTimeSec(target)}...`);
  }
}

function toggleCinemaRemuxMode() {
  if (!CINEMA_STATE.active) return;
  const cur = getCinemaEffectiveTime();
  if (!CINEMA_STATE.remuxMode) {
    switchCinemaToRemuxAt(cur, `Switched to Fast Remux at ${formatTimeSec(cur)}`);
  } else {
    CINEMA_STATE.remuxMode = false;
    CINEMA_STATE.remuxOffsetSec = 0;
    CINEMA_STATE.pendingSeekTarget = cur;
    updateRemuxButtonUI();
    showCinemaStatus(`Direct Mode at ${formatTimeSec(cur)}...`, 2500);
    startDirectPlayer("video-cinema", CINEMA_STATE.baseStreamUrl);
  }
}

function openCinemaPlayer(title, streamUrl, streamInfo = null) {
  stopLivePlayer();
  initCinemaPlayerEvents();

  CINEMA_STATE.active = true;
  CINEMA_STATE.title = title;
  CINEMA_STATE.baseStreamUrl = streamUrl;
  CINEMA_STATE.streamInfo = streamInfo;
  CINEMA_STATE.lastTime = 0;
  CINEMA_STATE.pausedAt = null;
  CINEMA_STATE.remuxMode = false;
  CINEMA_STATE.remuxOffsetSec = 0;
  CINEMA_STATE.recovering = false;
  CINEMA_STATE.pendingSeekTarget = null;
  if (CINEMA_STATE.stallTimer) {
    clearTimeout(CINEMA_STATE.stallTimer);
    CINEMA_STATE.stallTimer = null;
  }
  updateRemuxButtonUI();
  showCinemaStatus("");

  document.getElementById("cinema-title").textContent = title;
  const overlay = document.getElementById("modal-cinema-player");
  overlay.style.display = "flex";

  setSubtitleStreamContext("cinema", streamInfo);
  // Only auto-probe embedded subtitles in background if account allows >1 connection
  const maxCons = Number(STATE.session?.user_info?.max_connections || 1);
  if (maxCons > 1 && streamInfo && (streamInfo.type === "movie" || streamInfo.type === "series")) {
    setTimeout(() => {
      if (CINEMA_STATE.active) probeEmbeddedSubtitlesFor("cinema");
    }, 1500);
  }

  if (streamUrl.includes(".m3u8")) {
    startHlsPlayer("video-cinema", streamUrl, false);
  } else {
    startDirectPlayer("video-cinema", streamUrl);
  }
}

function startDirectPlayer(videoElementId, streamUrl) {
  if (typeof window.KokoResolveStreamUrl === "function") {
    streamUrl = window.KokoResolveStreamUrl(streamUrl);
  }
  const video = document.getElementById(videoElementId);
  if (!video) return;

  if (videoElementId === "video-cinema" && STATE.hlsCinema) {
    STATE.hlsCinema.destroy();
    STATE.hlsCinema = null;
  } else if (videoElementId === "video-element-live" && STATE.hlsLive) {
    STATE.hlsLive.destroy();
    STATE.hlsLive = null;
  }

  video.pause();
  video.removeAttribute("src");
  video.load();

  video.src = streamUrl;
  video.load();
  video.play().catch(e => {
    console.log("Direct video autoplay wait:", e);
  });
}

function startHlsPlayer(videoElementId, streamUrl, isLive = true) {
  if (typeof window.KokoResolveStreamUrl === "function") {
    streamUrl = window.KokoResolveStreamUrl(streamUrl);
  }
  const video = document.getElementById(videoElementId);
  if (!video) return;

  if (Hls.isSupported()) {
    if (videoElementId === "video-element-live" && STATE.hlsLive) {
      STATE.hlsLive.destroy();
    } else if (videoElementId === "video-cinema" && STATE.hlsCinema) {
      STATE.hlsCinema.destroy();
    }

    const hls = new Hls({
      enableWorker: true,
      lowLatencyMode: isLive,
      backBufferLength: isLive ? 30 : 90
    });

    hls.loadSource(streamUrl);
    hls.attachMedia(video);
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      video.play().catch(e => console.log("Auto-play prevented", e));
    });

    let mediaRecoverTries = 0;
    let netRecoverTries = 0;
    hls.on(Hls.Events.ERROR, (event, data) => {
      if (!data || !data.fatal) return;
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR && netRecoverTries < 2) {
        netRecoverTries++;
        hls.startLoad();
      } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoverTries < 2) {
        mediaRecoverTries++;
        hls.recoverMediaError();
      } else {
        hls.destroy();
        if (videoElementId === "video-element-live" && STATE.activeLiveStream && STATE.session) {
          const s = STATE.session;
          const remuxLive = `/api/stream_remux?type=live&server_id=${encodeURIComponent(s.server_id)}&username=${encodeURIComponent(s.username)}&password=${encodeURIComponent(s.password)}&stream_id=${encodeURIComponent(STATE.activeLiveStream.stream_id)}&ext=ts`;
          startDirectPlayer(videoElementId, remuxLive);
        }
      }
    });

    if (videoElementId === "video-element-live") {
      STATE.hlsLive = hls;
    } else {
      STATE.hlsCinema = hls;
    }
  } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
    video.src = streamUrl;
    video.play().catch(e => console.log("Auto-play prevented", e));
  } else {
    startDirectPlayer(videoElementId, streamUrl);
  }
}

async function openExternalVlc(payload) {
  try {
    const res = await fetch("/api/open_external", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      alert(data.error || "Could not launch external player.");
      return;
    }
    showCinemaStatus(`Opened in ${data.player}`, 2500);
  } catch (e) {
    alert("Could not launch external player: " + e.message);
  }
}

function openCinemaInVlc() {
  const s = STATE.session;
  const info = CINEMA_STATE.streamInfo;
  if (!s || !info) return;
  const v = document.getElementById("video-cinema");
  if (v) v.pause();
  openExternalVlc({
    server_id: s.server_id,
    username: s.username,
    password: s.password,
    stream_id: info.stream_id,
    type: info.type || "movie",
    ext: info.ext || "mkv",
    start: info.start || "",
    duration: info.duration || 60,
  });
}

function openLiveInVlc() {
  const s = STATE.session;
  const ch = STATE.activeLiveStream;
  if (!s || !ch) {
    alert("Please select a channel first.");
    return;
  }
  const v = document.getElementById("video-element-live");
  if (v) v.pause();
  openExternalVlc({
    server_id: s.server_id,
    username: s.username,
    password: s.password,
    stream_id: ch.stream_id,
    type: "live",
    ext: "ts",
  });
}

function stopLivePlayer() {
  stopSubtitlesFor("live");
  if (STATE.hlsLive) {
    STATE.hlsLive.destroy();
    STATE.hlsLive = null;
  }
  const video = document.getElementById("video-element-live");
  if (video) {
    video.pause();
    video.removeAttribute("src");
    video.load();
  }
  const placeholder = document.getElementById("live-placeholder");
  if (placeholder) placeholder.style.display = "flex";
}

function stopCinemaPlayer() {
  CINEMA_STATE.active = false;
  if (CINEMA_STATE.stallTimer) {
    clearTimeout(CINEMA_STATE.stallTimer);
    CINEMA_STATE.stallTimer = null;
  }
  showCinemaStatus("");
  stopSubtitlesFor("cinema");
  if (STATE.hlsCinema) {
    STATE.hlsCinema.destroy();
    STATE.hlsCinema = null;
  }
  const video = document.getElementById("video-cinema");
  if (video) {
    video.pause();
    video.removeAttribute("src");
    video.load();
  }
}

function stopAllPlayers() {
  stopLivePlayer();
  stopCinemaPlayer();
}

function closeCinemaPlayer() {
  closeSubtitleModal();
  stopCinemaPlayer();
  document.getElementById("modal-cinema-player").style.display = "none";
}

function toggleFullScreenPlayer(elementId) {
  const el = document.getElementById(elementId);
  if (!el) return;

  if (typeof window.KokoNative === "object" && window.KokoNative !== null) {
    if (elementId === "live-player-box") {
      const liveView = document.getElementById("view-live");
      if (liveView) {
        liveView.classList.toggle("live-fullscreen");
        return;
      }
    }
    el.classList.toggle("koko-fullscreen-box");
    return;
  }

  if (!document.fullscreenElement) {
    if (el.requestFullscreen) {
      el.requestFullscreen().catch(() => el.classList.toggle("koko-fullscreen-box"));
    } else if (el.webkitRequestFullscreen) {
      el.webkitRequestFullscreen();
    } else {
      el.classList.toggle("koko-fullscreen-box");
    }
  } else {
    if (document.exitFullscreen) {
      document.exitFullscreen();
    }
  }
}

// ==================== HYBRID SUBTITLES (EMBEDDED MKV + LOCAL AI WHISPER + .SRT/.VTT) ====================
const SUB_STATE = {
  capabilities: null,
  modalTarget: "cinema", // "live" | "cinema"
  fontSize: localStorage.getItem("vip_sub_size") || "md",
  players: {
    live: createEmptySubPlayer(),
    cinema: createEmptySubPlayer(),
  }
};

function createEmptySubPlayer() {
  return {
    streamInfo: null,
    embeddedTracks: [],
    probing: false,
    probeError: null,
    mode: "off", // "off" | "embedded" | "ai" | "local"
    label: "Off",
    trackIndex: null,
    aiMode: null,
    rtl: false,
    cues: [],
    eventSource: null,
    liveClearTimer: null,
    statusTimer: null,
    streamStartSec: 0,
  };
}

function initSubtitleSystem() {
  applySubtitleSize(SUB_STATE.fontSize);

  fetch("/api/subtitles/capabilities")
    .then(r => r.json())
    .then(caps => {
      SUB_STATE.capabilities = caps;
    })
    .catch(() => {
      SUB_STATE.capabilities = { embedded_available: false, ai_available: false };
    });

  // Bind video timeupdate & seeked listeners for synced subtitles
  const cinemaVideo = document.getElementById("video-cinema");
  if (cinemaVideo) {
    cinemaVideo.addEventListener("timeupdate", () => syncSubtitleOverlay("cinema"));
    cinemaVideo.addEventListener("seeked", () => handleSubtitleSeek("cinema"));
  }

  const liveVideo = document.getElementById("video-element-live");
  if (liveVideo) {
    liveVideo.addEventListener("timeupdate", () => syncSubtitleOverlay("live"));
  }
}

function getSubDom(target) {
  if (target === "live") {
    return {
      video: document.getElementById("video-element-live"),
      overlay: document.getElementById("live-subtitle-overlay"),
      textEl: document.getElementById("live-subtitle-text"),
      statusEl: document.getElementById("live-subtitle-status"),
      btn: document.getElementById("btn-live-subtitles"),
    };
  }
  return {
    video: document.getElementById("video-cinema"),
    overlay: document.getElementById("cinema-subtitle-overlay"),
    textEl: document.getElementById("cinema-subtitle-text"),
    statusEl: document.getElementById("cinema-subtitle-status"),
    btn: document.getElementById("btn-cinema-subtitles"),
  };
}

function setSubtitleStreamContext(target, streamInfo) {
  stopSubtitlesFor(target);
  const p = SUB_STATE.players[target];
  p.streamInfo = streamInfo;
  p.embeddedTracks = [];
  p.probing = false;
  p.probeError = null;
  updateSubtitleButtonLabel(target);
}

function stopSubtitlesFor(target) {
  const p = SUB_STATE.players[target];
  if (!p) return;

  if (p.eventSource) {
    try { p.eventSource.close(); } catch (e) {}
    p.eventSource = null;
  }
  if (p.liveClearTimer) {
    clearTimeout(p.liveClearTimer);
    p.liveClearTimer = null;
  }
  if (p.statusTimer) {
    clearTimeout(p.statusTimer);
    p.statusTimer = null;
  }

  p.mode = "off";
  p.label = "Off";
  p.trackIndex = null;
  p.aiMode = null;
  p.rtl = false;
  p.cues = [];

  const dom = getSubDom(target);
  if (dom.overlay) dom.overlay.style.display = "none";
  if (dom.textEl) dom.textEl.textContent = "";
  if (dom.statusEl) dom.statusEl.style.display = "none";
  updateSubtitleButtonLabel(target);
}

function showSubtitleStatus(target, message, autoHideMs = 0) {
  const dom = getSubDom(target);
  const p = SUB_STATE.players[target];
  if (!dom.statusEl) return;

  if (p.statusTimer) {
    clearTimeout(p.statusTimer);
    p.statusTimer = null;
  }

  if (!message) {
    dom.statusEl.style.display = "none";
    return;
  }

  dom.statusEl.textContent = message;
  dom.statusEl.style.display = "block";

  if (autoHideMs > 0) {
    p.statusTimer = setTimeout(() => {
      dom.statusEl.style.display = "none";
    }, autoHideMs);
  }
}

function updateSubtitleButtonLabel(target) {
  const dom = getSubDom(target);
  const p = SUB_STATE.players[target];
  if (!dom.btn || !p) return;

  if (p.mode !== "off") {
    dom.btn.classList.add("btn-sub-active");
    dom.btn.textContent = `CC: ${p.label}`;
  } else {
    dom.btn.classList.remove("btn-sub-active");
    if (p.embeddedTracks && p.embeddedTracks.length > 0) {
      dom.btn.textContent = `CC Subtitles (${p.embeddedTracks.length})`;
    } else {
      dom.btn.textContent = "CC Subtitles";
    }
  }
}

function buildSubtitleApiParams(streamInfo) {
  const s = STATE.session;
  return `type=${encodeURIComponent(streamInfo.type)}&server_id=${encodeURIComponent(s.server_id)}&username=${encodeURIComponent(s.username)}&password=${encodeURIComponent(s.password)}&stream_id=${encodeURIComponent(streamInfo.stream_id)}&ext=${encodeURIComponent(streamInfo.ext || "mkv")}`;
}

async function probeEmbeddedSubtitlesFor(target) {
  const p = SUB_STATE.players[target];
  if (!p || !p.streamInfo || !STATE.session) return;

  const expectedId = p.streamInfo.stream_id;
  p.probing = true;
  p.probeError = null;
  if (SUB_STATE.modalTarget === target && isSubtitleModalOpen()) {
    renderSubtitleModal();
  }

  try {
    const res = await fetch(`/api/subtitles/tracks?${buildSubtitleApiParams(p.streamInfo)}`);
    const data = await res.json();
    // Ignore if user switched to another movie/episode while probing
    if (!p.streamInfo || p.streamInfo.stream_id !== expectedId) return;

    p.embeddedTracks = Array.isArray(data.tracks) ? data.tracks : [];
    p.probeError = data.error || null;
  } catch (e) {
    if (!p.streamInfo || p.streamInfo.stream_id !== expectedId) return;
    p.embeddedTracks = [];
    p.probeError = "Could not probe embedded tracks.";
  } finally {
    p.probing = false;
    updateSubtitleButtonLabel(target);
    if (SUB_STATE.modalTarget === target && isSubtitleModalOpen()) {
      renderSubtitleModal();
    }
  }
}

function isSubtitleModalOpen() {
  const modal = document.getElementById("modal-subtitles");
  return modal && modal.style.display !== "none";
}

function openSubtitleModal(target) {
  const p = SUB_STATE.players[target];
  if (!p || !p.streamInfo) {
    alert("Please start playing a channel, movie, or episode first.");
    return;
  }
  SUB_STATE.modalTarget = target;

  // Refresh capabilities if not loaded
  if (!SUB_STATE.capabilities) {
    fetch("/api/subtitles/capabilities")
      .then(r => r.json())
      .then(caps => {
        SUB_STATE.capabilities = caps;
        renderSubtitleModal();
      }).catch(() => {});
  }

  // Trigger embedded probe for VOD/Series if not already done
  if ((p.streamInfo.type === "movie" || p.streamInfo.type === "series") && !p.probing && p.embeddedTracks.length === 0 && !p.probeError) {
    probeEmbeddedSubtitlesFor(target);
  }

  renderSubtitleModal();
  const modal = document.getElementById("modal-subtitles");
  if (modal) modal.style.display = "flex";
  if (window.TVRemote) window.TVRemote.syncFocus();
}

function closeSubtitleModal() {
  const modal = document.getElementById("modal-subtitles");
  if (modal) modal.style.display = "none";
}

function renderSubtitleModal() {
  const target = SUB_STATE.modalTarget;
  const p = SUB_STATE.players[target];
  if (!p) return;

  const currentEl = document.getElementById("subtitle-modal-current");
  if (currentEl) currentEl.textContent = `Current: ${p.label}`;

  // Embedded section (shown for Movies & Series; hidden for Live TV)
  const embeddedSec = document.getElementById("subtitle-embedded-section");
  const embeddedList = document.getElementById("embedded-track-list");
  const embeddedBadge = document.getElementById("embedded-count-badge");

  if (p.streamInfo && p.streamInfo.type === "live") {
    if (embeddedSec) embeddedSec.style.display = "none";
  } else {
    if (embeddedSec) embeddedSec.style.display = "block";
    if (p.probing) {
      if (embeddedBadge) embeddedBadge.textContent = "Checking...";
      if (embeddedList) {
        embeddedList.innerHTML = `<div class="subtitle-empty-msg">Scanning video file for embedded subtitle tracks...</div>`;
      }
    } else if (p.embeddedTracks.length > 0) {
      if (embeddedBadge) embeddedBadge.textContent = `${p.embeddedTracks.length} Found`;
      if (embeddedList) {
        embeddedList.innerHTML = "";
        p.embeddedTracks.forEach(tr => {
          const isActive = p.mode === "embedded" && p.trackIndex === tr.index;
          const opt = document.createElement("div");
          opt.className = `subtitle-option tv-focusable ${isActive ? "active" : ""}`;
          opt.innerHTML = `
            <div>
              <div class="sub-opt-title">${escapeHtml(tr.label)}</div>
              <div class="sub-opt-meta">Embedded ${escapeHtml((tr.codec || "SRT").toUpperCase())} track #${tr.index + 1}</div>
            </div>
            <span class="sub-opt-pill">${escapeHtml((tr.lang || "SUB").toUpperCase())}</span>
          `;
          opt.onclick = () => selectEmbeddedSubtitle(tr);
          embeddedList.appendChild(opt);
        });
      }
    } else {
      if (embeddedBadge) embeddedBadge.textContent = "None in file";
      if (embeddedList) {
        const errNote = p.probeError ? ` (${escapeHtml(p.probeError)})` : "";
        embeddedList.innerHTML = `<div class="subtitle-empty-msg">No embedded subtitles inside this video file${errNote}. Use <strong>✨ Local AI Subtitles</strong> below!</div>`;
      }
    }
  }

  // AI Engine availability badge & active highlights
  const aiBadge = document.getElementById("ai-engine-badge");
  const caps = SUB_STATE.capabilities;
  if (aiBadge) {
    if (caps && caps.ai_available === false) {
      aiBadge.textContent = "Setup Needed";
      aiBadge.classList.add("unavailable");
    } else {
      aiBadge.textContent = "Free • Ready";
      aiBadge.classList.remove("unavailable");
    }
  }

  ["auto", "en", "ar"].forEach(m => {
    const el = document.getElementById(`ai-opt-${m}`);
    if (el) {
      el.classList.toggle("active", p.mode === "ai" && p.aiMode === m);
    }
  });
}

function turnOffSubtitles() {
  stopSubtitlesFor(SUB_STATE.modalTarget);
  closeSubtitleModal();
}

function selectEmbeddedSubtitle(track) {
  const target = SUB_STATE.modalTarget;
  const p = SUB_STATE.players[target];
  if (!p || !p.streamInfo) return;

  const savedTracks = p.embeddedTracks;
  const savedInfo = p.streamInfo;
  stopSubtitlesFor(target);
  p.embeddedTracks = savedTracks;
  p.streamInfo = savedInfo;

  p.mode = "embedded";
  p.trackIndex = track.index;
  p.rtl = Boolean(track.rtl);
  p.label = track.label.split(" — ")[0];
  p.cues = [];

  closeSubtitleModal();
  updateSubtitleButtonLabel(target);

  const dom = getSubDom(target);
  const startSec = dom.video ? Math.max(0, dom.video.currentTime || 0) : 0;
  startEmbeddedSubtitleStream(target, startSec);
}

function startEmbeddedSubtitleStream(target, startSec) {
  const p = SUB_STATE.players[target];
  if (!p || !p.streamInfo) return;

  if (p.eventSource) {
    try { p.eventSource.close(); } catch (e) {}
    p.eventSource = null;
  }

  p.streamStartSec = startSec;
  p.cues = [];
  showSubtitleStatus(target, `Loading ${p.label} subtitles...`);

  const url = `/api/subtitles/embedded_stream?${buildSubtitleApiParams(p.streamInfo)}&track=${encodeURIComponent(p.trackIndex)}&start=${encodeURIComponent(startSec.toFixed(2))}`;
  const es = new EventSource(url);
  p.eventSource = es;

  es.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === "status") {
        showSubtitleStatus(target, msg.message, 3500);
      } else if (msg.type === "cue") {
        p.cues.push(msg);
        syncSubtitleOverlay(target);
      } else if (msg.type === "error") {
        showSubtitleStatus(target, msg.message, 5000);
      } else if (msg.type === "done") {
        es.close();
        if (p.eventSource === es) p.eventSource = null;
      }
    } catch (e) {}
  };

  es.onerror = () => {
    if (p.eventSource === es) {
      es.close();
      p.eventSource = null;
    }
  };
}

function selectAiSubtitles(aiMode) {
  const target = SUB_STATE.modalTarget;
  const p = SUB_STATE.players[target];
  if (!p || !p.streamInfo) return;

  if (SUB_STATE.capabilities && SUB_STATE.capabilities.ai_available === false) {
    alert("Local AI Subtitles require faster-whisper & ffmpeg.\n\nDouble-click 'setup_ai_subtitles.bat' in the iptv-player folder once to install them for free.");
    return;
  }

  const savedTracks = p.embeddedTracks;
  const savedInfo = p.streamInfo;
  stopSubtitlesFor(target);
  p.embeddedTracks = savedTracks;
  p.streamInfo = savedInfo;

  const labelMap = { auto: "AI Auto", en: "AI English", ar: "AI Arabic" };
  p.mode = "ai";
  p.aiMode = aiMode;
  p.rtl = (aiMode === "ar");
  p.label = labelMap[aiMode] || "AI";
  p.cues = [];

  closeSubtitleModal();
  updateSubtitleButtonLabel(target);

  const dom = getSubDom(target);
  const startSec = (p.streamInfo.type === "live") ? 0 : (dom.video ? Math.max(0, dom.video.currentTime || 0) : 0);
  startAiSubtitleStream(target, startSec);
}

function startAiSubtitleStream(target, startSec) {
  const p = SUB_STATE.players[target];
  if (!p || !p.streamInfo) return;

  if (p.eventSource) {
    try { p.eventSource.close(); } catch (e) {}
    p.eventSource = null;
  }

  p.streamStartSec = startSec;
  p.cues = [];
  showSubtitleStatus(target, `✨ Starting ${p.label}...`);

  const url = `/api/subtitles/ai_stream?${buildSubtitleApiParams(p.streamInfo)}&mode=${encodeURIComponent(p.aiMode)}&start=${encodeURIComponent(startSec.toFixed(2))}`;
  const es = new EventSource(url);
  p.eventSource = es;

  es.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === "status") {
        showSubtitleStatus(target, `✨ ${msg.message}`, 4000);
      } else if (msg.type === "cue") {
        if (msg.live || p.streamInfo.type === "live") {
          displayLiveCaptionNow(target, msg.text, Boolean(msg.rtl));
        } else {
          p.cues.push(msg);
          syncSubtitleOverlay(target);
        }
      } else if (msg.type === "error") {
        showSubtitleStatus(target, msg.message, 6000);
      } else if (msg.type === "done") {
        es.close();
        if (p.eventSource === es) p.eventSource = null;
      }
    } catch (e) {}
  };

  es.onerror = () => {
    if (p.eventSource === es) {
      es.close();
      p.eventSource = null;
    }
  };
}

function displayLiveCaptionNow(target, text, isRtl) {
  const dom = getSubDom(target);
  const p = SUB_STATE.players[target];
  if (!dom.overlay || !dom.textEl) return;

  dom.textEl.textContent = text;
  dom.textEl.classList.toggle("rtl", isRtl);
  dom.overlay.style.display = "flex";

  if (p.liveClearTimer) clearTimeout(p.liveClearTimer);
  p.liveClearTimer = setTimeout(() => {
    if (p.mode !== "off") {
      dom.overlay.style.display = "none";
    }
  }, 5500);
}

function syncSubtitleOverlay(target) {
  const p = SUB_STATE.players[target];
  const dom = getSubDom(target);
  if (!p || !dom.video || !dom.overlay || !dom.textEl) return;
  if (p.mode === "off" || (p.streamInfo && p.streamInfo.type === "live")) return;

  const t = dom.video.currentTime || 0;
  let activeCue = null;
  // Search backwards since newest cues are at the end
  for (let i = p.cues.length - 1; i >= 0; i--) {
    const c = p.cues[i];
    if (t >= c.start - 0.15 && t <= c.end + 0.35) {
      activeCue = c;
      break;
    }
  }

  if (activeCue) {
    dom.textEl.textContent = activeCue.text;
    const isRtl = activeCue.rtl !== undefined ? Boolean(activeCue.rtl) : p.rtl;
    dom.textEl.classList.toggle("rtl", isRtl);
    dom.overlay.style.display = "flex";
  } else {
    dom.overlay.style.display = "none";
  }
}

function handleSubtitleSeek(target) {
  const p = SUB_STATE.players[target];
  const dom = getSubDom(target);
  if (!p || !dom.video) return;
  if (p.mode !== "embedded" && p.mode !== "ai") return;
  if (p.streamInfo && p.streamInfo.type === "live") return;

  const t = dom.video.currentTime || 0;
  const maxCached = p.cues.length > 0 ? p.cues[p.cues.length - 1].end : p.streamStartSec;

  // If user seeked outside our already-buffered range, restart stream at new timestamp
  if (t < p.streamStartSec - 1 || t > maxCached + 8) {
    if (p.mode === "embedded") {
      startEmbeddedSubtitleStream(target, t);
    } else if (p.mode === "ai") {
      startAiSubtitleStream(target, t);
    }
  } else {
    syncSubtitleOverlay(target);
  }
}

function setSubtitleSize(size) {
  SUB_STATE.fontSize = size;
  localStorage.setItem("vip_sub_size", size);
  applySubtitleSize(size);
}

function applySubtitleSize(size) {
  ["sm", "md", "lg"].forEach(s => {
    const btn = document.getElementById(`sub-size-${s}`);
    if (btn) btn.classList.toggle("active", s === size);
  });
  ["live-subtitle-text", "cinema-subtitle-text"].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.classList.remove("size-sm", "size-md", "size-lg");
      el.classList.add(`size-${size}`);
    }
  });
}

function triggerLocalSubtitleUpload() {
  const input = document.getElementById("input-local-subtitle");
  if (input) {
    input.value = "";
    input.click();
  }
}

function handleLocalSubtitleFile(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = () => {
    const text = String(reader.result || "");
    const cues = parseSrtOrVtt(text);
    const target = SUB_STATE.modalTarget;
    const p = SUB_STATE.players[target];
    if (!p) return;

    const savedTracks = p.embeddedTracks;
    const savedInfo = p.streamInfo;
    stopSubtitlesFor(target);
    p.embeddedTracks = savedTracks;
    p.streamInfo = savedInfo;

    p.mode = "local";
    p.label = file.name.slice(0, 18);
    p.cues = cues;
    // Detect Arabic characters for RTL
    const sample = cues.slice(0, 10).map(c => c.text).join(" ");
    p.rtl = /[\u0600-\u06FF]/.test(sample);

    closeSubtitleModal();
    updateSubtitleButtonLabel(target);
    showSubtitleStatus(target, `Loaded ${cues.length} cues from ${file.name}`, 3500);
    syncSubtitleOverlay(target);
  };
  reader.readAsText(file, "utf-8");
}

function parseSrtOrVtt(raw) {
  const clean = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const blocks = clean.split(/\n{2,}/);
  const cues = [];
  const timeRe = /(\d{1,2}:)?(\d{2}):(\d{2})[,\.](\d{3})\s*-->\s*(\d{1,2}:)?(\d{2}):(\d{2})[,\.](\d{3})/;

  const toSec = (h, m, s, ms) => (h ? parseInt(h, 10) * 3600 : 0) + parseInt(m, 10) * 60 + parseInt(s, 10) + parseInt(ms, 10) / 1000;

  for (const blk of blocks) {
    const lines = blk.split("\n").map(l => l.trim()).filter(Boolean);
    if (lines.length < 2) continue;
    let tIdx = -1;
    let m = null;
    for (let i = 0; i < Math.min(2, lines.length); i++) {
      const match = timeRe.exec(lines[i]);
      if (match) {
        tIdx = i;
        m = match;
        break;
      }
    }
    if (!m) continue;
    const start = toSec(m[1], m[2], m[3], m[4]);
    const end = toSec(m[5], m[6], m[7], m[8]);
    const text = lines.slice(tIdx + 1).join("\n").replace(/<[^>]+>/g, "").replace(/\{\\[^}]*\}/g, "").trim();
    if (text) {
      cues.push({ start, end, text });
    }
  }
  return cues;
}

// ==================== ACCOUNT STATUS MODAL ====================
function showAccountModal() {
  const u = STATE.session?.user_info;

  document.getElementById("acc-username").textContent = u ? (STATE.session.username || "--") : "Not signed into playlist";
  document.getElementById("acc-server-name").textContent = u ? (STATE.session.server_name || "Active Node") : "--";
  document.getElementById("acc-status").textContent = u ? (u.status || "Active").toUpperCase() : "No Playlist";

  let expiryStr = u ? "Unlimited" : "--";
  if (u && u.exp_date && u.exp_date !== "null") {
    expiryStr = new Date(parseInt(u.exp_date) * 1000).toLocaleString();
  }
  document.getElementById("acc-expiry").textContent = expiryStr;
  document.getElementById("acc-max-cons").textContent = u ? (u.max_connections || "1") : "--";
  document.getElementById("acc-active-cons").textContent = u ? (u.active_cons || "0") : "--";

  // Always show MAC, Device Key, License Key & Max Seats
  const lic = LICENSE_INFO || {};
  const macEl = document.getElementById("acc-mac-address");
  const dkeyEl = document.getElementById("acc-device-key");
  if (macEl) macEl.textContent = lic.mac_address || "--:--:--:--:--:--";
  if (dkeyEl) dkeyEl.textContent = lic.device_key || "------";

  const hasKey = Boolean(lic.license_key);
  const deactBtn = document.getElementById("btn-deactivate-device");
  if (deactBtn) deactBtn.style.display = hasKey ? "inline-flex" : "none";
  const upgradeBtn = document.getElementById("btn-upgrade-trial");
  if (upgradeBtn) upgradeBtn.style.display = (hasKey && lic.is_trial) ? "inline-flex" : "none";

  const trialSuffix = lic.is_trial
    ? ` — 7-Day Free Trial (${lic.days_remaining != null ? lic.days_remaining + "d left" : "Active"})`
    : (lic.customer_name ? ` (${lic.customer_name})` : "");
  document.getElementById("acc-lic-key").textContent = hasKey ? (lic.license_key + trialSuffix) : "Not Activated";
  document.getElementById("acc-lic-seats").textContent = hasKey
    ? `${lic.used_seats || 1} / ${lic.max_seats || 1} Devices`
    : "0 / 1 Devices";
  document.getElementById("acc-lic-device").textContent = `${lic.device_name || "PC"} (${lic.device_id || "--"})`;

  if (lic.mac_address && lic.device_key) {
    const siteBase = (window.APP_CONFIG?.website_url || STATE?.config?.website_url || "https://kokoplayer.me").replace(/\/+$/, "");
    renderQrToElement(
      "acc-qr-img",
      `${siteBase}/playlists.html?mac=${encodeURIComponent(lic.mac_address)}&dkey=${encodeURIComponent(lic.device_key)}`
    );
  }

  document.getElementById("modal-account").style.display = "flex";
}

async function refreshAccountModalLicense() {
  const btn = document.getElementById("btn-refresh-account-lic");
  if (btn) { btn.disabled = true; btn.textContent = "Refreshing..."; }
  try {
    const res = await fetch("/api/license/status?refresh=1");
    const st = await res.json();
    LICENSE_INFO = st;
    populateLicenseDeviceBanner(st);
    showAccountModal();
  } catch (e) {}
  if (btn) { btn.disabled = false; btn.textContent = "↻ Refresh Seats"; }
}

function closeAccountModal() {
  document.getElementById("modal-account").style.display = "none";
}
