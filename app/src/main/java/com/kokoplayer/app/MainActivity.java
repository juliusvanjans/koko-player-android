package com.kokoplayer.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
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

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

public class MainActivity extends Activity {

    private WebView webView;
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
        ws.setAllowFileAccess(true);
        ws.setAllowContentAccess(true);
        ws.setAllowFileAccessFromFileURLs(true);
        ws.setAllowUniversalAccessFromFileURLs(true);
        ws.setMediaPlaybackRequiresUserGesture(false);
        ws.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        ws.setUseWideViewPort(true);
        ws.setLoadWithOverviewMode(true);

        webView.setWebChromeClient(new WebChromeClient());
        webView.setWebViewClient(new WebViewClient());
        webView.addJavascriptInterface(new KokoBridge(this), "KokoNative");

        setContentView(webView);
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        webView.requestFocus();
        webView.loadUrl("file:///android_asset/public/index.html");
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

        @JavascriptInterface
        public String getDeviceInfo() {
            try {
                String aid = Settings.Secure.getString(ctx.getContentResolver(), Settings.Secure.ANDROID_ID);
                if (aid == null || aid.isEmpty()) aid = Build.MODEL + "-" + Build.BOARD;
                String raw = "KOKO-ANDROID|" + aid + "|" + Build.BRAND + "|" + Build.MODEL;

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
}
