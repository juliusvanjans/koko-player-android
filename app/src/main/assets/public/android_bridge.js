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
  let SESSION_XTREAM = null; // { baseUrl, username, password }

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

    if (path === "/api/license/status") {
      const saved = loadSaved();
      const res = nativeHttp(`${LICENSE_SERVER}/api/v1/validate`, "POST", {
        license_key: saved.license_key || "",
        device_id: DEVICE_INFO.device_id,
        mac_address: DEVICE_INFO.mac_address,
        device_key: DEVICE_INFO.device_key,
        device_name: DEVICE_INFO.device_name,
        os_info: DEVICE_INFO.os_info,
        app_version: DEVICE_INFO.app_version || "1.0.0"
      });
      const d = res.json || {};
      if (d.valid && d.license_key) {
        saveSaved({ ...saved, license_key: d.license_key, customer_name: d.customer_name || "" });
      }
      return jsonResp(200, {
        required: true,
        valid: Boolean(d.valid),
        is_trial: Boolean(d.is_trial),
        days_remaining: d.days_remaining,
        license_key: d.license_key || saved.license_key || "",
        customer_name: d.customer_name || saved.customer_name || "",
        max_seats: d.max_seats || 1,
        used_seats: d.used_seats || 0,
        code: d.code || "",
        reason: d.reason || "",
        license_server_url: LICENSE_SERVER,
        ...DEVICE_INFO
      });
    }

    if (path === "/api/license/trial") {
      const res = nativeHttp(`${LICENSE_SERVER}/api/v1/trial`, "POST", {
        device_id: DEVICE_INFO.device_id,
        mac_address: DEVICE_INFO.mac_address,
        device_key: DEVICE_INFO.device_key,
        device_name: DEVICE_INFO.device_name,
        os_info: DEVICE_INFO.os_info,
        app_version: DEVICE_INFO.app_version || "1.0.0",
        customer_name: reqBody.customer_name || ""
      });
      const d = res.json || {};
      if (d.valid && d.license_key) saveSaved({ license_key: d.license_key, is_trial: true });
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
        app_version: DEVICE_INFO.app_version || "1.0.0"
      });
      const d = res.json || {};
      if (d.valid && d.license_key) saveSaved({ license_key: d.license_key, is_trial: false });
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
      SESSION_XTREAM = { base, user, pass };
      return jsonResp(200, {
        ok: true,
        server: base,
        server_name: base.replace(/^https?:\/\//, ""),
        username: user,
        password: pass,
        user_info: res.json.user_info,
        server_info: res.json.server_info || {}
      });
    }

    if (path === "/api/categories" && SESSION_XTREAM) {
      const kind = u.searchParams.get("type") || "live";
      const actMap = { live: "get_live_categories", movie: "get_vod_categories", series: "get_series_categories" };
      const api = `${SESSION_XTREAM.base}/player_api.php?username=${encodeURIComponent(SESSION_XTREAM.user)}&password=${encodeURIComponent(SESSION_XTREAM.pass)}&action=${actMap[kind] || "get_live_categories"}`;
      const res = nativeHttp(api, "GET");
      return jsonResp(200, Array.isArray(res.json) ? res.json : []);
    }

    if (path === "/api/items" && SESSION_XTREAM) {
      const kind = u.searchParams.get("type") || "live";
      const cat = u.searchParams.get("category_id") || "";
      const actMap = { live: "get_live_streams", movie: "get_vod_streams", series: "get_series" };
      let api = `${SESSION_XTREAM.base}/player_api.php?username=${encodeURIComponent(SESSION_XTREAM.user)}&password=${encodeURIComponent(SESSION_XTREAM.pass)}&action=${actMap[kind] || "get_live_streams"}`;
      if (cat && cat !== "all") api += `&category_id=${encodeURIComponent(cat)}`;
      const res = nativeHttp(api, "GET");
      return jsonResp(200, Array.isArray(res.json) ? res.json : []);
    }

    if (path === "/api/series_info" && SESSION_XTREAM) {
      const sid = u.searchParams.get("series_id") || "";
      const api = `${SESSION_XTREAM.base}/player_api.php?username=${encodeURIComponent(SESSION_XTREAM.user)}&password=${encodeURIComponent(SESSION_XTREAM.pass)}&action=get_series_info&series_id=${encodeURIComponent(sid)}`;
      const res = nativeHttp(api, "GET");
      return jsonResp(200, res.json || {});
    }

    return jsonResp(200, { ok: true });
  };
})();
