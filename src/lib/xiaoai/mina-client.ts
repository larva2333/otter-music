import { CapacitorHttp } from "@capacitor/core";
import { forceHttps } from "@otter-music/shared";
import { IS_NATIVE } from "@/lib/api/config";
import { logger } from "@/lib/logger";
import {
  XiaoAi,
  isCastStreamStatusSupported,
  isXiaoAiSupported,
  type CastStreamStatusResult,
} from "@/plugins/xiaoai";
import {
  useXiaoAiStore,
  type XiaoAiAuth,
  type XiaoAiDevice,
} from "@/store/xiaoai-store";

/**
 * 需要走 player_play_music 接口的小爱音箱硬件型号列表（参考 MiService / xiaomusic）
 */
export const USE_PLAY_MUSIC_HARDWARE = new Set([
  "LX04",
  "LX05",
  "LX06",
  "L05B",
  "L05C",
  "L06",
  "L06A",
  "X08A",
  "X08C",
  "X08E",
  "X8S",
  "X8F",
  "X4B",
  "X10A",
  "OH2",
  "OH2P",
  "OH11",
  "QH2P",
  "X6A",
  "L15A",
  "L16A",
  "L17A",
]);

export interface XiaoAiPlayStatus {
  /** 0=stopped, 1=playing, 2=paused */
  status: number;
  volume?: number;
  positionMs?: number;
  durationMs?: number;
}

export interface XiaomiUserProfile {
  nickname?: string;
  avatarUrl?: string;
}

const XIAOMI_USERS_CARD_URL = "https://api.account.xiaomi.com/pass/usersCard";

/**
 * 通过小米公开用户卡片接口按数字 UID 获取昵称（miliaoNick）与头像（miliaoIcon）。
 * 不依赖 OAuth clientId；非数字加密 cUserId 或请求异常时安全返回 null。
 */
export async function fetchXiaomiUserProfile(
  userId: string
): Promise<XiaomiUserProfile | null> {
  const normalizedId = userId.trim();
  if (!/^\d+$/.test(normalizedId)) return null;

  const url = `${XIAOMI_USERS_CARD_URL}?ids=${encodeURIComponent(normalizedId)}`;
  try {
    let rawData: unknown;
    if (IS_NATIVE) {
      const res = await CapacitorHttp.get({
        url,
        connectTimeout: 8000,
        readTimeout: 8000,
      });
      if (res.status < 200 || res.status >= 300) return null;
      rawData = res.data;
    } else {
      const res = await fetch(url);
      if (!res.ok) return null;
      rawData = await res.json();
    }

    const parsed =
      typeof rawData === "string"
        ? JSON.parse(rawData.replace(/^&&&START&&&/, ""))
        : rawData;

    const item = (
      parsed as {
        code?: number;
        data?: {
          list?: Array<{
            miliaoNick?: string;
            aliasNick?: string;
            miliaoIcon?: string;
          }>;
        };
      } | null
    )?.data?.list?.[0];

    if (!item) return null;
    const nickname = (item.miliaoNick || item.aliasNick || "").trim();
    const avatarUrl = item.miliaoIcon ? forceHttps(item.miliaoIcon.trim()) : "";
    if (!nickname && !avatarUrl) return null;

    return {
      ...(nickname ? { nickname } : {}),
      ...(avatarUrl ? { avatarUrl } : {}),
    };
  } catch (err) {
    logger.warn("XiaoAiMina", "Failed to fetch Xiaomi user profile", err);
    return null;
  }
}

/**
 * 从 WebView 捕获的合并 Cookie 字符串中提取小米账号凭证
 */
export function parseXiaomiCookie(cookieStr: string): XiaoAiAuth | null {
  if (!cookieStr) return null;
  const map = new Map<string, string>();
  for (const part of cookieStr.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key && val && val.toUpperCase() !== "EXPIRED") {
      map.set(key, val);
    }
  }
  const userId = map.get("userId") || map.get("cUserId");
  const serviceToken = map.get("serviceToken");
  if (!userId || !serviceToken) return null;

  return {
    userId,
    serviceToken,
    passToken: map.get("passToken"),
    deviceId: map.get("deviceId"),
  };
}

