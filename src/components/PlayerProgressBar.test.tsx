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

  it("触摸拖拽即时响应并在松手落针，被系统打断则取消且不落针", () => {
    const seekSpy = vi.fn();
    useMusicStore.setState({ seek: seekSpy as (time: number) => void });
    const el = render();
    const bar = el.querySelector<HTMLElement>(".group")!;
    vi.spyOn(bar, "getBoundingClientRect").mockReturnValue({
      left: 0,
      width: 300,
      top: 0,
      right: 300,
      bottom: 40,
      height: 40,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    type FakeTouch = { identifier: number; clientX: number; clientY: number };
    const fire = (
      target: EventTarget,
      type: string,
      touches: FakeTouch[],
      changedTouches: FakeTouch[] = touches
    ) => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, "touches", { value: touches });
      Object.defineProperty(ev, "changedTouches", { value: changedTouches });
      target.dispatchEvent(ev);
      return ev;
    };

    act(() => {
      fire(bar, "touchstart", [{ identifier: 7, clientX: 150, clientY: 20 }]);
      // 全局监听同步绑定：首个 touchmove 立即生效并被 preventDefault
      const move = fire(window, "touchmove", [
        { identifier: 7, clientX: 210, clientY: 20 },
      ]);
      expect(move.defaultPrevented).toBe(true);
    });
    // 300s 曲目拖到 210s
    expect(el.textContent).toContain("3:30");

    act(() => {
      fire(
        window,
        "touchend",
        [],
        [{ identifier: 7, clientX: 210, clientY: 20 }]
      );
    });
    expect(seekSpy).toHaveBeenCalledTimes(1);
    expect(seekSpy).toHaveBeenCalledWith(210);

    // 第二次拖拽被系统打断（来电/边缘手势）：取消本次拖拽，不落针也不残留拖拽态
    seekSpy.mockClear();
    act(() => {
      fire(bar, "touchstart", [{ identifier: 8, clientX: 60, clientY: 20 }]);
      fire(window, "touchmove", [{ identifier: 8, clientX: 90, clientY: 20 }]);
      fire(
        window,
        "touchcancel",
        [],
        [{ identifier: 8, clientX: 90, clientY: 20 }]
      );
    });
    expect(seekSpy).not.toHaveBeenCalled();
    // 进度回到真实时间 2:05，而不是停在拖拽位置
    expect(el.textContent).toContain("2:05");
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
