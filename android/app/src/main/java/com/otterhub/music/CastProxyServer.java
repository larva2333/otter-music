package com.otterhub.music;

import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.content.ContentResolver;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.PushbackInputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.URL;
import java.nio.ByteBuffer;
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
        /** 按 startTimeMs 裁剪并重封装后的本地 M4A 缓存（懒生成） */
        public volatile File remuxedFile;
        public volatile boolean remuxAttempted;
        public final Object remuxLock = new Object();

        public StreamTarget(String url, Map<String, String> headers, String mimeType, double startRatio, double startTimeMs) {
            this.url = url;
            this.headers = headers;
            this.mimeType = mimeType;
            this.startRatio = Math.max(0.0, Math.min(0.98, startRatio));
            this.startTimeMs = startTimeMs;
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

    public String registerTarget(String url, Map<String, String> headers, String mimeType, double startRatio, double startTimeMs) {
        String id = UUID.randomUUID().toString().replace("-", "").substring(0, 16);
        StreamTarget target = new StreamTarget(url, headers, mimeType, startRatio, startTimeMs);
        targets.put(id, target);
        if (startRatio > 0.005
                && (url.startsWith("http://") || url.startsWith("https://"))
                && ".mp3".equals(guessExtension(url, mimeType))) {
            // 注册后立刻后台预热远端布局：等音箱真正来拉流（几百毫秒后）时直接命中缓存，
            // 把探测耗时藏在小爱云端下发播放指令的往返里
            Thread warmup = new Thread(() -> resolveRemoteMp3Layout(target), "CastProxyLayoutWarmup");
            warmup.setDaemon(true);
            warmup.start();
        }
        return id;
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

        Log.i(TAG, "Incoming request: " + session.getMethod() + " " + uri + " (id=" + id + ")"
                + " from " + session.getRemoteIpAddress()
                + " range=" + session.getHeaders().get("range"));

        try {
            String ext = guessExtension(target.url, target.mimeType);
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
            Log.e(TAG, "Cast proxy error for id=" + id, e);
            return newFixedLengthResponse(
                    Response.Status.INTERNAL_ERROR,
                    "text/plain",
                    "Cast proxy error: " + e.getMessage()
            );
        }
    }

    private boolean isLocalTarget(String url) {
        return url.startsWith("file://")
                || url.startsWith("content://")
                || url.startsWith("/");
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
            String path = rawUrl.startsWith("file://") ? Uri.parse(rawUrl).getPath() : rawUrl;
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
            long reqStart = 0;
            if (baseOffset > 0) {
                if (range != null && range.startsWith("bytes=")) {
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
                long virtualTotal = Math.max(1, remoteTotal - baseOffset);
                long virtualEnd = Math.min(virtualTotal - 1, reqStart + effectiveLength - 1);
                response.addHeader("Content-Range", "bytes " + reqStart + "-" + virtualEnd + "/" + virtualTotal);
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

    // ===================== M4A 起点裁剪（系统 MediaExtractor 重封装） =====================

    private File getRemuxedTarget(StreamTarget target) {
        synchronized (target.remuxLock) {
            if (target.remuxedFile != null && target.remuxedFile.exists()) {
                return target.remuxedFile;
            }
            if (target.remuxAttempted) return target.remuxedFile;
            target.remuxAttempted = true;

            MediaExtractor extractor = new MediaExtractor();
            File tempSource = null;
            File rawOut = null;
            File fastOut = null;
            MediaMuxer muxer = null;
            try {
                boolean opened = false;
                if (isLocalTarget(target.url)) {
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
                } else {
                    Map<String, String> hdrs = new HashMap<>();
                    if (target.headers != null) hdrs.putAll(target.headers);
                    try {
                        extractor.setDataSource(target.url, hdrs);
                        opened = true;
                    } catch (Exception directErr) {
                        // 部分直链（重定向/鉴权/冷门站点）MediaExtractor 不能直接连，
                        // 先落盘再交给它解封装
                        Log.w(TAG, "M4A extractor URL open failed, downloading: " + directErr.getMessage());
                        File dir = remuxDir();
                        tempSource = new File(dir, "src_" + System.nanoTime() + ".m4a");
                        downloadToFile(target.url, target.headers, tempSource);
                        extractor.release();
                        extractor = new MediaExtractor();
                        extractor.setDataSource(tempSource.getAbsolutePath());
                        opened = true;
                    }
                }
                if (!opened) return null;

                int audioTrack = -1;
                long durationUs = -1;
                for (int attempt = 0; attempt < 2 && audioTrack < 0; attempt++) {
                    if (attempt == 1) {
                        // 直连能打开但解析不出音轨（典型：服务器不支持 Range/分块流，媒体提取器无法定位 moov），
                        // 整段下载到缓存再让 MediaExtractor 按本地文件解析
                        if (isLocalTarget(target.url) || tempSource != null) break;
                        try {
                            File dir = remuxDir();
                            tempSource = new File(dir, "src_" + System.nanoTime() + ".m4a");
                            downloadToFile(target.url, target.headers, tempSource);
                            extractor.release();
                            extractor = new MediaExtractor();
                            extractor.setDataSource(tempSource.getAbsolutePath());
                        } catch (Exception dlErr) {
                            Log.w(TAG, "M4A download fallback failed: " + dlErr.getMessage());
                            break;
                        }
                    }
                    int trackCount = extractor.getTrackCount();
                    for (int i = 0; i < trackCount; i++) {
                        MediaFormat fmt = extractor.getTrackFormat(i);
                        String mime = fmt.getString(MediaFormat.KEY_MIME);
                        if (mime != null && mime.startsWith("audio/")) {
                            audioTrack = i;
                            if (fmt.containsKey(MediaFormat.KEY_DURATION)) {
                                durationUs = fmt.getLong(MediaFormat.KEY_DURATION);
                            }
                            break;
                        }
                    }
                }
                if (audioTrack < 0) {
                    Log.w(TAG, "M4A remux: no audio track");
                    return null;
                }

                long targetUs = target.startTimeMs > 0
                        ? Math.round(target.startTimeMs * 1000.0)
                        : (durationUs > 0 ? Math.round(durationUs * target.startRatio) : 0);
                if (durationUs > 0 && targetUs > durationUs - 500_000L) {
                    // 别跳到曲尾最后半秒（没内容可播）
                    targetUs = Math.max(0, durationUs - 500_000L);
                }

                extractor.selectTrack(audioTrack);
                extractor.seekTo(targetUs, MediaExtractor.SEEK_TO_CLOSEST_SYNC);
                MediaFormat outFormat = extractor.getTrackFormat(audioTrack);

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
                boolean started = true;
                while (true) {
                    int size = extractor.readSampleData(buffer, 0);
                    if (size < 0) break;
                    long sampleUs = extractor.getSampleTime();
                    if (sampleUs < 0) break;
                    if (firstSampleUs < 0) firstSampleUs = sampleUs;
                    info.offset = 0;
                    info.size = size;
                    info.presentationTimeUs = Math.max(0, sampleUs - firstSampleUs);
                    info.flags = (extractor.getSampleFlags() & MediaExtractor.SAMPLE_FLAG_SYNC) != 0
                            ? MediaCodec.BUFFER_FLAG_KEY_FRAME : 0;
                    muxer.writeSampleData(outTrack, buffer, info);
                    sampleCount++;
                    if (!extractor.advance()) break;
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
                try { if (muxer != null) muxer.release(); } catch (Exception ignored) {}
                try { extractor.release(); } catch (Exception ignored) {}
                if (tempSource != null && tempSource.exists()) tempSource.delete();
                if (rawOut != null && rawOut.exists() && rawOut != target.remuxedFile) rawOut.delete();
                if (fastOut != null && fastOut.exists() && fastOut != target.remuxedFile) fastOut.delete();
            }
        }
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

    /**
     * 获取手机当前局域网 IPv4 地址（优先 Wi-Fi 接口 wlan*）
     */
    public static String getLanIpAddress() {
        String fallbackIp = null;
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                NetworkInterface iface = interfaces.nextElement();
                if (!iface.isUp() || iface.isLoopback() || iface.isVirtual()) continue;
                String name = iface.getName().toLowerCase();
                boolean isWifi = name.startsWith("wlan");

                Enumeration<InetAddress> addrs = iface.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress addr = addrs.nextElement();
                    if (!(addr instanceof Inet4Address) || addr.isLoopbackAddress()) continue;
                    String ip = addr.getHostAddress();
                    if (ip == null) continue;
                    if (isWifi) {
                        return ip;
                    }
                    if (fallbackIp == null && addr.isSiteLocalAddress()) {
                        fallbackIp = ip;
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return fallbackIp;
    }
}
