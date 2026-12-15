import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { useAudioEventHandlers } from "./useAudioEventHandlers";
import { useMusicStore } from "@/store/music-store";
import { useAppStore } from "@/store/app-store";
import { useOfflineStore } from "@/store/offline-store";
import { useXiaoAiStore } from "@/store/xiaoai-store";

vi.mock("@/lib/storage-adapter", () => ({
  idbStorage: {
    getItem: vi.fn(),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  },
}));

vi.mock("@jofr/capacitor-media-session", () => ({
  MediaSession: {
    setPositionState: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("react-hot-toast", () => ({
  default: {
    dismiss: vi.fn(),
  },
}));

describe("useAudioEventHandlers pause confirm", () => {
  beforeEach(() => {
    // Silence React act warnings for root render/unmount in test env.
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    vi.clearAllMocks();

    useMusicStore.setState({
      queue: [],
      currentIndex: 0,
      isPlaying: true,
      isLoading: false,
      isRepeat: false,
      enableAutoMatch: true,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const setup = () => {
    const audio = document.createElement("audio");

    let paused = false;
    Object.defineProperty(audio, "paused", {
      configurable: true,
      get: () => paused,
    });

    const audioRef = {
      current: audio,
    } as React.RefObject<HTMLAudioElement | null>;
    const isSwitchingTrackRef = { current: false };
    const hasRecordedRef = { current: true };

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    function TestHarness() {
      useAudioEventHandlers(audioRef, isSwitchingTrackRef, hasRecordedRef);
      return null;
    }

    act(() => {
      root.render(<TestHarness />);
    });

    const cleanup = () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    };

    return {
      audio,
      setPaused: (value: boolean) => {
        paused = value;
      },
      isSwitchingTrackRef,
      cleanup,
    };
  };

  it("does not set isPlaying=false if play resumes within 200ms", () => {
    const { audio, setPaused, cleanup } = setup();

    setPaused(true);
    audio.dispatchEvent(new Event("pause"));

    vi.advanceTimersByTime(100);

    setPaused(false);
    audio.dispatchEvent(new Event("play"));

    vi.advanceTimersByTime(250);

    expect(useMusicStore.getState().isPlaying).toBe(true);
    cleanup();
  });

  it("sets isPlaying=false if pause stays stable for 200ms", () => {
    const { audio, setPaused, cleanup } = setup();

    setPaused(true);
    audio.dispatchEvent(new Event("pause"));

    vi.advanceTimersByTime(250);

    expect(useMusicStore.getState().isPlaying).toBe(false);
    cleanup();
  });

  it("does not set isPlaying=false while switching track", () => {
    const { audio, setPaused, isSwitchingTrackRef, cleanup } = setup();

    isSwitchingTrackRef.current = true;
    setPaused(true);
    audio.dispatchEvent(new Event("pause"));

    vi.advanceTimersByTime(250);

    expect(useMusicStore.getState().isPlaying).toBe(true);
    cleanup();
  });

  it("ignores durationchange while casting and rejects invalid durations", () => {
    useMusicStore.setState({ duration: 226 });
    const { audio, cleanup } = setup();
    const setDuration = (value: number) => {
      Object.defineProperty(audio, "duration", {
        configurable: true,
        value,
      });
    };

    setDuration(100);
    audio.dispatchEvent(new Event("durationchange"));
    expect(useMusicStore.getState().duration).toBe(100);

    // 投放中清空 src 会报 0/NaN，音箱上报的是裁剪后剩余流时长，都不能改总时长
    useMusicStore.setState({ duration: 226 });
    useXiaoAiStore.setState({ castEnabled: true });
    setDuration(102);
    audio.dispatchEvent(new Event("durationchange"));
    expect(useMusicStore.getState().duration).toBe(226);
    setDuration(Number.NaN);
    audio.dispatchEvent(new Event("durationchange"));
    expect(useMusicStore.getState().duration).toBe(226);

    // 切回本机后无效时长同样不能把总时长刷成 0，真实时长可以恢复
    useXiaoAiStore.setState({ castEnabled: false });
    audio.dispatchEvent(new Event("durationchange"));
    expect(useMusicStore.getState().duration).toBe(226);
    setDuration(226.8);
    audio.dispatchEvent(new Event("durationchange"));
    expect(useMusicStore.getState().duration).toBeCloseTo(226.8, 1);
    cleanup();
  });
});

describe("useAudioEventHandlers simultaneous playback", () => {
  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    vi.clearAllMocks();

    useMusicStore.setState({
      queue: [],
      currentIndex: 0,
      isPlaying: true,
      isLoading: false,
    });
    useAppStore.setState({ allowSimultaneousPlayback: false });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const setup = () => {
    const audio = document.createElement("audio");

    let paused = false;
    Object.defineProperty(audio, "paused", {
      configurable: true,
      get: () => paused,
    });

    const audioRef = {
      current: audio,
    } as React.RefObject<HTMLAudioElement | null>;
    const isSwitchingTrackRef = { current: false };
    const hasRecordedRef = { current: true };

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    function TestHarness() {
      useAudioEventHandlers(audioRef, isSwitchingTrackRef, hasRecordedRef);
      return null;
    }

    act(() => {
      root.render(<TestHarness />);
    });

    const cleanup = () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    };

    return {
      audio,
      setPaused: (value: boolean) => {
        paused = value;
      },
      cleanup,
    };
  };

  it("resumes playback on external pause while the setting is enabled", () => {
    useAppStore.setState({ allowSimultaneousPlayback: true });
    const { audio, setPaused, cleanup } = setup();
    const playSpy = vi.spyOn(audio, "play").mockResolvedValue(undefined);

    setPaused(true);
    audio.dispatchEvent(new Event("pause"));

    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(useMusicStore.getState().isPlaying).toBe(true);

    vi.advanceTimersByTime(250);
    expect(useMusicStore.getState().isPlaying).toBe(true);
    cleanup();
  });

  it("does not resume when isPlaying is already false (user pause or route loss)", () => {
    useAppStore.setState({ allowSimultaneousPlayback: true });
    useMusicStore.setState({ isPlaying: false });
    const { audio, setPaused, cleanup } = setup();
    const playSpy = vi.spyOn(audio, "play");

    setPaused(true);
    audio.dispatchEvent(new Event("pause"));

    vi.advanceTimersByTime(250);
    expect(playSpy).not.toHaveBeenCalled();
    expect(useMusicStore.getState().isPlaying).toBe(false);
    cleanup();
  });

  it("falls back to paused state when resume play() rejects", async () => {
    useAppStore.setState({ allowSimultaneousPlayback: true });
    const { audio, setPaused, cleanup } = setup();
    vi.spyOn(audio, "play").mockRejectedValue(new Error("focus denied"));

    setPaused(true);
    audio.dispatchEvent(new Event("pause"));
    await act(async () => {});

    expect(useMusicStore.getState().isPlaying).toBe(false);
    cleanup();
  });
});

describe("useAudioEventHandlers offline stream cache recording", () => {
  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    vi.clearAllMocks();

    useOfflineStore.setState({ records: {} });
    useMusicStore.setState({
      queue: [
        {
          id: "track-1",
          name: "Test Track",
          artist: ["Test Artist"],
          album: "Test Album",
          source: "kuwo",
          url_id: "123",
          pic_id: "",
          lyric_id: "",
        },
      ],
      currentIndex: 0,
      isPlaying: false,
      isLoading: false,
      isRepeat: false,
      enableAutoMatch: true,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const setupRecording = () => {
    const audio = document.createElement("audio");
    Object.defineProperty(audio, "paused", {
      configurable: true,
      get: () => false,
    });

    const audioRef = {
      current: audio,
    } as React.RefObject<HTMLAudioElement | null>;
    const isSwitchingTrackRef = { current: false };
    const hasRecordedRef = { current: false };

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    function TestHarness() {
      useAudioEventHandlers(audioRef, isSwitchingTrackRef, hasRecordedRef);
      return null;
    }

    act(() => {
      root.render(<TestHarness />);
    });

    const cleanup = () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    };

    return { audio, cleanup };
  };

  it("stores proxy url as-is when audio.src is a proxy url", () => {
    const { audio, cleanup } = setupRecording();
    audio.src =
      "https://otter-music.pages.dev/proxy?url=http%3A%2F%2Fbd-er.kuwo.cn%2Fa.mp3&bvid=BV123";
    audio.dispatchEvent(new Event("play"));
    cleanup();

    const record = useOfflineStore.getState().records["track-1"];
    expect(record).toBeDefined();
    expect(record.url).toBe(
      "https://otter-music.pages.dev/proxy?url=http%3A%2F%2Fbd-er.kuwo.cn%2Fa.mp3&bvid=BV123"
    );
  });

  it("stores original http url as-is", () => {
    const { audio, cleanup } = setupRecording();
    audio.src = "http://bd-er.kuwo.cn/a.mp3";
    audio.dispatchEvent(new Event("play"));
    cleanup();

    const record = useOfflineStore.getState().records["track-1"];
    expect(record).toBeDefined();
    expect(record.url).toBe("http://bd-er.kuwo.cn/a.mp3");
  });

  it("stores https direct url as-is", () => {
    const { audio, cleanup } = setupRecording();
    audio.src = "https://example.com/a.mp3";
    audio.dispatchEvent(new Event("play"));
    cleanup();

    const record = useOfflineStore.getState().records["track-1"];
    expect(record).toBeDefined();
    expect(record.url).toBe("https://example.com/a.mp3");
  });

  it("does not store blob url", () => {
    const { audio, cleanup } = setupRecording();
    audio.src = "blob:abc123";
    audio.dispatchEvent(new Event("play"));
    cleanup();

    expect(useOfflineStore.getState().records["track-1"]).toBeUndefined();
  });

  it("does not store capacitor url", () => {
    const { audio, cleanup } = setupRecording();
    audio.src = "capacitor://file";
    audio.dispatchEvent(new Event("play"));
    cleanup();

    expect(useOfflineStore.getState().records["track-1"]).toBeUndefined();
  });
});
