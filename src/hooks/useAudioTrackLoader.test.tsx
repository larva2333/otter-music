import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { useAudioTrackLoader } from "./useAudioTrackLoader";
import { useMusicStore } from "@/store/music-store";
import { useOfflineStore } from "@/store/offline-store";
import { useUrlCacheStore } from "@/store/url-cache-store";
import { resolveTrackUrl } from "@/lib/audio-resolver";
import { getProxyUrl } from "@/lib/api";
import { resolveViaHigequFallback } from "@/lib/higequ/higequ-fallback";
import { resolveViaCrossPlatform } from "@/lib/cross-platform-fallback";
import { resolveViaLxPlayback } from "@/lib/imported-sources/lx-playback";
import toast from "react-hot-toast";
import type { MusicTrack } from "@/types/music";

vi.mock("@/lib/storage-adapter", () => ({
  idbStorage: {
    getItem: vi.fn(),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  },
}));

vi.mock("@/lib/audio-resolver", () => ({
  resolveTrackUrl: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  isProxyUrl: vi.fn(() => false),
  getProxyUrl: vi.fn((url: string) => url),
}));

vi.mock("@/lib/api/config", () => ({
  IS_NATIVE: false,
}));

vi.mock("@/lib/higequ/higequ-fallback", () => ({
  resolveViaHigequFallback: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/cross-platform-fallback", () => ({
  resolveViaCrossPlatform: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/imported-sources/lx-playback", () => ({
  resolveViaLxPlayback: vi.fn().mockResolvedValue(null),
}));

