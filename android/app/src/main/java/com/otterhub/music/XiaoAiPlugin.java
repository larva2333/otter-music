package com.otterhub.music;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.PowerManager;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.WebView;
import androidx.core.content.FileProvider;

import java.io.File;
import java.io.FileOutputStream;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

import fi.iki.elonen.NanoHTTPD;

/**
 * 小爱音箱原生插件：
 * 1. 代理请求小米 MiNA 云端接口（https://api2.mina.mi.com）；
 * 2. 支持米家扫码 / App 授权登录（sid=mijia -> micoapi）、账号密码登录与 passToken 静默续期；
 * 3. 管理局域网音频代理服务（CastProxyServer），供小爱音箱拉取本机/受限音频流。
 */
@CapacitorPlugin(name = "XiaoAi")
public class XiaoAiPlugin extends Plugin {

    private static final String MINA_BASE = "https://api2.mina.mi.com";
    private static final String USER_PROFILE_BASE = "https://userprofile.mina.mi.com";
    private static final String ACCOUNT_BASE = "https://account.xiaomi.com";
    private static final String SDK_VERSION = "3.8.6";
    private static final String HEX_CHARS = "0123456789abcdef";
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final long CAST_WAKE_LOCK_TIMEOUT_MS = 60 * 60 * 1000L;
    private static final long CAST_WAKE_LOCK_RENEW_INTERVAL_MS = 15 * 60 * 1000L;
    private static final int DEFAULT_KEEP_ALIVE_INTERVAL_MS = 2000;
    private static final int MIN_KEEP_ALIVE_INTERVAL_MS = 500;
    private static final int MAX_KEEP_ALIVE_INTERVAL_MS = 10000;

    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final ScheduledExecutorService castKeepAliveScheduler = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "XiaoAiCastKeepAlive");
        t.setDaemon(true);
        return t;
    });
    private ScheduledFuture<?> castKeepAliveTask;
    private CastProxyServer castProxyServer;
    private PowerManager.WakeLock castWakeLock;
    private WifiManager.WifiLock castWifiLock;
    private volatile boolean castKeepAliveActive = false;
    private long lastWakeLockAcquireAtMs = 0L;
    /** 投放期间是否由原生层拦截手机音量键转去调音箱音量（由网页层同步） */
    private static volatile boolean volumeKeyCaptureEnabled = false;

    public static boolean isVolumeKeyCaptureEnabled() {
        return volumeKeyCaptureEnabled;
    }

    @PluginMethod
    public void setVolumeKeyCapture(PluginCall call) {
        JSObject data = call.getData();
        boolean enabled = data != null && data.optBoolean("enabled", false);
        volumeKeyCaptureEnabled = enabled;
        call.resolve();
    }

    @PluginMethod
    public void setCastKeepAlive(PluginCall call) {
        JSObject data = call.getData();
        boolean enabled = data != null && data.optBoolean("enabled", false);
        int rawInterval = data != null ? data.optInt("intervalMs", DEFAULT_KEEP_ALIVE_INTERVAL_MS) : DEFAULT_KEEP_ALIVE_INTERVAL_MS;
        int intervalMs = Math.max(MIN_KEEP_ALIVE_INTERVAL_MS, Math.min(MAX_KEEP_ALIVE_INTERVAL_MS, rawInterval));
        setCastKeepAliveInternal(enabled, intervalMs);
        call.resolve();
    }

    private static String buildSmarthomeUa(String deviceId) {
        return "Android-7.1.1-1.0.0-ONEPLUS A3010-136-" + deviceId
                + " APP/xiaomi.smarthome APPV/62830";
    }

    @PluginMethod
    public void requestMinaApi(PluginCall call) {
        String method = call.getString("method", "GET");
        String path = call.getString("path");
        String userId = call.getString("userId");
        String serviceToken = call.getString("serviceToken");
        String deviceId = call.getString("deviceId");
        JSObject query = call.getObject("query");
        JSObject body = call.getObject("body");

        if (path == null || path.isEmpty() || userId == null || userId.isEmpty()
                || serviceToken == null || serviceToken.isEmpty()) {
            call.reject("path, userId and serviceToken are required");
            return;
        }
        String effectiveDeviceId = (deviceId != null && !deviceId.isEmpty())
                ? deviceId
                : randomHex(32);

        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                String requestId = "app_android_" + randomHex(24);
                StringBuilder urlBuilder = new StringBuilder(MINA_BASE);
                if (!path.startsWith("/")) {
                    urlBuilder.append("/");
                }
                urlBuilder.append(path);

                boolean isGet = "GET".equalsIgnoreCase(method);
                if (isGet) {
                    StringBuilder qs = new StringBuilder();
                    if (query != null) {
                        Iterator<String> keys = query.keys();
                        while (keys.hasNext()) {
                            String k = keys.next();
                            String v = query.optString(k, "");
                            if (qs.length() > 0) qs.append("&");
                            qs.append(URLEncoder.encode(k, "UTF-8"))
                              .append("=")
                              .append(URLEncoder.encode(v, "UTF-8"));
                        }
                    }
                    if (qs.length() > 0) qs.append("&");
                    qs.append("requestId=").append(URLEncoder.encode(requestId, "UTF-8"));
                    urlBuilder.append(path.contains("?") ? "&" : "?").append(qs);
                }

                URL url = new URL(urlBuilder.toString());
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod(isGet ? "GET" : "POST");
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(15000);
                conn.setRequestProperty("User-Agent", buildSmarthomeUa(effectiveDeviceId));
                String cookieHeader = userId.matches("\\d+")
                        ? ("userId=" + userId + "; serviceToken=" + serviceToken + "; channel=MI_APP_STORE")
                        : ("cUserId=" + userId + "; userId=" + userId + "; serviceToken=" + serviceToken + "; channel=MI_APP_STORE");
                conn.setRequestProperty("Cookie", cookieHeader);

                if (!isGet) {
                    StringBuilder form = new StringBuilder();
                    if (body != null) {
                        Iterator<String> keys = body.keys();
                        while (keys.hasNext()) {
                            String k = keys.next();
                            String v = body.optString(k, "");
                            if (form.length() > 0) form.append("&");
                            form.append(URLEncoder.encode(k, "UTF-8"))
                                .append("=")
                                .append(URLEncoder.encode(v, "UTF-8"));
                        }
                    }
                    if (form.length() > 0) form.append("&");
                    form.append("requestId=").append(URLEncoder.encode(requestId, "UTF-8"));

                    byte[] bytes = form.toString().getBytes(StandardCharsets.UTF_8);
                    conn.setDoOutput(true);
                    conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded; charset=utf-8");
                    conn.setRequestProperty("Content-Length", String.valueOf(bytes.length));
                    try (OutputStream os = conn.getOutputStream()) {
                        os.write(bytes);
                    }
                }

                int status = conn.getResponseCode();
                InputStream stream = (status >= 200 && status < 400)
                        ? conn.getInputStream()
                        : conn.getErrorStream();
                String raw = readAll(stream);

                JSObject res = new JSObject();
                res.put("status", status);
                res.put("raw", raw);
                try {
                    res.put("data", new JSObject(raw));
                } catch (JSONException ignored) {
                    res.put("data", JSONObject.NULL);
                }
                call.resolve(res);
            } catch (Exception e) {
                call.reject("MiNA API request failed: " + e.getMessage(), e);
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    /**
     * 获取小爱音箱最新语音对话记录（用于语音指令监听，如「播放晴天」「播放周杰伦的歌」）
     */
    @PluginMethod
    public void getConversations(PluginCall call) {
        String userId = call.getString("userId");
        String serviceToken = call.getString("serviceToken");
        String clientDeviceId = call.getString("clientDeviceId");
        String speakerDeviceId = call.getString("speakerDeviceId");
        String hardware = call.getString("hardware", "");
        int limit = call.getInt("limit", 2);

        if (userId == null || userId.isEmpty() || serviceToken == null || serviceToken.isEmpty()
                || speakerDeviceId == null || speakerDeviceId.isEmpty()) {
            call.reject("userId, serviceToken and speakerDeviceId are required");
            return;
        }
        String effectiveClientId = (clientDeviceId != null && !clientDeviceId.isEmpty())
                ? clientDeviceId
                : randomHex(32);

        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                String urlStr = USER_PROFILE_BASE + "/device_profile/v2/conversation"
                        + "?source=dialogu"
                        + "&hardware=" + URLEncoder.encode(hardware != null ? hardware : "", "UTF-8")
                        + "&timestamp=" + System.currentTimeMillis()
                        + "&limit=" + Math.max(1, Math.min(10, limit));
                conn = (HttpURLConnection) new URL(urlStr).openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(10000);
                conn.setRequestProperty("User-Agent", buildSmarthomeUa(effectiveClientId));
                String cookieHeader = userId.matches("\\d+")
                        ? ("userId=" + userId + "; serviceToken=" + serviceToken + "; deviceId=" + speakerDeviceId)
                        : ("cUserId=" + userId + "; userId=" + userId + "; serviceToken=" + serviceToken + "; deviceId=" + speakerDeviceId);
                conn.setRequestProperty("Cookie", cookieHeader);

                int status = conn.getResponseCode();
                InputStream stream = (status >= 200 && status < 400)
                        ? conn.getInputStream()
                        : conn.getErrorStream();
                String raw = readAll(stream);

                JSObject res = new JSObject();
                res.put("status", status);
                res.put("raw", raw);
                try {
                    res.put("data", new JSObject(raw));
                } catch (JSONException ignored) {
                    res.put("data", JSONObject.NULL);
                }
                call.resolve(res);
            } catch (Exception e) {
                call.reject("getConversations failed: " + e.getMessage(), e);
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    /**
     * 获取米家扫码 / App 授权登录二维码（遵循 trackferry / xiaomusic qrcode_login 流程）
     */
    @PluginMethod
    public void startQrLogin(PluginCall call) {
        executor.execute(() -> {
            try {
                String deviceId = randomHex(32);
                Map<String, String> cookieJar = new HashMap<>();
                cookieJar.put("sdkVersion", SDK_VERSION);
                cookieJar.put("deviceId", deviceId);
                // 显式清空可能被全局 CookieHandler 注入的残留登录态
                cookieJar.put("passToken", "");
                cookieJar.put("userId", "");
                cookieJar.put("cUserId", "");

                JSONObject step1 = requestAccountJson(
                        ACCOUNT_BASE + "/pass/serviceLogin?sid=mijia&_json=true",
                        null,
                        cookieJar,
                        deviceId
                );

                String sign = step1.optString("_sign", "");
                String qs = step1.optString("qs", "");
                String callback = step1.optString("callback", "");
                if (sign.isEmpty() || qs.isEmpty() || callback.isEmpty()) {
                    call.reject("获取登录签名参数失败 (code=" + step1.optInt("code", -1) + ")");
                    return;
                }

                String loginUrlEndpoint = ACCOUNT_BASE + "/longPolling/loginUrl"
                        + "?_qrsize=240"
                        + "&qs=" + URLEncoder.encode(qs, "UTF-8")
                        + "&sid=mijia"
                        + "&_sign=" + URLEncoder.encode(sign, "UTF-8")
                        + "&callback=" + URLEncoder.encode(callback, "UTF-8")
                        + "&_json=true"
                        + "&_dc=" + System.currentTimeMillis();

                JSONObject qrJson = requestAccountJson(loginUrlEndpoint, null, cookieJar, deviceId);
                int code = qrJson.optInt("code", -1);
                if (code != 0) {
                    call.reject("获取二维码失败: " + qrJson.optString("desc", "") + " (code=" + code + ")");
                    return;
                }

                String qr = qrJson.optString("qr", "");
                String loginUrl = qrJson.optString("loginUrl", "");
                String pollUrl = qrJson.optString("lp", "");
                if (pollUrl.isEmpty() || (qr.isEmpty() && loginUrl.isEmpty())) {
                    call.reject("二维码响应缺少必要字段");
                    return;
                }

                JSObject res = new JSObject();
                res.put("qr", qr);
                res.put("loginUrl", loginUrl);
                res.put("pollUrl", pollUrl);
                res.put("deviceId", deviceId);
                res.put("timeout", qrJson.optInt("timeout", 120));
                call.resolve(res);
            } catch (Exception e) {
                call.reject("获取小米登录二维码失败: " + e.getMessage(), e);
            }
        });
    }

    /**
     * 长轮询扫码结果，确认后自动换取 micoapi serviceToken
     */
    @PluginMethod
    public void pollQrLogin(PluginCall call) {
        String pollUrl = call.getString("pollUrl");
        String deviceId = call.getString("deviceId");
        if (pollUrl == null || pollUrl.isEmpty() || deviceId == null || deviceId.isEmpty()) {
            call.reject("pollUrl and deviceId are required");
            return;
        }

        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(pollUrl).openConnection();
                conn.setRequestMethod("GET");
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(35000);
                conn.setRequestProperty("User-Agent", buildSmarthomeUa(deviceId));

                int httpCode = conn.getResponseCode();
                if (httpCode == 403) {
                    JSObject expired = new JSObject();
                    expired.put("done", false);
                    expired.put("expired", true);
                    call.resolve(expired);
                    return;
                }
                if (httpCode >= 400) {
                    call.reject("扫码轮询失败: HTTP " + httpCode);
                    return;
                }

                String raw = readAll(conn.getInputStream());
                if (raw.isEmpty()) {
                    JSObject pending = new JSObject();
                    pending.put("done", false);
                    call.resolve(pending);
                    return;
                }

                String jsonText = raw.startsWith("&&&START&&&") ? raw.substring(11) : raw;
                JSONObject json = new JSONObject(jsonText);
                int code = json.optInt("code", -1);
                if (code != 0) {
                    call.reject("扫码授权失败: " + json.optString("desc", "") + " (code=" + code + ")");
                    return;
                }

                String userId = json.optString("userId", "");
                String cUserId = json.optString("cUserId", "");
                String passToken = json.optString("passToken", "");
                if (userId.isEmpty() || passToken.isEmpty()) {
                    JSObject pending = new JSObject();
                    pending.put("done", false);
                    call.resolve(pending);
                    return;
                }

                // 拿到 passToken 后立即兑换 micoapi serviceToken
                JSObject session = exchangeMicoapiToken(userId, cUserId, passToken, deviceId);
                session.put("done", true);
                call.resolve(session);
            } catch (SocketTimeoutException timeout) {
                JSObject pending = new JSObject();
                pending.put("done", false);
                call.resolve(pending);
            } catch (Exception e) {
                call.reject("扫码状态检查失败: " + e.getMessage(), e);
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    @PluginMethod
    public void openExternalUrl(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("url is required");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("无法打开外部链接: " + e.getMessage(), e);
        }
    }

    /**
     * 一步完成：将登录二维码写入应用私有缓存（不污染相册），并直接发给小米扫一扫识别
     */
    @PluginMethod
    public void openScannerWithQr(PluginCall call) {
        String qrUrl = call.getString("qrUrl");
        executor.execute(() -> {
            Uri cacheUri = null;
            if (qrUrl != null && !qrUrl.isEmpty()) {
                cacheUri = saveQrToAppCache(qrUrl);
            }

            final Uri qrImageUri = cacheUri;
            getActivity().runOnUiThread(() -> {
                if (qrImageUri != null) {
                    try {
                        Intent sendIntent = new Intent(Intent.ACTION_SEND);
                        sendIntent.setPackage("com.xiaomi.scanner");
                        sendIntent.setType("image/png");
                        sendIntent.putExtra(Intent.EXTRA_STREAM, qrImageUri);
                        sendIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        getContext().startActivity(sendIntent);
                        JSObject res = new JSObject();
                        res.put("savedToGallery", false);
                        call.resolve(res);
                        return;
                    } catch (Exception ignored) {
                    }
                }

                // 降级：拉起小米扫一扫「扫码」快捷动作
                try {
                    Intent scanIntent = new Intent("miui.intent.action.scanbarcode");
                    scanIntent.setPackage("com.xiaomi.scanner");
                    scanIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    getContext().startActivity(scanIntent);
                    JSObject res = new JSObject();
                    res.put("savedToGallery", false);
                    call.resolve(res);
                    return;
                } catch (Exception ignored) {
                }

                PackageManager pm = getContext().getPackageManager();
                Intent launchIntent = pm.getLaunchIntentForPackage("com.xiaomi.scanner");
                if (launchIntent == null) {
                    launchIntent = pm.getLaunchIntentForPackage("com.xiaomi.smarthome");
                }
                if (launchIntent == null) {
                    launchIntent = new Intent(MediaStore.INTENT_ACTION_STILL_IMAGE_CAMERA);
                }
                try {
                    launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    getContext().startActivity(launchIntent);
                    JSObject res = new JSObject();
                    res.put("savedToGallery", false);
                    call.resolve(res);
                } catch (Exception e) {
                    call.reject("无法打开扫一扫: " + e.getMessage(), e);
                }
            });
        });
    }

    private Uri saveQrToAppCache(String qrUrl) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(qrUrl).openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(8000);
            if (conn.getResponseCode() != 200) {
                return null;
            }

            File cacheFile = new File(getContext().getCacheDir(), "xiaoai_login_qr.png");
            try (InputStream in = conn.getInputStream();
                 FileOutputStream out = new FileOutputStream(cacheFile, false)) {
                byte[] buf = new byte[4096];
                int len;
                while ((len = in.read(buf)) != -1) {
                    out.write(buf, 0, len);
                }
            }

            return FileProvider.getUriForFile(
                    getContext(),
                    getContext().getPackageName() + ".fileprovider",
                    cacheFile
            );
        } catch (Exception ignored) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    @PluginMethod
    public void loginWithPassword(PluginCall call) {
        String username = call.getString("username");
        String password = call.getString("password");
        String deviceId = call.getString("deviceId");

        if (username == null || username.isEmpty() || password == null || password.isEmpty()) {
            call.reject("请输入小米账号和密码");
            return;
        }
        String effectiveDeviceId = (deviceId != null && !deviceId.isEmpty())
                ? deviceId
                : randomHex(32);

        executor.execute(() -> {
            try {
                Map<String, String> cookieJar = new HashMap<>();
                cookieJar.put("sdkVersion", SDK_VERSION);
                cookieJar.put("deviceId", effectiveDeviceId);
                cookieJar.put("passToken", "");
                cookieJar.put("userId", "");
                cookieJar.put("cUserId", "");

                JSONObject step1 = requestAccountJson(
                        ACCOUNT_BASE + "/pass/serviceLogin?sid=micoapi&_json=true",
                        null,
                        cookieJar,
                        effectiveDeviceId
                );

                JSONObject authResp = step1;
                if (step1.optInt("code", -1) != 0) {
                    Map<String, String> form = new HashMap<>();
                    form.put("_json", "true");
                    form.put("qs", step1.optString("qs", ""));
                    form.put("sid", step1.optString("sid", "micoapi"));
                    form.put("_sign", step1.optString("_sign", ""));
                    form.put("callback", step1.optString("callback", ""));
                    form.put("user", username);
                    form.put("hash", md5HexUpper(password));

                    authResp = requestAccountJson(
                            ACCOUNT_BASE + "/pass/serviceLoginAuth2?_json=true",
                            form,
                            cookieJar,
                            effectiveDeviceId
                    );
                }

                String notificationUrl = authResp.optString("notificationUrl", "");
                if (!notificationUrl.isEmpty()) {
                    JSObject verifyRes = new JSObject();
                    verifyRes.put("needVerify", true);
                    verifyRes.put("notificationUrl", notificationUrl);
                    verifyRes.put("deviceId", effectiveDeviceId);
                    call.resolve(verifyRes);
                    return;
                }

                String captchaUrl = authResp.optString("captchaUrl", "");
                if (!captchaUrl.isEmpty() && !"null".equalsIgnoreCase(captchaUrl)) {
                    call.reject("触发图形验证码，请使用「扫码 / 米家授权」登录");
                    return;
                }

                int code = authResp.optInt("code", -1);
                if (code != 0) {
                    String desc = authResp.optString("description", authResp.optString("desc", "登录失败"));
                    call.reject(desc + " (code=" + code + ")");
                    return;
                }

                String userId = nonEmpty(authResp.optString("userId", ""), cookieJar.get("userId"));
                String cUserId = nonEmpty(authResp.optString("cUserId", ""), cookieJar.get("cUserId"));
                String passToken = nonEmpty(authResp.optString("passToken", ""), cookieJar.get("passToken"));

                if (!userId.isEmpty() && !passToken.isEmpty()
                        && (authResp.optString("ssecurity", "").isEmpty()
                        || authResp.optString("nonce", "").isEmpty())) {
                    JSObject exchanged = exchangeMicoapiToken(userId, cUserId, passToken, effectiveDeviceId);
                    call.resolve(exchanged);
                    return;
                }

                JSObject tokenRes = followStsForServiceToken(authResp, effectiveDeviceId, passToken);
                call.resolve(tokenRes);
            } catch (Exception e) {
                call.reject("小米账号登录失败: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void refreshServiceToken(PluginCall call) {
        String userId = call.getString("userId");
        String passToken = call.getString("passToken");
        String deviceId = call.getString("deviceId");

        if (userId == null || userId.isEmpty() || passToken == null || passToken.isEmpty()) {
            call.reject("userId and passToken are required");
            return;
        }
        String effectiveDeviceId = (deviceId != null && !deviceId.isEmpty())
                ? deviceId
                : randomHex(32);

        executor.execute(() -> {
            try {
                String cUserId = userId.matches("\\d+") ? "" : userId;
                JSObject res = exchangeMicoapiToken(userId, cUserId, passToken, effectiveDeviceId);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("Token refresh failed: " + e.getMessage(), e);
            }
        });
    }

    private JSObject exchangeMicoapiToken(
            String userId,
            String cUserId,
            String passToken,
            String deviceId
    ) throws Exception {
        Map<String, String> cookieJar = new HashMap<>();
        cookieJar.put("sdkVersion", SDK_VERSION);
        cookieJar.put("deviceId", deviceId);
        cookieJar.put("passToken", passToken);
        if (userId.matches("\\d+")) {
            cookieJar.put("userId", userId);
        }
        if (cUserId != null && !cUserId.isEmpty()) {
            cookieJar.put("cUserId", cUserId);
        } else if (!userId.matches("\\d+")) {
            cookieJar.put("cUserId", userId);
        }

        JSONObject loginJson = requestAccountJson(
                ACCOUNT_BASE + "/pass/serviceLogin?sid=micoapi&_json=true",
                null,
                cookieJar,
                deviceId
        );

        int code = loginJson.optInt("code", -1);
        if (code != 0) {
            throw new IllegalStateException(
                    "passToken rejected: code=" + code + " " + loginJson.optString("desc", "")
            );
        }

        String rotatedPassToken = nonEmpty(cookieJar.get("passToken"), passToken);
        return followStsForServiceToken(loginJson, deviceId, rotatedPassToken);
    }

    private JSObject followStsForServiceToken(
            JSONObject loginJson,
            String deviceId,
            String passToken
    ) throws Exception {
        String location = loginJson.optString("location", "");
        String ssecurity = loginJson.optString("ssecurity", "");
        String nonce = loginJson.optString("nonce", "");
        String userId = loginJson.optString("userId", "");
        String cUserId = loginJson.optString("cUserId", "");
        String newPassToken = nonEmpty(loginJson.optString("passToken", ""), passToken);

        if (location.isEmpty() || ssecurity.isEmpty() || nonce.isEmpty() || userId.isEmpty()) {
            throw new IllegalStateException(
                    "serviceLogin(micoapi) missing location/ssecurity/nonce/userId (code="
                            + loginJson.optInt("code", -1) + ")"
            );
        }

        String nsec = "nonce=" + nonce + "&" + ssecurity;
        MessageDigest sha1 = MessageDigest.getInstance("SHA-1");
        byte[] digest = sha1.digest(nsec.getBytes(StandardCharsets.UTF_8));
        String clientSign = Base64.encodeToString(digest, Base64.NO_WRAP);

        String sep = location.contains("?") ? "&" : "?";
        String next = location + sep + "_userIdNeedEncrypt=true&clientSign="
                + URLEncoder.encode(clientSign, "UTF-8");

        String serviceToken = null;
        for (int hop = 0; hop < 10 && next != null && !next.isEmpty() && serviceToken == null; hop++) {
            HttpURLConnection conn = (HttpURLConnection) new URL(next).openConnection();
            try {
                conn.setRequestMethod("GET");
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(15000);
                conn.setRequestProperty("User-Agent", buildSmarthomeUa(deviceId));
                conn.setRequestProperty("Cookie", "");
                conn.connect();

                serviceToken = extractCookieFromHeaders(conn.getHeaderFields(), "serviceToken");
                next = conn.getHeaderField("Location");
            } finally {
                conn.disconnect();
            }
        }

        if (serviceToken == null || serviceToken.isEmpty()) {
            throw new IllegalStateException("STS returned no serviceToken");
        }

        JSObject res = new JSObject();
        res.put("userId", userId);
        res.put("cUserId", cUserId);
        res.put("passToken", newPassToken);
        res.put("serviceToken", serviceToken);
        res.put("deviceId", deviceId);
        return res;
    }

    private JSONObject requestAccountJson(
            String urlStr,
            Map<String, String> formBody,
            Map<String, String> cookieJar,
            String deviceId
    ) throws IOException, JSONException {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        try {
            conn.setRequestMethod(formBody == null ? "GET" : "POST");
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(15000);
            conn.setRequestProperty("User-Agent", buildSmarthomeUa(deviceId));
            if (cookieJar != null && !cookieJar.isEmpty()) {
                conn.setRequestProperty("Cookie", buildCookieHeader(cookieJar));
            }

            if (formBody != null) {
                StringBuilder form = new StringBuilder();
                for (Map.Entry<String, String> entry : formBody.entrySet()) {
                    if (form.length() > 0) form.append("&");
                    form.append(URLEncoder.encode(entry.getKey(), "UTF-8"))
                        .append("=")
                        .append(URLEncoder.encode(entry.getValue(), "UTF-8"));
                }
                byte[] bytes = form.toString().getBytes(StandardCharsets.UTF_8);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded; charset=utf-8");
                conn.setRequestProperty("Content-Length", String.valueOf(bytes.length));
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bytes);
                }
            }

            int code = conn.getResponseCode();
            if (cookieJar != null) {
                mergeCookiesFromHeaders(conn.getHeaderFields(), cookieJar);
            }
            String raw = readAll(code >= 200 && code < 400
                    ? conn.getInputStream()
                    : conn.getErrorStream());
            if (raw.isEmpty()) {
                throw new IOException("Empty response from Xiaomi Passport (HTTP " + code + ")");
            }
            String jsonText = raw.startsWith("&&&START&&&") ? raw.substring(11) : raw;
            return new JSONObject(jsonText);
        } finally {
            conn.disconnect();
        }
    }

    @PluginMethod
    public void startCastProxy(PluginCall call) {
        try {
            int port = ensureCastProxyStarted();
            String lanIp = CastProxyServer.getLanIpAddress();
            JSObject res = new JSObject();
            res.put("port", port);
            res.put("lanIp", lanIp != null ? lanIp : "");
            call.resolve(res);
        } catch (IOException e) {
            call.reject("Failed to start cast proxy: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void stopCastProxy(PluginCall call) {
        stopCastProxyInternal();
        call.resolve();
    }

    /**
     * 探测远程音频直链是否有效（Range 0-1），避免将 403/410 过期链接推给小爱音箱
     */
    @PluginMethod
    public void probeStreamUrl(PluginCall call) {
        String urlStr = call.getString("url");
        if (urlStr == null || urlStr.isEmpty()) {
            call.reject("url is required");
            return;
        }
        try {
            String host = Uri.parse(urlStr).getHost();
            if ("localhost".equalsIgnoreCase(host)
                    || "127.0.0.1".equals(host)
                    || "::1".equals(host)) {
                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("status", 200);
                call.resolve(res);
                return;
            }
        } catch (Exception ignored) {
        }
        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(urlStr).openConnection();
                conn.setRequestMethod("GET");
                conn.setInstanceFollowRedirects(true);
                conn.setConnectTimeout(6000);
                conn.setReadTimeout(6000);
                conn.setRequestProperty("Range", "bytes=0-1");
                conn.setRequestProperty(
                        "User-Agent",
                        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
                );
                int status = conn.getResponseCode();
                JSObject res = new JSObject();
                res.put("ok", status >= 200 && status < 400);
                res.put("status", status);
                call.resolve(res);
            } catch (Exception e) {
                JSObject res = new JSObject();
                res.put("ok", false);
                res.put("status", 0);
                res.put("error", e.getMessage());
                call.resolve(res);
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    @PluginMethod
    public void registerCastStream(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("url is required");
            return;
        }
        String mimeType = call.getString("mimeType");
        Double startRatioObj = call.getDouble("startRatio", 0.0);
        double startRatio = startRatioObj != null ? startRatioObj : 0.0;
        Double startTimeObj = call.getDouble("startTimeMs", -1.0);
        double startTimeMs = startTimeObj != null ? startTimeObj : -1.0;
        Boolean transcodeFlacObj = call.getBoolean("transcodeFlac", false);
        boolean transcodeFlac = Boolean.TRUE.equals(transcodeFlacObj);
        JSObject headersObj = call.getObject("headers");
        Map<String, String> headers = new HashMap<>();
        if (headersObj != null) {
            Iterator<String> keys = headersObj.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                String v = headersObj.optString(k, "");
                if (!v.isEmpty()) {
                    headers.put(k, v);
                }
            }
        }

        try {
            String lanIp = CastProxyServer.getLanIpAddress();
            if (lanIp == null || lanIp.isEmpty()) {
                call.reject("未检测到局域网 IP，请确保手机与小爱音箱连接在同一 Wi-Fi");
                return;
            }
            int port = ensureCastProxyStarted();
            String token = castProxyServer.registerTarget(url, headers, mimeType, startRatio, startTimeMs, transcodeFlac);
            String ext = CastProxyServer.guessExtension(url, mimeType, transcodeFlac);
            String proxyUrl = "http://" + lanIp + ":" + port + "/cast/" + token + ext;

            JSObject res = new JSObject();
            res.put("proxyUrl", proxyUrl);
            res.put("lanIp", lanIp);
            res.put("port", port);
            res.put("streamId", token);
            res.put("vpnActive", CastProxyServer.isVpnActive(getContext()));
            call.resolve(res);
        } catch (IOException e) {
            call.reject("Failed to register cast stream: " + e.getMessage(), e);
        }
    }

    /**
     * 查询指定代理流的请求命中与上游状态，用于判断音箱是否连得上手机代理（VPN / 跨网段排查）
     */
    @PluginMethod
    public void getCastStreamStatus(PluginCall call) {
        String streamId = call.getString("streamId");
        boolean proxyRunning = castProxyServer != null && castProxyServer.isAlive();
        CastProxyServer.StreamTarget target = (proxyRunning && streamId != null && !streamId.isEmpty())
                ? castProxyServer.getTarget(streamId)
                : null;
        JSObject res = new JSObject();
        res.put("exists", target != null);
        res.put("requestCount", target != null ? target.requestCount : 0);
        res.put("lastUpstreamStatus", target != null ? target.lastUpstreamStatus : 0);
        res.put("lastError", target != null && target.lastError != null ? target.lastError : JSONObject.NULL);
        res.put("vpnActive", CastProxyServer.isVpnActive(getContext()));
        res.put("proxyRunning", proxyRunning);
        res.put("processing", target != null && target.processing);
        res.put("durationMs", target != null ? target.durationMs : 0L);
        call.resolve(res);
    }

    @Override
    protected void handleOnDestroy() {
        setCastKeepAliveInternal(false, DEFAULT_KEEP_ALIVE_INTERVAL_MS);
        stopCastProxyInternal();
        castKeepAliveScheduler.shutdownNow();
        executor.shutdownNow();
        super.handleOnDestroy();
    }

    private synchronized void setCastKeepAliveInternal(boolean enabled, int intervalMs) {
        castKeepAliveActive = enabled;
        if (castKeepAliveTask != null) {
            castKeepAliveTask.cancel(false);
            castKeepAliveTask = null;
        }
        if (enabled) {
            castKeepAliveTask = castKeepAliveScheduler.scheduleWithFixedDelay(() -> {
                try {
                    if (!castKeepAliveActive) {
                        return;
                    }
                    long now = System.currentTimeMillis();
                    if (castWakeLock == null
                            || !castWakeLock.isHeld()
                            || now - lastWakeLockAcquireAtMs >= CAST_WAKE_LOCK_RENEW_INTERVAL_MS) {
                        renewCastLocks();
                    }
                    if (hasListeners("castTick")) {
                        JSObject data = new JSObject();
                        data.put("ts", now);
                        notifyListeners("castTick", data);
                    }
                } catch (Throwable ignored) {
                }
            }, intervalMs, intervalMs, TimeUnit.MILLISECONDS);
        }
        syncCastLocksLocked();
        applyWebViewKeepAlivePolicy(enabled);
    }

    private void applyWebViewKeepAlivePolicy(boolean keepAlive) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        if (getBridge() == null || getBridge().getWebView() == null) {
            return;
        }
        WebView webView = getBridge().getWebView();
        webView.post(() -> {
            try {
                webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, !keepAlive);
            } catch (Throwable ignored) {
            }
        });
    }

    private synchronized void stopCastProxyInternal() {
        if (castProxyServer != null) {
            castProxyServer.stop();
            castProxyServer = null;
        }
        syncCastLocksLocked();
    }

    private synchronized void syncCastLocksLocked() {
        if (castKeepAliveActive || (castProxyServer != null && castProxyServer.isAlive())) {
            acquireCastLocks();
        } else {
            releaseCastLocks();
        }
    }

    private synchronized void renewCastLocks() {
        if (castKeepAliveActive || (castProxyServer != null && castProxyServer.isAlive())) {
            acquireCastLocks();
        }
    }

    private void acquireCastLocks() {
        Context ctx = getContext();
        if (ctx == null) return;
        Context appCtx = ctx.getApplicationContext();
        try {
            if (castWakeLock == null) {
                PowerManager pm = (PowerManager) appCtx.getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    castWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "OtterMusic::XiaoAiCast");
                    castWakeLock.setReferenceCounted(false);
                }
            }
            if (castWakeLock != null) {
                castWakeLock.acquire(CAST_WAKE_LOCK_TIMEOUT_MS);
                lastWakeLockAcquireAtMs = System.currentTimeMillis();
            }
        } catch (Exception ignored) {
        }
        try {
            if (castWifiLock == null) {
                WifiManager wm = (WifiManager) appCtx.getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    int mode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                            ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                            : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                    castWifiLock = wm.createWifiLock(mode, "OtterMusic::XiaoAiCastWifi");
                    castWifiLock.setReferenceCounted(false);
                }
            }
            if (castWifiLock != null && !castWifiLock.isHeld()) {
                castWifiLock.acquire();
            }
        } catch (Exception ignored) {
        }
    }

    private void releaseCastLocks() {
        try {
            if (castWakeLock != null && castWakeLock.isHeld()) {
                castWakeLock.release();
            }
        } catch (Exception ignored) {
        }
        lastWakeLockAcquireAtMs = 0L;
        try {
            if (castWifiLock != null && castWifiLock.isHeld()) {
                castWifiLock.release();
            }
        } catch (Exception ignored) {
        }
    }

    private synchronized int ensureCastProxyStarted() throws IOException {
        if (castProxyServer != null && castProxyServer.isAlive()) {
            syncCastLocksLocked();
            return castProxyServer.getListeningPort();
        }
        try {
            castProxyServer = new CastProxyServer(getContext(), 8766);
            castProxyServer.start(NanoHTTPD.SOCKET_READ_TIMEOUT, false);
        } catch (IOException firstErr) {
            castProxyServer = new CastProxyServer(getContext(), 0);
            castProxyServer.start(NanoHTTPD.SOCKET_READ_TIMEOUT, false);
        }
        syncCastLocksLocked();
        return castProxyServer.getListeningPort();
    }

    private static String buildCookieHeader(Map<String, String> cookieJar) {
        StringBuilder sb = new StringBuilder();
        for (Map.Entry<String, String> entry : cookieJar.entrySet()) {
            if (sb.length() > 0) sb.append("; ");
            sb.append(entry.getKey()).append("=").append(entry.getValue());
        }
        return sb.toString();
    }

    private static void mergeCookiesFromHeaders(
            Map<String, List<String>> headers,
            Map<String, String> cookieJar
    ) {
        if (headers == null) return;
        for (Map.Entry<String, List<String>> entry : headers.entrySet()) {
            if (entry.getKey() == null || !entry.getKey().equalsIgnoreCase("Set-Cookie")) continue;
            for (String cookieHeader : entry.getValue()) {
                String[] parts = cookieHeader.split(";");
                if (parts.length == 0) continue;
                String kv = parts[0].trim();
                int eq = kv.indexOf('=');
                if (eq > 0) {
                    String name = kv.substring(0, eq).trim();
                    String val = kv.substring(eq + 1).trim();
                    if (!name.isEmpty() && !val.isEmpty() && !"EXPIRED".equalsIgnoreCase(val)) {
                        cookieJar.put(name, val);
                    }
                }
            }
        }
    }

    private static String extractCookieFromHeaders(Map<String, List<String>> headers, String targetName) {
        if (headers == null) return null;
        for (Map.Entry<String, List<String>> entry : headers.entrySet()) {
            if (entry.getKey() == null || !entry.getKey().equalsIgnoreCase("Set-Cookie")) continue;
            for (String cookieHeader : entry.getValue()) {
                String[] parts = cookieHeader.split(";");
                if (parts.length == 0) continue;
                String kv = parts[0].trim();
                int eq = kv.indexOf('=');
                if (eq > 0) {
                    String name = kv.substring(0, eq).trim();
                    String val = kv.substring(eq + 1).trim();
                    if (targetName.equals(name) && !val.isEmpty() && !"EXPIRED".equalsIgnoreCase(val)) {
                        return val;
                    }
                }
            }
        }
        return null;
    }

    private static String md5HexUpper(String input) throws Exception {
        MessageDigest md5 = MessageDigest.getInstance("MD5");
        byte[] bytes = md5.digest(input.getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format("%02X", b & 0xff));
        }
        return sb.toString();
    }

    private static String readAll(InputStream stream) throws IOException {
        if (stream == null) return "";
        StringBuilder sb = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                sb.append(line);
            }
        }
        return sb.toString();
    }

    private static String nonEmpty(String a, String b) {
        if (a != null && !a.isEmpty()) return a;
        return b != null ? b : "";
    }

    private static String randomHex(int length) {
        StringBuilder sb = new StringBuilder(length);
        for (int i = 0; i < length; i++) {
            sb.append(HEX_CHARS.charAt(RANDOM.nextInt(HEX_CHARS.length())));
        }
        return sb.toString();
    }
}
