import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { act, useEffect, useRef } from "react";
import type { MusicTrack } from "@/types/music";
import type { XiaoAiPlayStatus } from "@/lib/xiaoai/mina-client";

const {
  playByUrlMock,
  prepareCastUrlMock,
  playerGetStatusMock,
  playerSetLoopMock,
  playerPlayMock,
  playerPauseMock,
  playerStopMock,
  playerSetPositionMock,
  playerSetVolumeMock,
  probeStreamUrlMock,
  setVolumeKeyCaptureMock,
} = vi.hoisted(() => ({
  playByUrlMock: vi.fn(),
  prepareCastUrlMock: vi.fn(),
  playerGetStatusMock: vi.fn(),
  playerSetLoopMock: vi.fn(),
  playerPlayMock: vi.fn(),
  playerPauseMock: vi.fn(),
  playerStopMock: vi.fn(),
  playerSetPositionMock: vi.fn(),
  playerSetVolumeMock: vi.fn(),
  probeStreamUrlMock: vi.fn(),
  setVolumeKeyCaptureMock: vi.fn(),
}));

vi.mock("@/lib/storage-adapter", () => ({
  idbStorage: {
    getItem: vi.fn(),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  },
}));

vi.mock("@/lib/audio-fade", () => ({
  fadeOutAndPause: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/audio-resolver", () => ({
  resolveTrackUrl: vi.fn(),
}));

vi.mock("@/lib/music-api", () => ({
  musicApi: { search: vi.fn().mockResolvedValue({ items: [] }) },
}));

vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn(), dismiss: vi.fn() },
}));

vi.mock("@/plugins/xiaoai", () => ({
  isXiaoAiSupported: () => true,
  XiaoAi: {
    probeStreamUrl: probeStreamUrlMock,
    stopCastProxy: vi.fn().mockResolvedValue(undefined),
    registerCastStream: vi.fn(),
    getConversations: vi.fn().mockResolvedValue([]),
    requestMinaApi: vi.fn(),
    setVolumeKeyCapture: setVolumeKeyCaptureMock.mockResolvedValue(undefined),
  },
}));

vi.mock("@/lib/xiaoai/mina-client", () => ({
  getConversations: vi.fn().mockResolvedValue([]),
  isFlacStreamUrl: () => false,
  supportsCastStartOffset: (url: string) =>
    /\.(mp3|m4a|mp4)(\?|$)/i.test(url) || /format[$=](mp3|m4a)/i.test(url),
  playByUrl: playByUrlMock,
  playerGetStatus: playerGetStatusMock,
  playerPause: playerPauseMock,
  playerPlay: playerPlayMock,
  playerSetLoop: playerSetLoopMock,
  playerSetPosition: playerSetPositionMock,
  playerSetVolume: playerSetVolumeMock,
  playerStop: playerStopMock,
  prepareCastUrl: prepareCastUrlMock,
  textToSpeech: vi.fn().mockResolvedValue(undefined),
}));

import { useXiaoAiCast } from "./useXiaoAiCast";
import { useSeekHandler } from "./useSeekHandler";
import { useMusicStore } from "@/store/music-store";
import { useXiaoAiStore } from "@/store/xiaoai-store";
import { clearStreamProbeCache } from "@/lib/xiaoai/stream-probe";

const track = (id: string): MusicTrack =>
  ({
    id,
    name: `song-${id}`,
    artist: "artist",
    album: "album",
    source: "local",
  }) as unknown as MusicTrack;

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

const advance = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await flush();
};

const mountedCleanups: Array<() => void> = [];
/** 模拟切歌后取链耗时：默认 20ms，个别用例调大以覆盖「下一首还在加载」的窗口 */
let trackLoadDelayMs = 20;

function renderCastHook(audioRef: { current: HTMLAudioElement }) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  function Harness() {
    // 模拟真实的 useAudioTrackLoader：切歌时先清空旧 URL 并进入 loading，
    // 解析完新 URL 再写回。它先于 useXiaoAiCast 运行（与 GlobalMusicPlayer 顺序一致）。
    const currentTrackId = useMusicStore((s) => s.queue[s.currentIndex]?.id);
    const prevTrackIdRef = useRef<string | undefined>(undefined);
    useEffect(() => {
      if (prevTrackIdRef.current === undefined) {
        prevTrackIdRef.current = currentTrackId;
        return;
      }
      if (prevTrackIdRef.current === currentTrackId) return;
      prevTrackIdRef.current = currentTrackId;
      useMusicStore.setState({
        isLoading: true,
        currentAudioUrl: null,
        currentAudioTime: 0,
      });
      window.setTimeout(() => {
        useMusicStore.setState({
          isLoading: false,
          currentAudioUrl: `https://cdn.example.com/${currentTrackId}.mp3`,
        });
      }, trackLoadDelayMs);
    }, [currentTrackId]);
    useSeekHandler(audioRef);
    useXiaoAiCast(audioRef);
    return null;
  }
  act(() => {
    root.render(<Harness />);
  });
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    act(() => {
      root.unmount();
    });
    container.remove();
  };
  mountedCleanups.push(cleanup);
  return cleanup;
}