export function shouldUsePlayMusicApi(
  hardware?: string,
  forceCompatibility?: boolean
): boolean {
  if (forceCompatibility) return true;
  if (!hardware) return false;
  return USE_PLAY_MUSIC_HARDWARE.has(hardware.toUpperCase());
}

/**
 * 判断音箱型号是否已知不支持 FLAC 硬件解码（需降级 MP3 或经手机转码 M4A）
 */
export function isFlacUnsupportedHardware(
  hardware?: string,
  forceCompatibility?: boolean
): boolean {
  if (forceCompatibility) return true;
  if (!hardware) return false;
  return USE_PLAY_MUSIC_HARDWARE.has(hardware.toUpperCase());
}

/**
 * 判断音频地址或格式标记是否为 FLAC（部分小爱型号如 L05C/LX06 不支持硬件解码 FLAC）
 */
export function isFlacStreamUrl(url: string, audioFormat?: string): boolean {
  if (audioFormat?.toLowerCase() === "flac") return true;
  if (!url) return false;
  const lower = url.toLowerCase();
  const pathOnly = lower.split("?")[0] ?? lower;
  return (
    pathOnly.endsWith(".flac") ||
    lower.includes("format=flac") ||
    lower.includes("format$flac")
  );
}

/**
 * 投放代理流能否从曲中起点续播（startRatio 偏移）。
 *
 * - MP3：CastProxyServer 按字节比近似 + 帧同步对齐截断；
 * - M4A/MP4：CastProxyServer 用系统 MediaExtractor 从目标时间重新封装短 M4A；
 * - FLAC/AAC 等：切开后无法解码，本地代理不能安全偏移，需由音箱原生跳转兜底
 *  （进度以音箱实际位置为准，避免声音从头播而进度/歌词停在旧位置）。
 */
export function supportsCastStartOffset(
  url: string,
  audioFormat?: string,
  transcodeFlac = false
): boolean {
  if (!url) return false;
  if (transcodeFlac && isFlacStreamUrl(url, audioFormat)) {
    return true;
  }
  const lower = url.toLowerCase();
  const pathOnly = lower.split("?")[0] ?? lower;
  if (
    pathOnly.endsWith(".mp3") ||
    pathOnly.endsWith(".m4a") ||
    pathOnly.endsWith(".mp4")
  ) {
    return true;
  }
  if (
    pathOnly.endsWith(".flac") ||
    pathOnly.endsWith(".aac") ||
    pathOnly.endsWith(".ogg") ||
    pathOnly.endsWith(".wav") ||
    pathOnly.endsWith(".m4s")
  ) {
    return false;
  }
  if (
    lower.includes("format$mp3") ||
    lower.includes("format=mp3") ||
    lower.includes("format$m4a") ||
    lower.includes("format=m4a")
  ) {
    return true;
  }
  const fmt = audioFormat?.toLowerCase();
  return fmt === "mp3" || fmt === "m4a" || fmt === "mp4";
}

/**
 * 判断音频地址是否必须经过手机局域网代理中转才能被小爱音箱拉取
 */
export function shouldProxyCastUrl(
  url: string,
  proxyAllStreams: boolean
): boolean {
  if (!url) return false;
  if (proxyAllStreams) return true;
  if (
    url.startsWith("file://") ||
    url.startsWith("content://") ||
    url.startsWith("/")
  ) {
    return true;
  }
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "::1"
    );
  } catch {
    return false;
  }
}

/**
 * 判断 URL 是否是音箱可以直接拉取的公网 HTTP/HTTPS 地址（非本机 loopback / file / content）
 */
