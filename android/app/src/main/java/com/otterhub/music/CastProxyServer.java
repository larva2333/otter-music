package com.otterhub.music;

import android.content.ContentResolver;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.util.Log;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.PushbackInputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.URL;
import java.util.Collections;
import java.util.Enumeration;
import java.util.LinkedHashMap;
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
    private static final String DEFAULT_UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

    public static class StreamTarget {
        public final String url;
        public final Map<String, String> headers;
        public final String mimeType;
        public final double startRatio;

        public StreamTarget(String url, Map<String, String> headers, String mimeType, double startRatio) {
            this.url = url;
            this.headers = headers;
            this.mimeType = mimeType;
            this.startRatio = Math.max(0.0, Math.min(0.98, startRatio));
        }
    }

    private final Context appContext;
    private final Map<String, StreamTarget> targets = Collections.synchronizedMap(
            new LinkedHashMap<String, StreamTarget>(MAX_ENTRIES + 1, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, StreamTarget> eldest) {
                    return size() > MAX_ENTRIES;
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
        String id = UUID.randomUUID().toString().replace("-", "").substring(0, 16);
        targets.put(id, new StreamTarget(url, headers, mimeType, startRatio));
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
