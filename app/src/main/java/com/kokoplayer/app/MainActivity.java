package com.kokoplayer.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.media.MediaDrm;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {

    private WebView webView;
    private LocalProxyServer proxyServer;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private FrameLayout rootContainer;
    private static final String LICENSE_SERVER = "https://koko-license-server.onrender.com";
    private static final String WEBSITE_URL = "https://kokoplayer.me";
    private static final String PREFS_NAME = "koko_player_prefs";

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
        );

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#081410"));
        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDefaultTextEncodingName("UTF-8");
        ws.setDomStorageEnabled(true);
        ws.setCacheMode(WebSettings.LOAD_NO_CACHE);
        ws.setAllowFileAccess(true);
        ws.setAllowContentAccess(true);
        ws.setAllowFileAccessFromFileURLs(true);
        ws.setAllowUniversalAccessFromFileURLs(true);
        ws.setMediaPlaybackRequiresUserGesture(false);
        ws.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        ws.setUseWideViewPort(true);
        ws.setLoadWithOverviewMode(true);

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customView != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                customView = view;
                customViewCallback = callback;
                webView.setVisibility(View.GONE);
                rootContainer.addView(view, new FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.MATCH_PARENT));
            }

            @Override
            public void onHideCustomView() {
                if (customView == null) return;
                rootContainer.removeView(customView);
                customView = null;
                if (customViewCallback != null) {
                    customViewCallback.onCustomViewHidden();
                    customViewCallback = null;
                }
                webView.setVisibility(View.VISIBLE);
            }
        });
        webView.setWebViewClient(new WebViewClient());
        webView.addJavascriptInterface(new KokoBridge(this), "KokoNative");

        rootContainer = new FrameLayout(this);
        rootContainer.setBackgroundColor(Color.parseColor("#081410"));
        rootContainer.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(rootContainer);
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        webView.requestFocus();

        webView.clearCache(true);
        proxyServer = new LocalProxyServer(this);
        int port = proxyServer.start();
        if (port > 0) {
            webView.loadUrl("http://127.0.0.1:" + port + "/index.html");
        } else {
            webView.loadUrl("file:///android_asset/public/index.html");
        }
    }

    @Override
    protected void onDestroy() {
        if (proxyServer != null) {
            proxyServer.stop();
        }
        super.onDestroy();
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event.getAction() == KeyEvent.ACTION_DOWN && webView != null) {
            String jsKey = null;
            switch (event.getKeyCode()) {
                case KeyEvent.KEYCODE_DPAD_UP:
                    jsKey = "ArrowUp";
                    break;
                case KeyEvent.KEYCODE_DPAD_DOWN:
                    jsKey = "ArrowDown";
                    break;
                case KeyEvent.KEYCODE_DPAD_LEFT:
                    jsKey = "ArrowLeft";
                    break;
                case KeyEvent.KEYCODE_DPAD_RIGHT:
                    jsKey = "ArrowRight";
                    break;
                case KeyEvent.KEYCODE_DPAD_CENTER:
                case KeyEvent.KEYCODE_ENTER:
                case KeyEvent.KEYCODE_NUMPAD_ENTER:
                    jsKey = "Enter";
                    break;
            }
            if (jsKey != null) {
                final String keyName = jsKey;
                webView.evaluateJavascript("window.TVRemote && window.TVRemote.handleKey('" + keyName + "')", null);
                return true;
            }
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK && customView != null) {
            if (customViewCallback != null) customViewCallback.onCustomViewHidden();
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_BACK && webView != null) {
            webView.evaluateJavascript("window.TVRemote && window.TVRemote.handleKey('Escape')", null);
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    public static class KokoBridge {
        private final Context ctx;

        KokoBridge(Context ctx) {
            this.ctx = ctx;
        }

        private String getStableHardwareId() {
            MediaDrm drm = null;
            try {
                UUID widevineUuid = new UUID(-0x121074568629b532L, -0x5c37d8232ae2de13L);
                drm = new MediaDrm(widevineUuid);
                byte[] idBytes = drm.getPropertyByteArray(MediaDrm.PROPERTY_DEVICE_UNIQUE_ID);
                if (idBytes != null && idBytes.length > 0) {
                    StringBuilder hex = new StringBuilder();
                    for (byte b : idBytes) {
                        hex.append(String.format("%02X", b));
                    }
                    return "WDV|" + hex;
                }
            } catch (Exception ignored) {
            } finally {
                if (drm != null) {
                    try { drm.release(); } catch (Exception ignored) {}
                }
            }
            return Build.MANUFACTURER + "|" + Build.BRAND + "|" + Build.MODEL + "|" + Build.BOARD + "|" + Build.HARDWARE + "|" + Build.DEVICE;
        }

        @JavascriptInterface
        public String getDeviceInfo() {
            try {
                String hw = getStableHardwareId();
                String raw = "KOKO-ANDROID|" + hw + "|" + Build.BRAND + "|" + Build.MODEL;

                MessageDigest md = MessageDigest.getInstance("SHA-256");
                byte[] digest = md.digest(raw.getBytes(StandardCharsets.UTF_8));

                StringBuilder did = new StringBuilder();
                for (int i = 0; i < 6; i++) {
                    did.append(String.format("%02X", digest[i]));
                }

                byte[] macBytes = new byte[6];
                System.arraycopy(digest, 6, macBytes, 0, 6);
                macBytes[0] = (byte) ((macBytes[0] & 0xFE) | 0x02);
                StringBuilder mac = new StringBuilder();
                for (int i = 0; i < 6; i++) {
                    if (i > 0) mac.append(":");
                    mac.append(String.format("%02X", macBytes[i]));
                }

                byte[] dkeyDigest = md.digest((raw + "|VIP_DKEY").getBytes(StandardCharsets.UTF_8));
                long keyVal = ((dkeyDigest[0] & 0xFFL) << 24)
                        | ((dkeyDigest[1] & 0xFFL) << 16)
                        | ((dkeyDigest[2] & 0xFFL) << 8)
                        | (dkeyDigest[3] & 0xFFL);
                String dkey = String.valueOf((keyVal % 900000L) + 100000L);

                JSONObject obj = new JSONObject();
                obj.put("device_id", did.toString());
                obj.put("mac_address", mac.toString());
                obj.put("device_key", dkey);
                obj.put("device_name", Build.MANUFACTURER + " " + Build.MODEL);
                obj.put("os_info", "Android " + Build.VERSION.RELEASE);
                obj.put("app_version", "1.0.0");
                obj.put("license_server_url", LICENSE_SERVER);
                obj.put("website_url", WEBSITE_URL);
                return obj.toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        @JavascriptInterface
        public String loadState() {
            SharedPreferences sp = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            return sp.getString("license_state", "{}");
        }

        @JavascriptInterface
        public void saveState(String json) {
            SharedPreferences sp = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            sp.edit().putString("license_state", json == null ? "{}" : json).commit();
        }

        @JavascriptInterface
        public String httpRequest(String targetUrl, String method, String jsonBody) {
            HttpURLConnection conn = null;
            try {
                String currentUrl = targetUrl;
                String reqMethod = (method == null || method.isEmpty()) ? "GET" : method;
                for (int hops = 0; hops < 5; hops++) {
                    URL url = new URL(currentUrl);
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setRequestMethod(reqMethod);
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(45000);
                    conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36");
                    conn.setRequestProperty("Accept", "*/*");
                    if ("POST".equalsIgnoreCase(reqMethod) && jsonBody != null && !jsonBody.isEmpty()) {
                        conn.setDoOutput(true);
                        conn.setRequestProperty("Content-Type", "application/json");
                        try (OutputStream os = conn.getOutputStream()) {
                            os.write(jsonBody.getBytes(StandardCharsets.UTF_8));
                        }
                    }
                    int code = conn.getResponseCode();
                    if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                        String loc = conn.getHeaderField("Location");
                        conn.disconnect();
                        if (loc == null || loc.isEmpty()) break;
                        currentUrl = new URL(url, loc).toString();
                        continue;
                    }
                    InputStream is = (code >= 200 && code < 400) ? conn.getInputStream() : conn.getErrorStream();
                    StringBuilder sb = new StringBuilder();
                    if (is != null) {
                        try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                            String line;
                            while ((line = br.readLine()) != null) sb.append(line).append('\n');
                        }
                    }
                    JSONObject res = new JSONObject();
                    res.put("status", code);
                    res.put("body", sb.toString());
                    return res.toString();
                }
                return "{\"status\":0,\"body\":\"\"}";
            } catch (Exception e) {
                try {
                    JSONObject err = new JSONObject();
                    err.put("status", 0);
                    err.put("error", e.getMessage());
                    err.put("body", "");
                    return err.toString();
                } catch (Exception ignored) {
                    return "{\"status\":0,\"body\":\"\"}";
                }
            } finally {
                if (conn != null) conn.disconnect();
            }
        }
    }

    private static class LocalProxyServer {
        private final Context ctx;
        private ServerSocket serverSocket;
        private ExecutorService pool;
        private volatile boolean running = false;
        private int port = 0;

        LocalProxyServer(Context ctx) {
            this.ctx = ctx.getApplicationContext();
        }

        int start() {
            try {
                try {
                    serverSocket = new ServerSocket(18088, 50, InetAddress.getByName("127.0.0.1"));
                } catch (Exception busy) {
                    serverSocket = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
                }
                serverSocket.setReuseAddress(true);
                port = serverSocket.getLocalPort();
                running = true;
                pool = Executors.newCachedThreadPool();
                Thread acceptThread = new Thread(() -> {
                    while (running && serverSocket != null && !serverSocket.isClosed()) {
                        try {
                            final Socket client = serverSocket.accept();
                            pool.execute(() -> handleClient(client));
                        } catch (Exception ignored) {
                            if (!running) break;
                        }
                    }
                }, "KokoLocalProxy");
                acceptThread.setDaemon(true);
                acceptThread.start();
                return port;
            } catch (Exception e) {
                return 0;
            }
        }

        void stop() {
            running = false;
            try { if (serverSocket != null) serverSocket.close(); } catch (Exception ignored) {}
            try { if (pool != null) pool.shutdownNow(); } catch (Exception ignored) {}
        }

        private void handleClient(Socket client) {
            try (Socket s = client;
                 BufferedReader br = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.ISO_8859_1));
                 OutputStream out = s.getOutputStream()) {

                String requestLine = br.readLine();
                if (requestLine == null || requestLine.isEmpty()) return;

                String rangeHeader = null;
                String headerLine;
                while ((headerLine = br.readLine()) != null && !headerLine.isEmpty()) {
                    if (headerLine.regionMatches(true, 0, "Range:", 0, 6)) {
                        rangeHeader = headerLine.substring(6).trim();
                    }
                }

                String[] parts = requestLine.split(" ");
                if (parts.length < 2) return;
                String method = parts[0];
                String rawPath = parts[1];

                if ("OPTIONS".equalsIgnoreCase(method)) {
                    byte[] resp = ("HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: *\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1);
                    out.write(resp);
                    out.flush();
                    return;
                }

                String path = rawPath;
                String query = "";
                int qIdx = rawPath.indexOf('?');
                if (qIdx >= 0) {
                    path = rawPath.substring(0, qIdx);
                    query = rawPath.substring(qIdx + 1);
                }

                if ("/api/stream".equals(path) || "/api/stream_remux".equals(path)) {
                    Map<String, String> params = parseQuery(query);
                    String target = buildXtreamStreamUrl(params);
                    if (target == null) {
                        sendSimple(out, 400, "text/plain", "Invalid stream parameters".getBytes(StandardCharsets.UTF_8));
                        return;
                    }
                    proxyStream(out, target, rangeHeader);
                    return;
                }

                if ("/api/proxy".equals(path)) {
                    Map<String, String> params = parseQuery(query);
                    String target = params.get("url");
                    if (target == null || target.isEmpty()) {
                        sendSimple(out, 400, "text/plain", "Missing url".getBytes(StandardCharsets.UTF_8));
                        return;
                    }
                    proxyStream(out, target, rangeHeader);
                    return;
                }

                String assetRel = path.startsWith("/") ? path.substring(1) : path;
                if (assetRel.isEmpty()) assetRel = "index.html";
                if (assetRel.contains("..")) {
                    sendSimple(out, 403, "text/plain", "Forbidden".getBytes(StandardCharsets.UTF_8));
                    return;
                }

                try (InputStream is = ctx.getAssets().open("public/" + assetRel)) {
                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = is.read(buf)) != -1) baos.write(buf, 0, n);
                    sendSimple(out, 200, guessMime(assetRel), baos.toByteArray());
                } catch (Exception notFound) {
                    sendSimple(out, 404, "text/plain", "Not Found".getBytes(StandardCharsets.UTF_8));
                }
            } catch (Exception ignored) {
            }
        }

        private String buildXtreamStreamUrl(Map<String, String> p) {
            String base = p.get("server_id");
            if (base == null) return null;
            base = base.trim().replaceAll("/+$", "");
            String sid = p.get("stream_id");
            if (base.isEmpty() || sid == null || sid.isEmpty()) return null;
            String type = p.containsKey("type") ? p.get("type") : "live";
            String user = p.containsKey("username") ? p.get("username") : "";
            String pass = p.containsKey("password") ? p.get("password") : "";
            String ext = p.containsKey("ext") && !p.get("ext").isEmpty() ? p.get("ext") : ("live".equals(type) ? "m3u8" : "mp4");
            try {
                String uEnc = URLEncoder.encode(user, "UTF-8");
                String pEnc = URLEncoder.encode(pass, "UTF-8");
                String sEnc = URLEncoder.encode(sid, "UTF-8");
                if ("movie".equals(type)) return base + "/movie/" + uEnc + "/" + pEnc + "/" + sEnc + "." + ext;
                if ("series".equals(type)) return base + "/series/" + uEnc + "/" + pEnc + "/" + sEnc + "." + ext;
                if ("catchup".equals(type)) {
                    String start = p.containsKey("start_epg") ? p.get("start_epg") : (p.containsKey("start") ? p.get("start") : "");
                    String dur = p.containsKey("duration") ? p.get("duration") : "60";
                    return base + "/timeshift/" + uEnc + "/" + pEnc + "/" + URLEncoder.encode(dur, "UTF-8") + "/" + URLEncoder.encode(start, "UTF-8") + "/" + sEnc + "." + ext;
                }
                return base + "/live/" + uEnc + "/" + pEnc + "/" + sEnc + "." + ext;
            } catch (Exception e) {
                return null;
            }
        }

        private void proxyStream(OutputStream out, String targetUrl, String rangeHeader) {
            HttpURLConnection conn = null;
            try {
                String currentUrl = targetUrl;
                int code = 0;
                for (int hops = 0; hops < 6; hops++) {
                    URL url = new URL(currentUrl);
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setRequestMethod("GET");
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(45000);
                    conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36");
                    conn.setRequestProperty("Accept", "*/*");
                    if (rangeHeader != null && !rangeHeader.isEmpty()) {
                        conn.setRequestProperty("Range", rangeHeader);
                    }
                    code = conn.getResponseCode();
                    if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                        String loc = conn.getHeaderField("Location");
                        conn.disconnect();
                        if (loc == null || loc.isEmpty()) break;
                        currentUrl = new URL(url, loc).toString();
                        continue;
                    }
                    break;
                }

                if (conn == null || code <= 0) {
                    sendSimple(out, 502, "text/plain", "Upstream unreachable".getBytes(StandardCharsets.UTF_8));
                    return;
                }

                String ctype = conn.getContentType();
                if (ctype == null || ctype.isEmpty()) ctype = "application/octet-stream";
                String lowerCtype = ctype.toLowerCase();
                boolean isM3u8 = lowerCtype.contains("mpegurl") || currentUrl.toLowerCase().contains(".m3u8");

                InputStream is = (code >= 200 && code < 400) ? conn.getInputStream() : conn.getErrorStream();
                if (is == null) {
                    sendSimple(out, code, "text/plain", new byte[0]);
                    return;
                }

                if (isM3u8 && code >= 200 && code < 400) {
                    ByteArrayOutputStream raw = new ByteArrayOutputStream();
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = is.read(buf)) != -1) raw.write(buf, 0, n);
                    String bodyText = new String(raw.toByteArray(), StandardCharsets.UTF_8);
                    String rewritten = rewriteM3u8(bodyText, currentUrl);
                    sendSimple(out, 200, "application/vnd.apple.mpegurl", rewritten.getBytes(StandardCharsets.UTF_8));
                    return;
                }

                StringBuilder hdr = new StringBuilder();
                hdr.append("HTTP/1.1 ").append(code).append(code == 206 ? " Partial Content" : " OK").append("\r\n");
                hdr.append("Content-Type: ").append(ctype).append("\r\n");
                hdr.append("Access-Control-Allow-Origin: *\r\n");
                hdr.append("Accept-Ranges: bytes\r\n");
                String clenHeader = conn.getHeaderField("Content-Length");
                if (clenHeader != null && !clenHeader.isEmpty()) hdr.append("Content-Length: ").append(clenHeader).append("\r\n");
                String crange = conn.getHeaderField("Content-Range");
                if (crange != null && !crange.isEmpty()) hdr.append("Content-Range: ").append(crange).append("\r\n");
                hdr.append("Connection: close\r\n\r\n");
                out.write(hdr.toString().getBytes(StandardCharsets.ISO_8859_1));

                byte[] buf = new byte[16384];
                int n;
                while ((n = is.read(buf)) != -1) {
                    out.write(buf, 0, n);
                }
                out.flush();
            } catch (Exception e) {
                try { sendSimple(out, 502, "text/plain", "Proxy error".getBytes(StandardCharsets.UTF_8)); } catch (Exception ignored) {}
            } finally {
                if (conn != null) conn.disconnect();
            }
        }

        private String rewriteM3u8(String text, String baseUrl) {
            StringBuilder out = new StringBuilder();
            try {
                URL base = new URL(baseUrl);
                String[] lines = text.split("\r?\n");
                for (String line : lines) {
                    String trimmed = line.trim();
                    if (!trimmed.isEmpty() && !trimmed.startsWith("#")) {
                        String resolved = new URL(base, trimmed).toString();
                        out.append("http://127.0.0.1:").append(port).append("/api/proxy?url=")
                           .append(URLEncoder.encode(resolved, "UTF-8")).append("\n");
                    } else {
                        out.append(line).append("\n");
                    }
                }
                return out.toString();
            } catch (Exception e) {
                return text;
            }
        }

        private void sendSimple(OutputStream out, int code, String ctype, byte[] body) throws Exception {
            String statusText = code == 200 ? "OK" : (code == 404 ? "Not Found" : "Error");
            String hdr = "HTTP/1.1 " + code + " " + statusText + "\r\n"
                    + "Content-Type: " + ctype + "\r\n"
                    + "Content-Length: " + body.length + "\r\n"
                    + "Access-Control-Allow-Origin: *\r\n"
                    + "Cache-Control: no-store, no-cache, must-revalidate\r\n"
                    + "Pragma: no-cache\r\n"
                    + "Expires: 0\r\n"
                    + "Connection: close\r\n\r\n";
            out.write(hdr.getBytes(StandardCharsets.ISO_8859_1));
            if (body.length > 0) out.write(body);
            out.flush();
        }

        private Map<String, String> parseQuery(String query) {
            Map<String, String> map = new HashMap<>();
            if (query == null || query.isEmpty()) return map;
            for (String pair : query.split("&")) {
                int eq = pair.indexOf('=');
                if (eq > 0) {
                    try {
                        String k = URLDecoder.decode(pair.substring(0, eq), "UTF-8");
                        String v = URLDecoder.decode(pair.substring(eq + 1), "UTF-8");
                        map.put(k, v);
                    } catch (Exception ignored) {}
                }
            }
            return map;
        }

        private String guessMime(String path) {
            String p = path.toLowerCase();
            if (p.endsWith(".html")) return "text/html; charset=utf-8";
            if (p.endsWith(".js")) return "application/javascript; charset=utf-8";
            if (p.endsWith(".css")) return "text/css; charset=utf-8";
            if (p.endsWith(".json")) return "application/json; charset=utf-8";
            if (p.endsWith(".png")) return "image/png";
            if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
            if (p.endsWith(".svg")) return "image/svg+xml";
            return "application/octet-stream";
        }
    }
}