export function isDirectCastableUrl(url: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    return (
      parsed.hostname !== "127.0.0.1" &&
      parsed.hostname !== "localhost" &&
      parsed.hostname !== "::1"
    );
  } catch {
    return false;
  }
}

export interface PreparedCastStream {
  url: string;
  viaProxy: boolean;
  streamId?: string;
  vpnActive?: boolean;
}

export interface PrepareCastStreamOptions {
  startRatio?: number;
  forceNewStream?: boolean;
  startTimeMs?: number;
  bypassProxy?: boolean;
  transcodeFlac?: boolean;
}

export async function prepareCastStream(
  audioUrl: string,
  proxyAllStreams: boolean,
  options?: PrepareCastStreamOptions
): Promise<PreparedCastStream> {
  const needsFlacTranscode = Boolean(
    options?.transcodeFlac && isFlacStreamUrl(audioUrl)
  );
  if (
    options?.bypassProxy &&
    !needsFlacTranscode &&
    isDirectCastableUrl(audioUrl)
  ) {
    return { url: audioUrl, viaProxy: false };
  }
  const startRatio = options?.startRatio;
  const forceNewStream = options?.forceNewStream ?? false;
  const startTimeMs = options?.startTimeMs;
  const needsOffsetProxy = typeof startRatio === "number" && startRatio > 0.005;
  if (
    !needsFlacTranscode &&
    !needsOffsetProxy &&
    !forceNewStream &&
    !shouldProxyCastUrl(audioUrl, proxyAllStreams)
  ) {
    return { url: audioUrl, viaProxy: false };
  }
  if (!isXiaoAiSupported()) {
    throw new Error("当前环境不支持局域网音频中转");
  }
  const res = await XiaoAi.registerCastStream({
    url: audioUrl,
    ...(needsOffsetProxy ? { startRatio } : {}),
    ...(startTimeMs && startTimeMs > 0
      ? { startTimeMs: Math.round(startTimeMs) }
      : {}),
    ...(needsFlacTranscode ? { transcodeFlac: true } : {}),
  });
  return {
    url: res.proxyUrl,
    viaProxy: true,
    streamId: res.streamId,
    vpnActive: res.vpnActive,
  };
}

export async function prepareCastUrl(
  audioUrl: string,
  proxyAllStreams: boolean,
  startRatio?: number,
  forceNewStream = false,
  startTimeMs?: number
): Promise<string> {
  const prepared = await prepareCastStream(audioUrl, proxyAllStreams, {
    startRatio,
    forceNewStream,
    startTimeMs,
  });
  return prepared.url;
}

export async function getCastStreamStatus(
  streamId: string
): Promise<CastStreamStatusResult | null> {
  if (!streamId || !isCastStreamStatusSupported()) return null;
  try {
    return await XiaoAi.getCastStreamStatus({ streamId });
  } catch {
    return null;
  }
}

async function tryRefreshAuth(auth: XiaoAiAuth): Promise<XiaoAiAuth | null> {
  if (!auth.passToken || !isXiaoAiSupported()) return null;
  try {
    const refreshed = await XiaoAi.refreshServiceToken({
      userId: auth.userId,
      passToken: auth.passToken,
      deviceId: auth.deviceId,
    });
    const nextAuth: XiaoAiAuth = {
      userId: refreshed.userId,
      serviceToken: refreshed.serviceToken,
      passToken: refreshed.passToken || auth.passToken,
      deviceId: refreshed.deviceId || auth.deviceId,
    };
    useXiaoAiStore.getState().setAuth(nextAuth);
    return nextAuth;
  } catch (err) {
    logger.warn("XiaoAi", "refreshServiceToken failed", err);
    return null;
  }
}

