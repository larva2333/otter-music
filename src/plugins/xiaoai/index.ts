import {
  Capacitor,
  registerPlugin,
  type PluginListenerHandle,
} from "@capacitor/core";

export interface MinaApiRequestOptions {
  method: "GET" | "POST";
  path: string;
  userId: string;
  serviceToken: string;
  deviceId?: string;
  query?: Record<string, string>;
  body?: Record<string, string>;
}

export interface MinaApiResponse {
  status: number;
  raw: string;
  data: Record<string, unknown> | null;
}

export interface RefreshTokenOptions {
  userId: string;
  passToken: string;
  deviceId?: string;
}

export interface RefreshTokenResult {
  userId: string;
  passToken: string;
  serviceToken: string;
  deviceId: string;
}

export interface PasswordLoginOptions {
  username: string;
  password: string;
  deviceId?: string;
}

export interface PasswordLoginResult {
  userId?: string;
  passToken?: string;
  serviceToken?: string;
  deviceId?: string;
  needVerify?: boolean;
  notificationUrl?: string;
}

export interface RegisterCastStreamOptions {
  url: string;
  headers?: Record<string, string>;
  mimeType?: string;
  startRatio?: number;
  /** 精确起点毫秒（M4A 重封装 / FLAC 转码用）；不传则仅按 startRatio 估算 */
  startTimeMs?: number;
  /** 将不支持的 FLAC 原生转码为 M4A（AAC）后再推给音箱 */
  transcodeFlac?: boolean;
}

export interface RegisterCastStreamResult {
  proxyUrl: string;
  lanIp: string;
  port: number;
  streamId?: string;
  vpnActive?: boolean;
}

export interface CastStreamStatusResult {
  exists: boolean;
  requestCount: number;
  lastUpstreamStatus: number;
  lastError?: string | null;
  vpnActive: boolean;
  proxyRunning: boolean;
  processing?: boolean;
  durationMs?: number;
}

export interface QrLoginStartResult {
  qr: string;
  loginUrl: string;
  pollUrl: string;
  deviceId: string;
  timeout: number;
}

export interface QrLoginPollResult {
  done: boolean;
  expired?: boolean;
  userId?: string;
  cUserId?: string;
  passToken?: string;
  serviceToken?: string;
  deviceId?: string;
}

export interface GetConversationsOptions {
  userId: string;
  serviceToken: string;
  clientDeviceId?: string;
  speakerDeviceId: string;
  hardware?: string;
  limit?: number;
}

export interface XiaoAiPluginInterface {
  startQrLogin(): Promise<QrLoginStartResult>;
  pollQrLogin(options: {
    pollUrl: string;
    deviceId: string;
  }): Promise<QrLoginPollResult>;
  openExternalUrl(options: { url: string }): Promise<void>;
  openScannerWithQr(options?: {
    qrUrl?: string;
  }): Promise<{ savedToGallery: boolean }>;
  loginWithPassword(
    options: PasswordLoginOptions
  ): Promise<PasswordLoginResult>;
  requestMinaApi(options: MinaApiRequestOptions): Promise<MinaApiResponse>;
  getConversations(options: GetConversationsOptions): Promise<MinaApiResponse>;
  refreshServiceToken(
    options: RefreshTokenOptions
  ): Promise<RefreshTokenResult>;
  startCastProxy(): Promise<{ port: number; lanIp: string }>;
  stopCastProxy(): Promise<void>;
  probeStreamUrl(options: {
    url: string;
  }): Promise<{ ok: boolean; status: number; error?: string }>;
  registerCastStream(
    options: RegisterCastStreamOptions
  ): Promise<RegisterCastStreamResult>;
  getCastStreamStatus(options: {
    streamId: string;
  }): Promise<CastStreamStatusResult>;
  /** 投放期间是否拦截手机音量键（原生转成网页事件调音箱音量） */
  setVolumeKeyCapture(options: { enabled: boolean }): Promise<void>;
  /** 投放期间开启原生保活（WakeLock/WifiLock/WebView 优先级 + 心跳 tick） */
  setCastKeepAlive(options: {
    enabled: boolean;
    intervalMs?: number;
  }): Promise<void>;
  addListener(
    eventName: "castTick",
    listenerFunc: (event: { ts: number }) => void
  ): Promise<PluginListenerHandle>;
}

export const XiaoAi = registerPlugin<XiaoAiPluginInterface>("XiaoAi");

/**
 * 探测当前原生壳是否已包含 XiaoAi 插件，避免未同步原生代码时调用抛错。
 */
export function isXiaoAiSupported(): boolean {
  if (!Capacitor.isNativePlatform()) return false;
  return Capacitor.isPluginAvailable("XiaoAi");
}

/**
 * 探测当前原生壳是否已支持 setCastKeepAlive（防止旧 APK 方法表缺失同步抛 TypeError）。
 */
export function isCastKeepAliveSupported(): boolean {
  if (!isXiaoAiSupported()) return false;
  const probe = XiaoAi as Partial<XiaoAiPluginInterface>;
  return typeof probe.setCastKeepAlive === "function";
}

/**
 * 探测当前原生壳是否已支持 castTick 事件监听（addListener）。
 */
export function isCastTickListenerSupported(): boolean {
  if (!isXiaoAiSupported()) return false;
  const probe = XiaoAi as Partial<XiaoAiPluginInterface>;
  return typeof probe.addListener === "function";
}

/**
 * 探测当前原生壳是否已支持 getCastStreamStatus（防止旧 APK 方法表缺失同步抛 TypeError）。
 */
export function isCastStreamStatusSupported(): boolean {
  if (!isXiaoAiSupported()) return false;
  const probe = XiaoAi as Partial<XiaoAiPluginInterface>;
  return typeof probe.getCastStreamStatus === "function";
}
