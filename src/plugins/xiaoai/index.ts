import { Capacitor, registerPlugin } from "@capacitor/core";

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
  /** 精确起点毫秒（M4A 重封装用）；不传则仅按 startRatio 估算 */
  startTimeMs?: number;
}

export interface RegisterCastStreamResult {
  proxyUrl: string;
  lanIp: string;
  port: number;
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
  /** 投放期间是否拦截手机音量键（原生转成网页事件调音箱音量） */
  setVolumeKeyCapture(options: { enabled: boolean }): Promise<void>;
}

export const XiaoAi = registerPlugin<XiaoAiPluginInterface>("XiaoAi");

/**
 * 探测当前原生壳是否已包含 XiaoAi 插件，避免未同步原生代码时调用抛错。
 */
export function isXiaoAiSupported(): boolean {
  if (!Capacitor.isNativePlatform()) return false;
  return Capacitor.isPluginAvailable("XiaoAi");
}