async function minaRequest<T = Record<string, unknown>>(
  method: "GET" | "POST",
  path: string,
  options?: {
    query?: Record<string, string>;
    body?: Record<string, string>;
    allowRetry?: boolean;
  }
): Promise<T> {
  if (!isXiaoAiSupported()) {
    throw new Error(
      "当前设备不支持小爱音箱原生插件，请先同步 Android 原生代码"
    );
  }
  const store = useXiaoAiStore.getState();
  const auth = store.auth;
  if (!auth?.userId || !auth?.serviceToken) {
    throw new Error("请先登录小米账号");
  }

  const res = await XiaoAi.requestMinaApi({
    method,
    path,
    userId: auth.userId,
    serviceToken: auth.serviceToken,
    deviceId: auth.deviceId,
    query: options?.query,
    body: options?.body,
  });

  const payload = res.data as {
    code?: number;
    message?: string;
    data?: T;
  } | null;
  const isAuthErr =
    res.status === 401 ||
    (payload?.code !== undefined &&
      payload.code !== 0 &&
      String(payload.message ?? "")
        .toLowerCase()
        .includes("auth"));

  if (isAuthErr && options?.allowRetry !== false) {
    const refreshed = await tryRefreshAuth(auth);
    if (refreshed) {
      return minaRequest<T>(method, path, { ...options, allowRetry: false });
    }
    throw new Error("小米账号登录已过期，请重新登录");
  }

  if (res.status < 200 || res.status >= 300 || !payload) {
    throw new Error(`小米接口请求失败 (${res.status})`);
  }

  if (payload.code !== 0) {
    throw new Error(payload.message || `小米接口错误 (${payload.code})`);
  }

  return (payload.data ?? (payload as unknown)) as T;
}

export async function getDeviceList(): Promise<XiaoAiDevice[]> {
  const data = await minaRequest<XiaoAiDevice[]>(
    "GET",
    "/admin/v2/device_list",
    {
      query: { master: "0" },
    }
  );
  return Array.isArray(data) ? data : [];
}

async function ubusRequest(
  deviceId: string,
  method: string,
  path: string,
  message: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const data = await minaRequest<Record<string, unknown>>(
    "POST",
    "/remote/ubus",
    {
      body: {
        deviceId,
        method,
        path,
        message: JSON.stringify(message),
      },
    }
  );
  if (typeof data?.code === "number" && data.code !== 0) {
    throw new Error(`音箱拒绝执行 ${method} (code=${data.code})`);
  }
  return data;
}

export async function textToSpeech(
  deviceId: string,
  text: string
): Promise<void> {
  await ubusRequest(deviceId, "text_to_speech", "mibrain", {
    text,
    save: 0,
  });
}

export interface XiaoAiConversationRecord {
  requestId: string;
  time: number;
  query: string;
}

export async function getConversations(
  speakerDeviceId: string,
  hardware = "",
  limit = 2,
  allowRetry = true
): Promise<XiaoAiConversationRecord[]> {
  if (!isXiaoAiSupported()) return [];
  const auth = useXiaoAiStore.getState().auth;
  if (!auth?.userId || !auth?.serviceToken) return [];

  const res = await XiaoAi.getConversations({
    userId: auth.userId,
    serviceToken: auth.serviceToken,
    clientDeviceId: auth.deviceId,
    speakerDeviceId,
    hardware,
    limit,
  });

  const payload = res.data as {
    code?: number;
    message?: string;
    data?: string;
  } | null;
  const isAuthErr =
    res.status === 401 ||
    (payload?.code !== undefined &&
      payload.code !== 0 &&
      String(payload.message ?? "")
        .toLowerCase()
        .includes("auth"));

  if (isAuthErr && allowRetry) {
    const refreshed = await tryRefreshAuth(auth);
    if (refreshed) {
      return getConversations(speakerDeviceId, hardware, limit, false);
    }
    return [];
  }

  if (
    res.status < 200 ||
    res.status >= 300 ||
    !payload ||
    payload.code !== 0 ||
    typeof payload.data !== "string" ||
    !payload.data
  ) {
    return [];
  }

  try {
    const parsed = JSON.parse(payload.data) as {
      records?: Array<{ requestId?: string; time?: number; query?: string }>;
    };
    return (parsed.records ?? [])
      .filter((r) => typeof r.time === "number" && typeof r.query === "string")
      .map((r) => ({
        requestId: r.requestId ?? "",
        time: r.time!,
        query: r.query!.trim(),
      }));
  } catch {
    return [];
  }
}

