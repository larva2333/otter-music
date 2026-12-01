import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

import type { MusicTrack } from "@/types/music";
import { PlayerQueueDrawer } from "./PlayerQueueDrawer";

// jsdom 没有真实滚动视口，虚拟滚动在这里退化为「全部渲染」，
// 测试关注抽屉交互本身；真实列表窗口由 @tanstack/react-virtual 在设备上计算。
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 50,
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        key: index,
        start: index * 50,
      })),
    measureElement: () => {},
    scrollToIndex: () => {},
  }),
}));

const tracks: MusicTrack[] = [
  {
    id: "1",
    name: "First",
    artist: ["Artist A"],
    album: "",
    pic_id: "",
    url_id: "1",
    lyric_id: "",
    source: "netease",
  },
  {
    id: "2",
    name: "Second",
    artist: ["Artist B"],
    album: "",
    pic_id: "",
    url_id: "2",
    lyric_id: "",
    source: "netease",
  },
];

describe("PlayerQueueDrawer", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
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

  const renderDrawer = (
    props?: Partial<React.ComponentProps<typeof PlayerQueueDrawer>>
  ) => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    const defaultProps: React.ComponentProps<typeof PlayerQueueDrawer> = {
      queue: tracks,
      currentIndex: 0,
      isPlaying: true,
      isShuffle: false,
      onPlay: vi.fn(),
      onClear: vi.fn(),
      onReshuffle: vi.fn(),
      onRemove: vi.fn(),
      trigger: <button type="button">queue</button>,
    };

    act(() => {
      root!.render(
        <MemoryRouter>
          <PlayerQueueDrawer {...defaultProps} {...props} />
        </MemoryRouter>
      );
    });

    return { ...defaultProps, ...props };
  };

  const click = (element: Element) => {
    act(() => {
      element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
  };

  it("opens as a drawer and plays a selected track", () => {
    const props = renderDrawer();

    click(document.querySelector("button")!);
    expect(document.body.textContent).toContain("播放列表");

    const secondTrack = document.body.querySelector(
      '[aria-label="播放 Second"]'
    );
    expect(secondTrack).not.toBeNull();

    click(secondTrack!);

    expect(props.onPlay).toHaveBeenCalledWith(1);
  });

  it("direction=right 时以右端侧边栏形式弹出", () => {
    renderDrawer({ direction: "right" });

    click(document.querySelector("button")!);

    expect(
      document.body.querySelector('[data-vaul-drawer-direction="right"]')
    ).not.toBeNull();
  });

  it("removes one queued track without playing it", () => {
    const props = renderDrawer({ currentIndex: 1 });

    click(document.querySelector("button")!);
    expect(document.body.textContent).toContain("播放列表");

    const removeFirst = document.body.querySelector(
      'button[aria-label="删除 First"]'
    );
    expect(removeFirst).not.toBeNull();

    click(removeFirst!);

    expect(props.onRemove).toHaveBeenCalledWith(tracks[0]);
    expect(props.onPlay).not.toHaveBeenCalled();
  });

  it("切换播放列表与最近播放 tab 时保持各自滚动位置且互不影响", () => {
    renderDrawer();

    click(document.querySelector("button")!);

    const queuePanel = document.body.querySelector(
      '[data-queue-panel="queue"]'
    ) as HTMLElement | null;
    const historyPanel = document.body.querySelector(
      '[data-queue-panel="history"]'
    ) as HTMLElement | null;
    expect(queuePanel).not.toBeNull();
    expect(historyPanel).not.toBeNull();

    // 不使用 display:none (hidden)，避免浏览器重置 scrollTop 和 virtualizer 尺寸
    expect(queuePanel!.className).not.toContain("hidden");
    expect(historyPanel!.className).not.toContain("hidden");
    expect(queuePanel!.getAttribute("aria-hidden")).toBe("false");
    expect(historyPanel!.getAttribute("aria-hidden")).toBe("true");

    const queueViewport = queuePanel!.querySelector(
      '[data-slot="scroll-area-viewport"]'
    ) as HTMLElement;
    const historyViewport = historyPanel!.querySelector(
      '[data-slot="scroll-area-viewport"]'
    ) as HTMLElement;
    expect(queueViewport).not.toBe(historyViewport);

    queueViewport.scrollTop = 240;
    historyViewport.scrollTop = 90;

    // 切到最近播放
    click(document.body.querySelector('[data-queue-tab="history"]')!);
    expect(queuePanel!.getAttribute("aria-hidden")).toBe("true");
    expect(historyPanel!.getAttribute("aria-hidden")).toBe("false");
    expect(queueViewport.scrollTop).toBe(240);
    expect(historyViewport.scrollTop).toBe(90);

    // 在最近播放滚动后切回播放列表
    historyViewport.scrollTop = 180;
    click(document.body.querySelector('[data-queue-tab="queue"]')!);
    expect(queuePanel!.getAttribute("aria-hidden")).toBe("false");
    expect(historyPanel!.getAttribute("aria-hidden")).toBe("true");
    expect(queueViewport.scrollTop).toBe(240);
    expect(historyViewport.scrollTop).toBe(180);
  });

  it("支持在播放列表与最近播放之间左右滑动切换", () => {
    vi.useFakeTimers();
    try {
      renderDrawer();
      click(document.querySelector("button")!);
      act(() => {
        vi.advanceTimersByTime(450);
      });

      const viewport = document.body.querySelector(
        "[data-queue-viewport]"
      ) as HTMLElement;
      const queuePanel = document.body.querySelector(
        '[data-queue-panel="queue"]'
      ) as HTMLElement;
      const historyPanel = document.body.querySelector(
        '[data-queue-panel="history"]'
      ) as HTMLElement;
      Object.defineProperty(viewport, "clientWidth", {
        value: 360,
        configurable: true,
      });

      const swipe = (startX: number, endX: number) => {
        const makeTouch = (x: number) =>
          ({ clientX: x, clientY: 200 }) as Touch;
        act(() => {
          viewport.dispatchEvent(
            new TouchEvent("touchstart", {
              bubbles: true,
              touches: [makeTouch(startX)],
              changedTouches: [makeTouch(startX)],
            })
          );
          viewport.dispatchEvent(
            new TouchEvent("touchmove", {
              bubbles: true,
              cancelable: true,
              touches: [makeTouch(endX)],
              changedTouches: [makeTouch(endX)],
            })
          );
          viewport.dispatchEvent(
            new TouchEvent("touchend", {
              bubbles: true,
              changedTouches: [makeTouch(endX)],
            })
          );
          vi.advanceTimersByTime(320);
        });
      };

      expect(queuePanel.getAttribute("aria-hidden")).toBe("false");

      // 左滑切到最近播放
      swipe(260, 120);
      expect(queuePanel.getAttribute("aria-hidden")).toBe("true");
      expect(historyPanel.getAttribute("aria-hidden")).toBe("false");

      // 右滑切回播放列表
      swipe(100, 260);
      expect(queuePanel.getAttribute("aria-hidden")).toBe("false");
      expect(historyPanel.getAttribute("aria-hidden")).toBe("true");
    } finally {
      vi.useRealTimers();
    }
  });
});
