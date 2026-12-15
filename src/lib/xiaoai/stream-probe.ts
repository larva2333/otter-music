import { XiaoAi, isXiaoAiSupported } from "@/plugins/xiaoai";

export interface StreamProbeResult {
  ok: boolean;
  status: number;
  error?: string;
}

/**
 * 同一 URL 的探活结果短时复用：
 * 投放切歌时加载器先探一次（校验直链可用），推流逻辑还会再探一次（判断是否过期），
 * 两次完全串行地打同一个远端地址，白白拖慢下一首在音箱上的起播。
 */
const PROBE_CACHE_TTL_MS = 30_000;
const probeCache = new Map<string, { result: StreamProbeResult; at: number }>();

export async function probeStreamUrl(url: string): Promise<StreamProbeResult> {
  if (!isXiaoAiSupported() || !url.startsWith("http")) {
    return { ok: true, status: 0 };
  }
  const cached = probeCache.get(url);
  if (cached && Date.now() - cached.at < PROBE_CACHE_TTL_MS) {
    return cached.result;
  }
  const res = await XiaoAi.probeStreamUrl({ url });
  if (res.ok) {
    probeCache.set(url, { result: res, at: Date.now() });
  }
  return res;
}

/** 测试用：清空探活缓存 */
export function clearStreamProbeCache(): void {
  probeCache.clear();
}