export async function playerSetLoop(
  deviceId: string,
  type: 0 | 1 | 2
): Promise<void> {
  await ubusRequest(deviceId, "player_set_loop", "mediaplayer", {
    media: "common",
    type,
  });
}

export async function playByUrl(
  deviceId: string,
  url: string,
  hardware?: string,
  forceCompatibility?: boolean
): Promise<void> {
  // 每次推流都用唯一的 audio_id：部分型号（如 L05C）的兼容播放接口
  // 会把相同 audio_id 当成「同一首」直接忽略，切歌/重播就不会生效
  const audioId = String(Date.now());
  if (shouldUsePlayMusicApi(hardware, forceCompatibility)) {
    const music = {
      payload: {
        audio_type: "",
        audio_items: [
          {
            item_id: {
              audio_id: audioId,
              cp: {
                album_id: "-1",
                episode_index: 0,
                id: audioId,
                name: "xiaowei",
              },
            },
            stream: { url },
          },
        ],
        list_params: {
          listId: "-1",
          loadmore_offset: 0,
          origin: "xiaowei",
          type: "MUSIC",
        },
      },
      play_behavior: "REPLACE_ALL",
    };

    await ubusRequest(deviceId, "player_play_music", "mediaplayer", {
      startaudioid: audioId,
      music: JSON.stringify(music),
    });
    return;
  }

  await ubusRequest(deviceId, "player_play_url", "mediaplayer", {
    url,
    type: 2,
    media: "app_ios",
  });
}

export async function playerPlay(deviceId: string): Promise<void> {
  await ubusRequest(deviceId, "player_play_operation", "mediaplayer", {
    action: "play",
    media: "app_ios",
  });
}

export async function playerPause(deviceId: string): Promise<void> {
  await ubusRequest(deviceId, "player_play_operation", "mediaplayer", {
    action: "pause",
    media: "app_ios",
  });
}

export async function playerStop(deviceId: string): Promise<void> {
  await ubusRequest(deviceId, "player_play_operation", "mediaplayer", {
    action: "stop",
    media: "app_ios",
  });
}

export async function playerSetPosition(
  deviceId: string,
  positionMs: number
): Promise<void> {
  const clamped = Math.max(0, Math.round(positionMs));
  await ubusRequest(deviceId, "player_set_position", "mediaplayer", {
    position: clamped,
    media: "app_ios",
  });
}

export async function playerSetVolume(
  deviceId: string,
  volume: number
): Promise<void> {
  const clamped = Math.max(0, Math.min(100, Math.round(volume)));
  await ubusRequest(deviceId, "player_set_volume", "mediaplayer", {
    volume: clamped,
    media: "app_ios",
  });
}

export async function playerGetStatus(
  deviceId: string
): Promise<XiaoAiPlayStatus | null> {
  const res = await ubusRequest(
    deviceId,
    "player_get_play_status",
    "mediaplayer",
    {
      media: "app_ios",
    }
  );
  const infoRaw = res?.info;
  if (typeof infoRaw !== "string" || !infoRaw) return null;
  try {
    const info = JSON.parse(infoRaw) as {
      status?: number;
      volume?: number;
      play_song_detail?: { position?: number; duration?: number };
    };
    return {
      status: typeof info.status === "number" ? info.status : 0,
      volume: typeof info.volume === "number" ? info.volume : undefined,
      positionMs: info.play_song_detail?.position,
      durationMs: info.play_song_detail?.duration,
    };
  } catch {
    return null;
  }
}