vi.mock("react-hot-toast", () => ({
  default: Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

const MOCK_URL = "https://cdn.example.com/audio-320.mp3";
const MOCK_URL_2 = "https://cdn.example.com/audio-320-v2.mp3";
const TRACK_KEY = "netease:t1:320";

const TRACK = {
  id: "t1",
  source: "netease",
  name: "Test Song",
  artist: ["Artist"],
  album: "Album",
  duration: 180,
} as unknown as MusicTrack;

const TRACK_2 = {
  ...TRACK,
  id: "t2",
  name: "Second Song",
} as unknown as MusicTrack;

const VIP_NETEASE_TRACK = {
  ...TRACK,
  id: "vip-1",
  source: "_netease",
  privilege: { fee: 1 },
} as unknown as MusicTrack;

const FREE_NETEASE_TRACK = {
  ...TRACK,
  id: "free-1",
  source: "_netease",
  privilege: { fee: 0 },
} as unknown as MusicTrack;

/** 单一品质音源样本（站点恒定 128kbps mp3，切音质无流可换） */
const HIGEQU_TRACK = {
  id: "higequ_228908",
  source: "higequ",
  name: "晴天",
  artist: ["周杰伦"],
  album: "叶惠美",
  pic_id: "higequ_228908",
  url_id: "228908",
  lyric_id: "higequ_228908",
} as unknown as MusicTrack;

/** 创建 jsdom 可用的 audio 桩：load 后异步派发 canplay 模拟媒体就绪 */
const createAudio = () => {
  const audio = document.createElement("audio");
  audio.load = vi.fn(() => {
    queueMicrotask(() => audio.dispatchEvent(new Event("canplay")));
  });
  audio.play = vi.fn().mockResolvedValue(undefined);
  audio.pause = vi.fn();
  return audio;
};

/** 排空微任务队列 */
const drainMicrotasks = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** 等待微任务与定时器链路全部走完（loadAudio 为异步流程） */
const flushAsync = () =>
  act(async () => {
    await drainMicrotasks();
    await new Promise((r) => setTimeout(r, 0));
    await drainMicrotasks();
  });

describe("useAudioTrackLoader", () => {
  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();

    useMusicStore.setState({
      queue: [TRACK],
      currentIndex: 0,
      quality: "320",
      hasUserGesture: true,
      isPlaying: true,
      isLoading: false,
      currentAudioTime: 0,
      enableAutoMatch: false,
      sourceConfigs: [
        { source: "higequ", enabled: true, visible: true },
        { source: "netease", enabled: true, visible: true },
      ],
      enableProxyFallback: true,
      consecutiveFailures: 0,
      maxConsecutiveFailures: 1,
      urlRecoveryKey: 0,
      seekTimestamp: 0,
      seekTargetTime: -1,
    });
    useOfflineStore.setState({ records: {} });
    useUrlCacheStore.setState({ urlMap: {} });

    vi.mocked(resolveTrackUrl).mockReset();
    vi.mocked(resolveTrackUrl).mockResolvedValue({ url: MOCK_URL });
    vi.mocked(resolveViaHigequFallback).mockReset();
    vi.mocked(resolveViaHigequFallback).mockResolvedValue(null);
    vi.mocked(resolveViaCrossPlatform).mockReset();
    vi.mocked(resolveViaCrossPlatform).mockResolvedValue(null);
    vi.mocked(resolveViaLxPlayback).mockReset();
    vi.mocked(resolveViaLxPlayback).mockResolvedValue(null);
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  const setup = async (audioOverrides?: (audio: HTMLAudioElement) => void) => {
    const audio = createAudio();
    audioOverrides?.(audio);

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    function TestHarness() {
      useAudioTrackLoader(
        { current: audio },
        { current: false },
        { current: false }
      );
      return null;
    }

    // 异步排空：loadAudio 的续体（store 更新）需在 act 内完成
    await act(async () => {
      root.render(<TestHarness />);
      await drainMicrotasks();
    });

    return {
      audio,
      cleanup: () =>
        act(() => {
          root.unmount();
        }),
    };
  };

  it("投放切回本机时直接用已有直链起播，不再重新解析 URL", async () => {
    useMusicStore.setState({
      currentAudioTime: 42.5,
      localResumeKey: 0,
      localResumeUrl: null,
    });
    const { audio, cleanup } = await setup();
    await flushAsync();

    expect(resolveTrackUrl).toHaveBeenCalledTimes(1);
    expect(audio.play).toHaveBeenCalledTimes(1);

    await act(async () => {
      useMusicStore.getState().requestLocalPlayback(MOCK_URL_2);
    });
    await flushAsync();

    expect(resolveTrackUrl).toHaveBeenCalledTimes(1);
    expect(audio.src).toBe(MOCK_URL_2);
    expect(audio.play).toHaveBeenCalledTimes(2);
    expect(useMusicStore.getState().localResumeUrl).toBeNull();
    expect(useMusicStore.getState().isLoading).toBe(false);
    cleanup();
  });

  it("同一直链切回本机时直接就绪，不等待超时且恢复完整时长", async () => {
    useMusicStore.setState({
      currentAudioTime: 42.5,
      localResumeKey: 0,
      localResumeUrl: null,
      duration: 102,
    });
    const { audio, cleanup } = await setup((a) => {
      Object.defineProperty(a, "readyState", {
        configurable: true,
        value: 4,
      });
      Object.defineProperty(a, "duration", {
        configurable: true,
        value: 226.8,
      });
    });
    await flushAsync();

    expect(resolveTrackUrl).toHaveBeenCalledTimes(1);
    expect(audio.play).toHaveBeenCalledTimes(1);
    expect(useMusicStore.getState().duration).toBeCloseTo(226.8, 1);

    // 投放中音频元素仍停在同一条已加载直链上；切回本机不得重新取链或卡等 canplay
    audio.currentTime = 12;
    await act(async () => {
      useMusicStore.setState({ currentAudioTime: 88, duration: 102 });
      useMusicStore.getState().requestLocalPlayback(MOCK_URL, true);
    });
    await flushAsync();

    expect(resolveTrackUrl).toHaveBeenCalledTimes(1);
    expect(audio.currentTime).toBe(88);
    expect(audio.play).toHaveBeenCalledTimes(2);
    expect(useMusicStore.getState().duration).toBeCloseTo(226.8, 1);
    cleanup();
  });

  it("投放中暂停后切回本机只对齐进度，不自动出声", async () => {
    useMusicStore.setState({
      currentAudioTime: 42.5,
      localResumeKey: 0,
      localResumeUrl: null,
      duration: 200,
    });
    const { audio, cleanup } = await setup((a) => {
      Object.defineProperty(a, "readyState", {
        configurable: true,
        value: 4,
      });
      Object.defineProperty(a, "duration", {
        configurable: true,
        value: 200,
      });
    });
    await flushAsync();
    expect(audio.play).toHaveBeenCalledTimes(1);

    await act(async () => {
      useMusicStore.setState({ currentAudioTime: 88, isPlaying: false });
      useMusicStore.getState().requestLocalPlayback(MOCK_URL, false);
    });
    await flushAsync();

    expect(audio.currentTime).toBe(88);
    expect(audio.play).toHaveBeenCalledTimes(1);
    expect(resolveTrackUrl).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("首次加载不误判为恢复，不走 forceRefresh", async () => {
    const { cleanup } = await setup();
    await flushAsync();

    expect(resolveTrackUrl).toHaveBeenCalledWith(TRACK, 320, {
      forceRefresh: false,
    });
    cleanup();
  });

  it("urlRecoveryKey 变化触发恢复流程，走 forceRefresh", async () => {
    vi.mocked(resolveTrackUrl)
      .mockResolvedValueOnce({ url: MOCK_URL })
      .mockResolvedValueOnce({ url: MOCK_URL_2 });

    const { cleanup } = await setup();
    await flushAsync();

    await act(async () => {
      useMusicStore.getState().incrementUrlRecoveryKey();
    });
    await flushAsync();

    expect(resolveTrackUrl).toHaveBeenNthCalledWith(2, TRACK, 320, {
      forceRefresh: true,
    });
    cleanup();
  });

  it("在线加载失败时同样清理 URL 缓存与 stream-cache 快照", async () => {
    // 预置失效缓存（旧逻辑仅离线场景才清理，在线场景会残留）
    useUrlCacheStore.getState().set(TRACK_KEY, MOCK_URL);
    useOfflineStore.setState({
      records: {
        t1: {
          trackId: "t1",
          source: "stream-cache",
          url: MOCK_URL,
          cachedAt: Date.now(),
          name: "Test Song",
          artist: ["Artist"],
          album: "Album",
          trackSource: "netease",
          url_id: "u1",
          pic_id: "p1",
          lyric_id: "l1",
        },
      },
    });

    const { cleanup } = await setup((audio) => {
      audio.play = vi.fn().mockRejectedValue(new Error("PLAY_FAIL"));
    });
    await flushAsync();

    expect(useUrlCacheStore.getState().urlMap[TRACK_KEY]).toBeUndefined();
    expect(useOfflineStore.getState().records["t1"]).toBeUndefined();
    cleanup();
  });

  it("自动换源关闭时不走嗨歌曲兜底", async () => {
    const { cleanup } = await setup((audio) => {
      audio.play = vi.fn().mockRejectedValue(new Error("PLAY_FAIL"));
    });
    await flushAsync();

    expect(resolveViaHigequFallback).not.toHaveBeenCalled();
    cleanup();
  });

  it("自动换源开启且嗨歌曲启用时，播放失败走嗨歌曲兜底并接管", async () => {
    useMusicStore.setState({
      enableAutoMatch: true,
      sourceConfigs: [
        { source: "higequ", enabled: true, visible: true },
        { source: "netease", enabled: true, visible: true },
      ],
    });
    vi.mocked(resolveViaHigequFallback).mockResolvedValue({
      url: "https://cdn.example.com/higequ.mp3",
      trackId: "higequ_1",
    });

    const play = vi
      .fn()
      .mockRejectedValueOnce(new Error("PLAY_FAIL"))
      .mockResolvedValue(undefined);
    const { audio, cleanup } = await setup((a) => {
      a.play = play;
    });
    await flushAsync();

    expect(resolveViaHigequFallback).toHaveBeenCalledWith(TRACK, 4000);
    expect(play).toHaveBeenCalledTimes(2);
    expect(audio.src).toContain("higequ.mp3");
    expect(useMusicStore.getState().currentAudioOrigin?.via).toBe("higequ");
    cleanup();
  });

  it("洛雪失败后，先返回的嗨歌曲优先于跨平台", async () => {
    useMusicStore.setState({ enableAutoMatch: true });
    let resolveCross!: (
      value: { url: string; track: MusicTrack } | null
    ) => void;
    let resolveHigequ!: (
      value: { url: string; trackId: string } | null
    ) => void;
    vi.mocked(resolveViaCrossPlatform).mockImplementation(
      () =>
        new Promise((res) => {
          resolveCross = res;
        })
    );
    vi.mocked(resolveViaHigequFallback).mockImplementation(
      () =>
        new Promise((res) => {
          resolveHigequ = res;
        })
    );

    const { audio, cleanup } = await setup((a) => {
      a.play = vi
        .fn()
        .mockRejectedValueOnce(new Error("PLAY_FAIL"))
        .mockResolvedValue(undefined);
    });
    await flushAsync();

    // 洛雪默认取链落空，嗨歌曲与跨平台都已同时发出
    expect(resolveViaCrossPlatform).toHaveBeenCalledTimes(1);
    expect(resolveViaHigequFallback).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveHigequ({
        url: "https://cdn.example.com/higequ.mp3",
        trackId: "h1",
      });
      await drainMicrotasks();
      await new Promise((r) => setTimeout(r, 0));
      await drainMicrotasks();
    });

    expect(audio.src).toContain("higequ.mp3");
    // 迟到的跨平台结果不得覆盖已经胜出的链接
    resolveCross({ url: "https://cdn.example.com/cross.mp3", track: TRACK });
    expect(audio.src).toContain("higequ.mp3");
    cleanup();
  });

  it("洛雪最先返回时立即播放，不等先到的嗨歌曲", async () => {
    useMusicStore.setState({ enableAutoMatch: true });
    let resolveLx!: (value: { url: string; sourceName: string } | null) => void;
    let resolveHigequ!: (
      value: { url: string; trackId: string } | null
    ) => void;
    vi.mocked(resolveViaLxPlayback).mockImplementation(
      () =>
        new Promise((res) => {
          resolveLx = res;
        })
    );
    vi.mocked(resolveViaHigequFallback).mockImplementation(
      () =>
        new Promise((res) => {
          resolveHigequ = res;
        })
    );

    const { audio, cleanup } = await setup((a) => {
      a.play = vi
        .fn()
        .mockRejectedValueOnce(new Error("PLAY_FAIL"))
        .mockResolvedValue(undefined);
    });
    await flushAsync();

    expect(resolveViaLxPlayback).toHaveBeenCalledTimes(1);
    expect(resolveViaHigequFallback).toHaveBeenCalledTimes(1);

    // 嗨歌曲先返回，但洛雪优先级更高，此时还不能开播
    await act(async () => {
      resolveHigequ({
        url: "https://cdn.example.com/higequ.mp3",
        trackId: "h1",
      });
      await drainMicrotasks();
      await new Promise((r) => setTimeout(r, 0));
      await drainMicrotasks();
    });
    expect(audio.src).not.toContain("higequ.mp3");

    // 洛雪返回后立刻用它播放
    await act(async () => {
      resolveLx({
        url: "https://cdn.example.com/lx.mp3",
        sourceName: "测试洛雪源",
      });
      await drainMicrotasks();
      await new Promise((r) => setTimeout(r, 0));
      await drainMicrotasks();
    });
    expect(audio.src).toContain("lx.mp3");
    expect(useMusicStore.getState().currentAudioOrigin?.via).toBe("lx");
    cleanup();
  });

  it("网易免费曲官方重试先返回时直接播放，洛雪迟到不覆盖", async () => {
    useMusicStore.setState({
      queue: [FREE_NETEASE_TRACK],
      currentIndex: 0,
      enableAutoMatch: false,
    });
    const RETRY_URL = "https://cdn.example.com/official-retry.mp3";
    vi.mocked(resolveTrackUrl)
      .mockResolvedValueOnce({ url: MOCK_URL })
      .mockResolvedValueOnce({ url: RETRY_URL });
    let resolveLx!: (value: { url: string; sourceName: string } | null) => void;
    vi.mocked(resolveViaLxPlayback).mockImplementation(
      () =>
        new Promise((res) => {
          resolveLx = res;
        })
    );

    const { audio, cleanup } = await setup((a) => {
      a.play = vi
        .fn()
        .mockRejectedValueOnce(new Error("PLAY_FAIL"))
        .mockResolvedValue(undefined);
    });
    await flushAsync();

    expect(resolveTrackUrl).toHaveBeenCalledTimes(2);
    expect(resolveViaLxPlayback).toHaveBeenCalledTimes(1);
    expect(audio.src).toContain("official-retry.mp3");
    expect(useMusicStore.getState().currentAudioOrigin).toMatchObject({
      via: "official",
      source: "_netease",
    });

    resolveLx({
      url: "https://cdn.example.com/lx.mp3",
      sourceName: "测试洛雪源",
    });
    expect(audio.src).toContain("official-retry.mp3");
    cleanup();
  });

  it("网易会员曲不走官方重试，直接跳过官方接口", async () => {
    useMusicStore.setState({
      queue: [VIP_NETEASE_TRACK],
      currentIndex: 0,
      enableAutoMatch: false,
    });
    vi.mocked(resolveTrackUrl)
      .mockRejectedValueOnce(new Error("VIP_NO_ACCESS"))
      .mockResolvedValueOnce({
        url: MOCK_URL,
        origin: { via: "official", source: "_netease" },
      });

    const { cleanup } = await setup();
    await flushAsync();

    // 会员曲官方只给试听片段：主流程一次 + 末尾试听兜底一次，没有中间那次 forceRefresh 重试
    expect(resolveTrackUrl).toHaveBeenCalledTimes(2);
    expect(resolveTrackUrl).toHaveBeenLastCalledWith(VIP_NETEASE_TRACK, 320, {
      forceRefresh: true,
      allowVipPreview: true,
    });
    cleanup();
  });

  it("网易会员曲在所有替代源失败后播放官方试听片段", async () => {
    useMusicStore.setState({
      queue: [VIP_NETEASE_TRACK],
      currentIndex: 0,
      enableAutoMatch: false,
    });
    const PREVIEW = "https://music.126.net/preview.mp3";
    vi.mocked(resolveTrackUrl)
      .mockRejectedValueOnce(new Error("VIP_NO_ACCESS"))
      .mockResolvedValueOnce({
        url: PREVIEW,
        origin: { via: "official", source: "_netease" },
      });

    const { audio, cleanup } = await setup((a) => {
      a.play = vi.fn().mockResolvedValue(undefined);
    });
    await flushAsync();

    expect(resolveTrackUrl).toHaveBeenNthCalledWith(2, VIP_NETEASE_TRACK, 320, {
      forceRefresh: true,
      allowVipPreview: true,
    });
    expect(resolveViaCrossPlatform).not.toHaveBeenCalled();
    expect(resolveViaHigequFallback).not.toHaveBeenCalled();
    expect(audio.src).toBe(PREVIEW);
    expect(useMusicStore.getState().currentAudioOrigin?.via).toBe("official");
    expect(toast.error).not.toHaveBeenCalled();
    cleanup();
  });

  it("requestId 失效（被恢复流程取代）时，旧请求不再覆盖新歌与缓存", async () => {
    let resolveFirst!: (v: { url: string }) => void;
    vi.mocked(resolveTrackUrl)
      .mockImplementationOnce(() => new Promise((res) => (resolveFirst = res)))
      .mockResolvedValue({ url: MOCK_URL_2 });

    const { audio, cleanup } = await setup((a) => {
      a.play = vi.fn().mockResolvedValue(undefined);
    });
    await flushAsync(); // load#1 挂起在 resolveTrackUrl

    // audio error 恢复流程：urlRecoveryKey 变化 → 新 effect 取代旧请求
    await act(async () => {
      useMusicStore.getState().incrementUrlRecoveryKey();
    });
    await flushAsync(); // load#2 成功

    // 哨兵缓存：释放挂起的 load#1 后不得被旧请求的失败分支清掉
    useUrlCacheStore.getState().set(TRACK_KEY, "sentinel-url");
    await act(async () => {
      resolveFirst({ url: MOCK_URL });
      await drainMicrotasks();
      await new Promise((r) => setTimeout(r, 0));
      await drainMicrotasks();
    });

    expect(audio.src).toBe(MOCK_URL_2);
    expect(audio.play).toHaveBeenCalledTimes(1);
    expect(useUrlCacheStore.getState().urlMap[TRACK_KEY]?.url).toBe(
      "sentinel-url"
    );
    expect(toast.error).not.toHaveBeenCalled();
    cleanup();
  });

  it("网络层播放失败时回退代理线路，且不重复请求 URL", async () => {
    const PROXY_URL = "https://proxy.example.com/audio";
    vi.mocked(getProxyUrl).mockReturnValueOnce(PROXY_URL);

    const { audio, cleanup } = await setup((a) => {
      a.play = vi
        .fn<() => Promise<void>>()
        .mockRejectedValueOnce(
          Object.assign(new Error("NETWORK_FAIL"), { mediaErrorCode: 2 })
        )
        .mockResolvedValueOnce(undefined);
    });
    await flushAsync();

    expect(toast).toHaveBeenCalledWith("已切换备用线路", {
      icon: "🌐",
      id: "proxy-notice",
    });
    expect(getProxyUrl).toHaveBeenCalledWith(MOCK_URL);
    expect(audio.play).toHaveBeenCalledTimes(2);
    // 代理回退复用 remoteUrlRef 中的远程 URL，不重新触发 URL 解析
    expect(resolveTrackUrl).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("连续失败达到上限时停止播放而非无限跳下一首", async () => {
    const skipToNext = vi.spyOn(useMusicStore.getState(), "skipToNext");

    const { cleanup } = await setup((a) => {
      a.play = vi.fn().mockRejectedValue(new Error("PLAY_FAIL"));
    });
    await flushAsync();

    expect(useMusicStore.getState().isPlaying).toBe(false);
    expect(skipToNext).not.toHaveBeenCalled();
    cleanup();
  });

  it("单一品质音源切换音质时静默跳过重载（higequ，与 B 站同逻辑）", async () => {
    useMusicStore.setState({ queue: [HIGEQU_TRACK], currentIndex: 0 });

    const { cleanup } = await setup();
    await flushAsync();
    expect(resolveTrackUrl).toHaveBeenCalledTimes(1);

    await act(async () => {
      useMusicStore.getState().setQuality("128");
    });
    await flushAsync();

    // 音质未实际切换：不重新解析 URL，也不进入 loading
    expect(resolveTrackUrl).toHaveBeenCalledTimes(1);
    expect(useMusicStore.getState().isLoading).toBe(false);
    cleanup();
  });

  it("多品质音源切换音质时按新码率重新解析（对照组）", async () => {
    const { cleanup } = await setup();
    await flushAsync();
    expect(resolveTrackUrl).toHaveBeenCalledTimes(1);

    await act(async () => {
      useMusicStore.getState().setQuality("128");
    });
    await flushAsync();

    expect(resolveTrackUrl).toHaveBeenCalledTimes(2);
    expect(resolveTrackUrl).toHaveBeenLastCalledWith(TRACK, 128, {
      forceRefresh: false,
    });
    cleanup();
  });

  it("连续切歌：旧请求晚返回时不得覆盖新歌的播放源", async () => {
    useMusicStore.setState({ queue: [TRACK, TRACK_2], currentIndex: 0 });

    let resolveFirst!: (v: { url: string }) => void;
    vi.mocked(resolveTrackUrl)
      .mockImplementationOnce(() => new Promise((res) => (resolveFirst = res)))
      .mockResolvedValue({ url: MOCK_URL_2 });

    const { audio, cleanup } = await setup();
    await flushAsync(); // load#1 挂起在 resolveTrackUrl

    await act(async () => {
      useMusicStore.getState().setCurrentIndexAndPlay(1);
    });
    await flushAsync(); // load#2 完成，src 应为新歌
    expect(audio.src).toBe(MOCK_URL_2);

    // 释放已过期的 load#1：它拿到旧歌 URL 后不得再碰 audio
    await act(async () => {
      resolveFirst({ url: MOCK_URL });
      await drainMicrotasks();
      await new Promise((r) => setTimeout(r, 0));
      await drainMicrotasks();
    });

    expect(resolveTrackUrl).toHaveBeenCalledTimes(2);
    expect(audio.src).toBe(MOCK_URL_2);
    expect(audio.play).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("旧请求等待音频就绪期间被切歌，不得写回旧进度或重复播放", async () => {
    useMusicStore.setState({
      queue: [TRACK, TRACK_2],
      currentIndex: 0,
      currentAudioTime: 42,
    });
    vi.mocked(resolveTrackUrl)
      .mockResolvedValueOnce({ url: MOCK_URL })
      .mockResolvedValue({ url: MOCK_URL_2 });

    const { audio, cleanup } = await setup((a) => {
      a.load = vi.fn(); // 不自动派发 canplay，手动控制就绪时机
    });
    await flushAsync(); // load#1 挂在 waitForAudioReady（resumeTime=42）

    await act(async () => {
      useMusicStore.getState().setCurrentIndexAndPlay(1);
    });
    await flushAsync(); // load#2 同样等待就绪
    expect(audio.src).toBe(MOCK_URL_2);

    // 两个请求都在等 canplay，派发一次让旧请求续跑
    await act(async () => {
      audio.dispatchEvent(new Event("canplay"));
      await drainMicrotasks();
      await new Promise((r) => setTimeout(r, 0));
      await drainMicrotasks();
    });

    expect(audio.play).toHaveBeenCalledTimes(1);
    expect(audio.currentTime).toBe(0); // 不得写回旧请求的 42 秒
    cleanup();
  });

  it("切歌加载期间拖动进度条：音频就绪后落到拖动位置，不被写回 0", async () => {
    useMusicStore.setState({
      queue: [TRACK, TRACK_2],
      currentIndex: 0,
      currentAudioTime: 0,
    });
    vi.mocked(resolveTrackUrl)
      .mockResolvedValueOnce({ url: MOCK_URL })
      .mockResolvedValue({ url: MOCK_URL_2 });

    const { audio, cleanup } = await setup((a) => {
      a.load = vi.fn(); // 手动控制就绪时机，模拟切歌取链/缓冲窗口
    });
    await flushAsync(); // load#1 挂在 waitForAudioReady

    await act(async () => {
      useMusicStore.getState().setCurrentIndexAndPlay(1);
    });
    await flushAsync(); // load#2 等待就绪（resumeTime 捕获为 0）
    expect(audio.src).toBe(MOCK_URL_2);

    // 加载期间用户第一次拖进度条并松手落针
    await act(async () => {
      useMusicStore.getState().seek(65);
    });

    await act(async () => {
      audio.dispatchEvent(new Event("canplay"));
      await drainMicrotasks();
      await new Promise((r) => setTimeout(r, 0));
      await drainMicrotasks();
    });

    expect(audio.currentTime).toBe(65);
    expect(audio.play).toHaveBeenCalledTimes(1);
    expect(useMusicStore.getState().seekTargetTime).toBe(-1);
    cleanup();
  });

  it("加载期间 seek 已被 useSeekHandler 消费，仍保留最新进度", async () => {
    useMusicStore.setState({
      queue: [TRACK, TRACK_2],
      currentIndex: 0,
      currentAudioTime: 0,
    });
    vi.mocked(resolveTrackUrl)
      .mockResolvedValueOnce({ url: MOCK_URL })
      .mockResolvedValue({ url: MOCK_URL_2 });

    const { audio, cleanup } = await setup((a) => {
      a.load = vi.fn();
    });
    await flushAsync();

    await act(async () => {
      useMusicStore.getState().setCurrentIndexAndPlay(1);
    });
    await flushAsync();

    await act(async () => {
      useMusicStore.getState().seek(65);
      // useSeekHandler 已把目标写进 audio 并清空 seekTargetTime
      useMusicStore.getState().clearSeekTargetTime();
    });

    await act(async () => {
      audio.dispatchEvent(new Event("canplay"));
      await drainMicrotasks();
      await new Promise((r) => setTimeout(r, 0));
      await drainMicrotasks();
    });

    expect(audio.currentTime).toBe(65);
    cleanup();
  });
});
