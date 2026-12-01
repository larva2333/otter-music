import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PlayerProgressBar } from "./PlayerProgressBar";
import { useMusicStore } from "@/store/music-store";

vi.mock("idb-keyval", () => ({
  get: vi.fn(() => Promise.resolve(undefined)),
  set: vi.fn(() => Promise.resolve()),
  del: vi.fn(() => Promise.resolve()),
}));

describe("PlayerProgressBar", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    useMusicStore.setState({
      currentAudioTime: 125,
      duration: 300,
      isLoading: false,
    });
  });

  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
    }
    container?.remove();
    document.body.innerHTML = "";
    root = undefined;
    container = undefined;
    vi.restoreAllMocks();
  });

  const render = (
    props?: Partial<React.ComponentProps<typeof PlayerProgressBar>>
  ) => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(<PlayerProgressBar {...props} />);
    });
    return container;
  };

  it("renders current time and total duration", () => {
    const el = render();
    const text = el.textContent ?? "";
    expect(text).toContain("2:05");
    expect(text).toContain("5:00");
  });

  it("缓冲中在原点到小球之间显示抖音风格冲刺脉冲 loading", () => {
    vi.useFakeTimers();
    try {
      const el = render();
      const loading = () =>
        el.querySelector<HTMLElement>(
          '[data-testid="player-progress-loading"]'
        );
      const thumb = () =>
        el.querySelector<HTMLElement>('[data-testid="player-progress-thumb"]')!;

      expect(loading()).toBeNull();

      act(() => {
        useMusicStore.setState({ isLoading: true });
      });
      // 300ms 以内的短闪不显示
      act(() => vi.advanceTimersByTime(299));
      expect(loading()).toBeNull();

      act(() => vi.advanceTimersByTime(1));
      const indicator = loading()!;
      expect(indicator).not.toBeNull();
      expect(indicator.getAttribute("role")).toBe("status");
      expect(indicator.getAttribute("aria-label")).toBe("加载中");
      expect(indicator.className).toContain("progress-douyin-loading");
      expect(thumb().className).toContain("opacity-100");

      act(() => {
        useMusicStore.setState({ isLoading: false });
      });
      expect(loading()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("切歌或进度归零时立即取消过渡动画，正常步进时保留过渡", () => {
    const el = render();
    const fill = () => el.querySelector<HTMLElement>(".player-progress-glow")!;

    expect(fill().className).toContain("transition-all");

    // 正常递增：保留 transition-all
    act(() => {
      useMusicStore.setState({ currentAudioTime: 126 });
    });
    expect(fill().className).toContain("transition-all");

    // 进度归零 / 切歌：立即取消 transition-all
    act(() => {
      useMusicStore.setState({
        currentAudioTime: 0,
        queue: [
          {
            id: "song-2",
            name: "新歌",
            artist: ["歌手"],
            album: "",
            pic_id: "",
            url_id: "",
            lyric_id: "",
            source: "netease",
          },
        ],
        currentIndex: 0,
      });
    });
    expect(fill().className).not.toContain("transition-all");

    // 新歌开始正常步进：恢复 transition-all
    act(() => {
      useMusicStore.setState({ currentAudioTime: 1 });
    });
    expect(fill().className).toContain("transition-all");
  });
});
