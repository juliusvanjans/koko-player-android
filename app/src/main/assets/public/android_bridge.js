/**
 * Koko Player — Android / Fire TV Native Bridge
 * Runs only inside Koko_Player.apk (when window.KokoNative is injected by MainActivity.java).
 * Routes /api/* calls to Render License Server & Xtream/M3U servers without needing Python server.py.
 */
(function () {
  if (!window.KokoNative) return;

  const nativeFetch = window.fetch.bind(window);
  let DEVICE_INFO = {};
  try {
    DEVICE_INFO = JSON.parse(window.KokoNative.getDeviceInfo() || "{}");
  } catch (e) {}

  const LICENSE_SERVER = (DEVICE_INFO.license_server_url || "https://koko-license-server.onrender.com").replace(/\/+$/, "");
  const WEBSITE_URL = DEVICE_INFO.website_url || "https://kokoplayer.me";
  let M3U_CHANNELS = [];
  let M3U_CATS = [];

  function loadSaved() {
    try { return JSON.parse(window.KokoNative.loadState() || "{}"); } catch (e) { return {}; }
  }
  function saveSaved(obj) {
    try { window.KokoNative.saveState(JSON.stringify(obj || {})); } catch (e) {}
  }

  function jsonResp(status, data) {
    return new Response(JSON.stringify(data), {
      status: status,
      headers: { "Content-Type": "application/json" }
    });
  }

  function nativeHttp(url, method = "GET", bodyObj = null) {
    const raw = window.KokoNative.httpRequest(
      url,
      method,
      bodyObj ? JSON.stringify(bodyObj) : ""
    );
    const parsed = JSON.parse(raw || "{}");
    let json = null;
    try { json = JSON.parse(parsed.body || "null"); } catch (e) {}
    return { status: parsed.status || 0, body: parsed.body || "", json };
  }

  function parseM3uText(text) {
    const channels = [];
    const lines = String(text || "").split(/\r?\n/);
    let cur = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      if (line.startsWith("#EXTINF:")) {
        const nameMatch = line.match(/,(.+)$/);
        const logoMatch = line.match(/tvg-logo="([^"]*)"/i);
        const grpMatch = line.match(/group-title="([^"]*)"/i);
        cur = {
          name: nameMatch ? nameMatch[1].trim() : "Channel",
          stream_icon: logoMatch ? logoMatch[1] : "",
          category_name: grpMatch ? grpMatch[1] : "General"
        };
      } else if (!line.startsWith("#")) {
        channels.push({
          stream_id: channels.length + 1,
          name: (cur && cur.name) || `Channel ${channels.length + 1}`,
          stream_icon: (cur && cur.stream_icon) || "",
          category_name: (cur && cur.category_name) || "General",
          url: line
        });
        cur = null;
      }
    }
    return channels;
  }

  window.fetch = async function (input, init = {}) {
    const urlStr = typeof input === "string" ? input : (input && input.url ? input.url : "");
    if (!urlStr.startsWith("/api/")) {
      return nativeFetch(input, init);
    }

    const u = new URL(urlStr, "http://localhost");
    const path = u.pathname;
    const method = (init.method || "GET").toUpperCase();
    let reqBody = {};
    if (init.body && typeof init.body === "string") {
      try { reqBody = JSON.parse(init.body); } catch (e) {}
    }

    if (path === "/api/config") {
      return jsonResp(200, {
        app_title: "Koko Player",
        app_tagline: "Modern Media Player for Your Playlists",
        website_url: WEBSITE_URL,
        license_required: true,
        license_server_url: LICENSE_SERVER,
        allow_manual_server_entry: true
      });
    }

    if (path === "/api/subtitles/capabilities") {
      return jsonResp(200, { whisper_ready: false, ffmpeg_ready: false, embedded_tracks: true });
    }

    if (path === "/api/subtitles/tracks") {
      return jsonResp(200, { tracks: [] });
    }

    if (path === "/api/license/status") {
      const saved = loadSaved();
      const savedKey = (saved.license_key || "").trim().toUpperCase();

      if (!savedKey) {
        const res = nativeHttp(`${LICENSE_SERVER}/api/v1/device/check`, "POST", {
          device_id: DEVICE_INFO.device_id,
          mac_address: DEVICE_INFO.mac_address,
          device_key: DEVICE_INFO.device_key,
          device_name: DEVICE_INFO.device_name,
          os_info: DEVICE_INFO.os_info,
          app_version: DEVICE_INFO.app_version || "1.0.3"
        });
        const d = res.json || {};
        if (d.valid && d.license_key) {
          saveSaved({
            license_key: d.license_key,
            customer_name: d.customer_name || "",
            is_trial: Boolean(d.is_trial),
            max_seats: d.max_seats || 1,
            used_seats: d.used_seats || 1
          });
          return jsonResp(200, {
            required: true,
            valid: true,
            is_trial: Boolean(d.is_trial),
            days_remaining: d.days_remaining,
            license_key: d.license_key,
            customer_name: d.customer_name || "",
            max_seats: d.max_seats || 1,
            used_seats: d.used_seats || 1,
            license_server_url: LICENSE_SERVER,
            ...DEVICE_INFO
          });
        }
        return jsonResp(200, {
          required: true,
          valid: false,
          code: d.code || "NO_LICENSE",
          reason: d.reason || "Share your MAC Address & Device Key with admin, enter a License Key, or start a 7-Day Free Trial.",
          license_server_url: LICENSE_SERVER,
          ...DEVICE_INFO
        });
      }

      const res = nativeHttp(`${LICENSE_SERVER}/api/v1/heartbeat`, "POST", {
        license_key: savedKey,
        device_id: DEVICE_INFO.device_id,
        mac_address: DEVICE_INFO.mac_address,
        device_key: DEVICE_INFO.device_key,
        device_name: DEVICE_INFO.device_name,
        os_info: DEVICE_INFO.os_info,
        app_version: DEVICE_INFO.app_version || "1.0.3"
      });
      const d = res.json || {};
      if (res.status === 0) {
        return jsonResp(200, {
          required: true,
          valid: true,
          license_key: savedKey,
          is_trial: Boolean(saved.is_trial),
          max_seats: saved.max_seats || 1,
          used_seats: saved.used_seats || 1,
          license_server_url: LICENSE_SERVER,
          ...DEVICE_INFO
        });
      }
      if (!d.valid && (d.code === "DEVICE_UNLINKED" || d.code === "INVALID_KEY")) {
        saveSaved({});
      }
      return jsonResp(200, {
        required: true,
        valid: Boolean(d.valid),
        is_trial: Boolean(d.is_trial),
        days_remaining: d.days_remaining,
        license_key: d.license_key || savedKey,
        customer_name: d.customer_name || saved.customer_name || "",
        max_seats: d.max_seats || saved.max_seats || 1,
        used_seats: d.used_seats || saved.used_seats || 1,
        code: d.code || "",
        reason: d.reason || "",
        license_server_url: LICENSE_SERVER,
        ...DEVICE_INFO
      });
    }

    if (path === "/api/license/trial") {
      const res = nativeHttp(`${LICENSE_SERVER}/api/v1/trial/start`, "POST", {
        device_id: DEVICE_INFO.device_id,
        mac_address: DEVICE_INFO.mac_address,
        device_key: DEVICE_INFO.device_key,
        device_name: DEVICE_INFO.device_name,
        os_info: DEVICE_INFO.os_info,
        app_version: DEVICE_INFO.app_version || "1.0.3",
        customer_name: reqBody.customer_name || ""
      });
      const d = res.json || {};
      if (d.valid && d.license_key) {
        saveSaved({ license_key: d.license_key, is_trial: true, max_seats: d.max_seats || 1, used_seats: d.used_seats || 1 });
      }
      return jsonResp(d.valid ? 200 : 403, { ...d, required: true, ...DEVICE_INFO });
    }

    if (path === "/api/license/activate") {
      const res = nativeHttp(`${LICENSE_SERVER}/api/v1/activate`, "POST", {
        license_key: (reqBody.license_key || "").trim().toUpperCase(),
        device_id: DEVICE_INFO.device_id,
        mac_address: DEVICE_INFO.mac_address,
        device_key: DEVICE_INFO.device_key,
        device_name: DEVICE_INFO.device_name,
        os_info: DEVICE_INFO.os_info,
        app_version: DEVICE_INFO.app_version || "1.0.3"
      });
      const d = res.json || {};
      if (d.valid && d.license_key) {
        saveSaved({ license_key: d.license_key, is_trial: false, max_seats: d.max_seats || 1, used_seats: d.used_seats || 1 });
      }
      return jsonResp(d.valid ? 200 : 403, { ...d, required: true, ...DEVICE_INFO });
    }

    if (path === "/api/license/deactivate") {
      const saved = loadSaved();
      if (saved.license_key) {
        nativeHttp(`${LICENSE_SERVER}/api/v1/deactivate`, "POST", {
          license_key: saved.license_key,
          device_id: DEVICE_INFO.device_id
        });
      }
      saveSaved({});
      return jsonResp(200, { required: true, valid: false, code: "DEACTIVATED", ...DEVICE_INFO });
    }

    if (path === "/api/license/playlists") {
      const res = nativeHttp(`${LICENSE_SERVER}/api/v1/portal/playlists/list`, "POST", {
        mac_address: DEVICE_INFO.mac_address,
        device_key: DEVICE_INFO.device_key
      });
      return jsonResp(200, { playlists: (res.json && res.json.playlists) || [] });
    }

    if (path === "/api/login" && method === "POST") {
      const base = (reqBody.preferred_server || reqBody.server_url || "").trim().replace(/\/+$/, "");
      const user = (reqBody.username || "").trim();
      const pass = (reqBody.password || "").trim();
      if (!base || !user || !pass) {
        return jsonResp(400, { error: "Please enter Server URL, Username, and Password." });
      }
      const api = `${base}/player_api.php?username=${encodeURIComponent(user)}&password=${encodeURIComponent(pass)}`;
      const res = nativeHttp(api, "GET");
      if (!res.json || !res.json.user_info) {
        return jsonResp(401, { error: "Could not authenticate with that Xtream server." });
      }
      return jsonResp(200, {
        ok: true,
        server_id: base,
        server: base,
        server_url: base,
        server_name: base.replace(/^https?:\/\//, ""),
        username: user,
        password: pass,
        user_info: res.json.user_info,
        server_info: res.json.server_info || {}
      });
    }

    if ((path === "/api/login/m3u" || path === "/api/login/m3u_raw") && method === "POST") {
      const m3uUrl = (reqBody.m3u_url || "").trim();
      const rawText = reqBody.m3u_content || reqBody.content || "";
      let bodyText = rawText;
      if (m3uUrl) {
        const res = nativeHttp(m3uUrl, "GET");
        if (res.status < 200 || res.status >= 400 || !res.body) {
          return jsonResp(400, { error: "Could not load M3U playlist." });
        }
        bodyText = res.body;
      }
      if (!bodyText) return jsonResp(400, { error: "Please enter an M3U URL or file." });
      M3U_CHANNELS = parseM3uText(bodyText);
      const catNames = [...new Set(M3U_CHANNELS.map(c => c.category_name || "General"))];
      M3U_CATS = catNames.map((n, idx) => ({ category_id: String(idx + 1), category_name: n, parent_id: 0 }));
      const catMap = {};
      M3U_CATS.forEach(c => { catMap[c.category_name] = c.category_id; });
      M3U_CHANNELS.forEach(c => { c.category_id = catMap[c.category_name || "General"] || "1"; });
      return jsonResp(200, {
        ok: true,
        server_id: "m3u:local",
        server_name: reqBody.playlist_name || "M3U Playlist",
        server_url: m3uUrl || "Local M3U",
        user_info: { status: "Active", exp_date: null, active_cons: 1, max_connections: 1 },
        server_info: {}
      });
    }

    if (path === "/api/xtream") {
      const base = (u.searchParams.get("server_id") || "").trim().replace(/\/+$/, "");
      const user = u.searchParams.get("username") || "";
      const pass = u.searchParams.get("password") || "";
      const action = u.searchParams.get("action") || "";
      if (base === "m3u:local") {
        if (action === "get_live_categories") return jsonResp(200, M3U_CATS);
        if (action === "get_live_streams") {
          const cid = u.searchParams.get("category_id") || "";
          const list = cid && cid !== "all" ? M3U_CHANNELS.filter(c => c.category_id === cid) : M3U_CHANNELS;
          return jsonResp(200, list);
        }
        return jsonResp(200, []);
      }
      if (!base || !action) return jsonResp(400, { error: "Missing server_id or action" });

      let api = `${base}/player_api.php?username=${encodeURIComponent(user)}&password=${encodeURIComponent(pass)}&action=${encodeURIComponent(action)}`;
      ["category_id", "series_id", "vod_id", "stream_id", "limit"].forEach(k => {
        const v = u.searchParams.get(k);
        if (v && v !== "all") api += `&${k}=${encodeURIComponent(v)}`;
      });
      const res = nativeHttp(api, "GET");
      return jsonResp(200, res.json !== null ? res.json : []);
    }

    if (path === "/api/search") {
      const scope = (u.searchParams.get("scope") || "all").toLowerCase();
      const q = (u.searchParams.get("q") || "").trim().toLowerCase();
      const limit = Math.max(1, Math.min(1000, parseInt(u.searchParams.get("limit") || "300", 10) || 300));
      const base = (u.searchParams.get("server_id") || "").trim().replace(/\/+$/, "");
      const user = u.searchParams.get("username") || "";
      const pass = u.searchParams.get("password") || "";

      if (base === "m3u:local") {
        let items = M3U_CHANNELS;
        if (q) items = items.filter(x => (x.name || "").toLowerCase().includes(q));
        return jsonResp(200, { items: items.slice(0, limit) });
      }

      if (!base) return jsonResp(200, { items: [] });

      window.__kokoSearchCache = window.__kokoSearchCache || {};
      const fetchAction = (action) => {
        const cacheKey = `${base}|${user}|${action}`;
        if (Array.isArray(window.__kokoSearchCache[cacheKey])) {
          return window.__kokoSearchCache[cacheKey];
        }
        const api = `${base}/player_api.php?username=${encodeURIComponent(user)}&password=${encodeURIComponent(pass)}&action=${action}`;
        const res = nativeHttp(api, "GET");
        const arr = Array.isArray(res.json) ? res.json : [];
        window.__kokoSearchCache[cacheKey] = arr;
        return arr;
      };

      const filterList = (arr, kind) => {
        const out = [];
        for (let i = 0; i < arr.length; i++) {
          const item = arr[i];
          const nm = (item.name || item.title || "").toLowerCase();
          if (!q || nm.includes(q)) {
            out.push(Object.assign({}, item, { _kind: kind }));
            if (out.length >= limit) break;
          }
        }
        return out;
      };

      if (scope === "live") return jsonResp(200, { items: filterList(fetchAction("get_live_streams"), "live") });
      if (scope === "vod") return jsonResp(200, { items: filterList(fetchAction("get_vod_streams"), "vod") });
      if (scope === "series") return jsonResp(200, { items: filterList(fetchAction("get_series"), "series") });

      const combined = []
        .concat(filterList(fetchAction("get_live_streams"), "live"))
        .concat(filterList(fetchAction("get_vod_streams"), "vod"))
        .concat(filterList(fetchAction("get_series"), "series"));
      return jsonResp(200, { items: combined.slice(0, limit) });
    }

    if (path === "/api/open_external" && method === "POST") {
      return jsonResp(400, { ok: false, error: "External VLC launch is only available on Windows Desktop." });
    }

    return jsonResp(200, { ok: true });
  };

  window.KokoResolveStreamUrl = function (rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return rawUrl;
    if (!rawUrl.startsWith("/api/stream")) return rawUrl;
    try {
      const u = new URL(rawUrl, "http://local.koko");
      const type = u.searchParams.get("type") || "live";
      const base = (u.searchParams.get("server_id") || "").trim().replace(/\/+$/, "");
      const user = u.searchParams.get("username") || "";
      const pass = u.searchParams.get("password") || "";
      const sid = u.searchParams.get("stream_id") || "";
      const ext = u.searchParams.get("ext") || (type === "live" ? "m3u8" : "mp4");

      if (base === "m3u:local") {
        const found = M3U_CHANNELS.find(x => String(x.stream_id) === String(sid));
        return found && found.url ? found.url : rawUrl;
      }
      if (!base || !sid) return rawUrl;
      if (type === "live") return `${base}/live/${encodeURIComponent(user)}/${encodeURIComponent(pass)}/${encodeURIComponent(sid)}.${ext}`;
      if (type === "movie") return `${base}/movie/${encodeURIComponent(user)}/${encodeURIComponent(pass)}/${encodeURIComponent(sid)}.${ext}`;
      if (type === "series") return `${base}/series/${encodeURIComponent(user)}/${encodeURIComponent(pass)}/${encodeURIComponent(sid)}.${ext}`;
      if (type === "catchup") {
        const start = u.searchParams.get("start_epg") || u.searchParams.get("start") || "";
        const dur = u.searchParams.get("duration") || "60";
        return `${base}/timeshift/${encodeURIComponent(user)}/${encodeURIComponent(pass)}/${encodeURIComponent(dur)}/${encodeURIComponent(start)}/${encodeURIComponent(sid)}.${ext}`;
      }
    } catch (_) {}
    return rawUrl;
  };
})();
