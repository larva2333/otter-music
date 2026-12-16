package com.otterhub.music;

import android.media.AudioFormat;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.content.ContentResolver;
import android.content.Context;
import android.database.Cursor;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.util.Log;

import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.PushbackInputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import fi.iki.elonen.NanoHTTPD;

/**
 * 局域网音频代理服务器（供小爱音箱拉流）
 * 将本机文件（file:// / content://）及需要特定 Header 的流（如 B 站代理）
 * 暴露为同局域网可访问的 HTTP 流，支持 Range 分片请求。
 */
public class CastProxyServer extends NanoHTTPD {

    private static final String TAG = "XiaoAiCastProxy";
    private static final int DEFAULT_PORT = 8766;
    private static final int MAX_ENTRIES = 24;
    /** 远端 MP3 布局（总字节数 / ID3 标签结束位置）缓存有效期 */
    private static final long MP3_LAYOUT_TTL_MS = 10 * 60_000L;
    private static final int MP3_LAYOUT_CACHE_MAX = 32;

    private static final class Mp3Layout {
        final long total;
        final long audioStart;
        final long at;

        Mp3Layout(long total, long audioStart, long at) {
            this.total = total;
            this.audioStart = audioStart;
            this.at = at;
        }
    }

    /**
     * 同一 URL 的布局只探一次：音箱起播/seek 时会连发多个 Range 请求，
     * 每次请求都去上游重新探一遍总长度与 ID3 头会让起播和拖动都慢上一截
     */
    private static final Map<String, Mp3Layout> mp3LayoutCache = Collections.synchronizedMap(
            new LinkedHashMap<String, Mp3Layout>(MP3_LAYOUT_CACHE_MAX + 1, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, Mp3Layout> eldest) {
                    return size() > MP3_LAYOUT_CACHE_MAX;
                }
            }
    );
    private static final String DEFAULT_UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

    public static class StreamTarget {
        public final String url;
        public final Map<String, String> headers;
        public final String mimeType;
        public final double startRatio;
        /** 精确起点（毫秒，按曲目时间轴）；M4A 重新封装的跳转时间以它为准 */
        public final double startTimeMs;
        /** 若为 FLAC 且音箱不支持硬解，经原生转码为 M4A（AAC）后再下发 */
        public final boolean transcodeFlac;
        /** 按 startTimeMs 裁剪重封装后的本地 M4A 缓存（懒生成） */
        public volatile File remuxedFile;
        public volatile boolean remuxAttempted;
        public volatile boolean processing;
        public final Object remuxLock = new Object();
        /** FLAC 边转码边输出的 ADTS AAC 流式状态 */
        public final Object streamLock = new Object();
        public volatile File streamFile;
        public volatile long streamReadyBytes = 0L;
        public volatile boolean streamStarted = false;
        public volatile boolean streamFinished = false;
        public volatile boolean streamFailed = false;
        /** 代理请求观测字段：音箱是否实际命中了本条代理流及上游结果 */
        public volatile int requestCount = 0;
        public volatile int lastUpstreamStatus = 0;
        public volatile String lastError = null;
        public volatile long lastRequestAtMs = 0L;
        public volatile long durationMs = 0L;

        public StreamTarget(String url, Map<String, String> headers, String mimeType, double startRatio, double startTimeMs) {
            this(url, headers, mimeType, startRatio, startTimeMs, false);
        }

        public StreamTarget(String url, Map<String, String> headers, String mimeType, double startRatio, double startTimeMs, boolean transcodeFlac) {
            this.url = url;
            this.headers = headers;
            this.mimeType = mimeType;
            this.startRatio = Math.max(0.0, Math.min(0.98, startRatio));
            this.startTimeMs = startTimeMs;
            this.transcodeFlac = transcodeFlac;
        }
    }

    private final Context appContext;
    private final Map<String, StreamTarget> targets = Collections.synchronizedMap(
            new LinkedHashMap<String, StreamTarget>(MAX_ENTRIES + 1, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, StreamTarget> eldest) {
                    if (size() > MAX_ENTRIES) {
                        File f = eldest.getValue().remuxedFile;
                        if (f != null && f.exists()) {
                            //noinspection ResultOfMethodCallIgnored
                            f.delete();
                        }
                        return true;
                    }
                    return false;
                }
            }
    );

    public CastProxyServer(Context context) {
        this(context, DEFAULT_PORT);
    }

    public CastProxyServer(Context context, int port) {
        super("0.0.0.0", port);
        this.appContext = context.getApplicationContext();
    }

    public String registerTarget(String url, Map<String, String> headers, String mimeType) {
        return registerTarget(url, headers, mimeType, 0.0);
    }

    public String registerTarget(String url, Map<String, String> headers, String mimeType, double startRatio) {
        return registerTarget(url, headers, mimeType, startRatio, -1);
    }

    private static final int TRANSCODE_CACHE_MAX = 8;
    /** 同源同起点的 FLAC 转码结果短时缓存，重播/重推直接复用不再重复编码 */
    private static final Map<String, File> transcodedFlacCache = Collections.synchronizedMap(
            new LinkedHashMap<String, File>(TRANSCODE_CACHE_MAX + 1, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, File> eldest) {
                    return size() > TRANSCODE_CACHE_MAX;
                }
            }
    );

    public String registerTarget(String url, Map<String, String> headers, String mimeType, double startRatio, double startTimeMs) {
        return registerTarget(url, headers, mimeType, startRatio, startTimeMs, false);
    }

    public String registerTarget(String url, Map<String, String> headers, String mimeType, double startRatio, double startTimeMs, boolean transcodeFlac) {
        String id = UUID.randomUUID().toString().replace("-", "").substring(0, 16);
        StreamTarget target = new StreamTarget(url, headers, mimeType, startRatio, startTimeMs, transcodeFlac);
        targets.put(id, target);
        String ext = guessExtension(url, mimeType);
        if (transcodeFlac && ".flac".equals(ext)) {
            // 注册后立即预热/命中缓存并后台流式转 ADTS AAC，音箱请求到达后几十毫秒即可吐出首帧
            ensureFlacStreamStarted(target);
        } else if (startRatio > 0.005
                && (url.startsWith("http://") || url.startsWith("https://"))
                && ".mp3".equals(ext)) {
            // 注册后立刻后台预热远端布局：等音箱真正来拉流（几百毫秒后）时直接命中缓存，
            // 把探测耗时藏在小爱云端下发播放指令的往返里
            Thread warmup = new Thread(() -> resolveRemoteMp3Layout(target), "CastProxyLayoutWarmup");
            warmup.setDaemon(true);
            warmup.start();
        }
        return id;
    }

    public StreamTarget getTarget(String id) {
        if (id == null || id.isEmpty()) {
            return null;
        }
        return targets.get(id);
    }

    @Override
    public Response serve(IHTTPSession session) {
        String uri = session.getUri();
        String id = null;
        if ("/cast".equals(uri)) {
            id = session.getParms().get("id");
        } else if (uri != null && uri.startsWith("/cast/")) {
            String tail = uri.substring("/cast/".length());
            int dotIdx = tail.indexOf('.');
            id = dotIdx > 0 ? tail.substring(0, dotIdx) : tail;
        } else {
            return newFixedLengthResponse(Response.Status.NOT_FOUND, "text/plain", "Not Found");
        }

        if (id == null || id.isEmpty()) {
            return newFixedLengthResponse(Response.Status.BAD_REQUEST, "text/plain", "Missing id");
        }

        StreamTarget target = targets.get(id);
        if (target == null) {
            Log.w(TAG, "Stream expired: " + id);
            return newFixedLengthResponse(Response.Status.NOT_FOUND, "text/plain", "Stream expired");
        }

        target.requestCount++;
        target.lastRequestAtMs = System.currentTimeMillis();

        Log.i(TAG, "Incoming request: " + session.getMethod() + " " + uri + " (id=" + id + ")"
                + " from " + session.getRemoteIpAddress()
                + " range=" + session.getHeaders().get("range"));

        try {
            String ext = guessExtension(target.url, target.mimeType);
            if (target.transcodeFlac && ".flac".equals(ext)) {
                Response transcodedResp = serveFlacTranscodedStream(target, session);
                if (transcodedResp != null) {
                    return transcodedResp;
                }
                Log.w(TAG, "FLAC streaming transcode unavailable, falling back to original stream");
            }
            if (target.startRatio > 0.005 && ".m4a".equals(ext)) {
                // M4A 无法像 MP3 那样按字节切开（会丢 moov/文件头直接不可播）：
                // 用系统 MediaExtractor 从目标时间点重新封装一份短 M4A 再按 Range 下发
                File trimmed = getRemuxedTarget(target);
                if (trimmed != null && trimmed.exists() && trimmed.length() > 0) {
                    Log.i(TAG, "Serve remuxed m4a: ratio=" + target.startRatio
                            + " startMs=" + target.startTimeMs + " len=" + trimmed.length());
                    return serveFileRange(trimmed, "audio/mp4", session);
                }
                Log.w(TAG, "M4A remux unavailable, falling back to original stream");
            }
            if (isLocalTarget(target.url)) {
                return serveLocalAudio(target, session);
            }
            return proxyRemoteAudio(target, session);
        } catch (Exception e) {
            target.lastError = e.getMessage();
            Log.e(TAG, "Cast proxy error for id=" + id, e);
            return newFixedLengthResponse(
                    Response.Status.INTERNAL_ERROR,
                    "text/plain",
                    "Cast proxy error: " + e.getMessage()
            );
        }
    }

    private static String extractCapacitorLocalPath(String url) {
        if (url == null) return null;
        String prefixHttps = "https://localhost/_capacitor_file_/";
        String prefixHttp = "http://localhost/_capacitor_file_/";
        String rest = null;
        if (url.startsWith(prefixHttps)) {
            rest = url.substring(prefixHttps.length());
        } else if (url.startsWith(prefixHttp)) {
            rest = url.substring(prefixHttp.length());
        }
        if (rest == null) return null;
        int q = rest.indexOf('?');
        if (q >= 0) {
            rest = rest.substring(0, q);
        }
        String decoded = Uri.decode(rest);
        if (decoded == null || decoded.isEmpty()) return null;
        return decoded.startsWith("/") ? decoded : "/" + decoded;
    }

    private boolean isLocalTarget(String url) {
        return url.startsWith("file://")
                || url.startsWith("content://")
                || url.startsWith("/")
                || extractCapacitorLocalPath(url) != null;
    }

    private Response serveLocalAudio(StreamTarget target, IHTTPSession session) throws IOException {
        String rawUrl = target.url;
        long totalLength;
        InputStream baseStream;
        String mime = target.mimeType != null && !target.mimeType.isEmpty()
                ? target.mimeType
                : guessMimeType(rawUrl);

        if (rawUrl.startsWith("content://")) {
            Uri uri = Uri.parse(rawUrl);
            ContentResolver resolver = appContext.getContentResolver();
            String detected = resolver.getType(uri);
            if (detected != null && !detected.isEmpty()) {
                mime = detected;
            }
            totalLength = resolveContentLength(resolver, uri);
            baseStream = resolver.openInputStream(uri);
            if (baseStream == null) {
                return newFixedLengthResponse(Response.Status.NOT_FOUND, "text/plain", "Cannot open URI");
            }
        } else {
            String capPath = extractCapacitorLocalPath(rawUrl);
            String path = capPath != null
                    ? capPath
                    : (rawUrl.startsWith("file://") ? Uri.parse(rawUrl).getPath() : rawUrl);
            if (path == null) {
                return newFixedLengthResponse(Response.Status.BAD_REQUEST, "text/plain", "Invalid file path");
            }
            File file = new File(path);
            if (!file.exists() || !file.isFile()) {
                return newFixedLengthResponse(Response.Status.NOT_FOUND, "text/plain", "File not found");
            }
            totalLength = file.length();
            baseStream = new FileInputStream(file);
        }

        long baseOffset = 0;
        if (target.startRatio > 0.005 && totalLength > 0) {
            baseOffset = (long) (totalLength * target.startRatio);
            if (baseOffset > 0 && baseOffset < totalLength) {
                skipFully(baseStream, baseOffset);
                if (".mp3".equals(guessExtension(rawUrl, mime))) {
                    PushbackInputStream pb = new PushbackInputStream(baseStream, 4096);
                    long skippedSync = alignToMp3Frame(pb);
                    baseStream = pb;
                    baseOffset += skippedSync;
                }
                totalLength = Math.max(1, totalLength - baseOffset);
            }
        }

        String rangeHeader = session.getHeaders().get("range");
        if (rangeHeader != null && rangeHeader.startsWith("bytes=") && totalLength > 0) {
            long start = 0;
            long end = totalLength - 1;
            String rangeSpec = rangeHeader.substring("bytes=".length()).trim();
            int dashIdx = rangeSpec.indexOf('-');
            if (dashIdx >= 0) {
                String startStr = rangeSpec.substring(0, dashIdx).trim();
                String endStr = rangeSpec.substring(dashIdx + 1).trim();
                try {
                    if (!startStr.isEmpty()) {
                        start = Long.parseLong(startStr);
                    } else if (!endStr.isEmpty()) {
                        long suffixLen = Long.parseLong(endStr);
                        start = Math.max(0, totalLength - suffixLen);
                    }
                    if (!endStr.isEmpty() && !startStr.isEmpty()) {
                        end = Math.min(totalLength - 1, Long.parseLong(endStr));
                    }
                } catch (NumberFormatException ignored) {
                }
            }

            if (start < 0 || start >= totalLength || end < start) {
                baseStream.close();
                Response errResp = newFixedLengthResponse(
                        Response.Status.RANGE_NOT_SATISFIABLE,
                        "text/plain",
                        ""
                );
                errResp.addHeader("Content-Range", "bytes */" + totalLength);
                return errResp;
            }

            skipFully(baseStream, start);
            long contentLength = end - start + 1;
            InputStream boundedStream = new BoundedInputStream(baseStream, contentLength);
            Response response = newFixedLengthResponse(
                    Response.Status.PARTIAL_CONTENT,
                    mime,
                    boundedStream,
                    contentLength
            );
            response.addHeader("Accept-Ranges", "bytes");
            response.addHeader("Content-Range", "bytes " + start + "-" + end + "/" + totalLength);
            response.addHeader("Access-Control-Allow-Origin", "*");
            return response;
        }

        Response response = totalLength > 0
                ? newFixedLengthResponse(Response.Status.OK, mime, baseStream, totalLength)
                : newChunkedResponse(Response.Status.OK, mime, baseStream);
        response.addHeader("Accept-Ranges", "bytes");
        response.addHeader("Access-Control-Allow-Origin", "*");
        return response;
    }

    private Response proxyRemoteAudio(StreamTarget target, IHTTPSession session) throws IOException {
        long baseOffset = 0;
        long remoteTotal = -1;
        if (target.startRatio > 0.005 && ".mp3".equals(guessExtension(target.url, target.mimeType))) {
            long[] layout = resolveRemoteMp3Layout(target);
            remoteTotal = layout[0];
            long audioStart = layout[1];
            if (remoteTotal > audioStart) {
                baseOffset = audioStart + (long) ((remoteTotal - audioStart) * target.startRatio);
                Log.i(TAG, "Seek proxy stream: ratio=" + target.startRatio + " audioStart=" + audioStart + " baseOffset=" + baseOffset + "/" + remoteTotal);
            }
        }

        URL url = new URL(target.url);
        final HttpURLConnection connection = (HttpURLConnection) url.openConnection();

        try {
            connection.setRequestMethod(session.getMethod().name());
            connection.setInstanceFollowRedirects(true);

            Map<String, String> reqHeaders = session.getHeaders();
            String range = reqHeaders.get("range");
            boolean clientRequestedRange = range != null && range.startsWith("bytes=");
            long reqStart = 0;
            if (baseOffset > 0) {
                if (clientRequestedRange) {
                    String spec = range.substring("bytes=".length()).trim();
                    int dash = spec.indexOf('-');
                    if (dash > 0) {
                        try {
                            reqStart = Math.max(0, Long.parseLong(spec.substring(0, dash).trim()));
                        } catch (NumberFormatException ignored) {
                        }
                    }
                }
                connection.setRequestProperty("Range", "bytes=" + (baseOffset + reqStart) + "-");
            } else if (range != null) {
                connection.setRequestProperty("Range", range);
            }

            boolean hasUa = false;
            if (target.headers != null) {
                for (Map.Entry<String, String> entry : target.headers.entrySet()) {
                    if ("user-agent".equalsIgnoreCase(entry.getKey())) {
                        hasUa = true;
                    }
                    connection.setRequestProperty(entry.getKey(), entry.getValue());
                }
            }
            if (!hasUa) {
                connection.setRequestProperty("User-Agent", DEFAULT_UA);
            }

            connection.setConnectTimeout(10000);
            connection.setReadTimeout(30000);
            connection.connect();

            int responseCode = connection.getResponseCode();
            target.lastUpstreamStatus = responseCode;
            if (responseCode >= 400) {
                target.lastError = "HTTP " + responseCode;
            }
            String contentType = connection.getContentType();
            if (contentType == null || contentType.isEmpty()
                    || "application/octet-stream".equalsIgnoreCase(contentType)) {
                contentType = (target.mimeType != null && !target.mimeType.isEmpty())
                        ? target.mimeType
                        : guessMimeType(target.url);
            }
            long contentLength = connection.getContentLengthLong();
            Log.i(TAG, "Upstream response: code=" + responseCode + " type=" + contentType + " len=" + contentLength);

            if (Method.HEAD.equals(session.getMethod())) {
                connection.disconnect();
                Response headResp = newFixedLengthResponse(Response.Status.lookup(responseCode), contentType, "");
                if (contentLength > 0) {
                    headResp.addHeader("Content-Length", String.valueOf(contentLength));
                }
                headResp.addHeader("Accept-Ranges", "bytes");
                headResp.addHeader("Access-Control-Allow-Origin", "*");
                return headResp;
            }

            InputStream rawStream = (responseCode >= 200 && responseCode < 300)
                    ? connection.getInputStream()
                    : connection.getErrorStream();

            final InputStream rawAligned;
            long effectiveLength = contentLength;
            if (baseOffset > 0 && reqStart == 0 && rawStream != null) {
                PushbackInputStream pb = new PushbackInputStream(rawStream, 4096);
                long skippedSync = alignToMp3Frame(pb);
                rawAligned = pb;
                if (effectiveLength > skippedSync) {
                    effectiveLength -= skippedSync;
                }
            } else {
                rawAligned = rawStream;
            }

            final InputStream stream = rawAligned;
            InputStream wrappedStream = new InputStream() {
                @Override
                public int read() throws IOException {
                    return stream == null ? -1 : stream.read();
                }

                @Override
                public int read(byte[] b, int off, int len) throws IOException {
                    return stream == null ? -1 : stream.read(b, off, len);
                }

                @Override
                public void close() throws IOException {
                    try {
                        if (stream != null) stream.close();
                    } finally {
                        connection.disconnect();
                    }
                }

                @Override
                public int available() throws IOException {
                    return stream == null ? 0 : stream.available();
                }
            };

            Response.IStatus status = Response.Status.lookup(responseCode);
            if (status == null) {
                status = Response.Status.OK;
            }
            if (baseOffset > 0 && !clientRequestedRange && responseCode == 206) {
                // 上游因偏移 Range 返回 206，但音箱并未请求 Range：改回 200 OK 避免部分固件拒播
                status = Response.Status.OK;
            }

            Response response = effectiveLength > 0
                    ? newFixedLengthResponse(status, contentType, wrappedStream, effectiveLength)
                    : newChunkedResponse(status, contentType, wrappedStream);

            String[] passHeaders = {"Accept-Ranges", "ETag", "Last-Modified", "Cache-Control"};
            for (String header : passHeaders) {
                String value = connection.getHeaderField(header);
                if (value != null) {
                    response.addHeader(header, value);
                }
            }
            if (baseOffset > 0 && effectiveLength > 0 && responseCode == 206) {
                if (clientRequestedRange) {
                    long virtualTotal = Math.max(1, remoteTotal - baseOffset);
                    long virtualEnd = Math.min(virtualTotal - 1, reqStart + effectiveLength - 1);
                    response.addHeader("Content-Range", "bytes " + reqStart + "-" + virtualEnd + "/" + virtualTotal);
                }
            } else {
                String contentRange = connection.getHeaderField("Content-Range");
                if (contentRange != null) {
                    response.addHeader("Content-Range", contentRange);
                }
            }
            response.addHeader("Access-Control-Allow-Origin", "*");
            return response;
        } catch (Exception e) {
            connection.disconnect();
            throw e;
        }
    }

    private static long resolveContentLength(ContentResolver resolver, Uri uri) {
        try (Cursor cursor = resolver.query(uri, new String[]{OpenableColumns.SIZE}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (idx >= 0 && !cursor.isNull(idx)) {
                    return cursor.getLong(idx);
                }
            }
        } catch (Exception ignored) {
        }
        try (ParcelFileDescriptor pfd = resolver.openFileDescriptor(uri, "r")) {
            if (pfd != null && pfd.getStatSize() >= 0) {
                return pfd.getStatSize();
            }
        } catch (Exception ignored) {
        }
        return -1;
    }

    private static void skipFully(InputStream in, long bytes) throws IOException {
        long remaining = bytes;
        while (remaining > 0) {
            long skipped = in.skip(remaining);
            if (skipped <= 0) {
                if (in.read() == -1) break;
                remaining--;
            } else {
                remaining -= skipped;
            }
        }
    }

    /**
     * 探测远程 MP3 总字节数与 ID3v2 标签结束位置（audioStart），避免封面大图导致按比例 Seek 偏移数十秒
     * @return long[]{ totalLength, audioStart }
     */
    private long[] resolveRemoteMp3Layout(StreamTarget target) {
        // 同一个 StreamTarget 上预热线程与首个拉流请求可能并发：串行化后后者直接命中缓存，
        // 不会对上游重复探测
        synchronized (target) {
            Mp3Layout cached = mp3LayoutCache.get(target.url);
            if (cached != null
                    && cached.total > 0
                    && System.currentTimeMillis() - cached.at < MP3_LAYOUT_TTL_MS) {
                return new long[]{cached.total, cached.audioStart};
            }
            long[] probed = probeRemoteMp3Layout(target);
            if (probed[0] > 0) {
                mp3LayoutCache.put(target.url, new Mp3Layout(probed[0], probed[1], System.currentTimeMillis()));
            }
            return probed;
        }
    }

    private long[] probeRemoteMp3Layout(StreamTarget target) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(target.url).openConnection();
            conn.setRequestMethod("GET");
            conn.setInstanceFollowRedirects(true);
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(6000);
            conn.setRequestProperty("Range", "bytes=0-15");
            conn.setRequestProperty("User-Agent", DEFAULT_UA);
            if (target.headers != null) {
                for (Map.Entry<String, String> entry : target.headers.entrySet()) {
                    conn.setRequestProperty(entry.getKey(), entry.getValue());
                }
            }
            long total = -1;
            String cr = conn.getHeaderField("Content-Range");
            if (cr != null) {
                int slash = cr.lastIndexOf('/');
                if (slash >= 0) {
                    total = Long.parseLong(cr.substring(slash + 1).trim());
                }
            }
            if (total <= 0) {
                total = conn.getContentLengthLong();
            }
            long audioStart = 0;
            try (InputStream in = conn.getInputStream()) {
                byte[] header = new byte[10];
                int read = 0;
                while (read < 10) {
                    int n = in.read(header, read, 10 - read);
                    if (n <= 0) break;
                    read += n;
                }
                if (read == 10 && header[0] == 'I' && header[1] == 'D' && header[2] == '3') {
                    long tagSize = ((header[6] & 0x7FL) << 21)
                            | ((header[7] & 0x7FL) << 14)
                            | ((header[8] & 0x7FL) << 7)
                            | (header[9] & 0x7FL);
                    if (tagSize > 0 && (total <= 0 || 10 + tagSize < total)) {
                        audioStart = 10 + tagSize;
                    }
                }
            }
            return new long[]{total, audioStart};
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
        return new long[]{-1, 0};
    }

    private static long alignToMp3Frame(PushbackInputStream pb) throws IOException {
        byte[] buf = new byte[4096];
        int totalRead = 0;
        while (totalRead < buf.length) {
            int n = pb.read(buf, totalRead, buf.length - totalRead);
            if (n <= 0) break;
            totalRead += n;
        }
        if (totalRead <= 0) return 0;

        int syncIdx = 0;
        boolean found = false;
        for (int i = 0; i < totalRead - 1; i++) {
            int b1 = buf[i] & 0xFF;
            int b2 = buf[i + 1] & 0xFF;
            // MP3 frame sync: 11 bits set + MPEG version != 01 + layer != 00
            if (b1 == 0xFF && (b2 & 0xE0) == 0xE0 && (b2 & 0x18) != 0x08 && (b2 & 0x06) != 0x00) {
                syncIdx = i;
                found = true;
                break;
            }
        }
        int pushLen = found ? (totalRead - syncIdx) : totalRead;
        int pushStart = found ? syncIdx : 0;
        pb.unread(buf, pushStart, pushLen);
        return found ? syncIdx : 0;
    }

    // ===================== M4A 起点裁剪 & FLAC->M4A 转码 =====================

    private static final class OpenedExtractor {
        final MediaExtractor extractor;
        final File tempSource;
        final int audioTrack;
        final long durationUs;
        final MediaFormat trackFormat;

        OpenedExtractor(MediaExtractor extractor, File tempSource, int audioTrack, long durationUs, MediaFormat trackFormat) {
            this.extractor = extractor;
            this.tempSource = tempSource;
            this.audioTrack = audioTrack;
            this.durationUs = durationUs;
            this.trackFormat = trackFormat;
        }
    }

    private OpenedExtractor openAudioExtractor(StreamTarget target, String fallbackExt) throws IOException {
        MediaExtractor extractor = new MediaExtractor();
        File tempSource = null;
        try {
            boolean opened = false;
            if (isLocalTarget(target.url)) {
                String capPath = extractCapacitorLocalPath(target.url);
                if (capPath != null) {
                    extractor.setDataSource(capPath);
                    opened = true;
                } else {
                    Uri uri = Uri.parse(target.url);
                    String scheme = uri.getScheme();
                    if ("content".equals(scheme)) {
                        extractor.setDataSource(appContext, uri, null);
                        opened = true;
                    } else {
                        String path = "file".equals(scheme) ? uri.getPath() : target.url;
                        if (path != null) {
                            extractor.setDataSource(path);
                            opened = true;
                        }
                    }
                }
            } else {
                Map<String, String> hdrs = new HashMap<>();
                if (target.headers != null) hdrs.putAll(target.headers);
                try {
                    extractor.setDataSource(target.url, hdrs);
                    opened = true;
                } catch (Exception directErr) {
                    Log.w(TAG, "Extractor URL open failed, downloading: " + directErr.getMessage());
                    File dir = remuxDir();
                    tempSource = new File(dir, "src_" + System.nanoTime() + fallbackExt);
                    downloadToFile(target.url, target.headers, tempSource);
                    extractor.release();
                    extractor = new MediaExtractor();
                    extractor.setDataSource(tempSource.getAbsolutePath());
                    opened = true;
                }
            }
            if (!opened) {
                extractor.release();
                return null;
            }

            int audioTrack = -1;
            long durationUs = -1;
            MediaFormat trackFormat = null;
            for (int attempt = 0; attempt < 2 && audioTrack < 0; attempt++) {
                if (attempt == 1) {
                    if (isLocalTarget(target.url) || tempSource != null) break;
                    try {
                        File dir = remuxDir();
                        tempSource = new File(dir, "src_" + System.nanoTime() + fallbackExt);
                        downloadToFile(target.url, target.headers, tempSource);
                        extractor.release();
                        extractor = new MediaExtractor();
                        extractor.setDataSource(tempSource.getAbsolutePath());
                    } catch (Exception dlErr) {
                        Log.w(TAG, "Extractor download fallback failed: " + dlErr.getMessage());
                        break;
                    }
                }
                int trackCount = extractor.getTrackCount();
                for (int i = 0; i < trackCount; i++) {
                    MediaFormat fmt = extractor.getTrackFormat(i);
                    String mime = fmt.getString(MediaFormat.KEY_MIME);
                    if (mime != null && mime.startsWith("audio/")) {
                        audioTrack = i;
                        trackFormat = fmt;
                        if (fmt.containsKey(MediaFormat.KEY_DURATION)) {
                            durationUs = fmt.getLong(MediaFormat.KEY_DURATION);
                        }
                        break;
                    }
                }
            }
            if (audioTrack < 0 || trackFormat == null) {
                extractor.release();
                if (tempSource != null && tempSource.exists()) tempSource.delete();
                return null;
            }
            return new OpenedExtractor(extractor, tempSource, audioTrack, durationUs, trackFormat);
        } catch (Exception e) {
            try { extractor.release(); } catch (Exception ignored) {}
            if (tempSource != null && tempSource.exists()) tempSource.delete();
            if (e instanceof IOException) throw (IOException) e;
            throw new IOException(e);
        }
    }

    private File getRemuxedTarget(StreamTarget target) {
        synchronized (target.remuxLock) {
            if (target.remuxedFile != null && target.remuxedFile.exists()) {
                return target.remuxedFile;
            }
            if (target.remuxAttempted) return target.remuxedFile;
            target.remuxAttempted = true;
            target.processing = true;

            OpenedExtractor opened = null;
            File rawOut = null;
            File fastOut = null;
            MediaMuxer muxer = null;
            try {
                opened = openAudioExtractor(target, ".m4a");
                if (opened == null) {
                    Log.w(TAG, "M4A remux: no audio track");
                    return null;
                }
                if (opened.durationUs > 0) {
                    target.durationMs = opened.durationUs / 1000L;
                }

                long targetUs = target.startTimeMs > 0
                        ? Math.round(target.startTimeMs * 1000.0)
                        : (opened.durationUs > 0 ? Math.round(opened.durationUs * target.startRatio) : 0);
                if (opened.durationUs > 0 && targetUs > opened.durationUs - 500_000L) {
                    // 别跳到曲尾最后半秒（没内容可播）
                    targetUs = Math.max(0, opened.durationUs - 500_000L);
                }

                opened.extractor.selectTrack(opened.audioTrack);
                opened.extractor.seekTo(targetUs, MediaExtractor.SEEK_TO_CLOSEST_SYNC);
                MediaFormat outFormat = opened.extractor.getTrackFormat(opened.audioTrack);

                File dir = remuxDir();
                cleanupOldRemuxFiles(dir);
                String baseName = "trim_" + Long.toHexString(System.nanoTime());
                rawOut = new File(dir, baseName + "_raw.m4a");
                fastOut = new File(dir, baseName + ".m4a");

                muxer = new MediaMuxer(rawOut.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
                int outTrack = muxer.addTrack(outFormat);
                muxer.start();
                ByteBuffer buffer = ByteBuffer.allocate(1024 * 1024);
                MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
                long firstSampleUs = -1;
                int sampleCount = 0;
                while (true) {
                    int size = opened.extractor.readSampleData(buffer, 0);
                    if (size < 0) break;
                    long sampleUs = opened.extractor.getSampleTime();
                    if (sampleUs < 0) break;
                    if (firstSampleUs < 0) firstSampleUs = sampleUs;
                    info.offset = 0;
                    info.size = size;
                    info.presentationTimeUs = Math.max(0, sampleUs - firstSampleUs);
                    info.flags = (opened.extractor.getSampleFlags() & MediaExtractor.SAMPLE_FLAG_SYNC) != 0
                            ? MediaCodec.BUFFER_FLAG_KEY_FRAME : 0;
                    muxer.writeSampleData(outTrack, buffer, info);
                    sampleCount++;
                    if (!opened.extractor.advance()) break;
                }
                try {
                    muxer.stop();
                } finally {
                    muxer.release();
                    muxer = null;
                }
                if (sampleCount == 0) {
                    Log.w(TAG, "M4A remux produced 0 samples targetUs=" + targetUs);
                    return null;
                }

                boolean fastStarted = tryFaststart(rawOut, fastOut);
                File result = fastStarted ? fastOut : rawOut;
                target.remuxedFile = result;
                if (fastStarted && rawOut.exists() && rawOut != result) rawOut.delete();
                if (!fastStarted && fastOut.exists() && fastOut != result) fastOut.delete();
                Log.i(TAG, "M4A remux done: targetUs=" + targetUs + " samples=" + sampleCount
                        + " faststart=" + fastStarted + " len=" + result.length());
                rawOut = null;
                fastOut = null;
                return result;
            } catch (Exception e) {
                Log.e(TAG, "M4A remux failed", e);
                return null;
            } finally {
                target.processing = false;
                try { if (muxer != null) muxer.release(); } catch (Exception ignored) {}
                if (opened != null) {
                    try { opened.extractor.release(); } catch (Exception ignored) {}
                    if (opened.tempSource != null && opened.tempSource.exists()) opened.tempSource.delete();
                }
                if (rawOut != null && rawOut.exists() && rawOut != target.remuxedFile) rawOut.delete();
                if (fastOut != null && fastOut.exists() && fastOut != target.remuxedFile) fastOut.delete();
            }
        }
    }

    private static String buildFlacCacheKey(StreamTarget target) {
        long startKeyMs = target.startRatio > 0.005 && target.startTimeMs > 0
                ? Math.round(target.startTimeMs)
                : 0L;
        return target.url + "|" + startKeyMs;
    }

    /**
     * 确保 FLAC -> ADTS AAC 后台流式转码已启动（或直接命中已完成缓存）。
     */
    private void ensureFlacStreamStarted(StreamTarget target) {
        synchronized (target.streamLock) {
            if (target.streamStarted || target.streamFinished) {
                return;
            }
            String cacheKey = buildFlacCacheKey(target);
            if (target.startRatio <= 0.005 || target.startTimeMs > 0) {
                File cached = transcodedFlacCache.get(cacheKey);
                if (cached != null && cached.exists() && cached.length() > 0) {
                    target.streamFile = cached;
                    target.streamReadyBytes = cached.length();
                    target.streamStarted = true;
                    target.streamFinished = true;
                    target.processing = false;
                    target.streamLock.notifyAll();
                    return;
                }
            }
            target.streamStarted = true;
            target.processing = true;
        }
        Thread worker = new Thread(() -> runFlacToAdtsStream(target), "CastProxyFlacStream");
        worker.setDaemon(true);
        worker.start();
    }

    /**
     * 将 FLAC 原生边转码边写为 ADTS AAC（audio/aac），无需等全曲编完或写 moov，
     * 让 L05C/LX06 等不支持硬解 FLAC 的音箱在 ~50-150ms 内即可收到首帧开播。
     */
    private void runFlacToAdtsStream(StreamTarget target) {
        long t0 = System.currentTimeMillis();
        OpenedExtractor opened = null;
        MediaCodec decoder = null;
        MediaCodec encoder = null;
        OutputStream adtsOut = null;
        File aacOut = null;
        boolean completed = false;
        long[] writtenBytes = new long[]{0L};

        try {
            opened = openAudioExtractor(target, ".flac");
            if (opened == null) {
                Log.w(TAG, "FLAC transcode: no audio track");
                return;
            }
            if (opened.durationUs > 0) {
                target.durationMs = opened.durationUs / 1000L;
            }
            String inMime = opened.trackFormat.getString(MediaFormat.KEY_MIME);
            if (inMime == null || inMime.isEmpty()) {
                return;
            }

            long targetUs = 0;
            if (target.startRatio > 0.005) {
                targetUs = target.startTimeMs > 0
                        ? Math.round(target.startTimeMs * 1000.0)
                        : (opened.durationUs > 0 ? Math.round(opened.durationUs * target.startRatio) : 0);
                if (opened.durationUs > 0 && targetUs > opened.durationUs - 500_000L) {
                    targetUs = Math.max(0, opened.durationUs - 500_000L);
                }
            }
            opened.extractor.selectTrack(opened.audioTrack);
            if (targetUs > 0) {
                opened.extractor.seekTo(targetUs, MediaExtractor.SEEK_TO_CLOSEST_SYNC);
            }

            File dir = remuxDir();
            cleanupOldRemuxFiles(dir);
            aacOut = new File(dir, "flac2aac_" + Long.toHexString(System.nanoTime()) + ".aac");
            adtsOut = new BufferedOutputStream(new FileOutputStream(aacOut), 16 * 1024);
            target.streamFile = aacOut;

            decoder = MediaCodec.createDecoderByType(inMime);
            decoder.configure(opened.trackFormat, null, null, 0);
            decoder.start();

            int srcSampleRate = opened.trackFormat.containsKey(MediaFormat.KEY_SAMPLE_RATE)
                    ? opened.trackFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE) : 44100;
            int srcChannels = opened.trackFormat.containsKey(MediaFormat.KEY_CHANNEL_COUNT)
                    ? opened.trackFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT) : 2;
            int srcPcmEncoding = AudioFormat.ENCODING_PCM_16BIT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                    && opened.trackFormat.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
                srcPcmEncoding = opened.trackFormat.getInteger(MediaFormat.KEY_PCM_ENCODING);
            }

            MediaCodec.BufferInfo decInfo = new MediaCodec.BufferInfo();
            MediaCodec.BufferInfo encInfo = new MediaCodec.BufferInfo();
            boolean extractorExhausted = false;
            boolean extractorEosSent = false;
            boolean decoderEos = false;
            boolean encoderEos = false;
            long totalSamplesOut = 0L;
            int dstSampleRate = srcSampleRate;
            int dstChannels = Math.min(2, Math.max(1, srcChannels));
            int[] adtsParams = new int[]{getAdtsSampleRateIndex(dstSampleRate), dstChannels};
            int downsampleStep = 1;
            byte[] headerBuf = new byte[7];
            byte[] frameScratch = new byte[4096];
            long firstFrameLoggedAt = 0L;

            while (!encoderEos && System.currentTimeMillis() - t0 < 60_000L) {
                boolean progressed = false;

                // 1. 非阻塞批量喂入解码器
                while (!extractorEosSent) {
                    int inIdx = decoder.dequeueInputBuffer(0);
                    if (inIdx < 0) break;
                    progressed = true;
                    ByteBuffer inBuf = decoder.getInputBuffer(inIdx);
                    if (inBuf == null) {
                        decoder.queueInputBuffer(inIdx, 0, 0, 0, 0);
                        continue;
                    }
                    inBuf.clear();
                    int read = extractorExhausted ? -1 : opened.extractor.readSampleData(inBuf, 0);
                    if (read < 0) {
                        decoder.queueInputBuffer(inIdx, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                        extractorEosSent = true;
                    } else {
                        long pts = opened.extractor.getSampleTime();
                        decoder.queueInputBuffer(inIdx, 0, read, Math.max(0, pts), 0);
                        if (!opened.extractor.advance()) {
                            extractorExhausted = true;
                        }
                    }
                }

                // 2. 非阻塞批量排空解码器输出并喂给 AAC 编码器
                while (!decoderEos) {
                    int outIdx = decoder.dequeueOutputBuffer(decInfo, 0);
                    if (outIdx == MediaCodec.INFO_TRY_AGAIN_LATER) {
                        break;
                    }
                    progressed = true;
                    if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                        MediaFormat df = decoder.getOutputFormat();
                        if (df.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
                            srcSampleRate = df.getInteger(MediaFormat.KEY_SAMPLE_RATE);
                        }
                        if (df.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
                            srcChannels = df.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
                        }
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                                && df.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
                            srcPcmEncoding = df.getInteger(MediaFormat.KEY_PCM_ENCODING);
                        }
                    } else if (outIdx >= 0) {
                        if (encoder == null) {
                            MediaFormat df = decoder.getOutputFormat();
                            if (df.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
                                srcSampleRate = df.getInteger(MediaFormat.KEY_SAMPLE_RATE);
                            }
                            if (df.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
                                srcChannels = df.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
                            }
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                                    && df.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
                                srcPcmEncoding = df.getInteger(MediaFormat.KEY_PCM_ENCODING);
                            }
                            downsampleStep = srcSampleRate > 48000
                                    ? (int) Math.ceil(srcSampleRate / 48000.0)
                                    : 1;
                            dstSampleRate = Math.max(8000, srcSampleRate / downsampleStep);
                            dstChannels = Math.min(2, Math.max(1, srcChannels));
                            adtsParams[0] = getAdtsSampleRateIndex(dstSampleRate);
                            adtsParams[1] = dstChannels;

                            MediaFormat encFmt = MediaFormat.createAudioFormat(
                                    MediaFormat.MIMETYPE_AUDIO_AAC, dstSampleRate, dstChannels);
                            encFmt.setInteger(MediaFormat.KEY_BIT_RATE, 256_000);
                            encFmt.setInteger(MediaFormat.KEY_AAC_PROFILE,
                                    MediaCodecInfo.CodecProfileLevel.AACObjectLC);
                            encFmt.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 256 * 1024);

                            encoder = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC);
                            encoder.configure(encFmt, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
                            encoder.start();
                        }

                        ByteBuffer decBuf = decoder.getOutputBuffer(outIdx);
                        if (decBuf != null && decInfo.size > 0
                                && (decInfo.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0) {
                            decBuf.position(decInfo.offset);
                            decBuf.limit(decInfo.offset + decInfo.size);
                            byte[] pcm16 = convertToPcm16(decBuf, decInfo.size, srcChannels, dstChannels,
                                    srcPcmEncoding, downsampleStep);
                            int offset = 0;
                            while (offset < pcm16.length) {
                                int encInIdx = encoder.dequeueInputBuffer(0);
                                if (encInIdx >= 0) {
                                    ByteBuffer encInBuf = encoder.getInputBuffer(encInIdx);
                                    if (encInBuf != null) {
                                        encInBuf.clear();
                                        int frameBytes = dstChannels * 2;
                                        int chunk = Math.min(encInBuf.remaining(), pcm16.length - offset);
                                        if (chunk >= frameBytes) {
                                            chunk -= chunk % frameBytes;
                                        }
                                        if (chunk <= 0) {
                                            encoder.queueInputBuffer(encInIdx, 0, 0, 0, 0);
                                            break;
                                        }
                                        encInBuf.put(pcm16, offset, chunk);
                                        long ptsUs = (totalSamplesOut * 1_000_000L) / dstSampleRate;
                                        encoder.queueInputBuffer(encInIdx, 0, chunk, ptsUs, 0);
                                        offset += chunk;
                                        totalSamplesOut += chunk / frameBytes;
                                    }
                                } else {
                                    int[] drainRes = drainAacEncoderToAdts(
                                            encoder, adtsOut, encInfo, target,
                                            adtsParams, writtenBytes, headerBuf, frameScratch);
                                    if (drainRes[0] != 0) encoderEos = true;
                                    if (drainRes[1] != 0) {
                                        if (firstFrameLoggedAt == 0L && writtenBytes[0] > 0) {
                                            firstFrameLoggedAt = System.currentTimeMillis() - t0;
                                        }
                                    } else {
                                        try { Thread.sleep(1); } catch (InterruptedException ignored) {}
                                    }
                                }
                            }
                        }

                        boolean isEos = (decInfo.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0;
                        decoder.releaseOutputBuffer(outIdx, false);
                        if (isEos) {
                            decoderEos = true;
                            if (encoder == null) {
                                encoderEos = true;
                            } else {
                                boolean eosQueued = false;
                                while (!eosQueued && !encoderEos) {
                                    int encInIdx = encoder.dequeueInputBuffer(5_000);
                                    if (encInIdx >= 0) {
                                        long ptsUs = (totalSamplesOut * 1_000_000L) / Math.max(1, dstSampleRate);
                                        encoder.queueInputBuffer(encInIdx, 0, 0, ptsUs,
                                                MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                                        eosQueued = true;
                                    } else {
                                        int[] drainRes = drainAacEncoderToAdts(
                                                encoder, adtsOut, encInfo, target,
                                                adtsParams, writtenBytes, headerBuf, frameScratch);
                                        if (drainRes[0] != 0) encoderEos = true;
                                    }
                                }
                            }
                        }
                    }
                }

                // 3. 持续抽取编码器输出并即时刷新给正在等待的 HTTP 响应流
                if (encoder != null && !encoderEos) {
                    int[] drainRes = drainAacEncoderToAdts(
                            encoder, adtsOut, encInfo, target,
                            adtsParams, writtenBytes, headerBuf, frameScratch);
                    if (drainRes[0] != 0) encoderEos = true;
                    if (drainRes[1] != 0) {
                        progressed = true;
                        if (firstFrameLoggedAt == 0L && writtenBytes[0] > 0) {
                            firstFrameLoggedAt = System.currentTimeMillis() - t0;
                        }
                    }
                }

                if (!progressed && !encoderEos) {
                    try { Thread.sleep(1); } catch (InterruptedException ignored) {}
                }
            }

            adtsOut.flush();
            adtsOut.close();
            adtsOut = null;

            if (writtenBytes[0] <= 0 || !aacOut.exists() || aacOut.length() == 0) {
                Log.w(TAG, "FLAC streaming transcode produced empty output");
                return;
            }

            completed = true;
            if (target.startRatio <= 0.005 || target.startTimeMs > 0) {
                transcodedFlacCache.put(buildFlacCacheKey(target), aacOut);
            }
            Log.i(TAG, "FLAC stream transcode done: " + srcSampleRate + "Hz/" + srcChannels + "ch -> "
                    + dstSampleRate + "Hz/" + dstChannels + "ch adts len=" + aacOut.length()
                    + " firstFrameMs=" + firstFrameLoggedAt
                    + " totalMs=" + (System.currentTimeMillis() - t0));
        } catch (Exception e) {
            Log.e(TAG, "FLAC stream transcode failed", e);
        } finally {
            try { if (adtsOut != null) adtsOut.close(); } catch (Exception ignored) {}
            try { if (decoder != null) { decoder.stop(); decoder.release(); } } catch (Exception ignored) {}
            try { if (encoder != null) { encoder.stop(); encoder.release(); } } catch (Exception ignored) {}
            if (opened != null) {
                try { opened.extractor.release(); } catch (Exception ignored) {}
                if (opened.tempSource != null && opened.tempSource.exists()) opened.tempSource.delete();
            }
            synchronized (target.streamLock) {
                if (completed) {
                    target.streamReadyBytes = aacOut.length();
                    target.streamFinished = true;
                } else {
                    target.streamFailed = true;
                    if (aacOut != null && aacOut.exists() && writtenBytes[0] == 0) {
                        //noinspection ResultOfMethodCallIgnored
                        aacOut.delete();
                    }
                }
                target.processing = false;
                target.streamLock.notifyAll();
            }
        }
    }

    private Response serveFlacTranscodedStream(StreamTarget target, IHTTPSession session) throws IOException {
        ensureFlacStreamStarted(target);

        long requestedStart = parseRangeStart(session.getHeaders().get("range"));
        long minWaitBytes = requestedStart > 0 ? requestedStart + 1 : 2048L;
        long deadline = System.currentTimeMillis() + 8_000L;
        synchronized (target.streamLock) {
            while (!target.streamFinished && !target.streamFailed
                    && target.streamReadyBytes < minWaitBytes
                    && System.currentTimeMillis() < deadline) {
                try {
                    target.streamLock.wait(100);
                } catch (InterruptedException ignored) {
                    break;
                }
            }
        }

        File file = target.streamFile;
        if (file == null || (target.streamFailed && target.streamReadyBytes == 0)) {
            return null;
        }
        if (target.streamFinished && file.exists() && file.length() > 0) {
            Log.i(TAG, "Serve cached/finished flac->aac: len=" + file.length()
                    + " startMs=" + target.startTimeMs);
            return serveFileRange(file, "audio/aac", session);
        }
        if (Method.HEAD.equals(session.getMethod())) {
            Response head = newFixedLengthResponse(Response.Status.OK, "audio/aac", "");
            head.addHeader("Accept-Ranges", "none");
            return head;
        }
        long startOffset = Math.max(0L, requestedStart);
        if (startOffset > 0 && target.streamFinished && startOffset >= target.streamReadyBytes) {
            Response err = newFixedLengthResponse(Response.Status.RANGE_NOT_SATISFIABLE, "text/plain", "");
            err.addHeader("Content-Range", "bytes */" + target.streamReadyBytes);
            return err;
        }
        Log.i(TAG, "Serve live streaming flac->aac: readyBytes=" + target.streamReadyBytes
                + " startOffset=" + startOffset + " startMs=" + target.startTimeMs);
        Response resp = newChunkedResponse(
                Response.Status.OK,
                "audio/aac",
                new GrowingFileInputStream(target, file, startOffset)
        );
        resp.addHeader("Accept-Ranges", "none");
        return resp;
    }

    private static long parseRangeStart(String rangeHeader) {
        if (rangeHeader == null || !rangeHeader.startsWith("bytes=")) {
            return 0L;
        }
        String spec = rangeHeader.substring("bytes=".length()).trim();
        int dash = spec.indexOf('-');
        if (dash <= 0) {
            return 0L;
        }
        try {
            return Math.max(0L, Long.parseLong(spec.substring(0, dash).trim()));
        } catch (NumberFormatException ignored) {
            return 0L;
        }
    }

    private static int getAdtsSampleRateIndex(int sampleRate) {
        int[] rates = {
                96000, 88200, 64000, 48000, 44100, 32000,
                24000, 22050, 16000, 12000, 11025, 8000, 7350
        };
        for (int i = 0; i < rates.length; i++) {
            if (rates[i] == sampleRate) return i;
        }
        return 4;
    }

    private static void writeAdtsHeader(byte[] header, int packetLen, int sampleRateIdx, int channels) {
        int profile = 2; // AAC-LC
        int chanCfg = Math.min(7, Math.max(1, channels));
        header[0] = (byte) 0xFF;
        header[1] = (byte) 0xF1; // MPEG-4 ADTS, no CRC
        header[2] = (byte) (((profile - 1) << 6) | (sampleRateIdx << 2) | (chanCfg >> 2));
        header[3] = (byte) (((chanCfg & 3) << 6) | (packetLen >> 11));
        header[4] = (byte) ((packetLen & 0x7FF) >> 3);
        header[5] = (byte) (((packetLen & 7) << 5) | 0x1F);
        header[6] = (byte) 0xFC;
    }

    private static int[] drainAacEncoderToAdts(
            MediaCodec encoder,
            OutputStream adtsOut,
            MediaCodec.BufferInfo encInfo,
            StreamTarget target,
            int[] adtsParams,
            long[] writtenBytes,
            byte[] headerBuf,
            byte[] frameScratch
    ) throws IOException {
        boolean eos = false;
        boolean drained = false;
        while (true) {
            int outIdx = encoder.dequeueOutputBuffer(encInfo, 0);
            if (outIdx == MediaCodec.INFO_TRY_AGAIN_LATER) {
                break;
            } else if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                drained = true;
                MediaFormat of = encoder.getOutputFormat();
                if (of.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
                    adtsParams[0] = getAdtsSampleRateIndex(of.getInteger(MediaFormat.KEY_SAMPLE_RATE));
                }
                if (of.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
                    adtsParams[1] = Math.min(7, Math.max(1, of.getInteger(MediaFormat.KEY_CHANNEL_COUNT)));
                }
            } else if (outIdx >= 0) {
                drained = true;
                ByteBuffer encBuf = encoder.getOutputBuffer(outIdx);
                if (encBuf != null
                        && encInfo.size > 0
                        && (encInfo.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0) {
                    int size = encInfo.size;
                    byte[] payload = size <= frameScratch.length ? frameScratch : new byte[size];
                    encBuf.position(encInfo.offset);
                    encBuf.get(payload, 0, size);
                    writeAdtsHeader(headerBuf, 7 + size, adtsParams[0], adtsParams[1]);
                    adtsOut.write(headerBuf, 0, 7);
                    adtsOut.write(payload, 0, size);
                    writtenBytes[0] += 7L + size;
                }
                boolean isEos = (encInfo.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0;
                encoder.releaseOutputBuffer(outIdx, false);
                if (isEos) {
                    eos = true;
                    break;
                }
            }
        }
        if (drained || eos) {
            adtsOut.flush();
            synchronized (target.streamLock) {
                target.streamReadyBytes = writtenBytes[0];
                target.streamLock.notifyAll();
            }
        }
        return new int[]{eos ? 1 : 0, drained ? 1 : 0};
    }

    /**
     * 跟随正在写入中的转码文件流式读取：有已刷盘字节就立刻返回，
     * 追上写指针时短等生产者唤醒，直到转码完成返回 EOF。
     */
    private static final class GrowingFileInputStream extends InputStream {
        private final StreamTarget target;
        private final RandomAccessFile raf;
        private long pos;

        GrowingFileInputStream(StreamTarget target, File file, long startOffset) throws IOException {
            this.target = target;
            this.raf = new RandomAccessFile(file, "r");
            this.pos = Math.max(0L, startOffset);
            if (this.pos > 0) {
                this.raf.seek(this.pos);
            }
        }

        @Override
        public int read() throws IOException {
            byte[] one = new byte[1];
            int n = read(one, 0, 1);
            return n == -1 ? -1 : (one[0] & 0xFF);
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            if (len <= 0) return 0;
            long waitDeadline = System.currentTimeMillis() + 15_000L;
            while (true) {
                long available = target.streamReadyBytes - pos;
                if (available > 0) {
                    int toRead = (int) Math.min(len, Math.min(available, 32 * 1024));
                    int n = raf.read(b, off, toRead);
                    if (n > 0) {
                        pos += n;
                        return n;
                    }
                }
                if (target.streamFinished || target.streamFailed) {
                    if (pos < target.streamReadyBytes) {
                        continue;
                    }
                    return -1;
                }
                if (System.currentTimeMillis() >= waitDeadline) {
                    return -1;
                }
                synchronized (target.streamLock) {
                    if (target.streamReadyBytes <= pos && !target.streamFinished && !target.streamFailed) {
                        try {
                            target.streamLock.wait(200);
                        } catch (InterruptedException ignored) {
                            return -1;
                        }
                    }
                }
            }
        }

        @Override
        public void close() throws IOException {
            raf.close();
        }
    }

    private static byte[] convertToPcm16(
            ByteBuffer src,
            int byteSize,
            int srcChannels,
            int dstChannels,
            int pcmEncoding,
            int downsampleStep
    ) {
        if (pcmEncoding == AudioFormat.ENCODING_PCM_16BIT
                && srcChannels == dstChannels
                && downsampleStep <= 1) {
            byte[] direct = new byte[byteSize];
            src.get(direct);
            return direct;
        }
        int bytesPerSample;
        if (pcmEncoding == AudioFormat.ENCODING_PCM_FLOAT || pcmEncoding == AudioFormat.ENCODING_PCM_32BIT) {
            bytesPerSample = 4;
        } else if (pcmEncoding == AudioFormat.ENCODING_PCM_8BIT) {
            bytesPerSample = 1;
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && pcmEncoding == AudioFormat.ENCODING_PCM_24BIT_PACKED) {
            bytesPerSample = 3;
        } else {
            bytesPerSample = 2;
        }
        int srcFrameBytes = Math.max(1, srcChannels * bytesPerSample);
        int totalFrames = byteSize / srcFrameBytes;
        int step = Math.max(1, downsampleStep);
        int outFrames = (totalFrames + step - 1) / step;
        byte[] out = new byte[outFrames * dstChannels * 2];
        ByteBuffer leSrc = src.slice().order(ByteOrder.LITTLE_ENDIAN);
        int outPos = 0;

        for (int f = 0; f < totalFrames; f += step) {
            int frameBase = f * srcFrameBytes;
            for (int ch = 0; ch < dstChannels; ch++) {
                int sampleOffset = frameBase + Math.min(ch, srcChannels - 1) * bytesPerSample;
                short s16;
                if (pcmEncoding == AudioFormat.ENCODING_PCM_FLOAT) {
                    float v = leSrc.getFloat(sampleOffset);
                    int scaled = Math.round(Math.max(-1.0f, Math.min(1.0f, v)) * 32767.0f);
                    s16 = (short) Math.max(-32768, Math.min(32767, scaled));
                } else if (pcmEncoding == AudioFormat.ENCODING_PCM_32BIT) {
                    s16 = (short) (leSrc.getInt(sampleOffset) >> 16);
                } else if (bytesPerSample == 3) {
                    int b0 = leSrc.get(sampleOffset) & 0xFF;
                    int b1 = leSrc.get(sampleOffset + 1) & 0xFF;
                    int b2 = leSrc.get(sampleOffset + 2);
                    int v24 = (b2 << 16) | (b1 << 8) | b0;
                    s16 = (short) (v24 >> 8);
                } else if (pcmEncoding == AudioFormat.ENCODING_PCM_8BIT) {
                    int u8 = leSrc.get(sampleOffset) & 0xFF;
                    s16 = (short) ((u8 - 128) << 8);
                } else {
                    s16 = leSrc.getShort(sampleOffset);
                }
                out[outPos++] = (byte) (s16 & 0xFF);
                out[outPos++] = (byte) ((s16 >>> 8) & 0xFF);
            }
        }
        return outPos == out.length ? out : Arrays.copyOf(out, outPos);
    }

    private File remuxDir() {
        File dir = new File(appContext.getCacheDir(), "cast_remux");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private void cleanupOldRemuxFiles(File dir) {
        try {
            File[] files = dir.listFiles();
            if (files == null) return;
            long cutoff = System.currentTimeMillis() - 6L * 3600_000L;
            for (File f : files) {
                if (f.isFile() && f.lastModified() < cutoff) {
                    //noinspection ResultOfMethodCallIgnored
                    f.delete();
                }
            }
        } catch (Exception ignored) {
        }
    }

    private void downloadToFile(String urlStr, Map<String, String> headers, File dest) throws IOException {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setRequestMethod("GET");
            conn.setInstanceFollowRedirects(true);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(30000);
            conn.setRequestProperty("User-Agent", DEFAULT_UA);
            if (headers != null) {
                for (Map.Entry<String, String> entry : headers.entrySet()) {
                    conn.setRequestProperty(entry.getKey(), entry.getValue());
                }
            }
            conn.connect();
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) throw new IOException("Download failed HTTP " + code);
            try (InputStream in = conn.getInputStream();
                 FileOutputStream out = new FileOutputStream(dest)) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            }
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private Response serveFileRange(File file, String mime, IHTTPSession session) throws IOException {
        long totalLength = file.length();
        if (totalLength <= 0) {
            return newFixedLengthResponse(Response.Status.NOT_FOUND, "text/plain", "Empty stream");
        }
        String rangeHeader = session.getHeaders().get("range");
        boolean hasRange = rangeHeader != null && rangeHeader.startsWith("bytes=");
        long start = 0;
        long end = totalLength - 1;
        if (hasRange) {
            String rangeSpec = rangeHeader.substring("bytes=".length()).trim();
            int dashIdx = rangeSpec.indexOf('-');
            if (dashIdx >= 0) {
                String startStr = rangeSpec.substring(0, dashIdx).trim();
                String endStr = rangeSpec.substring(dashIdx + 1).trim();
                try {
                    if (!startStr.isEmpty()) start = Long.parseLong(startStr);
                    else if (!endStr.isEmpty()) start = Math.max(0, totalLength - Long.parseLong(endStr));
                    if (!endStr.isEmpty() && !startStr.isEmpty()) {
                        end = Math.min(totalLength - 1, Long.parseLong(endStr));
                    }
                } catch (NumberFormatException ignored) {
                }
            }
            if (start < 0 || start >= totalLength || end < start) {
                Response err = newFixedLengthResponse(Response.Status.RANGE_NOT_SATISFIABLE, "text/plain", "");
                err.addHeader("Content-Range", "bytes */" + totalLength);
                return err;
            }
        } else {
            start = 0;
            end = totalLength - 1;
        }

        long contentLength = end - start + 1;
        long finalStart = start;
        long finalEnd = end;
        if (Method.HEAD.equals(session.getMethod())) {
            Response head = newFixedLengthResponse(
                    hasRange ? Response.Status.PARTIAL_CONTENT : Response.Status.OK, mime, "");
            head.addHeader("Content-Length", String.valueOf(contentLength));
            head.addHeader("Accept-Ranges", "bytes");
            if (hasRange) {
                head.addHeader("Content-Range", "bytes " + finalStart + "-" + finalEnd + "/" + totalLength);
            }
            return head;
        }

        FileInputStream fis = new FileInputStream(file);
        try {
            skipFully(fis, finalStart);
        } catch (IOException e) {
            try { fis.close(); } catch (IOException ignored) {}
            throw e;
        }
        InputStream bounded = new BoundedInputStream(fis, contentLength);
        Response response = newFixedLengthResponse(
                hasRange ? Response.Status.PARTIAL_CONTENT : Response.Status.OK,
                mime,
                bounded,
                contentLength
        );
        response.addHeader("Accept-Ranges", "bytes");
        if (hasRange) {
            response.addHeader("Content-Range", "bytes " + finalStart + "-" + finalEnd + "/" + totalLength);
        }
        response.addHeader("Access-Control-Allow-Origin", "*");
        return response;
    }

    /**
     * 把 MediaMuxer 默认写出的 [ftyp, mdat, moov] 重排为 [ftyp, moov, mdat]（faststart），
     * 同时修正 moov 里所有 stco/co64 的 chunk 字节偏移。
     * 小爱音箱对 M4A 只发顺序请求、不回头取尾部 moov，不前置会播不了。
     */
    private static boolean tryFaststart(File in, File out) {
        try {
            if (in.length() > 64L * 1024 * 1024) return false;
            byte[] data = readAllBytes(in);
            List<int[]> boxes = new ArrayList<>(); // {start, size, headerSize} plus type separately
            List<String> types = new ArrayList<>();
            int pos = 0;
            while (pos + 8 <= data.length) {
                long size = readU32(data, pos);
                int header = 8;
                if (size == 1) {
                    if (pos + 16 > data.length) break;
                    size = readU64(data, pos + 8);
                    header = 16;
                } else if (size == 0) {
                    size = data.length - pos;
                }
                if (size < header || pos + size > data.length) break;
                String type = new String(data, pos + 4, 4, StandardCharsets.ISO_8859_1);
                boxes.add(new int[]{pos, (int) size, header});
                types.add(type);
                pos += (int) size;
            }
            int ftypIdx = -1, moovIdx = -1, mdatIdx = -1;
            int mdatCount = 0;
            for (int i = 0; i < types.size(); i++) {
                String t = types.get(i);
                if ("ftyp".equals(t) && ftypIdx < 0) ftypIdx = i;
                else if ("moov".equals(t) && moovIdx < 0) moovIdx = i;
                else if ("mdat".equals(t)) {
                    if (mdatIdx < 0) mdatIdx = i;
                    mdatCount++;
                }
            }
            if (moovIdx < 0 || mdatIdx < 0 || mdatCount != 1) return false;

            // 新顺序：ftyp（若有）, moov, 其它非 mdat 盒, mdat
            List<Integer> order = new ArrayList<>();
            if (ftypIdx >= 0) order.add(ftypIdx);
            order.add(moovIdx);
            for (int i = 0; i < boxes.size(); i++) {
                if (i == ftypIdx || i == moovIdx || i == mdatIdx) continue;
                order.add(i);
            }
            order.add(mdatIdx);

            int[] mdatBox = boxes.get(mdatIdx);
            long mdatPayloadLen = (long) mdatBox[1] - mdatBox[2];
            if (mdatPayloadLen + 8 > 0xFFFFFFFFL) return false; // 不支持 >4GB 的 mdat
            long newMdatStart = 0;
            for (int idx : order) {
                if (idx == mdatIdx) break;
                newMdatStart += boxes.get(idx)[1];
            }
            long newMdatDataOffset = newMdatStart + 8;
            long origMdatDataOffset = mdatBox[0] + mdatBox[2];
            long delta = newMdatDataOffset - origMdatDataOffset;

            // 复制 moov 并修正 stco/co64
            int[] moovBox = boxes.get(moovIdx);
            byte[] moovData = Arrays.copyOfRange(data, moovBox[0], moovBox[0] + moovBox[1]);
            if (!patchChunkOffsets(moovData, 0, moovData.length, delta)) return false;

            ByteArrayOutputStream bos = new ByteArrayOutputStream(data.length);
            for (int idx : order) {
                if (idx == moovIdx) {
                    bos.write(moovData);
                    continue;
                }
                if (idx == mdatIdx) {
                    int[] mb = boxes.get(idx);
                    int payloadStart = mb[0] + mb[2];
                    byte[] header = new byte[8];
                    writeU32(header, 0, (long) mdatPayloadLen + 8);
                    header[4] = 'm'; header[5] = 'd'; header[6] = 'a'; header[7] = 't';
                    bos.write(header);
                    bos.write(data, payloadStart, (int) mdatPayloadLen);
                    continue;
                }
                int[] b = boxes.get(idx);
                bos.write(data, b[0], b[1]);
            }
            byte[] result = bos.toByteArray();
            try (FileOutputStream fos = new FileOutputStream(out)) {
                fos.write(result);
            }
            return true;
        } catch (Exception e) {
            Log.w(TAG, "M4A faststart failed: " + e.getMessage());
            return false;
        }
    }

    private static boolean patchChunkOffsets(byte[] buf, int start, int end, long delta) {
        int pos = start;
        while (pos + 8 <= end) {
            long size = readU32(buf, pos);
            int header = 8;
            if (size == 1) {
                if (pos + 16 > end) return false;
                size = readU64(buf, pos + 8);
                header = 16;
            } else if (size == 0) {
                size = end - pos;
            }
            if (size < header || pos + size > end) return false;
            String type = new String(buf, pos + 4, 4, StandardCharsets.ISO_8859_1);
            int payload = pos + header;
            int payloadEnd = (int) (pos + size);
            if ("stco".equals(type) || "co64".equals(type)) {
                if (payload + 8 > payloadEnd) return false;
                long count = readU32(buf, payload + 4);
                int entryPos = payload + 8;
                int entrySize = "co64".equals(type) ? 8 : 4;
                if (count > 0 && entryPos + count * entrySize > payloadEnd) return false;
                for (int i = 0; i < count; i++, entryPos += entrySize) {
                    if (entrySize == 4) {
                        long v = readU32(buf, entryPos) + delta;
                        if (v < 0 || v > 0xFFFFFFFFL) return false;
                        writeU32(buf, entryPos, v);
                    } else {
                        long v = readU64(buf, entryPos) + delta;
                        writeU64(buf, entryPos, v);
                    }
                }
            } else if ("moov".equals(type) || "trak".equals(type) || "mdia".equals(type)
                    || "minf".equals(type) || "stbl".equals(type) || "edts".equals(type)
                    || "udta".equals(type)) {
                if (!patchChunkOffsets(buf, payload, payloadEnd, delta)) return false;
            }
            pos = payloadEnd;
        }
        return true;
    }

    private static byte[] readAllBytes(File file) throws IOException {
        try (FileInputStream in = new FileInputStream(file);
             ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }

    private static long readU32(byte[] b, int off) {
        return ((long) (b[off] & 0xFF) << 24)
                | ((long) (b[off + 1] & 0xFF) << 16)
                | ((long) (b[off + 2] & 0xFF) << 8)
                | (long) (b[off + 3] & 0xFF);
    }

    private static long readU64(byte[] b, int off) {
        return (readU32(b, off) << 32) | readU32(b, off + 4);
    }

    private static void writeU32(byte[] b, int off, long v) {
        b[off] = (byte) ((v >>> 24) & 0xFF);
        b[off + 1] = (byte) ((v >>> 16) & 0xFF);
        b[off + 2] = (byte) ((v >>> 8) & 0xFF);
        b[off + 3] = (byte) (v & 0xFF);
    }

    private static void writeU64(byte[] b, int off, long v) {
        writeU32(b, off, (v >>> 32) & 0xFFFFFFFFL);
        writeU32(b, off + 4, v & 0xFFFFFFFFL);
    }

    public static String guessExtension(String url, String mimeType, boolean transcodeFlac) {
        String ext = guessExtension(url, mimeType);
        if (transcodeFlac && ".flac".equals(ext)) {
            return ".aac";
        }
        return ext;
    }

    public static String guessExtension(String url, String mimeType) {
        String lowerMime = mimeType != null ? mimeType.toLowerCase() : "";
        if (lowerMime.contains("flac")) return ".flac";
        if (lowerMime.contains("mp4") || lowerMime.contains("m4a")) return ".m4a";
        if (lowerMime.contains("aac")) return ".aac";
        if (lowerMime.contains("wav")) return ".wav";
        if (lowerMime.contains("ogg")) return ".ogg";
        if (lowerMime.contains("mpeg") || lowerMime.contains("mp3")) return ".mp3";

        String lowerUrl = url != null ? url.toLowerCase() : "";
        int queryIdx = lowerUrl.indexOf('?');
        String pathOnly = queryIdx >= 0 ? lowerUrl.substring(0, queryIdx) : lowerUrl;
        if (pathOnly.endsWith(".flac") || lowerUrl.contains("format=flac") || lowerUrl.contains("format$flac")) return ".flac";
        if (pathOnly.endsWith(".m4a") || pathOnly.endsWith(".mp4")) return ".m4a";
        if (pathOnly.endsWith(".wav")) return ".wav";
        if (pathOnly.endsWith(".ogg")) return ".ogg";
        if (pathOnly.endsWith(".aac")) return ".aac";
        return ".mp3";
    }

    private static String guessMimeType(String url) {
        String ext = guessExtension(url, null);
        switch (ext) {
            case ".flac": return "audio/flac";
            case ".m4a": return "audio/mp4";
            case ".wav": return "audio/wav";
            case ".ogg": return "audio/ogg";
            case ".aac": return "audio/aac";
            default: return "audio/mpeg";
        }
    }

    private static class BoundedInputStream extends InputStream {
        private final InputStream in;
        private long remaining;

        BoundedInputStream(InputStream in, long limit) {
            this.in = in;
            this.remaining = limit;
        }

        @Override
        public int read() throws IOException {
            if (remaining <= 0) return -1;
            int b = in.read();
            if (b != -1) remaining--;
            return b;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            if (remaining <= 0) return -1;
            int toRead = (int) Math.min(len, remaining);
            int read = in.read(b, off, toRead);
            if (read > 0) remaining -= read;
            return read;
        }

        @Override
        public void close() throws IOException {
            in.close();
        }
    }

    private static boolean isExcludedInterfaceName(String lowerName) {
        return lowerName.startsWith("tun")
                || lowerName.startsWith("tap")
                || lowerName.startsWith("ppp")
                || lowerName.startsWith("wg")
                || lowerName.startsWith("utun")
                || lowerName.startsWith("ipsec")
                || lowerName.startsWith("rmnet")
                || lowerName.startsWith("ccmni")
                || lowerName.startsWith("p2p")
                || lowerName.startsWith("dummy")
                || lowerName.startsWith("v4-");
    }

    private static boolean isVpnInterfaceName(String lowerName) {
        return lowerName.startsWith("tun")
                || lowerName.startsWith("tap")
                || lowerName.startsWith("ppp")
                || lowerName.startsWith("wg")
                || lowerName.startsWith("utun");
    }

    /**
     * 检测手机当前是否开启了 VPN 代理网络
     */
    public static boolean isVpnActive(Context context) {
        if (context != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                ConnectivityManager cm = (ConnectivityManager) context.getApplicationContext()
                        .getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm != null) {
                    Network active = cm.getActiveNetwork();
                    if (active != null) {
                        NetworkCapabilities caps = cm.getNetworkCapabilities(active);
                        if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
                            return true;
                        }
                    }
                    Network[] all = cm.getAllNetworks();
                    if (all != null) {
                        for (Network net : all) {
                            if (net == null) continue;
                            NetworkCapabilities caps = cm.getNetworkCapabilities(net);
                            if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
                                return true;
                            }
                        }
                    }
                }
            } catch (Exception ignored) {
            }
        }
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                NetworkInterface iface = interfaces.nextElement();
                if (!iface.isUp() || iface.isLoopback()) continue;
                String name = iface.getName().toLowerCase();
                if (isVpnInterfaceName(name)) {
                    return true;
                }
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    /**
     * 获取手机当前局域网 IPv4 地址（优先 Wi-Fi 接口 wlan*，排除 VPN/蜂窝虚拟接口）
     */
    public static String getLanIpAddress() {
        String wiredIp = null;
        String fallbackIp = null;
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                NetworkInterface iface = interfaces.nextElement();
                if (!iface.isUp() || iface.isLoopback() || iface.isVirtual()) continue;
                String name = iface.getName().toLowerCase();
                if (isExcludedInterfaceName(name)) continue;
                boolean isWifi = name.startsWith("wlan");
                boolean isWired = name.startsWith("eth") || name.startsWith("en");

                Enumeration<InetAddress> addrs = iface.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress addr = addrs.nextElement();
                    if (!(addr instanceof Inet4Address) || addr.isLoopbackAddress()) continue;
                    String ip = addr.getHostAddress();
                    if (ip == null) continue;
                    if (isWifi) {
                        return ip;
                    }
                    if (wiredIp == null && isWired && addr.isSiteLocalAddress()) {
                        wiredIp = ip;
                    } else if (fallbackIp == null && addr.isSiteLocalAddress()) {
                        fallbackIp = ip;
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return wiredIp != null ? wiredIp : fallbackIp;
    }
}