describe("useXiaoAiCast speaker end / loop handling", () => {
  let status: XiaoAiPlayStatus;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    vi.clearAllMocks();
    trackLoadDelayMs = 20;
    clearStreamProbeCache();

    status = { status: 1, positionMs: 0, durationMs: 200000 };

    probeStreamUrlMock.mockResolvedValue({ ok: true, status: 206 });
    playerGetStatusMock.mockImplementation(async () => status);
    playerSetLoopMock.mockResolvedValue(undefined);
    playerPlayMock.mockResolvedValue(undefined);
    playerPauseMock.mockResolvedValue(undefined);
    playerStopMock.mockResolvedValue(undefined);
    playerSetPositionMock.mockResolvedValue(undefined);
    playerSetVolumeMock.mockResolvedValue(undefined);
    setVolumeKeyCaptureMock.mockResolvedValue(undefined);
    playByUrlMock.mockResolvedValue(undefined);
    prepareCastUrlMock.mockImplementation(
      async (
        url: string,
        _proxyAll: boolean,
        startRatio?: number,
        forceNew?: boolean
      ) =>
        `${url}${startRatio && startRatio > 0 ? `?ratio=${startRatio}` : ""}${
          forceNew ? "#fresh" : ""
        }`
    );

    useXiaoAiStore.setState({
      auth: { userId: "u1", serviceToken: "tok" },
      devices: [
        {
          deviceID: "d1",
          name: "小爱音箱",
          hardware: "L05C",
          presence: "online",
        },
      ],
      selectedDeviceId: "d1",
      compatibilityMap: { d1: true },
      proxyAllStreams: false,
      voiceCommandEnabled: false,
      castEnabled: true,
      castingState: "idle",
      speakerVolume: null,
      speakerMuted: false,
      speakerPausedByMute: false,
      lastError: null,
    });

    useMusicStore.setState({
      queue: [track("a"), track("b")],
      currentIndex: 0,
      isRepeat: false,
      isShuffle: false,
      isPlaying: true,
      isLoading: false,
      duration: 200,
      currentAudioTime: 0,
      currentAudioUrl: "https://cdn.example.com/a.mp3",
      seekTargetTime: -1,
      seekTimestamp: 0,
      hasUserGesture: true,
    });
  });

  afterEach(() => {
    while (mountedCleanups.length) mountedCleanups.pop()?.();
    vi.useRealTimers();
  });

  it("advances to next track according to queue mode when speaker replays after end", async () => {
    const audioRef = { current: document.createElement("audio") };
    const unmount = renderCastHook(audioRef);
    await flush();

    // 初始推流
    expect(playByUrlMock).toHaveBeenCalledTimes(1);
    expect(playByUrlMock.mock.calls[0][1]).toBe(
      "https://cdn.example.com/a.mp3"
    );

    // 越过推流静默窗口，音箱正常播放
    status = { status: 1, positionMs: 1000, durationMs: 200000 };
    await advance(6100);

    // 接近曲尾
    status = { status: 1, positionMs: 199000, durationMs: 200000 };
    await advance(3000);
    expect(useMusicStore.getState().currentIndex).toBe(0);

    // 音箱自己从曲尾跳回开头（重播）
    status = { status: 1, positionMs: 2000, durationMs: 200000 };
    await advance(600);

    // 列表循环且非单曲循环 → 切到下一首，从头播放
    expect(useMusicStore.getState().currentIndex).toBe(1);
    expect(useMusicStore.getState().currentAudioTime).toBe(0);
    expect(useMusicStore.getState().isPlaying).toBe(true);

    // 模拟加载器完成下一首取链后推流
    await advance(50);

    expect(playByUrlMock).toHaveBeenCalledTimes(2);
    expect(playByUrlMock.mock.calls[1][1]).toBe(
      "https://cdn.example.com/b.mp3"
    );
    unmount();
  });

  it("restarts current track from 0 in repeat-one mode instead of resuming old offset", async () => {
    useMusicStore.setState({
      isRepeat: true,
      currentAudioTime: 40, // 200s 曲目、投放时本地已播 20%
    });
    const audioRef = { current: document.createElement("audio") };
    const unmount = renderCastHook(audioRef);
    await flush();

    // 首次投放按本地进度续播
    expect(playByUrlMock).toHaveBeenCalledTimes(1);
    expect(playByUrlMock.mock.calls[0][1]).toBe(
      "https://cdn.example.com/a.mp3?ratio=0.2"
    );

    status = { status: 1, positionMs: 1000, durationMs: 200000 };
    await advance(6100);

    status = { status: 1, positionMs: 199000, durationMs: 200000 };
    await advance(3000);

    status = { status: 1, positionMs: 2000, durationMs: 200000 };
    await advance(600);

    // 单曲循环：重播当前曲目，必须从 0 开始且不复用旧偏移
    expect(useMusicStore.getState().currentIndex).toBe(0);
    expect(useMusicStore.getState().currentAudioTime).toBe(0);

    const lastPrepare =
      prepareCastUrlMock.mock.calls[prepareCastUrlMock.mock.calls.length - 1];
    expect(lastPrepare[2]).toBe(0);
    expect(lastPrepare[3]).toBe(true);

    const lastPlay =
      playByUrlMock.mock.calls[playByUrlMock.mock.calls.length - 1];
    expect(lastPlay[1]).toBe("https://cdn.example.com/a.mp3#fresh");
    expect(useMusicStore.getState().isPlaying).toBe(true);
    unmount();
  });

  it("also restarts from 0 when stopped status is reported after playback end", async () => {
    useMusicStore.setState({
      queue: [track("solo")],
      currentIndex: 0,
      currentAudioTime: 0,
      currentAudioUrl: "https://cdn.example.com/solo.mp3",
    });
    const audioRef = { current: document.createElement("audio") };
    const unmount = renderCastHook(audioRef);
    await flush();

    status = { status: 1, positionMs: 1000, durationMs: 200000 };
    await advance(6100);

    // 音箱上报真正停止
    status = { status: 0, positionMs: 199000, durationMs: 200000 };
    await advance(3000);

    expect(playByUrlMock).toHaveBeenCalledTimes(2);
    expect(playByUrlMock.mock.calls[1][1]).toBe(
      "https://cdn.example.com/solo.mp3#fresh"
    );
    expect(useMusicStore.getState().currentAudioTime).toBe(0);
    expect(useMusicStore.getState().currentIndex).toBe(0);
    unmount();
  });

  it("keeps local progress frozen while speaker buffers, then aligns to speaker position", async () => {
    status = { status: 1, positionMs: 0, durationMs: 200000 };
    const audioRef = { current: document.createElement("audio") };
    const unmount = renderCastHook(audioRef);
    await flush();

    // 音箱还在缓冲（position 一直是 0）：本地进度/歌词必须冻结，不能自己往前跑
    await advance(6100);
    expect(useMusicStore.getState().currentAudioTime).toBe(0);

    // 音箱真正出声了：position 走到 0.6s，本地时钟立即对齐并开始推进
    status = { status: 1, positionMs: 600, durationMs: 200000 };
    await advance(300);
    const aligned = useMusicStore.getState().currentAudioTime;
    expect(aligned).toBeGreaterThanOrEqual(0.55);
    expect(aligned).toBeLessThanOrEqual(0.65);

    await advance(1000);
    const later = useMusicStore.getState().currentAudioTime;
    expect(later).toBeGreaterThanOrEqual(1.55);
    expect(later).toBeLessThanOrEqual(1.75);
    unmount();
  });

  it("switches back to local playback using the already resolved stream url", async () => {
    const audioRef = { current: document.createElement("audio") };
    const unmount = renderCastHook(audioRef);
    await flush();
    expect(playByUrlMock).toHaveBeenCalledTimes(1);

    const recoveryBefore = useMusicStore.getState().urlRecoveryKey;
    await act(async () => {
      useXiaoAiStore.getState().setCastEnabled(false);
    });
    await flush();

    const state = useMusicStore.getState();
    expect(state.localResumeKey).toBe(1);
    expect(state.localResumeUrl).toBe("https://cdn.example.com/a.mp3");
    // 不再走强制刷新取链的恢复流程（那条路要等网络解析）
    expect(state.urlRecoveryKey).toBe(recoveryBefore);
    unmount();
  });

  it("uses live local audio time when casting again after switching back", async () => {
    useXiaoAiStore.getState().setCastEnabled(false);
    // store 的进度被 timeupdate 节流滞后了 8s，实时进度以 audio 元素为准
    useMusicStore.setState({
      currentAudioTime: 42,
      currentAudioUrl: "https://cdn.example.com/a.mp3",
    });
    const audioEl = document.createElement("audio");
    Object.defineProperty(audioEl, "readyState", {
      configurable: true,
      value: 2,
    });
    audioEl.currentTime = 50; // 200s 曲目 → 25%
    const unmount = renderCastHook({ current: audioEl });
    await flush();
    expect(playByUrlMock).not.toHaveBeenCalled();

    await act(async () => {
      useXiaoAiStore.getState().setCastEnabled(true);
    });
    await flush();

    expect(playByUrlMock).toHaveBeenCalledTimes(1);
    expect(playByUrlMock.mock.calls[0][1]).toBe(
      "https://cdn.example.com/a.mp3?ratio=0.25"
    );
    unmount();
  });

  it("props m4a cast resume through proxy offset with exact start time", async () => {
    useMusicStore.setState({
      currentAudioTime: 40,
      currentAudioUrl: "https://cdn.example.com/a.m4a",
    });
    const audioRef = { current: document.createElement("audio") };
    const unmount = renderCastHook(audioRef);
    await flush();

    expect(playByUrlMock).toHaveBeenCalledTimes(1);
    expect(playByUrlMock.mock.calls[0][1]).toBe(
      "https://cdn.example.com/a.m4a?ratio=0.2"
    );
    // startRatio 用于比例，startTimeMs 给服务端精确裁剪时间点
    expect(prepareCastUrlMock.mock.calls[0][2]).toBeCloseTo(0.2, 3);
    expect(prepareCastUrlMock.mock.calls[0][4]).toBe(40000);
    expect(playerSetPositionMock).not.toHaveBeenCalled();
    unmount();
  });

  it("shifts the in-stream seek for formats without proxy offset (flac)", async () => {
    useMusicStore.setState({
      currentAudioTime: 40,
      currentAudioUrl: "https://cdn.example.com/a.flac",
    });
    const audioRef = { current: document.createElement("audio") };
    const unmount = renderCastHook(audioRef);
    await flush();

    // FLAC 不能按字节切：推完整流（不传起点偏移）
    expect(playByUrlMock).toHaveBeenCalledTimes(1);
    expect(playByUrlMock.mock.calls[0][1]).toBe(
      "https://cdn.example.com/a.flac"
    );
    expect(prepareCastUrlMock.mock.calls[0][2]).toBe(0);

    // 音箱开始播放后发原生跳转到 40s
    status = { status: 1, positionMs: 300, durationMs: 200000 };
    await advance(900);
    expect(playerSetPositionMock).toHaveBeenCalledWith("d1", 40000);

    // 原生跳转生效，位置落到 40.6s → 本地进度对齐实际出声位置
    status = { status: 1, positionMs: 40600, durationMs: 200000 };
    await advance(300);
    const aligned = useMusicStore.getState().currentAudioTime;
    expect(aligned).toBeGreaterThanOrEqual(40.55);
    expect(aligned).toBeLessThanOrEqual(40.65);
    unmount();
  });

  it("falls back to speaker actual position when native seek is ignored", async () => {
    useMusicStore.setState({
      currentAudioTime: 40,
      currentAudioUrl: "https://cdn.example.com/a.flac",
    });
    const audioRef = { current: document.createElement("audio") };
    const unmount = renderCastHook(audioRef);
    await flush();

    status = { status: 1, positionMs: 300, durationMs: 200000 };
    await advance(900);
    expect(playerSetPositionMock).toHaveBeenCalledWith("d1", 40000);

    // 固件没执行跳转，仍从头播放到 2.4s
    status = { status: 1, positionMs: 2400, durationMs: 200000 };
    await advance(1200);
    const time = useMusicStore.getState().currentAudioTime;
    expect(time).toBeGreaterThanOrEqual(2);
    expect(time).toBeLessThanOrEqual(3);
    unmount();
  });

  it("maps hardware volume keys to speaker volume while casting", async () => {
    const audioRef = { current: document.createElement("audio") };
    const unmount = renderCastHook(audioRef);
    await flush();
    expect(setVolumeKeyCaptureMock).toHaveBeenCalledWith({ enabled: true });

    useXiaoAiStore.getState().setSpeakerVolume(40);
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent("otter:cast-volume-key", { detail: { direction: 1 } })
      );
      window.dispatchEvent(
        new CustomEvent("otter:cast-volume-key", { detail: { direction: 1 } })
      );
    });
    expect(useXiaoAiStore.getState().speakerVolume).toBe(50);

    await advance(120);
    expect(playerSetVolumeMock).toHaveBeenCalledTimes(1);
    expect(playerSetVolumeMock).toHaveBeenCalledWith("d1", 50);

    await act(async () => {
      useXiaoAiStore.getState().setCastEnabled(false);
    });
    await flush();
    expect(setVolumeKeyCaptureMock).toHaveBeenLastCalledWith({
      enabled: false,
    });
    unmount();
  });

  it("does not overwrite total duration with the trimmed speaker stream duration", async () => {
    useMusicStore.setState({
      duration: 200,
      currentAudioTime: 50,
      currentAudioUrl: "https://cdn.example.com/a.mp3",
    });
    const audioRef = { current: document.createElement("audio") };
    const unmount = renderCastHook(audioRef);
    await flush();

    expect(playByUrlMock).toHaveBeenCalledTimes(1);
    expect(playByUrlMock.mock.calls[0][1]).toBe(
      "https://cdn.example.com/a.mp3?ratio=0.25"
    );

    // 音箱播的是从 50s 起裁剪后的流，上报的 durationMs 只有剩余 150s
    status = { status: 1, positionMs: 1000, durationMs: 150000 };
    await advance(7000);

    // 总时长必须保持完整 200s，不能被剩余流时长改成 150s
    expect(useMusicStore.getState().duration).toBe(200);
    const t = useMusicStore.getState().currentAudioTime;
    expect(t).toBeGreaterThanOrEqual(50.8);
    expect(t).toBeLessThanOrEqual(52);

    // 切回本机：复用直链、带播放状态接管
    await act(async () => {
      useXiaoAiStore.getState().setCastEnabled(false);
    });
    await flush();
    expect(useMusicStore.getState().localResumeUrl).toBe(
      "https://cdn.example.com/a.mp3"
    );
    expect(useMusicStore.getState().localResumeAutoplay).toBe(true);
    unmount();
  });

  it("keeps local paused when switching back after speaker pause", async () => {
    const audioRef = { current: document.createElement("audio") };
    const unmount = renderCastHook(audioRef);
    await flush();

    await act(async () => {
      useMusicStore.getState().setIsPlaying(false);
      useXiaoAiStore.getState().setCastEnabled(false);
    });
    await flush();

    expect(useMusicStore.getState().localResumeUrl).toBe(
      "https://cdn.example.com/a.mp3"
    );
    expect(useMusicStore.getState().localResumeAutoplay).toBe(false);
    unmount();
  });

  it("only fills total duration from speaker when local duration is unknown", async () => {
    useMusicStore.setState({
      duration: 0,
      currentAudioTime: 0,
      currentAudioUrl: "https://cdn.example.com/a.mp3",
    });
    const audioRef = { current: document.createElement("audio") };
    const unmount = renderCastHook(audioRef);
    await flush();

    status = { status: 1, positionMs: 1000, durationMs: 200000 };
    await advance(7000);
    expect(useMusicStore.getState().duration).toBe(200);
    unmount();
  });

  it("resumes from live local progress when casting again after a local track switch", async () => {
    const audioEl = document.createElement("audio");
    Object.defineProperty(audioEl, "readyState", {
      configurable: true,
      value: 0,
    });
    const audioRef = { current: audioEl };
    const unmount = renderCastHook(audioRef);
    await flush();
    expect(playByUrlMock).toHaveBeenCalledTimes(1);

    // 停止投放并本地切到下一首，本机播到 70s 后再重新投放
    await act(async () => {
      useXiaoAiStore.getState().setCastEnabled(false);
      useMusicStore.getState().setCurrentIndexAndPlay(1);
    });
    await flush();
    await advance(30);

    await act(async () => {
      Object.defineProperty(audioEl, "readyState", {
        configurable: true,
        value: 2,
      });
      audioEl.currentTime = 70;
      useMusicStore.setState({
        currentAudioTime: 70,
        currentAudioUrl: "https://cdn.example.com/b.mp3",
        duration: 200,
        isLoading: false,
      });
      useXiaoAiStore.getState().setCastEnabled(true);
    });
    await flush();

    const lastCall =
      playByUrlMock.mock.calls[playByUrlMock.mock.calls.length - 1];
    expect(lastCall[1]).toBe("https://cdn.example.com/b.mp3?ratio=0.35");

    status = { status: 1, positionMs: 1000, durationMs: 130000 };
    await advance(7000);
    expect(useMusicStore.getState().duration).toBe(200);
    unmount();
  });

  it("pushes a new offset stream on seek during casting and advances at the stream end", async () => {
    useMusicStore.setState({
      currentAudioTime: 40,
      currentAudioUrl: "https://cdn.example.com/a.mp3",
      duration: 200,
    });
    const audioRef = { current: document.createElement("audio") };
    const unmount = renderCastHook(audioRef);
    await flush();
    expect(playByUrlMock).toHaveBeenCalledTimes(1);

    status = { status: 1, positionMs: 1000, durationMs: 160000 };
    await advance(7000);
    const beforeSeekCalls = playByUrlMock.mock.calls.length;

    // 模拟用户拖动进度条到 150s
    await act(async () => {
      useMusicStore.getState().seek(150);
    });
    await flush();

    expect(playByUrlMock.mock.calls.length).toBe(beforeSeekCalls + 1);
    expect(playByUrlMock.mock.calls[beforeSeekCalls][1]).toBe(
      "https://cdn.example.com/a.mp3?ratio=0.75"
    );
    expect(useMusicStore.getState().currentAudioTime).toBe(150);
    // 投放中 seek 不应改本机暂停音频的当前时间
    expect(audioRef.current.currentTime).toBe(0);

    // 新裁剪流从 0 起播：轮询重新同步到 150+1s
    status = { status: 1, positionMs: 1000, durationMs: 50000 };
    await advance(1200);
    const synced = useMusicStore.getState().currentAudioTime;
    expect(synced).toBeGreaterThanOrEqual(150.8);
    expect(synced).toBeLessThanOrEqual(151.5);

    // 轮询看到曲尾（进入 500ms 密集检测），再模拟固件重载流程时先报 paused/0
    status = { status: 1, positionMs: 49500, durationMs: 50000 };
    await advance(3000);
    expect(useMusicStore.getState().currentIndex).toBe(0);
    status = { status: 2, positionMs: 0, durationMs: 50000 };
    await advance(700);

    expect(useMusicStore.getState().currentIndex).toBe(1);
    const nextTime = useMusicStore.getState().currentAudioTime;
    expect(nextTime).toBeGreaterThanOrEqual(0);
    expect(nextTime).toBeLessThan(5);
    unmount();
  });

  it("advances when speaker finishes a short tail stream and stays paused", async () => {
    useMusicStore.setState({
      currentAudioTime: 199,
      currentAudioUrl: "https://cdn.example.com/a.mp3",
      duration: 200,
    });
    const audioRef = { current: document.createElement("audio") };
    const unmount = renderCastHook(audioRef);
    await flush();

    // 拖到极靠近曲尾：裁剪流极短，固件播完直接停在 paused(0)
    status = { status: 2, positionMs: 0, durationMs: 500 };
    await advance(7000);
    expect(useMusicStore.getState().currentIndex).toBe(1);
    unmount();
  });

  it("advances to next track when speaker seamlessly replays the trimmed stream after a seek", async () => {
    useMusicStore.setState({
      currentAudioTime: 40,
      currentAudioUrl: "https://cdn.example.com/a.mp3",
      duration: 200,
    });
    const audioRef = { current: document.createElement("audio") };
    const unmount = renderCastHook(audioRef);
    await flush();
    expect(playByUrlMock).toHaveBeenCalledTimes(1);

    status = { status: 1, positionMs: 1000, durationMs: 160000 };
    await advance(7000);

    // 拖到 150s：重推裁剪流（剩余 50s）
    await act(async () => {
      useMusicStore.getState().seek(150);
    });
    await flush();

    // 新流从 0 起播并完成同步
    status = { status: 1, positionMs: 600, durationMs: 50000 };
    await advance(1200);
    expect(useMusicStore.getState().currentIndex).toBe(0);

    // 播到流尾
    status = { status: 1, positionMs: 49500, durationMs: 50000 };
    await advance(3000);
    expect(useMusicStore.getState().currentIndex).toBe(0);

    // 固件无缝重播裁剪流：直接从开头继续上报 playing（没有 paused 过渡）
    status = { status: 1, positionMs: 300, durationMs: 50000 };
    await advance(600);

    // 必须直接切下一首，不能把重播当起播接受而回到 150s 继续播
    expect(useMusicStore.getState().currentIndex).toBe(1);
    expect(useMusicStore.getState().currentAudioTime).toBeLessThan(5);
    unmount();
  });

  it("advances instead of replaying when a short tail stream loops before sync", async () => {
    useMusicStore.setState({
      currentAudioTime: 197,
      currentAudioUrl: "https://cdn.example.com/a.mp3",
      duration: 200,
    });
    const audioRef = { current: document.createElement("audio") };
    const unmount = renderCastHook(audioRef);
    await flush();

    // 拖到 197s（裁剪流只剩 3s），且起播较慢：首次轮询已超过开头窗口
    status = { status: 1, positionMs: 2300, durationMs: 3000 };
    await advance(1200);
    expect(useMusicStore.getState().currentIndex).toBe(0);

    // 流播完，固件从流开头重播
    status = { status: 1, positionMs: 300, durationMs: 3000 };
    await advance(600);

    expect(useMusicStore.getState().currentIndex).toBe(1);
    unmount();
  });

  it("does not skip the next track when the speaker is still paused while it loads", async () => {
    useMusicStore.setState({
      queue: [track("a"), track("b"), track("c")],
      currentIndex: 0,
      currentAudioTime: 199,
      currentAudioUrl: "https://cdn.example.com/a.mp3",
      duration: 200,
    });
    const audioRef = { current: document.createElement("audio") };
    const unmount = renderCastHook(audioRef);
    await flush();
    expect(playByUrlMock).toHaveBeenCalledTimes(1);

    // 下一首取链较慢：切歌过渡期会持续数秒
    trackLoadDelayMs = 4000;
    // 拖到极靠近曲尾：裁剪流播完固件停在 paused(0)，宽限期后切下一首
    status = { status: 2, positionMs: 0, durationMs: 500 };
    await advance(7000);
    expect(useMusicStore.getState().currentIndex).toBe(1);

    // 下一首还在加载，音箱仍上报上一首的 paused 状态：不能再次触发切歌
    await advance(1500);
    expect(useMusicStore.getState().currentIndex).toBe(1);

    // 新曲目推流完成后正常同步到下一首
    status = { status: 1, positionMs: 500, durationMs: 200000 };
    await advance(4000);
    expect(useMusicStore.getState().currentIndex).toBe(1);
    const lastCall =
      playByUrlMock.mock.calls[playByUrlMock.mock.calls.length - 1];
    expect(lastCall[1]).toBe("https://cdn.example.com/b.mp3");
    const time = useMusicStore.getState().currentAudioTime;
    expect(time).toBeGreaterThanOrEqual(0.4);
    expect(time).toBeLessThan(5);
    unmount();
  });

  it("ignores stale speaker state while the next track loads after a seek", async () => {
    useMusicStore.setState({
      queue: [track("a"), track("b"), track("c")],
      currentIndex: 0,
      currentAudioTime: 40,
      currentAudioUrl: "https://cdn.example.com/a.mp3",
      duration: 200,
    });
    const audioRef = { current: document.createElement("audio") };
    const unmount = renderCastHook(audioRef);
    await flush();
    expect(playByUrlMock).toHaveBeenCalledTimes(1);

    status = { status: 1, positionMs: 1000, durationMs: 160000 };
    await advance(7000);

    // 拖到 150s：重推裁剪流（剩余 50s）
    await act(async () => {
      useMusicStore.getState().seek(150);
    });
    await flush();

    status = { status: 1, positionMs: 600, durationMs: 50000 };
    await advance(1200);

    status = { status: 1, positionMs: 49500, durationMs: 50000 };
    await advance(3000);

    // 下一首取链慢一点，覆盖过渡期
    trackLoadDelayMs = 3000;
    // 固件无缝重播裁剪流：应切下一首
    status = { status: 1, positionMs: 300, durationMs: 50000 };
    await advance(600);
    expect(useMusicStore.getState().currentIndex).toBe(1);
    expect(useMusicStore.getState().currentAudioTime).toBe(0);

    // 加载期间旧流继续上报 playing 且位置在流开头：
    // 不能被当成新曲目的起播同步（否则进度会跳到 0.9s 而不是停在新曲开头）
    status = { status: 1, positionMs: 900, durationMs: 50000 };
    await advance(1500);
    expect(useMusicStore.getState().currentIndex).toBe(1);
    expect(useMusicStore.getState().currentAudioTime).toBe(0);

    // 下一首推流成功后按新流从头同步
    status = { status: 1, positionMs: 500, durationMs: 200000 };
    await advance(3000);
    expect(useMusicStore.getState().currentIndex).toBe(1);
    const lastCall =
      playByUrlMock.mock.calls[playByUrlMock.mock.calls.length - 1];
    expect(lastCall[1]).toBe("https://cdn.example.com/b.mp3");
    const time = useMusicStore.getState().currentAudioTime;
    expect(time).toBeGreaterThanOrEqual(0.4);
    expect(time).toBeLessThan(5);
    unmount();
  });

  it("nudges the speaker with play when it stays paused after pushing a stream", async () => {
    status = { status: 2, positionMs: 0, durationMs: 200000 };
    const audioRef = { current: document.createElement("audio") };
    const unmount = renderCastHook(audioRef);
    await flush();
    expect(playByUrlMock).toHaveBeenCalledTimes(1);

    // 推流后音箱一直停在 paused：2s 后补发一次 play 唤醒，不切歌
    await advance(2500);
    expect(playerPlayMock).toHaveBeenCalledTimes(1);
    expect(playerPlayMock).toHaveBeenCalledWith("d1");
    expect(playByUrlMock).toHaveBeenCalledTimes(1);
    expect(useMusicStore.getState().currentIndex).toBe(0);

    // 唤醒后音箱开始播放：正常完成起播同步
    status = { status: 1, positionMs: 600, durationMs: 200000 };
    await advance(600);
    expect(useMusicStore.getState().currentIndex).toBe(0);
    const time = useMusicStore.getState().currentAudioTime;
    expect(time).toBeGreaterThanOrEqual(0.5);
    expect(time).toBeLessThan(1.5);
    unmount();
  });

  it("stops and repushes a fresh stream when the speaker stays paused after the play nudge", async () => {
    status = { status: 2, positionMs: 11885, durationMs: 60029 };
    const audioRef = { current: document.createElement("audio") };
    const unmount = renderCastHook(audioRef);
    await flush();
    expect(playByUrlMock).toHaveBeenCalledTimes(1);

    // 2s 后补发 play；再过 3s 仍 paused → stop + 换新流重推一次
    await advance(2300);
    expect(playerPlayMock).toHaveBeenCalledTimes(1);
    await advance(3500);
    expect(playerStopMock).toHaveBeenCalledWith("d1");
    expect(playByUrlMock).toHaveBeenCalledTimes(2);
    expect(playByUrlMock.mock.calls[1][1]).toBe(
      "https://cdn.example.com/a.mp3#fresh"
    );
    expect(useMusicStore.getState().currentIndex).toBe(0);

    // 重推后仍不起播：最多再唤醒一次，不再无限重推，也绝不自动切歌
    await advance(8000);
    expect(playByUrlMock).toHaveBeenCalledTimes(2);
    expect(useMusicStore.getState().currentIndex).toBe(0);
    unmount();
  });

  it("does not nudge or repush the speaker when it was paused for mute", async () => {
    useXiaoAiStore.setState({ speakerMuted: true, speakerVolume: 0 });
    status = { status: 2, positionMs: 0, durationMs: 200000 };
    const audioRef = { current: document.createElement("audio") };
    const unmount = renderCastHook(audioRef);
    await flush();
    expect(playByUrlMock).toHaveBeenCalledTimes(1);
    expect(useXiaoAiStore.getState().speakerPausedByMute).toBe(true);

    await advance(8000);
    expect(playerPlayMock).not.toHaveBeenCalled();
    expect(playerStopMock).not.toHaveBeenCalled();
    expect(playByUrlMock).toHaveBeenCalledTimes(1);
    expect(useMusicStore.getState().currentIndex).toBe(0);
    unmount();
  });

  it("mutes the speaker at volume 0 and resumes when volume rises", async () => {
    const audioRef = { current: document.createElement("audio") };
    const unmount = renderCastHook(audioRef);
    await flush();

    status = { status: 1, positionMs: 1000, durationMs: 200000 };
    await advance(6100);

    await act(async () => {
      useXiaoAiStore.setState({ speakerVolume: 5 });
      window.dispatchEvent(
        new CustomEvent("otter:cast-volume-key", { detail: { direction: -1 } })
      );
    });
    expect(useXiaoAiStore.getState().speakerVolume).toBe(0);

    await advance(120);
    expect(playerPauseMock).toHaveBeenCalledWith("d1");
    expect(useXiaoAiStore.getState().castingState).toBe("paused");

    // 再按减号仍停在 0，不再发请求
    const pauseCalls = playerPauseMock.mock.calls.length;
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent("otter:cast-volume-key", { detail: { direction: -1 } })
      );
    });
    await advance(120);
    expect(useXiaoAiStore.getState().speakerVolume).toBe(0);
    expect(playerPauseMock).toHaveBeenCalledTimes(pauseCalls);

    // 硬件最低音量 5 的暂停状态轮询不能把 UI 拉回 5
    status = { status: 2, volume: 5, positionMs: 2000, durationMs: 200000 };
    await advance(5000);
    expect(useXiaoAiStore.getState().speakerVolume).toBe(0);
    expect(useXiaoAiStore.getState().castingState).toBe("paused");

    // 加音量：设回最低可听档并恢复播放
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent("otter:cast-volume-key", { detail: { direction: 1 } })
      );
    });
    expect(useXiaoAiStore.getState().speakerVolume).toBe(5);
    await advance(120);
    expect(playerSetVolumeMock).toHaveBeenCalledWith("d1", 5);
    expect(playerPlayMock).toHaveBeenCalledWith("d1");
    expect(useXiaoAiStore.getState().castingState).toBe("playing");
    unmount();
  });
});
