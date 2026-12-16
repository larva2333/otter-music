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
const inflightProbes = new Map<string, Promise<StreamProbeResult>>();

function isLoopbackUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "::1" ||
      parsed.hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

export async function probeStreamUrl(url: string): Promise<StreamProbeResult> {
  if (!isXiaoAiSupported() || !url.startsWith("http")) {
    return { ok: true, status: 0 };
  }
  // 本地文件（https://localhost/_capacitor_file_/...）与本地代理不走原生远程 HTTP 探活
  if (isLoopbackUrl(url)) {
    return { ok: true, status: 200 };
  }
  const cached = probeCache.get(url);
  if (cached && Date.now() - cached.at < PROBE_CACHE_TTL_MS) {
    return cached.result;
  }
  const existing = inflightProbes.get(url);
  if (existing) {
    return existing;
  }
  const task = XiaoAi.probeStreamUrl({ url })
    .then((res) => {
      if (res.ok) {
        probeCache.set(url, { result: res, at: Date.now() });
      }
      return res;
    })
    .finally(() => {
      inflightProbes.delete(url);
    });
  inflightProbes.set(url, task);
  return task;
}

/** 测试用：清空探活缓存 */
export function clearStreamProbeCache(): void {
  probeCache.clear();
  inflightProbes.clear();
}
